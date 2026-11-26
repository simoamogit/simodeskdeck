import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { isRealHost, whichCmd } from './linuxEnv.js';

export class InputDeviceController {
  public ready = false;
  public error: string | null = null;
  public layout: string;
  private worker: ChildProcessWithoutNullStreams | null = null;
  private readonly realMode: boolean;

  constructor(layout = 'it', realMode = isRealHost()) {
    this.layout = layout;
    this.realMode = realMode;
  }

  start(): Promise<void> {
    if (!this.realMode) {
      this.ready = true;
      this.error = null;
      return Promise.resolve();
    }

    const scriptPath = path.resolve(process.cwd(), 'scripts', 'uinput_worker.py');
    if (!fs.existsSync(scriptPath)) {
      this.ready = false;
      this.error = 'Worker uinput mancante (scripts/uinput_worker.py)';
      return Promise.resolve();
    }

    const venvPy = path.resolve(process.cwd(), '.venv', 'bin', 'python');
    const pyBin = fs.existsSync(venvPy) ? venvPy : whichCmd('python3');
    if (!pyBin) {
      this.ready = false;
      this.error = 'python3 non trovato: installa python3 e python3-evdev';
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      const child = spawn(pyBin, [scriptPath], {
        env: { ...process.env, DESKDECK_LAYOUT: this.layout },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.worker = child;

      const rl = readline.createInterface({ input: child.stdout });
      rl.once('line', (line) => {
        try {
          const msg = JSON.parse(line);
          this.ready = Boolean(msg.ready);
          this.error = msg.error ? String(msg.error) : null;
        } catch {
          this.ready = false;
          this.error = line || 'Errore avvio uinput';
        }
        if (this.ready) {
          console.log(`[input] mouse e tastiera virtuali attivi (layout: ${this.layout})`);
        } else {
          console.warn(`[input] non disponibile: ${this.error}`);
        }
        done();
      });

      child.stderr.on('data', (d) => {
        const msg = d.toString().trim();
        if (msg && !this.ready) {
          this.error = msg;
        }
      });

      child.on('exit', (code) => {
        if (this.worker === child) this.worker = null;
        if (!resolved) {
          this.ready = false;
          if (!this.error) this.error = `Worker uinput terminato (codice ${code})`;
          console.warn(`[input] ${this.error}`);
          done();
        } else {
          this.ready = false;
          this.error = `Dispositivo virtuale disconnesso (codice ${code})`;
        }
      });

      setTimeout(() => {
        if (!resolved) {
          this.ready = false;
          this.error = 'Timeout inizializzazione /dev/uinput';
          done();
        }
      }, 2500);
    });
  }

  setLayout(layout: string): void {
    this.layout = layout;
    this.send({ t: 'layout', layout });
  }

  send(msg: Record<string, unknown>): void {
    if (!this.realMode || !this.ready || !this.worker || !this.worker.stdin.writable) return;
    try {
      this.worker.stdin.write(JSON.stringify(msg) + '\n');
    } catch {
      // ignore broken pipe
    }
  }

  combo(c: string): void {
    this.send({ t: 'combo', c });
  }

  key(k: string, mods?: string[]): void {
    this.send({ t: 'key', k, mods: mods || [] });
  }

  text(s: string): void {
    this.send({ t: 'text', s });
  }

  releaseAll(): void {
    this.send({ t: 'release_all' });
  }

  stop(): void {
    if (this.worker) {
      try {
        this.worker.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }
}
