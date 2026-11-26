import crypto from 'node:crypto';

export interface SignatureItem {
  id: string;
  name: string;
  created: number;
  w: number;
  h: number;
}

const MAX_BYTES = 3_000_000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function pngSize(data: Buffer): { w: number; h: number } {
  if (
    data.length < 24 ||
    !data.subarray(0, 8).equals(PNG_MAGIC) ||
    data.subarray(12, 16).toString('ascii') !== 'IHDR'
  ) {
    throw new Error("L'immagine non è un PNG valido");
  }
  const w = data.readUInt32BE(16);
  const h = data.readUInt32BE(20);
  return { w, h };
}

export function decodeDataUrl(dataUrl: string): Buffer {
  const b64 = String(dataUrl || '').split(',').pop() || '';
  const raw = Buffer.from(b64, 'base64');
  if (raw.length === 0) {
    throw new Error('Dati della firma non validi');
  }
  if (raw.length > MAX_BYTES) {
    throw new Error('Firma troppo grande');
  }
  const { w, h } = pngSize(raw);
  if (!(w > 0 && w <= 4000 && h > 0 && h <= 4000)) {
    throw new Error('Dimensioni della firma non valide');
  }
  return raw;
}

function cleanName(name: string, fallback: string): string {
  const cleaned = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  return cleaned || fallback;
}

export class SignatureStore {
  private items: SignatureItem[] = [];
  private images = new Map<string, Buffer>();

  list(): SignatureItem[] {
    return this.items.map((i) => ({ ...i }));
  }

  get(sid: string): SignatureItem | undefined {
    const found = this.items.find((i) => i.id === sid);
    return found ? { ...found } : undefined;
  }

  add(name: string, raw: Buffer): SignatureItem {
    const { w, h } = pngSize(raw);
    const sid = crypto.randomBytes(4).toString('hex');
    const item: SignatureItem = {
      id: sid,
      name: cleanName(name, `Firma ${this.items.length + 1}`),
      created: Math.floor(Date.now() / 1000),
      w,
      h,
    };
    this.items.push(item);
    this.images.set(sid, raw);
    return { ...item };
  }

  rename(sid: string, name: string): SignatureItem | null {
    const item = this.items.find((i) => i.id === sid);
    if (!item) return null;
    item.name = cleanName(name, item.name);
    return { ...item };
  }

  delete(sid: string): boolean {
    const idx = this.items.findIndex((i) => i.id === sid);
    if (idx === -1) return false;
    this.items.splice(idx, 1);
    this.images.delete(sid);
    return true;
  }

  getPng(sid: string): Buffer {
    const buf = this.images.get(sid);
    if (!buf) {
      throw new Error(`Signature not found: ${sid}`);
    }
    return buf;
  }
}
