import { loadConfig, type Config } from './config.ts';
import { openDb, getSetting, type DB } from './db.ts';
import { Bus } from './bus.ts';
import { makeGateway, type Gateway } from './gateway.ts';
import { LocalDriver } from './sprites/local.ts';
import { RemoteDriver } from './sprites/remote.ts';
import type { SpriteDriver } from './sprites/driver.ts';
import { AnthropicModel } from './model/anthropic.ts';
import { OpenRouterModel } from './model/openrouter.ts';
import { GeminiModel } from './model/gemini.ts';
import { MockModel } from './model/mock.ts';
import type { ModelClient } from './model/types.ts';
import { GitHub } from './integrations/github.ts';
import { Box } from './integrations/box.ts';
import { Engine } from './engine.ts';
import { DEFAULT_STRATEGIES } from './agent/strategies.ts';

export interface App { cfg: Config; db: DB; bus: Bus; gw: Gateway; driver: SpriteDriver; model: ModelClient; github: GitHub; box: Box; engine: Engine }

export interface AppOverrides { cfg?: Partial<Config>; model?: ModelClient; driver?: SpriteDriver; gw?: Gateway }

export function createApp(o: AppOverrides = {}): App {
  const cfg = { ...loadConfig(), ...o.cfg };
  const db = openDb(cfg.dataDir);
  seed(db);
  const bus = new Bus(db);
  const gw = o.gw ?? makeGateway(cfg);
  const driver = o.driver ?? (cfg.driver === 'sprites' ? new RemoteDriver(cfg, gw) : new LocalDriver(cfg.dataDir));
  const model = o.model ?? makeModel(cfg, gw);
  const github = new GitHub(gw);
  const box = new Box(gw);
  const engine = new Engine({ cfg, db, bus, driver, model, github, box });
  return { cfg, db, bus, gw, driver, model, github, box, engine };
}

function makeModel(cfg: Config, gw: Gateway): ModelClient {
  switch (cfg.model) {
    case 'openrouter': return new OpenRouterModel(gw, { modelId: cfg.modelId, fallbacks: cfg.modelFallbacks, allowPaid: cfg.allowPaidModels });
    case 'gemini': return new GeminiModel(gw, cfg.modelId);
    case 'anthropic': return new AnthropicModel(gw, cfg.modelId);
    case 'mock': return new MockModel(Number(process.env.FORKCAST_MOCK_DELAY_MS ?? 0));
  }
}

function seed(db: DB) {
  const n = (db.prepare('SELECT COUNT(*) AS c FROM strategies').get() as { c: number }).c;
  if (!n) {
    const ins = db.prepare('INSERT INTO strategies (id, name, intent, prompt, temperature, enabled, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const s of DEFAULT_STRATEGIES) ins.run(s.id, s.name, s.intent, s.prompt, s.temperature, s.enabled ? 1 : 0, s.sort);
  }
  void getSetting;
}
