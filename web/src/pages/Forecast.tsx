import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ACTIVE, STATIC, type RunDetail, type RunEvent, type FutureView } from '../lib/api';
import { useFetch, useNow } from '../lib/hooks';
import { initialState, reduce, type LiveState, type Activity } from '../lib/reducer';
import { duration, compact, usd, parseTime, STATUS_LABEL, FUTURE_LABEL, ago } from '../lib/format';
import { Button, Card, ErrorState, Pill, Skeleton, statusTone, useToast, useCopy, Drawer, Spinner } from '../components/ui';
import { Timeline, type Lane } from '../components/Timeline';
import { DiffView } from '../components/DiffView';
import { Markdown } from '../components/Markdown';
import { IconPR, IconStop, IconCopy, IconDownload, IconExternal, IconLink, IconCheck, IconX, IconBan, IconTrophy, IconTerminal, IconRefresh, IconPlay, IconEye, IconBox } from '../components/icons';

const TERMINAL = ['ready', 'shipped', 'failed', 'cancelled'];
const PHASES: { key: string; label: string }[] = [
  { key: 'preparing', label: 'Prepare' }, { key: 'reproducing', label: 'Reproduce' }, { key: 'forking', label: 'Checkpoint' },
  { key: 'racing', label: 'Run futures' }, { key: 'judging', label: 'Judge' }, { key: 'ready', label: 'Ship' },
];

