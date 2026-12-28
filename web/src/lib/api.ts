export interface RunSummary {
  id: string; repo: string; local: boolean; issueNumber: number | null; title: string; status: Status; detail: string | null; futures: number;
  results: string[]; winner: number | null; prUrl: string | null; costUsd: number; tokens: number; createdAt: string; startedAt: string | null; finishedAt: string | null; model: string | null; requests: number; shareToken: string;
}
export type Status = 'queued' | 'preparing' | 'reproducing' | 'forking' | 'racing' | 'verifying' | 'judging' | 'ready' | 'shipping' | 'shipped' | 'failed' | 'cancelled';
export const ACTIVE: Status[] = ['queued', 'preparing', 'reproducing', 'forking', 'racing', 'verifying', 'judging', 'shipping'];

export interface FutureView {
  n: number; strategy: string; sprite: string; status: string; lastAction: string | null; summary: string | null; tokens: number; toolCalls: number;
  testsPassed: number | null; testsFailed: number | null; reproOk: boolean | null; testsOk: boolean | null; lintOk: boolean | null;
  filesChanged: number | null; insertions: number | null; deletions: number | null; disqualified: string | null;
  scoreDet: number | null; scoreModel: number | null; scoreTotal: number | null; reasons: string[]; rank: number | null;
  diff: string | null; testOutput: string | null; startedAt: string | null; finishedAt: string | null; destroyed: boolean;
}
export interface RunDetail extends RunSummary {
  prompt: string; reproCmd: string | null; testCmd: string | null; reproOutput: string | null; baseline: { passed: number | null; failed: number | null; failing: string[] } | null;
  checkpointId: string | null; commitSha: string | null; shipMode: string; error: string | null; report: string | null; hasPatch: boolean; privateRepo: boolean;
  simulated: boolean; driver: string | null; context: { docs: string[] } | null; futuresDetail: FutureView[]; strategies: { id: string; name: string; intent: string }[];
  shareUrl: string | null; isPublic: boolean; budget: Budget; lanes: number; servedBy: string | null;
}
export interface Budget { maxToolCalls: number; maxTokens: number; maxMinutes: number; maxRequests: number }
export interface RunEvent { id: number; runId: string; futureN: number | null; ts: string; kind: string; data: Record<string, unknown> }
export interface Overview { week: { forecasts: number; greenRate: number | null; medianSeconds: number | null; spendUsd: number; pullRequests: number }; active: number; recent: RunSummary[] }
export interface Meta { version: string; model: string; simulated: boolean; free?: boolean; driver?: string; maxSprites?: number; lanes?: number; publicUrl?: string | null; share?: boolean }
export interface Strategy { id: string; name: string; intent: string; prompt: string; temperature: number; enabled: boolean; sort: number }
export interface Repo { id: number; full_name: string; source: string; default_branch: string | null; setup_cmd: string | null; test_cmd: string | null; repro_cmd: string | null; lint_cmd: string | null; watched: number; box_folder_id: string | null; private: number; description: string | null; runs: number; prepared_at: string | null; prepared_sha: string | null }
export interface Settings { shipMode: 'ask' | 'auto'; defaultFutures: number; budget: Budget; watcherEnabled: boolean; label: string; pollMinutes: number; commentOnIssue: boolean; publicShare: boolean; boxArchive: boolean }
export interface ConnectorRow { provider: string; label: string; purpose: string; required: boolean; configured: boolean; setupUrl: string | null; note: string | null }
export interface Connectors { gateway: 'ok' | 'unreachable'; gatewayError: string | null; viaGateway: boolean; tokenFallback: boolean; rows: ConnectorRow[]; others: { provider: string; label: string }[] }
export interface GhRepo { fullName: string; defaultBranch: string; private: boolean; url: string; description?: string }
export interface GhIssue { number: number; title: string; body: string; url: string; labels: string[] }

export class ApiError extends Error { status: number; provider?: string; constructor(m: string, s: number, p?: string) { super(m); this.status = s; this.provider = p; } }

/** An exported replay is plain files: the same pages, reading /data instead of a server. */
export const STATIC = typeof document !== 'undefined' && document.querySelector('meta[name=forkcast-mode]')?.getAttribute('content') === 'static';

export function staticPath(path: string): string {
  const share = /^\/api\/share\/([^/]+)(\/events)?$/.exec(path);
  if (share) return share[2] ? `/data/events/${share[1]}.json` : `/data/runs/${share[1]}.json`;
  return path === '/api/public/runs' ? '/data/runs.json' : path.replace(/^\/api\/(.+)$/, '/data/$1.json');
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  let r: Response;
  try {
    r = await fetch(STATIC ? staticPath(path) : path, { ...rest, headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...rest.headers }, body: json !== undefined ? JSON.stringify(json) : rest.body, signal: rest.signal ?? AbortSignal.timeout(30_000) });
  } catch (e) {
    if ((e as Error).name === 'AbortError' && rest.signal?.aborted) throw e;
    throw new ApiError((e as Error).name === 'TimeoutError' ? 'Forkcast took too long to answer. Check your connection and try again.' : 'Forkcast is unreachable. Check your connection and try again.', 0);
  }
  const text = await r.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (STATIC && (r.status === 404 || body === null)) throw new ApiError('This forecast is not on this page, or the link is wrong.', 404);
  if (!r.ok) { const b = body as { error?: string; provider?: string } | null; throw new ApiError(b?.error ?? `Request failed (${r.status}).`, r.status, b?.provider); }
  return body as T;
}
