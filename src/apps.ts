export type TileKind = 'app' | 'toggle' | 'folder';

export interface AppEntry {
  id: string;
  name: string;
  kind: TileKind;
  color: string;
  accent: string;
  glyph: string;
  targetPath?: string;
}

const ALL_APPS: AppEntry[] = [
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
  // Tasti a due stati (5)
  { id: 'toggle:mic-mute', name: 'Microfono muto', kind: 'toggle', color: '#3b3355', accent: '#f472b6', glyph: 'mic' },
  { id: 'toggle:dnd', name: 'Non disturbare', kind: 'toggle', color: '#3730a3', accent: '#c7d2fe', glyph: 'moon' },
  { id: 'toggle:vpn', name: 'VPN', kind: 'toggle', color: '#065f46', accent: '#6ee7b7', glyph: 'shield' },
  { id: 'toggle:nightlight', name: 'Luce notturna', kind: 'toggle', color: '#7c2d12', accent: '#fed7aa', glyph: 'sun' },
  // Cartelle sul PC (58)
  { id: 'folder:~/Documenti', name: 'Cartella Documenti', kind: 'folder', color: '#1e3a8a', accent: '#93c5fd', glyph: 'folder', targetPath: '~/Documenti' },
  { id: 'folder:~/Scaricati', name: 'Cartella Scaricati', kind: 'folder', color: '#0369a1', accent: '#bae6fd', glyph: 'folder', targetPath: '~/Scaricati' },
  { id: 'folder:~/Immagini', name: 'Cartella Immagini', kind: 'folder', color: '#6d28d9', accent: '#ddd6fe', glyph: 'folder', targetPath: '~/Immagini' },
  { id: 'folder:~/Progetti', name: 'Cartella Progetti', kind: 'folder', color: '#0f766e', accent: '#99f6e4', glyph: 'folder', targetPath: '~/Progetti' },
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

export class AppCatalog {
  private apps = new Map<string, AppEntry>();

  constructor() {
    this.scan();
  }

  scan(): number {
    this.apps.clear();
    for (const a of ALL_APPS) {
      this.apps.set(a.id, a);
    }
    return this.apps.size;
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

  iconSvg(id: string): string | null {
    const app = this.apps.get(id);
    if (!app) return null;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
  <rect x="4" y="4" width="88" height="88" rx="22" fill="${app.color}"/>
  ${glyphSvg(app.glyph, app.accent)}
</svg>`;
  }
}
