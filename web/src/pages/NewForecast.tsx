import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, type GhIssue, type GhRepo, type Meta, type Settings, type Strategy } from '../lib/api';
import { useFetch } from '../lib/hooks';
import { usd } from '../lib/format';
import { Button, Card, Field, PageHeader, Segmented, Skeleton, useToast } from '../components/ui';
import { IconAlert, IconPlay, IconSearch } from '../components/icons';

export function NewForecast() {
  const nav = useNavigate(); const toast = useToast();
  const settings = useFetch<Settings>('/api/settings');
  const meta = useFetch<Meta>('/api/meta');
  const strategies = useFetch<Strategy[]>('/api/strategies');
  const repos = useFetch<{ connected: boolean; error?: string; repos: GhRepo[] }>('/api/github/repos');
  const [repo, setRepo] = useState('');
  const [mode, setMode] = useState<'issue' | 'text'>('issue');
  const [issue, setIssue] = useState<number | null>(null);
  const [title, setTitle] = useState(''); const [prompt, setPrompt] = useState('');
  const [repro, setRepro] = useState('');
  const [futures, setFutures] = useState(3);
  const [picked, setPicked] = useState<string[]>([]);
  const [shipMode, setShipMode] = useState<'ask' | 'auto'>('ask');
  const [minutes, setMinutes] = useState(10);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const repoOk = /^[\w.-]+\/[\w.-]+$/.test(repo.trim());
  const issues = useFetch<GhIssue[]>(repoOk ? `/api/github/issues?repo=${encodeURIComponent(repo.trim())}` : null, [repo]);

  useEffect(() => { if (settings.data) { setFutures(settings.data.defaultFutures); setShipMode(settings.data.shipMode); setMinutes(settings.data.budget.maxMinutes); } }, [settings.data]);
  useEffect(() => { if (strategies.data) setPicked(strategies.data.filter((s) => s.enabled).map((s) => s.id)); }, [strategies.data]);
  useEffect(() => { if (issues.data && issues.data.length === 0) setMode('text'); }, [issues.data]);

  const maxTokens = settings.data?.budget.maxTokens ?? 400_000;
  const cap = useMemo(() => (futures * maxTokens * 3.6) / 1_000_000, [futures, maxTokens]);
  const maxRequests = settings.data?.budget.maxRequests ?? 40;
  const lanes = Math.min(futures, meta.data?.lanes ?? 1);
  // Four turns for each future and two for the judge, as the server checks.
  const maxFutures = Math.max(1, Math.min(8, Math.floor((maxRequests - 2) / 4)));
  const ghMissing = repos.data ? !repos.data.connected : repos.error instanceof ApiError;
  const [filter, setFilter] = useState('');
  const suggestions = (repos.data?.repos ?? []).filter((r) => r.fullName.toLowerCase().includes((filter || repo).toLowerCase())).slice(0, 6);

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!repoOk) e.repo = 'Enter a GitHub repository as owner/name.';
    if (mode === 'issue' && !issue) e.issue = 'Pick an issue, or describe the bug instead.';
    if (mode === 'text' && !title.trim() && !prompt.trim()) e.title = 'Describe the bug in a sentence.';
    if (!picked.length) e.strategies = 'Pick at least one strategy.';
    setErrors(e);
    if (Object.keys(e).length) return;
    setSubmitting(true);
    try {
      const { id } = await api<{ id: string }>('/api/runs', { method: 'POST', json: { repo: repo.trim(), issueNumber: mode === 'issue' ? issue : undefined, title: mode === 'text' ? title : undefined, prompt: mode === 'text' ? prompt : undefined, reproCmd: repro.trim() || undefined, futures, strategies: picked, shipMode, budget: { maxMinutes: minutes } } });
      nav(`/forecasts/${id}`);
    } catch (err) { toast((err as Error).message, 'error'); setSubmitting(false); }
  };

  return (
    <>
      <PageHeader title="New forecast" subtitle="Forkcast reproduces the bug once, checkpoints the computer, and forks it into futures that each try a different fix." />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-5">
          <Card className="p-5 space-y-4">
            <Step n={1} title="Repository" />
            {ghMissing && <Notice>Forkcast can't list your GitHub repositories, because the GitHub connector isn't set up. You can still type a public repository, add the connector under Connectors, or run the sample forecast from the overview.</Notice>}
            <Field label="GitHub repository" htmlFor="repo" error={errors.repo} hint="Forkcast downloads it into a fresh Sprite. It never pushes to your default branch.">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted"><IconSearch size={15} /></span>
                <input id="repo" className="input pl-9" placeholder="owner/name" value={repo} autoComplete="off" spellCheck={false}
                  onChange={(e) => { setRepo(e.target.value); setFilter(e.target.value); setIssue(null); }} />
              </div>
            </Field>
            {!repoOk && suggestions.length > 0 && (
              <div className="flex flex-wrap gap-2">{suggestions.map((r) => <button key={r.fullName} onClick={() => { setRepo(r.fullName); setFilter(''); }} className="h-8 px-3 rounded-full border border-line-strong text-[12.5px] hover:bg-surface-2 cursor-pointer">{r.fullName}{r.private ? ' 🔒' : ''}</button>)}</div>
            )}
            {repos.loading && <Skeleton className="h-8 w-2/3" />}
          </Card>

          <Card className="p-5 space-y-4">
            <Step n={2} title="What's wrong" />
            <Segmented label="Source of the bug" value={mode} onChange={setMode} options={[{ value: 'issue', label: 'Pick an issue', hint: 'Forkcast reads its title and text' }, { value: 'text', label: 'Describe it', hint: 'Paste a stack trace or a sentence' }]} />
            {mode === 'issue' ? (
              <div>
                {!repoOk ? <p className="text-muted text-[13px]">Choose a repository to see its open issues.</p>
                  : issues.loading ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-11" />)}</div>
                  : issues.error ? <p className="text-ember text-[13px]">{issues.error.message}</p>
                  : issues.data?.length === 0 ? <p className="text-muted text-[13px]">This repository has no open issues. Describe the bug instead.</p>
                  : (
                    <ul className="max-h-72 overflow-auto scroll-thin divide-y divide-line border border-line rounded-lg" role="listbox" aria-label="Open issues">
                      {issues.data?.map((i) => (
                        <li key={i.number}><button role="option" aria-selected={issue === i.number} onClick={() => setIssue(i.number)} className={`w-full text-left px-3 py-2.5 flex items-start gap-3 cursor-pointer ${issue === i.number ? 'bg-green-soft' : 'hover:bg-surface-2'}`}>
                          <span className="font-mono text-[12px] text-muted tnum mt-0.5">#{i.number}</span>
                          <span className="min-w-0"><span className="block text-[13.5px] font-medium truncate">{i.title}</span>{i.labels.length > 0 && <span className="block text-[12px] text-muted truncate">{i.labels.join(' · ')}</span>}</span>
                        </button></li>
                      ))}
                    </ul>
                  )}
                {errors.issue && <p className="text-[12.5px] text-ember mt-2">{errors.issue}</p>}
              </div>
            ) : (
              <div className="space-y-4">
                <Field label="Title" htmlFor="title" error={errors.title}><input id="title" className="input" placeholder="Checkout total is off by a kobo" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
                <Field label="Details" htmlFor="prompt" hint="What happens, what you expected, and any stack trace."><textarea id="prompt" className="input min-h-[110px]" value={prompt} onChange={(e) => setPrompt(e.target.value)} /></Field>
              </div>
            )}
            <Field label="Command that shows the bug (optional)" htmlFor="repro" hint="It must fail now and pass once the bug is fixed. Leave empty to use the project's test command.">
              <input id="repro" className="input input-mono" placeholder="npm test -- test/money.test.js" value={repro} onChange={(e) => setRepro(e.target.value)} spellCheck={false} />
            </Field>
          </Card>

          <Card className="p-5 space-y-5">
            <Step n={3} title="Futures" />
            <Field label={`Number of futures: ${futures}`} htmlFor="futures" hint={`Each future is its own Sprite, forked from the same checkpoint. ${lanes === 1 ? 'Your plan has room for one at a time, so they run in turn.' : `${lanes} run at a time.`}`}>
              <input id="futures" type="range" min={1} max={maxFutures} value={Math.min(futures, maxFutures)} onChange={(e) => setFutures(Number(e.target.value))} className="w-full accent-[var(--green-strong)]" />
            </Field>
            <div>
              <div className="text-[13px] font-medium mb-2">Strategies</div>
              {strategies.loading ? <Skeleton className="h-9 w-full" /> : (
                <div className="flex flex-wrap gap-2">
                  {strategies.data?.filter((s) => s.enabled).map((s) => {
                    const on = picked.includes(s.id);
                    return <button key={s.id} aria-pressed={on} title={s.intent} onClick={() => setPicked((p) => (on ? p.filter((x) => x !== s.id) : [...p, s.id]))} className={`h-9 px-3.5 rounded-full border text-[13px] cursor-pointer transition ${on ? 'border-green-strong bg-green-soft text-text' : 'border-line-strong text-muted hover:text-text'}`}>{s.name}</button>;
                  })}
                </div>
              )}
              <p className="text-[12.5px] text-muted mt-2">{errors.strategies ?? 'Futures cycle through the strategies you pick, so each one attacks the bug differently.'}</p>
            </div>
            <Field label={`Time limit per future: ${minutes} min`} htmlFor="minutes"><input id="minutes" type="range" min={2} max={30} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="w-full accent-[var(--green-strong)]" /></Field>
          </Card>

          <Card className="p-5 space-y-4">
            <Step n={4} title="When a future wins" />
            <Segmented label="Ship mode" value={shipMode} onChange={setShipMode} options={[{ value: 'ask', label: 'Ask me', hint: 'Show the winner; I open the PR' }, { value: 'auto', label: 'Open a draft PR', hint: 'As soon as a future wins' }]} />
          </Card>
        </div>

        <aside className="lg:sticky lg:top-8 h-fit space-y-3">
          <Card className="p-5">
            <h3 className="font-semibold">Summary</h3>
            <dl className="mt-3 space-y-2 text-[13px]">
              <Row k="Repository" v={repoOk ? repo : '–'} />
              <Row k="Bug" v={mode === 'issue' ? (issue ? `Issue #${issue}` : '–') : title || '–'} />
              <Row k="Futures" v={lanes === 1 ? `${futures}, one at a time` : `${futures}, ${lanes} at a time`} />
              <Row k="Strategies" v={String(picked.length)} />
              <Row k="Ship" v={shipMode === 'ask' ? 'Ask me' : 'Draft PR'} />
            </dl>
            <div className="mt-4 pt-4 border-t border-line text-[12.5px] text-muted">{!meta.data ? 'Checking the model and its limits…' : meta.data.free ? <>At most <span className="text-text font-medium tnum">{maxRequests} model requests</span>, on a free model. Free accounts have a daily limit, so Forkcast stops early if it runs out.</> : <>Spending cap: about <span className="text-text font-medium tnum">{usd(cap)}</span> in model tokens if every future uses its whole budget. Most forecasts use a small part of it.</>}</div>
            <Button variant="primary" size="lg" className="w-full mt-4" onClick={submit} loading={submitting} icon={<IconPlay size={15} />}>Start forecast</Button>
          </Card>
          <p className="text-[12px] text-muted px-1">Futures have no API keys and no network beyond package registries. Forkcast never merges and never pushes to your default branch.</p>
        </aside>
      </div>
    </>
  );
}

function Step({ n, title }: { n: number; title: string }) {
  return <div className="flex items-center gap-2.5"><span className="size-6 rounded-full bg-surface-3 grid place-items-center text-[12px] font-semibold tnum">{n}</span><h2 className="font-semibold text-[15px]">{title}</h2></div>;
}
function Row({ k, v }: { k: string; v: string }) { return <div className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="font-medium truncate text-right">{v}</dd></div>; }
function Notice({ children }: { children: React.ReactNode }) { return <div className="flex gap-2.5 rounded-lg border border-amber/40 bg-amber-soft p-3 text-[13px]"><span className="text-amber mt-0.5"><IconAlert size={16} /></span><span className="text-text-2">{children}</span></div>; }
