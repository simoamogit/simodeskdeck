import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  collapseHome,
  expandHome,
  isRealHost,
  resolveXdgUserDirs,
  runCmd,
  runCmdSync,
  spawnDetachedWithLog,
  whichCmd,
} from './linuxEnv.js';

export type TileKind = 'app' | 'toggle' | 'folder';

export interface AppEntry {
  id: string;
  name: string;
  kind: TileKind;
  color: string;
  accent: string;
  glyph: string;
  targetPath?: string;
  desktopPath?: string;
  execCmd?: string;
  workDir?: string;
  iconName?: string;
  iconPath?: string | null;
  wmClass?: string;
  terminal?: boolean;
}

function buildFolderTiles(): AppEntry[] {
  const xdg = isRealHost() ? resolveXdgUserDirs() : {};
  const docs = xdg.documents ? collapseHome(xdg.documents) : '~/Documenti';
  const dls = xdg.download ? collapseHome(xdg.download) : '~/Scaricati';
  const pics = xdg.pictures ? collapseHome(xdg.pictures) : '~/Immagini';
  const desk = xdg.desktop ? collapseHome(xdg.desktop) : '~/Progetti';
  return [
    { id: `folder:${docs}`, name: `Cartella ${docs.split('/').pop() || 'Documenti'}`, kind: 'folder', color: '#1e3a8a', accent: '#93c5fd', glyph: 'folder', targetPath: docs },
    { id: `folder:${dls}`, name: `Cartella ${dls.split('/').pop() || 'Scaricati'}`, kind: 'folder', color: '#0369a1', accent: '#bae6fd', glyph: 'folder', targetPath: dls },
    { id: `folder:${pics}`, name: `Cartella ${pics.split('/').pop() || 'Immagini'}`, kind: 'folder', color: '#6d28d9', accent: '#ddd6fe', glyph: 'folder', targetPath: pics },
    { id: `folder:${desk}`, name: `Cartella ${desk.split('/').pop() || 'Scrivania'}`, kind: 'folder', color: '#0f766e', accent: '#99f6e4', glyph: 'folder', targetPath: desk },
  ];
}

const SPECIAL_TILES: AppEntry[] = [
  { id: 'toggle:mic-mute', name: 'Microfono muto', kind: 'toggle', color: '#3b3355', accent: '#f472b6', glyph: 'mic' },
  { id: 'toggle:dnd', name: 'Non disturbare', kind: 'toggle', color: '#3730a3', accent: '#c7d2fe', glyph: 'moon' },
  { id: 'toggle:vpn', name: 'VPN', kind: 'toggle', color: '#065f46', accent: '#6ee7b7', glyph: 'shield' },
  { id: 'toggle:nightlight', name: 'Luce notturna', kind: 'toggle', color: '#7c2d12', accent: '#fed7aa', glyph: 'sun' },
  ...buildFolderTiles(),
];