export function ForecastPage({ share = false }: { share?: boolean }) {
  const params = useParams();
  const key = share ? params.token! : params.id!;
  const base = share ? `/api/share/${key}` : `/api/runs/${key}`;
  const { data, error, loading, reload, setData } = useFetch<RunDetail>(base, [key]);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    setEvents([]);
    if (STATIC) {
      let gone = false;
      void api<RunEvent[]>(`${base}/events`).then((l) => { if (!gone) { setEvents(l); setConnected(true); } }, () => undefined);
      return () => { gone = true; };
    }
    const es = new EventSource(`${base}/events`);
    es.addEventListener('open', () => setConnected(true));
    es.addEventListener('error', () => setConnected(false));
    es.addEventListener('run', (m) => { const ev = JSON.parse((m as MessageEvent).data) as RunEvent; setEvents((list) => (list.some((e) => e.id === ev.id) ? list : [...list, ev])); });
    return () => es.close();
  }, [base]);

  // Refresh the full record when a phase settles, so diffs, scores and the report arrive.
  const lastPhase = useMemo(() => [...events].reverse().find((e) => e.kind === 'phase' || e.kind === 'judged' || e.kind === 'shipped'), [events]);
  useEffect(() => { if (lastPhase) { const t = setTimeout(() => void reload(), 250); return () => clearTimeout(t); } }, [lastPhase?.id, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="max-w-xl mx-auto mt-10"><ErrorState error={error} onRetry={reload} />{!share && <p className="mt-4 text-center"><Link className="text-frost" to="/">Back to overview</Link></p>}</div>;
  if (loading && !data) return <ForecastSkeleton />;
  if (!data) return null;
  return <ForecastBody detail={data} events={events} share={share} connected={connected} reload={reload} setDetail={setData} />;
}

function ForecastBody({ detail, events, share, connected, reload, setDetail }: { detail: RunDetail; events: RunEvent[]; share: boolean; connected: boolean; reload: () => Promise<void>; setDetail: (d: RunDetail) => void }) {
  const finished = TERMINAL.includes(detail.status);
  const [replay, setReplay] = useState<number | null>(null);
  const autoplayed = useRef(false);
  useEffect(() => {
    if (share && finished && events.length > 10 && !autoplayed.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) { autoplayed.current = true; setReplay(0); }
  }, [share, finished, events.length]);

  // Replay plays the stored events with real gaps compressed to about 20 seconds in total.
  useEffect(() => {
    if (replay === null) return;
    if (replay >= events.length) { const t = setTimeout(() => setReplay(null), 600); return () => clearTimeout(t); }
    const a = parseTime(events[replay - 1]?.ts ?? events[0].ts); const b = parseTime(events[replay].ts);
    const total = parseTime(events[events.length - 1].ts) - parseTime(events[0].ts);
    const scale = total > 0 ? Math.min(1, 20_000 / total) : 1;
    const t = setTimeout(() => setReplay((r) => (r === null ? null : r + 1)), Math.max(18, Math.min(900, (b - a) * scale)));
    return () => clearTimeout(t);
  }, [replay, events]);

  const visible = replay === null ? events : events.slice(0, replay);
  const state = useMemo<LiveState>(() => visible.reduce(reduce, initialState(replay === null ? detail : { ...detail, status: 'queued', futuresDetail: [], checkpointId: null, winner: null, prUrl: null })), [visible, detail, replay]);
  const replaying = replay !== null;
  const status = replaying ? state.status : (TERMINAL.includes(detail.status) ? detail.status : state.status === 'ready' ? 'judging' : state.status); // the full record, with the winner, arrives just after the event
  const names = useMemo(() => Object.fromEntries(detail.strategies.map((s) => [s.id, s.name])), [detail.strategies]);
  const merged: (FutureView & { actions: Activity[] })[] = useMemo(() => {
    const ns = new Set([...Object.keys(state.futures).map(Number), ...(replaying ? [] : detail.futuresDetail.map((f) => f.n))]);
    return [...ns].sort((a, b) => a - b).map((n) => {
      const fromDetail = detail.futuresDetail.find((f) => f.n === n);
      const live = state.futures[n];
      const baseF = (replaying ? { ...(fromDetail ?? {}), status: 'waiting', lastAction: null, summary: null, toolCalls: 0, tokens: 0, insertions: null, deletions: null, scoreTotal: null, rank: null, reproOk: null, testsOk: null, disqualified: null } : fromDetail ?? {}) as FutureView;
      const picked = replaying || !TERMINAL.includes(detail.status) ? { ...baseF, ...live } : { ...live, ...baseF };
      return { ...picked, n, strategy: fromDetail?.strategy ?? live?.strategy ?? '', actions: live?.actions ?? [] } as FutureView & { actions: Activity[] };
    });
  }, [state.futures, detail, replaying]);

  // A bar for steps that can't be known ahead: full at the budget, or at a typical dozen when the budget is far larger.
  const expectedCalls = Math.min(detail.budget.maxToolCalls, 14);
  const lanes: Lane[] = merged.map((f) => ({ n: f.n, name: names[f.strategy] ?? f.strategy, status: f.status ?? 'waiting', progress: ['passed', 'failed', 'winner', 'disqualified', 'verifying'].includes(f.status) ? 1 : (f.toolCalls ?? 0) / expectedCalls, score: f.scoreTotal }));
  const winnerN = replaying ? state.winner ?? null : detail.winner ?? state.winner ?? null;
  const winner = merged.find((f) => f.n === winnerN);
  const green = merged.filter((f) => f.status === 'passed' || f.status === 'winner').length;
  const now = useNow(1000);
  const startT = parseTime(detail.startedAt ?? detail.createdAt);
  const endT = detail.finishedAt ? parseTime(detail.finishedAt) : now;
  const elapsed = (endT - startT) / 1000;

  return (
    <div className="space-y-5">
      <Header detail={detail} status={status} elapsed={elapsed} share={share} connected={connected} replaying={replaying} onReplay={() => setReplay(0)} onSkip={() => setReplay(null)} green={green} reload={reload} setDetail={setDetail} />
      <Phases status={status} error={detail.error} />

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
          <div className="text-[13px] text-muted">
            {state.reproduced || detail.baseline ? <>Reproduced with <code className="font-mono text-text-2">{detail.reproCmd}</code>{detail.baseline?.failed != null && <> · {detail.baseline.failed} test{detail.baseline.failed === 1 ? '' : 's'} failing in the full suite before</>}</> : status === 'failed' ? 'Stopped before the futures started' : 'Preparing the base computer…'}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
            {detail.simulated && <Pill tone="amber">Simulated model</Pill>}
            <Pill tone="neutral">{detail.driver === 'sprites' ? 'Fly.io Sprites' : 'Local mode'}</Pill>
            {merged.length > 1 && <Pill tone="neutral">{detail.lanes === 1 ? 'One future at a time' : `${detail.lanes} futures at a time`}</Pill>}
          </div>
        </div>
        <div className="px-2 sm:px-4 pb-3 pt-1"><Timeline status={status} lanes={lanes} checkpoint={state.checkpoint ?? detail.checkpointId ?? undefined} winner={winnerN} /></div>
      </Card>

      {status === 'failed' && detail.error && !replaying && <FailurePanel detail={detail} />}

      {merged.length > 0 && (
        <section aria-label="Futures">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {merged.map((f) => <FutureCard key={f.n} f={f} name={names[f.strategy] ?? f.strategy} intent={detail.strategies.find((s) => s.id === f.strategy)?.intent} isWinner={f.n === winnerN} expectedCalls={expectedCalls} code={!detail.privateRepo || !share} />)}
          </div>
        </section>
      )}

      {!replaying && finished && merged.some((f) => f.scoreTotal !== null || f.disqualified) && (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px] items-start">
          <ResultPanel detail={detail} futures={merged} winner={winner} names={names} share={share} reload={reload} />
          <Scorecard futures={merged} names={names} winner={winnerN} summary={state.summary} />
        </div>
      )}

      <ActivityFeed activity={state.activity} names={names} merged={merged} live={!finished || replaying} />
    </div>
  );
}

