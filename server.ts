import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { AppCatalog, DEFAULT_PINNED } from './src/apps.js';
import { ClipboardService } from './src/clipboard.js';
import { MediaService } from './src/media.js';
import { PdfStore, type PdfPlacementInput } from './src/pdfs.js';
import { SignatureStore, decodeDataUrl } from './src/signatures.js';

const PORT = Number(process.env.PORT || 3000);
const HOST_NAME = process.env.DESKDECK_HOST || os.hostname() || 'DeskDeck-PC';
const COOKIE_TOKEN = 'deskdeck_token';
const COOKIE_UNPAIRED = 'deskdeck_unpaired';
const MAX_PIN_FAILS = 5;
const STATIC_DIR = path.resolve(process.cwd(), 'static');

const catalog = new AppCatalog();
const signatures = new SignatureStore();
const pdfStore = new PdfStore();
const clip = new ClipboardService();
const media = new MediaService();

const validTokenHashes = new Set<string>();
let pinnedIds: string[] = [...DEFAULT_PINNED];

const pairing = {
  pin: process.env.DESKDECK_PIN || '000000',
  fails: 0,
  rotate() {
    this.pin = process.env.DESKDECK_PIN || String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    this.fails = 0;
    console.log(`[abbinamento] PIN attivo: ${this.pin}`);
  },
};

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function cookieOpts(req: Request, maxAge: number) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return {
    maxAge,
    httpOnly: true,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    secure: isHttps,
    path: '/',
  };
}

function issueToken(req: Request, res: Response): void {
  const token = crypto.randomBytes(32).toString('base64url');
  validTokenHashes.add(hashToken(token));
  const opts = cookieOpts(req, 1000 * 60 * 60 * 24 * 365);
  res.clearCookie(COOKIE_UNPAIRED, { ...opts, maxAge: undefined });
  res.cookie(COOKIE_TOKEN, token, opts);
}

function isAuthedCookies(cookies: Record<string, string> | undefined): boolean {
  if (!cookies) return false;
  const token = cookies[COOKIE_TOKEN];
  if (!token) return false;
  return validTokenHashes.has(hashToken(token));
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthedCookies(req.cookies as Record<string, string>)) {
    res.status(401).json({ detail: 'Telefono non abbinato' });
    return;
  }
  next();
}

const app = express();
app.set('trust proxy', true);
app.use(cookieParser());
app.use(express.json({ limit: '5mb' }));

app.use((req, res, next) => {
  if (req.path === '/' || req.path.startsWith('/static')) {
    res.setHeader('Cache-Control', 'no-cache');
  }
  next();
});

app.use('/static', express.static(STATIC_DIR));

app.get('/', (_req, res) => {
  res.sendFile(path.join(STATIC_DIR, 'index.html'));
});

// ---------- abbinamento e stato ----------

app.get('/api/status', (req, res) => {
  const cookies = (req.cookies || {}) as Record<string, string>;
  let ok = isAuthedCookies(cookies);
  if (!ok && !cookies[COOKIE_UNPAIRED]) {
    // Auto-abbina la prima sessione browser per l'anteprima web
    issueToken(req, res);
    ok = true;
  }
  res.json({ paired: ok, host: ok ? HOST_NAME : null });
});

app.post('/api/pair', (req, res) => {
  const submitted = String(req.body?.pin ?? '').trim();
  const expected = pairing.pin;
  const ok =
    submitted.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(submitted), Buffer.from(expected));

  if (!ok) {
    pairing.fails += 1;
    if (pairing.fails >= MAX_PIN_FAILS) {
      pairing.rotate();
      res.status(403).json({
        detail: `Troppi tentativi: usa il nuovo PIN (${pairing.pin})`,
      });
      return;
    }
    res.status(403).json({ detail: `PIN errato (PIN demo: ${pairing.pin})` });
    return;
  }

  issueToken(req, res);
  pairing.rotate();
  res.json({ ok: true });
});

app.post('/api/logout', requireAuth, (req, res) => {
  const token = (req.cookies as Record<string, string>)[COOKIE_TOKEN];
  if (token) {
    validTokenHashes.delete(hashToken(token));
  }
  const opts = cookieOpts(req, 1000 * 60 * 60 * 24 * 7);
  res.clearCookie(COOKIE_TOKEN, { ...opts, maxAge: undefined });
  res.cookie(COOKIE_UNPAIRED, '1', opts);
  res.json({ ok: true });
});

