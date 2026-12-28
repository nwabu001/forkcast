import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExecOptions, ExecResult, SpriteDriver } from './driver.ts';
import { id } from '../util.ts';

const MAX_OUT = 256_000;

/**
 * Folders on this machine stand in for Sprites. A checkpoint is a copy of the folder; a fork is a copy of a
 * checkpoint. Used for development and the test suite, so the whole lifecycle runs without Fly.io.
 */
export class LocalDriver implements SpriteDriver {
  readonly kind = 'local' as const;
  private root: string;
  constructor(dataDir: string) { this.root = path.join(dataDir, 'sprites'); }

  private home(name: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error(`Bad sprite name "${name}"`);
    return path.join(this.root, 'live', name);
  }
  private resolve(name: string, p: string) {
    const home = this.home(name);
    const full = path.resolve(home, p);
    if (full !== home && !full.startsWith(home + path.sep)) throw new Error(`Path escapes the sprite: ${p}`);
    return full;
  }

  async exists(name: string) { return fs.stat(this.home(name)).then(() => true, () => false); }
  async list(prefix: string) { return (await fs.readdir(path.join(this.root, 'live')).catch(() => [] as string[])).filter((n) => n.startsWith(prefix)); }
  async create(name: string) { await fs.mkdir(this.home(name), { recursive: true }); }

  exec(name: string, cmd: string, opts: ExecOptions = {}): Promise<ExecResult> {
    const cwd = this.resolve(name, opts.cwd ?? '.');
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn('bash', ['-c', cmd], {
        cwd, env: { ...process.env, ...opts.env, HOME: this.home(name), CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
        stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
      });
      let stdout = ''; let stderr = ''; let truncated = false;
      const add = (which: 'out' | 'err') => (b: Buffer) => {
        const s = b.toString('utf8');
        if (which === 'out') { if (stdout.length < MAX_OUT) stdout += s; else truncated = true; }
        else { if (stderr.length < MAX_OUT) stderr += s; else truncated = true; }
      };
      child.stdout.on('data', add('out')); child.stderr.on('data', add('err'));
      let killed = false;
      const kill = () => {
        killed = true;
        // Windows has no process groups to signal, so end the whole tree there.
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ }
      };
      const timer = setTimeout(() => { stderr += `\n[forkcast] command timed out after ${opts.timeoutMs} ms`; kill(); }, opts.timeoutMs ?? 120_000);
      const onAbort = () => kill();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code, sig) => {
        clearTimeout(timer); opts.signal?.removeEventListener('abort', onAbort);
        resolve({ code: killed ? 137 : code ?? (sig ? 137 : 1), stdout, stderr, truncated, ms: Date.now() - started });
      });
    });
  }

  async readFile(name: string, p: string) { return fs.readFile(this.resolve(name, p), 'utf8'); }
  async writeFile(name: string, p: string, content: string | Uint8Array) {
    const full = this.resolve(name, p);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }

  async checkpoint(name: string, _comment: string) {
    const cp = id('v');
    const dest = path.join(this.root, 'checkpoints', name, cp);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.cp(this.home(name), dest, { recursive: true, verbatimSymlinks: true });
    return cp;
  }

  async fork(source: string, checkpointId: string, newName: string) {
    const src = path.join(this.root, 'checkpoints', source, checkpointId);
    await fs.stat(src).catch(() => { throw new Error(`Checkpoint ${checkpointId} of ${source} not found`); });
    await fs.rm(this.home(newName), { recursive: true, force: true });
    await fs.cp(src, this.home(newName), { recursive: true, verbatimSymlinks: true });
  }

  async destroy(name: string) { await fs.rm(this.home(name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  async restrictEgress() { /* local folders have no network policy */ }
}
