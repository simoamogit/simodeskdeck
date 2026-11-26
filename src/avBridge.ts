import { spawn, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import type { Writable } from 'node:stream';
import { isRealHost, runCmd, whichCmd } from './linuxEnv.js';

export class RemoteAvBridge {
  private readonly realMode: boolean;
  private micModuleId: string | null = null;
  private micFifo = '/tmp/deskdeck_mic.pcm';
  private micStream: fs.WriteStream | null = null;
  private ffmpegProc: ChildProcessByStdio<Writable, null, null> | null = null;
  public videoDevice: string | null = null;
  public statusNote: string | null = null;

  constructor(realMode = isRealHost()) {
    this.realMode = realMode;
  }

  async startMic(): Promise<{ ok: boolean; error?: string }> {
    if (!this.realMode) return { ok: true };
    if (!whichCmd('pactl')) {
      return { ok: false, error: 'pactl non disponibile per creare il microfono virtuale' };
    }
    try {
      if (!fs.existsSync(this.micFifo)) {
        await runCmd('mkfifo', [this.micFifo], 1000);
      }
      if (!this.micModuleId) {
        const res = await runCmd(
          'pactl',
          [
            'load-module',
            'module-pipe-source',
            'source_name=deskdeck_phone_mic',
            `file=${this.micFifo}`,
            'format=s16le',
            'rate=16000',
            'channels=1',
            'source_properties=device.description=Microfono_Telefono_DeskDeck',
          ],
          1500
        );
        if (res.code === 0 && /^\d+$/.test(res.stdout.trim())) {
          this.micModuleId = res.stdout.trim();
        }
      }
      if (!this.micStream) {
        this.micStream = fs.createWriteStream(this.micFifo, { flags: 'a' });
        this.micStream.on('error', () => {
          this.micStream = null;
        });
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  pushMicPcmBase64(b64: string): void {
    if (!this.realMode || !this.micStream) return;
    try {
      const buf = Buffer.from(b64, 'base64');
      if (buf.length > 0) this.micStream.write(buf);
    } catch {
      // ignore
    }
  }

  async stopMic(): Promise<void> {
    if (this.micStream) {
      try {
        this.micStream.end();
      } catch {
        // ignore
      }
      this.micStream = null;
    }
    if (this.realMode && this.micModuleId && whichCmd('pactl')) {
      await runCmd('pactl', ['unload-module', this.micModuleId], 1000).catch(() => {});
      this.micModuleId = null;
    }
  }

  private findLoopbackDevice(): string | null {
    try {
      const base = '/sys/class/video4linux';
      if (!fs.existsSync(base)) return null;
      for (const dev of fs.readdirSync(base)) {
        const namePath = `${base}/${dev}/name`;
        if (fs.existsSync(namePath)) {
          const name = fs.readFileSync(namePath, 'utf8').toLowerCase();
          if (name.includes('deskdeck') || name.includes('dummy') || name.includes('loopback')) {
            return `/dev/${dev}`;
          }
        }
      }
    } catch {
      // ignore
    }
    return fs.existsSync('/dev/video10') ? '/dev/video10' : null;
  }

  startWebcam(): { ok: boolean; device?: string; error?: string } {
    if (!this.realMode) return { ok: true, device: 'virtual' };
    const ff = whichCmd('ffmpeg');
    const dev = this.findLoopbackDevice();
    if (!ff || !dev) {
      const miss = !dev ? 'modulo kernel v4l2loopback (/dev/video10)' : 'ffmpeg';
      this.statusNote = `Anteprima salvata sul server; per usarla in Zoom/Meet attiva ${miss}`;
      return { ok: false, error: this.statusNote };
    }
    if (!this.ffmpegProc) {
      this.videoDevice = dev;
      const proc = spawn(
        ff,
        [
          '-f', 'image2pipe',
          '-vcodec', 'mjpeg',
          '-i', 'pipe:0',
          '-pix_fmt', 'yuyv422',
          '-f', 'v4l2',
          dev,
        ],
        { stdio: ['pipe', 'ignore', 'ignore'] }
      );
      proc.on('exit', () => {
        if (this.ffmpegProc === proc) this.ffmpegProc = null;
      });
      this.ffmpegProc = proc;
    }
    return { ok: true, device: dev };
  }

  pushWebcamJpegDataUrl(dataUrl: string): void {
    if (!this.realMode || !this.ffmpegProc || !this.ffmpegProc.stdin.writable) return;
    const m = dataUrl.match(/^data:image\/jpeg;base64,(.+)$/i);
    if (!m) return;
    try {
      this.ffmpegProc.stdin.write(Buffer.from(m[1], 'base64'));
    } catch {
      // ignore
    }
  }

  stopWebcam(): void {
    if (this.ffmpegProc) {
      try {
        this.ffmpegProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.ffmpegProc = null;
    }
  }

  async stopAll(): Promise<void> {
    this.stopWebcam();
    await this.stopMic();
  }
}
