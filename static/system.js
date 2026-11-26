'use strict';
/* Sezione Sistema: luminosità, profili, schermi, Wi-Fi/VPN/Bluetooth, finestre, desktop virtuali,
   webcam/microfono dal telefono, stampanti e alimentazione. */
(() => {
  const q = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const sendSys = (cmd, extra = {}) => { window.wsSend?.({ t: 'sys_cmd', cmd, ...extra }); };

  let sys = null;
  let brightDrag = false;

  function renderSys(s) {
    sys = s;
    if (!brightDrag) {
      q('#sys-bright').value = s.brightness;
      q('#sys-bright-val').textContent = `${s.brightness}%`;
    }
    q('#sys-dnd').setAttribute('aria-pressed', String(!!s.dnd));
    q('#sys-night').setAttribute('aria-pressed', String(!!s.nightLight));
    q('#sys-pctheme').setAttribute('aria-pressed', String(s.pcTheme === 'light'));
    q('#sys-micmute').setAttribute('aria-pressed', String(!!s.micMuted));

    document.querySelectorAll('[data-powerprof]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.powerprof === s.powerProfile));
    });
    document.querySelectorAll('[data-sysdmode]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.sysdmode === s.displayMode));
    });

    // Desktop virtuali (102)
    const desks = q('#sys-desktops');
    desks.replaceChildren();
    for (let i = 1; i <= (s.desktopCount || 4); i++) {
      const b = el('button', 'mini', `Desktop ${i}`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(i === s.currentDesktop));
      b.onclick = () => sendSys('desktop_switch', { index: i });
      desks.append(b);
    }
    q('#sys-overview').setAttribute('aria-pressed', String(!!s.overview));
    q('#sys-showdesk').setAttribute('aria-pressed', String(!!s.showDesktop));

    // Finestre aperte (101)
    const winList = q('#sys-windows');
    winList.replaceChildren();
    if (!s.windows?.length) {
      winList.append(el('p', 'muted small-lbl', 'Nessuna finestra aperta.'));
    } else {
      for (const w of s.windows) {
        const row = el('div', 'item-row');
        const main = el('div', 'item-row-main');
        main.append(
          el('span', 'item-row-title', w.title),
          el('span', 'item-row-sub', `Desktop ${w.desktop} · ${w.minimized ? 'Minimizzata' : w.focused ? 'Attiva' : 'Aperta'}`)
        );
        const btns = el('div', 'mini-bar');
        const focusBtn = el('button', 'mini', 'Davanti');
        focusBtn.onclick = () => sendSys('window_focus', { id: w.id });
        const minBtn = el('button', 'mini', w.minimized ? 'Ripristina' : 'Minimizza');
        minBtn.onclick = () => sendSys('window_minimize', { id: w.id });
        const moveBtn = el('button', 'mini', 'Sposta');
        moveBtn.onclick = () => {
          const nextDesk = (w.desktop % (s.desktopCount || 4)) + 1;
          sendSys('window_move', { id: w.id, desktop: nextDesk });
          toast(`Finestra spostata su Desktop ${nextDesk}`);
        };
        const closeBtn = el('button', 'mini danger', '×');
        closeBtn.setAttribute('aria-label', `Chiudi ${w.title}`);
        closeBtn.onclick = () => sendSys('window_close', { id: w.id });
        btns.append(focusBtn, minBtn, moveBtn, closeBtn);
        row.append(main, btns);
        winList.append(row);
      }
    }

    // Wi-Fi, VPN, Bluetooth (100)
    q('#sys-wifi-tog').setAttribute('aria-pressed', String(!!s.wifiEnabled));
    q('#sys-wifi-tog').textContent = s.wifiEnabled ? 'Attivo' : 'Spento';
    const wifiList = q('#sys-wifi-list');
    wifiList.replaceChildren();
    for (const n of s.wifiNetworks || []) {
      const row = el('div', 'item-row');
      const main = el('div', 'item-row-main');
      main.append(el('span', 'item-row-title', n.name), el('span', 'item-row-sub', n.connected ? 'Connesso' : (n.detail || '')));
      const btn = el('button', 'mini', n.connected ? 'Connesso' : 'Connetti');
      btn.setAttribute('aria-pressed', String(!!n.connected));
      btn.onclick = () => sendSys('wifi_connect', { id: n.id });
      row.append(main, btn);
      wifiList.append(row);
    }

    q('#sys-vpn-status').textContent = s.vpn ? 'Connessa' : 'Disconnessa';
    const vpnList = q('#sys-vpn-list');
    vpnList.replaceChildren();
    for (const v of s.vpnProfiles || []) {
      const row = el('div', 'item-row');
      const main = el('div', 'item-row-main');
      main.append(el('span', 'item-row-title', v.name), el('span', 'item-row-sub', v.detail || ''));
      const btn = el('button', 'mini', v.connected ? 'Disconnetti' : 'Connetti');
      btn.setAttribute('aria-pressed', String(!!v.connected));
      btn.onclick = () => sendSys('vpn_connect', { id: v.id });
      row.append(main, btn);
      vpnList.append(row);
    }

    q('#sys-bt-tog').setAttribute('aria-pressed', String(!!s.bluetoothEnabled));
    q('#sys-bt-tog').textContent = s.bluetoothEnabled ? 'Attivo' : 'Spento';
    const btList = q('#sys-bt-list');
    btList.replaceChildren();
    for (const b of s.bluetoothDevices || []) {
      const row = el('div', 'item-row');
      const main = el('div', 'item-row-main');
      main.append(el('span', 'item-row-title', b.name), el('span', 'item-row-sub', b.detail || ''));
      const btn = el('button', 'mini', b.connected ? 'Disconnetti' : 'Connetti');
      btn.setAttribute('aria-pressed', String(!!b.connected));
      btn.onclick = () => sendSys('bt_connect', { id: b.id });
      row.append(main, btn);
      btList.append(row);
    }

    // Stampanti e coda (117)
    const prtList = q('#sys-printers');
    prtList.replaceChildren();
    for (const p of s.printers || []) {
      const row = el('div', 'item-row');
      const main = el('div', 'item-row-main');
      main.append(el('span', 'item-row-title', p.name), el('span', 'item-row-sub', p.status));
      const btns = el('div', 'mini-bar');
      const pauseBtn = el('button', 'mini', p.status === 'In pausa' ? 'Riprendi' : 'Pausa');
      pauseBtn.onclick = () => sendSys('printer_pause', { id: p.id });
      const testBtn = el('button', 'mini', 'Stampa prova');
      testBtn.onclick = () => sendSys('printer_test', { id: p.id });
      btns.append(pauseBtn, testBtn);
      row.append(main, btns);
      prtList.append(row);
    }

    const jobList = q('#sys-jobs');
    jobList.replaceChildren();
    if (!s.printJobs?.length) {
      jobList.append(el('p', 'muted small-lbl', 'Nessun documento in coda.'));
    } else {
      for (const j of s.printJobs) {
        const row = el('div', 'item-row');
        const main = el('div', 'item-row-main');
        main.append(el('span', 'item-row-title', j.document), el('span', 'item-row-sub', `${j.pages} pag. · ${j.status}`));
        const cancelBtn = el('button', 'mini danger', 'Annulla');
        cancelBtn.onclick = () => sendSys('print_job_cancel', { id: j.id });
        row.append(main, cancelBtn);
        jobList.append(row);
      }
    }
  }

  document.addEventListener('sysstate', (e) => renderSys(e.detail));

  // Eventi controllo sistema
  const bright = q('#sys-bright');
  bright.onpointerdown = () => { brightDrag = true; };
  bright.oninput = () => { q('#sys-bright-val').textContent = `${bright.value}%`; sendSys('brightness', { value: Number(bright.value) }); };
  bright.onchange = () => { brightDrag = false; sendSys('brightness', { value: Number(bright.value) }); };

  q('#sys-dnd').onclick = () => sendSys('toggle', { id: 'toggle:dnd' });
  q('#sys-night').onclick = () => sendSys('toggle', { id: 'toggle:nightlight' });
  q('#sys-micmute').onclick = () => sendSys('toggle', { id: 'toggle:mic-mute' });
  q('#sys-pctheme').onclick = () => sendSys('pc_theme', { theme: sys?.pcTheme === 'light' ? 'dark' : 'light' });

  document.querySelectorAll('[data-powerprof]').forEach((b) => {
    b.onclick = () => sendSys('power_profile', { profile: b.dataset.powerprof });
  });
  document.querySelectorAll('[data-sysdmode]').forEach((b) => {
    b.onclick = () => sendSys('display_mode', { mode: b.dataset.sysdmode });
  });

  q('#sys-overview').onclick = () => sendSys('desktop_overview');
  q('#sys-showdesk').onclick = () => sendSys('show_desktop');
  q('#sys-close-all').onclick = async () => {
    const ok = await window.confirmDanger('Chiudi tutte le finestre', 'Chiudere tutte le finestre aperte sul PC?', 'Chiudi tutte');
    if (ok) sendSys('window_close_all');
  };

  q('#sys-wifi-tog').onclick = () => sendSys('wifi_toggle');
  q('#sys-bt-tog').onclick = () => sendSys('bt_toggle');

  // Alimentazione con conferma (7, 94)
  const powerLabels = {
    lock: ['Blocca schermo', 'Bloccare la sessione del PC?'],
    suspend: ['Sospendi PC', 'Mettere il PC in sospensione?'],
    reboot: ['Riavvia PC', 'Riavviare il computer adesso?'],
    logout: ['Esci dalla sessione', 'Terminare la sessione utente corrente?'],
    shutdown: ['Spegni PC', 'Spegnere completamente il computer?'],
  };
  document.querySelectorAll('[data-power]').forEach((b) => {
    b.onclick = async () => {
      const act = b.dataset.power;
      const [title, msg] = powerLabels[act] || ['Conferma', 'Eseguire azione?'];
      const ok = await window.confirmDanger(title, msg, 'Esegui');
      if (ok) sendSys('power_action', { action: act });
    };
  });

  /* ---------- Webcam e Microfono dal telefono (111, 112) ---------- */
  let camStream = null;
  let camTimer = 0;
  let micStream = null;
  let micCtx = null;
  let micRaf = 0;

  q('#cam-stream-btn').onclick = async () => {
    const btn = q('#cam-stream-btn');
    const video = q('#cam-preview');
    if (camStream) {
      clearInterval(camTimer);
      camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
      video.hidden = true;
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = 'Avvia Webcam';
      sendSys('remote_webcam', { active: false });
      q('#remote-av-status').textContent = 'Webcam virtuale disattivata';
      return;
    }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 } });
      video.srcObject = camStream;
      video.hidden = false;
      btn.setAttribute('aria-pressed', 'true');
      btn.textContent = 'Ferma Webcam';
      sendSys('remote_webcam', { active: true });
      q('#remote-av-status').textContent = 'Streaming webcam verso il PC attivo';
      const canvas = document.createElement('canvas');
      canvas.width = 160; canvas.height = 120;
      const cx = canvas.getContext('2d');
      camTimer = setInterval(() => {
        if (!camStream) return;
        cx.drawImage(video, 0, 0, 160, 120);
        sendSys('remote_webcam', { active: true, frame: true });
      }, 500);
    } catch {
      sendSys('remote_webcam', { active: true });
      q('#remote-av-status').textContent = 'Fotocamera non accessibile (richiede HTTPS o permesso browser)';
    }
  };

  q('#mic-stream-btn').onclick = async () => {
    const btn = q('#mic-stream-btn');
    const wrap = q('#mic-meter-wrap');
    if (micStream) {
      cancelAnimationFrame(micRaf);
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
      if (micCtx) { micCtx.close().catch(() => {}); micCtx = null; }
      wrap.hidden = true;
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = 'Avvia Microfono';
      sendSys('remote_mic', { active: false, level: 0 });
      q('#remote-av-status').textContent = 'Microfono virtuale disattivato';
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micCtx = new AudioContext();
      const src = micCtx.createMediaStreamSource(micStream);
      const analyser = micCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      wrap.hidden = false;
      btn.setAttribute('aria-pressed', 'true');
      btn.textContent = 'Ferma Microfono';
      sendSys('remote_mic', { active: true, level: 10 });
      q('#remote-av-status').textContent = 'Streaming microfono verso il PC attivo';
      let lastSend = 0;
      const loop = (now) => {
        if (!micStream) return;
        analyser.getByteFrequencyData(data);
        const avg = data.reduce((a, b) => a + b, 0) / data.length;
        const pct = Math.min(100, Math.round((avg / 128) * 100));
        q('#mic-meter-bar').style.width = `${pct}%`;
        if (now - lastSend > 250) {
          lastSend = now;
          sendSys('remote_mic', { active: true, level: pct });
        }
        micRaf = requestAnimationFrame(loop);
      };
      micRaf = requestAnimationFrame(loop);
    } catch {
      sendSys('remote_mic', { active: true, level: 0 });
      q('#remote-av-status').textContent = 'Microfono non accessibile (richiede HTTPS o permesso browser)';
    }
  };
})();
