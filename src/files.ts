import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandHome, isRealHost, resolveXdgUserDirs } from './linuxEnv.js';
import { renderAlbumArtPng } from './pngRenderer.js';

export type FileKind = 'image' | 'video' | 'audio' | 'text' | 'pdf' | 'other';

export interface VirtualFile {
  id: string;
  name: string;
  dir: string;
  absPath?: string;
  mime: string;
  kind: FileKind;
  size: number;
  mtime: number;
  bytes?: Buffer;
}

export interface FileMeta {
  id: string;
  name: string;
  dir: string;
  absPath?: string;
  mime: string;
  kind: FileKind;
  size: number;
  mtime: number;
  bytes?: Buffer;
}

export interface ShareLink {
  token: string;
  fileId: string;
  fileName: string;
  absPath?: string;
  expiresAt: number; // unix ms
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.opus': 'audio/opus',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.ts': 'text/plain',
  '.js': 'text/javascript',
  '.py': 'text/x-python',
  '.html': 'text/html',
  '.css': 'text/css',
  '.log': 'text/plain',
  '.sh': 'text/x-shellscript',
  '.yml': 'text/yaml',
  '.yaml': 'text/yaml',
  '.xml': 'text/xml',
  '.ini': 'text/plain',
  '.conf': 'text/plain',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
};

const SKIP_SEARCH_DIRS = new Set([
  'node_modules',
  '.git',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  '.local',
  '.config',
  'Trash',
]);

function inferMime(name: string, explicit?: string): string {
  if (explicit && explicit !== 'application/octet-stream') return explicit;
  const ext = path.extname(name).toLowerCase();
  return MIME_BY_EXT[ext] || explicit || 'application/octet-stream';
}

function classifyMime(name: string, mime: string): FileKind {
  const lower = name.toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp)$/.test(lower)) return 'image';
  if (mime.startsWith('video/') || /\.(mp4|webm|mkv|mov|avi)$/.test(lower)) return 'video';
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a|opus)$/.test(lower)) return 'audio';
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    /\.(txt|md|json|csv|ts|js|py|html|css|log|sh|yml|yaml|xml|ini|conf)$/.test(lower)
  ) {
    return 'text';
  }
  return 'other';
}

function makeId(seed: string): string {
  return crypto.createHash('sha1').update(seed).digest('hex').slice(0, 12);
}

function makeSampleWav(): Buffer {
  const sampleRate = 8000;
  const numSamples = sampleRate;
  const dataSize = numSamples;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const env = Math.min(1, Math.min(t * 10, (1 - t) * 5));
    buf[44 + i] = Math.round(128 + 50 * env * Math.sin(2 * Math.PI * 440 * t));
  }
  return buf;
}

export class FileStore {
  private dirs = new Set<string>([
    '~',
    '~/Documenti',
    '~/Documenti/Contratti',
    '~/Scaricati',
    '~/Immagini',
    '~/Video',
    '~/Progetti',
  ]);
  private files = new Map<string, VirtualFile>();
  private realPathById = new Map<string, string>();
  private shares = new Map<string, ShareLink>();
  private readonly realMode: boolean;
  private readonly homeRoot: string;

  constructor(realMode = isRealHost(), homeRoot?: string) {
    this.realMode = realMode;
    this.homeRoot = homeRoot || os.homedir();
    if (!this.realMode) {
      this.seed();
    }
  }