function Header({ detail, status, elapsed, share, connected, replaying, onReplay, onSkip, green, reload, setDetail }: { detail: RunDetail; status: string; elapsed: number; share: boolean; connected: boolean; replaying: boolean; onReplay: () => void; onSkip: () => void; green: number; reload: () => Promise<void>; setDetail: (d: RunDetail) => void }) {
  const toast = useToast(); const copy = useCopy();
  const [busy, setBusy] = useState<string | null>(null);
  const active = ACTIVE.includes(detail.status);
  const cancel = async () => { setBusy('cancel'); try { await api(`/api/runs/${detail.id}/cancel`, { method: 'POST' }); toast('Cancelling the forecast. Futures are being removed.'); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); } };
  const toggleShare = async () => {
    setBusy('share');
    try { await api(`/api/runs/${detail.id}/visibility`, { method: 'POST', json: { public: !detail.isPublic } }); setDetail({ ...detail, isPublic: !detail.isPublic }); toast(detail.isPublic ? 'Share link turned off.' : 'Share link turned on.'); void reload(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const pill = status === 'ready' && detail.winner === null && !replaying ? 'No fix found' : STATUS_LABEL[status] ?? status;
  return (
    <div className="flex flex-col gap-3">
      {!share && <Link to="/" className="text-[13px] text-muted hover:text-text w-fit">← Overview</Link>}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <Pill tone={statusTone(status)} dot pulse={ACTIVE.includes(status as never)}>{pill}</Pill>
            <span className="text-[13px] text-muted">{detail.repo}{detail.issueNumber ? ` · issue #${detail.issueNumber}` : ''}</span>
            {replaying && <Pill tone="violet">Replay</Pill>}
            {!connected && active && <Pill tone="amber">Reconnecting…</Pill>}
          </div>
          <h1 className="text-[22px] sm:text-[26px] font-semibold tracking-[-0.02em] leading-tight break-words">{detail.title}</h1>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted tnum">
            <span title="Elapsed">⏱ {duration(elapsed)}</span>
            <span>{detail.futures} futures{TERMINAL.includes(detail.status) && !replaying && detail.futuresDetail.length ? ` · ${green} passed` : ''}</span>
            <span>{compact(detail.tokens)} tokens</span>
            {!detail.simulated && <span>{detail.requests} model requests · {detail.costUsd === 0 ? 'free' : usd(detail.costUsd)}</span>}
            {detail.servedBy && !detail.simulated && <span className="break-all">{detail.servedBy}</span>}
            <span>Started {ago(detail.startedAt ?? detail.createdAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          {replaying ? <Button size="sm" onClick={onSkip}>Skip replay</Button> : TERMINAL.includes(detail.status) && <Button size="sm" onClick={onReplay} icon={<IconPlay size={13} />}>Replay</Button>}
          {!share && active && <Button size="sm" variant="danger" onClick={cancel} loading={busy === 'cancel'} icon={<IconStop size={13} />}>Cancel</Button>}
          {!share && TERMINAL.includes(detail.status) && (detail.shareUrl
            ? <Button size="sm" onClick={() => copy(detail.shareUrl!, 'Share link copied')} icon={<IconLink size={14} />}>Copy share link</Button>
            : <Button size="sm" onClick={toggleShare} loading={busy === 'share'} icon={<IconEye size={14} />}>{detail.isPublic ? 'Share link on (set FORKCAST_PUBLIC_URL)' : 'Turn on share link'}</Button>)}
        </div>
      </div>
    </div>
  );
}

function Phases({ status, error }: { status: string; error: string | null }) {
  const order = PHASES.map((p) => p.key);
  const idx = status === 'shipped' || status === 'shipping' ? order.length - 1 : status === 'queued' ? -1 : order.indexOf(status === 'verifying' ? 'racing' : status);
  const failed = status === 'failed' || status === 'cancelled';
  return (
    <ol className="flex items-center gap-1.5 overflow-x-auto scroll-thin pb-1" aria-label="Progress">
      {PHASES.map((p, i) => {
        const done = idx > i || status === 'shipped';
        const current = idx === i && status !== 'shipped';
        return (
          <li key={p.key} className="flex items-center gap-1.5 shrink-0">
            <span className={`flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[12.5px] border ${done ? 'border-transparent bg-green-soft text-green' : current ? (failed ? 'border-transparent bg-ember-soft text-ember' : 'border-transparent bg-frost-soft text-frost') : 'border-line text-muted'}`}>
              {done ? <IconCheck size={12} /> : current ? (failed ? <IconX size={12} /> : status === 'ready' ? <IconPR size={12} /> : <Spinner size={11} />) : <span className="size-1.5 rounded-full bg-current opacity-50" />}
              {p.label}
            </span>
            {i < PHASES.length - 1 && <span className="w-3 h-px bg-line-strong" />}
          </li>
        );
      })}
      {failed && !error && <li className="text-[12.5px] text-muted ml-2">Cancelled</li>}
    </ol>
  );
}

function FailurePanel({ detail }: { detail: RunDetail }) {
  return (
    <Card className="p-5 border-ember/40">
      <div className="flex items-start gap-3">
        <span className="text-ember mt-0.5"><IconX size={18} /></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{detail.detail ?? 'The forecast stopped'}</p>
          <p className="text-text-2 mt-1 text-[13.5px] break-words">{detail.error}</p>
          {detail.reproOutput && <details className="mt-3"><summary className="cursor-pointer text-[13px] text-muted">Output</summary><pre tabIndex={0} className="mt-2 max-h-72 overflow-auto scroll-thin rounded-lg bg-surface-2 border border-line p-3 font-mono text-[12px] whitespace-pre-wrap">{detail.reproOutput}</pre></details>}
        </div>
      </div>
    </Card>
  );
}

function FutureCard({ f, name, intent, isWinner, expectedCalls, code }: { expectedCalls: number; f: FutureView & { actions: Activity[] }; name: string; intent?: string; isWinner: boolean; code: boolean }) {
  const [open, setOpen] = useState(false);
  const status = f.status ?? 'waiting';
  const working = status === 'working';
  const last = [...f.actions].reverse().find((a) => a.kind === 'action' || a.kind === 'verdict');
  return (
    <>
      <button onClick={() => setOpen(true)} className={`card text-left p-4 transition hover:border-line-strong cursor-pointer rise ${isWinner ? 'shadow-glow border-transparent' : ''}`} aria-label={`Future ${f.n}, ${name}: ${FUTURE_LABEL[status] ?? status}. Open details`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2"><span className="text-[12px] font-mono text-muted tnum">#{f.n}</span><span className="font-semibold truncate">{name}</span></div>
            {intent && <p className="text-[12.5px] text-muted mt-0.5 line-clamp-1">{intent}</p>}
          </div>
          {isWinner ? <Pill tone="green"><IconTrophy size={12} />Winner</Pill> : <Pill tone={statusTone(status)} dot pulse={working}>{FUTURE_LABEL[status] ?? status}</Pill>}
        </div>
        <div className="mt-3 h-[38px] text-[12.5px] text-text-2 line-clamp-2 break-words">
          {f.disqualified ? <span className="text-ember">{f.disqualified}</span> : working || status === 'verifying' ? <span className="inline-flex items-start gap-1.5"><span className="mt-1 size-1.5 shrink-0 rounded-full bg-frost blink" />{f.lastAction ?? last?.text ?? 'Starting…'}</span> : status === 'waiting' ? <span className="text-muted">Waits for the future before it to finish.</span> : f.summary ?? f.lastAction ?? (status === 'forking' ? 'Forking from the checkpoint…' : '')}
        </div>
        <div className="mt-3 grid grid-cols-4 gap-2 text-[12px]">
          <Metric label="Repro" value={f.reproOk === null || f.reproOk === undefined ? '–' : f.reproOk ? <IconCheck size={14} className="text-green" /> : <IconX size={14} className="text-ember" />} />
          <Metric label="Suite" value={f.testsOk === null || f.testsOk === undefined ? '–' : f.testsOk ? <IconCheck size={14} className="text-green" /> : <IconX size={14} className="text-ember" />} />
          <Metric label="Changed" value={f.insertions != null ? <span className="tnum"><span className="text-green">+{f.insertions}</span> <span className="text-ember">−{f.deletions}</span></span> : '–'} />
          <Metric label="Score" value={f.disqualified ? <IconBan size={14} className="text-ember" /> : f.scoreTotal != null ? <span className="tnum font-semibold">{f.scoreTotal.toFixed(0)}</span> : '–'} />
        </div>
        <div className="mt-3 h-1 rounded-full bg-surface-3 overflow-hidden" aria-hidden="true">
          <div className={`h-full rounded-full transition-all duration-500 ${['passed', 'winner'].includes(status) ? 'bg-green' : ['failed', 'disqualified'].includes(status) ? 'bg-ember' : 'bg-frost'}`} style={{ width: `${status === 'waiting' || status === 'skipped' ? 0 : ['passed', 'failed', 'winner', 'disqualified'].includes(status) ? 100 : Math.min(95, ((f.toolCalls ?? 0) / expectedCalls) * 100 + 4)}%` }} />
        </div>
        <div className="mt-2 flex justify-between text-[11.5px] text-muted tnum"><span>{f.toolCalls ?? 0} tool calls</span><span>{compact(f.tokens ?? 0)} tokens</span></div>
      </button>
      <Drawer open={open} onClose={() => setOpen(false)} title={<span>Future {f.n} · {name}</span>}>
        <FutureDetail f={f} code={code} />
      </Drawer>
    </>
  );
}

function Metric({ label, value }: { label: string; value: React.ReactNode }) {
  return <div><div className="text-muted text-[11px] uppercase tracking-wide">{label}</div><div className="mt-0.5 h-5 flex items-center">{value}</div></div>;
}

function FutureDetail({ f, code }: { f: FutureView & { actions: Activity[] }; code: boolean }) {
  const [tab, setTab] = useState<'log' | 'diff' | 'tests'>(f.diff ? 'diff' : 'log');
  return (
    <div className="p-5 space-y-4">
      <div className="grid grid-cols-2 gap-3 text-[13px]">
        <div className="card p-3"><div className="text-muted text-[12px]">Sprite</div><div className="font-mono text-[12.5px] mt-0.5 truncate">{f.sprite ?? '–'}</div>{f.destroyed && <div className="text-[11.5px] text-muted mt-1">Removed after the forecast</div>}</div>
        <div className="card p-3"><div className="text-muted text-[12px]">Tests after the change</div><div className="mt-0.5 tnum">{f.testsPassed ?? '–'} passed · {f.testsFailed ?? '–'} failed</div></div>
      </div>
      {f.summary && <div className="card p-3 text-[13px]"><div className="text-muted text-[12px] mb-1">What it says it did</div>{f.summary}</div>}
      {f.reasons?.length > 0 && <ul className="text-[13px] space-y-1">{f.reasons.map((r, i) => <li key={i} className="flex gap-2"><span className="text-muted">•</span>{r}</li>)}</ul>}
      <div className="flex gap-1 border-b border-line" role="tablist">
        {(['log', 'diff', 'tests'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`px-3 h-9 text-[13px] -mb-px border-b-2 cursor-pointer ${tab === t ? 'border-green text-text font-medium' : 'border-transparent text-muted hover:text-text'}`}>{t === 'log' ? 'Activity' : t === 'diff' ? 'Diff' : 'Test output'}</button>)}
      </div>
      {tab === 'log' && (
        <ol className="space-y-1.5 font-mono text-[12px]">
          {f.actions.length === 0 && <li className="text-muted font-sans text-[13px]">No activity yet.</li>}
          {f.actions.map((a) => <li key={a.id} className={`flex gap-2 ${a.kind === 'thought' ? 'text-muted italic font-sans text-[12.5px]' : a.tone === 'error' ? 'text-ember' : a.tone === 'ok' ? 'text-green' : a.tone === 'warn' ? 'text-amber' : 'text-text-2'}`}><span className="text-muted tnum shrink-0">{new Date(parseTime(a.ts)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span><span className="break-words min-w-0">{a.text}</span></li>)}
        </ol>
      )}
      {tab === 'diff' && (code ? <DiffView diff={f.diff} empty="This future made no change yet." /> : <p className="text-muted text-[13px]">The code is private, so the diff isn't shown on the share page.</p>)}
      {tab === 'tests' && (code ? (f.testOutput ? <pre tabIndex={0} className="max-h-[60vh] overflow-auto scroll-thin rounded-lg bg-surface-2 border border-line p-3 font-mono text-[12px] whitespace-pre-wrap">{f.testOutput}</pre> : <p className="text-muted text-[13px]">Tests run once the future finishes.</p>) : <p className="text-muted text-[13px]">Private repository.</p>)}
    </div>
  );
}

function ResultPanel({ detail, futures, winner, names, share, reload }: { detail: RunDetail; futures: FutureView[]; winner?: FutureView; names: Record<string, string>; share: boolean; reload: () => Promise<void> }) {
  const toast = useToast(); const copy = useCopy();
  const [tab, setTab] = useState<'diff' | 'evidence' | 'report'>('diff');
  const [shipping, setShipping] = useState(false);
  const ship = useCallback(async () => {
    setShipping(true);
    try { const { url } = await api<{ url: string }>(`/api/runs/${detail.id}/ship`, { method: 'POST', signal: AbortSignal.timeout(120_000) }); toast('Pull request opened.'); await reload(); if (url) window.open(url, '_blank', 'noopener'); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setShipping(false); }
  }, [detail.id, reload, toast]);

  if (!winner) {
    const best = [...futures].filter((f) => !f.disqualified && f.status !== 'skipped').sort((a, b) => (b.scoreTotal ?? 0) - (a.scoreTotal ?? 0))[0];
    return (
      <Card className="p-5">
        <h2 className="font-semibold text-[16px]">No future passed every check</h2>
        <p className="text-text-2 mt-1 text-[13.5px]">None of the {futures.filter((f) => f.status !== 'skipped').length} futures that ran fixed the reproduction without breaking other tests.{best ? ` The closest was future ${best.n} (${names[best.strategy] ?? best.strategy}); its diff and test output are in its card.` : ''} Try a sharper reproduction command or more futures.</p>
      </Card>
    );
  }
  return (
    <Card className="overflow-hidden">
      <div className="p-5 flex flex-wrap items-start justify-between gap-4 border-b border-line">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-green text-[13px] font-medium"><IconTrophy size={15} />Winner · future {winner.n}</div>
          <h2 className="font-semibold text-[18px] mt-1">{names[winner.strategy] ?? winner.strategy}</h2>
          {winner.summary && <p className="text-text-2 text-[13.5px] mt-1.5 max-w-2xl">{winner.summary}</p>}
        </div>
        {!share && (
          <div className="flex flex-wrap gap-2">
            {detail.prUrl ? <a href={detail.prUrl} target="_blank" rel="noreferrer noopener"><Button variant="primary" icon={<IconExternal size={15} />}>View pull request</Button></a>
              : detail.local ? <a href={`/api/runs/${detail.id}/patch`}><Button variant="primary" icon={<IconDownload size={15} />}>Download patch</Button></a>
              : <Button variant="primary" onClick={ship} loading={shipping} icon={<IconPR size={15} />}>Open pull request</Button>}
            {detail.report && <Button onClick={() => copy(detail.report!, 'Report copied')} icon={<IconCopy size={14} />}>Copy report</Button>}
          </div>
        )}
        {share && detail.prUrl && <a href={detail.prUrl} target="_blank" rel="noreferrer noopener"><Button variant="primary" icon={<IconExternal size={15} />}>View pull request</Button></a>}
      </div>
      {detail.context?.docs?.length ? <div className="px-5 py-2.5 border-b border-line text-[12.5px] text-muted flex items-center gap-2"><IconBox size={14} />Futures also read {detail.context.docs.length} team document{detail.context.docs.length === 1 ? '' : 's'} from Box: {detail.context.docs.join(', ')}</div> : null}
      <div className="flex gap-1 px-5 border-b border-line" role="tablist">
        {(['diff', 'evidence', 'report'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`px-3 h-10 text-[13px] -mb-px border-b-2 cursor-pointer ${tab === t ? 'border-green text-text font-medium' : 'border-transparent text-muted hover:text-text'}`}>{t === 'diff' ? 'Diff' : t === 'evidence' ? 'Evidence' : 'Forecast report'}</button>)}
      </div>
      <div className="p-5">
        {tab === 'diff' && (winner.diff ? <DiffView diff={winner.diff} /> : <p className="text-muted text-[13px]">{detail.privateRepo && share ? "The code is private, so the diff isn't shown here." : 'No diff.'}</p>)}
        {tab === 'evidence' && (
          <div className="space-y-4 text-[13px]">
            <div className="grid sm:grid-cols-3 gap-3">
              <EvidenceTile ok={Boolean(winner.reproOk)} title="Reproduction" body={<code className="font-mono text-[12px]">{detail.reproCmd}</code>} />
              <EvidenceTile ok={Boolean(winner.testsOk)} title="No new failures" body={`${winner.testsPassed ?? '–'} passed, ${winner.testsFailed ?? '–'} failed${detail.baseline?.failed ? ` (${detail.baseline.failed} failed before)` : ''}`} />
              <EvidenceTile ok={!winner.disqualified} title="Tests left intact" body="No skipped, deleted or rewritten tests" />
            </div>
            {winner.testOutput ? <pre tabIndex={0} className="max-h-80 overflow-auto scroll-thin rounded-lg bg-surface-2 border border-line p-3 font-mono text-[12px] whitespace-pre-wrap">{winner.testOutput}</pre> : <p className="text-muted">Test output is hidden for private repositories.</p>}
          </div>
        )}
        {tab === 'report' && (detail.report ? <Markdown source={detail.report} /> : <p className="text-muted text-[13px]">The report is hidden for private repositories.</p>)}
      </div>
    </Card>
  );
}

function EvidenceTile({ ok, title, body }: { ok: boolean; title: string; body: React.ReactNode }) {
  return <div className={`rounded-lg border p-3 ${ok ? 'border-green/30 bg-green-soft' : 'border-ember/30 bg-ember-soft'}`}><div className={`flex items-center gap-1.5 font-medium ${ok ? 'text-green' : 'text-ember'}`}>{ok ? <IconCheck size={14} /> : <IconX size={14} />}{title}</div><div className="mt-1 text-text-2 text-[12.5px] break-words">{body}</div></div>;
}

function Scorecard({ futures, names, winner, summary }: { futures: FutureView[]; names: Record<string, string>; winner: number | null; summary?: string }) {
  const ranked = futures.filter((f) => f.status !== 'skipped').sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  return (
    <Card className="overflow-hidden h-fit">
      <div className="px-5 pt-4 pb-3 border-b border-line">
        <h2 className="font-semibold">Scorecard</h2>
        <p className="text-[12.5px] text-muted mt-0.5">Evidence from real runs is worth 60 points and decides who can win. A code review adds up to 40.</p>
      </div>
      {summary && <p className="px-5 py-3 text-[13px] text-text-2 border-b border-line">{summary}</p>}
      <ol className="divide-y divide-line">
        {ranked.map((f) => (
          <li key={f.n} className="px-5 py-3">
            <div className="flex items-center gap-3">
              <span className={`size-6 shrink-0 rounded-full grid place-items-center text-[12px] font-semibold tnum ${f.n === winner ? 'bg-green-strong text-[#04150E]' : f.disqualified ? 'bg-ember-soft text-ember' : 'bg-surface-3 text-text-2'}`}>{f.disqualified ? <IconBan size={12} /> : f.rank ?? '–'}</span>
              <div className="min-w-0 flex-1"><div className="font-medium truncate text-[13.5px]">{names[f.strategy] ?? f.strategy} <span className="text-muted font-normal">· #{f.n}</span></div></div>
              <span className="tnum font-semibold">{f.disqualified ? '—' : (f.scoreTotal ?? 0).toFixed(0)}</span>
            </div>
            {!f.disqualified && f.scoreTotal != null && (
              <div className="mt-2 ml-9 h-1.5 rounded-full bg-surface-3 overflow-hidden flex" aria-hidden="true">
                <div className="bg-green" style={{ width: `${f.scoreDet ?? 0}%` }} /><div className="bg-frost" style={{ width: `${f.scoreModel ?? 0}%` }} />
              </div>
            )}
            <p className="ml-9 mt-1.5 text-[12px] text-muted line-clamp-2">{f.disqualified ? f.disqualified : f.reasons?.[f.reasons.length - 1]}</p>
          </li>
        ))}
      </ol>
      <div className="px-5 py-3 border-t border-line flex gap-4 text-[11.5px] text-muted"><span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-green" />Evidence</span><span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-frost" />Code review</span></div>
    </Card>
  );
}

function ActivityFeed({ activity, names, merged, live }: { activity: Activity[]; names: Record<string, string>; merged: FutureView[]; live: boolean }) {
  const [all, setAll] = useState(false);
  const ref = useRef<HTMLOListElement>(null);
  const items = activity.filter((a) => a.kind !== 'thought');
  const shown = all ? items : items.slice(-14);
  useEffect(() => { if (live && ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [items.length, live]);
  const nameOf = (n: number | null) => { if (n === null) return 'Forkcast'; const f = merged.find((x) => x.n === n); return `#${n} ${f ? names[f.strategy] ?? f.strategy : ''}`; };
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between px-5 h-12 border-b border-line">
        <h2 className="font-semibold flex items-center gap-2"><IconTerminal size={16} />Activity</h2>
        {items.length > 14 && <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)} icon={<IconRefresh size={13} />}>{all ? 'Show recent' : `Show all ${items.length}`}</Button>}
      </div>
      <ol ref={ref} tabIndex={0} aria-label="Activity log" className="max-h-80 overflow-auto scroll-thin px-5 py-3 space-y-1.5 font-mono text-[12px]" aria-live={live ? 'polite' : 'off'}>
        {shown.length === 0 && <li className="text-muted font-sans text-[13px]">Waiting for the first step…</li>}
        {shown.map((a) => (
          <li key={a.id} className="flex gap-3 min-w-0">
            <span className="text-muted tnum shrink-0">{new Date(parseTime(a.ts)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
            <span className="text-muted shrink-0 w-[118px] truncate hidden sm:block">{nameOf(a.n)}</span>
            <span className={`min-w-0 break-words ${a.tone === 'error' ? 'text-ember' : a.tone === 'ok' ? 'text-green' : a.tone === 'warn' ? 'text-amber' : 'text-text-2'}`}>{a.text}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function ForecastSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading forecast">
      <Skeleton className="h-4 w-24" /><Skeleton className="h-8 w-2/3" /><Skeleton className="h-7 w-full max-w-2xl" />
      <Skeleton className="h-56 w-full" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-44" />)}</div>
    </div>
  );
}