app.get('/api/local/pairing', (_req, res) => {
  res.json({
    ip: '0.0.0.0',
    port: PORT,
    pin: pairing.pin,
    url: `/?pin=${pairing.pin}`,
    paired: validTokenHashes.size,
  });
});

// ---------- app ----------

app.get('/api/apps', requireAuth, (_req, res) => {
  const out = [];
  for (const id of pinnedIds) {
    const a = catalog.get(id);
    if (a) out.push({ id: a.id, name: a.name });
  }
  res.json(out);
});

app.get('/api/apps/all', requireAuth, (req, res) => {
  if (req.query.refresh === '1') {
    catalog.scan();
  }
  res.json(catalog.listing());
});

app.put('/api/apps/pinned', requireAuth, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const next: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = String(raw);
    if (!seen.has(id) && catalog.get(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  pinnedIds = next;
  res.json({ ok: true });
});

app.post('/api/launch', requireAuth, (req, res) => {
  const id = String(req.body?.id ?? '');
  try {
    catalog.launch(id);
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ detail: (err as Error).message });
  }
});

app.get('/api/icon/:appId', requireAuth, (req, res) => {
  const svg = catalog.iconSvg(String(req.params.appId));
  if (!svg) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(svg);
});

// ---------- firme e PDF ----------

app.get('/api/signatures', requireAuth, (_req, res) => {
  res.json(signatures.list());
});

app.get('/api/signatures/:sid/image', requireAuth, (req, res) => {
  try {
    const buf = signatures.getPng(String(req.params.sid));
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buf);
  } catch {
    res.status(404).json({ detail: 'Firma non trovata' });
  }
});

app.post('/api/signatures', requireAuth, (req, res) => {
  try {
    const png = decodeDataUrl(String(req.body?.png ?? ''));
    const created = signatures.add(String(req.body?.name ?? ''), png);
    res.json(created);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.patch('/api/signatures/:sid', requireAuth, (req, res) => {
  const item = signatures.rename(String(req.params.sid), String(req.body?.name ?? ''));
  if (!item) {
    res.status(404).json({ detail: 'Firma non trovata' });
    return;
  }
  res.json(item);
});

app.delete('/api/signatures/:sid', requireAuth, (req, res) => {
  if (!signatures.delete(String(req.params.sid))) {
    res.status(404).json({ detail: 'Firma non trovata' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/pdftree', requireAuth, async (_req, res) => {
  res.json(await pdfStore.getTree());
});

app.post('/api/pdftree/refresh', requireAuth, async (_req, res) => {
  res.json(await pdfStore.getTree());
});

app.get('/api/pdf/:pid/info', requireAuth, async (req, res) => {
  const info = await pdfStore.getInfo(String(req.params.pid));
  if (!info) {
    res.status(404).json({ detail: "File non trovato: aggiorna l'elenco" });
    return;
  }
  res.json(info);
});

app.get('/api/pdf/:pid/page/:n', requireAuth, async (req, res) => {
  const pageIdx = Number(req.params.n);
  const w = Number(req.query.w || 1000);
  try {
    const png = await pdfStore.renderPage(String(req.params.pid), pageIdx, Number.isFinite(w) ? w : 1000);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(png);
  } catch (err) {
    const msg = (err as Error).message;
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ detail: "File non trovato: aggiorna l'elenco" });
    } else if (msg === 'PAGE_OUT_OF_RANGE') {
      res.status(404).json({ detail: 'Pagina inesistente' });
    } else {
      res.status(400).json({ detail: `Pagina non leggibile: ${msg}` });
    }
  }
});

app.post('/api/pdf/:pid/sign', requireAuth, async (req, res) => {
  const placements = Array.isArray(req.body?.placements) ? (req.body.placements as PdfPlacementInput[]) : [];
  if (placements.length < 1 || placements.length > 50) {
    res.status(400).json({ detail: 'Nessuna firma da inserire' });
    return;
  }
  try {
    const result = await pdfStore.signPdf(String(req.params.pid), placements, (sid) => signatures.getPng(sid));
    res.json(result);
  } catch (err) {
    const msg = (err as Error).message;
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ detail: "File non trovato: aggiorna l'elenco" });
    } else if (msg.startsWith('Signature not found')) {
      res.status(400).json({ detail: 'Una delle firme scelte non esiste più' });
    } else {
      res.status(400).json({ detail: `Firma non riuscita: ${msg}` });
    }
  }
});

