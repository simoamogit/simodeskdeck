'use strict';
/* Sezione File: esplora cartelle del PC, carica/scarica, anteprima, ricerca, link temporanei, rinomina/sposta/elimina. */
(() => {
  const q = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const sizeFmt = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const dateFmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });

  let currentDir = '~';
  let dirState = null;

  async function loadDir(dir = currentDir) {
    currentDir = dir;
    try {
      dirState = await api('/api/files?dir=' + encodeURIComponent(currentDir));
      renderFiles();
    } catch (e) {
      toast(e.message, true);
      const list = q('#file-list');
      list.replaceChildren();
      const box = el('div', 'file-retry-box');
      box.append(el('p', '', e.message || 'Errore lettura cartella'));
      const retry = el('button', 'mini primary-mini', 'Riprova');
      retry.type = 'button';
      retry.onclick = () => loadDir(currentDir);
      box.append(retry);
      list.append(box);
    }
  }

  window.openPcFolder = async (folderPath) => {
    if (window.showView) window.showView('files');
    await loadDir(folderPath);
  };

  document.addEventListener('viewchange', (e) => {
    if (e.detail === 'files') loadDir(currentDir);
  });

  async function runSearch(term) {
    try {
      const res = await api('/api/files/search?q=' + encodeURIComponent(term));
      renderSearchResults(res.items || [], term);
    } catch (e) { toast(e.message, true); }
  }

  q('#file-search').oninput = () => {
    const term = q('#file-search').value.trim();
    if (!term) renderFiles();
    else runSearch(term);
  };

  q('#file-up').onclick = () => {
    if (dirState?.parent) loadDir(dirState.parent);
  };

  q('#file-pin-folder').onclick = async () => {
    const id = `folder:${currentDir}`;
    if (window.pinToDeck) {
      await window.pinToDeck(id);
      toast(`Cartella aggiunta al Deck: ${currentDir}`);
    }
  };

  q('#file-mkdir').onclick = async () => {
    const name = await window.promptInput('Nuova cartella', `Cartella corrente: ${currentDir}`, '', 'Crea');
    if (!name || !name.trim()) return;
    try {
      await api('/api/files/mkdir', { method: 'POST', body: { dir: currentDir, name: name.trim() } });
      await loadDir(currentDir);
      toast('Cartella creata');
    } catch (e) { toast(e.message, true); }
  };

  q('#file-upload-input').onchange = async (e) => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    const fd = new FormData();
    fd.append('dir', currentDir);
    for (const f of files) fd.append('files', f);
    try {
      const r = await api('/api/files/upload', { method: 'POST', body: fd });
      toast(`Inviati ${r.files.length} file in ${currentDir}`);
      await loadDir(currentDir);
    } catch (err) { toast(err.message, true); }
    e.target.value = '';
  };

  function makeFileRow(f, showDir = false) {
    const row = el('button', 'fitem');
    row.type = 'button';
    const badge = el('span', 'fbadge', f.kind === 'other' ? 'FILE' : f.kind);
    const info = el('span', 'finfo');
    const name = el('span', 'fname', f.name);
    const metaParts = [sizeFmt(f.size), dateFmt.format(new Date(f.mtime * 1000))];
    if (showDir) metaParts.unshift(f.dir);
    const meta = el('span', 'fmeta', metaParts.join(' · '));
    info.append(name, meta);
    row.append(badge, info);
    row.onclick = () => openPreview(f);
    return row;
  }

  function renderFiles() {
    if (!dirState) return;
    q('#file-path').textContent = dirState.path;
    q('#file-up').disabled = !dirState.parent;

    const qdBox = q('#file-quickdirs');
    if (qdBox) {
      qdBox.replaceChildren();
      const quicks = Array.isArray(dirState.quickDirs) ? dirState.quickDirs : [];
      for (const d of quicks) {
        const b = el('button', 'mini', d.label);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(d.path === dirState.path));
        b.onclick = () => loadDir(d.path);
        qdBox.append(b);
      }
    }

    const list = q('#file-list');
    list.replaceChildren();

    for (const d of dirState.dirs) {
      const row = el('button', 'fitem');
      row.type = 'button';
      row.append(
        el('span', 'fbadge', 'DIR'),
        (() => {
          const info = el('span', 'finfo');
          info.append(el('span', 'fname', d.name), el('span', 'fmeta', `${d.count} elementi`));
          return info;
        })()
      );
      row.onclick = () => loadDir(d.path);
      list.append(row);
    }

    for (const f of dirState.files) {
      list.append(makeFileRow(f, false));
    }

    if (!dirState.dirs.length && !dirState.files.length) {
      list.append(el('p', 'clip-empty', 'Cartella vuota. Usa «Invia file» per caricare dal telefono.'));
    }
  }

  function renderSearchResults(items, term) {
    const list = q('#file-list');
    list.replaceChildren();
    if (!items.length) {
      list.append(el('p', 'clip-empty', `Nessun file trovato per «${term}».`));
      return;
    }
    for (const f of items) list.append(makeFileRow(f, true));
  }

  async function openPreview(f) {
    const modal = q('#file-preview-modal');
    q('#fp-title').textContent = f.name;
    q('#fp-meta').textContent = `${f.dir} · ${sizeFmt(f.size)} · ${f.mime}`;
    const body = q('#fp-body');
    body.replaceChildren();
    const previewUrl = `/api/files/${encodeURIComponent(f.id)}/preview`;

    if (f.kind === 'image') {
      const img = el('img');
      img.src = previewUrl;
      img.alt = f.name;
      body.append(img);
    } else if (f.kind === 'audio') {
      const aud = el('audio');
      aud.controls = true;
      aud.src = previewUrl;
      aud.style.width = '100%';
      body.append(aud);
    } else if (f.kind === 'video') {
      const vid = el('video');
      vid.controls = true;
      vid.src = previewUrl;
      body.append(vid);
    } else if (f.kind === 'text') {
      const pre = el('pre', '', 'Caricamento…');
      body.append(pre);
      try {
        const text = await fetch(previewUrl, { credentials: 'same-origin' }).then((r) => r.text());
        pre.textContent = text.slice(0, 12000);
      } catch {
        pre.textContent = 'Anteprima testo non disponibile.';
      }
    } else if (f.kind === 'pdf') {
      const img = el('img');
      img.src = previewUrl;
      img.alt = f.name;
      img.onerror = () => { body.replaceChildren(el('p', 'muted', 'Documento PDF pronto per il download o la condivisione.')); };
      body.append(img);
    } else {
      body.append(el('p', 'muted', `Formato (${f.mime}): pronto per il download o il link temporaneo.`));
    }

    const dl = q('#fp-dl');
    dl.href = `/api/files/${encodeURIComponent(f.id)}/download`;
    dl.download = f.name;

    q('#fp-share').onclick = async () => {
      try {
        const s = await api(`/api/files/${encodeURIComponent(f.id)}/share`, { method: 'POST', body: { ttl: 3600 } });
        window.showQrModal(`Link temporaneo (1 ora): ${s.fileName}`, location.origin + s.path);
      } catch (e) { toast(e.message, true); }
    };

    q('#fp-rename').onclick = async () => {
      const next = await window.promptInput('Rinomina file', '', f.name, 'Rinomina');
      if (!next || !next.trim() || next.trim() === f.name) return;
      try {
        await api(`/api/files/${encodeURIComponent(f.id)}`, { method: 'PATCH', body: { name: next.trim() } });
        modal.hidden = true;
        toast('File rinominato');
        loadDir(currentDir);
      } catch (e) { toast(e.message, true); }
    };

    q('#fp-move').onclick = async () => {
      const dirs = dirState?.allDirs || ['~', '~/Documenti', '~/Scaricati', '~/Immagini', '~/Progetti'];
      const target = await window.promptInput('Sposta file', `Disponibili: ${dirs.join(', ')}`, f.dir, 'Sposta');
      if (!target || !target.trim() || target.trim() === f.dir) return;
      try {
        await api(`/api/files/${encodeURIComponent(f.id)}/move`, { method: 'POST', body: { dir: target.trim() } });
        modal.hidden = true;
        toast(`Spostato in ${target.trim()}`);
        loadDir(currentDir);
      } catch (e) { toast(e.message, true); }
    };

    q('#fp-delete').onclick = async () => {
      const ok = await window.confirmDanger('Elimina file', `Eliminare definitivamente «${f.name}»?`, 'Elimina');
      if (!ok) return;
      try {
        await api(`/api/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
        modal.hidden = true;
        toast('File eliminato');
        loadDir(currentDir);
      } catch (e) { toast(e.message, true); }
    };

    q('#fp-close').onclick = () => { modal.hidden = true; };
    modal.hidden = false;
  }
})();
