'use strict';
/* Sezione Sistema: luminosità per monitor, profili, schermi, Wi-Fi/VPN/Bluetooth, finestre, desktop virtuali,
   webcam/microfono dal telefono (HTTPS), stampanti e alimentazione. */
(() => {
  const q = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  function sendSys(cmd, extra = {}) {
    if (window.wsSend?.({ t: 'sys_cmd', cmd, ...extra })) return;
    api('/api/system/cmd', { method: 'POST', body: { cmd, ...extra } })
      .then((res) => {
        if (res.sys) {
          document.dispatchEvent(new CustomEvent('sysstate', { detail: res.sys }));
        }
        for (const msg of res.messages || []) {
          if (msg.t === 'toast') toast(msg.msg, !!msg.bad);
        }
      })
      .catch((e) => toast(e.message, true));
  }

  let sys = null;
  let activeBrightDrag = null;

  function renderBrightnessSliders(s) {
    if (activeBrightDrag) return;
    const box = q('#sys-bright-list');
    if (!box) return;
    const mons = Array.isArray(s.monitors) && s.monitors.length
      ? s.monitors
      : [{ id: '', name: 'Schermo', brightness: s.brightness ?? 80 }];

    box.replaceChildren();
    for (const m of mons) {
      const dragKey = m.id || '__single__';
      const val = Number.isFinite(m.brightness) ? m.brightness : (s.brightness ?? 80);
      const row = el('label', 'slider-row');
      const head = el('span');
      const labelText = mons.length === 1 ? 'Luminosità ' : `Luminosità · ${m.name} `;
      const valEl = el('strong', '', `${val}%`);
      head.append(document.createTextNode(labelText), valEl);

      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = '5';
      inp.max = '100';
      inp.value = String(val);
      inp.setAttribute('aria-label', labelText.trim());
      inp.dataset.monitorId = m.id || '';

      inp.onpointerdown = () => { activeBrightDrag = dragKey; };
      inp.oninput = () => {
        valEl.textContent = `${inp.value}%`;
        sendSys('brightness', { monitorId: m.id || undefined, value: Number(inp.value) });
      };
      const endDrag = () => {
        if (activeBrightDrag === dragKey) activeBrightDrag = null;
        sendSys('brightness', { monitorId: m.id || undefined, value: Number(inp.value) });
      };
      inp.onchange = endDrag;
      inp.onpointerup = endDrag;
      inp.onpointercancel = () => { activeBrightDrag = null; };

      row.append(head, inp);
      box.append(row);
    }
  }

  function renderSys(s) {
    sys = s;
    renderBrightnessSliders(s);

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
    if (!s.printers?.length) {
      prtList.append(el('p', 'muted small-lbl', 'Nessuna stampante configurata (CUPS).'));
    } else {
      for (const p of s.printers) {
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

    const notes = [s.remoteDevices?.webcamNote, s.remoteDevices?.micNote].filter(Boolean);
    if (notes.length && (camStream || micStream)) {
      q('#remote-av-status').textContent = notes.join(' · ');
    }
  }

  document.addEventListener('sysstate', (e) => renderSys(e.detail));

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
  let micProc = null;

  function int16ToBase64(int16) {
    const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function stopCamUi(notify = true) {
    clearInterval(camTimer);
    camTimer = 0;
    if (camStream) {
      camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
    }
    const video = q('#cam-preview');
    const btn = q('#cam-stream-btn');
    video.hidden = true;
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = 'Avvia Webcam';
    if (notify) sendSys('remote_webcam', { active: false });
  }

  function stopMicUi(notify = true) {
    if (micProc) {
      micProc.disconnect();
      micProc.onaudioprocess = null;
      micProc = null;
    }
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (micCtx) {
      micCtx.close().catch(() => {});
      micCtx = null;
    }
    const wrap = q('#mic-meter-wrap');
    const btn = q('#mic-stream-btn');
    wrap.hidden = true;
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = 'Avvia Microfono';
    if (notify) sendSys('remote_mic', { active: false, level: 0 });
  }

  q('#cam-stream-btn').onclick = async () => {
    const btn = q('#cam-stream-btn');
    const video = q('#cam-preview');
    if (camStream) {
      stopCamUi(true);
      q('#remote-av-status').textContent = 'Webcam virtuale disattivata';
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Fotocamera richiede HTTPS: avvia ./run.sh --https sul PC e apri https://… sul telefono.';
      q('#remote-av-status').textContent = msg;
      toast(msg, true);
      return;
    }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } });
      video.srcObject = camStream;
      await video.play().catch(() => {});
      video.hidden = false;
      btn.setAttribute('aria-pressed', 'true');
      btn.textContent = 'Ferma Webcam';
      sendSys('remote_webcam', { active: true });
      q('#remote-av-status').textContent = 'Streaming webcam verso il PC attivo';
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 360;
      const cx = canvas.getContext('2d');
      camTimer = setInterval(() => {
        if (!camStream || !cx || video.videoWidth === 0) return;
        cx.drawImage(video, 0, 0, 480, 360);
        const frame = canvas.toDataURL('image/jpeg', 0.65);
        window.wsSend?.({ t: 'remote_webcam_frame', frame });
      }, 120);
    } catch (err) {
      stopCamUi(false);
      const msg = `Fotocamera non accessibile (${err?.message || 'permesso negato o HTTPS richiesto'})`;
      q('#remote-av-status').textContent = msg;
      toast(msg, true);
    }
  };

  q('#mic-stream-btn').onclick = async () => {
    const btn = q('#mic-stream-btn');
    const wrap = q('#mic-meter-wrap');
    if (micStream) {
      stopMicUi(true);
      q('#remote-av-status').textContent = 'Microfono virtuale disattivato';
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Microfono richiede HTTPS: avvia ./run.sh --https sul PC e apri https://… sul telefono.';
      q('#remote-av-status').textContent = msg;
      toast(msg, true);
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micCtx = new AudioContext({ sampleRate: 16000 });
      const src = micCtx.createMediaStreamSource(micStream);
      const proc = micCtx.createScriptProcessor(2048, 1, 1);
      micProc = proc;
      const targetRate = 16000;
      const srcRate = micCtx.sampleRate || 16000;

      proc.onaudioprocess = (ev) => {
        if (!micStream) return;
        const input = ev.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / input.length);
        const pct = Math.min(100, Math.round(rms * 380));
        q('#mic-meter-bar').style.width = `${pct}%`;

        let samples = input;
        if (Math.abs(srcRate - targetRate) > 100) {
          const ratio = srcRate / targetRate;
          const outLen = Math.max(1, Math.floor(input.length / ratio));
          samples = new Float32Array(outLen);
          for (let i = 0; i < outLen; i++) {
            samples[i] = input[Math.min(input.length - 1, Math.floor(i * ratio))];
          }
        }
        const int16 = new Int16Array(samples.length);
        for (let i = 0; i < samples.length; i++) {
          const s = Math.max(-1, Math.min(1, samples[i]));
          int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        window.wsSend?.({ t: 'remote_mic_pcm', pcm: int16ToBase64(int16), level: pct });
      };

      src.connect(proc);
      proc.connect(micCtx.destination);
      wrap.hidden = false;
      btn.setAttribute('aria-pressed', 'true');
      btn.textContent = 'Ferma Microfono';
      sendSys('remote_mic', { active: true, level: 5 });
      q('#remote-av-status').textContent = 'Streaming microfono verso il PC attivo';
    } catch (err) {
      stopMicUi(false);
      const msg = `Microfono non accessibile (${err?.message || 'permesso negato o HTTPS richiesto'})`;
      q('#remote-av-status').textContent = msg;
      toast(msg, true);
    }
  };
})();
