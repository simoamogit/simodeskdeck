import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KwinController,
  detectPresentationContext,
  detectTvContext,
  parseKscreenJson,
  type KwinWindowInfo,
  type PresentationContext,
  type TvContext,
} from './kwin.js';
import { isRealHost, runCmd, spawnDetachedWithLog, whichCmd } from './linuxEnv.js';

export type PowerProfile = 'power-saver' | 'balanced' | 'performance';
export type DisplayMode = 'primary' | 'extend' | 'duplicate' | 'secondary';
export type AudioSinkId = 'headphones' | 'speakers' | 'hdmi';

export interface MonitorInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  primary: boolean;
  enabled?: boolean;
  x?: number;
  y?: number;
  brightness: number;
  brightnessSource?: 'backlight' | 'kde' | 'ddc' | 'none';
}

export interface WindowItem {
  id: string;
  appId: string;
  title: string;
  desktop: number;
  monitorId: string;
  minimized: boolean;
  focused: boolean;
}

export interface NetworkDevice {
  id: string;
  name: string;
  connected: boolean;
  detail?: string;
}

export interface PrinterInfo {
  id: string;
  name: string;
  status: 'Pronta' | 'In stampa' | 'In pausa';
  default: boolean;
}

export interface PrintJob {
  id: string;
  printerId: string;
  document: string;
  pages: number;
  status: 'In coda' | 'In stampa' | 'Completato';
}

export interface DeskDeckSettings {
  hostName: string;
  port: number;
  pdfRoots: string;
  pdfApp: string;
  keyboardLayout: string;
  wizardDone: boolean;
  https?: boolean;
}

const ENV_C = { LANG: 'C', LC_ALL: 'C' };

function findQdbus(): string | null {
  for (const bin of ['qdbus6', 'qdbus']) {
    const p = whichCmd(bin);
    if (p) return p;
  }
  return fs.existsSync('/usr/lib/qt6/bin/qdbus') ? '/usr/lib/qt6/bin/qdbus' : null;
}