const DEMO_APPS: AppEntry[] = [
  { id: 'firefox', name: 'Firefox', kind: 'app', color: '#ff7139', accent: '#ffbd4f', glyph: 'browser' },
  { id: 'terminal', name: 'Terminale', kind: 'app', color: '#2b323b', accent: '#6fcf97', glyph: 'terminal' },
  { id: 'spotify', name: 'Spotify', kind: 'app', color: '#1db954', accent: '#12181c', glyph: 'music' },
  { id: 'files', name: 'File', kind: 'app', color: '#3b82f6', accent: '#93c5fd', glyph: 'folder' },
  { id: 'vscode', name: 'VS Code', kind: 'app', color: '#007acc', accent: '#60a5fa', glyph: 'code' },
  { id: 'vlc', name: 'VLC Media Player', kind: 'app', color: '#ff8800', accent: '#fef3c7', glyph: 'cone' },
  { id: 'writer', name: 'LibreOffice Writer', kind: 'app', color: '#2563eb', accent: '#dbeafe', glyph: 'doc' },
  { id: 'settings', name: 'Impostazioni', kind: 'app', color: '#64748b', accent: '#e2e8f0', glyph: 'gear' },
  { id: 'calc', name: 'LibreOffice Calc', kind: 'app', color: '#16a34a', accent: '#dcfce7', glyph: 'grid' },
  { id: 'gimp', name: 'GIMP', kind: 'app', color: '#785a46', accent: '#f5d0a9', glyph: 'brush' },
  { id: 'thunderbird', name: 'Thunderbird', kind: 'app', color: '#0a84ff', accent: '#e0f2fe', glyph: 'mail' },
  { id: 'telegram', name: 'Telegram Desktop', kind: 'app', color: '#229ed9', accent: '#ffffff', glyph: 'send' },
  { id: 'discord', name: 'Discord', kind: 'app', color: '#5865f2', accent: '#ffffff', glyph: 'chat' },
  { id: 'obs', name: 'OBS Studio', kind: 'app', color: '#302e38', accent: '#f43f5e', glyph: 'rec' },
  { id: 'okular', name: 'Okular PDF', kind: 'app', color: '#1d4ed8', accent: '#bfdbfe', glyph: 'pdf' },
  { id: 'calculator', name: 'Calcolatrice', kind: 'app', color: '#0f766e', accent: '#99f6e4', glyph: 'calc' },
  ...SPECIAL_TILES,
];

export const DEFAULT_PINNED = [
  'firefox',
  'terminal',
  'spotify',
  'vscode',
  'vlc',
  'toggle:mic-mute',
  'toggle:dnd',
  'toggle:vpn',
  'folder:~/Documenti',
];

