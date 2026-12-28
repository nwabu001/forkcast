import type { Config } from './config.ts';
import { HttpError, retry } from './util.ts';

/**
 * Sprites connectors. Inside a Sprite, every outside service is called through
 * http://sprite.internal/v1/gateway/<provider>/<connection_id>/<path>. The gateway checks the Sprite's
 * identity and attaches the stored credential, so no key ever lives on the Sprite.
 */
export interface Connection {
  provider: string;
  name?: string;
  baseUrl: string;
  configured: boolean;
  setupUrl?: string;
}

export interface Gateway {
  list(): Promise<Connection[]>;
  /** Base URL for a provider, or undefined when that connector isn't set up. */
  base(provider: string): Promise<string | undefined>;
  fetch(provider: string, path: string, init?: RequestInit & { what?: string; signal?: AbortSignal }): Promise<Response>;
}

type RawEntry = Record<string, unknown>;

function parseList(json: unknown): Connection[] {
  const out: Connection[] = [];
  const pick = (e: RawEntry, configured: boolean) => {
    const provider = String(e.provider ?? e.provider_id ?? e.type ?? e.name ?? '');
    if (!provider) return;
    out.push({
      provider,
      name: typeof e.name === 'string' ? e.name : typeof e.display_name === 'string' ? e.display_name : undefined,
      baseUrl: String(e.gateway_base_url ?? e.base_url ?? ''),
      configured,
      setupUrl: typeof e.setup_url === 'string' ? e.setup_url : undefined,
    });
  };
  const j = json as Record<string, unknown>;
  const connected = (j.connected ?? j.connections ?? j.data ?? (Array.isArray(json) ? json : [])) as RawEntry[];
  const available = (j.available ?? j.unconfigured ?? []) as RawEntry[];
  if (Array.isArray(connected)) connected.forEach((e) => pick(e, Boolean(e.gateway_base_url ?? e.base_url ?? true)));
  if (Array.isArray(available)) available.forEach((e) => pick(e, false));
  return out;
}

/** The connection that serves a provider. A Custom API connector is known by the name the user gave it. */
export function findConnection(list: Connection[], provider: string): Connection | undefined {
  const isSpritesApi = (c: Connection) => c.provider === 'custom_api' && /sprites/i.test(c.name ?? '');
  const hits = list.filter((c) => c.provider === provider || c.name === provider || (provider === 'sprites-api' && isSpritesApi(c)));
  return hits.find((c) => c.configured && c.baseUrl) ?? hits[0];
}

export class SpritesGateway implements Gateway {
  private cache?: { at: number; list: Connection[] };
  private cfg: Config;
  constructor(cfg: Config) { this.cfg = cfg; }

  async list(): Promise<Connection[]> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.list;
    const res = await retry(async () => {
      let last: unknown;
      for (const url of this.cfg.gatewayLists) {
        try {
          const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
          if (!r.ok) throw new HttpError(r.status, await r.text(), 'Listing Sprites connectors');
          return await r.json();
        } catch (e) { last ??= e; }
      }
      throw last;
    });
    const list = parseList(res);
    this.cache = { at: Date.now(), list };
    return list;
  }

  async base(provider: string): Promise<string | undefined> {
    const env = process.env[`FORKCAST_GATEWAY_${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`];
    if (env) return env.replace(/\/$/, '');
    const list = await this.list().catch(() => [] as Connection[]);
    const hit = findConnection(list, provider);
    return hit?.configured && hit.baseUrl ? hit.baseUrl.replace(/\/$/, '') : undefined;
  }

  async fetch(provider: string, p: string, init: RequestInit & { what?: string; signal?: AbortSignal } = {}): Promise<Response> {
    const base = await this.base(provider);
    if (!base) throw new ConnectorMissingError(provider);
    return fetch(base + p, { ...init, signal: init.signal ?? AbortSignal.timeout(120_000) });
  }
}

/** Local development: talk to the services directly with keys from the environment. Never used on a Sprite. */
export class DirectGateway implements Gateway {
  private cfg: Config;
  constructor(cfg: Config) { this.cfg = cfg; }
  private table(): Record<string, { base: string; headers: Record<string, string> } | undefined> {
    return {
      openrouter: this.cfg.openrouterKey ? { base: 'https://openrouter.ai/api/v1', headers: { authorization: `Bearer ${this.cfg.openrouterKey}` } } : undefined,
      gemini: this.cfg.geminiKey ? { base: 'https://generativelanguage.googleapis.com', headers: { 'x-goog-api-key': this.cfg.geminiKey } } : undefined,
      anthropic: this.cfg.anthropicKey ? { base: 'https://api.anthropic.com', headers: { 'x-api-key': this.cfg.anthropicKey } } : undefined,
      github: { base: 'https://api.github.com', headers: this.cfg.githubToken ? { authorization: `Bearer ${this.cfg.githubToken}` } : {} },
      'sprites-api': this.cfg.spritesToken ? { base: this.cfg.spritesApi.replace(/\/v1$/, ''), headers: { authorization: `Bearer ${this.cfg.spritesToken}` } } : undefined,
    };
  }
  async list(): Promise<Connection[]> {
    return Object.entries(this.table()).map(([provider, v]) => ({ provider, baseUrl: v?.base ?? '', configured: provider === 'github' ? Boolean(this.cfg.githubToken) : Boolean(v) }));
  }
  async base(provider: string) { return this.table()[provider]?.base; }
  async fetch(provider: string, p: string, init: RequestInit & { signal?: AbortSignal } = {}): Promise<Response> {
    const t = this.table()[provider];
    if (!t) throw new ConnectorMissingError(provider);
    const headers = new Headers(init.headers);
    for (const [k, v] of Object.entries(t.headers)) headers.set(k, v);
    return fetch(t.base + p, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(120_000) });
  }
}

export class ConnectorMissingError extends Error {
  provider: string;
  constructor(provider: string) {
    super(`The ${provider} connector isn't set up for this Sprite. Add it in the Fly.io dashboard under Sprites → Connectors and give the "forkcast" Sprite access.`);
    this.name = 'ConnectorMissingError'; this.provider = provider;
  }
}

export function makeGateway(cfg: Config): Gateway {
  return cfg.driver === 'sprites' && !process.env.FORKCAST_DIRECT ? new SpritesGateway(cfg) : new DirectGateway(cfg);
}

export const __test = { parseList };
