'use strict';
const $ = (s) => document.querySelector(s);
let pinned = [];
let pinnedItems = [];
let allApps = [];
let reorder = false;
let lastSysState = null;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', method: opts.method || 'GET' };
  if (opts.body !== undefined) {
    if (opts.body instanceof FormData) {
      init.body = opts.body;
    } else {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(opts.body);
    }
  }
  const r = await fetch(path, init);
  if (r.status === 401) { showPair(); throw new Error('Telefono non abbinato'); }
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch { /* non JSON */ }
    throw new Error(msg);
  }
  const ct = r.headers.get('content-type') || '';
  return ct.includes('application/json') ? r.json() : r.text();
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = bad ? 'show bad' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 2600);
}

/* ---------- modal conferma (7, 57, 94) ---------- */
function confirmDanger(title, msg, okLabel = 'Conferma') {
  return new Promise((resolve) => {
    const modal = $('#confirm-modal');
    $('#confirm-title').textContent = title;
    $('#confirm-msg').textContent = msg;
    const okBtn = $('#confirm-ok');
    const cancelBtn = $('#confirm-cancel');
    okBtn.textContent = okLabel;
    modal.hidden = false;
    const finish = (val) => {
      modal.hidden = true;
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      resolve(val);
    };
    okBtn.onclick = () => finish(true);
    cancelBtn.onclick = () => finish(false);
  });
}
window.confirmDanger = confirmDanger;

function promptInput(title, msg = '', defaultValue = '', okLabel = 'Conferma') {
  return new Promise((resolve) => {
    const modal = $('#prompt-modal');
    const form = $('#prompt-form');
    const inp = $('#prompt-input');
    const msgEl = $('#prompt-msg');
    $('#prompt-title').textContent = title;
    msgEl.textContent = msg;
    msgEl.hidden = !msg;
    inp.value = defaultValue;
    $('#prompt-ok').textContent = okLabel;
    modal.hidden = false;
    setTimeout(() => { inp.focus(); inp.select(); }, 10);
    const finish = (val) => {
      modal.hidden = true;
      form.onsubmit = null;
      $('#prompt-cancel').onclick = null;
      resolve(val);
    };
    form.onsubmit = (e) => { e.preventDefault(); finish(inp.value); };
    $('#prompt-cancel').onclick = () => finish(null);
  });
}
window.promptInput = promptInput;

/* ---------- modal QR (46, 56, 168) ---------- */
async function showQrModal(title, text) {
  const modal = $('#qr-modal');
  $('#qr-title').textContent = title;
  $('#qr-text').textContent = text;
  $('#qr-box').innerHTML = '<span class="muted">Genero QR…</span>';
  modal.hidden = false;
  try {
    const svg = await api('/api/qr?text=' + encodeURIComponent(text));
    $('#qr-box').innerHTML = svg;
  } catch (e) {
    $('#qr-box').textContent = e.message;
  }
  $('#qr-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copiato negli appunti del telefono');
    } catch {
      toast('Copia non disponibile qui', true);
    }
  };
  $('#qr-close').onclick = () => { modal.hidden = true; };
}
window.showQrModal = showQrModal;

