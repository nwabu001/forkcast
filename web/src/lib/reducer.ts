import type { RunDetail, RunEvent, FutureView, Status } from './api';

export interface Activity { id: number; ts: string; n: number | null; kind: string; text: string; tone?: 'error' | 'warn' | 'ok' }
export interface LiveState { status: Status; detail: string; futures: Record<number, Partial<FutureView> & { n: number; strategy: string; actions: Activity[] }>; activity: Activity[]; checkpoint?: string; reproduced?: { exit: number; failing: string[]; passed: number | null; failed: number | null }; winner?: number | null; summary?: string; prUrl?: string; lastId: number }

export function initialState(d?: RunDetail): LiveState {
  const futures: LiveState['futures'] = {};
  for (const f of d?.futuresDetail ?? []) futures[f.n] = { ...f, actions: [] };
  return { status: d?.status ?? 'queued', detail: d?.detail ?? '', futures, activity: [], checkpoint: d?.checkpointId ?? undefined, winner: d?.winner ?? undefined, prUrl: d?.prUrl ?? undefined, lastId: 0 };
}

/** Rebuild a forecast's moving parts from its event stream. The same code drives the live view and the replay. */
export function reduce(s: LiveState, ev: RunEvent): LiveState {
  const next: LiveState = { ...s, lastId: Math.max(s.lastId, ev.id), futures: { ...s.futures } };
  const push = (a: Omit<Activity, 'id' | 'ts'>) => {
    const act = { id: ev.id, ts: ev.ts, ...a };
    next.activity = [...s.activity, act].slice(-300);
    if (a.n !== null && next.futures[a.n]) next.futures[a.n] = { ...next.futures[a.n], actions: [...next.futures[a.n].actions, act].slice(-40) };
  };
  const d = ev.data;
  switch (ev.kind) {
    case 'phase': next.status = d.status as Status; next.detail = String(d.detail ?? ''); push({ n: null, kind: 'phase', text: String(d.detail ?? d.status) }); break;
    case 'reproduced': next.reproduced = d as LiveState['reproduced']; push({ n: null, kind: 'reproduced', text: `Reproduced the failure (exit code ${d.exit})`, tone: 'warn' }); break;
    case 'checkpoint': next.checkpoint = String(d.id); push({ n: null, kind: 'checkpoint', text: `Checkpointed ${d.sprite} as ${d.id}` }); break;
    case 'futures': for (const f of d.list as { n: number; strategy: string }[]) next.futures[f.n] = { ...(next.futures[f.n] ?? { actions: [] }), n: f.n, strategy: f.strategy, status: next.futures[f.n]?.status ?? 'waiting' }; break;
    case 'future': if (ev.futureN) {
      const cur = next.futures[ev.futureN] ?? { n: ev.futureN, strategy: '', actions: [] };
      const patch: Partial<FutureView> = {};
      const map: Record<string, keyof FutureView> = { status: 'status', last_action: 'lastAction', tool_calls: 'toolCalls', summary: 'summary', tests_passed: 'testsPassed', tests_failed: 'testsFailed', disqualified: 'disqualified', score_total: 'scoreTotal', score_det: 'scoreDet', score_model: 'scoreModel', rank: 'rank', insertions: 'insertions', deletions: 'deletions', files_changed: 'filesChanged' };
      for (const [k, v] of Object.entries(map)) if (k in d) (patch as Record<string, unknown>)[v] = d[k];
      if ('repro_ok' in d) patch.reproOk = d.repro_ok === null ? null : Boolean(d.repro_ok);
      if ('tests_ok' in d) patch.testsOk = d.tests_ok === null ? null : Boolean(d.tests_ok);
      if ('reasons_json' in d) patch.reasons = JSON.parse(String(d.reasons_json));
      next.futures[ev.futureN] = { ...cur, ...patch };
      if (d.status === 'disqualified') push({ n: ev.futureN, kind: 'verdict', text: `Disqualified: ${d.disqualified}`, tone: 'error' });
      else if (d.status === 'passed') push({ n: ev.futureN, kind: 'verdict', text: 'Passed every check', tone: 'ok' });
      else if (d.status === 'failed') push({ n: ev.futureN, kind: 'verdict', text: String(d.last_action ?? 'Failed verification'), tone: 'error' });
    } break;
    case 'action': push({ n: ev.futureN, kind: 'action', text: String(d.action), tone: d.error ? 'warn' : undefined }); break;
    case 'thought': push({ n: ev.futureN, kind: 'thought', text: String(d.text) }); break;
    case 'log': push({ n: ev.futureN, kind: 'log', text: String(d.text), tone: d.level === 'error' ? 'error' : d.level === 'warn' ? 'warn' : undefined }); break;
    case 'judged': next.winner = (d.winner as number | null) ?? null; next.summary = String(d.summary ?? ''); push({ n: null, kind: 'judged', text: String(d.summary ?? ''), tone: 'ok' }); break;
    case 'shipped': next.prUrl = String(d.url); push({ n: null, kind: 'shipped', text: 'Pull request opened', tone: 'ok' }); break;
    case 'box': push({ n: null, kind: 'box', text: 'Saved the Forecast report to Box', tone: 'ok' }); break;
  }
  return next;
}
