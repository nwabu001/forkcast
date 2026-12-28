import type { DB } from './db.ts';
import { getSetting, setSetting } from './db.ts';
import { DEFAULT_BUDGET, type Budget } from './engine.ts';

export interface Settings {
  shipMode: 'ask' | 'auto';
  defaultFutures: number;
  budget: Budget;
  watcherEnabled: boolean;
  label: string;
  pollMinutes: number;
  commentOnIssue: boolean;
  publicShare: boolean;
  boxArchive: boolean;
}

export const DEFAULTS: Settings = {
  shipMode: 'ask', defaultFutures: 3, budget: DEFAULT_BUDGET, watcherEnabled: false, label: 'forkcast', pollMinutes: 2,
  commentOnIssue: true, publicShare: true, boxArchive: true,
};

export function readSettings(db: DB): Settings {
  const out = {} as Record<string, unknown>;
  for (const [k, v] of Object.entries(DEFAULTS)) out[k] = getSetting(db, k, v);
  out.budget = { ...DEFAULT_BUDGET, ...(out.budget as object) };
  return out as unknown as Settings;
}

export function writeSettings(db: DB, patch: Partial<Settings>): Settings {
  const s = readSettings(db);
  const next = { ...s, ...patch };
  if (!['ask', 'auto'].includes(next.shipMode)) throw new Error('shipMode must be ask or auto');
  next.defaultFutures = clampInt(next.defaultFutures, 1, 8);
  next.pollMinutes = clampInt(next.pollMinutes, 1, 60);
  next.budget = {
    maxToolCalls: clampInt(next.budget.maxToolCalls, 5, 100),
    maxTokens: clampInt(next.budget.maxTokens, 20_000, 2_000_000),
    maxMinutes: clampInt(next.budget.maxMinutes, 1, 30),
    maxRequests: clampInt(next.budget.maxRequests ?? DEFAULT_BUDGET.maxRequests, 6, 1000),
  };
  next.label = String(next.label || 'forkcast').trim().slice(0, 50);
  for (const [k, v] of Object.entries(next)) setSetting(db, k, v);
  return next;
}

function clampInt(v: unknown, min: number, max: number) { return Math.max(min, Math.min(max, Math.round(Number(v) || min))); }