/* ---------- tema e aspetto (19, 154) ---------- */
const prefStore = {
  get(k, d) { try { const v = localStorage.getItem('dd.' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('dd.' + k, v); } catch { /* ignore */ } },
};

function applyAppearance() {
  const theme = prefStore.get('theme', 'dark');
  const accent = prefStore.get('accent', '#6d8dff');
  const shape = prefStore.get('shape', 'rounded');
  const tileSize = prefStore.get('tilesize', 'md');
  const deckBg = prefStore.get('deckbg', 'default');

  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.shape = shape;
  root.dataset.size = tileSize;
  root.dataset.deckBg = deckBg;
  root.style.setProperty('--accent', accent);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.content = theme === 'light' ? '#f1f4f8' : '#1a1e23';

  document.querySelectorAll('[data-apptheme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.apptheme === theme)));
  document.querySelectorAll('.swatch').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.accent === accent)));
  document.querySelectorAll('[data-shape]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.shape === shape)));
  document.querySelectorAll('[data-tilesize]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tilesize === tileSize)));
  document.querySelectorAll('[data-deckbg]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.deckbg === deckBg)));
  requestAnimationFrame(layoutDeck);
}

document.querySelectorAll('[data-apptheme]').forEach((b) => {
  b.onclick = () => { prefStore.set('theme', b.dataset.apptheme); applyAppearance(); };
});
document.querySelectorAll('.swatch').forEach((b) => {
  b.onclick = () => { prefStore.set('accent', b.dataset.accent); applyAppearance(); };
});
document.querySelectorAll('[data-shape]').forEach((b) => {
  b.onclick = () => { prefStore.set('shape', b.dataset.shape); applyAppearance(); };
});
document.querySelectorAll('[data-tilesize]').forEach((b) => {
  b.onclick = () => { prefStore.set('tilesize', b.dataset.tilesize); applyAppearance(); };
});
document.querySelectorAll('[data-deckbg]').forEach((b) => {
  b.onclick = () => { prefStore.set('deckbg', b.dataset.deckbg); applyAppearance(); };
});

/* ---------- abbinamento ---------- */
async function pair(pin) {
  const r = await fetch('/api/pair', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
  });
  if (!r.ok) {
    let msg = 'Abbinamento non riuscito';
    try { msg = (await r.json()).detail || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
}

function showPair(msg = '') {
  $('#app').hidden = true;
  $('#picker').hidden = true;
  $('#pair').hidden = false;
  $('#pair-error').textContent = msg;
}
window.showPair = showPair;

async function showDeck(st) {
  $('#pair').hidden = true;
  $('#app').hidden = false;
  if (st.host) $('#host').textContent = st.host;
  await loadDeck();
  await loadSettingsForm();
  if (window.ensureWsConnected) window.ensureWsConnected();
  const params = new URLSearchParams(location.search);
  const autoStart = params.get('autostart') === '1';
  if (params.get('shared') === '1') {
    history.replaceState(null, '', location.pathname);
    toast('Contenuto condiviso ricevuto sul PC');
    if (window.showView) window.showView('clip');
  }
  if (!st.wizardDone && !autoStart && !prefStore.get('wizardLocalDone', '')) {
    openWizard();
  }
}

async function init() {
  applyAppearance();
  const pin = new URLSearchParams(location.search).get('pin');
  if (pin) {
    history.replaceState(null, '', location.pathname);
    try { await pair(pin); } catch (e) { showPair(e.message); return; }
  }
  const st = await fetch('/api/status', { credentials: 'same-origin' }).then((r) => r.json());
  if (st.paired) showDeck(st); else showPair();
}

/* ---------- disposizione del deck ---------- */
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

function deckPlan(n, W, H, gap, min) {
  let best = null;
  for (let rows = 1; rows <= n; rows++) {
    const base = Math.floor(n / rows), extra = n % rows;
    const widest = extra ? base + 1 : base;
    const cellH = (H - gap * (rows - 1)) / rows;
    const size = Math.min((W - gap * (widest - 1)) / widest, cellH);
    if (!best || size > best.size) {
      const counts = Array.from({ length: rows }, (_, i) => (i < extra ? base + 1 : base));
      best = { counts, size, cellH };
    }
  }
  if (best.size >= min) return best;
  return { scroll: true, cols: Math.max(1, Math.floor((W + gap) / (min + gap))) };
}

function layoutDeck() {
  const deck = $('#deck');
  const tiles = [...deck.querySelectorAll('.tile')];
  if (!tiles.length || deck.hidden) return;
  const cs = getComputedStyle(deck);
  const W = deck.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const H = deck.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (W <= 0 || H <= 0) return;
  const gap = 12;
  const sz = prefStore.get('tilesize', 'md');
  const min = sz === 'sm' ? 62 : sz === 'lg' ? 104 : 78;
  const plan = deckPlan(tiles.length, W, H, gap, min);
  if (plan.scroll) {
    const size = (W - gap * (plan.cols - 1)) / plan.cols;
    deck.style.gridTemplateColumns = `repeat(${plan.cols}, 1fr)`;
    deck.style.gridTemplateRows = '';
    deck.style.gridAutoRows = `${size}px`;
    deck.classList.add('scroll');
    for (const t of tiles) { t.style.gridColumn = ''; t.style.setProperty('--s', `${size}px`); }
    return;
  }
  const distinct = [...new Set(plan.counts)];
  const L = distinct.reduce((a, c) => (a * c) / gcd(a, c), 1);
  deck.style.gridTemplateColumns = `repeat(${L}, 1fr)`;
  deck.style.gridTemplateRows = `repeat(${plan.counts.length}, 1fr)`;
  deck.style.gridAutoRows = '';
  deck.classList.remove('scroll');
  let i = 0;
  for (const c of plan.counts) {
    const size = Math.min((W - gap * (c - 1)) / c, plan.cellH);
    for (let k = 0; k < c; k++, i++) {
      tiles[i].style.gridColumn = `span ${L / c}`;
      tiles[i].style.setProperty('--s', `${size}px`);
    }
  }
}
new ResizeObserver(() => layoutDeck()).observe($('#deck'));

/* ---------- deck (5, 9, 10, 11, 58) ---------- */
function iconEl(id, name) {
  const img = new Image();
  img.alt = '';
  img.loading = 'lazy';
  img.src = `/api/icon/${encodeURIComponent(id)}`;
  img.onerror = () => {
    const f = document.createElement('span');
    f.className = 'fallback';
    f.textContent = name.trim().charAt(0).toUpperCase();
    img.replaceWith(f);
  };
  return img;
}

function tile(a) {
  const wrap = document.createElement('div');
  wrap.className = 'tile';
  wrap.dataset.id = a.id;
  wrap.dataset.kind = a.kind || 'app';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tile-btn';

  if (a.kind === 'toggle') {
    wrap.classList.toggle('toggle-on', !!a.toggleOn);
    btn.setAttribute('aria-pressed', String(!!a.toggleOn));
    const badge = document.createElement('span');
    badge.className = 'toggle-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = a.toggleOn ? 'ON' : 'OFF';
    wrap.append(badge);
  } else if (a.kind === 'app') {
    if (a.running) {
      const dot = document.createElement('span');
      dot.className = 'running-dot';
      dot.setAttribute('aria-hidden', 'true');
      wrap.append(dot);
      btn.setAttribute('aria-label', `${a.name} (in esecuzione)`);
    }
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'tile-more';
    more.setAttribute('aria-label', `Opzioni per ${a.name}`);
    more.textContent = '⋯';
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      openAppActions(a);
    });
    wrap.append(more);
  }

  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = a.name;

  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'remove';
  x.setAttribute('aria-label', `Rimuovi ${a.name} dal deck`);
  x.textContent = '×';
  x.addEventListener('click', (e) => { e.stopPropagation(); removeApp(a.id); });

  btn.append(iconEl(a.id, a.name), label);
  btn.onclick = () => { if (!reorder) launch(a, wrap); };
  wrap.prepend(btn);
  wrap.append(x);
  return wrap;
}

async function launch(a, b) {
  navigator.vibrate?.(12);
  b.classList.add('busy');
  try {
    const res = await api('/api/launch', { method: 'POST', body: { id: a.id } });
    if (res.kind === 'choose_window') {
      openAppActions(a, res.windows || []);
      return;
    }
    toast(res.label || `Richiesta inviata: ${a.name}`);
    if (res.kind === 'folder' && res.path && window.openPcFolder) {
      window.openPcFolder(res.path);
    }
    await loadDeck();
  } catch (e) {
    toast(e.message, true);
  } finally {
    setTimeout(() => b.classList.remove('busy'), 450);
  }
}

async function loadDeck() {
  const apps = await api('/api/apps');
  pinnedItems = apps;
  pinned = apps.map((a) => a.id);
  const deck = $('#deck');
  deck.replaceChildren();
  deck.removeAttribute('style');
  deck.classList.remove('scroll');
  $('#reorder-btn').disabled = !apps.length;
  if (!apps.length) {
    setReorder(false);
    const box = document.createElement('div');
    box.className = 'empty';
    const p = document.createElement('p');
    p.textContent = 'Il deck è vuoto. Scegli app, interruttori o cartelle da avere a portata di dito.';
    const btn = document.createElement('button');
    btn.textContent = 'Scegli app';
    btn.onclick = () => openPicker();
    box.append(p, btn);
    deck.append(box);
    return;
  }
  for (const a of apps) deck.append(tile(a));
  deck.classList.toggle('reorder', reorder);
  requestAnimationFrame(layoutDeck);
}
window.loadDeck = loadDeck;

function syncDeckFromSys(sys) {
  lastSysState = sys;
  const running = new Set(sys.runningApps || []);
  const toggles = sys.toggles || {};
  document.querySelectorAll('#deck .tile').forEach((node) => {
    const id = node.dataset.id;
    const kind = node.dataset.kind;
    const btn = node.querySelector('.tile-btn');
    if (kind === 'toggle') {
      const on = !!toggles[id];
      node.classList.toggle('toggle-on', on);
      if (btn) btn.setAttribute('aria-pressed', String(on));
      const badge = node.querySelector('.toggle-badge');
      if (badge) badge.textContent = on ? 'ON' : 'OFF';
    } else if (kind === 'app') {
      const isRun = running.has(id);
      const existingDot = node.querySelector('.running-dot');
      if (isRun && !existingDot) {
        const dot = document.createElement('span');
        dot.className = 'running-dot';
        dot.setAttribute('aria-hidden', 'true');
        node.append(dot);
      } else if (!isRun && existingDot) {
        existingDot.remove();
      }
      const lbl = node.querySelector('.label')?.textContent || id;
      if (btn) {
        if (isRun) btn.setAttribute('aria-label', `${lbl} (in esecuzione)`);
        else btn.removeAttribute('aria-label');
      }
    }
  });
}
document.addEventListener('sysstate', (e) => syncDeckFromSys(e.detail));

function openAppActions(a, explicitWindows = null) {
  const modal = $('#app-actions-modal');
  $('#app-act-title').textContent = a.name;

  let wins = Array.isArray(explicitWindows) ? explicitWindows : (Array.isArray(a.windows) ? a.windows : []);
  if (!wins.length && lastSysState?.windows?.length) {
    const shortId = a.id.split('.').pop().toLowerCase();
    wins = lastSysState.windows.filter((w) => {
      const widApp = String(w.appId || '').toLowerCase();
      return widApp === a.id.toLowerCase() || widApp === shortId || w.title.toLowerCase().includes(a.name.toLowerCase());
    });
  }

  const isRun = (lastSysState?.runningApps || []).includes(a.id) || a.running || wins.length > 0;
  const winBox = $('#app-act-windows');
  winBox.replaceChildren();
  winBox.hidden = wins.length === 0;
  for (const w of wins) {
    const row = document.createElement('div');
    row.className = 'item-row';
    const main = document.createElement('div');
    main.className = 'item-row-main';
    const ttl = document.createElement('span');
    ttl.className = 'item-row-title';
    ttl.textContent = w.title || a.name;
    const sub = document.createElement('span');
    sub.className = 'item-row-sub';
    sub.textContent = `Desktop ${w.desktop || 1}${w.focused ? ' · Attiva' : w.minimized ? ' · Minimizzata' : ''}`;
    main.append(ttl, sub);

    const btns = document.createElement('div');
    btns.className = 'mini-bar';
    const fBtn = document.createElement('button');
    fBtn.type = 'button';
    fBtn.className = 'mini primary-mini';
    fBtn.textContent = 'Davanti';
    fBtn.onclick = async () => {
      modal.hidden = true;
      const r = await api('/api/launch', { method: 'POST', body: { id: a.id, windowId: w.id } });
      toast(r.label || `In primo piano: ${w.title}`);
      await loadDeck();
    };
    const cBtn = document.createElement('button');
    cBtn.type = 'button';
    cBtn.className = 'mini danger';
    cBtn.textContent = '×';
    cBtn.setAttribute('aria-label', `Chiudi ${w.title}`);
    cBtn.onclick = async () => {
      await api('/api/system/cmd', { method: 'POST', body: { cmd: 'window_close', id: w.id } });
      modal.hidden = true;
      toast(`Chiusa finestra: ${w.title}`);
      await loadDeck();
    };
    btns.append(fBtn, cBtn);
    row.append(main, btns);
    winBox.append(row);
  }

  const focusBtn = $('#app-act-focus');
  const newBtn = $('#app-act-new');
  if (wins.length >= 2) {
    focusBtn.hidden = true;
  } else {
    focusBtn.hidden = false;
    focusBtn.textContent = isRun ? 'Porta in primo piano' : 'Avvia app';
  }
  newBtn.hidden = a.kind !== 'app';
  $('#app-act-close').disabled = !isRun;
  $('#app-act-kill').disabled = !isRun;
  modal.hidden = false;

  focusBtn.onclick = async () => {
    modal.hidden = true;
    const r = await api('/api/launch', { method: 'POST', body: { id: a.id, windowId: wins[0]?.id } });
    toast(r.label || (isRun ? `Portata in primo piano: ${a.name}` : `Avviata: ${a.name}`));
    await loadDeck();
  };
  newBtn.onclick = async () => {
    modal.hidden = true;
    const r = await api('/api/launch', { method: 'POST', body: { id: a.id, newWindow: true } });
    toast(r.label || `Nuova finestra: ${a.name}`);
    await loadDeck();
  };
  $('#app-act-close').onclick = async () => {
    modal.hidden = true;
    await api(`/api/apps/${encodeURIComponent(a.id)}/close`, { method: 'POST', body: { force: false } });
    toast(`Chiusa: ${a.name}`);
    await loadDeck();
  };
  $('#app-act-kill').onclick = async () => {
    modal.hidden = true;
    const ok = await confirmDanger('Forza chiusura', `Terminare forzatamente ${a.name}? Eventuali dati non salvati andranno persi.`, 'Forza chiusura');
    if (!ok) return;
    await api(`/api/apps/${encodeURIComponent(a.id)}/close`, { method: 'POST', body: { force: true } });
    toast(`Chiusura forzata: ${a.name}`);
    await loadDeck();
  };
  $('#app-act-unpin').onclick = async () => {
    modal.hidden = true;
    await removeApp(a.id);
  };
  $('#app-act-cancel').onclick = () => { modal.hidden = true; };
}

async function savePinned() {
  try { await api('/api/apps/pinned', { method: 'PUT', body: { ids: pinned } }); }
  catch (e) { toast(e.message, true); }
}

async function pinToDeck(id) {
  if (!pinned.includes(id)) {
    pinned.push(id);
    await savePinned();
    await loadDeck();
  }
}
window.pinToDeck = pinToDeck;

async function removeApp(id) {
  pinned = pinned.filter((i) => i !== id);
  await savePinned();
  await loadDeck();
}

/* ---------- riordino con trascinamento ---------- */
function setReorder(on) {
  reorder = on;
  $('#deck').classList.toggle('reorder', on);
  $('#app').classList.toggle('reordering', on);
  $('#reorder-btn').textContent = on ? 'Fine' : 'Riordina';
}
window.setReorder = setReorder;
$('#reorder-btn').onclick = () => setReorder(!reorder);

let drag = null;
$('#deck').addEventListener('pointerdown', (e) => {
  if (!reorder || e.button > 0) return;
  const t = e.target.closest('.tile');
  if (!t || e.target.closest('.remove')) return;
  drag = { t, id: e.pointerId, sx: e.clientX, sy: e.clientY, active: false, ghost: null, r: t.getBoundingClientRect() };
  t.setPointerCapture(e.pointerId);
});
$('#deck').addEventListener('contextmenu', (e) => { if (reorder) e.preventDefault(); });

window.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
  const deck = $('#deck');
  if (!drag.active) {
    if (Math.hypot(dx, dy) < 8) return;
    drag.active = true;
    const g = drag.t.cloneNode(true);
    g.classList.add('ghost');
    g.style.gridColumn = '';
    g.style.width = `${drag.r.width}px`;
    g.style.height = `${drag.r.height}px`;
    document.body.append(g);
    drag.ghost = g;
    drag.t.classList.add('dragging');
  }
  drag.ghost.style.transform = `translate(${drag.r.left + dx}px, ${drag.r.top + dy}px)`;
  if (deck.classList.contains('scroll')) {
    const r = deck.getBoundingClientRect();
    if (e.clientY < r.top + 50) deck.scrollTop -= 14;
    else if (e.clientY > r.bottom - 50) deck.scrollTop += 14;
  }
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.tile:not(.ghost)');
  if (over && over !== drag.t && over.parentElement === deck) {
    const order = [...deck.children];
    if (order.indexOf(drag.t) < order.indexOf(over)) over.after(drag.t); else over.before(drag.t);
    layoutDeck();
  }
});