function glyphSvg(glyph: string, accent: string): string {
  switch (glyph) {
    case 'browser':
      return `<circle cx="48" cy="48" r="24" fill="none" stroke="${accent}" stroke-width="5"/><circle cx="48" cy="48" r="10" fill="${accent}"/>`;
    case 'terminal':
      return `<path d="M26 34l14 14-14 14M46 62h24" fill="none" stroke="${accent}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`;
    case 'music':
      return `<path d="M32 40c10-4 22-3 32 3M34 50c9-3 19-2 27 2M36 60c7-2 15-1 21 2" fill="none" stroke="${accent}" stroke-width="5.5" stroke-linecap="round"/>`;
    case 'folder':
      return `<path d="M22 34a5 5 0 015-5h14l6 6h22a5 5 0 015 5v24a5 5 0 01-5 5H27a5 5 0 01-5-5V34z" fill="${accent}"/>`;
    case 'code':
      return `<path d="M36 34L22 48l14 14M60 34l14 14-14 14M52 28l-8 40" fill="none" stroke="${accent}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>`;
    case 'cone':
      return `<path d="M48 22l18 44H30l18-44z" fill="${accent}"/><path d="M24 68h48" stroke="${accent}" stroke-width="6" stroke-linecap="round"/>`;
    case 'doc':
      return `<rect x="28" y="22" width="40" height="52" rx="6" fill="none" stroke="${accent}" stroke-width="5"/><path d="M36 38h24M36 48h24M36 58h16" stroke="${accent}" stroke-width="4.5" stroke-linecap="round"/>`;
    case 'gear':
      return `<circle cx="48" cy="48" r="16" fill="none" stroke="${accent}" stroke-width="8" stroke-dasharray="10 6"/><circle cx="48" cy="48" r="7" fill="${accent}"/>`;
    case 'grid':
      return `<rect x="26" y="26" width="44" height="44" rx="5" fill="none" stroke="${accent}" stroke-width="4.5"/><path d="M26 41h44M26 56h44M41 26v44M56 26v44" stroke="${accent}" stroke-width="3.5"/>`;
    case 'brush':
      return `<path d="M64 26L38 52l6 6 26-26-6-6zM36 54c-6 2-10 8-10 14 7 0 13-3 15-9l-5-5z" fill="${accent}"/>`;
    case 'mail':
      return `<rect x="24" y="30" width="48" height="36" rx="5" fill="none" stroke="${accent}" stroke-width="5"/><path d="M26 33l22 17 22-17" fill="none" stroke="${accent}" stroke-width="5" stroke-linejoin="round"/>`;
    case 'send':
      return `<path d="M70 26L24 46l16 7 22-17-15 21 15 11 8-42z" fill="${accent}"/>`;
    case 'chat':
      return `<path d="M26 32h44a4 4 0 014 4v24a4 4 0 01-4 4H42l-12 10V64h-4a4 4 0 01-4-4V36a4 4 0 014-4z" fill="none" stroke="${accent}" stroke-width="5" stroke-linejoin="round"/>`;
    case 'rec':
      return `<circle cx="48" cy="48" r="22" fill="none" stroke="${accent}" stroke-width="5"/><circle cx="48" cy="48" r="10" fill="${accent}"/>`;
    case 'pdf':
      return `<rect x="28" y="22" width="40" height="52" rx="6" fill="none" stroke="${accent}" stroke-width="5"/><path d="M36 50c6-12 18-12 24 0" fill="none" stroke="${accent}" stroke-width="5" stroke-linecap="round"/>`;
    case 'calc':
      return `<rect x="28" y="22" width="40" height="52" rx="6" fill="none" stroke="${accent}" stroke-width="5"/><path d="M36 34h24M38 48h6M52 48h6M38 60h6M52 60h6" stroke="${accent}" stroke-width="5" stroke-linecap="round"/>`;
    case 'mic':
      return `<rect x="40" y="22" width="16" height="28" rx="8" fill="${accent}"/><path d="M30 44a18 18 0 0036 0M48 62v12M38 74h20" fill="none" stroke="${accent}" stroke-width="5" stroke-linecap="round"/>`;
    case 'moon':
      return `<path d="M60 58A20 20 0 0138 26a22 22 0 1028 32z" fill="${accent}"/>`;
    case 'shield':
      return `<path d="M48 22l22 9v15c0 14-9 24-22 29-13-5-22-15-22-29V31l22-9z" fill="none" stroke="${accent}" stroke-width="5" stroke-linejoin="round"/>`;
    case 'sun':
      return `<circle cx="48" cy="48" r="14" fill="${accent}"/><path d="M48 22v6M48 68v6M22 48h6M68 48h6M30 30l4 4M62 62l4 4M66 30l-4 4M34 62l-4 4" stroke="${accent}" stroke-width="4.5" stroke-linecap="round"/>`;
    default:
      return `<circle cx="48" cy="48" r="18" fill="${accent}"/>`;
  }
}

function colorForString(s: string): [string, string] {
  const palette: Array<[string, string]> = [
    ['#3b82f6', '#dbeafe'],
    ['#10b981', '#d1fae5'],
    ['#f97316', '#ffedd5'],
    ['#8b5cf6', '#ede9fe'],
    ['#ec4899', '#fce7f3'],
    ['#06b6d4', '#cffafe'],
    ['#64748b', '#f1f5f9'],
  ];
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

export function parseDesktopFile(content: string, lang = 'it'): Record<string, string> | null {
  let inMain = false;
  const raw: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('[')) {
      inMain = trimmed === '[Desktop Entry]';
      continue;
    }
    if (!inMain) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    raw[key] = val;
  }
  if (raw.Type && raw.Type !== 'Application') return null;
  if (raw.NoDisplay === 'true' || raw.Hidden === 'true') return null;
  if (!raw.Exec || !raw.Name) return null;

  const localizedName =
    raw[`Name[${lang}]`] ||
    raw[`Name[${lang.split('_')[0]}]`] ||
    raw.Name;
  raw._localizedName = localizedName;
  return raw;
}

