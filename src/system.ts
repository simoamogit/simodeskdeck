export type PowerProfile = 'power-saver' | 'balanced' | 'performance';
export type DisplayMode = 'primary' | 'extend' | 'duplicate' | 'secondary';
export type AudioSinkId = 'headphones' | 'speakers' | 'hdmi';

export interface MonitorInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  primary: boolean;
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

export class SystemState {
  public micMuted = false;
  public dnd = false;
  public vpn = false;
  public nightLight = false;
  public pcTheme: 'dark' | 'light' = 'dark';
  public brightness = 80;
  public powerProfile: PowerProfile = 'balanced';
  public displayMode: DisplayMode = 'extend';

  public monitors: MonitorInfo[] = [
    { id: 'mon-1', name: 'Display Principale', width: 1920, height: 1080, primary: true },
    { id: 'mon-2', name: 'Monitor Esterno HDMI', width: 2560, height: 1440, primary: false },
  ];
  public cursor = { monitorId: 'mon-1', x: 0.5, y: 0.5 };

  public desktopCount = 4;
  public currentDesktop = 1;
  public overview = false;
  public showDesktop = false;

  public windows: WindowItem[] = [
    { id: 'win-1', appId: 'firefox', title: 'Mozilla Firefox — DeskDeck', desktop: 1, monitorId: 'mon-1', minimized: false, focused: true },
    { id: 'win-2', appId: 'vscode', title: 'Visual Studio Code — simodeskdeck', desktop: 1, monitorId: 'mon-2', minimized: false, focused: false },
    { id: 'win-3', appId: 'spotify', title: 'Spotify Premium', desktop: 2, monitorId: 'mon-1', minimized: false, focused: false },
    { id: 'win-4', appId: 'terminal', title: 'Konsole — bash', desktop: 1, monitorId: 'mon-1', minimized: true, focused: false },
  ];
  private winSeq = 5;

  public wifiEnabled = true;
  public wifiNetworks: NetworkDevice[] = [
    { id: 'wifi-1', name: 'Casa_Fibra_5G', connected: true, detail: 'Segnale ottimo' },
    { id: 'wifi-2', name: 'Studio_Ufficio', connected: false, detail: 'Salvata' },
    { id: 'wifi-3', name: 'Hotspot_Telefono', connected: false, detail: 'Disponibile' },
  ];

  public vpnProfiles: NetworkDevice[] = [
    { id: 'vpn-1', name: 'WireGuard Milano', connected: false, detail: 'EU-IT-1' },
    { id: 'vpn-2', name: 'Ufficio Aziendale', connected: false, detail: 'OpenVPN' },
  ];

  public bluetoothEnabled = true;
  public bluetoothDevices: NetworkDevice[] = [
    { id: 'bt-1', name: 'Sony WH-1000XM5', connected: true, detail: 'Audio • 85%' },
    { id: 'bt-2', name: 'Keychron K2 Pro', connected: true, detail: 'Tastiera' },
    { id: 'bt-3', name: 'Cassa JBL Flip', connected: false, detail: 'Associata' },
  ];

  public audioSinks: Array<{ id: AudioSinkId; name: string }> = [
    { id: 'headphones', name: 'Cuffie' },
    { id: 'speakers', name: 'Casse PC' },
    { id: 'hdmi', name: 'HDMI / TV' },
  ];
  public activeSink: AudioSinkId = 'headphones';

  public printers: PrinterInfo[] = [
    { id: 'prt-1', name: 'HP LaserJet Pro M404', status: 'In stampa', default: true },
    { id: 'prt-2', name: 'Epson EcoTank ET-2850', status: 'Pronta', default: false },
  ];
  public printJobs: PrintJob[] = [
    { id: 'job-101', printerId: 'prt-1', document: 'Contratto_Servizi_2026.pdf', pages: 3, status: 'In stampa' },
    { id: 'job-102', printerId: 'prt-1', document: 'Fattura_042_2026.pdf', pages: 1, status: 'In coda' },
  ];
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

  constructor(hostName: string, port: number) {
    this.settings = {
      hostName,
      port,
      pdfRoots: '~/Documenti:~/Scaricati',
      pdfApp: 'pdfcraft',
      keyboardLayout: 'it',
      wizardDone: false,
    };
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
      case 'toggle:mic-mute':
        this.micMuted = !this.micMuted;
        return { id, on: this.micMuted, label: this.micMuted ? 'Microfono disattivato' : 'Microfono attivo' };
      case 'toggle:dnd':
        this.dnd = !this.dnd;
        return { id, on: this.dnd, label: this.dnd ? 'Non disturbare attivo' : 'Non disturbare disattivato' };
      case 'toggle:vpn':
        this.vpn = !this.vpn;
        if (this.vpnProfiles.length) {
          if (this.vpn && !this.vpnProfiles.some((p) => p.connected)) {
            this.vpnProfiles[0].connected = true;
          } else if (!this.vpn) {
            for (const p of this.vpnProfiles) p.connected = false;
          }
        }
        return { id, on: this.vpn, label: this.vpn ? 'VPN connessa' : 'VPN disconnessa' };
      case 'toggle:nightlight':
        this.nightLight = !this.nightLight;
        return { id, on: this.nightLight, label: this.nightLight ? 'Luce notturna attiva' : 'Luce notturna disattivata' };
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
    }
    if (monitorId && this.monitors.some((m) => m.id === monitorId)) {
      target.monitorId = monitorId;
    }
    return true;
  }

  closeWindow(wid: string): boolean {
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
    this.windows = [];
    this.tray.lastEvent = 'Tutte le finestre chiuse';
    return count;
  }

  warpCursor(monitorId: string, x: number, y: number): void {
    if (!this.monitors.some((m) => m.id === monitorId)) return;
    this.cursor = {
      monitorId,
      x: Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0.5)),
      y: Math.max(0, Math.min(1, Number.isFinite(y) ? y : 0.5)),
    };
  }

  switchDesktop(dirOrIndex: 'prev' | 'next' | number): number {
    if (typeof dirOrIndex === 'number') {
      this.currentDesktop = Math.max(1, Math.min(this.desktopCount, Math.round(dirOrIndex)));
    } else if (dirOrIndex === 'prev') {
      this.currentDesktop = ((this.currentDesktop - 2 + this.desktopCount) % this.desktopCount) + 1;
    } else {
      this.currentDesktop = (this.currentDesktop % this.desktopCount) + 1;
    }
    this.overview = false;
    return this.currentDesktop;
  }

  setBrightness(val: number): number {
    this.brightness = Math.max(5, Math.min(100, Math.round(Number(val) || 0)));
    return this.brightness;
  }

  setPowerProfile(profile: PowerProfile): void {
    this.powerProfile = profile;
  }

  setDisplayMode(mode: DisplayMode): void {
    this.displayMode = mode;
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
  }

  cancelPrintJob(jobId: string): boolean {
    const idx = this.printJobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return false;
    this.printJobs.splice(idx, 1);
    return true;
  }

  togglePrinterPause(printerId: string): boolean {
    const p = this.printers.find((x) => x.id === printerId);
    if (!p) return false;
    p.status = p.status === 'In pausa' ? 'Pronta' : 'In pausa';
    return true;
  }

  addTestPrintJob(printerId: string): PrintJob | null {
    const p = this.printers.find((x) => x.id === printerId) ?? this.printers[0];
    if (!p) return null;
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
