import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { WebSocketServer, type WebSocket } from 'ws';
import { AppCatalog } from './src/apps.js';
import { RemoteAvBridge } from './src/avBridge.js';
import { ClipboardService } from './src/clipboard.js';
import { FileStore } from './src/files.js';
import { InputDeviceController } from './src/inputdev.js';
import { matchWindowsForApp } from './src/kwin.js';
import { ConfigStore, ensureHttpsCert, getLanIp, isRealHost, runCmd, whichCmd } from './src/linuxEnv.js';
import { MediaService } from './src/media.js';
import { PresentationOverlayController } from './src/overlay.js';
import { PdfStore, renderRealPdfPageToPng, type PdfPlacementInput } from './src/pdfs.js';
import { SignatureStore, decodeDataUrl } from './src/signatures.js';
import { SystemState, type AudioSinkId, type DisplayMode, type PowerProfile } from './src/system.js';

const REAL_HOST = isRealHost();
const LIGHT_QR = process.argv.includes('--light');
const CLI_HTTPS = process.argv.includes('--https') || process.env.DESKDECK_HTTPS === '1';
const config = new ConfigStore();

function parseCliPort(): number | null {
  const idx = process.argv.indexOf('--port');
  if (idx !== -1 && process.argv[idx + 1]) {
    const p = Number(process.argv[idx + 1]);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) return p;
  }
  return null;
}

const PORT =
  parseCliPort() ||
  Number(process.env.PORT || 0) ||
  config.data.settings?.port ||
  3000;
const HOST_NAME =
  process.env.DESKDECK_HOST ||
  config.data.settings?.hostName ||
  os.hostname() ||
  'DeskDeck-PC';

const COOKIE_TOKEN = 'deskdeck_token';
const COOKIE_UNPAIRED = 'deskdeck_unpaired';
const MAX_PIN_FAILS = 5;
const STATIC_DIR = path.resolve(process.cwd(), 'static');

const catalog = new AppCatalog(REAL_HOST);
const signatures = new SignatureStore(undefined, REAL_HOST);
const sys = new SystemState(HOST_NAME, PORT, REAL_HOST);

if (config.data.settings) {
  const s = config.data.settings;
  if (s.hostName) sys.settings.hostName = s.hostName;
  if (s.port) sys.settings.port = s.port;
  if (typeof s.pdfRoots === 'string') sys.settings.pdfRoots = s.pdfRoots;
  if (s.pdfApp) sys.settings.pdfApp = s.pdfApp;
  if (s.keyboardLayout) sys.settings.keyboardLayout = s.keyboardLayout;
  if (typeof s.wizardDone === 'boolean') sys.settings.wizardDone = s.wizardDone;
  if (typeof s.https === 'boolean') sys.settings.https = s.https;
}
if (CLI_HTTPS) sys.settings.https = true;

const pdfStore = new PdfStore(
  () =>
    sys.settings.pdfRoots
      .split(':')
      .map((x) => x.trim())
      .filter(Boolean),
  REAL_HOST
);
const clip = new ClipboardService(REAL_HOST);
const media = new MediaService(REAL_HOST);
const fileStore = new FileStore(REAL_HOST);
const inputDev = new InputDeviceController(sys.settings.keyboardLayout, REAL_HOST);
const overlay = new PresentationOverlayController(REAL_HOST);
const avBridge = new RemoteAvBridge(REAL_HOST);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

const validTokenHashes = new Set<string>(config.data.pairedTokens || []);
let pinnedIds: string[] = config.data.pinnedIds?.length ? [...config.data.pinnedIds] : catalog.defaultPinned();
let cachedRunningAppIds: string[] = [];

function persistConfig(): void {
  config.data.pairedTokens = Array.from(validTokenHashes);
  config.data.pinnedIds = pinnedIds;
  config.data.settings = { ...sys.settings };
  config.save();
}

