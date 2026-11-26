'use strict';
/* Viste Touchpad e Tastiera: inviano comandi al PC tramite WebSocket. */
(() => {
  const q = (s) => document.querySelector(s);
  const views = { deck: q('#deck'), pad: q('#pad'), clip: q('#clip'), music: q('#music'), sign: q('#sign') };
  const navBtns = document.querySelectorAll('nav button[data-view]');
  const store = {
    get(k, d) { try { const v = localStorage.getItem('dd.' + k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('dd.' + k, v); } catch { /* storage non disponibile */ } },
  };
  let current = 'deck';
  let ws = null;
  let retry = 0;

  /* ---------- navigazione ---------- */
  function show(name) {
    if (current === 'clip' && name !== 'clip') send({ t: 'clip_unsub' });
    if (current === 'music' && name !== 'music') send({ t: 'media_unsub' });
    current = name;
    for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
    navBtns.forEach((b) => {
      const on = b.dataset.view === name;
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('.deck-only').forEach((el) => { el.hidden = name !== 'deck'; });
    if (name !== 'deck' && typeof setReorder === 'function') setReorder(false);
    if (name !== 'pad') closeKeyboard();
    if (name === 'pad' || name === 'clip' || name === 'music') connect();
    document.dispatchEvent(new CustomEvent('viewchange', { detail: name }));
    if (name === 'clip') send({ t: 'clip_sub' });
    if (name === 'music') send({ t: 'media_sub' });
  }
  navBtns.forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

  /* ---------- connessione ---------- */
  function setConn(state) { q('#conn').dataset.state = state; }

  function connect() {
    if (ws && ws.readyState <= 1) return;
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws = sock;
    setConn('wait');
    sock.onopen = () => { retry = 0; setConn('on'); if (current === 'clip') send({ t: 'clip_sub' }); if (current === 'music') send({ t: 'media_sub' }); };
    sock.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === 'clip') { renderClip(m); return; }
      if (m.t === 'media') { document.dispatchEvent(new CustomEvent('media', { detail: m })); return; }
      if (m.t === 'toast') { toast(m.msg, !!m.bad); return; }
      if (m.t !== 'hello') return;
      const n = q('#notice');
      n.hidden = !!m.input;
      if (!m.input) n.textContent = `Mouse e tastiera non disponibili sul PC: ${m.error || 'errore sconosciuto'}`;
      q('#layout-note').textContent = `Layout tastiera del PC: ${String(m.layout).toUpperCase()}`;
    };
    sock.onclose = async () => {
      if (ws === sock) ws = null;
      setConn('off');
      if (current === 'deck' || current === 'sign') return;
      try {
        const st = await fetch('/api/status', { credentials: 'same-origin' }).then((r) => r.json());
        if (!st.paired) { showPair(); return; }
      } catch { /* PC irraggiungibile: riprova */ }
      retry = Math.min(retry + 1, 5);
      setTimeout(() => { if (current !== 'deck' && current !== 'sign') connect(); }, 500 * retry);
    };
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && current !== 'deck' && current !== 'sign') connect();
  });

  function send(o) {
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(o)); return true; }
    return false;
  }
  window.wsSend = send;

  /* ---------- touchpad ---------- */
  const touch = q('#touch');
  const speed = q('#speed');
  const natural = q('#natural');
  speed.value = store.get('speed', '1.6');
  natural.checked = store.get('natural', '1') === '1';
  speed.oninput = () => store.set('speed', speed.value);
  natural.onchange = () => store.set('natural', natural.checked ? '1' : '0');

  let pendX = 0, pendY = 0, moveRaf = 0;
  let scrX = 0, scrY = 0, scrRaf = 0;

  function flushMove() {
    moveRaf = 0;
    const ix = Math.trunc(pendX), iy = Math.trunc(pendY);
    if (ix || iy) { send({ t: 'move', dx: ix, dy: iy }); pendX -= ix; pendY -= iy; }
  }
  function moveBy(dx, dy) {
    const gain = parseFloat(speed.value) * (1 + Math.min(Math.hypot(dx, dy), 30) * 0.06);
    pendX += dx * gain;
    pendY += dy * gain;
    if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
  }

  function flushScroll() {
    scrRaf = 0;
    const ix = Math.trunc(scrX), iy = Math.trunc(scrY);
    if (ix || iy) { send({ t: 'scroll', dx: ix, dy: iy }); scrX -= ix; scrY -= iy; }
  }
  function scrollBy(dx, dy) {
    const dir = natural.checked ? 1 : -1;   // 120 unità = una tacca; positivo = verso l'alto
    scrY += dy * 5 * dir;
    scrX += -dx * 5 * dir;
    if (!scrRaf) scrRaf = requestAnimationFrame(flushScroll);
  }

  const pts = new Map();
  let g = null;
  let lastTap = 0;

  touch.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const now = performance.now();
    for (const t of e.changedTouches) pts.set(t.identifier, { x: t.clientX, y: t.clientY });
    if (!g) {
      g = { t0: now, max: 1, moved: 0, drag: false };
      if (now - lastTap < 300 && pts.size === 1) { g.drag = true; send({ t: 'btn', b: 'left', down: true }); }
    }
    g.max = Math.max(g.max, pts.size);
  }, { passive: false });

  touch.addEventListener('touchmove', (e) => {
    e.preventDefault();
    if (!g) return;
    let sx = 0, sy = 0, n = 0;
    for (const t of e.changedTouches) {
      const p = pts.get(t.identifier);
      if (!p) continue;
      sx += t.clientX - p.x; sy += t.clientY - p.y; n++;
      p.x = t.clientX; p.y = t.clientY;
    }
    if (!n) return;
    const fingers = pts.size;
    const dx = sx / fingers, dy = sy / fingers;
    g.moved += Math.abs(dx) + Math.abs(dy);
    if (fingers === 1 && g.max === 1) moveBy(dx, dy);
    else if (fingers >= 2 && g.moved > 6) scrollBy(dx, dy);
  }, { passive: false });

  function endTouch(e) {
    e.preventDefault();
    for (const t of e.changedTouches) pts.delete(t.identifier);
    if (!g || pts.size > 0) return;
    const quick = g.moved < 8 && performance.now() - g.t0 < 300;
    if (g.drag) {
      send({ t: 'btn', b: 'left', down: false });
      lastTap = 0;
    } else if (quick) {
      send({ t: 'click', b: g.max >= 3 ? 'middle' : g.max === 2 ? 'right' : 'left' });
      lastTap = g.max === 1 ? performance.now() : 0;
    }
    g = null;
  }
  touch.addEventListener('touchend', endTouch, { passive: false });
  touch.addEventListener('touchcancel', endTouch, { passive: false });

  document.querySelectorAll('[data-btn]').forEach((b) => {
    const name = b.dataset.btn;
    b.addEventListener('pointerdown', () => { navigator.vibrate?.(8); b.classList.add('down'); send({ t: 'btn', b: name, down: true }); });
    const up = () => { if (b.classList.contains('down')) { b.classList.remove('down'); send({ t: 'btn', b: name, down: false }); } };
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => b.addEventListener(ev, up));
  });
  [touch, q('#pad-buttons')].forEach((el) => el.addEventListener('contextmenu', (e) => e.preventDefault()));


  /* ---------- pannello tastiera (sotto il touchpad) ---------- */
  const kbdPanel = q('#kbd-panel');
  const kbdToggle = q('#kbd-toggle');
  function openKeyboard() {
    kbdPanel.hidden = false;
    kbdToggle.setAttribute('aria-expanded', 'true');
    kbdToggle.classList.add('on');
    q('#pad').classList.add('with-kbd');
    q('#capture').focus();
  }
  function closeKeyboard() {
    kbdPanel.hidden = true;
    kbdToggle.setAttribute('aria-expanded', 'false');
    kbdToggle.classList.remove('on');
    q('#pad').classList.remove('with-kbd');
    q('#capture').blur();
  }
  kbdToggle.addEventListener('click', () => { if (kbdPanel.hidden) openKeyboard(); else closeKeyboard(); });

  /* ---------- tastiera ---------- */
  const mods = new Set();
  function clearMods() {
    mods.clear();
    document.querySelectorAll('[data-mod]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  }
  function sendKey(k, extra = []) {
    send({ t: 'key', k, mods: [...new Set([...mods, ...extra])] });
    clearMods();
  }
  function sendText(s) {
    send({ t: 'text', s, mods: [...mods] });
    clearMods();
  }

  document.querySelectorAll('[data-mod]').forEach((b) => {
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      const m = b.dataset.mod;
      if (mods.has(m)) mods.delete(m); else mods.add(m);
      b.setAttribute('aria-pressed', String(mods.has(m)));
    });
    b.addEventListener('mousedown', (e) => e.preventDefault());   // non toglie il focus al campo
  });

  let repTimer = 0, repInt = 0;
  const stopRepeat = () => { clearTimeout(repTimer); clearInterval(repInt); };
  function fire(el) {
    navigator.vibrate?.(8);
    if (el.dataset.combo) {
      const parts = el.dataset.combo.split('+');
      sendKey(parts.pop(), parts);
    } else {
      sendKey(el.dataset.key);
    }
  }
  document.querySelectorAll('[data-key],[data-combo]').forEach((el) => {
    el.addEventListener('pointerdown', () => {
      fire(el);
      if (el.hasAttribute('data-repeat')) repTimer = setTimeout(() => { repInt = setInterval(() => fire(el), 55); }, 380);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => el.addEventListener(ev, stopRepeat));
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  });

  /* Campo di cattura: il testo digitato con la tastiera del telefono viene inviato al PC.
     Si confronta il contenuto prima/dopo ogni modifica (gestisce suggerimenti e correzioni)
     e si mantiene un margine di spazi per poter rilevare anche il tasto cancella. */
  const cap = q('#capture');
  const PAD = '    ';
  let last = PAD;
  let composing = false;

  function resetCap() {
    cap.value = PAD;
    last = PAD;
    cap.setSelectionRange(PAD.length, PAD.length);
  }
  function flush() {
    const a = Array.from(last), b = Array.from(cap.value);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    for (let k = i; k < a.length; k++) sendKey('backspace');
    const added = b.slice(i).join('');
    if (added) sendText(added);
    last = cap.value;
  }
  cap.addEventListener('compositionstart', () => { composing = true; });
  cap.addEventListener('compositionend', () => { composing = false; flush(); resetCap(); });
  cap.addEventListener('input', () => { flush(); if (!composing) resetCap(); });
  cap.addEventListener('focus', resetCap);
  cap.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendKey('enter'); }
  });

  /* ---------- appunti ---------- */
  const clipList = q('#clip-list');
  const clipNote = q('#clip-note');
  const modeBtns = document.querySelectorAll('[data-mode]');
  let clipMode = store.get('clipmode', 'paste');

  function setMode(m) {
    clipMode = m;
    store.set('clipmode', m);
    modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  }
  modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  setMode(clipMode);

  function renderClip(m) {
    clipList.replaceChildren();
    clipNote.textContent = m.error || (m.backend ? `Fonte: ${m.backend}` : '');
    if (!m.items.length) {
      const p = document.createElement('p');
      p.className = 'clip-empty';
      p.textContent = m.error ? '' : 'Gli appunti sono vuoti. Copia qualcosa sul PC e comparirà qui.';
      clipList.append(p);
      return;
    }
    for (const it of m.items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'clipitem';
      const text = document.createElement('span');
      text.className = 'cliptext';
      text.textContent = it.preview;
      b.append(text);
      if (it.len > it.preview.length) {
        const meta = document.createElement('span');
        meta.className = 'clipmeta';
        meta.textContent = `${it.len} caratteri`;
        b.append(meta);
      }
      b.onclick = () => {
        navigator.vibrate?.(10);
        b.classList.add('sent');
        setTimeout(() => b.classList.remove('sent'), 400);
        send({ t: 'clip_paste', id: it.id, mode: clipMode });
      };
      clipList.append(b);
    }
  }
  q('#clip-clear').onclick = () => {
    if (confirm('Svuotare la cronologia degli appunti del PC?')) send({ t: 'clip_clear' });
  };

  resetCap();
})();
