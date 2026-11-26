import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { WebSocketServer, type WebSocket } from 'ws';
import { AppCatalog, DEFAULT_PINNED } from './src/apps.js';
import { ClipboardService } from './src/clipboard.js';
import { FileStore } from './src/files.js';
import { MediaService } from './src/media.js';
import { PdfStore, type PdfPlacementInput } from './src/pdfs.js';
import { SignatureStore, decodeDataUrl } from './src/signatures.js';
import { SystemState, type AudioSinkId, type DisplayMode, type PowerProfile } from './src/system.js';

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
const fileStore = new FileStore();
const sys = new SystemState(HOST_NAME, PORT);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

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
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  if (req.path === '/' || req.path === '/sw.js' || req.path.startsWith('/static')) {
    res.setHeader('Cache-Control', 'no-cache');
  }
  next();
});

app.use('/static', express.static(STATIC_DIR));

app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript');
  res.sendFile(path.join(STATIC_DIR, 'sw.js'));
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(STATIC_DIR, 'index.html'));
});

// ---------- Web Share Target (44) ----------

app.post('/share', upload.array('file', 5), (req, res) => {
  const title = String(req.body?.title || '').trim();
  const text = String(req.body?.text || '').trim();
  const url = String(req.body?.url || '').trim();
  const files = (req.files as Express.Multer.File[]) || [];

  const combined = [title, text, url].filter(Boolean).join('\n');
  if (combined) {
    clip.setText(combined);
  }
  for (const f of files) {
    if (f.mimetype.startsWith('image/')) {
      clip.addImage(f.buffer, f.originalname || 'Immagine condivisa', f.mimetype);
    } else {
      fileStore.uploadFile('~/Scaricati', f.originalname || 'condiviso.bin', f.mimetype, f.buffer);
    }
  }
  res.redirect('/?shared=1');
});

app.get('/share', (req, res) => {
  const combined = [req.query.title, req.query.text, req.query.url]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join('\n');
  if (combined) {
    clip.setText(combined);
  }
  res.redirect('/?shared=1');
});

// ---------- abbinamento e stato ----------

app.get('/api/status', (req, res) => {
  const cookies = (req.cookies || {}) as Record<string, string>;
  let ok = isAuthedCookies(cookies);
  if (!ok && !cookies[COOKIE_UNPAIRED]) {
    issueToken(req, res);
    ok = true;
  }
  res.json({
    paired: ok,
    host: ok ? sys.settings.hostName : null,
    wizardDone: sys.settings.wizardDone,
    trayPaused: sys.tray.paused,
  });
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
      res.status(403).json({ detail: `Troppi tentativi: usa il nuovo PIN (${pairing.pin})` });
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
    port: sys.settings.port,
    pin: pairing.pin,
    url: `/?pin=${pairing.pin}`,
    paired: validTokenHashes.size,
  });
});

app.get('/api/qr', requireAuth, async (req, res) => {
  const text = String(req.query.text || '').slice(0, 2000);
  if (!text) {
    res.status(400).json({ detail: 'Testo mancante' });
    return;
  }
  const svg = await QRCode.toString(text, {
    type: 'svg',
    margin: 2,
    width: 260,
    color: { dark: '#11141a', light: '#ffffff' },
  });
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(svg);
});

// ---------- app e deck ----------

function enrichApp(a: NonNullable<ReturnType<AppCatalog['get']>>) {
  const running = new Set(sys.getRunningAppIds());
  const toggles = sys.getToggleStates();
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    targetPath: a.targetPath,
    running: a.kind === 'app' ? running.has(a.id) : false,
    toggleOn: a.kind === 'toggle' ? Boolean(toggles[a.id]) : undefined,
  };
}

app.get('/api/apps', requireAuth, (_req, res) => {
  const out = [];
  for (const id of pinnedIds) {
    if (id.startsWith('folder:') && !catalog.get(id)) {
      catalog.registerFolderTile(id.slice('folder:'.length));
    }
    const a = catalog.get(id);
    if (a) out.push(enrichApp(a));
  }
  res.json(out);
});

app.get('/api/apps/all', requireAuth, (req, res) => {
  if (req.query.refresh === '1') {
    catalog.scan();
  }
  const running = new Set(sys.getRunningAppIds());
  const toggles = sys.getToggleStates();
  res.json(
    catalog.listing().map((a) => ({
      ...a,
      running: a.kind === 'app' ? running.has(a.id) : false,
      toggleOn: a.kind === 'toggle' ? Boolean(toggles[a.id]) : undefined,
    }))
  );
});