const pairing = {
  pin: process.env.DESKDECK_PIN || (REAL_HOST ? String(crypto.randomInt(0, 1_000_000)).padStart(6, '0') : '000000'),
  fails: 0,
  rotate() {
    this.pin = process.env.DESKDECK_PIN || String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    this.fails = 0;
    console.log(`[abbinamento] Nuovo PIN attivo: ${this.pin}`);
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
  persistConfig();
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

function isLoopback(req: Request): boolean {
  const ip = req.ip || req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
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

app.post('/share', requireAuth, upload.array('file', 5), async (req, res) => {
  const title = String(req.body?.title || '').trim();
  const text = String(req.body?.text || '').trim();
  const url = String(req.body?.url || '').trim();
  const files = (req.files as Express.Multer.File[]) || [];

  const combined = [title, text, url].filter(Boolean).join('\n');
  if (combined) {
    await clip.setText(combined);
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

app.get('/share', requireAuth, async (req, res) => {
  const combined = [req.query.title, req.query.text, req.query.url]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join('\n');
  if (combined) {
    await clip.setText(combined);
  }
  res.redirect('/?shared=1');
});

// ---------- abbinamento e stato ----------

app.get('/api/status', (req, res) => {
  const cookies = (req.cookies || {}) as Record<string, string>;
  let ok = isAuthedCookies(cookies);
  if (!REAL_HOST && !ok && !cookies[COOKIE_UNPAIRED]) {
    issueToken(req, res);
    ok = true;
  }
  res.json({
    paired: ok,
    host: ok ? sys.settings.hostName : null,
    wizardDone: sys.settings.wizardDone,
    trayPaused: sys.tray.paused,
    httpsActive: sys.httpsActive,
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
      res.status(403).json({
        detail: REAL_HOST
          ? 'Troppi tentativi: controlla il nuovo PIN sul terminale del PC'
          : `Troppi tentativi: usa il nuovo PIN (${pairing.pin})`,
      });
      return;
    }
    res.status(403).json({
      detail: REAL_HOST ? 'PIN errato' : `PIN errato (PIN demo: ${pairing.pin})`,
    });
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
    persistConfig();
  }
  const opts = cookieOpts(req, 1000 * 60 * 60 * 24 * 7);
  res.clearCookie(COOKIE_TOKEN, { ...opts, maxAge: undefined });
  res.cookie(COOKIE_UNPAIRED, '1', opts);
  res.json({ ok: true });
});

app.get('/api/local/pairing', (req, res) => {
  const authed = isAuthedCookies(req.cookies as Record<string, string>);
  if (REAL_HOST && !authed && !isLoopback(req)) {
    res.status(401).json({ detail: 'Telefono non abbinato' });
    return;
  }
  const ip = REAL_HOST ? getLanIp() : '0.0.0.0';
  res.json({
    ip,
    port: PORT,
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

function windowsForCatalogApp(a: NonNullable<ReturnType<AppCatalog['get']>>) {
  if (a.kind !== 'app') return [];
  const kwinMatches = matchWindowsForApp(a, sys.kwinWindows);
  if (kwinMatches.length > 0) {
    return kwinMatches.map((w) => ({
      id: w.id,
      title: w.title,
      desktop: w.desktop,
      minimized: w.minimized,
      focused: w.focused,
    }));
  }
  const lowName = a.name.toLowerCase();
  const shortId = a.id.split('.').pop()?.toLowerCase() || a.id.toLowerCase();
  return sys.windows
    .filter(
      (w) =>
        w.appId.toLowerCase() === a.id.toLowerCase() ||
        w.appId.toLowerCase() === shortId ||
        (lowName.length >= 4 && w.title.toLowerCase().includes(lowName))
    )
    .map((w) => ({
      id: w.id,
      title: w.title,
      desktop: w.desktop,
      minimized: w.minimized,
      focused: w.focused,
    }));
}

function mergedRunningApps(): string[] {
  const fromCatalog = REAL_HOST ? cachedRunningAppIds : [];
  const fromWindows: string[] = [];
  for (const a of catalog.listing()) {
    if (a.kind !== 'app') continue;
    const entry = catalog.get(a.id);
    if (entry && windowsForCatalogApp(entry).length > 0) {
      fromWindows.push(a.id);
    }
  }
  return Array.from(new Set([...fromCatalog, ...fromWindows, ...sys.getRunningAppIds()]));
}

function enrichApp(a: NonNullable<ReturnType<AppCatalog['get']>>) {
  const wins = a.kind === 'app' ? windowsForCatalogApp(a) : [];
  const runningSet = new Set(mergedRunningApps());
  const toggles = sys.getToggleStates();
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    targetPath: a.targetPath,
    running: a.kind === 'app' ? runningSet.has(a.id) || wins.length > 0 : false,
    windowCount: wins.length,
    windows: wins,
    toggleOn: a.kind === 'toggle' ? Boolean(toggles[a.id]) : undefined,
  };
}

app.get('/api/apps', requireAuth, async (_req, res) => {
  if (REAL_HOST) {
    cachedRunningAppIds = await catalog.detectRunningAppIdsAsync();
  }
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

app.get('/api/apps/all', requireAuth, async (req, res) => {
  if (req.query.refresh === '1') {
    catalog.scan();
  }
  if (REAL_HOST) {
    cachedRunningAppIds = await catalog.detectRunningAppIdsAsync();
  }
  const running = new Set(mergedRunningApps());
  const toggles = sys.getToggleStates();
  res.json(
    catalog.listing().map((a) => {
      const entry = catalog.get(a.id);
      const wins = entry ? windowsForCatalogApp(entry) : [];
      return {
        ...a,
        running: a.kind === 'app' ? running.has(a.id) || wins.length > 0 : false,
        windowCount: wins.length,
        toggleOn: a.kind === 'toggle' ? Boolean(toggles[a.id]) : undefined,
      };
    })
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
  persistConfig();
  res.json({ ok: true });
});

app.post('/api/launch', requireAuth, async (req, res) => {
  const id = String(req.body?.id ?? '');
  const requestedWid = req.body?.windowId ? String(req.body.windowId) : '';
  const forceNewWindow = Boolean(req.body?.newWindow);

  if (id.startsWith('folder:') && !catalog.get(id)) {
    catalog.registerFolderTile(id.slice('folder:'.length));
  }
  const entry = catalog.get(id);
  if (!entry) {
    res.status(404).json({ detail: 'Elemento non trovato' });
    return;
  }

  if (entry.kind === 'toggle') {
    const toggled = await sys.toggleKey(entry.id);
    sys.tray.lastEvent = toggled.label;
    broadcastSys();
    res.json({ ok: true, kind: 'toggle', on: toggled.on, label: toggled.label });
    return;
  }

  if (entry.kind === 'folder') {
    try {
      if (REAL_HOST) await catalog.launchApp(entry);
      sys.tray.lastEvent = `Cartella aperta: ${entry.targetPath}`;
      broadcastSys();
      res.json({ ok: true, kind: 'folder', path: entry.targetPath || '~', label: `Cartella aperta: ${entry.name}` });
    } catch (err) {
      res.status(500).json({ detail: (err as Error).message });
    }
    return;
  }

  if (REAL_HOST) {
    await sys.refreshHostState();
  }
  const wins = windowsForCatalogApp(entry);

  if (requestedWid) {
    const target = wins.find((w) => w.id === requestedWid) || sys.windows.find((w) => w.id === requestedWid);
    if (target) {
      await sys.focusWindow(target.id);
      sys.tray.lastEvent = `In primo piano: ${target.title}`;
      broadcastSys();
      res.json({ ok: true, kind: 'app', action: 'focused', label: `In primo piano: ${target.title}` });
      return;
    }
  }

  if (!forceNewWindow) {
    if (wins.length === 1) {
      await sys.focusWindow(wins[0].id);
      sys.tray.lastEvent = `In primo piano: ${entry.name}`;
      broadcastSys();
      res.json({ ok: true, kind: 'app', action: 'focused', label: `Portata in primo piano: ${entry.name}` });
      return;
    }
    if (wins.length >= 2) {
      res.json({
        ok: true,
        kind: 'choose_window',
        appId: entry.id,
        appName: entry.name,
        windows: wins,
      });
      return;
    }
  }

  if (REAL_HOST) {
    try {
      await catalog.launchApp(entry);
      cachedRunningAppIds = Array.from(new Set([...cachedRunningAppIds, entry.id]));
      sys.tray.lastEvent = `Avviata: ${entry.name}`;
      broadcastSys();
      setTimeout(() => {
        Promise.all([catalog.detectRunningAppIdsAsync(), sys.refreshHostState()])
          .then(([ids]) => {
            cachedRunningAppIds = ids;
            broadcastSys();
          })
          .catch(() => {});
      }, 1200);
      res.json({ ok: true, kind: 'app', action: 'launched', label: `Avviata: ${entry.name}` });
    } catch (err) {
      res.status(500).json({ detail: `Errore avvio ${entry.name}: ${(err as Error).message}` });
    }
    return;
  }

  if (forceNewWindow) {
    const newWin = {
      id: `win-${Date.now()}`,
      appId: entry.id,
      title: `${entry.name} — Nuova finestra`,
      desktop: sys.currentDesktop,
      monitorId: sys.monitors[0]?.id || 'mon-1',
      minimized: false,
      focused: true,
    };
    sys.windows.unshift(newWin);
    sys.kwinWindows.unshift({
      id: newWin.id,
      resourceClass: entry.id,
      resourceName: entry.id,
      desktopFileName: entry.id,
      title: newWin.title,
      desktop: newWin.desktop,
      monitorId: newWin.monitorId,
      minimized: false,
      focused: true,
    });
    broadcastSys();
    res.json({ ok: true, kind: 'app', action: 'launched', label: `Nuova finestra: ${entry.name}` });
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

app.post('/api/apps/:appId/close', requireAuth, async (req, res) => {
  const appId = String(req.params.appId);
  const force = Boolean(req.body?.force);
  const entry = catalog.get(appId);
  let closed = 0;

  if (entry) {
    const wins = windowsForCatalogApp(entry);
    if (!force && wins.length > 0) {
      for (const w of wins) {
        if (await sys.closeWindow(w.id)) closed += 1;
      }
    }
  }

  closed = Math.max(closed, sys.closeApp(appId, force));
  if (REAL_HOST && entry) {
    if ((force || closed === 0) && (await catalog.closeAppOnHost(entry, force))) {
      closed = Math.max(1, closed);
    }
    cachedRunningAppIds = await catalog.detectRunningAppIdsAsync();
    await sys.refreshHostState();
  }
  broadcastSys();
  res.json({ ok: true, closed });
});

app.get('/api/icon/:appId', requireAuth, (req, res) => {
  const appId = String(req.params.appId);
  if (appId.startsWith('folder:') && !catalog.get(appId)) {
    catalog.registerFolderTile(appId.slice('folder:'.length));
  }
  const asset = catalog.iconAsset(appId);
  if (!asset) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', asset.contentType);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(asset.data);
});

// ---------- appunti & link ----------

app.get('/api/clipboard', requireAuth, async (_req, res) => {
  if (REAL_HOST) await clip.syncFromHost();
  res.json(clip.getPayload());
});

app.post('/api/clipboard/clear', requireAuth, async (_req, res) => {
  await clip.clear();
  res.json({ ok: true });
});

app.post('/api/clipboard/paste', requireAuth, async (req, res) => {
  const item = clip.get(String(req.body?.id ?? ''));
  if (!item) {
    res.status(404).json({ detail: 'Elemento non più disponibile' });
    return;
  }
  const mode = String(req.body?.mode || 'paste');
  if (item.type === 'text') await clip.setText(item.text);
  else if (item.type === 'image' && item.imageBytes) clip.addImage(item.imageBytes, item.text, item.mime);

  if (REAL_HOST && !sys.tray.paused) {
    if (mode === 'paste') inputDev.combo('ctrl+v');
    else if (mode === 'terminal') inputDev.combo('ctrl+shift+v');
  }
  const reply =
    mode === 'copy'
      ? 'Copiato negli appunti del PC'
      : mode === 'terminal'
        ? 'Incollato nel terminale'
        : 'Incollato sul PC';
  res.json({ ok: true, msg: reply });
});

app.get('/api/clipboard/image/:id', requireAuth, (req, res) => {
  const img = clip.getImage(String(req.params.id));
  if (!img) {
    res.status(404).json({ detail: 'Immagine non trovata' });
    return;
  }
  res.setHeader('Content-Type', img.mime);
  res.send(img.bytes);
});

app.post('/api/clipboard/text', requireAuth, async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) {
    res.status(400).json({ detail: 'Inserisci un testo da inviare' });
    return;
  }
  await clip.setText(text);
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

app.post('/api/open-url', requireAuth, async (req, res) => {
  try {
    const opened = await clip.openUrl(String(req.body?.url || ''));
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

app.get('/api/files/:fid/preview', requireAuth, async (req, res) => {
  const f = fileStore.getFile(String(req.params.fid));
  if (!f) {
    res.status(404).json({ detail: 'File non trovato' });
    return;
  }
  if (f.absPath && fs.existsSync(f.absPath)) {
    if (f.kind === 'pdf') {
      try {
        const png = await renderRealPdfPageToPng(f.absPath, 0, 800);
        res.setHeader('Content-Type', 'image/png');
        res.send(png);
      } catch {
        res.status(404).json({ detail: 'Anteprima PDF non disponibile' });
      }
      return;
    }
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${f.name.replace(/"/g, '')}"`);
    res.sendFile(f.absPath);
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
  if (f.absPath && fs.existsSync(f.absPath)) {
    res.download(f.absPath, f.name);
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

app.get('/s/:token', (req, res) => {
  const resolved = fileStore.resolveShare(String(req.params.token));
  if (!resolved) {
    res.status(404).send('Link scaduto o non valido.');
    return;
  }
  if (resolved.file.absPath && fs.existsSync(resolved.file.absPath)) {
    res.download(resolved.file.absPath, resolved.file.name);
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
  res.json(await pdfStore.getTree(false));
});

app.post('/api/pdftree/refresh', requireAuth, async (_req, res) => {
  res.json(await pdfStore.getTree(true));
});

app.get('/api/pdf/:pid/info', requireAuth, async (req, res) => {
  try {
    const info = await pdfStore.getInfo(String(req.params.pid));
    if (!info) {
      res.status(404).json({ detail: "File non trovato: aggiorna l'elenco" });
      return;
    }
    res.json({ name: info.name, pages: info.pages });
  } catch (err) {
    res.status(400).json({ detail: `PDF non leggibile: ${(err as Error).message}` });
  }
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
  if (doc.absPath && fs.existsSync(doc.absPath)) {
    res.download(doc.absPath, doc.name);
    return;
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${doc.name.replace(/"/g, '')}"`);
  res.send(Buffer.from(doc.bytes || []));
});

app.post('/api/pdf/:pid/open', requireAuth, async (req, res) => {
  try {
    const ok = await pdfStore.openOnPc(String(req.params.pid), sys.settings.pdfApp);
    if (!ok) {
      res.status(404).json({ detail: 'File non trovato' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ detail: (err as Error).message });
  }
});

// ---------- musica ----------

app.get('/api/media/art/:aid', requireAuth, (req, res) => {
  const art = media.art(String(req.params.aid));
  if (!art) {
    res.status(404).json({ detail: 'Copertina non disponibile' });
    return;
  }
  res.setHeader('Content-Type', art.mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(art.bytes);
});

// ---------- sistema e impostazioni (160, 161, 168) ----------

app.get('/api/system', requireAuth, async (_req, res) => {
  if (REAL_HOST) await sys.refreshHostState();
  res.json(getSysPayload());
});

app.post('/api/system/cmd', requireAuth, async (req, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const messages: Array<Record<string, unknown>> = [];
  await handleSysCmd(
    {
      readyState: 1,
      OPEN: 1,
      send: (raw: string) => {
        try {
          messages.push(JSON.parse(raw));
        } catch {
          // ignore
        }
      },
    } as unknown as WebSocket,
    b
  );
  res.json({ ok: true, sys: getSysPayload(), messages });
});

app.get('/api/settings', requireAuth, (_req, res) => {
  res.json(sys.settings);
});

app.put('/api/settings', requireAuth, async (req, res) => {
  const b = req.body || {};
  let rootsChanged = false;
  if (typeof b.hostName === 'string' && b.hostName.trim()) {
    sys.settings.hostName = b.hostName.trim().slice(0, 40);
  }
  if (b.port !== undefined) {
    const p = Number(b.port);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) sys.settings.port = p;
  }
  if (typeof b.pdfRoots === 'string') {
    const nextRoots = b.pdfRoots.trim().slice(0, 300);
    if (nextRoots !== sys.settings.pdfRoots) rootsChanged = true;
    sys.settings.pdfRoots = nextRoots;
  }
  if (typeof b.pdfApp === 'string') {
    sys.settings.pdfApp = b.pdfApp.trim().slice(0, 40) || 'auto';
  }
  if (typeof b.keyboardLayout === 'string' && ['it', 'us', 'de', 'fr', 'es'].includes(b.keyboardLayout)) {
    sys.settings.keyboardLayout = b.keyboardLayout;
    inputDev.setLayout(sys.settings.keyboardLayout);
  }
  if (typeof b.wizardDone === 'boolean') {
    sys.settings.wizardDone = b.wizardDone;
  }
  if (typeof b.https === 'boolean') {
    sys.settings.https = b.https;
  }
  persistConfig();
  if (REAL_HOST && rootsChanged) {
    pdfStore.scanDisk().catch(() => {});
  }
  broadcastSys();
  res.json(sys.settings);
});

// ---------- Server HTTP/HTTPS + WebSocket (/ws) ----------

const tlsCert =
  REAL_HOST && (CLI_HTTPS || sys.settings.https)
    ? ensureHttpsCert(config.dir, getLanIp(), sys.settings.hostName)
    : null;
if (tlsCert) sys.httpsActive = true;

const server: http.Server | https.Server = tlsCert
  ? https.createServer({ key: tlsCert.key, cert: tlsCert.cert }, app)
  : http.createServer(app);

server.on('connection', (socket) => {
  socket.setNoDelay(true);
});

const wss = new WebSocketServer({ noServer: true });

const allClients = new Set<WebSocket>();
const clipSubs = new Set<WebSocket>();
const mediaSubs = new Set<WebSocket>();

function getSysPayload() {
  sys.updateMediaPlayers(media.getState().players);
  const snap = sys.getSnapshot();
  snap.runningApps = mergedRunningApps();
  return snap;
}

function broadcastSys(): void {
  const payload = JSON.stringify({ t: 'sys', ...getSysPayload() });
  for (const ws of allClients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
    else allClients.delete(ws);
  }
}

clip.hasSubscribers = () => clipSubs.size > 0;
clip.onChange = () => {
  const payload = JSON.stringify(clip.getPayload());
  for (const ws of clipSubs) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
    else clipSubs.delete(ws);
  }
};

media.hasSubscribers = () => mediaSubs.size > 0;
media.onChange = (state) => {
  if (state.audioSink && state.audioSink !== sys.activeSink) {
    sys.activeSink = state.audioSink;
  }
  sys.updateMediaPlayers(state.players);
  const payload = JSON.stringify({ t: 'media', ...state });
  for (const ws of mediaSubs) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
    else mediaSubs.delete(ws);
  }
};
media.onKey = (k, mods) => {
  if (!sys.tray.paused) inputDev.key(k, mods);
};

async function handleSysCmd(ws: WebSocket, m: Record<string, unknown>): Promise<void> {
  const cmd = String(m.cmd || '');
  switch (cmd) {
    case 'brightness':
      await sys.setBrightness(
        Number(m.value ?? 80),
        typeof m.monitorId === 'string' && m.monitorId ? m.monitorId : undefined
      );
      break;
    case 'power_profile':
      if (m.profile === 'power-saver' || m.profile === 'balanced' || m.profile === 'performance') {
        sys.setPowerProfile(m.profile);
      }
      break;
    case 'display_mode':
      if (m.mode === 'primary' || m.mode === 'extend' || m.mode === 'duplicate' || m.mode === 'secondary') {
        const res = await sys.setDisplayMode(m.mode);
        if (!res.ok && res.error) {
          ws.send(JSON.stringify({ t: 'toast', msg: res.error, bad: true }));
        }
      }
      break;
    case 'pc_theme':
      await sys.setPcTheme(m.theme === 'light' ? 'light' : 'dark');
      break;
    case 'toggle':
      if (typeof m.id === 'string') await sys.toggleKey(m.id);
      break;
    case 'wifi_toggle':
      await sys.wifiToggle();
      break;
    case 'wifi_connect':
      await sys.wifiConnect(String(m.id || ''));
      break;
    case 'vpn_connect':
      await sys.vpnConnect(String(m.id || ''));
      break;
    case 'bt_toggle':
      await sys.btToggle();
      break;
    case 'bt_connect':
      await sys.btConnect(String(m.id || ''));
      break;
    case 'audio_sink': {
      const sink = String(m.sink || '') as AudioSinkId;
      if (sink === 'headphones' || sink === 'speakers' || sink === 'hdmi') {
        sys.activeSink = sink;
        await media.command({ cmd: 'audio_sink', sink });
      }
      break;
    }
    case 'desktop_switch':
      if (m.index !== undefined) await sys.switchDesktop(Number(m.index));
      else await sys.switchDesktop(m.dir === 'prev' ? 'prev' : 'next');
      break;
    case 'desktop_overview':
      await sys.toggleOverview();
      break;
    case 'show_desktop':
      await sys.toggleShowDesktop();
      break;
    case 'window_focus':
      await sys.focusWindow(String(m.id || ''));
      break;
    case 'window_minimize':
      await sys.minimizeWindow(String(m.id || ''));
      break;
    case 'window_move':
      await sys.moveWindow(
        String(m.id || ''),
        m.desktop !== undefined ? Number(m.desktop) : undefined,
        typeof m.monitorId === 'string' ? m.monitorId : undefined
      );
      break;
    case 'window_close':
      await sys.closeWindow(String(m.id || ''));
      break;
    case 'window_close_all': {
      const n = await sys.closeAllWindows();
      ws.send(JSON.stringify({ t: 'toast', msg: `Chiuse ${n} finestre` }));
      break;
    }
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
      for (const client of allClients) {
        if (client.readyState === client.OPEN) {
          client.send(
            JSON.stringify({
              t: 'hello',
              input: REAL_HOST ? inputDev.ready && !sys.tray.paused : !sys.tray.paused,
              error: sys.tray.paused ? 'Controllo in pausa dalla barra di sistema' : (REAL_HOST ? inputDev.error : null),
              layout: sys.settings.keyboardLayout,
            })
          );
        }
      }
      break;
    case 'power_action': {
      const msg = await sys.executePowerAction(String(m.action || ''));
      ws.send(JSON.stringify({ t: 'toast', msg }));
      break;
    }
    case 'pres': {
      const act = String(m.action || '');
      if (act === 'focus' && sys.presentation.windowId) {
        await sys.focusWindow(sys.presentation.windowId);
      } else if (act === 'prev' || act === 'next') {
        if (!sys.presentation.detected) {
          ws.send(
            JSON.stringify({
              t: 'toast',
              msg: 'Nessuna presentazione aperta sul PC (apri Impress, Canva o Google Slides)',
              bad: true,
            })
          );
          break;
        }
        if (REAL_HOST && !sys.presentation.focused && sys.presentation.windowId) {
          await sys.focusWindow(sys.presentation.windowId);
          await new Promise((r) => setTimeout(r, 110));
        }
        if (act === 'prev') {
          sys.presentation.slide = Math.max(1, sys.presentation.slide - 1);
          if (!sys.tray.paused) inputDev.key('left');
        } else {
          sys.presentation.slide += 1;
          if (!sys.tray.paused) inputDev.key('right');
        }
      } else if (act === 'black') {
        sys.presentation.blackScreen = !sys.presentation.blackScreen;
        const ok = await overlay.send({ cmd: 'black', on: sys.presentation.blackScreen });
        sys.presentation.overlayReady = overlay.ready;
        sys.presentation.overlayError = overlay.error;
        if (!ok) {
          sys.presentation.blackScreen = false;
          ws.send(JSON.stringify({ t: 'toast', msg: overlay.error || 'Overlay schermo nero non disponibile', bad: true }));
        }
      } else if (act === 'laser_toggle') {
        sys.presentation.laserActive = !sys.presentation.laserActive;
        const ok = await overlay.send({
          cmd: 'laser',
          active: sys.presentation.laserActive,
          x: sys.presentation.laserX,
          y: sys.presentation.laserY,
        });
        sys.presentation.overlayReady = overlay.ready;
        sys.presentation.overlayError = overlay.error;
        if (!ok) {
          sys.presentation.laserActive = false;
          ws.send(JSON.stringify({ t: 'toast', msg: overlay.error || 'Overlay laser non disponibile (installe python3-pyqt6)', bad: true }));
        }
      } else if (act === 'laser_move') {
        sys.presentation.laserActive = true;
        sys.presentation.laserX = Math.max(0, Math.min(1, Number(m.x ?? 0.5)));
        sys.presentation.laserY = Math.max(0, Math.min(1, Number(m.y ?? 0.5)));
        await overlay.send({
          cmd: 'laser',
          active: true,
          x: sys.presentation.laserX,
          y: sys.presentation.laserY,
        });
      } else if (act === 'laser_off') {
        sys.presentation.laserActive = false;
        await overlay.send({ cmd: 'laser', active: false, x: sys.presentation.laserX, y: sys.presentation.laserY });
      }
      break;
    }
    case 'remote_webcam': {
      const want = Boolean(m.active);
      sys.remoteDevices.webcamActive = want;
      if (want) {
        const res = avBridge.startWebcam();
        sys.remoteDevices.webcamDevice = res.device || null;
        sys.remoteDevices.webcamNote = res.error || (res.device ? `Attiva su ${res.device}` : 'Anteprima live sul server');
        if (m.frame) {
          avBridge.pushWebcamJpegDataUrl(String(m.frame));
          sys.remoteDevices.webcamFrames += 1;
          sys.remoteDevices.webcamLastAt = Date.now();
        }
      } else {
        avBridge.stopWebcam();
        sys.remoteDevices.webcamNote = null;
      }
      break;
    }
    case 'remote_mic': {
      const want = Boolean(m.active);
      if (want) {
        const res = await avBridge.startMic();
        sys.remoteDevices.micActive = res.ok;
        sys.remoteDevices.micNote = res.ok ? 'Microfono virtuale PipeWire attivo' : res.error || 'Errore microfono virtuale';
        if (!res.ok) {
          ws.send(JSON.stringify({ t: 'toast', msg: sys.remoteDevices.micNote, bad: true }));
        }
      } else {
        await avBridge.stopMic();
        sys.remoteDevices.micActive = false;
        sys.remoteDevices.micLevel = 0;
        sys.remoteDevices.micNote = null;
      }
      if (m.level !== undefined) {
        sys.remoteDevices.micLevel = Math.max(0, Math.min(100, Number(m.level) || 0));
      }
      break;
    }
  }
  broadcastSys();
}

async function dispatchTvCommand(profile: string, key: string): Promise<void> {
  const p = profile.toLowerCase() as 'youtube' | 'netflix' | 'vlc';
  const targetWid = sys.tvContext.windowIds[p];
  if (REAL_HOST && targetWid && sys.tvContext.active !== p) {
    await sys.focusWindow(targetWid);
    await new Promise((r) => setTimeout(r, 110));
  }

  if (key === 'home') {
    if (p === 'youtube' || p === 'netflix') {
      const dest = p === 'youtube' ? 'https://www.youtube.com' : 'https://www.netflix.com';
      inputDev.combo('ctrl+l');
      await new Promise((r) => setTimeout(r, 40));
      inputDev.text(dest);
      await new Promise((r) => setTimeout(r, 40));
      inputDev.key('enter');
    } else {
      inputDev.key('esc');
    }
    return;
  }

  if (key === 'playpause') {
    if (p === 'youtube') inputDev.key('k');
    else if (p === 'netflix') inputDev.key('space');
    else media.command({ cmd: 'playpause' }).catch(() => {});
    return;
  }
  if (key === 'volup') { inputDev.key('volumeup'); return; }
  if (key === 'voldown') { inputDev.key('volumedown'); return; }
  if (key === 'mute') { inputDev.key('mute'); return; }
  if (key === 'fs' || key === 'fullscreen') { inputDev.key('f'); return; }
  if (key === 'skip') {
    if (p === 'youtube') inputDev.combo('shift+n');
    else if (p === 'netflix') inputDev.key('s');
    else media.command({ cmd: 'next' }).catch(() => {});
    return;
  }
  if (key === 'subs') {
    inputDev.key(p === 'vlc' ? 'v' : 'c');
    return;
  }
  if (key === 'rw' || key === 'rw10') {
    if (p === 'youtube') inputDev.key('j');
    else if (p === 'vlc') inputDev.combo('alt+left');
    else inputDev.key('left');
    return;
  }
  if (key === 'ff' || key === 'ff10') {
    if (p === 'youtube') inputDev.key('l');
    else if (p === 'vlc') inputDev.combo('alt+right');
    else inputDev.key('right');
    return;
  }
  if (key === 'up' || key === 'down' || key === 'left' || key === 'right') {
    inputDev.key(key);
    return;
  }
  if (key === 'ok') {
    if (p === 'youtube') inputDev.key('k');
    else if (p === 'netflix') inputDev.key('space');
    else inputDev.key('enter');
    return;
  }
  if (key === 'back') {
    if (p === 'youtube' || p === 'netflix') inputDev.combo('alt+left');
    else inputDev.key('esc');
    return;
  }
  if (key === 'menu') {
    if (p === 'vlc') inputDev.key('m');
    else if (p === 'youtube') inputDev.key('/');
    else inputDev.key('esc');
  }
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
  if ('setNoDelay' in socket && typeof (socket as { setNoDelay?: unknown }).setNoDelay === 'function') {
    (socket as { setNoDelay: (noDelay?: boolean) => void }).setNoDelay(true);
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
      input: REAL_HOST ? inputDev.ready && !sys.tray.paused : !sys.tray.paused,
      error: sys.tray.paused
        ? 'Controllo in pausa dalla barra di sistema'
        : REAL_HOST
          ? inputDev.error
          : null,
      layout: sys.settings.keyboardLayout,
    })
  );
  ws.send(JSON.stringify({ t: 'sys', ...getSysPayload() }));

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw.toString());
      if (!parsed || typeof parsed !== 'object') return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const t = String(msg.t || '');

    if (t === 'move') {
      if (!sys.tray.paused) inputDev.send({ t: 'move', dx: msg.dx, dy: msg.dy });
    } else if (t === 'scroll') {
      if (!sys.tray.paused) inputDev.send({ t: 'scroll', dx: msg.dx, dy: msg.dy });
    } else if (t === 'btn') {
      if (!sys.tray.paused) inputDev.send({ t: 'btn', b: msg.b, d: Boolean(msg.down ?? msg.d) });
    } else if (t === 'click') {
      if (!sys.tray.paused) inputDev.send({ t: 'click', b: msg.b });
    } else if (t === 'key') {
      if (!sys.tray.paused) {
        inputDev.key(String(msg.k || ''), Array.isArray(msg.mods) ? msg.mods.map(String) : []);
      }
    } else if (t === 'combo') {
      if (!sys.tray.paused) inputDev.combo(String(msg.c || ''));
    } else if (t === 'text') {
      if (sys.tray.paused) return;
      const s = String(msg.s || '');
      const mods = Array.isArray(msg.mods) ? msg.mods.map(String) : [];
      if (mods.length > 0 && s.length === 1) {
        inputDev.key(s, mods);
      } else if (s) {
        inputDev.text(s);
      }
      if (msg.fromScanner && s) {
        ws.send(JSON.stringify({ t: 'toast', msg: `Digitato sul PC: ${s.slice(0, 40)}` }));
      }
    } else if (t === 'clip_sub') {
      clipSubs.add(ws);
      if (REAL_HOST) await clip.syncFromHost();
      ws.send(JSON.stringify(clip.getPayload()));
    } else if (t === 'clip_unsub') {
      clipSubs.delete(ws);
    } else if (t === 'clip_clear') {
      await clip.clear();
    } else if (t === 'clip_push') {
      await clip.setText(String(msg.text || ''));
      ws.send(JSON.stringify({ t: 'toast', msg: 'Inviato agli appunti del PC' }));
    } else if (t === 'clip_paste') {
      const item = clip.get(String(msg.id ?? ''));
      if (!item) {
        ws.send(JSON.stringify({ t: 'toast', msg: 'Elemento non più disponibile' }));
        return;
      }
      const mode = String(msg.mode || 'paste');
      if (item.type === 'text') await clip.setText(item.text);
      else if (item.type === 'image' && item.imageBytes) clip.addImage(item.imageBytes, item.text, item.mime);

      if (REAL_HOST && !sys.tray.paused) {
        if (mode === 'paste') inputDev.combo('ctrl+v');
        else if (mode === 'terminal') inputDev.combo('ctrl+shift+v');
      }
      const reply =
        mode === 'copy'
          ? 'Copiato negli appunti del PC'
          : mode === 'terminal'
            ? 'Incollato nel terminale'
            : 'Incollato sul PC';
      ws.send(JSON.stringify({ t: 'toast', msg: reply }));
    } else if (t === 'media_sub') {
      mediaSubs.add(ws);
      if (REAL_HOST) await media.refreshHost();
      ws.send(JSON.stringify({ t: 'media', ...media.getState() }));
    } else if (t === 'media_unsub') {
      mediaSubs.delete(ws);
    } else if (t === 'media_cmd') {
      try {
        const st = await media.command(msg);
        if (msg.cmd === 'audio_sink' && st.audioSink) {
          sys.activeSink = st.audioSink;
          broadcastSys();
        }
      } catch (err) {
        ws.send(JSON.stringify({ t: 'toast', msg: `Musica: ${(err as Error).message}`, bad: true }));
      }
    } else if (t === 'sys_sub') {
      if (REAL_HOST) {
        cachedRunningAppIds = await catalog.detectRunningAppIdsAsync();
        await sys.refreshHostState();
      }
      ws.send(JSON.stringify({ t: 'sys', ...getSysPayload() }));
    } else if (t === 'sys_cmd') {
      await handleSysCmd(ws, msg);
    } else if (t === 'desktop_switch') {
      const idx = await sys.switchDesktop(msg.dir === 'prev' ? 'prev' : 'next');
      broadcastSys();
      ws.send(JSON.stringify({ t: 'toast', msg: `Desktop ${idx}` }));
    } else if (t === 'remote_webcam_frame') {
      if (msg.frame) {
        avBridge.pushWebcamJpegDataUrl(String(msg.frame));
        sys.remoteDevices.webcamFrames += 1;
        sys.remoteDevices.webcamLastAt = Date.now();
        if (sys.remoteDevices.webcamFrames % 10 === 1) broadcastSys();
      }
    } else if (t === 'remote_mic_pcm') {
      if (msg.pcm) avBridge.pushMicPcmBase64(String(msg.pcm));
      if (msg.level !== undefined) {
        sys.remoteDevices.micLevel = Math.max(0, Math.min(100, Number(msg.level) || 0));
      }
    } else if (t === 'tv_cmd') {
      const profile = String(msg.profile || sys.tvContext.active || 'youtube').toLowerCase() as 'youtube' | 'netflix' | 'vlc';
      const key = String(msg.key || '');
      if (REAL_HOST && sys.tvContext.available.length === 0) {
        ws.send(JSON.stringify({ t: 'toast', msg: 'Apri YouTube, Netflix o VLC sul PC per usare il telecomando', bad: true }));
        return;
      }
      if (REAL_HOST && !sys.tray.paused) {
        await dispatchTvCommand(profile, key);
      }
      ws.send(JSON.stringify({ t: 'toast', msg: `${profile.toUpperCase()}: ${key}` }));
    }
  });

  ws.on('close', () => {
    allClients.delete(ws);
    clipSubs.delete(ws);
    mediaSubs.delete(ws);
    if (allClients.size === 0) {
      inputDev.releaseAll();
    }
  });
});

let sysPollTimer: NodeJS.Timeout | null = null;

async function startServer() {
  await inputDev.start();
  await sys.start();
  await pdfStore.ensureReady().catch((err) => {
    console.error('[pdf] errore inizializzazione:', err);
  });

  clip.start();
  media.start();

  if (REAL_HOST) {
    cachedRunningAppIds = await catalog.detectRunningAppIdsAsync();
    await sys.refreshHostState();
    sysPollTimer = setInterval(() => {
      if (allClients.size > 0) {
        Promise.all([catalog.detectRunningAppIdsAsync(), sys.refreshHostState()])
          .then(([ids]) => {
            cachedRunningAppIds = ids;
            broadcastSys();
          })
          .catch(() => {});
      }
    }, 5000);
  }

  server.listen(PORT, '0.0.0.0', async () => {
    if (!REAL_HOST) {
      console.log(`DeskDeck server listening on http://0.0.0.0:${PORT} (modalità anteprima/demo, PIN: ${pairing.pin})`);
      return;
    }

    const proto = sys.httpsActive ? 'https' : 'http';
    const lanIp = getLanIp();
    const pairUrl = `${proto}://${lanIp}:${PORT}/?pin=${pairing.pin}`;
    console.log('');
    console.log(`=== DeskDeck avviato su ${sys.settings.hostName} ===`);
    console.log(`Indirizzo locale : ${proto}://${lanIp}:${PORT}`);
    if (!sys.httpsActive) {
      console.log(`Nota HTTPS       : usa ./run.sh --https per Webcam/Microfono/Air Mouse su Android`);
    }
    console.log(`PIN abbinamento  : ${pairing.pin}`);
    console.log(`Config salvata   : ${config.file}`);
    console.log('');

    try {
      const qrAscii = await QRCode.toString(pairUrl, {
        type: 'terminal',
        small: true,
        color: LIGHT_QR ? { dark: '#ffffff', light: '#000000' } : { dark: '#000000', light: '#ffffff' },
      });
      console.log(qrAscii);
    } catch {
      console.log(`Apri dal telefono: ${pairUrl}`);
    }

    const notifyBin = whichCmd('notify-send');
    if (notifyBin) {
      runCmd(notifyBin, ['DeskDeck attivo', `Indirizzo: ${proto}://${lanIp}:${PORT}\nPIN: ${pairing.pin}`], 1500).catch(() => {});
    }
  });
}

function shutdown() {
  if (sysPollTimer) clearInterval(sysPollTimer);
  clip.stop();
  media.stop();
  inputDev.stop();
  overlay.stop();
  avBridge.stopAll().catch(() => {});
  sys.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startServer().catch((err) => {
  console.error('[DeskDeck] errore fatale avvio:', err);
  process.exit(1);
});
