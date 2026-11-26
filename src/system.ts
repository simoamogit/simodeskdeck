import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  x?: number;
  y?: number;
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
}

function findQdbus(): string | null {
  for (const bin of ['qdbus6', 'qdbus']) {
    const p = whichCmd(bin);
    if (p) return p;
  }
  return null;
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

  public monitors: MonitorInfo[] = [];
  public cursor = { monitorId: 'mon-1', x: 0.5, y: 0.5 };

  public desktopCount = 4;
  public currentDesktop = 1;
  public overview = false;
  public showDesktop = false;

  public windows: WindowItem[] = [];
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

  public presentation = {
    active: false,
    blackScreen: false,
    slide: 1,
    laserActive: false,
    laserX: 0.5,
    laserY: 0.5,
  };

  public tray = {
    paused: false,
    lastEvent: 'DeskDeck pronto',
  };

  public remoteDevices = {
    webcamActive: false,
    webcamFrames: 0,
    webcamLastAt: 0,
    micActive: false,
    micLevel: 0,
  };

  public settings: DeskDeckSettings;
  public readonly realMode: boolean;

  private qdbusBin: string | null = null;
  private hasBusctl = false;
  private hasNmcli = false;
  private hasBt = false;
  private hasWpctl = false;
  private hasBright = false;
  private hasPowerProf = false;
  private hasKscreen = false;
  private hasKdotool = false;
  private hasWmctrl = false;
  private hasLpstat = false;
  private refreshing = false;

  constructor(hostName: string, port: number, realMode = isRealHost()) {
    this.realMode = realMode;
    this.settings = {
      hostName,
      port,
      pdfRoots: '~/Documenti:~/Scaricati',
      pdfApp: 'auto',
      keyboardLayout: 'it',
      wizardDone: false,
    };

    if (!this.realMode) {
      this.monitors = [
        { id: 'mon-1', name: 'Display Principale', width: 1920, height: 1080, primary: true },
        { id: 'mon-2', name: 'Monitor Esterno HDMI', width: 2560, height: 1440, primary: false },
      ];
      this.windows = [
        { id: 'win-1', appId: 'firefox', title: 'Mozilla Firefox — DeskDeck', desktop: 1, monitorId: 'mon-1', minimized: false, focused: true },
        { id: 'win-2', appId: 'vscode', title: 'Visual Studio Code — simodeskdeck', desktop: 1, monitorId: 'mon-2', minimized: false, focused: false },
        { id: 'win-3', appId: 'spotify', title: 'Spotify Premium', desktop: 2, monitorId: 'mon-1', minimized: false, focused: false },
        { id: 'win-4', appId: 'terminal', title: 'Konsole — bash', desktop: 1, monitorId: 'mon-1', minimized: true, focused: false },
      ];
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
        { id: 'bt-1', name: 'Sony WH-1000XM5', connected: true, detail: 'Audio • 85%' },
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
    this.hasBright = Boolean(whichCmd('brightnessctl'));
    this.hasPowerProf = Boolean(whichCmd('powerprofilesctl'));
    this.hasKscreen = Boolean(whichCmd('kscreen-doctor'));
    this.hasKdotool = Boolean(whichCmd('kdotool'));
    this.hasWmctrl = Boolean(whichCmd('wmctrl'));
    this.hasLpstat = Boolean(whichCmd('lpstat'));
  }

  async refreshHostState(): Promise<void> {
    if (!this.realMode || this.refreshing) return;
    this.refreshing = true;
    try {
      await Promise.allSettled([
        this.refreshBrightness(),
        this.refreshMicMute(),
        this.refreshKdeStates(),
        this.refreshPowerProfile(),
        this.refreshMonitors(),
        this.refreshDesktopsAndWindows(),
        this.refreshNetwork(),
        this.refreshBluetooth(),
        this.refreshPrinters(),
      ]);
    } finally {
      this.refreshing = false;
    }
  }

  private async refreshBrightness(): Promise<void> {
    if (this.hasBright) {
      const res = await runCmd('brightnessctl', ['-m'], 1200);
      if (res.code === 0 && res.stdout) {
        const parts = res.stdout.trim().split(/\r?\n/)[0].split(',');
        const pct = parseInt((parts[3] || '').replace('%', ''), 10);
        if (Number.isFinite(pct)) this.brightness = Math.max(5, Math.min(100, pct));
        return;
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
            this.brightness = Math.max(5, Math.min(100, Math.round((cur / max) * 100)));
          }
        }
      }
    } catch {
      // ignore
    }
  }

  private async refreshMicMute(): Promise<void> {
    if (this.hasWpctl) {
      const res = await runCmd('wpctl', ['get-volume', '@DEFAULT_AUDIO_SOURCE@'], 900);
      if (res.code === 0) this.micMuted = res.stdout.includes('[MUTED]');
    } else if (whichCmd('pactl')) {
      const res = await runCmd('pactl', ['get-source-mute', '@DEFAULT_SOURCE@'], 900);
      if (res.code === 0) this.micMuted = /yes/i.test(res.stdout);
    }
  }

  private async refreshKdeStates(): Promise<void> {
    try {
      const kdeglobals = path.join(os.homedir(), '.config', 'kdeglobals');
      if (fs.existsSync(kdeglobals)) {
        const txt = fs.readFileSync(kdeglobals, 'utf8');
        const m = txt.match(/^ColorScheme=(.+)$/m);
        if (m) {
          this.pcTheme = /light/i.test(m[1]) ? 'light' : 'dark';
        }
      }
    } catch {
      // ignore
    }

    if (this.qdbusBin) {
      const dndRes = await runCmd(this.qdbusBin, ['org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications.Inhibited'], 900);
      if (dndRes.code === 0) {
        this.dnd = dndRes.stdout.trim() === 'true';
      }
      const nlRes = await runCmd(this.qdbusBin, ['org.kde.KWin.NightLight', '/org/kde/KWin/NightLight', 'running'], 900);
      if (nlRes.code === 0) {
        this.nightLight = nlRes.stdout.trim() === 'true';
      }
    } else if (this.hasBusctl) {
      const dndRes = await runCmd('busctl', ['--user', '--json=short', 'get-property', 'org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications', 'Inhibited'], 900);
      if (dndRes.code === 0) {
        try {
          this.dnd = Boolean(JSON.parse(dndRes.stdout).data);
        } catch { /* ignore */ }
      }
    }
  }

  private async refreshPowerProfile(): Promise<void> {
    if (!this.hasPowerProf) return;
    const res = await runCmd('powerprofilesctl', ['get'], 1000);
    const val = res.stdout.trim();
    if (val === 'power-saver' || val === 'balanced' || val === 'performance') {
      this.powerProfile = val;
    }
  }

  private async refreshMonitors(): Promise<void> {
    if (!this.hasKscreen) return;
    const res = await runCmd('kscreen-doctor', ['-j'], 1500);
    if (res.code !== 0 || !res.stdout) return;
    try {
      const parsed = JSON.parse(res.stdout) as { outputs?: Array<Record<string, unknown>> };
      const connected = (parsed.outputs || []).filter((o) => Boolean(o.connected));
      const enabled = connected.filter((o) => Boolean(o.enabled));
      const mons: MonitorInfo[] = [];
      for (const o of enabled) {
        const modeId = String(o.currentModeId || '');
        const modes = Array.isArray(o.modes) ? (o.modes as Array<Record<string, unknown>>) : [];
        const curMode = modes.find((m) => String(m.id) === modeId) || modes[0];
        const size = (curMode?.size || {}) as { width?: number; height?: number };
        const pos = (o.pos || {}) as { x?: number; y?: number };
        mons.push({
          id: String(o.name || o.id),
          name: String(o.name || `Monitor ${mons.length + 1}`),
          width: Number(size.width) || 1920,
          height: Number(size.height) || 1080,
          primary: Number(o.priority) === 1 || mons.length === 0,
          x: Number(pos.x) || 0,
          y: Number(pos.y) || 0,
        });
      }
      if (mons.length) {
        this.monitors = mons;
        if (!mons.some((m) => m.id === this.cursor.monitorId)) {
          this.cursor.monitorId = mons[0].id;
        }
        if (connected.length >= 2) {
          if (enabled.length === 1) {
            this.displayMode = /edp/i.test(enabled[0].name ? String(enabled[0].name) : '') ? 'primary' : 'secondary';
          } else if (mons.length >= 2 && mons[0].x === mons[1].x && mons[0].y === mons[1].y) {
            this.displayMode = 'duplicate';
          } else {
            this.displayMode = 'extend';
          }
        }
      }
    } catch {
      // ignore kscreen parse error
    }
  }

  private async refreshDesktopsAndWindows(): Promise<void> {
    if (this.qdbusBin) {
      const curRes = await runCmd(this.qdbusBin, ['org.kde.KWin', '/KWin', 'currentDesktop'], 900);
      if (curRes.code === 0) {
        const n = parseInt(curRes.stdout.trim(), 10);
        if (n >= 1) this.currentDesktop = n;
      }
      const cntRes = await runCmd(this.qdbusBin, ['org.kde.KWin', '/VirtualDesktopManager', 'count'], 900);
      if (cntRes.code === 0) {
        const c = parseInt(cntRes.stdout.trim(), 10);
        if (c >= 1 && c <= 20) this.desktopCount = c;
      }
    }

    if (this.hasKdotool) {
      const idsRes = await runCmd('kdotool', ['search', '--name', '.'], 1200);
      if (idsRes.code === 0 && idsRes.stdout.trim()) {
        const activeRes = await runCmd('kdotool', ['getactivewindow'], 800);
        const activeId = activeRes.stdout.trim();
        const items: WindowItem[] = [];
        for (const wid of idsRes.stdout.trim().split(/\r?\n/).slice(0, 20)) {
          const titleRes = await runCmd('kdotool', ['getwindowname', wid], 600);
          const deskRes = await runCmd('kdotool', ['getwindowdesktop', wid], 600);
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
        return;
      }
    }

    if (this.hasWmctrl) {
      const wmRes = await runCmd('wmctrl', ['-lp'], 1200);
      if (wmRes.code === 0 && wmRes.stdout.trim()) {
        const items: WindowItem[] = [];
        for (const line of wmRes.stdout.trim().split(/\r?\n/)) {
          const m = line.match(/^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+\S+\s+(.*)$/i);
          if (!m) continue;
          const desk = parseInt(m[2], 10);
          if (desk < 0) continue; // skip sticky panels/desktop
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
      }
    }
  }

  private async refreshNetwork(): Promise<void> {
    if (!this.hasNmcli) return;
    const radRes = await runCmd('nmcli', ['radio', 'wifi'], 1000);
    if (radRes.code === 0) {
      this.wifiEnabled = radRes.stdout.trim() === 'enabled';
    }
    if (this.wifiEnabled) {
      const wifiRes = await runCmd('nmcli', ['-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'dev', 'wifi', 'list', '--rescan', 'no'], 1500);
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

    const connRes = await runCmd('nmcli', ['-t', '-f', 'NAME,TYPE,STATE', 'connection', 'show'], 1200);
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
    const showRes = await runCmd('bluetoothctl', ['show'], 1200);
    if (showRes.code === 0) {
      this.bluetoothEnabled = /Powered:\s*yes/i.test(showRes.stdout);
    }
    const devRes = await runCmd('bluetoothctl', ['devices', 'Paired'], 1200);
    if (devRes.code === 0) {
      const devs: NetworkDevice[] = [];
      for (const line of devRes.stdout.split(/\r?\n/)) {
        const m = line.match(/^Device\s+([0-9A-F:]+)\s+(.+)$/i);
        if (!m) continue;
        const mac = m[1];
        const name = m[2].trim();
        const infoRes = await runCmd('bluetoothctl', ['info', mac], 900);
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
    const prtRes = await runCmd('lpstat', ['-p', '-d'], 1200);
    if (prtRes.code === 0) {
      const defMatch = prtRes.stdout.match(/(?:system default destination|destinazione predefinita del sistema):\s*(\S+)/i);
      const defName = defMatch?.[1] || '';
      const printers: PrinterInfo[] = [];
      for (const line of prtRes.stdout.split(/\r?\n/)) {
        const m = line.match(/^(?:printer|stampante)\s+(\S+)\s+(.+)$/i);
        if (!m) continue;
        const id = m[1];
        const rest = m[2].toLowerCase();
        const status: PrinterInfo['status'] =
          /disabled|paused|disabilitata/.test(rest)
            ? 'In pausa'
            : /printing|stampa/.test(rest)
              ? 'In stampa'
              : 'Pronta';
        printers.push({ id, name: id.replace(/_/g, ' '), status, default: id === defName });
      }
      this.printers = printers;
    }

    const jobRes = await runCmd('lpstat', ['-o'], 1200);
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

  toggleKey(id: string): { id: string; on: boolean; label: string } {
    switch (id) {
      case 'toggle:mic-mute': {
        this.micMuted = !this.micMuted;
        if (this.realMode) {
          if (this.hasWpctl) {
            runCmd('wpctl', ['set-mute', '@DEFAULT_AUDIO_SOURCE@', this.micMuted ? '1' : '0'], 900).catch(() => {});
          } else if (whichCmd('pactl')) {
            runCmd('pactl', ['set-source-mute', '@DEFAULT_SOURCE@', this.micMuted ? '1' : '0'], 900).catch(() => {});
          }
        }
        return { id, on: this.micMuted, label: this.micMuted ? 'Microfono disattivato' : 'Microfono attivo' };
      }
      case 'toggle:dnd': {
        this.dnd = !this.dnd;
        if (this.realMode) {
          if (this.hasBusctl) {
            runCmd('busctl', ['--user', 'set-property', 'org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications', 'Inhibited', 'b', this.dnd ? 'true' : 'false'], 900).catch(() => {});
          } else if (this.qdbusBin) {
            runCmd(this.qdbusBin, ['org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications.Inhibited', this.dnd ? 'true' : 'false'], 900).catch(() => {});
          }
        }
        return { id, on: this.dnd, label: this.dnd ? 'Non disturbare attivo' : 'Non disturbare disattivato' };
      }
      case 'toggle:vpn': {
        this.vpn = !this.vpn;
        if (this.vpnProfiles.length) {
          if (this.vpn && !this.vpnProfiles.some((p) => p.connected)) {
            this.vpnProfiles[0].connected = true;
            if (this.realMode && this.hasNmcli) {
              runCmd('nmcli', ['connection', 'up', this.vpnProfiles[0].id], 5000).catch(() => {});
            }
          } else if (!this.vpn) {
            for (const p of this.vpnProfiles) {
              if (p.connected && this.realMode && this.hasNmcli) {
                runCmd('nmcli', ['connection', 'down', p.id], 3000).catch(() => {});
              }
              p.connected = false;
            }
          }
        }
        return { id, on: this.vpn, label: this.vpn ? 'VPN connessa' : 'VPN disconnessa' };
      }
      case 'toggle:nightlight': {
        this.nightLight = !this.nightLight;
        if (this.realMode && this.qdbusBin) {
          runCmd(this.qdbusBin, ['org.kde.kglobalaccel', '/component/kwin', 'invokeShortcut', 'Toggle Night Color'], 900).catch(() => {});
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
      monitorId: this.cursor.monitorId,
      minimized: false,
      focused: true,
    };
    this.windows.unshift(win);
    return { action: 'launched', window: win };
  }

  focusWindow(wid: string): boolean {
    const target = this.windows.find((w) => w.id === wid);
    if (this.realMode) {
      if (this.hasKdotool) {
        runCmd('kdotool', ['windowactivate', wid], 1000).catch(() => {});
      } else if (this.hasWmctrl) {
        runCmd('wmctrl', ['-i', '-a', wid], 1000).catch(() => {});
      }
    }
    if (!target) return false;
    for (const w of this.windows) w.focused = false;
    target.minimized = false;
    target.focused = true;
    this.currentDesktop = target.desktop;
    this.showDesktop = false;
    return true;
  }

  minimizeWindow(wid: string): boolean {
    const target = this.windows.find((w) => w.id === wid);
    if (this.realMode) {
      if (this.hasKdotool) {
        runCmd('kdotool', ['windowminimize', wid], 1000).catch(() => {});
      } else if (this.hasWmctrl) {
        runCmd('wmctrl', ['-i', '-r', wid, '-b', 'toggle,hidden'], 1000).catch(() => {});
      }
    }
    if (!target) return false;
    target.minimized = !target.minimized;
    if (target.minimized) target.focused = false;
    return true;
  }

  moveWindow(wid: string, desktop?: number, monitorId?: string): boolean {
    const target = this.windows.find((w) => w.id === wid);
    if (!target) return false;
    if (typeof desktop === 'number' && desktop >= 1 && desktop <= this.desktopCount) {
      target.desktop = desktop;
      if (this.realMode) {
        if (this.hasKdotool) {
          runCmd('kdotool', ['set_desktop_for_window', wid, String(desktop)], 1000).catch(() => {});
        } else if (this.hasWmctrl) {
          runCmd('wmctrl', ['-i', '-r', wid, '-t', String(desktop - 1)], 1000).catch(() => {});
        }
      }
    }
    if (monitorId && this.monitors.some((m) => m.id === monitorId)) {
      target.monitorId = monitorId;
    }
    return true;
  }

  closeWindow(wid: string): boolean {
    if (this.realMode) {
      if (this.hasKdotool) {
        runCmd('kdotool', ['windowclose', wid], 1000).catch(() => {});
      } else if (this.hasWmctrl) {
        runCmd('wmctrl', ['-i', '-c', wid], 1000).catch(() => {});
      }
    }
    const idx = this.windows.findIndex((w) => w.id === wid);
    if (idx === -1) return false;
    this.windows.splice(idx, 1);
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

  closeAllWindows(): number {
    const count = this.windows.length;
    if (this.realMode) {
      for (const w of this.windows) {
        if (this.hasKdotool) runCmd('kdotool', ['windowclose', w.id], 800).catch(() => {});
        else if (this.hasWmctrl) runCmd('wmctrl', ['-i', '-c', w.id], 800).catch(() => {});
      }
    }
    this.windows = [];
    this.tray.lastEvent = 'Tutte le finestre chiuse';
    return count;
  }

  warpCursor(monitorId: string, x: number, y: number): void {
    const mon = this.monitors.find((m) => m.id === monitorId);
    if (!mon) return;
    const nx = Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0.5));
    const ny = Math.max(0, Math.min(1, Number.isFinite(y) ? y : 0.5));
    this.cursor = { monitorId, x: nx, y: ny };
    if (this.realMode && whichCmd('ydotool')) {
      const absX = Math.round((mon.x || 0) + nx * mon.width);
      const absY = Math.round((mon.y || 0) + ny * mon.height);
      runCmd('ydotool', ['mousemove', '--absolute', '-x', String(absX), '-y', String(absY)], 800).catch(() => {});
    }
  }

  switchDesktop(dirOrIndex: 'prev' | 'next' | number): number {
    if (typeof dirOrIndex === 'number') {
      this.currentDesktop = Math.max(1, Math.min(this.desktopCount, Math.round(dirOrIndex)));
      if (this.realMode && this.qdbusBin) {
        runCmd(this.qdbusBin, ['org.kde.KWin', '/KWin', 'setCurrentDesktop', String(this.currentDesktop)], 800).catch(() => {});
      }
    } else if (dirOrIndex === 'prev') {
      this.currentDesktop = ((this.currentDesktop - 2 + this.desktopCount) % this.desktopCount) + 1;
      if (this.realMode && this.qdbusBin) {
        runCmd(this.qdbusBin, ['org.kde.KWin', '/KWin', 'previousDesktop'], 800).catch(() => {});
      }
    } else {
      this.currentDesktop = (this.currentDesktop % this.desktopCount) + 1;
      if (this.realMode && this.qdbusBin) {
        runCmd(this.qdbusBin, ['org.kde.KWin', '/KWin', 'nextDesktop'], 800).catch(() => {});
      }
    }
    this.overview = false;
    return this.currentDesktop;
  }

  toggleOverview(): void {
    this.overview = !this.overview;
    if (this.realMode && this.qdbusBin) {
      runCmd(this.qdbusBin, ['org.kde.kglobalaccel', '/component/kwin', 'invokeShortcut', 'Overview'], 800).catch(() => {});
    }
  }

  toggleShowDesktop(): void {
    this.showDesktop = !this.showDesktop;
    if (this.realMode && this.qdbusBin) {
      runCmd(this.qdbusBin, ['org.kde.kglobalaccel', '/component/kwin', 'invokeShortcut', 'Show Desktop'], 800).catch(() => {});
    }
  }

  setPcTheme(theme: 'dark' | 'light'): void {
    this.pcTheme = theme;
    if (this.realMode && whichCmd('plasma-apply-colorscheme')) {
      runCmd('plasma-apply-colorscheme', [theme === 'light' ? 'BreezeLight' : 'BreezeDark'], 2500).catch(() => {});
    }
  }

  setBrightness(val: number): number {
    this.brightness = Math.max(5, Math.min(100, Math.round(Number(val) || 0)));
    if (this.realMode && this.hasBright) {
      runCmd('brightnessctl', ['set', `${this.brightness}%`], 900).catch(() => {});
    }
    return this.brightness;
  }

  setPowerProfile(profile: PowerProfile): void {
    this.powerProfile = profile;
    if (this.realMode && this.hasPowerProf) {
      runCmd('powerprofilesctl', ['set', profile], 1200).catch(() => {});
    }
  }

  async setDisplayMode(mode: DisplayMode): Promise<void> {
    this.displayMode = mode;
    if (!this.realMode) {
      if (mode === 'primary') {
        this.monitors = [{ id: 'mon-1', name: 'Display Principale', width: 1920, height: 1080, primary: true }];
        this.cursor.monitorId = 'mon-1';
      } else if (mode === 'secondary') {
        this.monitors = [{ id: 'mon-2', name: 'Monitor Esterno HDMI', width: 2560, height: 1440, primary: true }];
        this.cursor.monitorId = 'mon-2';
      } else {
        this.monitors = [
          { id: 'mon-1', name: 'Display Principale', width: 1920, height: 1080, primary: true },
          {
            id: 'mon-2',
            name: mode === 'duplicate' ? 'Monitor Esterno (Duplicato)' : 'Monitor Esterno HDMI',
            width: 2560,
            height: 1440,
            primary: false,
          },
        ];
      }
      return;
    }

    if (!this.hasKscreen) return;
    const res = await runCmd('kscreen-doctor', ['-j'], 1500);
    if (res.code !== 0 || !res.stdout) return;
    try {
      const parsed = JSON.parse(res.stdout) as { outputs?: Array<Record<string, unknown>> };
      const connected = (parsed.outputs || []).filter((o) => Boolean(o.connected));
      if (connected.length < 2) return;
      const pri = connected.find((o) => /edp/i.test(String(o.name || ''))) || connected[0];
      const sec = connected.find((o) => o.name !== pri.name) || connected[1];
      const pName = String(pri.name);
      const sName = String(sec.name);
      if (mode === 'primary') {
        await runCmd('kscreen-doctor', [`output.${pName}.enable`, `output.${sName}.disable`], 2500);
      } else if (mode === 'secondary') {
        await runCmd('kscreen-doctor', [`output.${sName}.enable`, `output.${pName}.disable`], 2500);
      } else if (mode === 'duplicate') {
        await runCmd('kscreen-doctor', [`output.${pName}.enable`, `output.${sName}.enable`, `output.${pName}.position.0,0`, `output.${sName}.position.0,0`], 2500);
      } else {
        await runCmd('kscreen-doctor', [`output.${pName}.enable`, `output.${sName}.enable`, `output.${pName}.position.0,0`, `output.${sName}.right-of.${pName}`], 2500);
      }
      await this.refreshMonitors();
    } catch {
      // ignore kscreen errors
    }
  }

  async wifiToggle(): Promise<void> {
    this.wifiEnabled = !this.wifiEnabled;
    if (this.realMode && this.hasNmcli) {
      await runCmd('nmcli', ['radio', 'wifi', this.wifiEnabled ? 'on' : 'off'], 2000);
      await this.refreshNetwork();
    }
  }

  async wifiConnect(id: string): Promise<void> {
    this.wifiEnabled = true;
    for (const n of this.wifiNetworks) n.connected = n.id === id;
    if (this.realMode && this.hasNmcli && id) {
      await runCmd('nmcli', ['radio', 'wifi', 'on'], 1500);
      await runCmd('nmcli', ['dev', 'wifi', 'connect', id], 6000);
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
      await runCmd('nmcli', ['connection', willConnect ? 'up' : 'down', id], 5000);
      await this.refreshNetwork();
    }
  }

  async btToggle(): Promise<void> {
    this.bluetoothEnabled = !this.bluetoothEnabled;
    if (this.realMode && this.hasBt) {
      await runCmd('bluetoothctl', ['power', this.bluetoothEnabled ? 'on' : 'off'], 2000);
      await this.refreshBluetooth();
    }
  }

  async btConnect(id: string): Promise<void> {
    const dev = this.bluetoothDevices.find((d) => d.id === id);
    if (!dev) return;
    const willConnect = !dev.connected;
    dev.connected = willConnect;
    if (this.realMode && this.hasBt) {
      await runCmd('bluetoothctl', [willConnect ? 'connect' : 'disconnect', id], 6000);
      await this.refreshBluetooth();
    }
  }

  cancelPrintJob(jobId: string): boolean {
    if (this.realMode && whichCmd('cancel')) {
      runCmd('cancel', [jobId], 1500).catch(() => {});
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
      if (whichCmd(bin)) runCmd(bin, [printerId], 1500).catch(() => {});
    }
    return true;
  }

  addTestPrintJob(printerId: string): PrintJob | null {
    const p = this.printers.find((x) => x.id === printerId) ?? this.printers[0];
    if (!p) return null;
    if (this.realMode && whichCmd('lp')) {
      const tmp = path.join(os.tmpdir(), 'deskdeck-testprint.txt');
      fs.writeFileSync(tmp, `DeskDeck — Pagina di prova\nHost: ${this.settings.hostName}\nData: ${new Date().toISOString()}\n`, 'utf8');
      runCmd('lp', ['-d', p.id, tmp], 2000).catch(() => {});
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
      if (whichCmd('loginctl')) await runCmd('loginctl', ['lock-session'], 1500);
      else if (this.qdbusBin) await runCmd(this.qdbusBin, ['org.freedesktop.ScreenSaver', '/ScreenSaver', 'Lock'], 1500);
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
      cursor: this.cursor,
      desktopCount: this.desktopCount,
      currentDesktop: this.currentDesktop,
      overview: this.overview,
      showDesktop: this.showDesktop,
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
      tray: this.tray,
      remoteDevices: this.remoteDevices,
      settings: this.settings,
    };
  }
}