app.put('/api/apps/pinned', requireAuth, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const next: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = String(raw);
    if (id.startsWith('folder:') && !catalog.get(id)) {
      catalog.registerFolderTile(id.slice('folder:'.length));
    }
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
  if (id.startsWith('folder:') && !catalog.get(id)) {
    catalog.registerFolderTile(id.slice('folder:'.length));
  }
  const entry = catalog.get(id);
  if (!entry) {
    res.status(404).json({ detail: 'Elemento non trovato' });
    return;
  }

  if (entry.kind === 'toggle') {
    const toggled = sys.toggleKey(entry.id);
    sys.tray.lastEvent = toggled.label;
    broadcastSys();
    res.json({ ok: true, kind: 'toggle', on: toggled.on, label: toggled.label });
    return;
  }

  if (entry.kind === 'folder') {
    sys.tray.lastEvent = `Cartella aperta: ${entry.targetPath}`;
    broadcastSys();
    res.json({ ok: true, kind: 'folder', path: entry.targetPath || '~', label: `Cartella aperta: ${entry.name}` });
    return;
  }

  const resLaunch = sys.launchOrFocusApp(entry.id, entry.name);
  sys.tray.lastEvent = resLaunch.action === 'focused' ? `In primo piano: ${entry.name}` : `Avviata: ${entry.name}`;
  broadcastSys();
  res.json({
    ok: true,
    kind: 'app',
    action: resLaunch.action,
    label: resLaunch.action === 'focused' ? `Portata in primo piano: ${entry.name}` : `Avviata: ${entry.name}`,
  });
});

app.post('/api/apps/:appId/close', requireAuth, (req, res) => {
  const appId = String(req.params.appId);
  const force = Boolean(req.body?.force);
  const closed = sys.closeApp(appId, force);
  broadcastSys();
  res.json({ ok: true, closed });
});

app.get('/api/icon/:appId', requireAuth, (req, res) => {
  const appId = String(req.params.appId);
  if (appId.startsWith('folder:') && !catalog.get(appId)) {
    catalog.registerFolderTile(appId.slice('folder:'.length));
  }
  const svg = catalog.iconSvg(appId);
  if (!svg) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(svg);
});

// ---------- appunti & link ----------

app.get('/api/clipboard/image/:id', requireAuth, (req, res) => {
  const img = clip.getImage(String(req.params.id));
  if (!img) {
    res.status(404).json({ detail: 'Immagine non trovata' });
    return;
  }
  res.setHeader('Content-Type', img.mime);
  res.send(img.bytes);
});

app.post('/api/clipboard/text', requireAuth, (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) {
    res.status(400).json({ detail: 'Inserisci un testo da inviare' });
    return;
  }
  clip.setText(text);
  res.json({ ok: true });
});

app.post('/api/clipboard/image', requireAuth, upload.single('image'), (req, res) => {
  const f = req.file;
  if (!f) {
    res.status(400).json({ detail: 'Nessuna immagine ricevuta' });
    return;
  }
  const item = clip.addImage(f.buffer, f.originalname || 'Screenshot_Telefono.png', f.mimetype || 'image/png');
  res.json({ ok: true, id: item.id });
});

