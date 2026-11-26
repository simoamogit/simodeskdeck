'use strict';
/* Sezione Musica e Video: player in tempo reale, uscita audio, controlli video e schermata di blocco. */
(() => {
  const q = (s) => document.querySelector(s);
  const fmt = (s) => {
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
  };
  const send = (o) => { if (window.wsSend) window.wsSend({ t: 'media_cmd', ...o }); };
  const setFill = (input) => {
    const span = Number(input.max) - Number(input.min) || 1;
    input.style.setProperty('--p', `${((input.value - input.min) / span) * 100}%`);
  };

  let st = null;
  let recv = 0;
  let seeking = false;
  let volDrag = false;
  let lastArt = undefined;
  let volTimer = 0;
  let volHold = 0;
  let lockActive = false;
  let lockAudio = null;

  document.addEventListener('media', (e) => {
    st = e.detail;
    recv = performance.now();
    render();
    syncMediaSession();
  });

  /* ---------- controlli schermata di blocco (88) ---------- */
  function createSilentAudio() {
    if (lockAudio) return lockAudio;
    // Tiny valid silent WAV data URI to keep MediaSession active on mobile lock screen
    const silentWav = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
    const a = new Audio(silentWav);
    a.loop = true;
    a.volume = 0.01;
    lockAudio = a;
    return a;
  }

  function syncMediaSession() {
    if (!lockActive || !('mediaSession' in navigator) || !st || !st.active) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: st.title || 'DeskDeck',
        artist: st.artist || '',
        album: st.album || 'PC Audio',
        artwork: st.art ? [{ src: `/api/media/art/${st.art}`, sizes: '240x240', type: 'image/png' }] : [],
      });
      navigator.mediaSession.playbackState = st.status === 'Playing' ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => send({ cmd: 'play' }));
      navigator.mediaSession.setActionHandler('pause', () => send({ cmd: 'pause' }));
      navigator.mediaSession.setActionHandler('previoustrack', () => send({ cmd: 'previous' }));
      navigator.mediaSession.setActionHandler('nexttrack', () => send({ cmd: 'next' }));
      navigator.mediaSession.setActionHandler('seekbackward', () => send({ cmd: 'seek_by', seconds: -10 }));
      navigator.mediaSession.setActionHandler('seekforward', () => send({ cmd: 'seek_by', seconds: 10 }));
    } catch { /* ignore */ }
  }

  q('#m-lockscreen').onclick = async () => {
    lockActive = !lockActive;
    q('#m-lockscreen').setAttribute('aria-pressed', String(lockActive));
    const a = createSilentAudio();
    if (lockActive) {
      try { await a.play(); } catch { /* autoplay restricted */ }
      syncMediaSession();
      toast('Controlli su schermata di blocco attivi');
    } else {
      a.pause();
      toast('Controlli su schermata di blocco disattivati');
    }
  };

  /* ---------- colore dominante della copertina ---------- */
  function accentFrom(img) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 12;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, 12, 12);
      const d = x.getImageData(0, 0, 12, 12).data;
      let r = 0, g = 0, b = 0, w = 0;
      for (let i = 0; i < d.length; i += 4) {
        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
        const sat = mx ? (mx - mn) / mx : 0;
        const wt = 0.1 + sat * sat;
        r += d[i] * wt; g += d[i + 1] * wt; b += d[i + 2] * wt; w += wt;
      }
      r /= w * 255; g /= w * 255; b /= w * 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      let h = 0;
      const dl = mx - mn;
      if (dl) {
        if (mx === r) h = ((g - b) / dl) % 6; else if (mx === g) h = (b - r) / dl + 2; else h = (r - g) / dl + 4;
        h *= 60; if (h < 0) h += 360;
      }
      const l0 = (mx + mn) / 2;
      const s0 = dl ? dl / (1 - Math.abs(2 * l0 - 1)) : 0;
      return `hsl(${Math.round(h)} ${Math.round(Math.max(s0, 0.45) * 100)}% ${Math.round(Math.min(Math.max(l0, 0.58), 0.72) * 100)}%)`;
    } catch { return null; }
  }

  function setArt(aid) {
    const img = q('#m-art-img');
    const bg = q('#m-bg');
    const body = q('#m-body');
    if (!aid) {
      img.hidden = true;
      bg.classList.remove('on');
      body.style.removeProperty('--ma');
      return;
    }
    const url = `/api/media/art/${aid}`;
    img.onload = () => {
      img.hidden = false;
      bg.style.backgroundImage = `url(${url})`;
      bg.classList.add('on');
      const c = accentFrom(img);
      if (c) body.style.setProperty('--ma', c); else body.style.removeProperty('--ma');
    };
    img.onerror = () => { img.hidden = true; bg.classList.remove('on'); body.style.removeProperty('--ma'); };
    img.src = url;
  }

  /* ---------- aggiornamento della pagina ---------- */
  function render() {
    const has = !!(st && st.active && !st.error);
    q('#m-body').hidden = !has;
    q('#m-empty').hidden = has;
    if (!has) {
      q('#m-empty p').textContent = st && st.error ? st.error : 'Nessun lettore attivo sul PC';
      q('#m-bg').classList.remove('on');
      lastArt = undefined;
      return;
    }
    q('#m-title').textContent = st.title || 'Senza titolo';
    q('#m-artist').textContent = [st.artist, st.album].filter(Boolean).join(' · ') || '\u00a0';
    if (st.art !== lastArt) { lastArt = st.art; setArt(st.art); }
    q('#m-play').dataset.playing = String(st.status === 'Playing');
    const can = st.can || {};
    document.querySelector('[data-mcmd="previous"]').disabled = can.prev === false;
    document.querySelector('[data-mcmd="next"]').disabled = can.next === false;
    q('#m-play').disabled = st.status === 'Playing' ? can.pause === false : can.play === false;

    const sh = q('#m-shuffle');
    sh.hidden = st.shuffle === null;
    sh.setAttribute('aria-pressed', String(!!st.shuffle));
    const lp = q('#m-loop');
    lp.hidden = st.loop === null;
    lp.dataset.mode = st.loop || 'None';
    lp.setAttribute('aria-pressed', String(st.loop && st.loop !== 'None'));

    // Video & Audio Sink (82, 87)
    q('#m-rate').textContent = `${st.rate || 1}x`;
    q('#m-subs').setAttribute('aria-pressed', String(!!st.subtitles));
    q('#m-fs').setAttribute('aria-pressed', String(!!st.fullscreen));
    document.querySelectorAll('[data-sink]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.sink === (st.audioSink || 'headphones')));
    });

    q('#m-vol').hidden = st.volume === null;
    q('#m-mute').hidden = st.muted === null;
    q('#m-mute').dataset.muted = String(!!st.muted);
    if (!volDrag && st.volume !== null) {
      q('#m-volume').value = st.volume;
      q('#m-volpct').textContent = st.muted ? 'muto' : st.volume;
      setFill(q('#m-volume'));
    }

    const chips = q('#m-chips');
    chips.replaceChildren();
    if (st.players.length > 1) {
      for (const p of st.players) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mchip' + (p.id === st.active ? ' on' : '');
        b.textContent = p.name;
        b.onclick = () => send({ cmd: 'select', player: p.id });
        chips.append(b);
      }
    }
    const seek = q('#m-seek');
    seek.disabled = !st.length || can.seek === false;
    tick();
  }

  /* ---------- avanzamento in tempo reale ---------- */
  function position() {
    if (!st) return 0;
    let p = st.position;
    if (st.status === 'Playing') p += ((performance.now() - recv) / 1000) * (st.rate || 1);
    return st.length ? Math.min(p, st.length) : p;
  }
  function tick() {
    if (!st || !st.active || q('#music').hidden || seeking) return;
    const p = position();
    const seek = q('#m-seek');
    seek.value = st.length ? Math.round((p / st.length) * 1000) : 0;
    setFill(seek);
    q('#m-pos').textContent = fmt(p);
    q('#m-len').textContent = st.length ? fmt(st.length) : '';
  }
  setInterval(tick, 250);

  /* ---------- comandi ---------- */
  document.querySelectorAll('[data-mcmd]').forEach((b) => b.addEventListener('click', () => {
    navigator.vibrate?.(8);
    send({ cmd: b.dataset.mcmd });
  }));
  q('#m-play').addEventListener('click', () => {
    navigator.vibrate?.(10);
    if (st) { st.position = position(); st.status = st.status === 'Playing' ? 'Paused' : 'Playing'; recv = performance.now(); render(); }
    send({ cmd: 'playpause' });
  });
  q('#m-shuffle').addEventListener('click', () => send({ cmd: 'shuffle', on: !(st && st.shuffle) }));
  q('#m-loop').addEventListener('click', () => {
    const next = { None: 'Playlist', Playlist: 'Track', Track: 'None' }[(st && st.loop) || 'None'];
    send({ cmd: 'loop', mode: next });
  });
  q('#m-mute').addEventListener('click', () => send({ cmd: 'mute' }));

  // Controlli video (87) & uscita audio (82)
  q('#m-rw10').onclick = () => send({ cmd: 'seek_by', seconds: -10 });
  q('#m-ff10').onclick = () => send({ cmd: 'seek_by', seconds: 10 });
  const rates = [0.5, 0.75, 1, 1.25, 1.5, 2];
  q('#m-rate').onclick = () => {
    const cur = st?.rate || 1;
    const next = rates[(rates.indexOf(cur) + 1) % rates.length];
    send({ cmd: 'rate', rate: next });
  };
  q('#m-subs').onclick = () => send({ cmd: 'subtitles' });
  q('#m-fs').onclick = () => send({ cmd: 'fullscreen' });
  document.querySelectorAll('[data-sink]').forEach((b) => {
    b.onclick = () => send({ cmd: 'audio_sink', sink: b.dataset.sink });
  });

  const seekEl = q('#m-seek');
  seekEl.addEventListener('pointerdown', () => { seeking = true; });
  seekEl.addEventListener('input', () => {
    seeking = true;
    setFill(seekEl);
    if (st && st.length) q('#m-pos').textContent = fmt((seekEl.value / 1000) * st.length);
  });
  seekEl.addEventListener('change', () => {
    if (st && st.length) {
      const target = (seekEl.value / 1000) * st.length;
      st.position = target; recv = performance.now();
      send({ cmd: 'seek_to', seconds: target });
    }
    seeking = false;
  });
  ['pointerup', 'pointercancel'].forEach((ev) => seekEl.addEventListener(ev, () => { setTimeout(() => { seeking = false; }, 50); }));

  const volEl = q('#m-volume');
  volEl.addEventListener('pointerdown', () => { volDrag = true; clearTimeout(volHold); });
  volEl.addEventListener('input', () => {
    volDrag = true;
    setFill(volEl);
    q('#m-volpct').textContent = volEl.value;
    if (!volTimer) volTimer = setTimeout(() => { volTimer = 0; send({ cmd: 'volume', value: Number(volEl.value) }); }, 90);
  });
  const volEnd = () => {
    send({ cmd: 'volume', value: Number(volEl.value) });
    volHold = setTimeout(() => { volDrag = false; }, 700);
  };
  volEl.addEventListener('change', volEnd);
})();