async function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  drag = null;
  d.ghost?.remove();
  d.t.classList.remove('dragging');
  if (d.active) {
    pinned = [...$('#deck').querySelectorAll('.tile')].map((t) => t.dataset.id);
    await savePinned();
  }
}
window.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);

/* ---------- scelta app ---------- */
async function openPicker(refresh = false) {
  try {
    allApps = await api('/api/apps/all' + (refresh ? '?refresh=1' : ''));
  } catch (e) { toast(e.message, true); return; }
  $('#picker').hidden = false;
  renderPicker();
}

function renderPicker() {
  const q = $('#search').value.trim().toLowerCase();
  const list = $('#picker-list');
  list.replaceChildren();
  for (const a of allApps) {
    if (q && !a.name.toLowerCase().includes(q)) continue;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'row';
    row.setAttribute('aria-pressed', String(pinned.includes(a.id)));
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = a.kind === 'toggle' ? `${a.name} (Interruttore)` : a.kind === 'folder' ? `${a.name} (Cartella)` : a.name;
    const check = document.createElement('span');
    check.className = 'check';
    row.append(iconEl(a.id, a.name), name, check);
    row.onclick = () => togglePin(a.id, row);
    list.append(row);
  }
}

async function togglePin(id, row) {
  const i = pinned.indexOf(id);
  if (i >= 0) pinned.splice(i, 1); else pinned.push(id);
  row.setAttribute('aria-pressed', String(i < 0));
  await savePinned();
}