function parseBusctlStrictBool(rawJson: string): boolean | null {
  try {
    const parsed = JSON.parse(rawJson) as { data?: unknown };
    let val = parsed && 'data' in parsed ? parsed.data : parsed;
    if (Array.isArray(val) && val.length === 1) val = val[0];
    if (typeof val === 'boolean') return val;
    if (val === 'true') return true;
    if (val === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

export function parseKdeColorScheme(iniText: string): 'light' | 'dark' {
  let section = '';
  let colorScheme = '';
  let lookAndFeel = '';
  for (const rawLine of iniText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim();
      continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (section === 'General' && k === 'ColorScheme') colorScheme = v;
    if (section === 'KDE' && k === 'LookAndFeelPackage') lookAndFeel = v;
  }
  const target = colorScheme || lookAndFeel;
  if (!target) return 'dark';
  return /light|chiaro/i.test(target) ? 'light' : 'dark';
}

export class SystemState {
  public micMuted = false;
  public dnd = false;
  public vpn = false;
  public nightLight = false;
  public pcTheme: 'dark' | 'light' = 'dark';
  public brightness = 80;
  public powerProfile: PowerProfile = 'balanced';
  public displayMode: DisplayMode = 'extend';
  public httpsActive = false;

  public monitors: MonitorInfo[] = [];

  public desktopCount = 4;
  public currentDesktop = 1;
  public overview = false;
  public showDesktop = false;

  public windows: WindowItem[] = [];
  public kwinWindows: KwinWindowInfo[] = [];
  private winSeq = 5;

  public wifiEnabled = true;
  public wifiNetworks: NetworkDevice[] = [];
  public vpnProfiles: NetworkDevice[] = [];
  public bluetoothEnabled = true;
  public bluetoothDevices: NetworkDevice[] = [];

  public audioSinks: Array<{ id: AudioSinkId; name: string }> = [
    { id: 'headphones', name: 'Cuffie' },
    { id: 'speakers', name: 'Casse PC' },
    { id: 'hdmi', name: 'HDMI / TV' },
  ];
  public activeSink: AudioSinkId = 'headphones';

  public printers: PrinterInfo[] = [];
  public printJobs: PrintJob[] = [];
  private jobSeq = 103;

  public presentation: PresentationContext & {
    active: boolean;
    blackScreen: boolean;
    slide: number;
    laserActive: boolean;
    laserX: number;
    laserY: number;
    overlayReady: boolean;
    overlayError: string | null;
  } = {
    detected: false,
    appName: null,
    windowId: null,
    focused: false,
    active: false,
    blackScreen: false,
    slide: 1,
    laserActive: false,
    laserX: 0.5,
    laserY: 0.5,
    overlayReady: false,
    overlayError: null,
  };

  public tvContext: TvContext = {
    available: [],
    active: null,
    windowIds: {},
    titles: {},
  };

  public tray = {
    paused: false,
    lastEvent: 'DeskDeck pronto',
  };

  public remoteDevices = {
    webcamActive: false,
    webcamFrames: 0,
    webcamLastAt: 0,
    webcamDevice: null as string | null,
    webcamNote: null as string | null,
    micActive: false,
    micLevel: 0,
    micNote: null as string | null,
  };

  public settings: DeskDeckSettings;
  public readonly realMode: boolean;
  public readonly kwin: KwinController;

  private qdbusBin: string | null = null;
  private hasBusctl = false;
  private hasNmcli = false;
  private hasBt = false;
  private hasWpctl = false;
  private hasPactl = false;
  private hasBright = false;
  private hasDdcutil = false;
  private hasPowerProf = false;
  private hasKscreen = false;
  private hasKdotool = false;
  private hasWmctrl = false;
  private hasLpstat = false;
  private refreshing = false;
  private dndLeaseActive = false;
  private ddcDisplayNumbers = new Map<string, number>(); // monitorId -> ddcutil --display N
  private kdeDisplayPaths = new Map<string, string>(); // monitorName/id -> /org/kde/ScreenBrightness/displayN
  private lastMprisPlayers: Array<{ id: string; name: string; status: string; title?: string }> = [];

  constructor(hostName: string, port: number, realMode = isRealHost()) {
    this.realMode = realMode;
    this.kwin = new KwinController(realMode);
    this.settings = {
      hostName,
      port,
      pdfRoots: '',
      pdfApp: 'auto',
      keyboardLayout: 'it',
      wizardDone: false,
      https: false,
    };

    if (!this.realMode) {
      this.monitors = [
        { id: 'mon-1', name: 'eDP-1 (Principale)', width: 1920, height: 1080, primary: true, enabled: true, brightness: 80, brightnessSource: 'backlight' },
        { id: 'mon-2', name: 'HDMI-A-1 (Esterno)', width: 2560, height: 1440, primary: false, enabled: true, brightness: 70, brightnessSource: 'ddc' },
      ];
      this.kwinWindows = [
        { id: 'win-1', resourceClass: 'firefox', resourceName: 'firefox', desktopFileName: 'firefox-esr', title: 'Canva - Presentazione Progetto — Mozilla Firefox', desktop: 1, monitorId: 'mon-1', minimized: false, focused: true },
        { id: 'win-2', resourceClass: 'code', resourceName: 'code', desktopFileName: 'code', title: 'Visual Studio Code — simodeskdeck', desktop: 1, monitorId: 'mon-2', minimized: false, focused: false },
        { id: 'win-3', resourceClass: 'spotify', resourceName: 'spotify', desktopFileName: 'spotify', title: 'Spotify Premium', desktop: 2, monitorId: 'mon-1', minimized: false, focused: false },
        { id: 'win-4', resourceClass: 'firefox', resourceName: 'firefox', desktopFileName: 'firefox-esr', title: 'YouTube — Concerto Live 4K — Mozilla Firefox', desktop: 1, monitorId: 'mon-1', minimized: false, focused: false },
        { id: 'win-5', resourceClass: 'konsole', resourceName: 'konsole', desktopFileName: 'org.kde.konsole', title: 'Konsole — bash', desktop: 1, monitorId: 'mon-1', minimized: true, focused: false },
      ];
      this.windows = this.kwinWindows.map((w) => ({
        id: w.id,
        appId: w.desktopFileName.replace(/-esr$/i, '').replace(/^org\.kde\./, ''),
        title: w.title,
        desktop: w.desktop,
        monitorId: w.monitorId,
        minimized: w.minimized,
        focused: w.focused,
      }));
      this.presentation = {
        ...this.presentation,
        ...detectPresentationContext(this.kwinWindows),
        overlayReady: true,
      };
      this.tvContext = detectTvContext(this.kwinWindows, [
        { id: 'org.mpris.MediaPlayer2.spotify', name: 'Spotify', status: 'Paused' },
      ]);
      this.wifiNetworks = [
        { id: 'wifi-1', name: 'Casa_Fibra_5G', connected: true, detail: 'Segnale ottimo' },
        { id: 'wifi-2', name: 'Studio_Ufficio', connected: false, detail: 'Salvata' },
        { id: 'wifi-3', name: 'Hotspot_Telefono', connected: false, detail: 'Disponibile' },
      ];
      this.vpnProfiles = [
        { id: 'vpn-1', name: 'WireGuard Milano', connected: false, detail: 'EU-IT-1' },
        { id: 'vpn-2', name: 'Ufficio Aziendale', connected: false, detail: 'OpenVPN' },
      ];
      this.bluetoothDevices = [
        { id: 'bt-1', name: 'Sony WH-1000XM5', connected: true, detail: 'Batteria 85%' },
        { id: 'bt-2', name: 'Keychron K2 Pro', connected: true, detail: 'Tastiera' },
        { id: 'bt-3', name: 'Cassa JBL Flip', connected: false, detail: 'Associata' },
      ];
      this.printers = [
        { id: 'prt-1', name: 'HP LaserJet Pro M404', status: 'In stampa', default: true },
        { id: 'prt-2', name: 'Epson EcoTank ET-2850', status: 'Pronta', default: false },
      ];
      this.printJobs = [
        { id: 'job-101', printerId: 'prt-1', document: 'Contratto_Servizi_2026.pdf', pages: 3, status: 'In stampa' },
        { id: 'job-102', printerId: 'prt-1', document: 'Fattura_042_2026.pdf', pages: 1, status: 'In coda' },
      ];
      return;
    }

    this.qdbusBin = findQdbus();
    this.hasBusctl = Boolean(whichCmd('busctl'));
    this.hasNmcli = Boolean(whichCmd('nmcli'));
    this.hasBt = Boolean(whichCmd('bluetoothctl'));
    this.hasWpctl = Boolean(whichCmd('wpctl'));
    this.hasPactl = Boolean(whichCmd('pactl'));
    this.hasBright = Boolean(whichCmd('brightnessctl'));
    this.hasDdcutil = Boolean(whichCmd('ddcutil'));
    this.hasPowerProf = Boolean(whichCmd('powerprofilesctl'));
    this.hasKscreen = Boolean(whichCmd('kscreen-doctor'));
    this.hasKdotool = Boolean(whichCmd('kdotool'));
    this.hasWmctrl = Boolean(whichCmd('wmctrl'));
    this.hasLpstat = Boolean(whichCmd('lpstat'));
  }

  async start(): Promise<void> {
    if (!this.realMode) return;
    await this.kwin.start();
    await this.refreshHostState();
  }

  stop(): void {
    this.kwin.stop();
  }

  updateMediaPlayers(players: Array<{ id: string; name: string; status: string; title?: string }>): void {
    this.lastMprisPlayers = players;
    this.tvContext = detectTvContext(this.kwinWindows, this.lastMprisPlayers);
  }

  async refreshHostState(): Promise<void> {
    if (!this.realMode || this.refreshing) return;
    this.refreshing = true;
    try {
      await this.refreshMonitors();
      await Promise.allSettled([
        this.refreshBrightness(),
        this.refreshMicMute(),
        this.refreshKdeStates(),
        this.refreshPowerProfile(),
        this.refreshDesktopsAndWindows(),
        this.refreshNetwork(),
        this.refreshBluetooth(),
        this.refreshPrinters(),
      ]);
    } finally {
      this.refreshing = false;
    }
  }

  private async readInternalBacklight(): Promise<number | null> {
    if (this.hasBright) {
      const res = await runCmd('brightnessctl', ['-m'], 1200, undefined, ENV_C);
      if (res.code === 0 && res.stdout) {
        const parts = res.stdout.trim().split(/\r?\n/)[0].split(',');
        const pct = parseInt((parts[3] || '').replace('%', ''), 10);
        if (Number.isFinite(pct)) return Math.max(5, Math.min(100, pct));
      }
    }
    try {
      const base = '/sys/class/backlight';
      if (fs.existsSync(base)) {
        const dirs = fs.readdirSync(base);
        if (dirs.length) {
          const cur = parseInt(fs.readFileSync(path.join(base, dirs[0], 'brightness'), 'utf8'), 10);
          const max = parseInt(fs.readFileSync(path.join(base, dirs[0], 'max_brightness'), 'utf8'), 10);
          if (max > 0 && Number.isFinite(cur)) {
            return Math.max(5, Math.min(100, Math.round((cur / max) * 100)));
          }
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  private async refreshBrightness(): Promise<void> {
    const internalPct = await this.readInternalBacklight();
    if (internalPct !== null) {
      this.brightness = internalPct;
    }

    // Try KDE 6 ScreenBrightness DBus service first (covers internal & PowerDevil-known displays cleanly)
    this.kdeDisplayPaths.clear();
    const kdeBrMap = new Map<string, number>();
    if (this.hasBusctl) {
      const listRes = await runCmd(
        'busctl',
        ['--user', '--json=short', 'get-property', 'org.kde.ScreenBrightness', '/org/kde/ScreenBrightness', 'org.kde.ScreenBrightness', 'DisplaysDBusNames'],
        900,
        undefined,
        ENV_C
      );
      if (listRes.code === 0 && listRes.stdout) {
        try {
          const parsed = JSON.parse(listRes.stdout) as { data?: unknown };
          const arr = Array.isArray(parsed.data) ? (Array.isArray(parsed.data[0]) ? parsed.data[0] : parsed.data) : [];
          for (const rawDbusName of arr) {
            const dbusName = String(rawDbusName);
            const objPath = `/org/kde/ScreenBrightness/${dbusName}`;
            const [labelR, brR, maxR] = await Promise.all([
              runCmd('busctl', ['--user', '--json=short', 'get-property', 'org.kde.ScreenBrightness', objPath, 'org.kde.ScreenBrightness.Display', 'Label'], 700, undefined, ENV_C),
              runCmd('busctl', ['--user', '--json=short', 'get-property', 'org.kde.ScreenBrightness', objPath, 'org.kde.ScreenBrightness.Display', 'Brightness'], 700, undefined, ENV_C),
              runCmd('busctl', ['--user', '--json=short', 'get-property', 'org.kde.ScreenBrightness', objPath, 'org.kde.ScreenBrightness.Display', 'MaxBrightness'], 700, undefined, ENV_C),
            ]);
            if (brR.code === 0 && maxR.code === 0) {
              const bVal = Number(JSON.parse(brR.stdout).data);
              const mVal = Number(JSON.parse(maxR.stdout).data);
              if (mVal > 0 && Number.isFinite(bVal)) {
                const pct = Math.max(5, Math.min(100, Math.round((bVal / mVal) * 100)));
                const label = labelR.code === 0 ? String(JSON.parse(labelR.stdout).data || dbusName) : dbusName;
                this.kdeDisplayPaths.set(label, objPath);
                this.kdeDisplayPaths.set(dbusName, objPath);
                kdeBrMap.set(label.toLowerCase(), pct);
              }
            }
          }
        } catch {
          // ignore
        }
      }
    }

    // Apply brightness values onto connected monitors
    const externals = this.monitors.filter((m) => !/edp|lvds|dsi/i.test(m.name));
    if (externals.length && this.hasDdcutil && kdeBrMap.size === 0) {
      // Discover external displays cleanly once per missing entry
      if (this.ddcDisplayNumbers.size === 0) {
        const det = await runCmd('ddcutil', ['detect', '--brief'], 2500, undefined, ENV_C);
        if (det.code === 0 && det.stdout) {
          let idx = 0;
          for (const line of det.stdout.split(/\r?\n/)) {
            const m = line.match(/^Display\s+(\d+)/i);
            if (m && externals[idx]) {
              this.ddcDisplayNumbers.set(externals[idx].id, Number(m[1]));
              idx += 1;
            }
          }
        }
      }
    }

    for (let i = 0; i < this.monitors.length; i++) {
      const m = this.monitors[i];
      const isInternal = /edp|lvds|dsi/i.test(m.name) || (this.monitors.length === 1 && internalPct !== null);
      if (isInternal && internalPct !== null) {
        m.brightness = internalPct;
        m.brightnessSource = 'backlight';
        continue;
      }

      // Check KDE ScreenBrightness match
      let matchedKde: number | undefined;
      for (const [kLabel, pct] of kdeBrMap.entries()) {
        if (kLabel.includes(m.name.toLowerCase()) || (isInternal && /built-in|interno|laptop/i.test(kLabel))) {
          matchedKde = pct;
          break;
        }
      }
      if (matchedKde !== undefined) {
        m.brightness = matchedKde;
        m.brightnessSource = 'kde';
        continue;
      }

      const ddcNum = this.ddcDisplayNumbers.get(m.id);
      if (ddcNum && this.hasDdcutil) {
        const vcp = await runCmd('ddcutil', ['--display', String(ddcNum), 'getvcp', '10', '--brief'], 2200, undefined, ENV_C);
        const match = vcp.stdout.match(/VCP\s+10\s+C\s+(\d+)\s+(\d+)/i);
        if (match) {
          const cur = Number(match[1]);
          const max = Number(match[2]) || 100;
          m.brightness = Math.max(5, Math.min(100, Math.round((cur / max) * 100)));
          m.brightnessSource = 'ddc';
          continue;
        }
      }

      if (!Number.isFinite(m.brightness)) {
        m.brightness = this.brightness;
      }
      m.brightnessSource = m.brightnessSource || 'none';
    }

    if (this.monitors.length > 0) {
      const pri = this.monitors.find((m) => m.primary) || this.monitors[0];
      this.brightness = pri.brightness;
    }
  }

  private async refreshMicMute(): Promise<void> {
    if (this.hasWpctl) {
      const res = await runCmd('wpctl', ['get-volume', '@DEFAULT_AUDIO_SOURCE@'], 900, undefined, ENV_C);
      if (res.code === 0 && res.stdout) {
        this.micMuted = /\[MUTED\]/i.test(res.stdout);
        return;
      }
    }
    if (this.hasPactl) {
      const res = await runCmd('pactl', ['get-source-mute', '@DEFAULT_SOURCE@'], 900, undefined, ENV_C);
      if (res.code === 0) {
        this.micMuted = /Mute:\s*yes/i.test(res.stdout);
      }
    }
  }

  private async refreshKdeStates(): Promise<void> {
    try {
      const kdeglobals = path.join(os.homedir(), '.config', 'kdeglobals');
      if (fs.existsSync(kdeglobals)) {
        const txt = fs.readFileSync(kdeglobals, 'utf8');
        this.pcTheme = parseKdeColorScheme(txt);
      } else {
        this.pcTheme = 'dark';
      }
    } catch {
      this.pcTheme = 'dark';
    }

    // DND check (Plasma 6 org.freedesktop.Notifications Inhibited strictly === true)
    let gotDnd = false;
    if (this.hasBusctl) {
      const dndRes = await runCmd(
        'busctl',
        ['--user', '--json=short', 'get-property', 'org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications', 'Inhibited'],
        900,
        undefined,
        ENV_C
      );
      if (dndRes.code === 0) {
        const val = parseBusctlStrictBool(dndRes.stdout);
        if (val !== null) {
          this.dnd = val;
          gotDnd = true;
        }
      }
    }
    if (!gotDnd && this.qdbusBin) {
      const dndRes = await runCmd(this.qdbusBin, ['org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications.Inhibited'], 900, undefined, ENV_C);
      if (dndRes.code === 0) {
        this.dnd = dndRes.stdout.trim().toLowerCase() === 'true';
        gotDnd = true;
      }
    }
    if (!gotDnd) {
      this.dnd = this.dndLeaseActive;
    }

    // Night Light check (strictly boolean true on running)
    let gotNight = false;
    if (this.hasBusctl) {
      const [runRes, inhRes] = await Promise.all([
        runCmd('busctl', ['--user', '--json=short', 'get-property', 'org.kde.KWin.NightLight', '/org/kde/KWin/NightLight', 'org.kde.KWin.NightLight', 'running'], 900, undefined, ENV_C),
        runCmd('busctl', ['--user', '--json=short', 'get-property', 'org.kde.KWin.NightLight', '/org/kde/KWin/NightLight', 'org.kde.KWin.NightLight', 'inhibited'], 900, undefined, ENV_C),
      ]);
      if (runRes.code === 0) {
        const running = parseBusctlStrictBool(runRes.stdout);
        const inhibited = inhRes.code === 0 ? parseBusctlStrictBool(inhRes.stdout) : false;
        if (running !== null) {
          this.nightLight = running && inhibited !== true;
          gotNight = true;
        }
      }
    }
    if (!gotNight && this.qdbusBin) {
      const nlRes = await runCmd(this.qdbusBin, ['org.kde.KWin.NightLight', '/org/kde/KWin/NightLight', 'running'], 900, undefined, ENV_C);
      if (nlRes.code === 0) {
        this.nightLight = nlRes.stdout.trim().toLowerCase() === 'true';
      }
    }
  }

  private async refreshPowerProfile(): Promise<void> {
    if (!this.hasPowerProf) return;
    const res = await runCmd('powerprofilesctl', ['get'], 1000, undefined, ENV_C);
    const val = res.stdout.trim();
    if (val === 'power-saver' || val === 'balanced' || val === 'performance') {
      this.powerProfile = val;
    }
  }

  private async refreshMonitors(): Promise<void> {
    if (!this.hasKscreen) return;
    const res = await runCmd('kscreen-doctor', ['-j'], 1500, undefined, ENV_C);
    if (res.code !== 0 || !res.stdout) return;
    const { enabled, displayMode } = parseKscreenJson(res.stdout);
    if (!enabled.length) return;
    const prevById = new Map(this.monitors.map((m) => [m.id, m]));
    this.monitors = enabled.map((m) => {
      const prev = prevById.get(m.id);
      return {
        id: m.id,
        name: m.name,
        width: m.width,
        height: m.height,
        primary: m.primary,
        enabled: m.enabled,
        x: m.x,
        y: m.y,
        brightness: prev?.brightness ?? this.brightness,
        brightnessSource: prev?.brightnessSource ?? 'none',
      };
    });
    this.displayMode = displayMode;
  }

  private async refreshDesktopsAndWindows(): Promise<void> {
    // 1) Primary source on Plasma 6.3 Wayland: KWin Scripting Bridge
    const kwinState = await this.kwin.queryState();
    if (kwinState) {
      this.currentDesktop = Math.max(1, kwinState.currentDesktop);
      this.desktopCount = Math.max(1, kwinState.desktopCount);
      this.showDesktop = Boolean(kwinState.showDesktop);
      this.kwinWindows = kwinState.windows;
      this.windows = kwinState.windows.map((w) => ({
        id: w.id,
        appId: (w.desktopFileName || w.resourceClass || w.resourceName || w.id).replace(/-esr$/i, '').replace(/^org\.kde\./, ''),
        title: w.title,
        desktop: w.desktop,
        monitorId: w.monitorId,
        minimized: w.minimized,
        focused: w.focused,
      }));
      this.refreshDerivedContexts();
      return;
    }

    // 2) Fallback: qdbus/busctl desktop count + kdotool / wmctrl
    if (this.qdbusBin) {
      const curRes = await runCmd(this.qdbusBin, ['org.kde.KWin', '/KWin', 'currentDesktop'], 900, undefined, ENV_C);
      if (curRes.code === 0) {
        const n = parseInt(curRes.stdout.trim(), 10);
        if (n >= 1) this.currentDesktop = n;
      }
      const cntRes = await runCmd(this.qdbusBin, ['org.kde.KWin', '/VirtualDesktopManager', 'count'], 900, undefined, ENV_C);
      if (cntRes.code === 0) {
        const c = parseInt(cntRes.stdout.trim(), 10);
        if (c >= 1 && c <= 20) this.desktopCount = c;
      }
    }

    if (this.hasKdotool) {
      const idsRes = await runCmd('kdotool', ['search', '--name', '.'], 1200, undefined, ENV_C);
      if (idsRes.code === 0 && idsRes.stdout.trim()) {
        const activeRes = await runCmd('kdotool', ['getactivewindow'], 800, undefined, ENV_C);
        const activeId = activeRes.stdout.trim();
        const items: WindowItem[] = [];
        for (const wid of idsRes.stdout.trim().split(/\r?\n/).slice(0, 20)) {
          const titleRes = await runCmd('kdotool', ['getwindowname', wid], 600, undefined, ENV_C);
          const deskRes = await runCmd('kdotool', ['getwindowdesktop', wid], 600, undefined, ENV_C);
          const title = titleRes.stdout.trim();
          if (!title) continue;
          const deskNum = Math.max(1, parseInt(deskRes.stdout.trim(), 10) || 1);
          items.push({
            id: wid,
            appId: title.toLowerCase().split(/[\s—-]+/)[0] || wid,
            title,
            desktop: deskNum,
            monitorId: this.monitors[0]?.id || 'mon-1',
            minimized: false,
            focused: wid === activeId,
          });
        }
        this.windows = items;
        this.kwinWindows = items.map((w) => ({
          id: w.id,
          resourceClass: w.appId,
          resourceName: w.appId,
          desktopFileName: w.appId,
          title: w.title,
          desktop: w.desktop,
          monitorId: w.monitorId,
          minimized: w.minimized,
          focused: w.focused,
        }));
        this.refreshDerivedContexts();
        return;
      }
    }

    if (this.hasWmctrl) {
      const wmRes = await runCmd('wmctrl', ['-lp'], 1200, undefined, ENV_C);
      if (wmRes.code === 0 && wmRes.stdout.trim()) {
        const items: WindowItem[] = [];
        for (const line of wmRes.stdout.trim().split(/\r?\n/)) {
          const m = line.match(/^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+\S+\s+(.*)$/i);
          if (!m) continue;
          const desk = parseInt(m[2], 10);
          if (desk < 0) continue;
          const title = m[4].trim();
          if (!title || title === 'Plasma') continue;
          items.push({
            id: m[1],
            appId: title.toLowerCase().split(/[\s—-]+/)[0] || m[1],
            title,
            desktop: desk + 1,
            monitorId: this.monitors[0]?.id || 'mon-1',
            minimized: false,
            focused: items.length === 0,
          });
        }
        this.windows = items;
        this.kwinWindows = items.map((w) => ({
          id: w.id,
          resourceClass: w.appId,
          resourceName: w.appId,
          desktopFileName: w.appId,
          title: w.title,
          desktop: w.desktop,
          monitorId: w.monitorId,
          minimized: w.minimized,
          focused: w.focused,
        }));
      }
    }
    this.refreshDerivedContexts();
  }

  private refreshDerivedContexts(): void {
    const pres = detectPresentationContext(this.kwinWindows);
    this.presentation.detected = pres.detected;
    this.presentation.appName = pres.appName;
    this.presentation.windowId = pres.windowId;
    this.presentation.focused = pres.focused;
    if (pres.detected && pres.focused) {
      this.presentation.active = true;
    } else if (!pres.detected) {
      this.presentation.active = false;
    }
    this.tvContext = detectTvContext(this.kwinWindows, this.lastMprisPlayers);
  }

  private async refreshNetwork(): Promise<void> {
    if (!this.hasNmcli) return;
    const radRes = await runCmd('nmcli', ['radio', 'wifi'], 1000, undefined, ENV_C);
    if (radRes.code === 0) {
      this.wifiEnabled = radRes.stdout.trim() === 'enabled';
    }
    if (this.wifiEnabled) {
      const wifiRes = await runCmd('nmcli', ['-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'dev', 'wifi', 'list', '--rescan', 'no'], 1500, undefined, ENV_C);
      if (wifiRes.code === 0) {
        const seen = new Set<string>();
        const nets: NetworkDevice[] = [];
        for (const line of wifiRes.stdout.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const parts = line.split(':');
          const inUse = parts[0] === '*';
          const ssid = parts[1];
          const signal = parts[2];
          if (!ssid || seen.has(ssid)) continue;
          seen.add(ssid);
          nets.push({
            id: ssid,
            name: ssid,
            connected: inUse,
            detail: signal ? `Segnale ${signal}%` : undefined,
          });
          if (nets.length >= 12) break;
        }
        this.wifiNetworks = nets;
      }
    }

    const connRes = await runCmd('nmcli', ['-t', '-f', 'NAME,TYPE,STATE', 'connection', 'show'], 1200, undefined, ENV_C);
    if (connRes.code === 0) {
      const vpns: NetworkDevice[] = [];
      let anyVpn = false;
      for (const line of connRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [name, type, state] = line.split(':');
        if (type === 'vpn' || type === 'wireguard') {
          const connected = state === 'activated';
          if (connected) anyVpn = true;
          vpns.push({ id: name, name, connected, detail: type });
        }
      }
      this.vpnProfiles = vpns;
      this.vpn = anyVpn;
    }
  }

  private async refreshBluetooth(): Promise<void> {
    if (!this.hasBt) return;
    const showRes = await runCmd('bluetoothctl', ['show'], 1200, undefined, ENV_C);
    if (showRes.code === 0) {
      this.bluetoothEnabled = /Powered:\s*yes/i.test(showRes.stdout);
    }
    const devRes = await runCmd('bluetoothctl', ['devices', 'Paired'], 1200, undefined, ENV_C);
    if (devRes.code === 0) {
      const devs: NetworkDevice[] = [];
      for (const line of devRes.stdout.split(/\r?\n/)) {
        const m = line.match(/^Device\s+([0-9A-F:]+)\s+(.+)$/i);
        if (!m) continue;
        const mac = m[1];
        const name = m[2].trim();
        const infoRes = await runCmd('bluetoothctl', ['info', mac], 900, undefined, ENV_C);
        const connected = /Connected:\s*yes/i.test(infoRes.stdout);
        const bat = infoRes.stdout.match(/Battery Percentage:.*\((\d+)\)/);
        devs.push({
          id: mac,
          name,
          connected,
          detail: bat ? `Batteria ${bat[1]}%` : connected ? 'Connesso' : 'Associato',
        });
      }
      this.bluetoothDevices = devs;
    }
  }

  private async refreshPrinters(): Promise<void> {
    if (!this.hasLpstat) return;
    const prtRes = await runCmd('lpstat', ['-p', '-d'], 1200, undefined, ENV_C);
    if (prtRes.code === 0) {
      const defMatch = prtRes.stdout.match(/system default destination:\s*(\S+)/i);
      const defName = defMatch?.[1] || '';
      const printers: PrinterInfo[] = [];
      for (const line of prtRes.stdout.split(/\r?\n/)) {
        const m = line.match(/^printer\s+(\S+)\s+(.+)$/i);
        if (!m) continue;
        const id = m[1];
        const rest = m[2].toLowerCase();
        const status: PrinterInfo['status'] = /disabled|paused/.test(rest)
          ? 'In pausa'
          : /printing/.test(rest)
            ? 'In stampa'
            : 'Pronta';
        printers.push({ id, name: id.replace(/_/g, ' '), status, default: id === defName });
      }
      this.printers = printers;
    }

    const jobRes = await runCmd('lpstat', ['-o'], 1200, undefined, ENV_C);
    if (jobRes.code === 0) {
      const jobs: PrintJob[] = [];
      for (const line of jobRes.stdout.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (!parts[0] || !parts[0].includes('-')) continue;
        const jobId = parts[0];
        const printerId = jobId.slice(0, jobId.lastIndexOf('-'));
        jobs.push({
          id: jobId,
          printerId,
          document: parts.slice(1, 3).join(' ') || jobId,
          pages: 1,
          status: 'In coda',
        });
      }
      this.printJobs = jobs;
    }
  }

  getRunningAppIds(): string[] {
    return Array.from(new Set(this.windows.map((w) => w.appId)));
  }

  getToggleStates(): Record<string, boolean> {
    return {
      'toggle:mic-mute': this.micMuted,
      'toggle:dnd': this.dnd,
      'toggle:vpn': this.vpn,
      'toggle:nightlight': this.nightLight,
    };
  }

  async toggleKey(id: string): Promise<{ id: string; on: boolean; label: string }> {
    switch (id) {
      case 'toggle:mic-mute': {
        this.micMuted = !this.micMuted;
        if (this.realMode) {
          if (this.hasWpctl) {
            await runCmd('wpctl', ['set-mute', '@DEFAULT_AUDIO_SOURCE@', this.micMuted ? '1' : '0'], 900, undefined, ENV_C);
          } else if (this.hasPactl) {
            await runCmd('pactl', ['set-source-mute', '@DEFAULT_SOURCE@', this.micMuted ? '1' : '0'], 900, undefined, ENV_C);
          }
        }
        return { id, on: this.micMuted, label: this.micMuted ? 'Microfono disattivato' : 'Microfono attivo' };
      }
      case 'toggle:dnd': {
        this.dnd = !this.dnd;
        if (this.realMode) {
          this.dndLeaseActive = this.dnd;
          const ok = await this.kwin.setDndInhibit(this.dnd);
          if (!ok) {
            await this.kwin.invokeShortcut('toggle do not disturb');
          }
          await this.refreshKdeStates();
        }
        return { id, on: this.dnd, label: this.dnd ? 'Non disturbare attivo' : 'Non disturbare disattivato' };
      }
      case 'toggle:vpn': {
        this.vpn = !this.vpn;
        if (this.vpnProfiles.length) {
          if (this.vpn && !this.vpnProfiles.some((p) => p.connected)) {
            this.vpnProfiles[0].connected = true;
            if (this.realMode && this.hasNmcli) {
              await runCmd('nmcli', ['connection', 'up', this.vpnProfiles[0].id], 5000, undefined, ENV_C);
            }
          } else if (!this.vpn) {
            for (const p of this.vpnProfiles) {
              if (p.connected && this.realMode && this.hasNmcli) {
                await runCmd('nmcli', ['connection', 'down', p.id], 3000, undefined, ENV_C);
              }
              p.connected = false;
            }
          }
        }
        return { id, on: this.vpn, label: this.vpn ? 'VPN connessa' : 'VPN disconnessa' };
      }
      case 'toggle:nightlight': {
        this.nightLight = !this.nightLight;
        if (this.realMode) {
          await this.kwin.invokeShortcut('Toggle Night Color');
          setTimeout(() => {
            this.refreshKdeStates().catch(() => {});
          }, 250);
        }
        return { id, on: this.nightLight, label: this.nightLight ? 'Luce notturna attiva' : 'Luce notturna disattivata' };
      }
      default:
        throw new Error('Selettore sconosciuto');
    }
  }

  launchOrFocusApp(appId: string, appName: string): { action: 'focused' | 'launched'; window: WindowItem } {
    const existing = this.windows.find((w) => w.appId === appId);
    if (existing) {
      this.focusWindow(existing.id);
      return { action: 'focused', window: existing };
    }
    for (const w of this.windows) w.focused = false;
    const win: WindowItem = {
      id: `win-${this.winSeq++}`,
      appId,
      title: appName,
      desktop: this.currentDesktop,
      monitorId: this.monitors[0]?.id || 'mon-1',
      minimized: false,
      focused: true,
    };
    this.windows.unshift(win);
    return { action: 'launched', window: win };
  }

  async focusWindow(wid: string): Promise<boolean> {
    const target = this.windows.find((w) => w.id === wid);
    if (this.realMode) {
      let ok = await this.kwin.focusWindow(wid);
      if (!ok && this.hasKdotool) {
        ok = (await runCmd('kdotool', ['windowactivate', wid], 1000, undefined, ENV_C)).code === 0;
      } else if (!ok && this.hasWmctrl) {
        ok = (await runCmd('wmctrl', ['-i', '-a', wid], 1000, undefined, ENV_C)).code === 0;
      }
      if (!ok && !target) return false;
    }
    if (target) {
      for (const w of this.windows) w.focused = false;
      target.minimized = false;
      target.focused = true;
      this.currentDesktop = target.desktop;
      this.showDesktop = false;
    }
    const kwTarget = this.kwinWindows.find((w) => w.id === wid);
    if (kwTarget) {
      for (const w of this.kwinWindows) w.focused = false;
      kwTarget.minimized = false;
      kwTarget.focused = true;
      this.refreshDerivedContexts();
    }
    return Boolean(target || this.realMode);
  }

  async minimizeWindow(wid: string): Promise<boolean> {
    const target = this.windows.find((w) => w.id === wid);
    if (this.realMode) {
      const ok = await this.kwin.minimizeWindow(wid);
      if (!ok) {
        if (this.hasKdotool) await runCmd('kdotool', ['windowminimize', wid], 1000, undefined, ENV_C);
        else if (this.hasWmctrl) await runCmd('wmctrl', ['-i', '-r', wid, '-b', 'toggle,hidden'], 1000, undefined, ENV_C);
      }
    }
    if (!target) return false;
    target.minimized = !target.minimized;
    if (target.minimized) target.focused = false;
    return true;
  }

  async moveWindow(wid: string, desktop?: number, monitorId?: string): Promise<boolean> {
    const target = this.windows.find((w) => w.id === wid);
    if (!target) return false;
    if (typeof desktop === 'number' && desktop >= 1 && desktop <= this.desktopCount) {
      target.desktop = desktop;
      if (this.realMode) {
        const ok = await this.kwin.moveWindowToDesktop(wid, desktop);
        if (!ok) {
          if (this.hasKdotool) await runCmd('kdotool', ['set_desktop_for_window', wid, String(desktop)], 1000, undefined, ENV_C);
          else if (this.hasWmctrl) await runCmd('wmctrl', ['-i', '-r', wid, '-t', String(desktop - 1)], 1000, undefined, ENV_C);
        }
      }
    }
    if (monitorId && this.monitors.some((m) => m.id === monitorId)) {
      target.monitorId = monitorId;
    }
    return true;
  }

  async closeWindow(wid: string): Promise<boolean> {
    if (this.realMode) {
      const ok = await this.kwin.closeWindow(wid);
      if (!ok) {
        if (this.hasKdotool) await runCmd('kdotool', ['windowclose', wid], 1000, undefined, ENV_C);
        else if (this.hasWmctrl) await runCmd('wmctrl', ['-i', '-c', wid], 1000, undefined, ENV_C);
      }
    }
    const idx = this.windows.findIndex((w) => w.id === wid);
    if (idx === -1) return this.realMode;
    this.windows.splice(idx, 1);
    this.kwinWindows = this.kwinWindows.filter((w) => w.id !== wid);
    this.refreshDerivedContexts();
    return true;
  }

  closeApp(appId: string, force = false): number {
    const before = this.windows.length;
    this.windows = this.windows.filter((w) => w.appId !== appId);
    const removed = before - this.windows.length;
    if (removed > 0) {
      this.tray.lastEvent = force ? `Chiusura forzata: ${appId}` : `Chiusa: ${appId}`;
    }
    return removed;
  }

  async closeAllWindows(): Promise<number> {
    const count = this.windows.length;
    if (this.realMode) {
      const ok = await this.kwin.closeAllWindows();
      if (!ok) {
        for (const w of this.windows) {
          if (this.hasKdotool) await runCmd('kdotool', ['windowclose', w.id], 800, undefined, ENV_C);
          else if (this.hasWmctrl) await runCmd('wmctrl', ['-i', '-c', w.id], 800, undefined, ENV_C);
        }
      }
    }
    this.windows = [];
    this.kwinWindows = [];
    this.refreshDerivedContexts();
    this.tray.lastEvent = 'Tutte le finestre chiuse';
    return count;
  }

  async switchDesktop(dirOrIndex: 'prev' | 'next' | number): Promise<number> {
    if (typeof dirOrIndex === 'number') {
      this.currentDesktop = Math.max(1, Math.min(this.desktopCount, Math.round(dirOrIndex)));
    } else if (dirOrIndex === 'prev') {
      this.currentDesktop = ((this.currentDesktop - 2 + this.desktopCount) % this.desktopCount) + 1;
    } else {
      this.currentDesktop = (this.currentDesktop % this.desktopCount) + 1;
    }
    if (this.realMode) {
      await this.kwin.switchDesktop(dirOrIndex);
      setTimeout(() => {
        this.refreshDesktopsAndWindows().catch(() => {});
      }, 200);
    }
    this.overview = false;
    return this.currentDesktop;
  }

  async toggleOverview(): Promise<void> {
    this.overview = !this.overview;
    if (this.realMode) {
      await this.kwin.toggleOverview();
    }
  }

  async toggleShowDesktop(): Promise<void> {
    this.showDesktop = !this.showDesktop;
    if (this.realMode) {
      await this.kwin.toggleShowDesktop();
    }
  }

  async setPcTheme(theme: 'dark' | 'light'): Promise<void> {
    this.pcTheme = theme;
    if (!this.realMode) return;
    if (whichCmd('plasma-apply-colorscheme')) {
      await runCmd('plasma-apply-colorscheme', [theme === 'light' ? 'BreezeLight' : 'BreezeDark'], 2500, undefined, ENV_C);
    }
    if (whichCmd('plasma-apply-lookandfeel')) {
      const pkg = theme === 'light' ? 'org.kde.breeze.desktop' : 'org.kde.breezedark.desktop';
      await runCmd('plasma-apply-lookandfeel', ['-a', pkg], 3000, undefined, ENV_C).catch(() => {});
    }
  }

  async setBrightness(val: number, monitorId?: string): Promise<number> {
    const pct = Math.max(5, Math.min(100, Math.round(Number(val) || 0)));
    const targetMon = monitorId
      ? this.monitors.find((m) => m.id === monitorId)
      : this.monitors.find((m) => m.primary) || this.monitors[0];

    if (targetMon) {
      targetMon.brightness = pct;
    }
    if (!targetMon || targetMon.primary || this.monitors.length <= 1) {
      this.brightness = pct;
    }

    if (!this.realMode) return pct;

    const isInternal = !targetMon || /edp|lvds|dsi/i.test(targetMon.name) || targetMon.brightnessSource === 'backlight';
    if (isInternal && this.hasBright) {
      await runCmd('brightnessctl', ['set', `${pct}%`], 900, undefined, ENV_C);
      return pct;
    }

    // Try KDE ScreenBrightness DBus SetBrightness if available
    if (targetMon && this.hasBusctl) {
      const matchPath = Array.from(this.kdeDisplayPaths.entries()).find(
        ([label]) => label.toLowerCase().includes(targetMon.name.toLowerCase()) || label === targetMon.id
      )?.[1];
      if (matchPath) {
        const maxR = await runCmd(
          'busctl',
          ['--user', '--json=short', 'get-property', 'org.kde.ScreenBrightness', matchPath, 'org.kde.ScreenBrightness.Display', 'MaxBrightness'],
          700,
          undefined,
          ENV_C
        );
        if (maxR.code === 0) {
          const maxVal = Number(JSON.parse(maxR.stdout).data) || 100;
          const raw = Math.max(1, Math.round((pct / 100) * maxVal));
          await runCmd(
            'busctl',
            ['--user', 'call', 'org.kde.ScreenBrightness', matchPath, 'org.kde.ScreenBrightness.Display', 'SetBrightness', 'iu', String(raw), '0'],
            900,
            undefined,
            ENV_C
          );
          return pct;
        }
      }
    }

    // External monitor via ddcutil
    if (targetMon && this.hasDdcutil) {
      const ddcNum = this.ddcDisplayNumbers.get(targetMon.id) || 1;
      await runCmd('ddcutil', ['--display', String(ddcNum), 'setvcp', '10', String(pct)], 2500, undefined, ENV_C);
      return pct;
    }

    if (this.hasBright) {
      await runCmd('brightnessctl', ['set', `${pct}%`], 900, undefined, ENV_C);
    }
    return pct;
  }

  setPowerProfile(profile: PowerProfile): void {
    this.powerProfile = profile;
    if (this.realMode && this.hasPowerProf) {
      runCmd('powerprofilesctl', ['set', profile], 1200, undefined, ENV_C).catch(() => {});
    }
  }

  async setDisplayMode(mode: DisplayMode): Promise<{ ok: boolean; error?: string }> {
    this.displayMode = mode;
    if (!this.realMode) {
      if (mode === 'primary') {
        this.monitors = [{ id: 'mon-1', name: 'eDP-1 (Principale)', width: 1920, height: 1080, primary: true, enabled: true, brightness: 80 }];
      } else if (mode === 'secondary') {
        this.monitors = [{ id: 'mon-2', name: 'HDMI-A-1 (Esterno)', width: 2560, height: 1440, primary: true, enabled: true, brightness: 70 }];
      } else {
        this.monitors = [
          { id: 'mon-1', name: 'eDP-1 (Principale)', width: 1920, height: 1080, primary: true, enabled: true, brightness: 80 },
          {
            id: 'mon-2',
            name: mode === 'duplicate' ? 'HDMI-A-1 (Duplicato)' : 'HDMI-A-1 (Esterno)',
            width: 2560,
            height: 1440,
            primary: false,
            enabled: true,
            brightness: 70,
          },
        ];
      }
      return { ok: true };
    }

    if (!this.hasKscreen) {
      return { ok: false, error: 'kscreen-doctor non disponibile sul PC' };
    }
    const res = await runCmd('kscreen-doctor', ['-j'], 1500, undefined, ENV_C);
    if (res.code !== 0 || !res.stdout) {
      return { ok: false, error: 'Impossibile leggere i monitor con kscreen-doctor' };
    }

    const { connected } = parseKscreenJson(res.stdout);
    if (connected.length < 2) {
      return { ok: false, error: 'Serve almeno un secondo schermo collegato' };
    }

    const pri = connected.find((o) => /edp|lvds|dsi/i.test(o.name)) || connected[0];
    const sec = connected.find((o) => o.name !== pri.name) || connected[1];

    let args: string[];
    if (mode === 'primary') {
      args = [`output.${pri.name}.enable`, `output.${pri.name}.primary`, `output.${sec.name}.disable`];
    } else if (mode === 'secondary') {
      args = [`output.${sec.name}.enable`, `output.${sec.name}.primary`, `output.${pri.name}.disable`];
    } else if (mode === 'duplicate') {
      args = [
        `output.${pri.name}.enable`,
        `output.${sec.name}.enable`,
        `output.${pri.name}.position.0,0`,
        `output.${sec.name}.position.0,0`,
      ];
    } else {
      args = [
        `output.${pri.name}.enable`,
        `output.${sec.name}.enable`,
        `output.${pri.name}.position.0,0`,
        `output.${sec.name}.position.${pri.width},0`,
      ];
    }

    const applyRes = await runCmd('kscreen-doctor', args, 3000, undefined, ENV_C);
    await new Promise((r) => setTimeout(r, 250));
    await this.refreshMonitors();
    if (applyRes.code !== 0) {
      return { ok: false, error: applyRes.stderr || 'Errore applicazione layout schermi' };
    }
    return { ok: true };
  }

  async wifiToggle(): Promise<void> {
    this.wifiEnabled = !this.wifiEnabled;
    if (this.realMode && this.hasNmcli) {
      await runCmd('nmcli', ['radio', 'wifi', this.wifiEnabled ? 'on' : 'off'], 2000, undefined, ENV_C);
      await this.refreshNetwork();
    }
  }

  async wifiConnect(id: string): Promise<void> {
    this.wifiEnabled = true;
    for (const n of this.wifiNetworks) n.connected = n.id === id;
    if (this.realMode && this.hasNmcli && id) {
      await runCmd('nmcli', ['radio', 'wifi', 'on'], 1500, undefined, ENV_C);
      await runCmd('nmcli', ['dev', 'wifi', 'connect', id], 6000, undefined, ENV_C);
      await this.refreshNetwork();
    }
  }

  async vpnConnect(id: string): Promise<void> {
    const target = this.vpnProfiles.find((p) => p.id === id);
    if (!target) return;
    const willConnect = !target.connected;
    for (const p of this.vpnProfiles) p.connected = p.id === id ? willConnect : false;
    this.vpn = willConnect;
    if (this.realMode && this.hasNmcli) {
      await runCmd('nmcli', ['connection', willConnect ? 'up' : 'down', id], 5000, undefined, ENV_C);
      await this.refreshNetwork();
    }
  }

  async btToggle(): Promise<void> {
    this.bluetoothEnabled = !this.bluetoothEnabled;
    if (this.realMode && this.hasBt) {
      await runCmd('bluetoothctl', ['power', this.bluetoothEnabled ? 'on' : 'off'], 2000, undefined, ENV_C);
      await this.refreshBluetooth();
    }
  }

  async btConnect(id: string): Promise<void> {
    const dev = this.bluetoothDevices.find((d) => d.id === id);
    if (!dev) return;
    const willConnect = !dev.connected;
    dev.connected = willConnect;
    if (this.realMode && this.hasBt) {
      await runCmd('bluetoothctl', [willConnect ? 'connect' : 'disconnect', id], 6000, undefined, ENV_C);
      await this.refreshBluetooth();
    }
  }

  cancelPrintJob(jobId: string): boolean {
    if (this.realMode && whichCmd('cancel')) {
      runCmd('cancel', [jobId], 1500, undefined, ENV_C).catch(() => {});
    }
    const idx = this.printJobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return false;
    this.printJobs.splice(idx, 1);
    return true;
  }

  togglePrinterPause(printerId: string): boolean {
    const p = this.printers.find((x) => x.id === printerId);
    if (!p) return false;
    const pausing = p.status !== 'In pausa';
    p.status = pausing ? 'In pausa' : 'Pronta';
    if (this.realMode) {
      const bin = pausing ? 'cupsdisable' : 'cupsenable';
      if (whichCmd(bin)) runCmd(bin, [printerId], 1500, undefined, ENV_C).catch(() => {});
    }
    return true;
  }

  addTestPrintJob(printerId: string): PrintJob | null {
    const p = this.printers.find((x) => x.id === printerId) ?? this.printers[0];
    if (!p) return null;
    if (this.realMode && whichCmd('lp')) {
      const tmp = path.join(os.tmpdir(), 'deskdeck-testprint.txt');
      fs.writeFileSync(tmp, `DeskDeck — Pagina di prova\nHost: ${this.settings.hostName}\nData: ${new Date().toISOString()}\n`, 'utf8');
      runCmd('lp', ['-d', p.id, tmp], 2000, undefined, ENV_C).catch(() => {});
    }
    const job: PrintJob = {
      id: `job-${this.jobSeq++}`,
      printerId: p.id,
      document: 'Pagina_di_prova_DeskDeck.pdf',
      pages: 1,
      status: p.status === 'In pausa' ? 'In coda' : 'In stampa',
    };
    this.printJobs.unshift(job);
    return job;
  }

  async executePowerAction(action: string): Promise<string> {
    const labels: Record<string, string> = {
      shutdown: 'Spegnimento del PC avviato',
      reboot: 'Riavvio del PC avviato',
      suspend: 'Sospensione del PC avviata',
      lock: 'Schermo bloccato',
      logout: 'Chiusura sessione avviata',
    };
    const msg = labels[action] || 'Azione eseguita';
    this.tray.lastEvent = msg;

    if (!this.realMode) return msg;

    if (action === 'lock') {
      if (whichCmd('loginctl')) await runCmd('loginctl', ['lock-session'], 1500, undefined, ENV_C);
      else if (this.qdbusBin) await runCmd(this.qdbusBin, ['org.freedesktop.ScreenSaver', '/ScreenSaver', 'Lock'], 1500, undefined, ENV_C);
    } else if (action === 'suspend') {
      await spawnDetachedWithLog('systemctl', ['suspend']);
    } else if (action === 'reboot') {
      await spawnDetachedWithLog('systemctl', ['reboot']);
    } else if (action === 'shutdown') {
      await spawnDetachedWithLog('systemctl', ['poweroff']);
    } else if (action === 'logout') {
      if (this.qdbusBin) {
        await spawnDetachedWithLog(this.qdbusBin, ['org.kde.Shutdown', '/Shutdown', 'logout']);
      } else if (whichCmd('loginctl') && process.env.XDG_SESSION_ID) {
        await spawnDetachedWithLog('loginctl', ['terminate-session', process.env.XDG_SESSION_ID]);
      }
    }
    return msg;
  }

  getSnapshot() {
    return {
      toggles: this.getToggleStates(),
      micMuted: this.micMuted,
      dnd: this.dnd,
      vpn: this.vpn,
      nightLight: this.nightLight,
      pcTheme: this.pcTheme,
      brightness: this.brightness,
      powerProfile: this.powerProfile,
      displayMode: this.displayMode,
      monitors: this.monitors,
      desktopCount: this.desktopCount,
      currentDesktop: this.currentDesktop,
      overview: this.overview,
      showDesktop: this.showDesktop,
      kwinReady: this.kwin.ready,
      httpsActive: this.httpsActive,
      runningApps: this.getRunningAppIds(),
      windows: this.windows,
      wifiEnabled: this.wifiEnabled,
      wifiNetworks: this.wifiNetworks,
      vpnProfiles: this.vpnProfiles,
      bluetoothEnabled: this.bluetoothEnabled,
      bluetoothDevices: this.bluetoothDevices,
      audioSinks: this.audioSinks,
      activeSink: this.activeSink,
      printers: this.printers,
      printJobs: this.printJobs,
      presentation: this.presentation,
      tvContext: this.tvContext,
      tray: this.tray,
      remoteDevices: this.remoteDevices,
      settings: this.settings,
    };
  }
}
