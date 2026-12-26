import type { ExecOptions, ExecResult, SpriteDriver } from './driver.ts';
import type { Config } from '../config.ts';
import type { Gateway } from '../gateway.ts';
import { HttpError, retry, sleep } from '../util.ts';

const HOME = '/home/sprite';

/**
 * Real Fly.io Sprites, through the Sprites REST API (version 2026-12-01).
 * Preferred path: the "sprites-api" Custom API connector, which holds a scoped Sprites token outside the Sprite.
 * Fallback: SPRITES_TOKEN on the orchestrator (a scoped child token, name prefix "fc-").
 */
export class RemoteDriver implements SpriteDriver {
  readonly kind = 'sprites' as const;
  private cfg: Config; private gw: Gateway;
  constructor(cfg: Config, gw: Gateway) { this.cfg = cfg; this.gw = gw; }

  private async call(method: string, p: string, body?: BodyInit, headers: Record<string, string> = {}, timeoutMs = 120_000): Promise<Response> {
    const h: Record<string, string> = { 'Sprites-Api-Version': this.cfg.apiVersion, ...headers };
    const init: RequestInit = { method, body, headers: h, signal: AbortSignal.timeout(timeoutMs) };
    const prefix = process.env.FORKCAST_SPRITES_PATH_PREFIX ?? '/v1';
    if (this.cfg.spritesToken) {
      h.authorization = `Bearer ${this.cfg.spritesToken}`;
      return fetch(this.cfg.spritesApi + p, init);
    }
    return this.gw.fetch('sprites-api', prefix + p, init);
  }

  private async json<T>(method: string, p: string, body?: unknown, what = `${method} ${p}`): Promise<T> {
    return retry(async () => {
      const r = await this.call(method, p, body === undefined ? undefined : JSON.stringify(body), { 'content-type': 'application/json' });
      const text = await r.text();
      if (!r.ok) throw new HttpError(r.status, text, what);
      return (text ? JSON.parse(text) : {}) as T;
    });
  }

  /** Read an NDJSON progress stream until a complete or error event. */
  private async stream(method: string, p: string, body: unknown, what: string): Promise<Record<string, unknown>[]> {
    const r = await this.call(method, p, body === undefined ? undefined : JSON.stringify(body), { 'content-type': 'application/json' }, 600_000);
    const text = await r.text();
    if (!r.ok) throw new HttpError(r.status, text, what);
    const events = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return { type: 'info', data: l }; } });
    const err = events.find((e) => e.type === 'error');
    if (err) throw new Error(`${what}: ${String(err.error ?? err.data ?? 'failed')}`);
    return events;
  }

  async exists(name: string) {
    const r = await this.call('GET', `/sprites/${name}`);
    if (r.status === 404) return false;
    if (!r.ok) throw new HttpError(r.status, await r.text(), `Looking up sprite ${name}`);
    return true;
  }

  async create(name: string) {
    await this.json('POST', '/sprites', { name, labels: ['forkcast'], wait_for_capacity: true }, `Creating sprite ${name}`);
  }

  async exec(name: string, cmd: string, opts: ExecOptions = {}): Promise<ExecResult> {
    const started = Date.now();
    const cwd = opts.cwd ? `${HOME}/${opts.cwd}` : HOME;
    const envs = Object.entries(opts.env ?? {}).map(([k, v]) => `export ${k}=${JSON.stringify(v)};`).join(' ');
    const timeout = Math.min(opts.timeoutMs ?? 120_000, 600_000);
    const res = await retry(() => this.json<Record<string, unknown>>('POST', `/sprites/${name}/exec`, {
      argv: ['bash', '-c', `cd ${JSON.stringify(cwd)} && export CI=1 NO_COLOR=1 FORCE_COLOR=0; ${envs} ${cmd}`],
      timeout_ms: timeout, stream: false, max_output_bytes: 256_000,
    }, `Running a command in ${name}`), { signal: opts.signal });
    const ev = (res.type === 'exec' || 'exit_status' in res ? res : (res.event ?? res)) as Record<string, unknown>;
    if (ev.type === 'error') throw new Error(`Exec in ${name} failed: ${String(ev.error ?? ev.message ?? 'unknown error')}`);
    return {
      code: Number(ev.exit_status ?? ev.exit_code ?? ev.code ?? 1),
      stdout: String(ev.stdout ?? ''), stderr: String(ev.stderr ?? ''), truncated: Boolean(ev.truncated), ms: Date.now() - started,
    };
  }

  async readFile(name: string, p: string) {
    return retry(async () => {
      const r = await this.call('GET', `/sprites/${name}/fs/read?path=${encodeURIComponent(p)}&workingDir=${encodeURIComponent(HOME)}`);
      if (!r.ok) throw new HttpError(r.status, await r.text(), `Reading ${p}`);
      return r.text();
    });
  }

  async writeFile(name: string, p: string, content: string | Uint8Array) {
    await retry(async () => {
      const r = await this.call('PUT', `/sprites/${name}/fs/write?path=${encodeURIComponent(p)}&workingDir=${encodeURIComponent(HOME)}&mkdir=true`,
        typeof content === 'string' ? content : new Blob([content]), { 'content-type': 'application/octet-stream' });
      if (!r.ok) throw new HttpError(r.status, await r.text(), `Writing ${p}`);
    });
  }

  async checkpoint(name: string, comment: string) {
    const events = await this.stream('POST', `/sprites/${name}/checkpoint`, { comment }, `Checkpointing ${name}`);
    const done = events.find((e) => e.type === 'complete');
    const fromEvent = String(done?.id ?? done?.checkpoint_id ?? '') || /\b(v\d+)\b/.exec(String(done?.data ?? ''))?.[1];
    if (fromEvent) return fromEvent;
    const list = await this.json<{ id: string }[] | null>('GET', `/sprites/${name}/checkpoints`);
    if (!list?.length) throw new Error(`Checkpoint of ${name} finished but no checkpoint is listed`);
    return list[0].id;
  }

  async fork(source: string, checkpointId: string, newName: string) {
    await this.json('POST', `/sprites/${source}/fork`, { id: checkpointId, new_sprite_name: newName }, `Forking ${source}@${checkpointId}`);
    for (let i = 0; i < 30; i++) { if (await this.exists(newName)) return; await sleep(1000); }
    throw new Error(`Fork ${newName} did not appear`);
  }

  async destroy(name: string) {
    const r = await this.call('DELETE', `/sprites/${name}`);
    if (!r.ok && r.status !== 404) throw new HttpError(r.status, await r.text(), `Destroying ${name}`);
  }

  async restrictEgress(name: string, domains: string[]) {
    const rules = [...domains.map((domain) => ({ action: 'allow', domain })), { action: 'deny', domain: '*' }];
    await this.json('PUT', `/sprites/${name}/policy/network`, { rules }, `Setting egress policy on ${name}`);
  }
}