async function closePicker() {
  $('#picker').hidden = true;
  await loadDeck();
}

/* ---------- impostazioni PC (160) & tray (168) ---------- */
async function loadSettingsForm() {
  try {
    const s = await api('/api/settings');
    $('#set-host').value = s.hostName || '';
    $('#set-port').value = String(s.port || 3000);
    $('#set-roots').value = s.pdfRoots || '';
    $('#set-pdfapp').value = s.pdfApp || 'pdfcraft';
    $('#set-layout').value = s.keyboardLayout || 'it';
    if (s.hostName) $('#host').textContent = s.hostName;
  } catch { /* ignore */ }
}

$('#pc-settings-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const updated = await api('/api/settings', {
      method: 'PUT',
      body: {
        hostName: $('#set-host').value,
        port: Number($('#set-port').value),
        pdfRoots: $('#set-roots').value,
        pdfApp: $('#set-pdfapp').value,
        keyboardLayout: $('#set-layout').value,
      },
    });
    $('#host').textContent = updated.hostName;
    toast('Impostazioni salvate');
  } catch (err) {
    toast(err.message, true);
  }
};

$('#settings-btn').onclick = () => { if (window.showView) window.showView('settings'); };
$('#show-pair-qr').onclick = async () => {
  const info = await api('/api/local/pairing');
  showQrModal('QR Abbinamento', location.origin + info.url);
};
$('#settings-logout').onclick = async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
  showPair('Telefono scollegato.');
};

