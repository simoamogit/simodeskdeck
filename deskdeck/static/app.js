'use strict';
const $ = (s) => document.querySelector(s);
let pinned = [];
let allApps = [];
let reorder = false;

async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', method: opts.method || 'GET' };
  if (opts.body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.body);
  }
  const r = await fetch(path, init);
  if (r.status === 401) { showPair(); throw new Error('Telefono non abbinato'); }
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch { /* corpo non JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = bad ? 'show bad' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 2400);
}

/* ---------- abbinamento ---------- */
async function pair(pin) {
  const r = await fetch('/api/pair', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
  });
  if (!r.ok) {
    let msg = 'Abbinamento non riuscito';
    try { msg = (await r.json()).detail || msg; } catch { /* ignora */ }
    throw new Error(msg);
  }
}

function showPair(msg = '') {
  $('#app').hidden = true;
  $('#picker').hidden = true;
  $('#pair').hidden = false;
  $('#pair-error').textContent = msg;
}

async function showDeck(host) {
  $('#pair').hidden = true;
  $('#app').hidden = false;
  if (host) $('#host').textContent = host;
  await loadDeck();
}

async function init() {
  const pin = new URLSearchParams(location.search).get('pin');
  if (pin) {
    history.replaceState(null, '', location.pathname);
    try { await pair(pin); } catch (e) { showPair(e.message); return; }
  }
  const st = await fetch('/api/status', { credentials: 'same-origin' }).then((r) => r.json());
  if (st.paired) showDeck(st.host); else showPair();
}

/* ---------- disposizione del deck ---------- */
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/* Sceglie quante righe usare perché i tasti occupino tutto lo spazio: le righe hanno un numero
   di tasti bilanciato (es. 5 tasti = 3 + 2) e i tasti si allargano fino a riempire la riga. */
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
  const plan = deckPlan(tiles.length, W, H, gap, 76);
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

/* ---------- deck ---------- */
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
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tile';
  b.dataset.id = a.id;
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = a.name;
  const x = document.createElement('span');
  x.className = 'remove';
  x.setAttribute('role', 'button');
  x.setAttribute('aria-label', `Rimuovi ${a.name} dal deck`);
  x.textContent = '×';
  x.addEventListener('click', (e) => { e.stopPropagation(); removeApp(a.id); });
  b.append(iconEl(a.id, a.name), label, x);
  b.onclick = () => { if (!reorder) launch(a, b); };
  return b;
}

async function launch(a, b) {
  navigator.vibrate?.(12);
  b.classList.add('busy');
  try {
    await api('/api/launch', { method: 'POST', body: { id: a.id } });
    toast(`Richiesta inviata: ${a.name}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    setTimeout(() => b.classList.remove('busy'), 500);
  }
}

async function loadDeck() {
  const apps = await api('/api/apps');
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
    p.textContent = 'Il deck è vuoto. Scegli le app che vuoi avere a portata di dito.';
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

async function savePinned() {
  try { await api('/api/apps/pinned', { method: 'PUT', body: { ids: pinned } }); }
  catch (e) { toast(e.message, true); }
}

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
    name.textContent = a.name;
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

/* ---------- eventi ---------- */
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
  try { await api('/api/logout', { method: 'POST' }); } catch { /* già scollegato */ }
  showPair('Telefono scollegato.');
};

init();
