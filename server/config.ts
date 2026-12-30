import fs from 'node:fs';
import path from 'node:path';

export type DriverKind = 'local' | 'sprites';
export type ModelKind = 'openrouter' | 'gemini' | 'anthropic' | 'mock';
export const MODEL_KINDS: ModelKind[] = ['openrouter', 'gemini', 'anthropic', 'mock'];

export interface Config {
  driver: DriverKind;
  model: ModelKind;
  modelId: string;
  /** OpenRouter only: models tried in order when the first one is busy. */
  modelFallbacks: string[];
  /** Off by default: Forkcast then refuses any OpenRouter model that isn't a free variant. */
  allowPaidModels: boolean;
  /** Sprites the organization may hold at once, the "forkcast" Sprite included. Fly.io's Free plan allows 3. */
  maxSprites: number;
  dataDir: string;
  port: number;
  sharePort: number;
  publicUrl: string;
  /** Present only in local development or in the documented fallback. Never required on a Sprite. */
  openrouterKey?: string;
  geminiKey?: string;
  anthropicKey?: string;
  githubToken?: string;
  spritesToken?: string;
  spritesApi: string;
  /** Where to list connectors. The first address that answers is used: Sprites 2, then Sprites 1. */
  gatewayLists: string[];
  apiVersion: string;
}

const DEFAULT_MODEL: Record<ModelKind, string> = {
  openrouter: 'nvidia/nemotron-3.5-lightning:free',
  gemini: 'gemini-3.5-flash-lite',
  anthropic: 'claude-sonnet-5-6',
  mock: 'simulated',
};
const DEFAULT_FALLBACKS = 'z-ai/glm-5.3:free,nvidia/nemotron-3-ultra-550b-a55b:free';

/** A secret kept in a private file, so it never shows in a service's settings or environment. */
function readSecret(file?: string): string | undefined {
  if (!file) return undefined;
  try { return fs.readFileSync(file, 'utf8').trim() || undefined; } catch { throw new Error(`Can't read the Sprites token at ${file}. Save it with sprite/set-token.ps1.`); }
}
const list = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

function defaultModel(env: NodeJS.ProcessEnv, driver: DriverKind): ModelKind {
  if (env.OPENROUTER_API_KEY || driver === 'sprites') return 'openrouter';
  if (env.GEMINI_API_KEY) return 'gemini';
  if (env.ANTHROPIC_API_KEY) return 'anthropic';
  return 'mock';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const driver = (env.FORKCAST_DRIVER ?? 'local') as DriverKind;
  const model = (env.FORKCAST_MODEL ?? defaultModel(env, driver)) as ModelKind;
  if (!['local', 'sprites'].includes(driver)) throw new Error(`FORKCAST_DRIVER must be local or sprites, got "${driver}"`);
  if (!MODEL_KINDS.includes(model)) throw new Error(`FORKCAST_MODEL must be one of ${MODEL_KINDS.join(', ')}, got "${model}"`);
  const maxSprites = Number(env.FORKCAST_MAX_SPRITES ?? 3);
  if (!Number.isInteger(maxSprites) || maxSprites < 3) throw new Error('FORKCAST_MAX_SPRITES must be 3 or more: Forkcast itself, the prepared base, and one future.');
  return {
    driver,
    model,
    modelId: env.FORKCAST_MODEL_ID ?? DEFAULT_MODEL[model],
    modelFallbacks: list(env.FORKCAST_MODEL_FALLBACKS ?? DEFAULT_FALLBACKS),
    allowPaidModels: env.FORKCAST_ALLOW_PAID_MODELS === '1',
    maxSprites,
    dataDir: path.resolve(env.FORKCAST_DATA ?? '.data'),
    port: Number(env.PORT ?? 8080),
    sharePort: Number(env.SHARE_PORT ?? 8081),
    publicUrl: (env.FORKCAST_PUBLIC_URL ?? '').replace(/\/$/, ''),
    openrouterKey: env.OPENROUTER_API_KEY || undefined,
    geminiKey: env.GEMINI_API_KEY || undefined,
    anthropicKey: env.ANTHROPIC_API_KEY || undefined,
    githubToken: env.GITHUB_TOKEN || undefined,
    spritesToken: env.SPRITES_TOKEN || readSecret(env.SPRITES_TOKEN_FILE),
    spritesApi: (env.SPRITES_API ?? 'https://api.sprites.dev/v1').replace(/\/$/, ''),
    gatewayLists: list(env.SPRITES_GATEWAY_LIST ?? 'http://sprite.internal/v1/gateway/list,https://api.sprites.dev/v1/gateway/list'),
    apiVersion: env.SPRITES_API_VERSION ?? '2026-12-01',
  };
}