app.post('/api/open-url', requireAuth, (req, res) => {
  try {
    const opened = clip.recordOpenUrl(String(req.body?.url || ''));
    sys.tray.lastEvent = `Link aperto: ${opened}`;
    broadcastSys();
    res.json({ ok: true, url: opened });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

// ---------- file explorer & temporary share ----------

app.get('/api/files', requireAuth, (req, res) => {
  const dir = typeof req.query.dir === 'string' ? req.query.dir : '~';
  res.json(fileStore.listDir(dir));
});

app.get('/api/files/search', requireAuth, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  res.json({ items: fileStore.search(q) });
});

app.post('/api/files/mkdir', requireAuth, (req, res) => {
  try {
    const created = fileStore.createFolder(String(req.body?.dir || '~'), String(req.body?.name || ''));
    res.json({ ok: true, path: created });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/files/upload', requireAuth, upload.array('files', 10), (req, res) => {
  const dir = String(req.body?.dir || '~');
  const uploaded = ((req.files as Express.Multer.File[]) || []).map((f) =>
    fileStore.uploadFile(dir, f.originalname, f.mimetype, f.buffer)
  );
  if (!uploaded.length) {
    res.status(400).json({ detail: 'Nessun file selezionato' });
    return;
  }
  sys.tray.lastEvent = `Ricevuti ${uploaded.length} file in ${dir}`;
  broadcastSys();
  res.json({ ok: true, files: uploaded });
});

app.get('/api/files/:fid/preview', requireAuth, (req, res) => {
  const f = fileStore.getFile(String(req.params.fid));
  if (!f) {
    res.status(404).json({ detail: 'File non trovato' });
    return;
  }
  res.setHeader('Content-Type', f.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${f.name.replace(/"/g, '')}"`);
  res.send(f.bytes);
});

app.get('/api/files/:fid/download', requireAuth, (req, res) => {
  const f = fileStore.getFile(String(req.params.fid));
  if (!f) {
    res.status(404).json({ detail: 'File non trovato' });
    return;
  }
  res.setHeader('Content-Type', f.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${f.name.replace(/"/g, '')}"`);
  res.send(f.bytes);
});

app.patch('/api/files/:fid', requireAuth, (req, res) => {
  try {
    const updated = fileStore.renameFile(String(req.params.fid), String(req.body?.name || ''));
    if (!updated) {
      res.status(404).json({ detail: 'File non trovato' });
      return;
    }
    res.json(updated);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/files/:fid/move', requireAuth, (req, res) => {
  const updated = fileStore.moveFile(String(req.params.fid), String(req.body?.dir || '~'));
  if (!updated) {
    res.status(404).json({ detail: 'File non trovato' });
    return;
  }
  res.json(updated);
});

app.delete('/api/files/:fid', requireAuth, (req, res) => {
  if (!fileStore.deleteFile(String(req.params.fid))) {
    res.status(404).json({ detail: 'File non trovato' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/files/:fid/share', requireAuth, (req, res) => {
  const ttl = Number(req.body?.ttl || 3600);
  const share = fileStore.createShare(String(req.params.fid), ttl);
  if (!share) {
    res.status(404).json({ detail: 'File non trovato' });
    return;
  }
  res.json({
    token: share.token,
    path: `/s/${share.token}`,
    fileName: share.fileName,
    expiresAt: share.expiresAt,
  });
});

// Public temporary share link (56)
app.get('/s/:token', (req, res) => {
  const resolved = fileStore.resolveShare(String(req.params.token));
  if (!resolved) {
    res.status(404).send('Link scaduto o non valido.');
    return;
  }
  res.setHeader('Content-Type', resolved.file.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${resolved.file.name.replace(/"/g, '')}"`);
  res.send(resolved.file.bytes);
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

app.post('/api/pdf/batch-sign', requireAuth, async (req, res) => {
  const pids = Array.isArray(req.body?.pids) ? req.body.pids.map(String) : [];
  const placements = Array.isArray(req.body?.placements) ? (req.body.placements as PdfPlacementInput[]) : [];
  if (!pids.length) {
    res.status(400).json({ detail: 'Seleziona almeno un PDF' });
    return;
  }
  if (placements.length < 1 || placements.length > 50) {
    res.status(400).json({ detail: 'Nessuna firma da inserire' });
    return;
  }
  try {
    const items = await pdfStore.batchSignPdf(pids, placements, (sid) => signatures.getPng(sid));
    res.json({ items });
  } catch (err) {
    res.status(400).json({ detail: `Firma in serie non riuscita: ${(err as Error).message}` });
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

// ---------- sistema e impostazioni (160, 161, 168) ----------

app.get('/api/system', requireAuth, (_req, res) => {
  res.json(sys.getSnapshot());
});

app.get('/api/settings', requireAuth, (_req, res) => {
  res.json(sys.settings);
});

app.put('/api/settings', requireAuth, (req, res) => {
  const b = req.body || {};
  if (typeof b.hostName === 'string' && b.hostName.trim()) {
    sys.settings.hostName = b.hostName.trim().slice(0, 40);
  }
  if (b.port !== undefined) {
    const p = Number(b.port);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) sys.settings.port = p;
  }
  if (typeof b.pdfRoots === 'string') {
    sys.settings.pdfRoots = b.pdfRoots.trim().slice(0, 300) || '~/Documenti';
  }
  if (typeof b.pdfApp === 'string') {
    sys.settings.pdfApp = b.pdfApp.trim().slice(0, 40) || 'pdfcraft';
  }
  if (typeof b.keyboardLayout === 'string' && ['it', 'us', 'de', 'fr', 'es'].includes(b.keyboardLayout)) {
    sys.settings.keyboardLayout = b.keyboardLayout;
  }
  if (typeof b.wizardDone === 'boolean') {
    sys.settings.wizardDone = b.wizardDone;
  }
  broadcastSys();
  res.json(sys.settings);
});

// ---------- WebSocket (/ws) ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

const allClients = new Set<WebSocket>();
const clipSubs = new Set<WebSocket>();
const mediaSubs = new Set<WebSocket>();

function broadcastSys(): void {
  const payload = JSON.stringify({ t: 'sys', ...sys.getSnapshot() });
  for (const ws of allClients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
    else allClients.delete(ws);
  }
}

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

function handleSysCmd(ws: WebSocket, m: Record<string, unknown>): void {
  const cmd = String(m.cmd || '');
  switch (cmd) {
    case 'brightness':
      sys.setBrightness(Number(m.value ?? 80));
      break;
    case 'power_profile':
      if (m.profile === 'power-saver' || m.profile === 'balanced' || m.profile === 'performance') {
        sys.setPowerProfile(m.profile);
      }
      break;
    case 'display_mode':
      if (m.mode === 'primary' || m.mode === 'extend' || m.mode === 'duplicate' || m.mode === 'secondary') {
        sys.setDisplayMode(m.mode);
      }
      break;
    case 'pc_theme':
      sys.pcTheme = m.theme === 'light' ? 'light' : 'dark';
      break;
    case 'toggle':
      if (typeof m.id === 'string') sys.toggleKey(m.id);
      break;
    case 'wifi_toggle':
      sys.wifiEnabled = !sys.wifiEnabled;
      break;
    case 'wifi_connect': {
      const id = String(m.id || '');
      for (const n of sys.wifiNetworks) n.connected = n.id === id;
      sys.wifiEnabled = true;
      break;
    }
    case 'vpn_connect': {
      const id = String(m.id || '');
      let anyOn = false;
      for (const p of sys.vpnProfiles) {
        if (p.id === id) p.connected = !p.connected;
        else p.connected = false;
        if (p.connected) anyOn = true;
      }
      sys.vpn = anyOn;
      break;
    }
    case 'bt_toggle':
      sys.bluetoothEnabled = !sys.bluetoothEnabled;
      break;
    case 'bt_connect': {
      const id = String(m.id || '');
      const dev = sys.bluetoothDevices.find((d) => d.id === id);
      if (dev) dev.connected = !dev.connected;
      break;
    }
    case 'audio_sink': {
      const sink = String(m.sink || '') as AudioSinkId;
      if (sink === 'headphones' || sink === 'speakers' || sink === 'hdmi') {
        sys.activeSink = sink;
        media.command({ cmd: 'audio_sink', sink });
      }
      break;
    }
    case 'desktop_switch':
      if (m.index !== undefined) sys.switchDesktop(Number(m.index));
      else sys.switchDesktop(m.dir === 'prev' ? 'prev' : 'next');
      break;
    case 'desktop_overview':
      sys.overview = !sys.overview;
      break;
    case 'show_desktop':
      sys.showDesktop = !sys.showDesktop;
      break;
    case 'window_focus':
      sys.focusWindow(String(m.id || ''));
      break;
    case 'window_minimize':
      sys.minimizeWindow(String(m.id || ''));
      break;
    case 'window_move':
      sys.moveWindow(
        String(m.id || ''),
        m.desktop !== undefined ? Number(m.desktop) : undefined,
        typeof m.monitorId === 'string' ? m.monitorId : undefined
      );
      break;
    case 'window_close':
      sys.closeWindow(String(m.id || ''));
      break;
    case 'window_close_all': {
      const n = sys.closeAllWindows();
      ws.send(JSON.stringify({ t: 'toast', msg: `Chiuse ${n} finestre` }));
      break;
    }
    case 'warp_cursor':
      sys.warpCursor(String(m.monitorId || 'mon-1'), Number(m.x ?? 0.5), Number(m.y ?? 0.5));
      break;
    case 'printer_pause':
      sys.togglePrinterPause(String(m.id || ''));
      break;
    case 'printer_test':
      sys.addTestPrintJob(String(m.id || ''));
      ws.send(JSON.stringify({ t: 'toast', msg: 'Pagina di prova aggiunta alla coda' }));
      break;
    case 'print_job_cancel':
      sys.cancelPrintJob(String(m.id || ''));
      break;
    case 'tray_pause':
      sys.tray.paused = !sys.tray.paused;
      sys.tray.lastEvent = sys.tray.paused ? 'Controllo remoto in pausa' : 'Controllo remoto attivo';
      break;
    case 'power_action': {
      const act = String(m.action || '');
      const labels: Record<string, string> = {
        shutdown: 'Comando inviato: Spegni PC',
        reboot: 'Comando inviato: Riavvia PC',
        suspend: 'Comando inviato: Sospendi PC',
        lock: 'Schermo bloccato',
        logout: 'Chiusura sessione richiesta',
      };
      sys.tray.lastEvent = labels[act] || 'Azione energetica eseguita';
      ws.send(JSON.stringify({ t: 'toast', msg: sys.tray.lastEvent }));
      break;
    }
    case 'pres': {
      const act = String(m.action || '');
      if (act === 'toggle') sys.presentation.active = !sys.presentation.active;
      else if (act === 'prev') sys.presentation.slide = Math.max(1, sys.presentation.slide - 1);
      else if (act === 'next') sys.presentation.slide += 1;
      else if (act === 'black') sys.presentation.blackScreen = !sys.presentation.blackScreen;
      else if (act === 'laser_toggle') sys.presentation.laserActive = !sys.presentation.laserActive;
      else if (act === 'laser_move') {
        sys.presentation.laserActive = true;
        sys.presentation.laserX = Math.max(0, Math.min(1, Number(m.x ?? 0.5)));
        sys.presentation.laserY = Math.max(0, Math.min(1, Number(m.y ?? 0.5)));
      } else if (act === 'laser_off') {
        sys.presentation.laserActive = false;
      }
      break;
    }
    case 'remote_webcam':
      sys.remoteDevices.webcamActive = Boolean(m.active);
      if (m.frame) {
        sys.remoteDevices.webcamFrames += 1;
        sys.remoteDevices.webcamLastAt = Date.now();
      }
      break;
    case 'remote_mic':
      sys.remoteDevices.micActive = Boolean(m.active);
      if (m.level !== undefined) {
        sys.remoteDevices.micLevel = Math.max(0, Math.min(100, Number(m.level) || 0));
      }
      break;
  }
  broadcastSys();
}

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
  allClients.add(ws);
  ws.send(
    JSON.stringify({
      t: 'hello',
      input: !sys.tray.paused,
      error: sys.tray.paused ? 'Controllo in pausa dalla barra di sistema' : null,
      layout: sys.settings.keyboardLayout,
    })
  );
  ws.send(JSON.stringify({ t: 'sys', ...sys.getSnapshot() }));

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
    } else if (t === 'clip_push') {
      clip.setText(String(msg.text || ''));
      ws.send(JSON.stringify({ t: 'toast', msg: 'Inviato agli appunti del PC' }));
    } else if (t === 'clip_paste') {
      const item = clip.get(String(msg.id ?? ''));
      if (!item) {
        ws.send(JSON.stringify({ t: 'toast', msg: 'Elemento non più disponibile' }));
        return;
      }
      const mode = String(msg.mode || 'paste');
      if (item.type === 'text') clip.setText(item.text);
      const reply =
        mode === 'copy'
          ? 'Copiato negli appunti del PC'
          : mode === 'terminal'
            ? 'Incollato nel terminale'
            : 'Incollato sul PC';
      ws.send(JSON.stringify({ t: 'toast', msg: reply }));
    } else if (t === 'media_sub') {
      mediaSubs.add(ws);
      ws.send(JSON.stringify({ t: 'media', ...media.getState() }));
    } else if (t === 'media_unsub') {
      mediaSubs.delete(ws);
    } else if (t === 'media_cmd') {
      try {
        const st = media.command(msg);
        if (msg.cmd === 'audio_sink' && st.audioSink) {
          sys.activeSink = st.audioSink;
          broadcastSys();
        }
      } catch (err) {
        ws.send(JSON.stringify({ t: 'toast', msg: `Musica: ${(err as Error).message}`, bad: true }));
      }
    } else if (t === 'sys_sub') {
      ws.send(JSON.stringify({ t: 'sys', ...sys.getSnapshot() }));
    } else if (t === 'sys_cmd') {
      handleSysCmd(ws, msg);
    } else if (t === 'desktop_switch') {
      const idx = sys.switchDesktop(msg.dir === 'prev' ? 'prev' : 'next');
      broadcastSys();
      ws.send(JSON.stringify({ t: 'toast', msg: `Desktop ${idx}` }));
    } else if (t === 'warp_cursor') {
      sys.warpCursor(String(msg.monitorId || 'mon-1'), Number(msg.x ?? 0.5), Number(msg.y ?? 0.5));
      broadcastSys();
    } else if (t === 'tv_cmd') {
      const profile = String(msg.profile || 'VLC').toUpperCase();
      const key = String(msg.key || '');
      ws.send(JSON.stringify({ t: 'toast', msg: `${profile}: ${key}` }));
    } else if (t === 'text') {
      const s = String(msg.s || '');
      if (msg.fromScanner && s) {
        ws.send(JSON.stringify({ t: 'toast', msg: `Digitato sul PC: ${s.slice(0, 40)}` }));
      }
    }
  });

  ws.on('close', () => {
    allClients.delete(ws);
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