export function parseExecTokens(execLine: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < execLine.length; i++) {
    const ch = execLine[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens.filter((t) => !/^%[fFuUdDnNickvm]$/.test(t) && t !== '@@' && t !== '@@u');
}

function readKdeIconTheme(): string {
  try {
    const kdeglobals = path.join(os.homedir(), '.config', 'kdeglobals');
    if (fs.existsSync(kdeglobals)) {
      const txt = fs.readFileSync(kdeglobals, 'utf8');
      let inIcons = false;
      for (const line of txt.split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith('[')) {
          inIcons = t === '[Icons]';
          continue;
        }
        if (inIcons && t.startsWith('Theme=')) {
          return t.slice('Theme='.length).trim();
        }
      }
    }
  } catch {
    // ignore
  }
  return 'breeze';
}

function buildIconSearchDirs(theme: string): string[] {
  const home = os.homedir();
  const themes = Array.from(new Set([theme, 'breeze', 'breeze-dark', 'Adwaita', 'hicolor'].filter(Boolean)));
  const bases = [
    path.join(home, '.local/share/icons'),
    path.join(home, '.icons'),
    path.join(home, '.local/share/flatpak/exports/share/icons'),
    '/var/lib/flatpak/exports/share/icons',
    '/usr/share/icons',
    '/usr/local/share/icons',
  ];
  const dirs: string[] = [];
  const subdirs = [
    'scalable/apps',
    'scalable/categories',
    'scalable/places',
    '128x128/apps',
    '96x96/apps',
    '64x64/apps',
    '48x48/apps',
    'apps/scalable',
    'apps/64',
    'apps/48',
    'apps/32',
  ];
  for (const th of themes) {
    for (const base of bases) {
      const thDir = path.join(base, th);
      if (!fs.existsSync(thDir)) continue;
      for (const sub of subdirs) {
        const d = path.join(thDir, sub);
        if (fs.existsSync(d)) dirs.push(d);
      }
    }
  }
  if (fs.existsSync('/usr/share/pixmaps')) dirs.push('/usr/share/pixmaps');
  return dirs;
}

function resolveIconFile(iconName: string | undefined, searchDirs: string[]): string | null {
  if (!iconName) return null;
  if (iconName.startsWith('/')) {
    return fs.existsSync(iconName) ? iconName : null;
  }
  const exts = ['.svg', '.png', '.webp'];
  for (const dir of searchDirs) {
    for (const ext of exts) {
      const p = path.join(dir, iconName + ext);
      if (fs.existsSync(p)) return p;
    }
    const exact = path.join(dir, iconName);
    if (fs.existsSync(exact) && fs.statSync(exact).isFile()) return exact;
  }
  return null;
}

export class AppCatalog {
  private apps = new Map<string, AppEntry>();
  private readonly realMode: boolean;
  private iconDirs: string[] = [];

  constructor(realMode = isRealHost()) {
    this.realMode = realMode;
    this.scan();
  }

