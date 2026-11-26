import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { isRealHost, whichCmd } from './linuxEnv.js';
import { renderAlbumArtPng } from './pngRenderer.js';
import type { AudioSinkId } from './system.js';

const execFileAsync = promisify(execFile);

interface Track {
  title: string;
  artist: string;
  album: string;
  length: number;
  isVideo?: boolean;
  colors: [[number, number, number], [number, number, number], [number, number, number]];
  artId: string;
}

interface PlayerState {
  id: string;
  name: string;
  tracks: Track[];
  trackIndex: number;
  status: 'Playing' | 'Paused' | 'Stopped';
  position: number;
  shuffle: boolean | null;
  loop: 'None' | 'Playlist' | 'Track' | null;
  rate: number;
  subtitles: boolean;
  fullscreen: boolean;
  lastUpdatedAt: number;
  trackId?: string;
  artId?: string | null;
  can: {
    play: boolean;
    pause: boolean;
    next: boolean;
    prev: boolean;
    seek: boolean;
  };
}

interface SinkEntry {
  index: string;
  name: string;
  description: string;
  port: string;
  isDefault: boolean;
}

function makeTrack(
  title: string,
  artist: string,
  album: string,
  length: number,
  colors: [[number, number, number], [number, number, number], [number, number, number]],
  isVideo = false
): Track {
  const artId = crypto.createHash('sha1').update(`${title}:${artist}:${album}`).digest('hex').slice(0, 12);
  return { title, artist, album, length, colors, artId, isVideo };
}

async function execQuiet(bin: string, args: string[], timeout = 1500): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, LANG: 'C', LC_ALL: 'C' },
    });
    return String(stdout);
  } catch {
    return null;
  }
}

export function unwrapVariant(val: unknown): unknown {
  if (val && typeof val === 'object' && !Array.isArray(val) && 'type' in val && 'data' in val) {
    return unwrapVariant((val as { data: unknown }).data);
  }
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = unwrapVariant(v);
    }
    return out;
  }
  return val;
}

export function parseBusctlScalarJson(rawJson: string): unknown {
  const parsed = JSON.parse(rawJson);
  const unwrapped = unwrapVariant(parsed);
  if (Array.isArray(unwrapped) && unwrapped.length === 1) {
    return unwrapped[0];
  }
  return unwrapped;
}

export function parseBusctlGetAllJson(rawJson: string): Record<string, unknown> {
  const parsed = JSON.parse(rawJson) as { type?: string; data?: unknown };
  let val = parsed && 'data' in parsed ? parsed.data : parsed;
  if (Array.isArray(val) && val.length > 0) {
    val = val[0];
  }
  const unwrapped = unwrapVariant(val);
  if (unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)) {
    return unwrapped as Record<string, unknown>;
  }
  return {};
}

function classifySink(s: SinkEntry): AudioSinkId {
  const hay = `${s.name} ${s.description} ${s.port}`.toLowerCase();
  if (/hdmi|displayport|dp-/.test(hay)) return 'hdmi';
  if (/headphone|headset|earphone|bluez|bluetooth|usb-audio|airpods|buds/.test(hay)) return 'headphones';
  return 'speakers';
}

export class MediaService {
  private players: PlayerState[];
  private activeId = 'org.mpris.MediaPlayer2.spotify';
  private volume: number | null = 68;
  private muted: boolean | null = false;
  public audioSink: AudioSinkId = 'headphones';
  private artCache = new Map<string, { bytes: Buffer; mime: string }>();
  private artPromises = new Map<string, Promise<void>>();
  public onChange?: (state: ReturnType<MediaService['getState']>) => void;
  public onKey?: (k: string, mods?: string[]) => void;
  public hasSubscribers: () => boolean = () => false;
  private timer: NodeJS.Timeout | null = null;
  private readonly realMode: boolean;
  private hasBusctl = false;
  private hasPlayerctl = false;
  private hasWpctl = false;
  private hasPactl = false;
  private realActiveTrack: {
    title: string;
    artist: string;
    album: string;
    length: number;
    art: string | null;
    isVideo: boolean;
  } | null = null;

