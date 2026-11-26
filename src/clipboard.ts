import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { isRealHost, spawnDetachedWithLog, whichCmd } from './linuxEnv.js';
import { renderAlbumArtPng } from './pngRenderer.js';

const execFileAsync = promisify(execFile);

export interface ClipboardItem {
  id: string;
  type: 'text' | 'image';
  text: string;
  imageBytes?: Buffer;
  mime?: string;
}

const MAX_ITEMS = 25;
const MAX_LEN = 100_000;

function makeTextItem(text: string): ClipboardItem {
  const id = crypto.createHash('sha1').update(`txt:${text}`).digest('hex').slice(0, 12);
  return { id, type: 'text', text };
}

function makeImageItem(bytes: Buffer, label: string, mime = 'image/png'): ClipboardItem {
  const id = crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 12);
  return { id, type: 'image', text: label, imageBytes: bytes, mime };
}

function findQdbus(): string | null {
  for (const bin of ['qdbus6', 'qdbus']) {
    const p = whichCmd(bin);
    if (p) return p;
  }
  return fs.existsSync('/usr/lib/qt6/bin/qdbus') ? '/usr/lib/qt6/bin/qdbus' : null;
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

async function execRawQuiet(bin: string, args: string[], timeout = 2000): Promise<Buffer | null> {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      encoding: 'buffer',
      timeout,
      maxBuffer: 12 * 1024 * 1024,
      env: process.env,
    });
    return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  } catch {
    return null;
  }
}

