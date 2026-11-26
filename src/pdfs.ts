import crypto from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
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
  mtime: number;
  size: number;
  pages: number;
  bytes: Uint8Array;
  overlays: Map<number, SignatureOverlay[]>;
}

function makeId(key: string): string {
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
}

async function createSamplePdfBytes(title: string, subtitle: string, pageCount: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await doc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([595.28, 841.89]); // A4 in points
    const { width, height } = page.getSize();

    page.drawRectangle({
      x: 50,
      y: height - 62,
      width: width - 100,
      height: 3,
      color: rgb(0.18, 0.3, 0.54),
    });

    page.drawText(title, {
      x: 50,
      y: height - 92,
      size: 18,
      font: fontBold,
      color: rgb(0.12, 0.14, 0.19),
    });

    page.drawText(`${subtitle} — Pagina ${i + 1} di ${pageCount}`, {
      x: 50,
      y: height - 114,
      size: 11,
      font: fontReg,
      color: rgb(0.45, 0.48, 0.55),
    });

    const lines = [
      'Il presente documento viene reso disponibile per la revisione e la firma digitale tramite DeskDeck.',
      'Le firme applicate dal telefono vengono incorporate direttamente nella posizione selezionata.',
      'Il file originale rimane invariato e viene generata una nuova copia con suffisso -firmato.pdf.',
      'Tutti i campi e le coordinate vengono normalizzati automaticamente sulle dimensioni della pagina A4.',
    ];
    let y = height - 165;
    for (let block = 0; block < 3; block++) {
      page.drawText(`Sezione ${i + 1}.${block + 1}`, {
        x: 50,
        y,
        size: 12,
        font: fontBold,
        color: rgb(0.2, 0.24, 0.32),
      });
      y -= 20;
      for (const ln of lines) {
        page.drawText(ln, {
          x: 50,
          y,
          size: 10,
          font: fontReg,
          color: rgb(0.32, 0.35, 0.41),
        });
        y -= 16;
      }
      y -= 16;
    }

    if (i === pageCount - 1) {
      page.drawRectangle({
        x: width - 250,
        y: 120,
        width: 200,
        height: 80,
        color: rgb(0.95, 0.96, 0.98),
        borderColor: rgb(0.7, 0.74, 0.82),
        borderWidth: 1,
      });
      page.drawText('Spazio riservato alla firma', {
        x: width - 235,
        y: 132,
        size: 9,
        font: fontReg,
        color: rgb(0.5, 0.54, 0.62),
      });
    }

    page.drawText(`Pagina ${i + 1} / ${pageCount}`, {
      x: 50,
      y: 42,
      size: 9,
      font: fontReg,
      color: rgb(0.55, 0.58, 0.65),
    });
  }

  return doc.save();
}

export class PdfStore {
  private files = new Map<string, StoredPdf>();
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  async ensureReady(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.seed();
    }
    await this.initPromise;
  }

  private async seed(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const specs = [
      {
        name: 'Contratto_Servizi_2026.pdf',
        subtitle: 'Accordo di collaborazione tecnica',
        dir: '~/Documenti/Contratti',
        pages: 3,
        mtime: now - 3600 * 5,
      },
      {
        name: 'Modulo_Consenso_Privacy.pdf',
        subtitle: 'Informativa trattamento dati personali',
        dir: '~/Documenti',
        pages: 2,
        mtime: now - 3600 * 24,
      },
      {
        name: 'Fattura_042_2026.pdf',
        subtitle: 'Quietanza prestazione professionale',
        dir: '~/Scaricati',
        pages: 1,
        mtime: now - 3600 * 48,
      },
      {
        name: 'Verbale_Riunione_Q4.pdf',
        subtitle: 'Riepilogo operativo e approvazione',
        dir: '~/Documenti/Lavoro',
        pages: 2,
        mtime: now - 3600 * 72,
      },
    ];

    for (const s of specs) {
      const bytes = await createSamplePdfBytes(s.name.replace(/\.pdf$/i, '').replace(/_/g, ' '), s.subtitle, s.pages);
      const id = makeId(`${s.dir}/${s.name}`);
      this.files.set(id, {
        id,
        name: s.name,
        dir: s.dir,
        mtime: s.mtime,
        size: bytes.byteLength,
        pages: s.pages,
        bytes,
        overlays: new Map(),
      });
    }
    this.initialized = true;
  }

  async getTree() {
    await this.ensureReady();
    const byDir = new Map<string, StoredPdf[]>();
    for (const f of this.files.values()) {
      const list = byDir.get(f.dir) ?? [];
      list.push(f);
      byDir.set(f.dir, list);
    }

    const dirNodes = Array.from(byDir.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'it'))
      .map(([dirPath, files]) => {
        const sortedFiles = [...files].sort((a, b) => a.name.localeCompare(b.name, 'it'));
        return {
          n: dirPath.replace(/^~\//, ''),
          p: dirPath,
          c: sortedFiles.length,
          d: [] as unknown[],
          f: sortedFiles.map((f) => ({
            id: f.id,
            name: f.name,
            mtime: f.mtime,
            size: f.size,
          })),
        };
      });

    const total = this.files.size;
    return {
      roots: dirNodes.length
        ? [
            {
              n: 'Home',
              p: '~',
              c: total,
              d: dirNodes,
              f: [],
            },
          ]
        : [],
      total,
      built: Math.floor(Date.now() / 1000),
    };
  }

  async getInfo(pid: string): Promise<{ name: string; pages: number } | null> {
    await this.ensureReady();
    const f = this.files.get(pid);
    if (!f) return null;
    return { name: f.name, pages: f.pages };
  }

  async renderPage(pid: string, pageIndex: number, width: number): Promise<Buffer> {
    await this.ensureReady();
    const f = this.files.get(pid);
    if (!f) throw new Error('NOT_FOUND');
    if (pageIndex < 0 || pageIndex >= f.pages) {
      throw new Error('PAGE_OUT_OF_RANGE');
    }
    const overlays = f.overlays.get(pageIndex) ?? [];
    return renderPdfPagePng(f.name, pageIndex, f.pages, width, overlays);
  }

  private freeName(dir: string, originalName: string): string {
    const stem = originalName.replace(/\.pdf$/i, '');
    const existing = new Set(
      Array.from(this.files.values())
        .filter((f) => f.dir === dir)
        .map((f) => f.name.toLowerCase())
    );
    let candidate = `${stem}-firmato.pdf`;
    let i = 2;
    while (existing.has(candidate.toLowerCase())) {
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

    const pdfDoc = await PDFDocument.load(src.bytes);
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
    const destName = this.freeName(src.dir, src.name);
    const destId = makeId(`${src.dir}/${destName}/${Date.now()}`);
    const now = Math.floor(Date.now() / 1000);

    const dest: StoredPdf = {
      id: destId,
      name: destName,
      dir: src.dir,
      mtime: now,
      size: savedBytes.byteLength,
      pages: pageCount,
      bytes: savedBytes,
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

  async getDownload(pid: string): Promise<{ name: string; bytes: Uint8Array } | null> {
    await this.ensureReady();
    const f = this.files.get(pid);
    if (!f) return null;
    return { name: f.name, bytes: f.bytes };
  }
}
