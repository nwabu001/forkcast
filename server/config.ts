import path from 'node:path';

export type DriverKind = 'local' | 'sprites';
export type ModelKind = 'anthropic' | 'mock';

export interface Config {
  driver: DriverKind;
  model: ModelKind;
  modelId: string;
  dataDir: string;
  port: number;
  sharePort: number;
  publicUrl: string;
  /** Present only in local development or in the documented fallback. Never required on a Sprite. */
  anthropicKey?: string;
  githubToken?: string;
  spritesToken?: string;
  spritesApi: string;
  gatewayList: string;
  apiVersion: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const driver = (env.FORKCAST_DRIVER ?? 'local') as DriverKind;
  const model = (env.FORKCAST_MODEL ?? (env.ANTHROPIC_API_KEY || driver === 'sprites' ? 'anthropic' : 'mock')) as ModelKind;
  if (!['local', 'sprites'].includes(driver)) throw new Error(`FORKCAST_DRIVER must be local or sprites, got "${driver}"`);
  if (!['anthropic', 'mock'].includes(model)) throw new Error(`FORKCAST_MODEL must be anthropic or mock, got "${model}"`);
  return {
    driver,
    model,
    modelId: env.FORKCAST_MODEL_ID ?? 'claude-sonnet-5-6',
    dataDir: path.resolve(env.FORKCAST_DATA ?? '.data'),
    port: Number(env.PORT ?? 8080),
    sharePort: Number(env.SHARE_PORT ?? 8081),
    publicUrl: (env.FORKCAST_PUBLIC_URL ?? '').replace(/\/$/, ''),
    anthropicKey: env.ANTHROPIC_API_KEY || undefined,
    githubToken: env.GITHUB_TOKEN || undefined,
    spritesToken: env.SPRITES_TOKEN || undefined,
    spritesApi: (env.SPRITES_API ?? 'https://api.sprites.dev/v1').replace(/\/$/, ''),
    gatewayList: env.SPRITES_GATEWAY_LIST ?? 'https://api.sprites.dev/v1/gateway/list',
    apiVersion: env.SPRITES_API_VERSION ?? '2026-12-01',
  };
}
