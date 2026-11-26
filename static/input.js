'use strict';
/* Navigazione (con scorrimento laterale), WebSocket, Touchpad, Multi-touch, Mappa monitor,
   Presentazione, Air Mouse, Telecomando TV, Scanner QR, Tastiera e Appunti. */
(() => {
  const q = (s) => document.querySelector(s);
  const views = {
    deck: q('#deck'),
    pad: q('#pad'),
    music: q('#music'),
    clip: q('#clip'),
    files: q('#files'),
    sign: q('#sign'),
    sys: q('#sys'),
    settings: q('#settings'),
  };
  const order = ['deck', 'pad', 'music', 'clip', 'files', 'sign', 'sys'];
  const navBtns = document.querySelectorAll('nav button[data-view]');
  const store = {
    get(k, d) { try { const v = localStorage.getItem('dd.' + k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('dd.' + k, v); } catch { /* ignore */ } },
  };
  let current = 'deck';
  let ws = null;
  let retry = 0;
  let retryTimer = 0;
  let lastSys = null;

  /* ---------- navigazione & scorrimento laterale (153) ---------- */
  function show(name) {
    if (!views[name]) return;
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
    connect();
    document.dispatchEvent(new CustomEvent('viewchange', { detail: name }));
    if (name === 'clip') send({ t: 'clip_sub' });
    if (name === 'music') send({ t: 'media_sub' });
    if (name === 'sys' || name === 'pad') send({ t: 'sys_sub' });
  }
  window.showView = show;
  navBtns.forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

  // Scorrimento laterale tra sezioni (153)
  let swipe = null;
  const wrap = q('#views-wrap');
  wrap.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { swipe = null; return; }
    if (e.target.closest('#touch, #laser-pad, #sig-canvas, #page-scroll, #monitor-map, input[type="range"]')) {
      swipe = null;
      return;
    }
    const t = e.touches[0];
    swipe = { x: t.clientX, y: t.clientY, t0: performance.now() };
  }, { passive: true });
  wrap.addEventListener('touchend', (e) => {
    if (!swipe || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - swipe.x;
    const dy = t.clientY - swipe.y;
    const dt = performance.now() - swipe.t0;
    swipe = null;
    if (dt < 450 && Math.abs(dx) > 78 && Math.abs(dx) > Math.abs(dy) * 1.8) {
      const idx = order.indexOf(current);
      if (idx === -1) return;
      const nextIdx = dx < 0 ? Math.min(order.length - 1, idx + 1) : Math.max(0, idx - 1);
      if (nextIdx !== idx) show(order[nextIdx]);
    }
  }, { passive: true });

  /* ---------- connessione chiara (159) ---------- */
  function setConn(state, label) {
    const pill = q('#conn-pill');
    const dot = q('#conn');
    const lbl = q('#conn-label');
    if (pill) pill.dataset.state = state;
    if (dot) dot.dataset.state = state;
    if (lbl) lbl.textContent = label || (state === 'on' ? 'Connesso' : state === 'wait' ? 'Riconnessione…' : state === 'paused' ? 'In pausa' : 'Disconnesso');
  }

  function connect() {
    if (ws && ws.readyState <= 1) return;
    clearTimeout(retryTimer);
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws = sock;
    setConn('wait', 'Connessione…');
    sock.onopen = () => {
      retry = 0;
      setConn('on', 'Connesso');
      if (current === 'clip') send({ t: 'clip_sub' });
      if (current === 'music') send({ t: 'media_sub' });
      send({ t: 'sys_sub' });
    };
    sock.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === 'clip') { renderClip(m); return; }
      if (m.t === 'media') { document.dispatchEvent(new CustomEvent('media', { detail: m })); return; }
      if (m.t === 'sys') {
        lastSys = m;
        if (m.tray?.paused) setConn('paused', 'In pausa');
        else if (ws && ws.readyState === 1) setConn('on', 'Connesso');
        renderMonitorMap(m);
        syncPresentation(m);
        document.dispatchEvent(new CustomEvent('sysstate', { detail: m }));
        return;
      }
      if (m.t === 'toast') { toast(m.msg, !!m.bad); return; }
      if (m.t !== 'hello') return;
      const n = q('#notice');
      n.hidden = !!m.input;
      if (!m.input) n.textContent = m.error || 'Mouse e tastiera in pausa sul PC';
      q('#layout-note').textContent = `Layout tastiera del PC: ${String(m.layout).toUpperCase()}`;
    };
    sock.onclose = async () => {
      if (ws === sock) ws = null;
      setConn('off', 'Disconnesso');
      try {
        const st = await fetch('/api/status', { credentials: 'same-origin' }).then((r) => r.json());
        if (!st.paired) { showPair(); return; }
      } catch { /* retry */ }
      retry = Math.min(retry + 1, 5);
      setConn('wait', `Riconnessione (${retry})…`);
      retryTimer = setTimeout(() => connect(), 600 * retry);
    };
  }
  window.ensureWsConnected = connect;
  q('#conn-pill').onclick = () => {
    if (!ws || ws.readyState > 1) { retry = 0; connect(); toast('Riconnessione avviata'); }
    else toast('Connessione WebSocket attiva');
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') connect();
  });

  function send(o) {
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(o)); return true; }
    return false;
  }
  window.wsSend = send;

  /* ---------- sotto-modalità Touchpad (24, 26, 23) ---------- */
  const padSubViews = {
    touch: q('#pad-mode-touch'),
    pres: q('#pad-mode-pres'),
    tv: q('#pad-mode-tv'),
    monitors: q('#pad-mode-monitors'),
  };
  document.querySelectorAll('[data-padmode]').forEach((b) => {
    b.onclick = () => {
      const mode = b.dataset.padmode;
      document.querySelectorAll('[data-padmode]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.padmode === mode)));
      for (const [k, el] of Object.entries(padSubViews)) el.hidden = k !== mode;
      if (mode === 'monitors' && lastSys) renderMonitorMap(lastSys);
    };
  });

  /* ---------- touchpad e gesti multi-dita (22) ---------- */
  const touch = q('#touch');
  const speed = q('#speed');
  const natural = q('#natural');
  const badge = q('#gesture-badge');
  speed.value = store.get('speed', '1.6');
  natural.checked = store.get('natural', '1') === '1';
  speed.oninput = () => store.set('speed', speed.value);
  natural.onchange = () => store.set('natural', natural.checked ? '1' : '0');

  let badgeTimer = 0;
  function showGesture(label) {
    badge.textContent = label;
    badge.hidden = false;
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => { badge.hidden = true; }, 1100);
  }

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
    const dir = natural.checked ? 1 : -1;
    scrY += dy * 5 * dir;
    scrX += -dx * 5 * dir;
    if (!scrRaf) scrRaf = requestAnimationFrame(flushScroll);
  }

  const pts = new Map();
  let g = null;
  let lastTap = 0;
  function twoDist() {
    const arr = [...pts.values()];
    if (arr.length < 2) return 0;
    return Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
  }

  touch.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const now = performance.now();
    for (const t of e.changedTouches) pts.set(t.identifier, { x: t.clientX, y: t.clientY });
    if (!g) {
      g = { t0: now, max: 1, moved: 0, drag: false, pinchDist: 0, pinchAcc: 0, triX: 0, triY: 0, triFired: false };
      if (now - lastTap < 300 && pts.size === 1) { g.drag = true; send({ t: 'btn', b: 'left', down: true }); }
    }
    g.max = Math.max(g.max, pts.size);
    if (pts.size === 2) g.pinchDist = twoDist();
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

    if (fingers === 1 && g.max === 1) {
      moveBy(dx, dy);
    } else if (fingers === 2) {
      const d = twoDist();
      const dd = g.pinchDist ? d - g.pinchDist : 0;
      g.pinchDist = d;
      g.pinchAcc += dd;
      if (Math.abs(g.pinchAcc) > 28) {
        const dir = g.pinchAcc > 0 ? 'equal' : 'minus';
        send({ t: 'key', k: dir, mods: ['ctrl'] });
        showGesture(g.pinchAcc > 0 ? 'Zoom +' : 'Zoom −');
        g.pinchAcc = 0;
      } else if (g.moved > 6) {
        scrollBy(dx, dy);
      }
    } else if (fingers >= 3 && !g.triFired) {
      g.triX += dx;
      g.triY += dy;
      if (Math.abs(g.triX) > 45) {
        const dir = g.triX > 0 ? 'next' : 'prev';
        send({ t: 'desktop_switch', dir });
        showGesture(dir === 'next' ? 'Desktop ›' : '‹ Desktop');
        g.triFired = true;
      } else if (g.triY < -45) {
        send({ t: 'sys_cmd', cmd: 'desktop_overview' });
        showGesture('Panoramica');
        g.triFired = true;
      }
    }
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

  q('#zoom-in-btn').onclick = () => { send({ t: 'key', k: 'equal', mods: ['ctrl'] }); showGesture('Zoom +'); };
  q('#zoom-out-btn').onclick = () => { send({ t: 'key', k: 'minus', mods: ['ctrl'] }); showGesture('Zoom −'); };
  q('#desk-prev-btn').onclick = () => send({ t: 'desktop_switch', dir: 'prev' });
  q('#desk-next-btn').onclick = () => send({ t: 'desktop_switch', dir: 'next' });

  document.querySelectorAll('[data-btn]').forEach((b) => {
    const name = b.dataset.btn;
    b.addEventListener('pointerdown', () => { navigator.vibrate?.(8); b.classList.add('down'); send({ t: 'btn', b: name, down: true }); });
    const up = () => { if (b.classList.contains('down')) { b.classList.remove('down'); send({ t: 'btn', b: name, down: false }); } };
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => b.addEventListener(ev, up));
  });
  [touch, q('#pad-buttons')].forEach((el) => el.addEventListener('contextmenu', (e) => e.preventDefault()));

  /* ---------- Air Mouse (25) ---------- */
  let airOn = false;
  let airBase = null;
  const airBtn = q('#air-toggle');
  const airRecenter = q('#air-recenter-btn');

  function onOrient(ev) {
    if (!airOn || ev.alpha == null || ev.beta == null) return;
    if (!airBase) { airBase = { a: ev.alpha, b: ev.beta }; return; }
    let da = ev.alpha - airBase.a;
    if (da > 180) da -= 360;
    if (da < -180) da += 360;
    const db = ev.beta - airBase.b;
    airBase = { a: ev.alpha, b: ev.beta };
    const dx = Math.round(-da * 14);
    const dy = Math.round(-db * 14);
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) send({ t: 'move', dx, dy });
  }

  airBtn.onclick = async () => {
    if (airOn) {
      airOn = false;
      airBase = null;
      window.removeEventListener('deviceorientation', onOrient);
      airBtn.setAttribute('aria-pressed', 'false');
      airRecenter.hidden = true;
      toast('Air mouse disattivato');
      return;
    }
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const perm = await DeviceOrientationEvent.requestPermission();
        if (perm !== 'granted') { toast('Permesso sensori negato', true); return; }
      } catch { toast('Sensori non disponibili', true); return; }
    }
    airOn = true;
    airBase = null;
    window.addEventListener('deviceorientation', onOrient);
    airBtn.setAttribute('aria-pressed', 'true');
    airRecenter.hidden = false;
    toast('Air mouse attivo (precisione limitata)');
  };
  airRecenter.onclick = () => { airBase = null; toast('Air mouse centrato'); };

  /* ---------- Mappa monitor (23) ---------- */
  function renderMonitorMap(sys) {
    const map = q('#monitor-map');
    if (!map || !sys.monitors) return;
    map.replaceChildren();
    for (const m of sys.monitors) {
      const box = document.createElement('button');
      box.type = 'button';
      box.className = 'mon-box' + (sys.cursor?.monitorId === m.id ? ' active' : '');
      box.setAttribute('aria-label', `Sposta puntatore su ${m.name}`);
      const title = document.createElement('span');
      title.className = 'mon-title';
      title.textContent = m.name;
      const res = document.createElement('span');
      res.className = 'mon-res';
      res.textContent = `${m.width}×${m.height}`;
      box.append(title, res);
      if (sys.cursor?.monitorId === m.id) {
        const cur = document.createElement('span');
        cur.className = 'mon-cursor';
        cur.style.left = `${(sys.cursor.x ?? 0.5) * 100}%`;
        cur.style.top = `${(sys.cursor.y ?? 0.5) * 100}%`;
        box.append(cur);
      }
      box.onclick = (e) => {
        const r = box.getBoundingClientRect();
        const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
        send({ t: 'warp_cursor', monitorId: m.id, x, y });
        toast(`Puntatore su ${m.name}`);
      };
      map.append(box);
    }
    document.querySelectorAll('[data-dmode]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.dmode === sys.displayMode));
    });
  }
  document.querySelectorAll('[data-dmode]').forEach((b) => {
    b.onclick = () => send({ t: 'sys_cmd', cmd: 'display_mode', mode: b.dataset.dmode });
  });

  /* ---------- Presentazione (24) ---------- */
  let presSeconds = 0;
  let presTimerId = 0;
  const fmtTimer = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  q('#pres-timer-toggle').onclick = () => {
    if (presTimerId) {
      clearInterval(presTimerId);
      presTimerId = 0;
      q('#pres-timer-toggle').textContent = 'Avvia';
    } else {
      presTimerId = setInterval(() => { presSeconds += 1; q('#pres-timer').textContent = fmtTimer(presSeconds); }, 1000);
      q('#pres-timer-toggle').textContent = 'Pausa';
    }
  };
  q('#pres-timer-reset').onclick = () => {
    presSeconds = 0;
    q('#pres-timer').textContent = '00:00';
  };
  q('#pres-prev').onclick = () => { send({ t: 'sys_cmd', cmd: 'pres', action: 'prev' }); send({ t: 'key', k: 'left', mods: [] }); };
  q('#pres-next').onclick = () => { send({ t: 'sys_cmd', cmd: 'pres', action: 'next' }); send({ t: 'key', k: 'right', mods: [] }); };
  q('#pres-black').onclick = () => { send({ t: 'sys_cmd', cmd: 'pres', action: 'black' }); send({ t: 'key', k: 'b', mods: [] }); };
  q('#pres-laser-toggle').onclick = () => send({ t: 'sys_cmd', cmd: 'pres', action: 'laser_toggle' });

  const laserPad = q('#laser-pad');
  const laserDot = q('#laser-dot');
  let laserDown = false;
  function sendLaser(e) {
    const r = laserPad.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    laserDot.hidden = false;
    laserDot.style.left = `${x * 100}%`;
    laserDot.style.top = `${y * 100}%`;
    send({ t: 'sys_cmd', cmd: 'pres', action: 'laser_move', x, y });
  }
  laserPad.addEventListener('pointerdown', (e) => { laserDown = true; laserPad.setPointerCapture(e.pointerId); sendLaser(e); });
  laserPad.addEventListener('pointermove', (e) => { if (laserDown) sendLaser(e); });
  const endLaser = () => { if (laserDown) { laserDown = false; send({ t: 'sys_cmd', cmd: 'pres', action: 'laser_off' }); } };
  laserPad.addEventListener('pointerup', endLaser);
  laserPad.addEventListener('pointercancel', endLaser);

  function syncPresentation(sys) {
    if (!sys.presentation) return;
    q('#pres-slide').textContent = String(sys.presentation.slide || 1);
    q('#pres-black').setAttribute('aria-pressed', String(!!sys.presentation.blackScreen));
    q('#pres-laser-toggle').setAttribute('aria-pressed', String(!!sys.presentation.laserActive));
    laserDot.hidden = !sys.presentation.laserActive;
    if (sys.presentation.laserActive) {
      laserDot.style.left = `${(sys.presentation.laserX ?? 0.5) * 100}%`;
      laserDot.style.top = `${(sys.presentation.laserY ?? 0.5) * 100}%`;
    }
  }

  /* ---------- Telecomando TV (26) ---------- */
  let tvProfile = 'vlc';
  document.querySelectorAll('[data-tvprofile]').forEach((b) => {
    b.onclick = () => {
      tvProfile = b.dataset.tvprofile;
      document.querySelectorAll('[data-tvprofile]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.tvprofile === tvProfile)));
    };
  });
  document.querySelectorAll('[data-tv]').forEach((b) => {
    b.onclick = () => {
      navigator.vibrate?.(10);
      send({ t: 'tv_cmd', profile: tvProfile, key: b.dataset.tv });
    };
  });

  /* ---------- Scanner QR / Barcode (163) ---------- */
  let scanStream = null;
  let scanRaf = 0;
  function stopScanner() {
    cancelAnimationFrame(scanRaf);
    if (scanStream) {
      scanStream.getTracks().forEach((tr) => tr.stop());
      scanStream = null;
    }
    q('#scanner-video').hidden = true;
    q('#scanner-modal').hidden = true;
  }
  q('#qr-scan-btn').onclick = async () => {
    q('#scanner-manual').value = '';
    q('#scanner-modal').hidden = false;
    const video = q('#scanner-video');
    const st = q('#scanner-status');
    if (navigator.mediaDevices?.getUserMedia && 'BarcodeDetector' in window) {
      try {
        scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.srcObject = scanStream;
        video.hidden = false;
        st.textContent = 'Inquadra un QR code o codice a barre…';
        const detector = new window.BarcodeDetector();
        const loop = async () => {
          if (q('#scanner-modal').hidden) return;
          try {
            const codes = await detector.detect(video);
            if (codes.length && codes[0].rawValue) {
              q('#scanner-manual').value = codes[0].rawValue;
              st.textContent = `Rilevato: ${codes[0].rawValue}`;
              return;
            }
          } catch { /* ignore */ }
          scanRaf = requestAnimationFrame(loop);
        };
        scanRaf = requestAnimationFrame(loop);
      } catch {
        st.textContent = 'Fotocamera non disponibile: incolla o scrivi il codice qui sotto.';
      }
    } else {
      st.textContent = 'Inserisci o incolla il codice QR / a barre da digitare sul PC.';
    }
  };
  q('#scanner-close').onclick = stopScanner;
  q('#scanner-send').onclick = () => {
    const val = q('#scanner-manual').value;
    if (!val.trim()) { toast('Inserisci un codice da inviare', true); return; }
    send({ t: 'text', s: val, fromScanner: true });
    if (q('#scanner-enter').checked) send({ t: 'key', k: 'enter', mods: [] });
    toast('Codice inviato al PC');
    stopScanner();
  };

  /* ---------- pannello tastiera ---------- */
  const kbdPanel = q('#kbd-panel');
  const kbdToggle = q('#kbd-toggle');
  function openKeyboard() {
    kbdPanel.hidden = false;
    kbdToggle.setAttribute('aria-expanded', 'true');
    kbdToggle.classList.add('on');
    q('#pad').classList.add('with-kbd');
    q('#pad-mode-touch').classList.add('with-kbd-split');
    q('#capture').focus();
  }
  function closeKeyboard() {
    kbdPanel.hidden = true;
    kbdToggle.setAttribute('aria-expanded', 'false');
    kbdToggle.classList.remove('on');
    q('#pad').classList.remove('with-kbd');
    q('#pad-mode-touch').classList.remove('with-kbd-split');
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
    b.addEventListener('mousedown', (e) => e.preventDefault());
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

  const cap = q('#capture');
  const PAD = '    ';
  let last = PAD;
  let composing = false;
  function resetCap() { cap.value = PAD; last = PAD; cap.setSelectionRange(PAD.length, PAD.length); }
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
  cap.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendKey('enter'); } });

  /* ---------- appunti (41, 43, 45, 46) ---------- */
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

  q('#clip-send-btn').onclick = async () => {
    const val = q('#clip-input').value.trim();
    if (!val) { toast('Scrivi prima qualcosa da inviare', true); return; }
    try {
      await api('/api/clipboard/text', { method: 'POST', body: { text: val } });
      q('#clip-input').value = '';
      send({ t: 'clip_sub' });
      toast('Inviato agli appunti del PC');
    } catch (e) { toast(e.message, true); }
  };

  q('#clip-paste-phone').onclick = async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (!txt) { toast('Appunti del telefono vuoti', true); return; }
      q('#clip-input').value = txt;
      toast('Incollato dal telefono');
    } catch {
      toast('Incolla manualmente nel campo sopra', true);
    }
  };

  q('#clip-open-url').onclick = async () => {
    const val = q('#clip-input').value.trim();
    if (!val) { toast('Inserisci un link https:// da aprire sul PC', true); return; }
    try {
      const r = await api('/api/open-url', { method: 'POST', body: { url: val } });
      q('#clip-input').value = '';
      toast(`Link aperto sul PC: ${r.url}`);
    } catch (e) { toast(e.message, true); }
  };

  q('#clip-img-input').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('image', file);
    try {
      await api('/api/clipboard/image', { method: 'POST', body: fd });
      send({ t: 'clip_sub' });
      toast('Immagine inviata agli appunti del PC');
    } catch (err) { toast(err.message, true); }
    e.target.value = '';
  };

  function renderClip(m) {
    clipList.replaceChildren();
    clipNote.textContent = m.error || (m.backend ? `Fonte: ${m.backend}` : '');
    if (!m.items.length) {
      const p = document.createElement('p');
      p.className = 'clip-empty';
      p.textContent = m.error ? '' : 'Gli appunti sono vuoti. Copia qualcosa sul PC o invia dal telefono.';
      clipList.append(p);
      return;
    }
    for (const it of m.items) {
      const row = document.createElement('div');
      row.className = 'clipitem';
      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'clip-main';
      if (it.hasImage) {
        const img = document.createElement('img');
        img.className = 'clip-thumb';
        img.src = `/api/clipboard/image/${encodeURIComponent(it.id)}`;
        img.alt = it.preview || 'Immagine appunti';
        main.append(img);
      }
      const text = document.createElement('span');
      text.className = 'cliptext';
      text.textContent = it.preview;
      main.append(text);
      if (it.len > it.preview.length) {
        const meta = document.createElement('span');
        meta.className = 'clipmeta';
        meta.textContent = `${it.len} caratteri`;
        main.append(meta);
      }
      main.onclick = () => {
        navigator.vibrate?.(10);
        row.classList.add('sent');
        setTimeout(() => row.classList.remove('sent'), 400);
        send({ t: 'clip_paste', id: it.id, mode: clipMode });
      };
      row.append(main);

      if (!it.hasImage) {
        const qrBtn = document.createElement('button');
        qrBtn.type = 'button';
        qrBtn.className = 'mini';
        qrBtn.textContent = 'QR';
        qrBtn.setAttribute('aria-label', 'Mostra QR del testo copiato');
        qrBtn.onclick = (e) => {
          e.stopPropagation();
          window.showQrModal('QR Appunti', it.preview);
        };
        row.append(qrBtn);
      }
      clipList.append(row);
    }
  }

  q('#clip-clear').onclick = async () => {
    const ok = await window.confirmDanger('Svuota appunti', 'Svuotare la cronologia degli appunti del PC?', 'Svuota');
    if (ok) send({ t: 'clip_clear' });
  };

  resetCap();
})();
