import crypto from 'node:crypto';
import { renderAlbumArtPng } from './pngRenderer.js';
import type { AudioSinkId } from './system.js';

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
  shuffle: boolean;
  loop: 'None' | 'Playlist' | 'Track';
  rate: number;
  subtitles: boolean;
  fullscreen: boolean;
  lastUpdatedAt: number;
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

export class MediaService {
  private players: PlayerState[];
  private activeId = 'org.mpris.MediaPlayer2.spotify';
  private volume = 68;
  private muted = false;
  public audioSink: AudioSinkId = 'headphones';
  private artCache = new Map<string, Buffer>();
  public onChange?: (state: ReturnType<MediaService['getState']>) => void;
  public hasSubscribers: () => boolean = () => false;
  private timer: NodeJS.Timeout | null = null;

  constructor() {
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
        this.artCache.set(t.artId, renderAlbumArtPng(t.colors[0], t.colors[1], t.colors[2]));
      }
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.syncPositions();
      if (this.hasSubscribers()) {
        this.onChange?.(this.getState());
      }
    }, 3000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private syncPositions(): void {
    const now = Date.now();
    for (const p of this.players) {
      if (p.status === 'Playing') {
        const dt = ((now - p.lastUpdatedAt) / 1000) * p.rate;
        const track = p.tracks[p.trackIndex];
        let pos = p.position + dt;
        if (pos >= track.length) {
          if (p.loop === 'Track') {
            pos = pos % track.length;
          } else {
            p.trackIndex = (p.trackIndex + 1) % p.tracks.length;
            pos = 0;
          }
        }
        p.position = pos;
      }
      p.lastUpdatedAt = now;
    }
  }

  private currentPlayer(): PlayerState {
    return this.players.find((p) => p.id === this.activeId) ?? this.players[0];
  }

  getState() {
    this.syncPositions();
    const active = this.currentPlayer();
    const track = active.tracks[active.trackIndex];
    return {
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
      })),
      active: active.id,
      status: active.status,
      title: track.title,
      artist: track.artist,
      album: track.album,
      art: track.artId,
      length: track.length,
      position: active.position,
      can: {
        play: true,
        pause: true,
        next: active.tracks.length > 1,
        prev: active.tracks.length > 1,
        seek: true,
      },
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

  command(m: Record<string, unknown>) {
    this.syncPositions();
    const cmd = String(m.cmd || '');
    const active = this.currentPlayer();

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

  art(aid: string): Buffer | null {
    return this.artCache.get(aid) ?? null;
  }
}
