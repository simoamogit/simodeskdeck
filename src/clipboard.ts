import crypto from 'node:crypto';

export interface ClipboardItem {
  id: string;
  text: string;
}

const MAX_ITEMS = 25;
const MAX_LEN = 100_000;

function makeItem(text: string): ClipboardItem {
  const id = crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
  return { id, text };
}

export class ClipboardService {
  public backend = 'Klipper (Simulato)';
  public error: string | null = null;
  public items: ClipboardItem[] = [];
  public onChange?: () => void;

  constructor() {
    this.setItems([
      'https://github.com/simoamogit/simodeskdeck',
      'sudo systemctl --user restart deskdeck',
      'Ciao! Ti ho appena inviato il contratto firmato in allegato.',
      'npm run build && npm start',
    ]);
  }

  private setItems(texts: string[]): void {
    const next: ClipboardItem[] = [];
    const seen = new Set<string>();
    for (const raw of texts) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const t = raw.slice(0, MAX_LEN);
      if (seen.has(t)) continue;
      seen.add(t);
      next.push(makeItem(t));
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
        preview: i.text.slice(0, 400),
        len: i.text.length,
      })),
    };
  }

  get(id: string): string | null {
    const found = this.items.find((i) => i.id === id);
    return found ? found.text : null;
  }

  setText(text: string): void {
    this.setItems([text, ...this.items.map((i) => i.text)]);
    this.onChange?.();
  }

  clear(): void {
    this.items = [];
    this.onChange?.();
  }
}