function writeWlCopy(data: string | Buffer, mime?: string): boolean {
  const wl = whichCmd('wl-copy');
  if (!wl) return false;
  try {
    const args = mime ? ['--type', mime] : [];
    const child = spawn(wl, args, {
      env: process.env,
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.stdin.write(data);
    child.stdin.end();
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export class ClipboardService {
  public backend = 'Klipper (Simulato)';
  public error: string | null = null;
  public items: ClipboardItem[] = [];
  public openedUrls: Array<{ url: string; at: number }> = [];
  public onChange?: () => void;
  public hasSubscribers: () => boolean = () => false;

  private readonly realMode: boolean;
  private timer: NodeJS.Timeout | null = null;
  private qdbusBin: string | null = null;
  private hasBusctl = false;
  private hasWlPaste = false;
  private hasWlCopy = false;
  private lastFingerprint = '';

  constructor(realMode = isRealHost()) {
    this.realMode = realMode;
    if (!this.realMode) {
      this.setItems([
        makeTextItem('https://github.com/simoamogit/simodeskdeck'),
        makeImageItem(
          renderAlbumArtPng([45, 76, 160], [26, 30, 35], [111, 207, 151]),
          'Screenshot_20261126.png',
          'image/png'
        ),
        makeTextItem('sudo systemctl --user restart deskdeck'),
        makeTextItem('Ciao! Ti ho appena inviato il contratto firmato in allegato.'),
      ]);
      return;
    }

    this.qdbusBin = findQdbus();
    this.hasBusctl = Boolean(whichCmd('busctl'));
    this.hasWlPaste = Boolean(whichCmd('wl-paste'));
    this.hasWlCopy = Boolean(whichCmd('wl-copy'));

    const parts: string[] = [];
    if (this.qdbusBin || this.hasBusctl) parts.push('Klipper KDE');
    if (this.hasWlPaste || this.hasWlCopy) parts.push('wl-clipboard');
    if (parts.length) {
      this.backend = parts.join(' + ');
      this.error = null;
      console.log(`[appunti] backend attivo: ${this.backend}`);
    } else {
      this.backend = 'Nessuno';
      this.error = 'Installa wl-clipboard (sudo apt install wl-clipboard) per sincronizzare gli appunti';
      console.warn(`[appunti] ${this.error}`);
    }
  }

  start(): void {
    if (!this.realMode || this.timer) return;
    this.syncFromHost().catch(() => {});
    this.timer = setInterval(() => {
      if (this.hasSubscribers()) {
        this.syncFromHost().catch(() => {});
      }
    }, 1500);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async klipperGetItem(i: number): Promise<string | null> {
    if (this.hasBusctl) {
      const out = await execQuiet(
        'busctl',
        ['--user', '--json=short', 'call', 'org.kde.klipper', '/klipper', 'org.kde.klipper.klipper', 'getClipboardHistoryItem', 'i', String(i)],
        600
      );
      if (out) {
        try {
          const p = JSON.parse(out);
          const v = Array.isArray(p.data) ? p.data[0] : p.data;
          if (typeof v === 'string') return v;
        } catch { /* ignore */ }
      }
    }
    if (this.qdbusBin) {
      const txt = await execQuiet(
        this.qdbusBin,
        ['org.kde.klipper', '/klipper', 'org.kde.klipper.klipper.getClipboardHistoryItem', String(i)],
        600
      );
      if (txt !== null) return txt.replace(/\r?\n$/, '');
    }
    return null;
  }

  private async klipperGetContents(): Promise<string | null> {
    if (this.hasBusctl) {
      const out = await execQuiet(
        'busctl',
        ['--user', '--json=short', 'call', 'org.kde.klipper', '/klipper', 'org.kde.klipper.klipper', 'getClipboardContents'],
        600
      );
      if (out) {
        try {
          const p = JSON.parse(out);
          const v = Array.isArray(p.data) ? p.data[0] : p.data;
          if (typeof v === 'string') return v;
        } catch { /* ignore */ }
      }
    }
    if (this.qdbusBin) {
      const txt = await execQuiet(
        this.qdbusBin,
        ['org.kde.klipper', '/klipper', 'org.kde.klipper.klipper.getClipboardContents'],
        600
      );
      if (txt !== null) return txt.replace(/\r?\n$/, '');
    }
    return null;
  }

  async syncFromHost(): Promise<void> {
    if (!this.realMode) return;

    const collected: ClipboardItem[] = [];

    if (this.hasWlPaste) {
      const types = await execQuiet('wl-paste', ['--list-types'], 800);
      if (types && types.includes('image/png')) {
        const imgBuf = await execRawQuiet('wl-paste', ['--type', 'image/png'], 1400);
        if (imgBuf && imgBuf.length > 24) {
          collected.push(makeImageItem(imgBuf, `Screenshot (${Math.round(imgBuf.length / 1024)} KB)`, 'image/png'));
        }
      }
    }

    if (this.hasBusctl || this.qdbusBin) {
      for (let i = 0; i < 10; i++) {
        const clean = await this.klipperGetItem(i);
        if (clean === null) break;
        if (clean.trim()) collected.push(makeTextItem(clean));
      }
      if (collected.filter((x) => x.type === 'text').length === 0) {
        const cur = await this.klipperGetContents();
        if (cur && cur.trim()) collected.push(makeTextItem(cur));
      }
    }

    if (collected.filter((x) => x.type === 'text').length === 0 && this.hasWlPaste) {
      const cur = await execQuiet('wl-paste', ['--no-newline'], 800);
      if (cur && cur.trim()) collected.push(makeTextItem(cur));
    }

    const existingImages = this.items.filter((i) => i.type === 'image');
    const merged = [...collected, ...existingImages, ...this.items.filter((i) => i.type === 'text')];
    const prevFp = this.lastFingerprint;
    this.setItems(merged);
    if (this.lastFingerprint !== prevFp) {
      this.onChange?.();
    }
  }

  private setItems(nextList: ClipboardItem[]): void {
    const next: ClipboardItem[] = [];
    const seen = new Set<string>();
    for (const item of nextList) {
      if (item.type === 'text') {
        if (!item.text.trim()) continue;
        const trimmed = item.text.slice(0, MAX_LEN);
        if (seen.has(`txt:${trimmed}`)) continue;
        seen.add(`txt:${trimmed}`);
        next.push({ ...item, text: trimmed });
      } else {
        if (seen.has(`img:${item.id}`)) continue;
        seen.add(`img:${item.id}`);
        next.push(item);
      }
      if (next.length >= MAX_ITEMS) break;
    }
    this.items = next;
    this.lastFingerprint = next.map((i) => i.id).join(',');
  }

  getPayload() {
    return {
      t: 'clip',
      backend: this.backend,
      error: this.error,
      items: this.items.map((i) => ({
        id: i.id,
        type: i.type,
        preview: i.text.slice(0, 400),
        len: i.text.length,
        hasImage: i.type === 'image',
      })),
    };
  }

  get(id: string): ClipboardItem | null {
    return this.items.find((i) => i.id === id) ?? null;
  }

  getImage(id: string): { bytes: Buffer; mime: string } | null {
    const item = this.items.find((i) => i.id === id && i.type === 'image' && i.imageBytes);
    if (!item || !item.imageBytes) return null;
    return { bytes: item.imageBytes, mime: item.mime || 'image/png' };
  }

  async setText(text: string): Promise<void> {
    const clean = String(text || '').trim();
    if (!clean) return;

    if (this.realMode) {
      writeWlCopy(clean);
      if (this.hasBusctl) {
        await execQuiet(
          'busctl',
          ['--user', 'call', 'org.kde.klipper', '/klipper', 'org.kde.klipper.klipper', 'setClipboardContents', 's', clean],
          900
        );
      } else if (this.qdbusBin) {
        await execQuiet(
          this.qdbusBin,
          ['org.kde.klipper', '/klipper', 'org.kde.klipper.klipper.setClipboardContents', clean],
          900
        );
      }
    }

    this.setItems([makeTextItem(clean), ...this.items]);
    this.onChange?.();
  }

  addImage(bytes: Buffer, label = 'Immagine dagli appunti', mime = 'image/png'): ClipboardItem {
    if (this.realMode) {
      writeWlCopy(bytes, mime);
    }
    const item = makeImageItem(bytes, label, mime);
    this.setItems([item, ...this.items]);
    this.onChange?.();
    return item;
  }

  async openUrl(url: string): Promise<string> {
    let clean = url.trim();
    if (!clean) throw new Error('Inserisci un indirizzo http:// o https://');
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(clean)) {
      clean = `https://${clean}`;
    }
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Inserisci un indirizzo http:// o https://');
    }
    const normalized = parsed.toString();
    this.openedUrls.unshift({ url: normalized, at: Date.now() });
    this.openedUrls = this.openedUrls.slice(0, 10);

    if (this.realMode) {
      const gio = whichCmd('gio');
      if (gio) {
        await spawnDetachedWithLog(gio, ['open', normalized]);
      } else {
        const xdg = whichCmd('xdg-open');
        if (!xdg) throw new Error('gio e xdg-open non disponibili');
        await spawnDetachedWithLog(xdg, [normalized]);
      }
    } else {
      console.log(`[browser] Apertura link sul PC (demo): ${normalized}`);
    }
    return normalized;
  }

  async clear(): Promise<void> {
    if (this.realMode) {
      if (this.hasBusctl) {
        await execQuiet('busctl', ['--user', 'call', 'org.kde.klipper', '/klipper', 'org.kde.klipper.klipper', 'clearClipboardHistory'], 900);
      } else if (this.qdbusBin) {
        await execQuiet(this.qdbusBin, ['org.kde.klipper', '/klipper', 'org.kde.klipper.klipper.clearClipboardHistory'], 900);
      }
      if (whichCmd('wl-copy')) {
        await execQuiet('wl-copy', ['--clear'], 900);
      }
    }
    this.items = [];
    this.lastFingerprint = '';
    this.onChange?.();
  }
}