app.get('/api/pdf/:pid/download', requireAuth, async (req, res) => {
  const doc = await pdfStore.getDownload(String(req.params.pid));
  if (!doc) {
    res.status(404).json({ detail: "File non trovato: aggiorna l'elenco" });
    return;
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${doc.name.replace(/"/g, '')}"`);
  res.send(Buffer.from(doc.bytes));
});

app.post('/api/pdf/:pid/open', requireAuth, async (req, res) => {
  const info = await pdfStore.getInfo(String(req.params.pid));
  if (!info) {
    res.status(404).json({ detail: 'File non trovato' });
    return;
  }
  console.log(`[pdf] Apertura simulata sul PC: ${info.name}`);
  res.json({ ok: true });
});

// ---------- musica ----------

app.get('/api/media/art/:aid', requireAuth, (req, res) => {
  const png = media.art(String(req.params.aid));
  if (!png) {
    res.status(404).json({ detail: 'Copertina non disponibile' });
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(png);
});

// ---------- WebSocket (/ws) ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

const clipSubs = new Set<WebSocket>();
const mediaSubs = new Set<WebSocket>();

clip.onChange = () => {
  const payload = JSON.stringify(clip.getPayload());
  for (const ws of clipSubs) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
    else clipSubs.delete(ws);
  }
};

media.hasSubscribers = () => mediaSubs.size > 0;
media.onChange = (state) => {
  const payload = JSON.stringify({ t: 'media', ...state });
  for (const ws of mediaSubs) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
    else mediaSubs.delete(ws);
  }
};
media.start();

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (!isAuthedCookies(cookies)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      t: 'hello',
      input: true,
      error: null,
      layout: 'it',
    })
  );

  ws.on('message', (raw) => {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw.toString());
      if (!parsed || typeof parsed !== 'object') return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const t = String(msg.t || '');

    if (t === 'clip_sub') {
      clipSubs.add(ws);
      ws.send(JSON.stringify(clip.getPayload()));
    } else if (t === 'clip_unsub') {
      clipSubs.delete(ws);
    } else if (t === 'clip_clear') {
      clip.clear();
    } else if (t === 'clip_paste') {
      const text = clip.get(String(msg.id ?? ''));
      if (text === null) {
        ws.send(JSON.stringify({ t: 'toast', msg: 'Elemento non più disponibile' }));
        return;
      }
      const mode = String(msg.mode || 'paste');
      clip.setText(text);
      const reply =
        mode === 'copy'
          ? 'Copiato negli appunti del PC'
          : mode === 'terminal'
            ? 'Incollato nel terminale'
            : 'Incollato';
      ws.send(JSON.stringify({ t: 'toast', msg: reply }));
    } else if (t === 'media_sub') {
      mediaSubs.add(ws);
      ws.send(JSON.stringify({ t: 'media', ...media.getState() }));
    } else if (t === 'media_unsub') {
      mediaSubs.delete(ws);
    } else if (t === 'media_cmd') {
      try {
        media.command(msg);
      } catch (err) {
        ws.send(JSON.stringify({ t: 'toast', msg: `Musica: ${(err as Error).message}`, bad: true }));
      }
    } else if (t === 'text') {
      // Optional: reflect typed text into clipboard/log if useful, or acknowledge input
    }
    // Touchpad/keyboard events (move, scroll, btn, click, key, text) are accepted silently
  });

  ws.on('close', () => {
    clipSubs.delete(ws);
    mediaSubs.delete(ws);
  });
});

pdfStore.ensureReady().catch((err) => {
  console.error('[pdf] errore inizializzazione:', err);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DeskDeck server listening on http://0.0.0.0:${PORT} (PIN demo: ${pairing.pin})`);
});
