import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { AppEntry } from './apps.js';
import { parseExecTokens } from './apps.js';
import { isRealHost, runCmd, whichCmd } from './linuxEnv.js';

export interface KwinWindowInfo {
  id: string;
  resourceClass: string;
  resourceName: string;
  desktopFileName: string;
  title: string;
  desktop: number;
  monitorId: string;
  minimized: boolean;
  focused: boolean;
}

export interface KwinDesktopState {
  currentDesktop: number;
  desktopCount: number;
  overview?: boolean;
  showDesktop: boolean;
  windows: KwinWindowInfo[];
}

export interface PresentationContext {
  detected: boolean;
  appName: string | null;
  windowId: string | null;
  focused: boolean;
}

export type TvProfile = 'vlc' | 'youtube' | 'netflix';

export interface TvContext {
  available: TvProfile[];
  active: TvProfile | null;
  windowIds: Partial<Record<TvProfile, string>>;
  titles: Partial<Record<TvProfile, string>>;
}

export interface ParsedKscreenMonitor {
  id: string;
  name: string;
  width: number;
  height: number;
  primary: boolean;
  enabled: boolean;
  connected: boolean;
  x: number;
  y: number;
}

export function parseKscreenJson(stdout: string): {
  connected: ParsedKscreenMonitor[];
  enabled: ParsedKscreenMonitor[];
  displayMode: 'primary' | 'extend' | 'duplicate' | 'secondary';
} {
  const empty = { connected: [], enabled: [], displayMode: 'extend' as const };
  if (!stdout || !stdout.trim()) return empty;
  try {
    const parsed = JSON.parse(stdout) as { outputs?: Array<Record<string, unknown>> };
    const connectedRaw = (parsed.outputs || []).filter((o) => Boolean(o.connected));
    const connected: ParsedKscreenMonitor[] = [];
    for (const o of connectedRaw) {
      const modeId = String(o.currentModeId || '');
      const modes = Array.isArray(o.modes) ? (o.modes as Array<Record<string, unknown>>) : [];
      const curMode =
        modes.find((m) => String(m.id) === modeId) ||
        modes.find((m) => Boolean(m.preferred)) ||
        modes[0];
      const size = (curMode?.size || {}) as { width?: number; height?: number };
      const pos = (o.pos || {}) as { x?: number; y?: number };
      connected.push({
        id: String(o.name || o.id),
        name: String(o.name || `Monitor ${connected.length + 1}`),
        width: Number(size.width) || 1920,
        height: Number(size.height) || 1080,
        primary: Number(o.priority) === 1 || (connected.length === 0 && Boolean(o.enabled)),
        enabled: Boolean(o.enabled),
        connected: true,
        x: Number(pos.x) || 0,
        y: Number(pos.y) || 0,
      });
    }
    const enabled = connected.filter((m) => m.enabled);
    let displayMode: 'primary' | 'extend' | 'duplicate' | 'secondary' = 'extend';
    if (connected.length >= 2) {
      if (enabled.length === 1) {
        displayMode = /edp|lvds|dsi/i.test(enabled[0].name) || enabled[0].id === connected[0].id ? 'primary' : 'secondary';
      } else if (enabled.length >= 2 && enabled[0].x === enabled[1].x && enabled[0].y === enabled[1].y) {
        displayMode = 'duplicate';
      } else {
        displayMode = 'extend';
      }
    }
    return { connected, enabled, displayMode };
  } catch {
    return empty;
  }
}

export function matchWindowsForApp(app: AppEntry, windows: KwinWindowInfo[]): KwinWindowInfo[] {
  if (app.kind !== 'app' || !windows.length) return [];

  const appIdLow = app.id.toLowerCase();
  const shortId = (appIdLow.split('.').pop() || appIdLow).replace(/-esr$/i, '');
  const wmLow = (app.wmClass || '').toLowerCase();
  const tokens = app.execCmd ? parseExecTokens(app.execCmd) : [];
  const exeBase = tokens[0] ? path.basename(tokens[0]).toLowerCase() : '';
  const exeClean = exeBase && exeBase !== 'flatpak' && exeBase !== 'env' ? exeBase.replace(/-esr$/i, '') : '';
  const nameLow = app.name.toLowerCase();

  return windows.filter((w) => {
    const df = (w.desktopFileName || '').toLowerCase();
    const rc = (w.resourceClass || '').toLowerCase();
    const rn = (w.resourceName || '').toLowerCase();
    const title = (w.title || '').toLowerCase();

    if (df && (df === appIdLow || df === shortId || df.replace(/-esr$/i, '') === shortId)) return true;
    if (wmLow && (rc === wmLow || df === wmLow || rc.includes(wmLow))) return true;
    if (rc && (rc === appIdLow || rc === shortId || (exeClean && (rc === exeClean || rc.includes(exeClean))))) return true;
    if (exeClean && exeClean.length >= 3 && (df.includes(exeClean) || rn === exeClean)) return true;
    if (nameLow.length >= 4 && title.endsWith(`— ${nameLow}`)) return true;
    if (nameLow.length >= 4 && title.endsWith(`- ${nameLow}`)) return true;
    return false;
  });
}

