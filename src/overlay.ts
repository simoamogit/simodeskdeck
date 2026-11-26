import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { isRealHost, whichCmd } from './linuxEnv.js';

export class PresentationOverlayController {
  public ready = false;
  public backend: string | null = null;
  public error: string | null = null;
  private worker: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<boolean> | null = null;
  private readonly realMode: boolean;

  constructor(realMode = isRealHost()) {
    this.realMode = realMode;
  }

  private async ensureWorker(): Promise<boolean> {
    if (!this.realMode) return true;
    if (this.worker && this.ready && this.worker.stdin.writable) return true;
    if (this.starting) return this.starting;

    this.starting = new Promise<boolean>((resolve) => {
      const scriptPath = path.resolve(process.cwd(), 'scripts', 'overlay_worker.py');
      const pyBin = whichCmd('python3');
      if (!fs.existsSync(scriptPath) || !pyBin) {
        this.error = 'python3 o overlay_worker.py mancante';
        this.starting = null;
        resolve(false);
        return;
      }

      const child = spawn(pyBin, [scriptPath], {
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.worker = child;
      let done = false;
      const finish = (ok: boolean) => {
        if (!done) {
          done = true;
          this.starting = null;
          resolve(ok);
        }
      };

      const rl = readline.createInterface({ input: child.stdout });
      rl.once('line', (line) => {
        try {
          const msg = JSON.parse(line);
          this.ready = Boolean(msg.ready);
          this.backend = msg.backend ? String(msg.backend) : null;
          this.error = msg.error ? String(msg.error) : null;
        } catch {
          this.ready = false;
          this.error = line || 'Errore overlay';
        }
        finish(this.ready);
      });

      child.on('exit', () => {
        if (this.worker === child) this.worker = null;
        this.ready = false;
        finish(false);
      });

      setTimeout(() => {
        if (!done) {
          this.error = 'Timeout avvio overlay presentazione';
          finish(false);
        }
      }, 2200);
    });

    return this.starting;
  }

  async send(cmd: Record<string, unknown>): Promise<boolean> {
    if (!this.realMode) return true;
    const ok = await this.ensureWorker();
    if (!ok || !this.worker || !this.worker.stdin.writable) return false;
    try {
      this.worker.stdin.write(JSON.stringify(cmd) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  stop(): void {
    if (this.worker) {
      try {
        this.worker.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
        this.worker.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }
}