  constructor(realMode = isRealHost()) {
    this.realMode = realMode;

    if (this.realMode) {
      this.players = [];
      this.activeId = '';
      this.volume = 50;
      this.muted = false;
      this.hasBusctl = Boolean(whichCmd('busctl'));
      this.hasPlayerctl = Boolean(whichCmd('playerctl'));
      this.hasWpctl = Boolean(whichCmd('wpctl'));
      this.hasPactl = Boolean(whichCmd('pactl'));
      console.log(
        `[media] MPRIS2=${this.hasBusctl ? 'busctl' : this.hasPlayerctl ? 'playerctl' : 'assente'}, audio=${this.hasWpctl ? 'wpctl' : this.hasPactl ? 'pactl' : 'assente'}`
      );
      return;
    }

    this.players = [
      {
        id: 'org.mpris.MediaPlayer2.spotify',
        name: 'Spotify',
        status: 'Playing',
        trackIndex: 0,
        position: 42,
        shuffle: false,
        loop: 'Playlist',
        rate: 1.0,
        subtitles: false,
        fullscreen: false,
        lastUpdatedAt: Date.now(),
        can: { play: true, pause: true, next: true, prev: true, seek: true },
        tracks: [
          makeTrack('Midnight City Signals', 'Neon Telemetry', 'Late Night Code', 214, [
            [45, 76, 200],
            [140, 62, 220],
            [111, 207, 151],
          ]),
          makeTrack('Wayland Echoes', 'Kernel Pulse', 'Desktop Sessions', 188, [
            [24, 130, 145],
            [52, 74, 190],
            [240, 184, 79],
          ]),
          makeTrack('Zero Latency', 'Synth & Terminal', 'Compile Time', 246, [
            [196, 69, 105],
            [87, 75, 144],
            [245, 205, 121],
          ]),
        ],
      },
      {
        id: 'org.mpris.MediaPlayer2.vlc',
        name: 'VLC Video',
        status: 'Paused',
        trackIndex: 0,
        position: 75,
        shuffle: false,
        loop: 'None',
        rate: 1.0,
        subtitles: true,
        fullscreen: false,
        lastUpdatedAt: Date.now(),
        can: { play: true, pause: true, next: true, prev: true, seek: true },
        tracks: [
          makeTrack(
            'Architettura Linux & Wayland (1080p)',
            'Tech Conference',
            'VLC Media Player',
            1840,
            [
              [224, 118, 25],
              [34, 40, 56],
              [255, 196, 86],
            ],
            true
          ),
          makeTrack(
            'Ambient Focus Rain',
            'Studio Atmosphere',
            'Deep Work',
            310,
            [
              [38, 92, 118],
              [26, 42, 64],
              [109, 141, 255],
            ],
            false
          ),
        ],
      },
    ];

    for (const p of this.players) {
      for (const t of p.tracks) {
        this.artCache.set(t.artId, {
          bytes: renderAlbumArtPng(t.colors[0], t.colors[1], t.colors[2]),
          mime: 'image/png',
        });
      }
    }
  }