const BROWSER_RE = /(firefox|chrome|chromium|brave|zen|vivaldi|opera|edge|epiphany|librewolf)/i;

export function detectPresentationContext(windows: KwinWindowInfo[]): PresentationContext {
  const scored: Array<{ win: KwinWindowInfo; appName: string; score: number }> = [];

  for (const w of windows) {
    const cls = `${w.desktopFileName} ${w.resourceClass} ${w.resourceName}`.toLowerCase();
    const title = (w.title || '').trim();
    const titleLow = title.toLowerCase();

    let appName: string | null = null;
    let baseScore = 0;

    if (cls.includes('impress') || (cls.includes('soffice') && /impress|\.odp|\.pptx?/i.test(titleLow))) {
      appName = 'LibreOffice Impress';
      baseScore = 100;
    } else if (/canva/.test(titleLow)) {
      appName = 'Canva (Browser)';
      baseScore = 95;
    } else if (/google slides|presentazioni google|google presentazioni/.test(titleLow)) {
      appName = 'Google Slides';
      baseScore = 95;
    } else if (/(powerpoint|pitch\.com|prezi|genially|slides\.com|reveal\.js|slide deck)/.test(titleLow)) {
      appName = title.split(/[—|-]/)[0].trim() || 'Presentazione Web';
      baseScore = 90;
    } else if ((cls.includes('okular') || cls.includes('evince') || cls.includes('pdfpc') || cls.includes('impressive')) && /presenta|slide|\.pdf|\.odp/i.test(titleLow)) {
      appName = cls.includes('okular') ? 'Okular' : 'Visualizzatore PDF';
      baseScore = 80;
    } else if (BROWSER_RE.test(cls) && /\bpresentazione\b|\bslides\b/i.test(titleLow)) {
      appName = 'Presentazione Web';
      baseScore = 70;
    }

    if (appName) {
      scored.push({ win: w, appName, score: baseScore + (w.focused ? 50 : 0) });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top) {
    return { detected: false, appName: null, windowId: null, focused: false };
  }
  return {
    detected: true,
    appName: top.appName,
    windowId: top.win.id,
    focused: top.win.focused,
  };
}

export function detectTvContext(
  windows: KwinWindowInfo[],
  mprisPlayers: Array<{ id: string; name: string; status: string; title?: string }>
): TvContext {
  const availableSet = new Set<TvProfile>();
  const windowIds: Partial<Record<TvProfile, string>> = {};
  const titles: Partial<Record<TvProfile, string>> = {};
  let active: TvProfile | null = null;

  for (const p of mprisPlayers) {
    const hay = `${p.id} ${p.name}`.toLowerCase();
    if (hay.includes('vlc')) {
      availableSet.add('vlc');
      titles.vlc = p.title || p.name;
      if (p.status === 'Playing' && !active) active = 'vlc';
    }
  }

  for (const w of windows) {
    const cls = `${w.desktopFileName} ${w.resourceClass}`.toLowerCase();
    const tLow = (w.title || '').toLowerCase();

    if (cls.includes('vlc')) {
      availableSet.add('vlc');
      if (!windowIds.vlc) windowIds.vlc = w.id;
      if (!titles.vlc) titles.vlc = w.title;
      if (w.focused) active = 'vlc';
    }
    if (tLow.includes('youtube') && !tLow.includes('youtube music')) {
      availableSet.add('youtube');
      if (!windowIds.youtube || w.focused) windowIds.youtube = w.id;
      if (!titles.youtube || w.focused) titles.youtube = w.title;
      if (w.focused) active = 'youtube';
    }
    if (tLow.includes('netflix')) {
      availableSet.add('netflix');
      if (!windowIds.netflix || w.focused) windowIds.netflix = w.id;
      if (!titles.netflix || w.focused) titles.netflix = w.title;
      if (w.focused) active = 'netflix';
    }
  }

  const order: TvProfile[] = ['youtube', 'netflix', 'vlc'];
  const available = order.filter((p) => availableSet.has(p));
  if (!active && available.length) active = available[0];
  return { available, active, windowIds, titles };
}

function findQdbus(): string | null {
  for (const bin of ['qdbus6', 'qdbus']) {
    const p = whichCmd(bin);
    if (p) return p;
  }
  return fs.existsSync('/usr/lib/qt6/bin/qdbus') ? '/usr/lib/qt6/bin/qdbus' : null;
}

export class KwinController {
  public ready = false;
  public error: string | null = null;
  private bridge: ChildProcessWithoutNullStreams | null = null;
  private pendingQueries: Array<(data: KwinDesktopState | null) => void> = [];
  private dndAckResolver: ((res: { ok: boolean; on: boolean; error?: string }) => void) | null = null;
  private readonly realMode: boolean;
  private readonly qdbusBin: string | null;
  private readonly hasBusctl: boolean;
  private tmpDir: string;

  constructor(realMode = isRealHost()) {
    this.realMode = realMode;
    this.qdbusBin = realMode ? findQdbus() : null;
    this.hasBusctl = realMode ? Boolean(whichCmd('busctl')) : false;
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskdeck-kwin-'));
  }

  start(): Promise<void> {
    if (!this.realMode) return Promise.resolve();

    const scriptPath = path.resolve(process.cwd(), 'scripts', 'plasma_bridge.py');
    const pyBin = whichCmd('python3');
    if (!fs.existsSync(scriptPath) || !pyBin) {
      this.ready = false;
      this.error = 'Helper plasma_bridge.py non disponibile';
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const child = spawn(pyBin, [scriptPath], {
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.bridge = child;

      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        try {
          const msg = JSON.parse(line);
          if ('ready' in msg && !settled) {
            this.ready = Boolean(msg.ready);
            this.error = msg.error ? String(msg.error) : null;
            if (this.ready) console.log(`[kwin] bridge D-Bus Plasma attivo (${msg.backend})`);
            else console.warn(`[kwin] ${this.error}`);
            done();
            return;
          }
          if (msg.t === 'report' && typeof msg.data === 'string') {
            let parsed: KwinDesktopState | null = null;
            try {
              parsed = JSON.parse(msg.data) as KwinDesktopState;
            } catch {
              parsed = null;
            }
            const waiters = this.pendingQueries.splice(0, this.pendingQueries.length);
            for (const fn of waiters) fn(parsed);
          } else if (msg.t === 'dnd_ack' && this.dndAckResolver) {
            const r = this.dndAckResolver;
            this.dndAckResolver = null;
            r({ ok: Boolean(msg.ok), on: Boolean(msg.on), error: msg.error });
          }
        } catch {
          // ignore malformed line
        }
      });

      child.on('exit', () => {
        if (this.bridge === child) this.bridge = null;
        this.ready = false;
        const waiters = this.pendingQueries.splice(0, this.pendingQueries.length);
        for (const fn of waiters) fn(null);
        done();
      });

      setTimeout(() => {
        if (!settled) done();
      }, 1800);
    });
  }

  stop(): void {
    if (this.bridge) {
      try {
        this.bridge.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.bridge = null;
    }
    try {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  async setDndInhibit(on: boolean): Promise<boolean> {
    if (!this.realMode || !this.bridge || !this.bridge.stdin.writable) return false;
    return new Promise((resolve) => {
      this.dndAckResolver = (res) => resolve(res.ok);
      try {
        this.bridge!.stdin.write(JSON.stringify({ cmd: 'dnd', on }) + '\n');
      } catch {
        this.dndAckResolver = null;
        resolve(false);
      }
      setTimeout(() => {
        if (this.dndAckResolver) {
          this.dndAckResolver = null;
          resolve(false);
        }
      }, 1500);
    });
  }

  private async runKwinScript(jsCode: string, pluginName: string): Promise<boolean> {
    if (!this.realMode || (!this.qdbusBin && !this.hasBusctl)) return false;
    const scriptFile = path.join(this.tmpDir, `${pluginName}.js`);
    fs.writeFileSync(scriptFile, jsCode, 'utf8');

    try {
      // Unload previous instance with same plugin name if left over
      if (this.hasBusctl) {
        await runCmd('busctl', ['--user', 'call', 'org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting', 'unloadScript', 's', pluginName], 700).catch(() => {});
        const loadRes = await runCmd('busctl', ['--user', '--json=short', 'call', 'org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting', 'loadScript', 'ss', scriptFile, pluginName], 1000);
        if (loadRes.code !== 0) return false;
        let scriptId = -1;
        try {
          const parsed = JSON.parse(loadRes.stdout);
          const rawData = Array.isArray(parsed.data) ? parsed.data[0] : parsed.data;
          scriptId = Number(rawData);
        } catch {
          return false;
        }
        if (!Number.isFinite(scriptId) || scriptId < 0) return false;
        const scriptPath = `/Scripting/Script${scriptId}`;
        await runCmd('busctl', ['--user', 'call', 'org.kde.KWin', scriptPath, 'org.kde.kwin.Script', 'run'], 1000);
        await runCmd('busctl', ['--user', 'call', 'org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting', 'unloadScript', 's', pluginName], 700).catch(() => {});
        return true;
      }

      if (this.qdbusBin) {
        await runCmd(this.qdbusBin, ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.unloadScript', pluginName], 700).catch(() => {});
        const loadRes = await runCmd(this.qdbusBin, ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.loadScript', scriptFile, pluginName], 1000);
        const scriptId = parseInt(loadRes.stdout.trim(), 10);
        if (loadRes.code !== 0 || !Number.isFinite(scriptId) || scriptId < 0) return false;
        const scriptPath = `/Scripting/Script${scriptId}`;
        await runCmd(this.qdbusBin, ['org.kde.KWin', scriptPath, 'org.kde.kwin.Script.run'], 1000);
        await runCmd(this.qdbusBin, ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.unloadScript', pluginName], 700).catch(() => {});
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  async queryState(): Promise<KwinDesktopState | null> {
    if (!this.realMode || !this.ready) return null;

    const js = `
(function() {
  var list = typeof workspace.windowList === 'function' ? workspace.windowList() : (workspace.clientList ? workspace.clientList() : []);
  var ds = workspace.desktops || [];
  var curD = workspace.currentDesktop;
  var curIdx = 1;
  var dMap = {};
  for (var i = 0; i < ds.length; i++) {
    dMap[String(ds[i].id || i)] = i + 1;
    if (curD && (ds[i] === curD || (ds[i].id && ds[i].id === curD.id))) curIdx = i + 1;
  }
  var act = workspace.activeWindow;
  var wins = [];
  for (var j = 0; j < list.length; j++) {
    var w = list[j];
    if (!w) continue;
    var rc = String(w.resourceClass || '');
    if (rc === 'plasmashell' || rc === 'krunner' || rc === 'ksmserver-logout-greeter') continue;
    if (w.skipTaskbar && !w.normalWindow) continue;
    if (!w.caption && !rc) continue;
    var wDesk = 1;
    if (w.desktops && w.desktops.length > 0) {
      var dObj = w.desktops[0];
      if (dObj.x11DesktopNumber && dObj.x11DesktopNumber >= 1) wDesk = dObj.x11DesktopNumber;
      else if (dObj.id && dMap[String(dObj.id)]) wDesk = dMap[String(dObj.id)];
    } else if (typeof w.desktop === 'number' && w.desktop > 0) {
      wDesk = w.desktop;
    }
    var mon = w.output ? String(w.output.name || 'mon-1') : 'mon-1';
    wins.push({
      id: String(w.internalId || ''),
      resourceClass: rc,
      resourceName: String(w.resourceName || ''),
      desktopFileName: String(w.desktopFileName || ''),
      title: String(w.caption || rc || ''),
      desktop: wDesk,
      monitorId: mon,
      minimized: Boolean(w.minimized),
      focused: Boolean(act && (w === act || String(w.internalId) === String(act.internalId)))
    });
  }
  callDBus('io.github.deskdeck.Bridge', '/Bridge', 'io.github.deskdeck.Bridge', 'Report', JSON.stringify({
    currentDesktop: curIdx,
    desktopCount: Math.max(1, ds.length || 4),
    showDesktop: Boolean(workspace.showingDesktop),
    windows: wins
  }));
})();
`;

    return new Promise<KwinDesktopState | null>((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve(null);
        }
      }, 1400);

      this.pendingQueries.push((data) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(data);
        }
      });

      this.runKwinScript(js, 'deskdeck_query').then((ok) => {
        if (!ok && !done) {
          done = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
    });
  }

  async focusWindow(wid: string): Promise<boolean> {
    const safeWid = JSON.stringify(wid);
    const js = `
(function() {
  var list = typeof workspace.windowList === 'function' ? workspace.windowList() : [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    if (String(w.internalId) === ${safeWid}) {
      if (w.minimized) w.minimized = false;
      if (w.desktops && w.desktops.length > 0 && !w.onAllDesktops) {
        workspace.currentDesktop = w.desktops[0];
      }
      workspace.activeWindow = w;
      break;
    }
  }
})();
`;
    return this.runKwinScript(js, 'deskdeck_focus');
  }

  async minimizeWindow(wid: string): Promise<boolean> {
    const safeWid = JSON.stringify(wid);
    const js = `
(function() {
  var list = typeof workspace.windowList === 'function' ? workspace.windowList() : [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    if (String(w.internalId) === ${safeWid}) {
      w.minimized = !w.minimized;
      break;
    }
  }
})();
`;
    return this.runKwinScript(js, 'deskdeck_min');
  }

  async closeWindow(wid: string): Promise<boolean> {
    const safeWid = JSON.stringify(wid);
    const js = `
(function() {
  var list = typeof workspace.windowList === 'function' ? workspace.windowList() : [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    if (String(w.internalId) === ${safeWid}) {
      w.closeWindow();
      break;
    }
  }
})();
`;
    return this.runKwinScript(js, 'deskdeck_close');
  }

  async closeAllWindows(): Promise<boolean> {
    const js = `
(function() {
  var list = typeof workspace.windowList === 'function' ? workspace.windowList() : [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    var rc = String(w.resourceClass || '');
    if (!w || rc === 'plasmashell' || rc === 'krunner' || w.skipTaskbar) continue;
    w.closeWindow();
  }
})();
`;
    return this.runKwinScript(js, 'deskdeck_close_all');
  }

  async moveWindowToDesktop(wid: string, desktopIndex1Based: number): Promise<boolean> {
    const safeWid = JSON.stringify(wid);
    const idx0 = Math.max(0, Math.round(desktopIndex1Based) - 1);
    const js = `
(function() {
  var ds = workspace.desktops || [];
  if (${idx0} >= ds.length) return;
  var list = typeof workspace.windowList === 'function' ? workspace.windowList() : [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    if (String(w.internalId) === ${safeWid}) {
      w.desktops = [ds[${idx0}]];
      break;
    }
  }
})();
`;
    return this.runKwinScript(js, 'deskdeck_move_desk');
  }

  async switchDesktop(dirOrIndex: 'prev' | 'next' | number): Promise<boolean> {
    let js = '';
    if (typeof dirOrIndex === 'number') {
      const idx0 = Math.max(0, Math.round(dirOrIndex) - 1);
      js = `
(function() {
  var ds = workspace.desktops || [];
  if (${idx0} < ds.length) workspace.currentDesktop = ds[${idx0}];
})();
`;
      const ok = await this.runKwinScript(js, 'deskdeck_switch_desk');
      if (!ok) await this.invokeShortcut(`Switch to Desktop ${Math.max(1, Math.round(dirOrIndex))}`);
      return true;
    }
    const delta = dirOrIndex === 'prev' ? -1 : 1;
    js = `
(function() {
  var ds = workspace.desktops || [];
  if (ds.length < 2) return;
  var cur = workspace.currentDesktop;
  var idx = 0;
  for (var i = 0; i < ds.length; i++) {
    if (ds[i] === cur || (ds[i].id && cur && ds[i].id === cur.id)) { idx = i; break; }
  }
  workspace.currentDesktop = ds[(idx + (${delta}) + ds.length) % ds.length];
})();
`;
    const ok = await this.runKwinScript(js, 'deskdeck_switch_desk');
    if (!ok) {
      await this.invokeShortcut(
        dirOrIndex === 'prev' ? 'Switch One Desktop to the Left' : 'Switch One Desktop to the Right'
      );
    }
    return true;
  }

  async toggleShowDesktop(): Promise<boolean> {
    const ok = await this.invokeShortcut('Show Desktop');
    if (ok) return true;
    return this.runKwinScript('workspace.showingDesktop = !workspace.showingDesktop;', 'deskdeck_showdesk');
  }

  async toggleOverview(): Promise<boolean> {
    return this.invokeShortcut('Overview');
  }

  async invokeShortcut(name: string): Promise<boolean> {
    if (!this.realMode) return false;
    if (this.hasBusctl) {
      const res = await runCmd(
        'busctl',
        ['--user', 'call', 'org.kde.kglobalaccel', '/component/kwin', 'org.kde.kglobalaccel.Component', 'invokeShortcut', 's', name],
        900
      );
      if (res.code === 0) return true;
    }
    if (this.qdbusBin) {
      const res = await runCmd(
        this.qdbusBin,
        ['org.kde.kglobalaccel', '/component/kwin', 'org.kde.kglobalaccel.Component.invokeShortcut', name],
        900
      );
      if (res.code === 0) return true;
    }
    return false;
  }
}
