import crypto from 'node:crypto';
import { renderAlbumArtPng, renderPdfPagePng } from './pngRenderer.js';

export type FileKind = 'image' | 'video' | 'audio' | 'text' | 'pdf' | 'other';

export interface VirtualFile {
  id: string;
  name: string;
  dir: string;
  mime: string;
  kind: FileKind;
  size: number;
  mtime: number;
  bytes: Buffer;
}

export interface ShareLink {
  token: string;
  fileId: string;
  fileName: string;
  expiresAt: number; // unix ms
}

function classifyMime(name: string, mime: string): FileKind {
  const lower = name.toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/.test(lower)) return 'image';
  if (mime.startsWith('video/') || /\.(mp4|webm|mkv|mov)$/.test(lower)) return 'video';
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a)$/.test(lower)) return 'audio';
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (
    mime.startsWith('text/') ||
    /\.(txt|md|json|csv|ts|js|py|html|css|log|sh|yml|yaml)$/.test(lower)
  ) {
    return 'text';
  }
  return 'other';
}

function makeId(seed: string): string {
  return crypto.createHash('sha1').update(seed).digest('hex').slice(0, 12);
}

/** Builds a tiny valid 1-second 440Hz WAV audio buffer so audio preview plays cleanly. */
function makeSampleWav(): Buffer {
  const sampleRate = 8000;
  const numSamples = sampleRate; // 1 second
  const dataSize = numSamples;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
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
  private shares = new Map<string, ShareLink>();

  constructor() {
    this.seed();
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
    addSeed(
      '~/Scaricati',
      'Report_Mensile.pdf',
      'application/pdf',
      Buffer.from(minimalPdf, 'utf-8'),
      5400
    );
    addSeed(
      '~/Scaricati',
      'Nota_Vocale.wav',
      'audio/wav',
      makeSampleWav(),
      9000
    );
    addSeed(
      '~/Video',
      'Demo_Animazione.svg',
      'image/svg+xml',
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#131720"/>
  <circle cx="320" cy="180" r="84" fill="none" stroke="#6d8dff" stroke-width="8">
    <animate attributeName="r" values="55;95;55" dur="2.6s" repeatCount="indefinite"/>
  </circle>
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
      Buffer.from(
        JSON.stringify({ host: 'DeskDeck-PC', port: 3000, layout: 'it', pdfApp: 'pdfcraft' }, null, 2),
        'utf-8'
      ),
      10800
    );
  }

  normalizeDir(dir?: string): string {
    const raw = (dir || '~').trim().replace(/\/+$/, '') || '~';
    return this.dirs.has(raw) ? raw : '~';
  }

  listAllDirs(): string[] {
    return Array.from(this.dirs).sort((a, b) => a.localeCompare(b, 'it'));
  }

  listDir(dirInput?: string) {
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
    };
  }

  search(query: string) {
    const q = query.trim().toLowerCase();
    const results = Array.from(this.files.values())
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
    return results;
  }

  createFolder(parentDir: string, name: string): string {
    const parent = this.normalizeDir(parentDir);
    const clean = name.trim().replace(/[/\\]/g, '').slice(0, 48);
    if (!clean) throw new Error('Nome cartella non valido');
    const nextPath = parent === '~' ? `~/${clean}` : `${parent}/${clean}`;
    this.dirs.add(nextPath);
    return nextPath;
  }

  uploadFile(dirInput: string, name: string, mime: string, bytes: Buffer) {
    const dir = this.normalizeDir(dirInput);
    const cleanName = (name.trim().replace(/[/\\]/g, '_') || 'file').slice(0, 120);
    const id = makeId(`${dir}/${cleanName}/${Date.now()}/${Math.random()}`);
    const entry: VirtualFile = {
      id,
      name: cleanName,
      dir,
      mime: mime || 'application/octet-stream',
      kind: classifyMime(cleanName, mime || ''),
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

  getFile(fid: string): VirtualFile | undefined {
    return this.files.get(fid);
  }

  renameFile(fid: string, newName: string) {
    const f = this.files.get(fid);
    if (!f) return null;
    const clean = newName.trim().replace(/[/\\]/g, '_').slice(0, 120);
    if (!clean) throw new Error('Nome file non valido');
    f.name = clean;
    f.kind = classifyMime(clean, f.mime);
    f.mtime = Math.floor(Date.now() / 1000);
    return { id: f.id, name: f.name, dir: f.dir, mime: f.mime, kind: f.kind, size: f.size, mtime: f.mtime };
  }

  moveFile(fid: string, targetDir: string) {
    const f = this.files.get(fid);
    if (!f) return null;
    const dir = this.normalizeDir(targetDir);
    f.dir = dir;
    f.mtime = Math.floor(Date.now() / 1000);
    return { id: f.id, name: f.name, dir: f.dir, mime: f.mime, kind: f.kind, size: f.size, mtime: f.mtime };
  }

  deleteFile(fid: string): boolean {
    const deleted = this.files.delete(fid);
    if (deleted) {
      for (const [token, s] of this.shares.entries()) {
        if (s.fileId === fid) this.shares.delete(token);
      }
    }
    return deleted;
  }

  createShare(fid: string, ttlSeconds = 3600): ShareLink | null {
    const f = this.files.get(fid);
    if (!f) return null;
    const token = crypto.randomBytes(8).toString('hex');
    const link: ShareLink = {
      token,
      fileId: f.id,
      fileName: f.name,
      expiresAt: Date.now() + Math.max(60, ttlSeconds) * 1000,
    };
    this.shares.set(token, link);
    return link;
  }

  resolveShare(token: string): { file: VirtualFile; link: ShareLink } | null {
    const link = this.shares.get(token);
    if (!link) return null;
    if (Date.now() > link.expiresAt) {
      this.shares.delete(token);
      return null;
    }
    const file = this.files.get(link.fileId);
    if (!file) {
      this.shares.delete(token);
      return null;
    }
    return { file, link };
  }
}
