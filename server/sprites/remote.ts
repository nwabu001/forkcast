import type { ExecOptions, ExecResult, SpriteDriver } from './driver.ts';
import type { Config } from '../config.ts';
import type { Gateway } from '../gateway.ts';
import { HttpError, id, retry, retryAfterMs, shellQuote, sleep } from '../util.ts';

const HOME = '/home/sprite';
const MAX_FILE = 10 * 1024 * 1024;

type Event = Record<string, unknown>;

/**
 * Real Fly.io Sprites, through the Sprites REST API (version 2026-12-01, Sprites 2).
 * Preferred path: the "sprites-api" Custom API connector, which holds a scoped Sprites token outside the Sprite.
 * Fallback: SPRITES_TOKEN on the orchestrator (a scoped child token, name prefix "fc-").
 */
export class RemoteDriver implements SpriteDriver {
  readonly kind = 'sprites' as const;
  /** How often to check that a deleted Sprite is gone. Tests make it shorter. */
  pollMs = 1000;
  private cfg: Config; private gw: Gateway;
  constructor(cfg: Config, gw: Gateway) { this.cfg = cfg; this.gw = gw; }

  private async call(method: string, p: string, body?: string | Blob, headers: Record<string, string> = {}, timeoutMs = 120_000, signal?: AbortSignal): Promise<Response> {
    const h: Record<string, string> = { 'Sprites-Api-Version': this.cfg.apiVersion, ...headers };
    const init = { method, body, headers: h, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) };
    const prefix = process.env.FORKCAST_SPRITES_PATH_PREFIX ?? '/v1';
    if (this.cfg.spritesToken) {
      h.authorization = `Bearer ${this.cfg.spritesToken}`;
      return fetch(this.cfg.spritesApi + p, init);
    }
    return this.gw.fetch('sprites-api', prefix + p, init);
  }

  private async fail(r: Response, what: string): Promise<never> {
    throw new HttpError(r.status, await r.text(), what, retryAfterMs(r.headers));
  }

  private async json<T>(method: string, p: string, body?: unknown, what = `${method} ${p}`): Promise<T> {
    return retry(async () => {
      const r = await this.call(method, p, body === undefined ? undefined : JSON.stringify(body), { 'content-type': 'application/json' });
      if (!r.ok) return this.fail(r, what);
      const text = await r.text();
      return (text ? JSON.parse(text) : {}) as T;
    }, { tries: 5, baseMs: 1000 });
  }

  /** Exec, checkpoint and fork answer with one JSON event per line. Failures can arrive after HTTP 200, as an error event. */
  private async events(p: string, body: unknown, what: string, signal?: AbortSignal): Promise<Event[]> {
    const r = await this.call('POST', p, JSON.stringify(body), { 'content-type': 'application/json' }, 660_000, signal);
    if (!r.ok) return this.fail(r, what);
    return (await r.text()).split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) as Event; } catch { return { type: 'info', data: l }; } });
  }

  async exists(name: string) {
    return retry(async () => {
      const r = await this.call('GET', `/sprites/${name}`);
      if (r.status === 404) return false;
      if (!r.ok) return this.fail(r, `Looking up sprite ${name}`);
      return ((await r.json()) as { status?: string }).status !== 'deleting';
    });
  }

  async list(prefix: string) {
    const j = await this.json<{ sprites?: { name: string; status?: string }[] }>('GET', `/sprites?prefix=${encodeURIComponent(prefix)}`, undefined, 'Listing sprites');
    return (j.sprites ?? []).filter((s) => s.name.startsWith(prefix) && s.status !== 'deleting').map((s) => s.name);
  }

  async create(name: string) {
    await this.json('POST', '/sprites', { name, labels: ['forkcast'], wait_for_capacity: true }, `Creating sprite ${name}`);
  }

  async exec(name: string, cmd: string, opts: ExecOptions = {}): Promise<ExecResult> {
    return this.command(name, cmd, opts, 256_000);
  }

  private async command(name: string, cmd: string, opts: ExecOptions, maxOutput: number): Promise<ExecResult> {
    const started = Date.now();
    const cwd = opts.cwd ? `${HOME}/${opts.cwd}` : HOME;
    const envs = Object.entries(opts.env ?? {}).map(([k, v]) => `export ${k}=${shellQuote(v)};`).join(' ');
    const timeout = Math.min(opts.timeoutMs ?? 120_000, 600_000);
    const what = `Running a command in ${name}`;
    const events = await retry(() => this.events(`/sprites/${name}/exec`, {
      argv: ['bash', '-c', `cd ${shellQuote(cwd)} && export CI=1 NO_COLOR=1 FORCE_COLOR=0; ${envs} ${cmd}`],
      timeout_ms: timeout, stream: false, max_output_bytes: maxOutput,
    }, what, opts.signal), { tries: 4, baseMs: 1000, signal: opts.signal, isRetryable: refusedBeforeRunning });
    const err = events.find((e) => e.type === 'error');
    // A command that ran too long is a result the agent should see, not a failure of the Sprite.
    if (err && eventCode(err) === 'exec_timeout') return { code: 137, stdout: '', stderr: `[forkcast] command timed out after ${timeout} ms`, truncated: false, ms: Date.now() - started };
    if (err) throw new Error(`${what}: ${eventMessage(err)}`);
    const done = events.findLast((e) => e.type === 'exec');
    if (!done) throw new Error(`${what}: the connection ended before the command finished`);
    return { code: Number(done.exit_status ?? 1), stdout: String(done.stdout ?? ''), stderr: String(done.stderr ?? ''), truncated: Boolean(done.truncated), ms: Date.now() - started };
  }

  /** There is no read endpoint in this API version, so files are read with a command. */
  async readFile(name: string, p: string) {
    const r = await this.command(name, `cat -- ${shellQuote(p)}`, {}, MAX_FILE);
    if (r.code !== 0) throw new Error(`Could not read ${p}: ${r.stderr.trim() || `exit code ${r.code}`}`);
    if (r.truncated) throw new Error(`${p} is too large to read (over ${MAX_FILE / 1024 / 1024} MB).`);
    return r.stdout;
  }

  /** The API writes files as root. Upload to a temporary path, then let the sprite user write the real file. */
  async writeFile(name: string, p: string, content: string | Uint8Array) {
    const tmp = `/tmp/forkcast-${id()}`;
    await retry(async () => {
      const r = await this.call('PUT', `/sprites/${name}/fs/write?path=${encodeURIComponent(tmp)}&mode=0644`,
        typeof content === 'string' ? content : new Blob([content as Uint8Array<ArrayBuffer>]), { 'content-type': 'application/octet-stream' });
      if (!r.ok) await this.fail(r, `Writing ${p}`);
    });
    const r = await this.command(name, `mkdir -p -- "$(dirname -- ${shellQuote(p)})" && cat ${tmp} > ${shellQuote(p)}; code=$?; rm -f ${tmp} 2>/dev/null || sudo -n rm -f ${tmp} 2>/dev/null; exit $code`, {}, 4_000);
    if (r.code !== 0) throw new Error(`Could not write ${p}: ${r.stderr.trim() || `exit code ${r.code}`}`);
  }

  async checkpoint(name: string, comment: string) {
    const what = `Checkpointing ${name}`;
    const events = await retry(() => this.events(`/sprites/${name}/checkpoint`, { comment }, what), { tries: 4, baseMs: 2000, isRetryable: refusedBeforeRunning });
    const err = events.find((e) => e.type === 'error');
    if (err) throw new Error(`${what}: ${eventMessage(err)}`);
    const done = events.find((e) => e.type === 'complete');
    const fromEvent = String(done?.id ?? done?.checkpoint_id ?? '') || /\b(v\d+)\b/.exec(String(done?.data ?? ''))?.[1];
    if (fromEvent) return fromEvent;
    const list = await this.json<{ id: string }[] | null>('GET', `/sprites/${name}/checkpoints`);
    const newest = (list ?? []).filter((c) => /^v\d+$/.test(c.id)).sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1)))[0];
    if (!newest) throw new Error(`Checkpoint of ${name} finished but no checkpoint is listed`);
    return newest.id;
  }

  async fork(source: string, checkpointId: string, newName: string) {
    const what = `Forking ${source}@${checkpointId}`;
    const events = await retry(() => this.events(`/sprites/${source}/fork`, { id: checkpointId, new_sprite_name: newName }, what),
      { tries: 6, baseMs: 2000, isRetryable: (e) => refusedBeforeRunning(e) || /fork_source_busy|name_being_deleted/.test((e as HttpError).body ?? '') });
    const err = events.find((e) => e.type === 'error');
    if (err) throw new Error(`${what}: ${eventMessage(err)}`);
    if (!events.some((e) => e.type === 'fork') && !(await this.exists(newName))) throw new Error(`Fork ${newName} did not appear`);
  }

  async destroy(name: string) {
    await retry(async () => {
      const r = await this.call('DELETE', `/sprites/${name}`);
      if (!r.ok && r.status !== 404) await this.fail(r, `Destroying ${name}`);
    });
    // Deleting finishes in the background, and the Sprite counts toward the plan's limit until it has.
    for (let i = 0; i < 30; i++) {
      const r = await this.call('GET', `/sprites/${name}`);
      await r.body?.cancel();
      if (r.status === 404) return;
      await sleep(this.pollMs);
    }
  }

  async restrictEgress(name: string) {
    // Any rule closes everything the rules don't allow.
    await this.json('POST', `/sprites/${name}/policy/network`, { rules: [{ include: 'package-registries' }] }, `Setting the network policy on ${name}`);
  }
}

/** Safe to repeat only when the API refused the request outright: a command that may have started must not run twice. */
function refusedBeforeRunning(e: unknown) { return e instanceof HttpError && [429, 503].includes(e.status); }

function eventCode(e: Event) { return String((e.error as { code?: string } | undefined)?.code ?? e.code ?? ''); }
function eventMessage(e: Event) {
  const inner = e.error as { message?: string } | string | undefined;
  return String((typeof inner === 'object' ? inner?.message : inner) ?? e.message ?? e.data ?? 'unknown error');
}