$('#tray-btn').onclick = () => {
  const modal = $('#tray-modal');
  const paused = !!lastSysState?.tray?.paused;
  $('#tray-status-text').textContent = paused ? 'Stato: In pausa' : 'Stato: Attivo';
  $('#tray-last-event').textContent = lastSysState?.tray?.lastEvent || '';
  $('#tray-pause-btn').textContent = paused ? 'Riprendi controllo remoto' : 'Metti in pausa controllo';
  modal.hidden = false;
};
$('#tray-close-btn').onclick = () => { $('#tray-modal').hidden = true; };
$('#tray-pause-btn').onclick = () => {
  window.wsSend?.({ t: 'sys_cmd', cmd: 'tray_pause' });
  $('#tray-modal').hidden = true;
};
$('#tray-qr-btn').onclick = async () => {
  $('#tray-modal').hidden = true;
  const info = await api('/api/local/pairing');
  showQrModal('QR Abbinamento', location.origin + info.url);
};
$('#tray-exit-btn').onclick = async () => {
  $('#tray-modal').hidden = true;
  const ok = await confirmDanger('Esci dalla sessione', 'Scollegare questo telefono dal PC?', 'Scollega');
  if (!ok) return;
  try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
  showPair('Sessione chiusa.');
};

/* ---------- configurazione guidata primo avvio (161) ---------- */
let wizStep = 1;
function renderWizardStep() {
  [1, 2, 3].forEach((n) => { $(`#wiz-step-${n}`).hidden = n !== wizStep; });
  $('#wiz-next').textContent = wizStep === 3 ? 'Inizia' : 'Avanti';
}
function openWizard() {
  wizStep = 1;
  $('#wiz-host').value = $('#set-host').value || 'DeskDeck-PC';
  $('#wiz-layout').value = $('#set-layout').value || 'it';
  $('#wiz-roots').value = $('#set-roots').value || '';
  renderWizardStep();
  $('#wizard-modal').hidden = false;
}
document.querySelectorAll('[data-wiztheme]').forEach((b) => {
  b.onclick = () => {
    const th = b.dataset.wiztheme;
    prefStore.set('theme', th);
    applyAppearance();
    document.querySelectorAll('[data-wiztheme]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.wiztheme === th)));
  };
});
async function finishWizard() {
  prefStore.set('wizardLocalDone', '1');
  $('#wizard-modal').hidden = true;
  try {
    const updated = await api('/api/settings', {
      method: 'PUT',
      body: {
        hostName: $('#wiz-host').value,
        keyboardLayout: $('#wiz-layout').value,
        pdfRoots: $('#wiz-roots').value,
        wizardDone: true,
      },
    });
    $('#host').textContent = updated.hostName;
    loadSettingsForm();
  } catch { /* ignore */ }
}
$('#wiz-next').onclick = () => {
  if (wizStep < 3) { wizStep += 1; renderWizardStep(); }
  else finishWizard();
};
$('#wiz-skip').onclick = () => finishWizard();
$('#rerun-wizard').onclick = () => openWizard();

/* ---------- eventi base ---------- */
$('#pair-form').onsubmit = async (e) => {
  e.preventDefault();
  try { await pair($('#pin').value.trim()); await init(); }
  catch (err) { $('#pair-error').textContent = err.message; }
};
$('#edit-btn').onclick = () => openPicker();
$('#picker-close').onclick = closePicker;
$('#refresh').onclick = () => openPicker(true);
$('#search').oninput = renderPicker;
$('#logout').onclick = async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
  showPair('Telefono scollegato.');
};

init();