  start(): void {
    if (this.timer) return;
    if (this.realMode) {
      this.refreshHost().catch(() => {});
    }
    this.timer = setInterval(() => {
      if (this.realMode) {
        if (this.hasSubscribers()) {
          this.refreshHost()
            .then(() => this.onChange?.(this.getState()))
            .catch(() => {});
        }
      } else {
        this.syncPositions();
        if (this.hasSubscribers()) {
          this.onChange?.(this.getState());
        }
      }
    }, 2000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async listAudioSinks(): Promise<SinkEntry[]> {
    if (!this.hasPactl) return [];
    const jsonOut = await execQuiet('pactl', ['-f', 'json', 'list', 'sinks'], 1500);
    const defName = (await execQuiet('pactl', ['get-default-sink'], 800))?.trim() || '';
    if (jsonOut) {
      try {
        const arr = JSON.parse(jsonOut) as Array<Record<string, unknown>>;
        return arr.map((s) => ({
          index: String(s.index ?? ''),
          name: String(s.name ?? ''),
          description: String(s.description ?? s.name ?? ''),
          port: String(s.active_port ?? ''),
          isDefault: String(s.name ?? '') === defName,
        }));
      } catch {
        // fall through
      }
    }
    const short = await execQuiet('pactl', ['list', 'short', 'sinks'], 1200);
    if (!short) return [];
    return short
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\t+/);
        return {
          index: parts[0] || '',
          name: parts[1] || '',
          description: parts[1] || '',
          port: '',
          isDefault: (parts[1] || '') === defName,
        };
      });
  }

  private async cacheArtwork(artUrl: string): Promise<string | null> {
    if (!artUrl) return null;
    const aid = crypto.createHash('sha1').update(artUrl).digest('hex').slice(0, 12);
    if (this.artCache.has(aid)) return aid;

    if (artUrl.startsWith('file://')) {
      try {
        const filePath = decodeURIComponent(artUrl.slice('file://'.length));
        if (fs.existsSync(filePath)) {
          const bytes = fs.readFileSync(filePath);
          const mime = filePath.endsWith('.png') ? 'image/png' : filePath.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
          this.artCache.set(aid, { bytes, mime });
          return aid;
        }
      } catch {
        return null;
      }
    } else if (artUrl.startsWith('data:image/')) {
      const m = artUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (m) {
        this.artCache.set(aid, { bytes: Buffer.from(m[2], 'base64'), mime: m[1] });
        return aid;
      }
    } else if (artUrl.startsWith('https://') || artUrl.startsWith('http://')) {
      if (!this.artPromises.has(aid)) {
        const p = fetch(artUrl, { signal: AbortSignal.timeout(3500) })
          .then(async (res) => {
            if (!res.ok) return;
            const buf = Buffer.from(await res.arrayBuffer());
            const ct = res.headers.get('content-type') || 'image/jpeg';
            if (buf.length > 0) this.artCache.set(aid, { bytes: buf, mime: ct });
          })
          .catch(() => {})
          .finally(() => this.artPromises.delete(aid));
        this.artPromises.set(aid, p);
      }
      // Wait briefly on first fetch so cover art is cached immediately when pushed to client
      const inflight = this.artPromises.get(aid);
      if (inflight) {
        await Promise.race([inflight, new Promise((r) => setTimeout(r, 900))]);
      }
      return this.artCache.has(aid) ? aid : null;
    }
    return null;
  }

  async refreshHost(): Promise<void> {
    if (!this.realMode) return;

    // 1. System volume / mute / default sink
    if (this.hasWpctl) {
      const vOut = await execQuiet('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@'], 900);
      if (vOut) {
        const m = vOut.match(/Volume:\s*([\d.]+)/);
        if (m) this.volume = Math.max(0, Math.min(100, Math.round(parseFloat(m[1]) * 100)));
        this.muted = vOut.includes('[MUTED]');
      }
    } else if (this.hasPactl) {
      const vOut = await execQuiet('pactl', ['get-sink-volume', '@DEFAULT_SINK@'], 900);
      const mOut = await execQuiet('pactl', ['get-sink-mute', '@DEFAULT_SINK@'], 900);
      const vm = vOut?.match(/(\d+)%/);
      if (vm) this.volume = Math.max(0, Math.min(100, Number(vm[1])));
      if (mOut) this.muted = /yes/i.test(mOut);
    }

    const sinks = await this.listAudioSinks();
    const defSink = sinks.find((s) => s.isDefault);
    if (defSink) {
      this.audioSink = classifySink(defSink);
    }

    // 2. Discover MPRIS2 players via busctl or playerctl
    const discovered: PlayerState[] = [];

    if (this.hasBusctl) {
      const listOut = await execQuiet('busctl', ['--user', 'list', '--no-legend'], 1200);
      if (listOut) {
        const services = Array.from(
          new Set(
            listOut
              .split(/\r?\n/)
              .map((l) => l.trim().split(/\s+/)[0])
              .filter((name) => name && name.startsWith('org.mpris.MediaPlayer2.'))
          )
        );

        for (const svc of services) {
          const [idOut, propsOut, posOut] = await Promise.all([
            execQuiet('busctl', ['--user', '--json=short', 'get-property', svc, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2', 'Identity'], 800),
            execQuiet('busctl', ['--user', '--json=short', 'call', svc, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'GetAll', 's', 'org.mpris.MediaPlayer2.Player'], 1000),
            execQuiet('busctl', ['--user', '--json=short', 'get-property', svc, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', 'Position'], 800),
          ]);
          if (!propsOut) continue;
          let props: Record<string, unknown>;
          try {
            props = parseBusctlGetAllJson(propsOut);
          } catch {
            continue;
          }

          let name = svc.replace('org.mpris.MediaPlayer2.', '').split('.')[0];
          name = name.charAt(0).toUpperCase() + name.slice(1);
          if (idOut) {
            try {
              const parsedId = String(parseBusctlScalarJson(idOut) || '').trim();
              if (parsedId) name = parsedId;
            } catch {
              // keep fallback name
            }
          }

          const rawStatus = String(unwrapVariant(props.PlaybackStatus) || 'Stopped');
          const status: PlayerState['status'] =
            rawStatus === 'Playing' ? 'Playing' : rawStatus === 'Paused' ? 'Paused' : 'Stopped';
          let posUs = Number(unwrapVariant(props.Position) || 0);
          if ((!posUs || Number.isNaN(posUs)) && posOut) {
            try {
              posUs = Number(parseBusctlScalarJson(posOut) || 0);
            } catch {
              posUs = 0;
            }
          }
          const rate = Number(unwrapVariant(props.Rate) || 1) || 1;
          const shuffleRaw = unwrapVariant(props.Shuffle);
          const shuffle = typeof shuffleRaw === 'boolean' ? shuffleRaw : null;
          const loopRaw = unwrapVariant(props.LoopStatus);
          const loop =
            loopRaw === 'None' || loopRaw === 'Playlist' || loopRaw === 'Track' ? loopRaw : null;

          const meta = (unwrapVariant(props.Metadata) || {}) as Record<string, unknown>;
          const title = String(unwrapVariant(meta['xesam:title']) || '');
          const artistVal = unwrapVariant(meta['xesam:artist']);
          const artist = Array.isArray(artistVal) ? artistVal.map(unwrapVariant).map(String).filter(Boolean).join(', ') : String(artistVal || '');
          const album = String(unwrapVariant(meta['xesam:album']) || '');
          const lenUs = Number(unwrapVariant(meta['mpris:length']) || 0);
          const lengthSec = lenUs > 0 ? Math.round(lenUs / 1_000_000) : 0;
          const artUrl = String(unwrapVariant(meta['mpris:artUrl']) || '');
          const trackId = String(unwrapVariant(meta['mpris:trackid']) || '');
          const artId = artUrl ? await this.cacheArtwork(artUrl) : null;
          const lowerSvc = svc.toLowerCase();
          const isVideo =
            lowerSvc.includes('vlc') ||
            lowerSvc.includes('mpv') ||
            lowerSvc.includes('kodi') ||
            lowerSvc.includes('celluloid') ||
            Boolean(title && !album && lengthSec > 300);

          const prev = this.players.find((p) => p.id === svc);
          discovered.push({
            id: svc,
            name,
            status,
            trackIndex: 0,
            position: Math.max(0, posUs / 1_000_000),
            shuffle,
            loop,
            rate,
            subtitles: prev?.subtitles ?? false,
            fullscreen: prev?.fullscreen ?? false,
            lastUpdatedAt: Date.now(),
            trackId,
            artId,
            can: {
              play: unwrapVariant(props.CanPlay) !== false,
              pause: unwrapVariant(props.CanPause) !== false,
              next: unwrapVariant(props.CanGoNext) !== false,
              prev: unwrapVariant(props.CanGoPrevious) !== false,
              seek: unwrapVariant(props.CanSeek) !== false,
            },
            tracks: [
              {
                title: title || name,
                artist,
                album,
                length: lengthSec,
                isVideo,
                colors: [[45, 76, 160], [26, 30, 35], [111, 207, 151]],
                artId: artId || '',
              },
            ],
          });
        }
      }
    }

    if (discovered.length === 0 && this.hasPlayerctl) {
      const pList = await execQuiet('playerctl', ['-l'], 900);
      if (pList) {
        for (const pName of pList.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          const out = await execQuiet(
            'playerctl',
            ['-p', pName, 'metadata', '--format', '{{status}}\t{{title}}\t{{artist}}\t{{album}}\t{{mpris:length}}\t{{position}}\t{{mpris:artUrl}}'],
            900
          );
          if (!out) continue;
          const [rawSt, title, artist, album, lenStr, posStr, artUrl] = out.split('\t');
          const status: PlayerState['status'] = rawSt === 'Playing' ? 'Playing' : rawSt === 'Paused' ? 'Paused' : 'Stopped';
          const lenSec = Number(lenStr || 0) > 0 ? Math.round(Number(lenStr) / 1_000_000) : 0;
          const posSec = Number(posStr || 0) > 0 ? Number(posStr) / 1_000_000 : 0;
          const artId = artUrl?.trim() ? await this.cacheArtwork(artUrl.trim()) : null;
          const svcId = `org.mpris.MediaPlayer2.${pName}`;
          const niceName = pName.split('.')[0];
          discovered.push({
            id: svcId,
            name: niceName.charAt(0).toUpperCase() + niceName.slice(1),
            status,
            trackIndex: 0,
            position: posSec,
            shuffle: null,
            loop: null,
            rate: 1,
            subtitles: false,
            fullscreen: false,
            lastUpdatedAt: Date.now(),
            artId,
            can: { play: true, pause: true, next: true, prev: true, seek: lenSec > 0 },
            tracks: [
              {
                title: (title || niceName).trim(),
                artist: (artist || '').trim(),
                album: (album || '').trim(),
                length: lenSec,
                isVideo: pName.includes('vlc') || pName.includes('mpv'),
                colors: [[45, 76, 160], [26, 30, 35], [111, 207, 151]],
                artId: artId || '',
              },
            ],
          });
        }
      }
    }

    this.players = discovered;
    if (!this.players.some((p) => p.id === this.activeId)) {
      const playing = this.players.find((p) => p.status === 'Playing');
      this.activeId = playing?.id || this.players[0]?.id || '';
    }
    const active = this.players.find((p) => p.id === this.activeId) || null;
    this.realActiveTrack = active
      ? {
          title: active.tracks[0]?.title || active.name,
          artist: active.tracks[0]?.artist || '',
          album: active.tracks[0]?.album || '',
          length: active.tracks[0]?.length || 0,
          art: active.artId ?? null,
          isVideo: Boolean(active.tracks[0]?.isVideo),
        }
      : null;
  }

  private syncPositions(): void {
    const now = Date.now();
    for (const p of this.players) {
      if (p.status === 'Playing') {
        const dt = ((now - p.lastUpdatedAt) / 1000) * p.rate;
        const track = p.tracks[p.trackIndex];
        let pos = p.position + dt;
        if (track && track.length > 0 && pos >= track.length) {
          if (!this.realMode) {
            if (p.loop === 'Track') {
              pos = pos % track.length;
            } else {
              p.trackIndex = (p.trackIndex + 1) % p.tracks.length;
              pos = 0;
            }
          } else {
            pos = track.length;
          }
        }
        p.position = pos;
      }
      p.lastUpdatedAt = now;
    }
  }

  private currentPlayer(): PlayerState | undefined {
    return this.players.find((p) => p.id === this.activeId) ?? this.players[0];
  }

  getState() {
    this.syncPositions();
    const active = this.currentPlayer();
    if (!active) {
      return {
        players: [],
        active: null,
        status: 'Stopped',
        title: '',
        artist: '',
        album: '',
        art: null,
        length: 0,
        position: 0,
        can: { play: false, pause: false, next: false, prev: false, seek: false },
        shuffle: null,
        loop: null,
        volume: this.volume,
        muted: this.muted,
        vol_source: 'system',
        audioSink: this.audioSink,
        rate: 1,
        subtitles: false,
        fullscreen: false,
        isVideo: false,
        error: null,
      };
    }

    const track = active.tracks[active.trackIndex] || active.tracks[0];
    return {
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
      })),
      active: active.id,
      status: active.status,
      title: this.realMode && this.realActiveTrack ? this.realActiveTrack.title : track.title,
      artist: this.realMode && this.realActiveTrack ? this.realActiveTrack.artist : track.artist,
      album: this.realMode && this.realActiveTrack ? this.realActiveTrack.album : track.album,
      art: this.realMode ? (active.artId ?? null) : track.artId,
      length: track.length,
      position: active.position,
      can: active.can,
      shuffle: active.shuffle,
      loop: active.loop,
      volume: this.volume,
      muted: this.muted,
      vol_source: 'system',
      audioSink: this.audioSink,
      rate: active.rate,
      subtitles: active.subtitles,
      fullscreen: active.fullscreen,
      isVideo: Boolean(track.isVideo),
      error: null,
    };
  }

  async command(m: Record<string, unknown>) {
    this.syncPositions();
    const cmd = String(m.cmd || '');
    const active = this.currentPlayer();

    if (this.realMode) {
      if (cmd === 'select') {
        const target = String(m.player || '');
        if (this.players.some((p) => p.id === target)) {
          this.activeId = target;
        }
      } else if (cmd === 'volume') {
        const val = Math.max(0, Math.min(100, Math.round(Number(m.value ?? 50))));
        this.volume = val;
        if (this.hasWpctl) {
          await execQuiet('wpctl', ['set-volume', '@DEFAULT_AUDIO_SINK@', (val / 100).toFixed(2)], 800);
        } else if (this.hasPactl) {
          await execQuiet('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${val}%`], 800);
        }
      } else if (cmd === 'mute') {
        this.muted = !this.muted;
        if (this.hasWpctl) {
          await execQuiet('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', 'toggle'], 800);
        } else if (this.hasPactl) {
          await execQuiet('pactl', ['set-sink-mute', '@DEFAULT_SINK@', 'toggle'], 800);
        }
      } else if (cmd === 'audio_sink') {
        const sink = String(m.sink || '') as AudioSinkId;
        if (sink === 'headphones' || sink === 'speakers' || sink === 'hdmi') {
          this.audioSink = sink;
          const sinks = await this.listAudioSinks();
          const match = sinks.find((s) => classifySink(s) === sink);
          if (match && this.hasPactl) {
            await execQuiet('pactl', ['set-default-sink', match.name], 1000);
            const inputsOut = await execQuiet('pactl', ['list', 'short', 'sink-inputs'], 800);
            if (inputsOut) {
              for (const line of inputsOut.split(/\r?\n/)) {
                const inputId = line.trim().split(/\s+/)[0];
                if (inputId && /^\d+$/.test(inputId)) {
                  await execQuiet('pactl', ['move-sink-input', inputId, match.name], 600);
                }
              }
            }
          }
        }
      } else if (active && this.hasBusctl) {
        const svc = active.id;
        const obj = '/org/mpris/MediaPlayer2';
        const iface = 'org.mpris.MediaPlayer2.Player';
        if (cmd === 'playpause') {
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'PlayPause'], 1000);
        } else if (cmd === 'play') {
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'Play'], 1000);
        } else if (cmd === 'pause') {
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'Pause'], 1000);
        } else if (cmd === 'stop') {
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'Stop'], 1000);
        } else if (cmd === 'next') {
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'Next'], 1000);
        } else if (cmd === 'previous') {
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'Previous'], 1000);
        } else if (cmd === 'seek_by') {
          const us = Math.round(Number(m.seconds || 0) * 1_000_000);
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'Seek', 'x', String(us)], 1000);
        } else if (cmd === 'seek_to' && active.trackId) {
          const us = Math.max(0, Math.round(Number(m.seconds || 0) * 1_000_000));
          await execQuiet('busctl', ['--user', 'call', svc, obj, iface, 'SetPosition', 'ox', active.trackId, String(us)], 1000);
        } else if (cmd === 'shuffle') {
          const on = Boolean(m.on) ? 'true' : 'false';
          await execQuiet('busctl', ['--user', 'set-property', svc, obj, iface, 'Shuffle', 'b', on], 1000);
        } else if (cmd === 'loop') {
          const mode = String(m.mode || 'None');
          if (mode === 'None' || mode === 'Track' || mode === 'Playlist') {
            await execQuiet('busctl', ['--user', 'set-property', svc, obj, iface, 'LoopStatus', 's', mode], 1000);
          }
        } else if (cmd === 'rate') {
          const r = Number(m.rate ?? 1);
          if ([0.5, 0.75, 1, 1.25, 1.5, 2].includes(r)) {
            await execQuiet('busctl', ['--user', 'set-property', svc, obj, iface, 'Rate', 'd', String(r)], 1000);
          }
        } else if (cmd === 'subtitles') {
          active.subtitles = !active.subtitles;
          this.onKey?.(svc.toLowerCase().includes('vlc') ? 'v' : 'c');
        } else if (cmd === 'fullscreen') {
          active.fullscreen = !active.fullscreen;
          this.onKey?.('f');
        }
      }

      await this.refreshHost();
      const state = this.getState();
      this.onChange?.(state);
      return state;
    }

    if (!active) return this.getState();

    if (cmd === 'select') {
      const target = String(m.player || '');
      if (this.players.some((p) => p.id === target)) {
        this.activeId = target;
      }
    } else if (cmd === 'playpause') {
      active.status = active.status === 'Playing' ? 'Paused' : 'Playing';
    } else if (cmd === 'play') {
      active.status = 'Playing';
    } else if (cmd === 'pause') {
      active.status = 'Paused';
    } else if (cmd === 'stop') {
      active.status = 'Stopped';
      active.position = 0;
    } else if (cmd === 'next') {
      active.trackIndex = (active.trackIndex + 1) % active.tracks.length;
      active.position = 0;
    } else if (cmd === 'previous') {
      if (active.position > 4) {
        active.position = 0;
      } else {
        active.trackIndex = (active.trackIndex - 1 + active.tracks.length) % active.tracks.length;
        active.position = 0;
      }
    } else if (cmd === 'seek_to') {
      const track = active.tracks[active.trackIndex];
      const sec = Number(m.seconds || 0);
      active.position = Math.max(0, Math.min(track.length, sec));
    } else if (cmd === 'seek_by') {
      const track = active.tracks[active.trackIndex];
      const sec = Number(m.seconds || 0);
      active.position = Math.max(0, Math.min(track.length, active.position + sec));
    } else if (cmd === 'shuffle') {
      active.shuffle = Boolean(m.on);
    } else if (cmd === 'loop') {
      const mode = String(m.mode || 'None');
      if (mode === 'None' || mode === 'Track' || mode === 'Playlist') {
        active.loop = mode;
      }
    } else if (cmd === 'volume') {
      const val = Number(m.value ?? 50);
      this.volume = Math.max(0, Math.min(100, Math.round(val)));
    } else if (cmd === 'mute') {
      this.muted = !this.muted;
    } else if (cmd === 'rate') {
      const r = Number(m.rate ?? 1);
      if ([0.5, 0.75, 1, 1.25, 1.5, 2].includes(r)) {
        active.rate = r;
      }
    } else if (cmd === 'subtitles') {
      active.subtitles = !active.subtitles;
    } else if (cmd === 'fullscreen') {
      active.fullscreen = !active.fullscreen;
    } else if (cmd === 'audio_sink') {
      const sink = String(m.sink || '') as AudioSinkId;
      if (sink === 'headphones' || sink === 'speakers' || sink === 'hdmi') {
        this.audioSink = sink;
      }
    }

    active.lastUpdatedAt = Date.now();
    const state = this.getState();
    this.onChange?.(state);
    return state;
  }

  art(aid: string): { bytes: Buffer; mime: string } | null {
    return this.artCache.get(aid) ?? null;
  }
}
