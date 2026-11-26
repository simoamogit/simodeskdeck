import crypto from 'node:crypto';
import { renderAlbumArtPng } from './pngRenderer.js';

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

export class ClipboardService {
  public backend = 'Klipper (Simulato)';
  public error: string | null = null;
  public items: ClipboardItem[] = [];
  public openedUrls: Array<{ url: string; at: number }> = [];
  public onChange?: () => void;

  constructor() {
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

  setText(text: string): void {
    const clean = String(text || '').trim();
    if (!clean) return;
    this.setItems([makeTextItem(clean), ...this.items]);
    this.onChange?.();
  }

  addImage(bytes: Buffer, label = 'Immagine dagli appunti', mime = 'image/png'): ClipboardItem {
    const item = makeImageItem(bytes, label, mime);
    this.setItems([item, ...this.items]);
    this.onChange?.();
    return item;
  }

  recordOpenUrl(url: string): string {
    const clean = url.trim();
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Inserisci un indirizzo http:// o https://');
    }
    this.openedUrls.unshift({ url: parsed.toString(), at: Date.now() });
    this.openedUrls = this.openedUrls.slice(0, 10);
    console.log(`[browser] Apertura link sul PC: ${parsed.toString()}`);
    return parsed.toString();
  }

  clear(): void {
    this.items = [];
    this.onChange?.();
  }
}