  private seed(): void {
    const now = Math.floor(Date.now() / 1000);
    const addSeed = (dir: string, name: string, mime: string, bytes: Buffer, ageSec = 0) => {
      const id = makeId(`${dir}/${name}`);
      this.files.set(id, {
        id,
        name,
        dir,
        mime,
        kind: classifyMime(name, mime),
        size: bytes.byteLength,
        mtime: now - ageSec,
        bytes,
      });
    };

    addSeed(
      '~/Documenti',
      'Appunti_Riunione.md',
      'text/markdown',
      Buffer.from(
        '# Appunti Riunione Progetto DeskDeck\n\n- Verifica touchpad multi-touch e mappa monitor\n- Controlli presentazione con puntatore laser\n- Firma in serie sui contratti Q4\n- Condivisione file in rete locale\n',
        'utf-8'
      ),
      1800
    );
    addSeed(
      '~/Documenti',
      'Budget_2026.csv',
      'text/csv',
      Buffer.from('Voce,Q1,Q2,Q3,Q4\nInfrastruttura,1200,1200,1350,1400\nHardware,850,400,200,600\nLicenze,300,300,300,300\n', 'utf-8'),
      7200
    );
    addSeed(
      '~/Immagini',
      'Screenshot_Desktop.png',
      'image/png',
      renderAlbumArtPng([48, 86, 175], [22, 34, 62], [111, 207, 151]),
      3600
    );
    addSeed(
      '~/Immagini',
      'Copertina_Studio.png',
      'image/png',
      renderAlbumArtPng([190, 72, 110], [82, 60, 148], [240, 198, 110]),
      14400
    );
    const minimalPdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 68 >> stream
BT /F1 18 Tf 50 760 Td (Report Mensile DeskDeck) Tj ET
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000241 00000 n 
0000000359 00000 n 
trailer << /Size 6 /Root 1 0 R >>
startxref
429
%%EOF`;
    addSeed('~/Scaricati', 'Report_Mensile.pdf', 'application/pdf', Buffer.from(minimalPdf, 'utf-8'), 5400);
    addSeed('~/Scaricati', 'Nota_Vocale.wav', 'audio/wav', makeSampleWav(), 9000);
    addSeed(
      '~/Video',
      'Demo_Animazione.svg',
      'image/svg+xml',
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#131720"/>
  <circle cx="320" cy="180" r="84" fill="none" stroke="#6d8dff" stroke-width="8"/>
  <polygon points="295,148 360,180 295,212" fill="#e9e7e2"/>
  <text x="320" y="316" fill="#8d949e" font-family="system-ui,sans-serif" font-size="18" text-anchor="middle">Anteprima Video DeskDeck</text>
</svg>`,
        'utf-8'
      ),
      21600
    );
    addSeed(
      '~/Progetti',
      'deskdeck.config.json',
      'application/json',
      Buffer.from(JSON.stringify({ host: 'DeskDeck-PC', port: 3000, layout: 'it', pdfApp: 'auto' }, null, 2), 'utf-8'),
      10800
    );
  }

  private collapseRel(absPath: string): string {
    const home = path.resolve(this.homeRoot);
    const resolved = path.resolve(absPath);
    if (resolved === home) return '~';
    if (resolved.startsWith(home + path.sep)) {
      return `~/${resolved.slice(home.length + 1).replace(/\\/g, '/')}`;
    }
    return resolved;
  }

  private resolveSafeHome(dirInput?: string): string {
    let homeReal: string;
    try {
      homeReal = fs.realpathSync(this.homeRoot);
    } catch {
      homeReal = path.resolve(this.homeRoot);
    }
    const raw = (dirInput || '~').trim() || '~';
    const expanded =
      raw === '~'
        ? homeReal
        : raw.startsWith('~/')
          ? path.join(homeReal, raw.slice(2))
          : expandHome(raw);
    let resolved: string;
    try {
      resolved = fs.realpathSync(expanded);
    } catch {
      resolved = path.resolve(expanded);
    }
    if (resolved !== homeReal && !resolved.startsWith(homeReal + path.sep)) {
      return homeReal;
    }
    return resolved;
  }

  private registerRealFile(absPath: string, st: fs.Stats): FileMeta {
    const id = makeId(absPath);
    this.realPathById.set(id, absPath);
    const name = path.basename(absPath);
    const mime = inferMime(name);
    return {
      id,
      name,
      dir: this.collapseRel(path.dirname(absPath)),
      absPath,
      mime,
      kind: classifyMime(name, mime),
      size: st.size,
      mtime: Math.floor(st.mtimeMs / 1000),
    };
  }

  normalizeDir(dir?: string): string {
    if (this.realMode) {
      return this.collapseRel(this.resolveSafeHome(dir));
    }
    const raw = (dir || '~').trim().replace(/\/+$/, '') || '~';
    return this.dirs.has(raw) ? raw : '~';
  }

  getQuickDirs(): Array<{ label: string; path: string }> {
    if (!this.realMode) {
      return [
        { label: 'Home', path: '~' },
        { label: 'Documenti', path: '~/Documenti' },
        { label: 'Scaricati', path: '~/Scaricati' },
        { label: 'Immagini', path: '~/Immagini' },
        { label: 'Video', path: '~/Video' },
        { label: 'Progetti', path: '~/Progetti' },
      ];
    }
    const out: Array<{ label: string; path: string }> = [{ label: 'Home', path: '~' }];
    const xdg = resolveXdgUserDirs(this.homeRoot);
    const candidates: Array<{ label: string; abs: string | undefined }> = [
      { label: 'Documenti', abs: xdg.documents },
      { label: 'Scaricati', abs: xdg.download },
      { label: 'Scrivania', abs: xdg.desktop },
      { label: 'Immagini', abs: xdg.pictures },
      { label: 'Musica', abs: xdg.music },
      { label: 'Video', abs: xdg.videos },
    ];
    const seen = new Set<string>(['~']);
    for (const c of candidates) {
      if (!c.abs || !fs.existsSync(c.abs)) continue;
      const collapsed = this.collapseRel(c.abs);
      if (seen.has(collapsed)) continue;
      seen.add(collapsed);
      out.push({ label: c.label, path: collapsed });
    }
    return out;
  }

  listAllDirs(): string[] {
    if (this.realMode) {
      const home = this.resolveSafeHome('~');
      const set = new Set<string>(['~']);
      for (const q of this.getQuickDirs()) set.add(q.path);
      try {
        for (const ent of fs.readdirSync(home, { withFileTypes: true })) {
          if (ent.name.startsWith('.')) continue;
          const full = path.join(home, ent.name);
          try {
            const st = fs.statSync(full);
            if (st.isDirectory()) set.add(this.collapseRel(full));
          } catch {
            // ignore broken symlink
          }
        }
      } catch {
        // ignore
      }
      return Array.from(set).sort((a, b) => a.localeCompare(b, 'it'));
    }
    return Array.from(this.dirs).sort((a, b) => a.localeCompare(b, 'it'));
  }

  listDir(dirInput?: string) {
    if (this.realMode) {
      const absDir = this.resolveSafeHome(dirInput);
      const current = this.collapseRel(absDir);
      const subdirs: Array<{ name: string; path: string; count: number }> = [];
      const files: FileMeta[] = [];

      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        entries = [];
      }

      for (const ent of entries) {
        if (ent.name.startsWith('.')) continue;
        const full = path.join(absDir, ent.name);
        try {
          const st = fs.statSync(full);
          if (st.isDirectory()) {
            let count = 0;
            try {
              count = fs.readdirSync(full).filter((n) => !n.startsWith('.')).length;
            } catch {
              count = 0;
            }
            subdirs.push({ name: ent.name, path: this.collapseRel(full), count });
          } else if (st.isFile()) {
            files.push(this.registerRealFile(full, st));
          }
        } catch {
          // ignore unreadable entry or broken symlink
        }
      }

      subdirs.sort((a, b) => a.name.localeCompare(b.name, 'it'));
      files.sort((a, b) => b.mtime - a.mtime);

      return {
        path: current,
        parent: current === '~' ? null : this.collapseRel(path.dirname(absDir)),
        dirs: subdirs,
        files,
        allDirs: this.listAllDirs(),
        quickDirs: this.getQuickDirs(),
      };
    }

    const current = this.normalizeDir(dirInput);
    const subdirs: Array<{ name: string; path: string; count: number }> = [];
    for (const d of this.dirs) {
      if (d === current) continue;
      const prefix = current === '~' ? '~/' : `${current}/`;
      if (d.startsWith(prefix)) {
        const rest = d.slice(prefix.length);
        if (!rest.includes('/')) {
          const count = Array.from(this.files.values()).filter(
            (f) => f.dir === d || f.dir.startsWith(`${d}/`)
          ).length;
          subdirs.push({ name: rest, path: d, count });
        }
      }
    }
    subdirs.sort((a, b) => a.name.localeCompare(b.name, 'it'));

    const files = Array.from(this.files.values())
      .filter((f) => f.dir === current)
      .sort((a, b) => b.mtime - a.mtime)
      .map((f) => ({
        id: f.id,
        name: f.name,
        dir: f.dir,
        mime: f.mime,
        kind: f.kind,
        size: f.size,
        mtime: f.mtime,
      }));

    return {
      path: current,
      parent: current === '~' ? null : current.includes('/') ? current.slice(0, current.lastIndexOf('/')) || '~' : '~',
      dirs: subdirs,
      files,
      allDirs: this.listAllDirs(),
      quickDirs: this.getQuickDirs(),
    };
  }

  search(query: string) {
    const q = query.trim().toLowerCase();
    if (this.realMode) {
      const results: FileMeta[] = [];
      const home = this.resolveSafeHome('~');
      const seenDirs = new Set<string>();
      const walk = (dirPath: string, depth: number) => {
        if (depth > 4 || results.length >= 80) return;
        let realDir = dirPath;
        try {
          realDir = fs.realpathSync(dirPath);
        } catch {
          return;
        }
        if (seenDirs.has(realDir)) return;
        seenDirs.add(realDir);

        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dirPath, { withFileTypes: true });
        } catch {
          return;
        }
        for (const ent of entries) {
          if (results.length >= 80) break;
          if (ent.name.startsWith('.') || SKIP_SEARCH_DIRS.has(ent.name)) continue;
          const full = path.join(dirPath, ent.name);
          try {
            const st = fs.statSync(full);
            if (st.isDirectory()) {
              walk(full, depth + 1);
            } else if (st.isFile()) {
              if (!q || ent.name.toLowerCase().includes(q) || this.collapseRel(dirPath).toLowerCase().includes(q)) {
                results.push(this.registerRealFile(full, st));
              }
            }
          } catch {
            // ignore broken entry
          }
        }
      };
      walk(home, 0);
      results.sort((a, b) => b.mtime - a.mtime);
      return results.slice(0, 60);
    }

    return Array.from(this.files.values())
      .filter((f) => !q || f.name.toLowerCase().includes(q) || f.dir.toLowerCase().includes(q))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 60)
      .map((f) => ({
        id: f.id,
        name: f.name,
        dir: f.dir,
        mime: f.mime,
        kind: f.kind,
        size: f.size,
        mtime: f.mtime,
      }));
  }

  createFolder(parentDir: string, name: string): string {
    const clean = name.trim().replace(/[/\\]/g, '').slice(0, 80);
    if (!clean || clean === '.' || clean === '..') throw new Error('Nome cartella non valido');
    if (this.realMode) {
      const absParent = this.resolveSafeHome(parentDir);
      const target = path.join(absParent, clean);
      fs.mkdirSync(target, { recursive: true });
      return this.collapseRel(target);
    }
    const parent = this.normalizeDir(parentDir);
    const nextPath = parent === '~' ? `~/${clean}` : `${parent}/${clean}`;
    this.dirs.add(nextPath);
    return nextPath;
  }

  uploadFile(dirInput: string, name: string, mime: string, bytes: Buffer) {
    const cleanName = (name.trim().replace(/[/\\]/g, '_') || 'file').slice(0, 140);
    if (this.realMode) {
      const absDir = this.resolveSafeHome(dirInput);
      fs.mkdirSync(absDir, { recursive: true });
      const destAbs = path.join(absDir, cleanName);
      fs.writeFileSync(destAbs, bytes);
      const st = fs.statSync(destAbs);
      return this.registerRealFile(destAbs, st);
    }
    const dir = this.normalizeDir(dirInput);
    const id = makeId(`${dir}/${cleanName}/${Date.now()}/${Math.random()}`);
    const resolvedMime = inferMime(cleanName, mime);
    const entry: VirtualFile = {
      id,
      name: cleanName,
      dir,
      mime: resolvedMime,
      kind: classifyMime(cleanName, resolvedMime),
      size: bytes.byteLength,
      mtime: Math.floor(Date.now() / 1000),
      bytes,
    };
    this.files.set(id, entry);
    return {
      id: entry.id,
      name: entry.name,
      dir: entry.dir,
      mime: entry.mime,
      kind: entry.kind,
      size: entry.size,
      mtime: entry.mtime,
    };
  }

  getFile(fid: string): FileMeta | undefined {
    if (this.realMode) {
      const absPath = this.realPathById.get(fid);
      if (!absPath || !fs.existsSync(absPath)) return undefined;
      try {
        const st = fs.statSync(absPath);
        if (!st.isFile()) return undefined;
        return this.registerRealFile(absPath, st);
      } catch {
        return undefined;
      }
    }
    return this.files.get(fid);
  }

  renameFile(fid: string, newName: string) {
    const clean = newName.trim().replace(/[/\\]/g, '_').slice(0, 140);
    if (!clean || clean === '.' || clean === '..') throw new Error('Nome file non valido');

    if (this.realMode) {
      const absPath = this.realPathById.get(fid);
      if (!absPath || !fs.existsSync(absPath)) return null;
      const newAbs = path.join(path.dirname(absPath), clean);
      fs.renameSync(absPath, newAbs);
      this.realPathById.delete(fid);
      const st = fs.statSync(newAbs);
      return this.registerRealFile(newAbs, st);
    }

    const f = this.files.get(fid);
    if (!f) return null;
    f.name = clean;
    f.mime = inferMime(clean);
    f.kind = classifyMime(clean, f.mime);
    f.mtime = Math.floor(Date.now() / 1000);
    return { id: f.id, name: f.name, dir: f.dir, mime: f.mime, kind: f.kind, size: f.size, mtime: f.mtime };
  }

  moveFile(fid: string, targetDir: string) {
    if (this.realMode) {
      const absPath = this.realPathById.get(fid);
      if (!absPath || !fs.existsSync(absPath)) return null;
      const destDirAbs = this.resolveSafeHome(targetDir);
      fs.mkdirSync(destDirAbs, { recursive: true });
      const destAbs = path.join(destDirAbs, path.basename(absPath));
      try {
        fs.renameSync(absPath, destAbs);
      } catch {
        fs.copyFileSync(absPath, destAbs);
        fs.unlinkSync(absPath);
      }
      this.realPathById.delete(fid);
      const st = fs.statSync(destAbs);
      return this.registerRealFile(destAbs, st);
    }

    const f = this.files.get(fid);
    if (!f) return null;
    const dir = this.normalizeDir(targetDir);
    f.dir = dir;
    f.mtime = Math.floor(Date.now() / 1000);
    return { id: f.id, name: f.name, dir: f.dir, mime: f.mime, kind: f.kind, size: f.size, mtime: f.mtime };
  }

  deleteFile(fid: string): boolean {
    if (this.realMode) {
      const absPath = this.realPathById.get(fid);
      if (!absPath || !fs.existsSync(absPath)) return false;
      fs.unlinkSync(absPath);
      this.realPathById.delete(fid);
      for (const [token, s] of this.shares.entries()) {
        if (s.fileId === fid) this.shares.delete(token);
      }
      return true;
    }

    const deleted = this.files.delete(fid);
    if (deleted) {
      for (const [token, s] of this.shares.entries()) {
        if (s.fileId === fid) this.shares.delete(token);
      }
    }
    return deleted;
  }

  createShare(fid: string, ttlSeconds = 3600): ShareLink | null {
    const f = this.getFile(fid);
    if (!f) return null;
    const token = crypto.randomBytes(8).toString('hex');
    const link: ShareLink = {
      token,
      fileId: f.id,
      fileName: f.name,
      absPath: f.absPath,
      expiresAt: Date.now() + Math.max(60, ttlSeconds) * 1000,
    };
    this.shares.set(token, link);
    return link;
  }

  resolveShare(token: string): { file: FileMeta; link: ShareLink } | null {
    const link = this.shares.get(token);
    if (!link) return null;
    if (Date.now() > link.expiresAt) {
      this.shares.delete(token);
      return null;
    }
    if (this.realMode && link.absPath) {
      if (!fs.existsSync(link.absPath)) {
        this.shares.delete(token);
        return null;
      }
      const st = fs.statSync(link.absPath);
      const file = this.registerRealFile(link.absPath, st);
      return { file, link };
    }
    const file = this.files.get(link.fileId);
    if (!file) {
      this.shares.delete(token);
      return null;
    }
    return { file, link };
  }
}
