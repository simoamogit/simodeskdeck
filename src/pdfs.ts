import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  collapseHome,
  expandHome,
  isRealHost,
  resolveXdgUserDirs,
  runCmd,
  spawnDetachedWithLog,
  whichCmd,
} from './linuxEnv.js';
import { renderPdfPagePng, type SignatureOverlay } from './pngRenderer.js';
import { pngSize } from './signatures.js';

export interface PdfPlacementInput {
  page: number;
  x: number;
  y: number;
  w: number;
  sig: string;
}

interface StoredPdf {
  id: string;
  name: string;
  dir: string;
  absPath?: string;
  mtime: number;
  size: number;
  pages?: number;
  bytes?: Uint8Array;
  overlays: Map<number, SignatureOverlay[]>;
}

interface TreeNode {
  n: string;
  p: string;
  c: number;
  d: TreeNode[];
  f: Array<{ id: string; name: string; mtime: number; size: number }>;
}

const SKIP_DIRS = new Set([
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

function makeId(key: string): string {
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
}

export async function renderRealPdfPageToPng(
  absPath: string,
  pageIndex: number,
  targetWidth: number
): Promise<Buffer> {
  const w = Math.max(320, Math.min(1600, Math.round(targetWidth || 1000)));
  const pageNum = pageIndex + 1;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddpdf-'));
  try {
    const pdftoppm = whichCmd('pdftoppm');
    if (pdftoppm) {
      const prefix = path.join(tmpDir, 'page');
      const res = await runCmd(
        pdftoppm,
        ['-png', '-singlefile', '-f', String(pageNum), '-l', String(pageNum), '-scale-to-x', String(w), '-scale-to-y', '-1', absPath, prefix],
        15000
      );
      const outPng = `${prefix}.png`;
      if (res.code === 0 && fs.existsSync(outPng)) {
        return fs.readFileSync(outPng);
      }
    }

    const mutool = whichCmd('mutool');
    if (mutool) {
      const outPng = path.join(tmpDir, 'page.png');
      const res = await runCmd(mutool, ['draw', '-q', '-o', outPng, '-w', String(w), absPath, String(pageNum)], 15000);
      if (res.code === 0 && fs.existsSync(outPng)) {
        return fs.readFileSync(outPng);
      }
    }

    const py = whichCmd('python3');
    if (py) {
      const outPng = path.join(tmpDir, 'page.png');
      const pyScript = `import fitz, sys\ndoc = fitz.open(sys.argv[1])\npage = doc.load_page(int(sys.argv[2]))\nzoom = max(0.5, min(3.0, int(sys.argv[3]) / max(1.0, page.rect.width)))\npix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom))\npix.save(sys.argv[4])\n`;
      const res = await runCmd(py, ['-c', pyScript, absPath, String(pageIndex), String(w), outPng], 15000);
      if (res.code === 0 && fs.existsSync(outPng)) {
        return fs.readFileSync(outPng);
      }
    }

    throw new Error('Installa poppler-utils per visualizzare le pagine PDF (sudo apt install poppler-utils)');
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

async function createSamplePdfBytes(title: string, subtitle: string, pageCount: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await doc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([595.28, 841.89]);
    const { width, height } = page.getSize();
    page.drawRectangle({ x: 50, y: height - 62, width: width - 100, height: 3, color: rgb(0.18, 0.3, 0.54) });
    page.drawText(title, { x: 50, y: height - 92, size: 18, font: fontBold, color: rgb(0.12, 0.14, 0.19) });
    page.drawText(`${subtitle} — Pagina ${i + 1} di ${pageCount}`, { x: 50, y: height - 114, size: 11, font: fontReg, color: rgb(0.45, 0.48, 0.55) });
    const lines = [
      'Il presente documento viene reso disponibile per la revisione e la firma digitale tramite DeskDeck.',
      'Le firme applicate dal telefono vengono incorporate direttamente nella posizione selezionata.',
      'Il file originale rimane invariato e viene generata una nuova copia con suffisso -firmato.pdf.',
      'Tutti i campi e le coordinate vengono normalizzati automaticamente sulle dimensioni della pagina A4.',
    ];
    let y = height - 165;
    for (let block = 0; block < 3; block++) {
      page.drawText(`Sezione ${i + 1}.${block + 1}`, { x: 50, y, size: 12, font: fontBold, color: rgb(0.2, 0.24, 0.32) });
      y -= 20;
      for (const ln of lines) {
        page.drawText(ln, { x: 50, y, size: 10, font: fontReg, color: rgb(0.32, 0.35, 0.41) });
        y -= 16;
      }
      y -= 16;
    }
    page.drawText(`Pagina ${i + 1} / ${pageCount}`, { x: 50, y: 42, size: 9, font: fontReg, color: rgb(0.55, 0.58, 0.65) });
  }
  return doc.save();
}

export class PdfStore {
  private files = new Map<string, StoredPdf>();
  private pageRenderCache = new Map<string, Buffer>();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private readonly realMode: boolean;
  private readonly getRoots: () => string[];

  constructor(getRoots?: () => string[], realMode = isRealHost()) {
    this.realMode = realMode;
    this.getRoots =
      getRoots ||
      (() => {
        const xdg = resolveXdgUserDirs();
        const dirs = [
          xdg.documents,
          xdg.download,
          xdg.desktop,
          '~/Documenti',
          '~/Documents',
          '~/Scaricati',
          '~/Downloads',
          '~/Scrivania',
          '~/Desktop',
        ].filter(Boolean) as string[];
        return Array.from(new Set(dirs));
      });
  }

  async ensureReady(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.realMode ? this.scanDisk() : this.seed();
    }
    await this.initPromise;
  }

  private async seed(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const specs = [
      { name: 'Contratto_Servizi_2026.pdf', subtitle: 'Accordo di collaborazione tecnica', dir: '~/Documenti/Contratti', pages: 3, mtime: now - 3600 * 5 },
      { name: 'Modulo_Consenso_Privacy.pdf', subtitle: 'Informativa trattamento dati personali', dir: '~/Documenti', pages: 2, mtime: now - 3600 * 24 },
      { name: 'Fattura_042_2026.pdf', subtitle: 'Quietanza prestazione professionale', dir: '~/Scaricati', pages: 1, mtime: now - 3600 * 48 },
      { name: 'Verbale_Riunione_Q4.pdf', subtitle: 'Riepilogo operativo e approvazione', dir: '~/Documenti/Lavoro', pages: 2, mtime: now - 3600 * 72 },
    ];
    for (const s of specs) {
      const bytes = await createSamplePdfBytes(s.name.replace(/\.pdf$/i, '').replace(/_/g, ' '), s.subtitle, s.pages);
      const id = makeId(`${s.dir}/${s.name}`);
      this.files.set(id, { id, name: s.name, dir: s.dir, mtime: s.mtime, size: bytes.byteLength, pages: s.pages, bytes, overlays: new Map() });
    }
    this.initialized = true;
  }

  async scanDisk(): Promise<void> {
    this.files.clear();
    const xdg = resolveXdgUserDirs();
    const configured = this.getRoots();
    const candidates = Array.from(
      new Set([
        ...configured,
        ...(xdg.documents ? [xdg.documents] : []),
        ...(xdg.download ? [xdg.download] : []),
        ...(xdg.desktop ? [xdg.desktop] : []),
        '~/Documents',
        '~/Downloads',
      ])
    );
    let roots = candidates
      .map((r) => expandHome(r.trim()))
      .filter((r) => Boolean(r) && fs.existsSync(r));
    if (roots.length === 0) {
      roots = [os.homedir()];
    }
    const maxFiles = 800;
    const seenDirs = new Set<string>();

    const walk = (dirPath: string, depth: number) => {
      if (depth > 6 || this.files.size >= maxFiles) return;
      let realDir = dirPath;
      try {
        realDir = fs.realpathSync(dirPath);
      } catch {
        // ignore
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
        if (this.files.size >= maxFiles) break;
        if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
        const full = path.join(dirPath, ent.name);
        let isDir = ent.isDirectory();
        let isFile = ent.isFile();
        let st: fs.Stats | null = null;
        if ((!isDir && !isFile) || ent.isSymbolicLink()) {
          try {
            st = fs.statSync(full);
            isDir = st.isDirectory();
            isFile = st.isFile();
          } catch {
            continue;
          }
        }
        if (isDir) {
          walk(full, depth + 1);
        } else if (isFile && ent.name.toLowerCase().endsWith('.pdf')) {
          try {
            if (!st) st = fs.statSync(full);
            const id = makeId(full);
            this.files.set(id, {
              id,
              name: ent.name,
              dir: collapseHome(dirPath),
              absPath: full,
              mtime: Math.floor(st.mtimeMs / 1000),
              size: st.size,
              overlays: new Map(),
            });
          } catch {
            // ignore unreadable pdf
          }
        }
      }
    };

    for (const r of roots) walk(r, 0);
    if (this.files.size === 0 && !roots.includes(os.homedir())) {
      walk(os.homedir(), 0);
    }
    this.initialized = true;
  }

  async getTree(forceRefresh = false) {
    if (this.realMode && (forceRefresh || !this.initialized)) {
      await this.scanDisk();
    } else {
      await this.ensureReady();
    }

    const byDir = new Map<string, StoredPdf[]>();
    for (const f of this.files.values()) {
      const list = byDir.get(f.dir) ?? [];
      list.push(f);
      byDir.set(f.dir, list);
    }

    const dirNodes: TreeNode[] = Array.from(byDir.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'it'))
      .map(([dirPath, files]) => {
        const sortedFiles = [...files].sort((a, b) => b.mtime - a.mtime);
        return {
          n: dirPath.replace(/^~\//, ''),
          p: dirPath,
          c: sortedFiles.length,
          d: [],
          f: sortedFiles.map((f) => ({ id: f.id, name: f.name, mtime: f.mtime, size: f.size })),
        };
      });

    const total = this.files.size;
    return {
      roots: dirNodes.length
        ? [{ n: 'Home', p: '~', c: total, d: dirNodes, f: [] }]
        : [],
      total,
      built: Math.floor(Date.now() / 1000),
    };
  }

  private async loadBytes(f: StoredPdf): Promise<Uint8Array> {
    if (f.bytes) return f.bytes;
    if (f.absPath) {
      return fs.readFileSync(f.absPath);
    }
    throw new Error('NOT_FOUND');
  }

  async getInfo(pid: string): Promise<{ name: string; pages: number; absPath?: string } | null> {
    await this.ensureReady();
    const f = this.files.get(pid);
    if (!f) return null;
    if (typeof f.pages !== 'number') {
      const bytes = await this.loadBytes(f);
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      f.pages = doc.getPageCount();
    }
    return { name: f.name, pages: f.pages, absPath: f.absPath };
  }

  async renderPage(pid: string, pageIndex: number, width: number): Promise<Buffer> {
    const info = await this.getInfo(pid);
    const f = this.files.get(pid);
    if (!f || !info) throw new Error('NOT_FOUND');
    if (pageIndex < 0 || pageIndex >= info.pages) {
      throw new Error('PAGE_OUT_OF_RANGE');
    }
    if (this.realMode && f.absPath) {
      const w = Math.max(320, Math.min(1600, Math.round(width || 1000)));
      const cacheKey = `${f.id}:${f.mtime}:${pageIndex}:${w}`;
      const cached = this.pageRenderCache.get(cacheKey);
      if (cached) return cached;
      const png = await renderRealPdfPageToPng(f.absPath, pageIndex, w);
      if (this.pageRenderCache.size > 40) {
        const firstKey = this.pageRenderCache.keys().next().value;
        if (firstKey) this.pageRenderCache.delete(firstKey);
      }
      this.pageRenderCache.set(cacheKey, png);
      return png;
    }
    const overlays = f.overlays.get(pageIndex) ?? [];
    return renderPdfPagePng(f.name, pageIndex, info.pages, width, overlays);
  }

  private freeName(dir: string, absDir: string | undefined, originalName: string): string {
    const stem = originalName.replace(/\.pdf$/i, '');
    const exists = (candidate: string) => {
      if (absDir) {
        return fs.existsSync(path.join(absDir, candidate));
      }
      return Array.from(this.files.values()).some((f) => f.dir === dir && f.name.toLowerCase() === candidate.toLowerCase());
    };
    let candidate = `${stem}-firmato.pdf`;
    let i = 2;
    while (exists(candidate)) {
      candidate = `${stem}-firmato-${i}.pdf`;
      i++;
    }
    return candidate;
  }

  async signPdf(pid: string, placements: PdfPlacementInput[], getPng: (sid: string) => Buffer) {
    await this.ensureReady();
    const src = this.files.get(pid);
    if (!src) throw new Error('NOT_FOUND');

    const pngCache = new Map<string, Buffer>();
    for (const p of placements) {
      if (!pngCache.has(p.sig)) {
        pngCache.set(p.sig, getPng(p.sig));
      }
    }

    const srcBytes = await this.loadBytes(src);
    const pdfDoc = await PDFDocument.load(srcBytes);
    const embedded = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();
    for (const [sid, buf] of pngCache.entries()) {
      embedded.set(sid, await pdfDoc.embedPng(buf));
    }

    const newOverlays = new Map<number, SignatureOverlay[]>();
    for (const [pageIdx, list] of src.overlays.entries()) {
      newOverlays.set(pageIdx, [...list]);
    }

    const pageCount = pdfDoc.getPageCount();
    for (const p of placements) {
      if (p.page < 0 || p.page >= pageCount) {
        throw new Error('PAGE_OUT_OF_RANGE');
      }
      const img = embedded.get(p.sig)!;
      const rawPng = pngCache.get(p.sig)!;
      const { w: sw, h: sh } = pngSize(rawPng);

      const page = pdfDoc.getPage(p.page);
      const { width: pageW, height: pageH } = page.getSize();

      let w = Math.max(0.02, Math.min(1.0, Number(p.w))) * pageW;
      let h = (w * sh) / sw;
      if (h > pageH) {
        h = pageH;
        w = (pageH * sw) / sh;
      }
      const x = Math.min(Math.max(Number(p.x) * pageW, 0), pageW - w);
      const yTop = Math.min(Math.max(Number(p.y) * pageH, 0), pageH - h);
      const yPdf = pageH - yTop - h;

      page.drawImage(img, { x, y: yPdf, width: w, height: h });

      const list = newOverlays.get(p.page) ?? [];
      list.push({ pngBuffer: rawPng, x: Number(p.x), y: Number(p.y), w: Number(p.w) });
      newOverlays.set(p.page, list);
    }

    const savedBytes = await pdfDoc.save();
    const absDir = src.absPath ? path.dirname(src.absPath) : undefined;
    const destName = this.freeName(src.dir, absDir, src.name);
    const now = Math.floor(Date.now() / 1000);

    let destAbs: string | undefined;
    if (absDir) {
      destAbs = path.join(absDir, destName);
      fs.writeFileSync(destAbs, savedBytes);
    }

    const destId = destAbs ? makeId(destAbs) : makeId(`${src.dir}/${destName}/${Date.now()}`);
    const dest: StoredPdf = {
      id: destId,
      name: destName,
      dir: src.dir,
      absPath: destAbs,
      mtime: now,
      size: savedBytes.byteLength,
      pages: pageCount,
      bytes: destAbs ? undefined : savedBytes,
      overlays: newOverlays,
    };
    this.files.set(destId, dest);

    return {
      id: dest.id,
      name: dest.name,
      dir: dest.dir,
      mtime: dest.mtime,
      size: dest.size,
    };
  }

  async batchSignPdf(pids: string[], placements: PdfPlacementInput[], getPng: (sid: string) => Buffer) {
    await this.ensureReady();
    const results = [];
    for (const pid of pids) {
      const res = await this.signPdf(pid, placements, getPng);
      results.push(res);
    }
    return results;
  }

  async getDownload(pid: string): Promise<{ name: string; bytes?: Uint8Array; absPath?: string } | null> {
    await this.ensureReady();
    const f = this.files.get(pid);
    if (!f) return null;
    if (f.absPath && fs.existsSync(f.absPath)) {
      return { name: f.name, absPath: f.absPath };
    }
    return { name: f.name, bytes: f.bytes };
  }

  async openOnPc(pid: string, preferredApp = 'auto'): Promise<boolean> {
    await this.ensureReady();
    const f = this.files.get(pid);
    if (!f) return false;
    if (!this.realMode || !f.absPath) return true;

    const custom = preferredApp && !['auto', 'default', 'pdfcraft'].includes(preferredApp) ? whichCmd(preferredApp) : null;
    if (custom) {
      await spawnDetachedWithLog(custom, [f.absPath]);
      return true;
    }
    const gio = whichCmd('gio');
    if (gio) {
      await spawnDetachedWithLog(gio, ['open', f.absPath]);
      return true;
    }
    const xdg = whichCmd('xdg-open');
    if (xdg) {
      await spawnDetachedWithLog(xdg, [f.absPath]);
      return true;
    }
    throw new Error('Nessun visualizzatore PDF disponibile (gio/xdg-open mancanti)');
  }
}