  scan(): number {
    this.apps.clear();
    if (!this.realMode) {
      for (const a of DEMO_APPS) this.apps.set(a.id, a);
      return this.apps.size;
    }

    const lang = (process.env.DESKDECK_LANG || process.env.LANG || 'it').split('.')[0];
    const theme = readKdeIconTheme();
    this.iconDirs = buildIconSearchDirs(theme);

    const home = os.homedir();
    const dirs = [
      path.join(home, '.local/share/applications'),
      path.join(home, '.local/share/flatpak/exports/share/applications'),
      '/var/lib/flatpak/exports/share/applications',
      '/var/lib/snapd/desktop/applications',
      '/usr/local/share/applications',
      '/usr/share/applications',
    ];

    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      let files: string[];
      try {
        files = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith('.desktop')) continue;
        const id = file.slice(0, -'.desktop'.length);
        if (this.apps.has(id)) continue;
        const full = path.join(dir, file);
        try {
          const content = fs.readFileSync(full, 'utf8');
          const parsed = parseDesktopFile(content, lang);
          if (!parsed) continue;
          const [color, accent] = colorForString(id);
          const iconPath = resolveIconFile(parsed.Icon, this.iconDirs);
          this.apps.set(id, {
            id,
            name: parsed._localizedName,
            kind: 'app',
            color,
            accent,
            glyph: 'default',
            desktopPath: full,
            execCmd: parsed.Exec,
            workDir: parsed.Path || undefined,
            iconName: parsed.Icon,
            iconPath,
            wmClass: parsed.StartupWMClass,
            terminal: parsed.Terminal === 'true',
          });
        } catch {
          // ignore unreadable desktop file
        }
      }
    }

    for (const sp of SPECIAL_TILES) {
      this.apps.set(sp.id, sp);
    }

    return this.apps.size;
  }

  defaultPinned(): string[] {
    if (!this.realMode) return [...DEFAULT_PINNED];
    const preferred = [
      'org.kde.dolphin',
      'org.kde.konsole',
      'com.mitchellh.ghostty',
      'firefox',
      'firefox-esr',
      'app.zen_browser.zen',
      'code',
      'spotify',
      'vlc',
      'org.kde.okular',
    ];
    const picked: string[] = [];
    for (const id of preferred) {
      if (this.apps.has(id)) picked.push(id);
      if (picked.length >= 5) break;
    }
    if (!picked.length) {
      for (const a of this.apps.values()) {
        if (a.kind === 'app') picked.push(a.id);
        if (picked.length >= 5) break;
      }
    }
    const xdg = resolveXdgUserDirs();
    const docTile = `folder:${xdg.documents ? collapseHome(xdg.documents) : '~/Documenti'}`;
    picked.push('toggle:mic-mute', 'toggle:dnd', 'toggle:vpn', docTile);
    return picked;
  }

  registerFolderTile(dirPath: string): AppEntry {
    const clean = dirPath.trim() || '~/Documenti';
    const id = `folder:${clean}`;
    const existing = this.apps.get(id);
    if (existing) return existing;
    const label = clean === '~' ? 'Cartella Home' : `Cartella ${clean.split('/').pop()}`;
    const entry: AppEntry = {
      id,
      name: label,
      kind: 'folder',
      color: '#1e3a8a',
      accent: '#93c5fd',
      glyph: 'folder',
      targetPath: clean,
    };
    this.apps.set(id, entry);
    return entry;
  }

  get(id: string): AppEntry | undefined {
    return this.apps.get(id);
  }

  listing(): Array<{ id: string; name: string; kind: TileKind; targetPath?: string }> {
    return Array.from(this.apps.values())
      .sort((a, b) => a.name.localeCompare(b.name, 'it'))
      .map((a) => ({ id: a.id, name: a.name, kind: a.kind, targetPath: a.targetPath }));
  }

  async launchApp(entry: AppEntry): Promise<void> {
    if (!this.realMode) return;

    if (entry.kind === 'folder') {
      const target = expandHome(entry.targetPath || '~');
      const gio = whichCmd('gio');
      if (gio) {
        await spawnDetachedWithLog(gio, ['open', target]);
        return;
      }
      const xdg = whichCmd('xdg-open');
      if (xdg) {
        await spawnDetachedWithLog(xdg, [target]);
        return;
      }
      throw new Error('gio e xdg-open non disponibili');
    }

    const mode = process.env.DESKDECK_LAUNCH || 'auto';
    const gio = whichCmd('gio');
    if (gio && mode !== 'exec' && entry.desktopPath) {
      try {
        await spawnDetachedWithLog(gio, ['launch', entry.desktopPath]);
        return;
      } catch (err) {
        if (mode === 'gio') throw err;
      }
    }

    if (entry.execCmd) {
      const tokens = parseExecTokens(entry.execCmd);
      if (tokens.length > 0) {
        const [bin, ...args] = tokens;
        await spawnDetachedWithLog(bin, args, entry.workDir);
        return;
      }
    }

    throw new Error(`Impossibile avviare ${entry.name}`);
  }

  async detectRunningAppIdsAsync(): Promise<string[]> {
    if (!this.realMode) return [];
    const { stdout } = await runCmd('ps', ['-eo', 'comm'], 1500, undefined, { LANG: 'C', LC_ALL: 'C' });
    if (!stdout) return [];
    const comms = new Set(
      stdout
        .toLowerCase()
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const running: string[] = [];
    for (const app of this.apps.values()) {
      if (app.kind !== 'app') continue;
      const tokens = app.execCmd ? parseExecTokens(app.execCmd) : [];
      const exeBase = tokens[0] ? path.basename(tokens[0]).toLowerCase() : '';
      const shortId = app.id.split('.').pop()?.toLowerCase() || app.id.toLowerCase();
      const needle = exeBase && exeBase !== 'flatpak' && exeBase !== 'env' ? exeBase : shortId;
      if (needle.length < 3) continue;
      if (comms.has(needle) || comms.has(needle.slice(0, 15))) {
        running.push(app.id);
      }
    }
    return running;
  }

  detectRunningAppIds(): string[] {
    if (!this.realMode) return [];
    const { stdout } = runCmdSync('ps', ['-eo', 'comm'], 1500);
    if (!stdout) return [];
    const comms = new Set(
      stdout
        .toLowerCase()
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const running: string[] = [];
    for (const app of this.apps.values()) {
      if (app.kind !== 'app') continue;
      const tokens = app.execCmd ? parseExecTokens(app.execCmd) : [];
      const exeBase = tokens[0] ? path.basename(tokens[0]).toLowerCase() : '';
      const shortId = app.id.split('.').pop()?.toLowerCase() || app.id.toLowerCase();
      const needle = exeBase && exeBase !== 'flatpak' && exeBase !== 'env' ? exeBase : shortId;
      if (needle.length < 3) continue;
      if (comms.has(needle) || comms.has(needle.slice(0, 15))) {
        running.push(app.id);
      }
    }
    return running;
  }

  async closeAppOnHost(app: AppEntry, force: boolean): Promise<boolean> {
    if (!this.realMode) return false;
    const tokens = app.execCmd ? parseExecTokens(app.execCmd) : [];
    const exeBase = tokens[0] ? path.basename(tokens[0]) : '';
    const shortId = app.id.split('.').pop() || app.id;
    const target = exeBase && exeBase !== 'flatpak' && exeBase !== 'env' ? exeBase : shortId;
    if (!target || target.length < 2) return false;
    const sig = force ? '-KILL' : '-TERM';
    const res = await runCmd('pkill', [sig, '-x', target], 1500);
    if (res.code === 0) return true;
    const resF = await runCmd('pkill', [sig, '-f', target], 1500);
    return resF.code === 0;
  }

  iconAsset(id: string): { contentType: string; data: Buffer | string } | null {
    const app = this.apps.get(id);
    if (!app) return null;

    if (app.iconPath && fs.existsSync(app.iconPath)) {
      try {
        const buf = fs.readFileSync(app.iconPath);
        const ext = path.extname(app.iconPath).toLowerCase();
        if (ext === '.svg') return { contentType: 'image/svg+xml', data: buf };
        if (ext === '.png') return { contentType: 'image/png', data: buf };
        if (ext === '.webp') return { contentType: 'image/webp', data: buf };
      } catch {
        // fallback to generated SVG
      }
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
  <rect x="4" y="4" width="88" height="88" rx="22" fill="${app.color}"/>
  ${app.glyph === 'default'
    ? `<text x="48" y="61" text-anchor="middle" font-family="system-ui,sans-serif" font-size="38" font-weight="700" fill="${app.accent}">${app.name.trim().charAt(0).toUpperCase()}</text>`
    : glyphSvg(app.glyph, app.accent)}
</svg>`;
    return { contentType: 'image/svg+xml', data: svg };
  }

  iconSvg(id: string): string | null {
    const asset = this.iconAsset(id);
    if (!asset) return null;
    return typeof asset.data === 'string' ? asset.data : asset.data.toString('utf8');
  }
}

export { collapseHome };
