import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SESSION_VARS = [
  'WAYLAND_DISPLAY',
  'DISPLAY',
  'XAUTHORITY',
  'XDG_SESSION_TYPE',
  'XDG_CURRENT_DESKTOP',
  'XDG_SESSION_DESKTOP',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_DATA_DIRS',
  'XDG_RUNTIME_DIR',
] as const;

export function importSessionEnv(): string[] {
  if (process.platform !== 'linux') return [];
  const imported: string[] = [];
  try {
    const out = execFileSync('systemctl', ['--user', 'show-environment'], {
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      const key = line.slice(0, idx);
      const val = line.slice(idx + 1);
      if ((SESSION_VARS as readonly string[]).includes(key) && val && !process.env[key]) {
        process.env[key] = val;
        imported.push(key);
      }
    }
  } catch {
    // systemctl --user non disponibile (es. container)
  }

  if (!process.env.XDG_RUNTIME_DIR && typeof process.getuid === 'function') {
    const uid = process.getuid();
    const candidate = `/run/user/${uid}`;
    if (fs.existsSync(candidate)) {
      process.env.XDG_RUNTIME_DIR = candidate;
      imported.push('XDG_RUNTIME_DIR');
    }
  }

  if (!process.env.WAYLAND_DISPLAY && process.env.XDG_RUNTIME_DIR) {
    try {
      const entries = fs.readdirSync(process.env.XDG_RUNTIME_DIR);
      const sock = entries
        .filter((n) => /^wayland-\d+$/.test(n) && !n.endsWith('.lock'))
        .sort()[0];
      if (sock) {
        process.env.WAYLAND_DISPLAY = sock;
        imported.push('WAYLAND_DISPLAY');
      }
    } catch {
      // ignore
    }
  }

  if (!process.env.DBUS_SESSION_BUS_ADDRESS && process.env.XDG_RUNTIME_DIR) {
    const bus = path.join(process.env.XDG_RUNTIME_DIR, 'bus');
    if (fs.existsSync(bus)) {
      process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`;
      imported.push('DBUS_SESSION_BUS_ADDRESS');
    }
  }

  return imported;
}

export const IMPORTED_SESSION_ENV = importSessionEnv();

export function isRealHost(): boolean {
  if (process.env.DESKDECK_DEMO === '1' || process.env.DESKDECK_MODE === 'demo') return false;
  if (process.env.DESKDECK_REAL === '1' || process.env.DESKDECK_MODE === 'real') return true;
  if (process.platform !== 'linux') return false;

  const hasDisplay = Boolean(
    process.env.WAYLAND_DISPLAY ||
      process.env.DISPLAY ||
      process.env.XDG_CURRENT_DESKTOP ||
      process.env.DBUS_SESSION_BUS_ADDRESS
  );
  if (hasDisplay) return true;

  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return uid !== 0 && fs.existsSync('/etc/debian_version');
}

export function expandHome(p: string): string {
  const home = os.homedir();
  if (!p || p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return path.resolve(p);
}

export function collapseHome(absPath: string): string {
  const home = path.resolve(os.homedir());
  const norm = path.resolve(absPath);
  if (norm === home) return '~';
  if (norm.startsWith(home + path.sep)) {
    return '~/' + norm.slice(home.length + 1).split(path.sep).join('/');
  }
  return norm;
}

export function getLanIp(): string {
  const ifs = os.networkInterfaces();
  const candidates: Array<{ name: string; address: string; score: number }> = [];
  for (const [name, list] of Object.entries(ifs)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      let score = 1;
      if (/^(wl|wlan|wifi)/i.test(name)) score = 10;
      else if (/^(en|eth)/i.test(name)) score = 8;
      else if (/^(docker|br-|veth|virbr|tun|wg|tailscale)/i.test(name)) score = 0;
      candidates.push({ name, address: info.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address || '127.0.0.1';
}

export function whichCmd(bin: string): string | null {
  const pathEnv = process.env.PATH || '/usr/local/bin:/usr/bin:/bin';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, bin);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch {
      // continue
    }
  }
  return null;
}

export async function runCmd(
  bin: string,
  args: string[],
  timeoutMs = 4000,
  input?: string | Buffer,
  extraEnv?: Record<string, string>
): Promise<{ stdout: string; stderr: string; code: number }> {
  const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
  try {
    if (input !== undefined) {
      return await new Promise((resolve) => {
        const child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve({ stdout: Buffer.concat(outChunks).toString('utf8'), stderr: 'timeout', code: 124 });
        }, timeoutMs);
        child.stdout.on('data', (c) => outChunks.push(c));
        child.stderr.on('data', (c) => errChunks.push(c));
        child.on('error', (e) => {
          clearTimeout(timer);
          resolve({ stdout: '', stderr: e.message, code: 127 });
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({
            stdout: Buffer.concat(outChunks).toString('utf8'),
            stderr: Buffer.concat(errChunks).toString('utf8'),
            code: code ?? 1,
          });
        });
        child.stdin.write(input);
        child.stdin.end();
      });
    }
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env,
    });
    return { stdout: String(stdout || ''), stderr: String(stderr || ''), code: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; message?: string };
    return {
      stdout: String(e.stdout || ''),
      stderr: String(e.stderr || e.message || ''),
      code: typeof e.code === 'number' ? e.code : 1,
    };
  }
}

export interface XdgUserDirs {
  documents?: string;
  download?: string;
  pictures?: string;
  videos?: string;
  desktop?: string;
  music?: string;
}

export function resolveXdgUserDirs(home = os.homedir()): XdgUserDirs {
  const result: XdgUserDirs = {};
  try {
    const cfg = path.join(home, '.config', 'user-dirs.dirs');
    if (fs.existsSync(cfg)) {
      const txt = fs.readFileSync(cfg, 'utf8');
      const mapKey: Record<string, keyof XdgUserDirs> = {
        XDG_DOCUMENTS_DIR: 'documents',
        XDG_DOWNLOAD_DIR: 'download',
        XDG_PICTURES_DIR: 'pictures',
        XDG_VIDEOS_DIR: 'videos',
        XDG_DESKTOP_DIR: 'desktop',
        XDG_MUSIC_DIR: 'music',
      };
      for (const line of txt.split(/\r?\n/)) {
        const m = line.match(/^(XDG_[A-Z_]+_DIR)="?(.*)"?$/);
        if (!m) continue;
        const prop = mapKey[m[1]];
        if (!prop) continue;
        let val = m[2].replace(/^"|"$/g, '').replace(/\$HOME/g, home);
        if (!path.isAbsolute(val)) val = path.join(home, val);
        if (val && fs.existsSync(val)) {
          result[prop] = val;
        }
      }
    }
  } catch {
    // ignore
  }

  const fallbacks: Array<[keyof XdgUserDirs, string[]]> = [
    ['documents', ['Documenti', 'Documents']],
    ['download', ['Scaricati', 'Downloads']],
    ['pictures', ['Immagini', 'Pictures']],
    ['videos', ['Video', 'Videos']],
    ['desktop', ['Scrivania', 'Desktop']],
    ['music', ['Musica', 'Music']],
  ];
  for (const [key, names] of fallbacks) {
    if (!result[key]) {
      for (const name of names) {
        const p = path.join(home, name);
        if (fs.existsSync(p)) {
          result[key] = p;
          break;
        }
      }
    }
  }
  return result;
}

export function ensureHttpsCert(
  configDir: string,
  lanIp: string,
  hostName: string
): { key: string; cert: string } | null {
  const tlsDir = path.join(configDir, 'tls');
  const keyPath = path.join(tlsDir, 'key.pem');
  const certPath = path.join(tlsDir, 'cert.pem');
  const metaPath = path.join(tlsDir, 'san.txt');

  const safeHost = hostName.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase() || 'deskdeck';
  const san = `DNS:localhost,DNS:${safeHost},DNS:${safeHost}.local,IP:127.0.0.1${lanIp && lanIp !== '0.0.0.0' ? `,IP:${lanIp}` : ''}`;

  try {
    if (
      fs.existsSync(keyPath) &&
      fs.existsSync(certPath) &&
      fs.existsSync(metaPath) &&
      fs.readFileSync(metaPath, 'utf8').trim() === san
    ) {
      return {
        key: fs.readFileSync(keyPath, 'utf8'),
        cert: fs.readFileSync(certPath, 'utf8'),
      };
    }

    const openssl = whichCmd('openssl');
    if (!openssl) return null;
    fs.mkdirSync(tlsDir, { recursive: true, mode: 0o700 });

    const confPath = path.join(tlsDir, 'openssl.cnf');
    fs.writeFileSync(
      confPath,
      `[req]
distinguished_name = dn
x509_extensions = v3_req
prompt = no

[dn]
CN = ${safeHost}.local

[v3_req]
subjectAltName = ${san}
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
`,
      'utf8'
    );

    execFileSync(
      openssl,
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '825', '-config', confPath],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 }
    );
    fs.chmodSync(keyPath, 0o600);
    fs.writeFileSync(metaPath, san, 'utf8');
    return {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
    };
  } catch {
    return null;
  }
}

export function runCmdSync(bin: string, args: string[], timeoutMs = 3000): { stdout: string; code: number } {
  try {
    const stdout = execFileSync(bin, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { stdout: stdout || '', code: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; status?: number };
    return { stdout: String(e.stdout || ''), code: typeof e.status === 'number' ? e.status : 1 };
  }
}

export function getLogFile(): string {
  const dir = path.join(os.homedir(), '.cache', 'deskdeck');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'apps.log');
}

export function spawnDetachedWithLog(bin: string, args: string[], cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const logPath = getLogFile();
    let fd: number;
    try {
      fd = fs.openSync(logPath, 'a');
      fs.writeSync(fd, `\n=== ${bin} ${args.join(' ')} ===\n`);
    } catch {
      fd = -1;
    }

    let child;
    try {
      child = spawn(bin, args, {
        cwd: cwd || undefined,
        env: process.env,
        detached: true,
        stdio: fd >= 0 ? ['ignore', fd, fd] : 'ignore',
      });
    } catch (err) {
      if (fd >= 0) fs.closeSync(fd);
      reject(err);
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.unref();
        if (fd >= 0) try { fs.closeSync(fd); } catch { /* ignore */ }
        resolve();
      }
    }, 900);

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (fd >= 0) try { fs.closeSync(fd); } catch { /* ignore */ }
        reject(err);
      }
    });

    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (fd >= 0) try { fs.closeSync(fd); } catch { /* ignore */ }
        if (code === 0 || code === null) resolve();
        else reject(new Error(`${path.basename(bin)} terminato con codice ${code}`));
      }
    });
  });
}

export interface PersistedConfig {
  pairedTokens: string[];
  pinnedIds?: string[];
  settings?: {
    hostName?: string;
    port?: number;
    pdfRoots?: string;
    pdfApp?: string;
    keyboardLayout?: string;
    wizardDone?: boolean;
    https?: boolean;
  };
}

export class ConfigStore {
  public readonly dir: string;
  public readonly file: string;
  public data: PersistedConfig = { pairedTokens: [] };

  constructor(customDir?: string) {
    this.dir = customDir || path.join(os.homedir(), '.config', 'deskdeck');
    this.file = path.join(this.dir, 'config.json');
    this.load();
  }

  load(): void {
    try {
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          this.data = {
            pairedTokens: Array.isArray(parsed.pairedTokens) ? parsed.pairedTokens.map(String) : [],
            pinnedIds: Array.isArray(parsed.pinnedIds) ? parsed.pinnedIds.map(String) : undefined,
            settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : undefined,
          };
        }
      }
    } catch {
      this.data = { pairedTokens: [] };
    }
  }

  save(): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // non-fatal in read-only environments
    }
  }
}
