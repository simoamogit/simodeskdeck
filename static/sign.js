'use strict';
/* Sezione Firma: firme salvate, albero dei PDF, posizionamento sulle pagine e firma in serie (77). */
(() => {
  const q = (s) => document.querySelector(s);
  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  let sigs = [];
  let tab = 'sigs';
  let sub = 'list';
  let visited = false;
  let batchMode = false;
  const selectedPids = new Set();

  const sigUrl = (s) => `/api/signatures/${s.id}/image?v=${s.created}`;
  const sigById = (id) => sigs.find((s) => s.id === id);

  /* ---------- schede ---------- */
  function setTab(t) {
    tab = t;
    document.querySelectorAll('[data-signtab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.signtab === t)));
    q('#sig-manage').hidden = !(t === 'sigs' && sub === 'list');
    q('#sig-draw').hidden = !(t === 'sigs' && sub === 'draw');
    q('#sig-apply').hidden = t !== 'pdf';
    q('#batch-toggle').hidden = t !== 'pdf';
    if (t === 'sigs' && sub === 'draw') requestAnimationFrame(fit);
    if (t === 'pdf') showPdfTab();
  }
  document.querySelectorAll('[data-signtab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.signtab)));

  async function loadSigs() {
    try { sigs = await api('/api/signatures'); } catch (e) { toast(e.message, true); sigs = []; }
  }

  document.addEventListener('viewchange', async (e) => {
    if (e.detail !== 'sign') return;
    await loadSigs();
    renderSigList();
    if (!visited) {
      visited = true;
      tab = sigs.length ? 'pdf' : 'sigs';
    }
    if (!sigs.length) { tab = 'sigs'; sub = 'draw'; prepareDraw(); } else if (sub === 'draw' && !strokes.length) sub = 'list';
    setTab(tab);
  });

  /* ---------- elenco delle firme ---------- */
  function renderSigList() {
    const list = q('#sig-list');
    list.replaceChildren();
    if (!sigs.length) {
      list.append(el('p', 'clip-empty', 'Non hai ancora nessuna firma. Creane una con il dito.'));
      return;
    }
    for (const s of sigs) {
      const row = el('div', 'sigrow');
      const img = el('img');
      img.src = sigUrl(s);
      img.alt = '';
      const name = el('span', 'signame', s.name);
      const ren = el('button', 'mini', 'Rinomina');
      ren.type = 'button';
      ren.onclick = () => renameSig(s);
      const del = el('button', 'mini', 'Elimina');
      del.type = 'button';
      del.onclick = () => deleteSig(s);
      row.append(img, name, ren, del);
      list.append(row);
    }
  }

  async function renameSig(s) {
    const n = await window.promptInput('Rinomina firma', '', s.name, 'Salva');
    if (n === null || !n.trim()) return;
    try { await api(`/api/signatures/${s.id}`, { method: 'PATCH', body: { name: n.trim() } }); }
    catch (e) { toast(e.message, true); return; }
    await loadSigs();
    renderSigList();
  }

  async function deleteSig(s) {
    const ok = await window.confirmDanger('Elimina firma', `Eliminare la firma «${s.name}»?`, 'Elimina');
    if (!ok) return;
    try { await api(`/api/signatures/${s.id}`, { method: 'DELETE' }); }
    catch (e) { toast(e.message, true); return; }
    await loadSigs();
    renderSigList();
    if (!sigs.length) { sub = 'draw'; prepareDraw(); setTab('sigs'); }
  }

  q('#sig-new').onclick = () => { sub = 'draw'; prepareDraw(); setTab('sigs'); };
  q('#sig-cancel').onclick = () => { sub = 'list'; strokes = []; renderSigList(); setTab('sigs'); };

  /* ---------- disegno ---------- */
  const cv = q('#sig-canvas');
  const ctx = cv.getContext('2d');
  const INK = '#16245c';
  let dpr = 1;
  let strokes = [];
  let cur = null, last = null, mid = null;

  function prepareDraw() {
    strokes = [];
    q('#sig-name').value = `Firma ${sigs.length + 1}`;
  }
  function applyStyle() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }
  function clearCanvas() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    applyStyle();
  }
  function dot(p) { ctx.beginPath(); ctx.arc(p.x, p.y, 1.5, 0, Math.PI * 2); ctx.fill(); }
  function redraw() {
    clearCanvas();
    for (const s of strokes) {
      if (s.length === 1) { dot(s[0]); continue; }
      ctx.beginPath();
      ctx.moveTo(s[0].x, s[0].y);
      for (let i = 1; i < s.length - 1; i++) {
        ctx.quadraticCurveTo(s[i].x, s[i].y, (s[i].x + s[i + 1].x) / 2, (s[i].y + s[i + 1].y) / 2);
      }
      ctx.lineTo(s[s.length - 1].x, s[s.length - 1].y);
      ctx.stroke();
    }
  }
  function fit() {
    const r = cv.getBoundingClientRect();
    if (!r.width || !r.height) return;
    dpr = window.devicePixelRatio || 1;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    redraw();
  }
  window.addEventListener('resize', () => { if (!q('#sig-draw').hidden) fit(); });

  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    cv.setPointerCapture(e.pointerId);
    const p = pos(e);
    cur = [p]; strokes.push(cur); last = p; mid = p;
    dot(p);
  });
  cv.addEventListener('pointermove', (e) => {
    if (!cur) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of (evs.length ? evs : [e])) {
      const p = pos(ev);
      cur.push(p);
      const m = { x: (last.x + p.x) / 2, y: (last.y + p.y) / 2 };
      ctx.beginPath();
      ctx.moveTo(mid.x, mid.y);
      ctx.quadraticCurveTo(last.x, last.y, m.x, m.y);
      ctx.stroke();
      mid = m; last = p;
    }
  });
  const endStroke = () => {
    if (!cur) return;
    ctx.beginPath(); ctx.moveTo(mid.x, mid.y); ctx.lineTo(last.x, last.y); ctx.stroke();
    cur = null;
  };
  cv.addEventListener('pointerup', endStroke);
  cv.addEventListener('pointercancel', endStroke);
  q('#sig-clear').onclick = () => { strokes = []; clearCanvas(); };

  function exportPng() {
    const W = cv.width, H = cv.height;
    const d = ctx.getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return null;
    const pad = Math.round(6 * dpr);
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
    x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const k = Math.min(1, 1000 / cw);
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(cw * k));
    out.height = Math.max(1, Math.round(ch * k));
    out.getContext('2d').drawImage(cv, x0, y0, cw, ch, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  q('#sig-save').onclick = async () => {
    const png = exportPng();
    if (!png) { toast('Disegna prima la firma', true); return; }
    try {
      await api('/api/signatures', { method: 'POST', body: { name: q('#sig-name').value, png } });
      strokes = [];
      sub = 'list';
      await loadSigs();
      renderSigList();
      setTab('sigs');
      toast('Firma salvata');
    } catch (e) { toast(e.message, true); }
  };

  /* ---------- albero dei PDF & firma in serie (77) ---------- */
  let tree = null;
  let flat = [];
  const dateFmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
  const sizeFmt = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

  function syncBatchUi() {
    q('#batch-toggle').setAttribute('aria-pressed', String(batchMode));
    const btn = q('#batch-start');
    btn.hidden = !batchMode;
    btn.disabled = selectedPids.size === 0;
    btn.textContent = `Firma selezionati (${selectedPids.size})`;
  }

  q('#batch-toggle').onclick = () => {
    batchMode = !batchMode;
    if (!batchMode) selectedPids.clear();
    syncBatchUi();
    if (tree) renderTree();
  };

  q('#batch-start').onclick = () => {
    const first = flat.find((f) => selectedPids.has(f.id));
    if (first) openDoc(first, [...selectedPids]);
  };

  function showPdfTab() {
    if (!sigs.length) {
      q('#pdf-tree').replaceChildren(el('p', 'clip-empty', 'Crea prima una firma nella scheda «Le mie firme».'));
      return;
    }
    syncBatchUi();
    if (!tree) loadTree(false); else renderTree();
  }

  async function loadTree(force) {
    const box = q('#pdf-tree');
    box.replaceChildren(el('p', 'clip-empty', 'Cerco i PDF sul PC…'));
    try {
      tree = await api(force ? '/api/pdftree/refresh' : '/api/pdftree', force ? { method: 'POST' } : {});
    } catch (e) { box.replaceChildren(el('p', 'clip-empty', e.message)); return; }
    flat = [];
    const walk = (n) => { for (const f of n.f) flat.push({ ...f, dir: n.p }); n.d.forEach(walk); };
    tree.roots.forEach(walk);
    renderTree();
  }
  q('#pdf-refresh').onclick = () => loadTree(true);
  q('#pdf-search').oninput = () => { if (tree) renderTree(); };

  function fileEl(f, showDir) {
    const wrap = el('div', 'pdf-row-wrap');
    if (batchMode) {
      const cb = el('input', 'pdf-batch-cb');
      cb.type = 'checkbox';
      cb.checked = selectedPids.has(f.id);
      cb.setAttribute('aria-label', `Seleziona ${f.name} per firma in serie`);
      cb.onchange = () => {
        if (cb.checked) selectedPids.add(f.id); else selectedPids.delete(f.id);
        syncBatchUi();
      };
      wrap.append(cb);
    }
    const b = el('button', 'pdfitem');
    b.type = 'button';
    const meta = [dateFmt.format(new Date(f.mtime * 1000)), sizeFmt(f.size)];
    if (showDir) meta.unshift(f.dir);
    b.append(el('span', 'pdfname', f.name), el('span', 'pdfmeta', meta.join(' · ')));
    b.onclick = () => {
      if (batchMode) {
        if (selectedPids.has(f.id)) selectedPids.delete(f.id); else selectedPids.add(f.id);
        syncBatchUi();
        renderTree();
      } else {
        openDoc(f);
      }
    };
    wrap.append(b);
    return wrap;
  }

  function nodeEl(n, open) {
    const wrap = el('div', 'tnode');
    const head = el('button', 'thead');
    head.type = 'button';
    head.append(el('span', 'chev', '›'), el('span', 'tname', n.n), el('span', 'tcount', String(n.c)));
    const body = el('div', 'tbody');
    let built = false;
    const build = () => {
      if (built) return;
      built = true;
      n.d.forEach((d) => body.append(nodeEl(d, false)));
      n.f.forEach((f) => body.append(fileEl(f, false)));
    };
    const set = (o) => { body.hidden = !o; head.setAttribute('aria-expanded', String(o)); if (o) build(); };
    head.onclick = () => set(body.hidden);
    set(!!open);
    wrap.append(head, body);
    return wrap;
  }

  function renderTree() {
    const box = q('#pdf-tree');
    box.replaceChildren();
    if (!tree.roots.length) {
      box.append(el('p', 'clip-empty', 'Non trovo PDF nella cartella Home né nei dischi collegati al PC.'));
      return;
    }
    const term = q('#pdf-search').value.trim().toLowerCase();
    if (term) {
      const hits = flat.filter((f) => f.name.toLowerCase().includes(term)).slice(0, 80);
      if (!hits.length) box.append(el('p', 'clip-empty', 'Nessun PDF con questo nome.'));
      hits.forEach((f) => box.append(fileEl(f, true)));
      return;
    }
    const recent = [...flat].sort((a, b) => b.mtime - a.mtime).slice(0, 5);
    box.append(el('h3', 'tsection', 'Recenti'));
    recent.forEach((f) => box.append(fileEl(f, true)));
    box.append(el('h3', 'tsection', 'Cartelle'));
    tree.roots.forEach((r, i) => box.append(nodeEl(r, i === 0)));
    box.append(el('p', 'tfoot', `${tree.total} PDF trovati`));
  }

  /* ---------- posizionamento ---------- */
  let doc = null;
  let batchPids = null;
  let page = 0;
  let placements = [];
  let selected = null;
  let uidCounter = 0;
  const box = q('#page-box');
  const pageImg = q('#page-img');

  async function openDoc(f, batchList = null) {
    try {
      const info = await api(`/api/pdf/${f.id}/info`);
      doc = { id: f.id, name: info.name, pages: info.pages };
      batchPids = batchList;
    } catch (e) { toast(e.message, true); return; }
    placements = [];
    selected = null;
    page = 0;
    q('#place-title').textContent = batchPids ? `Serie (${batchPids.length} PDF) · ${doc.name}` : doc.name;
    renderChips();
    q('#sign-place').hidden = false;
    loadPage();
  }

  function renderChips() {
    const wrap = q('#sig-chips');
    wrap.replaceChildren();
    for (const s of sigs) {
      const b = el('button', 'chip');
      b.type = 'button';
      const img = el('img');
      img.src = sigUrl(s);
      img.alt = '';
      b.append(img, el('span', '', s.name));
      b.onclick = () => addPlacement(s);
      wrap.append(b);
    }
  }

  function loadPage() {
    q('#page-num').textContent = `${page + 1} / ${doc.pages}`;
    box.classList.add('loading');
    pageImg.src = `/api/pdf/${doc.id}/page/${page}?w=1000`;
    q('#page-scroll').scrollTop = 0;
    renderOverlays();
  }
  pageImg.onload = () => { box.classList.remove('loading'); renderOverlays(); };
  pageImg.onerror = () => toast('Impossibile mostrare la pagina', true);

  function hFrac(p) {
    const s = sigById(p.sig);
    const r = pageImg.getBoundingClientRect();
    return s && r.height ? (p.w * r.width * s.h / s.w) / r.height : 0.1;
  }

  function addPlacement(s) {
    const onPage = placements.filter((p) => p.page === page).length;
    const p = { uid: ++uidCounter, page, sig: s.id, x: 0, y: 0, w: s.w / s.h > 1.6 ? 0.3 : 0.18 };
    p.x = clamp(0.64 - (s.w / s.h > 1.6 ? 0 : 0.04), 0, 1 - p.w);
    p.y = clamp(0.88 - hFrac(p) - onPage * 0.13, 0, 1);
    placements.push(p);
    selected = p.uid;
    renderOverlays();
  }

  function layout(node, p) {
    node.style.left = `${p.x * 100}%`;
    node.style.top = `${p.y * 100}%`;
    node.style.width = `${p.w * 100}%`;
  }

  function renderOverlays() {
    box.querySelectorAll('.sig-ov').forEach((n) => n.remove());
    for (const p of placements) {
      if (p.page !== page) continue;
      const s = sigById(p.sig);
      if (!s) continue;
      const node = el('div', 'sig-ov' + (p.uid === selected ? ' sel' : ''));
      node.dataset.uid = p.uid;
      const img = el('img');
      img.src = sigUrl(s);
      img.alt = s.name;
      img.draggable = false;
      const handle = el('span', 'sig-handle');
      node.append(img, handle);
      layout(node, p);
      node.addEventListener('pointerdown', (e) => {
        if (e.target === handle) return;
        e.preventDefault();
        select(p.uid);
        node.setPointerCapture(e.pointerId);
        drag = { kind: 'move', uid: p.uid, sx: e.clientX, sy: e.clientY, p0: { ...p } };
      });
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        select(p.uid);
        handle.setPointerCapture(e.pointerId);
        drag = { kind: 'size', uid: p.uid, sx: e.clientX, sy: e.clientY, p0: { ...p } };
      });
      box.append(node);
    }
    syncControls();
  }

  function select(uid) {
    selected = uid;
    box.querySelectorAll('.sig-ov').forEach((n) => n.classList.toggle('sel', Number(n.dataset.uid) === uid));
    syncControls();
  }

  function syncControls() {
    q('#place-remove').disabled = !placements.some((p) => p.uid === selected && p.page === page);
    const n = placements.length;
    const btn = q('#place-apply');
    btn.disabled = n === 0;
    btn.textContent = batchPids ? `Applica a ${batchPids.length} PDF` : (n > 1 ? `Applica (${n})` : 'Applica');
  }

  q('#place-remove').onclick = () => {
    placements = placements.filter((p) => p.uid !== selected);
    selected = null;
    renderOverlays();
  };
  box.addEventListener('pointerdown', (e) => {
    if (e.target === pageImg && selected !== null) { selected = null; renderOverlays(); }
  });
  q('#page-prev').onclick = () => { if (doc && page > 0) { page--; selected = null; loadPage(); } };
  q('#page-next').onclick = () => { if (doc && page < doc.pages - 1) { page++; selected = null; loadPage(); } };
  q('#place-close').onclick = () => { q('#sign-place').hidden = true; doc = null; batchPids = null; };

  let drag = null;
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = placements.find((x) => x.uid === drag.uid);
    const node = box.querySelector(`.sig-ov[data-uid="${drag.uid}"]`);
    if (!p || !node) return;
    const r = pageImg.getBoundingClientRect();
    const dx = (e.clientX - drag.sx) / r.width;
    const dy = (e.clientY - drag.sy) / r.height;
    if (drag.kind === 'move') {
      p.x = clamp(drag.p0.x + dx, 0, 1 - p.w);
      p.y = clamp(drag.p0.y + dy, 0, 1 - hFrac(p));
    } else {
      const s = sigById(p.sig);
      const maxW = Math.min(1 - p.x, (1 - p.y) * r.height * (s.w / s.h) / r.width);
      p.w = clamp(drag.p0.w + dx, 0.05, Math.max(0.05, maxW));
    }
    layout(node, p);
  });
  const endDrag = () => { drag = null; };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  /* ---------- applicazione singola e in serie ---------- */
  let result = null;
  q('#place-apply').onclick = async () => {
    const btn = q('#place-apply');
    btn.disabled = true;
    btn.textContent = 'Attendi…';
    const plBody = placements.map((p) => ({ page: p.page, x: p.x, y: p.y, w: p.w, sig: p.sig }));
    try {
      if (batchPids && batchPids.length > 0) {
        const res = await api('/api/pdf/batch-sign', { method: 'POST', body: { pids: batchPids, placements: plBody } });
        q('#sign-place').hidden = true;
        doc = null;
        batchPids = null;
        selectedPids.clear();
        batchMode = false;
        syncBatchUi();
        q('#done-title').textContent = `${res.items.length} PDF firmati in serie`;
        q('#done-name').textContent = res.items.map((i) => i.name).join(', ');
        q('#done-dir').textContent = 'Salvati nelle rispettive cartelle';
        q('#done-open').hidden = true;
        q('#done-dl').hidden = true;
        const bl = q('#done-batch-list');
        bl.hidden = false;
        bl.replaceChildren();
        for (const item of res.items) {
          const a = el('a', 'btn', `Scarica ${item.name}`);
          a.href = `/api/pdf/${item.id}/download`;
          a.download = item.name;
          bl.append(a);
        }
        q('#sign-done').hidden = false;
        tree = null;
      } else {
        result = await api(`/api/pdf/${doc.id}/sign`, { method: 'POST', body: { placements: plBody } });
        q('#sign-place').hidden = true;
        doc = null;
        q('#done-title').textContent = 'PDF firmato';
        q('#done-name').textContent = result.name;
        q('#done-dir').textContent = `Salvato in ${result.dir}`;
        q('#done-open').hidden = false;
        q('#done-dl').hidden = false;
        q('#done-batch-list').hidden = true;
        const dl = q('#done-dl');
        dl.href = `/api/pdf/${result.id}/download`;
        dl.download = result.name;
        q('#sign-done').hidden = false;
        tree = null;
      }
    } catch (e) {
      toast(e.message, true);
      syncControls();
    }
  };
  q('#done-open').onclick = async () => {
    try { await api(`/api/pdf/${result.id}/open`, { method: 'POST' }); toast('Aperto sul PC'); }
    catch (e) { toast(e.message, true); }
  };
  q('#done-close').onclick = () => { q('#sign-done').hidden = true; if (tab === 'pdf') showPdfTab(); };
})();
