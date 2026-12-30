import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Connectors as ConnectorsData, type Repo, type Settings as SettingsData, type Strategy, type RunSummary } from '../lib/api';
import { useFetch } from '../lib/hooks';
import { ago } from '../lib/format';
import { Button, Card, EmptyState, ErrorState, Field, PageHeader, Pill, Segmented, Skeleton, Toggle, useToast, LogoMark } from '../components/ui';
import { IconBox, IconCheck, IconExternal, IconPlus, IconRefresh, IconRepo, IconShield, IconX, IconChevron } from '../components/icons';
import { MiniBranches } from '../components/Timeline';

/* ---------------- Repositories ---------------- */
export function Repos() {
  const { data, error, loading, reload, setData } = useFetch<Repo[]>('/api/repos');
  const toast = useToast();
  const [name, setName] = useState(''); const [adding, setAdding] = useState(false);
  const add = async () => {
    if (!name.trim()) return;
    setAdding(true);
    try { await api('/api/repos', { method: 'POST', json: { fullName: name } }); setName(''); toast('Repository added and watched.'); await reload(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setAdding(false); }
  };
  return (
    <>
      <PageHeader title="Repositories" subtitle="Forkcast watches these for issues labelled forkcast, and remembers how to install and test each one." />
      <Card className="p-4 mb-5">
        <form className="flex flex-col sm:flex-row gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <label htmlFor="add-repo" className="sr-only">GitHub repository</label>
          <input id="add-repo" className="input" placeholder="owner/name or a GitHub URL" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
          <Button type="submit" variant="primary" loading={adding} icon={<IconPlus size={15} />}>Add repository</Button>
        </form>
      </Card>
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !data ? <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-40" />)}</div>
        : data?.length === 0 ? <Card><EmptyState icon={<IconRepo size={36} />} title="No repositories yet" body="Add a GitHub repository to watch it. Repositories you forecast also appear here." /></Card>
        : <div className="space-y-3">{data?.map((r) => <RepoCard key={r.id} r={r} onSaved={(n) => setData(data.map((x) => (x.id === n.id ? { ...x, ...n } : x)))} />)}</div>}
    </>
  );
}

function RepoCard({ r, onSaved }: { r: Repo; onSaved: (r: Repo) => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ setup_cmd: r.setup_cmd ?? '', test_cmd: r.test_cmd ?? '', repro_cmd: r.repro_cmd ?? '', lint_cmd: r.lint_cmd ?? '', box_folder_id: r.box_folder_id ?? '' });
  const [saving, setSaving] = useState(false);
  const dirty = Object.entries(form).some(([k, v]) => v !== ((r as unknown as Record<string, string | null>)[k] ?? ''));
  const save = async (patch: Record<string, unknown>) => {
    setSaving(true);
    try { const next = await api<Repo>(`/api/repos/${r.id}`, { method: 'PUT', json: patch }); onSaved(next); toast('Saved.'); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setSaving(false); }
  };
  const github = r.source === 'github';
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2"><span className="font-semibold">{r.full_name}</span>{r.private ? <Pill>Private</Pill> : null}{!github && <Pill tone="violet">Local</Pill>}</div>
          <p className="text-[12.5px] text-muted mt-0.5">{r.description ?? (github ? 'GitHub repository' : 'Bundled sample repository')} · {r.runs} forecast{r.runs === 1 ? '' : 's'}{r.prepared_at ? ` · prepared computer for ${r.prepared_sha?.slice(0, 7)} ${ago(r.prepared_at)}` : ''}</p>
        </div>
        {github && <div className="w-full sm:w-64"><Toggle checked={Boolean(r.watched)} onChange={(v) => void save({ watched: v })} label="Watch for the label" description="Start a forecast for new issues" /></div>}
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {([['setup_cmd', 'Install command', 'npm ci'], ['test_cmd', 'Test command', 'npm test'], ['repro_cmd', 'Default reproduction', 'Uses the test command'], ['lint_cmd', 'Lint command (optional)', 'npm run lint']] as const).map(([k, label, ph]) => (
          <Field key={k} label={label} htmlFor={`${k}-${r.id}`}><input id={`${k}-${r.id}`} className="input input-mono" placeholder={`Detected automatically · ${ph}`} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} spellCheck={false} /></Field>
        ))}
        <Field label="Box folder ID (optional)" htmlFor={`box-${r.id}`} hint="Specs in this folder are given to every future, and each Forecast report is saved there.">
          <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted"><IconBox size={15} /></span><input id={`box-${r.id}`} className="input pl-9 input-mono" placeholder="123456789" value={form.box_folder_id} onChange={(e) => setForm({ ...form, box_folder_id: e.target.value.replace(/\D/g, '') })} inputMode="numeric" /></div>
        </Field>
      </div>
      {dirty && <div className="mt-4 flex justify-end gap-2"><Button size="sm" onClick={() => setForm({ setup_cmd: r.setup_cmd ?? '', test_cmd: r.test_cmd ?? '', repro_cmd: r.repro_cmd ?? '', lint_cmd: r.lint_cmd ?? '', box_folder_id: r.box_folder_id ?? '' })}>Discard</Button><Button size="sm" variant="primary" loading={saving} onClick={() => void save(form)}>Save changes</Button></div>}
    </Card>
  );
}

/* ---------------- Strategies ---------------- */
export function Strategies() {
  const { data, error, loading, reload, setData } = useFetch<Strategy[]>('/api/strategies');
  return (
    <>
      <PageHeader title="Strategies" subtitle="Each future gets one strategy, so the attempts don't all make the same mistake. Edit them to match how your team fixes bugs." />
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !data ? <div className="grid gap-3 md:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-48" />)}</div>
        : <div className="grid gap-3 md:grid-cols-2">{data?.map((s) => <StrategyCard key={s.id} s={s} onSaved={(n) => setData(data.map((x) => (x.id === n.id ? n : x)))} />)}</div>}
    </>
  );
}

function StrategyCard({ s, onSaved }: { s: Strategy; onSaved: (s: Strategy) => void }) {
  const toast = useToast();
  const [prompt, setPrompt] = useState(s.prompt); const [temp, setTemp] = useState(s.temperature); const [saving, setSaving] = useState(false);
  useEffect(() => { setPrompt(s.prompt); setTemp(s.temperature); }, [s]);
  const put = async (patch: Partial<Strategy>, msg: string) => {
    setSaving(true);
    try { onSaved(await api<Strategy>(`/api/strategies/${s.id}`, { method: 'PUT', json: patch })); toast(msg); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setSaving(false); }
  };
  const dirty = prompt !== s.prompt || temp !== s.temperature;
  return (
    <Card className={`p-5 flex flex-col ${s.enabled ? '' : 'opacity-75'}`}>
      <Toggle checked={s.enabled} onChange={(v) => void put({ enabled: v }, v ? `${s.name} turned on.` : `${s.name} turned off.`)} label={s.name} description={s.intent} />
      <Field label="Instructions" htmlFor={`p-${s.id}`}><textarea id={`p-${s.id}`} className="input input-mono min-h-[96px] mt-3" value={prompt} onChange={(e) => setPrompt(e.target.value)} /></Field>
      <div className="mt-3 flex items-center gap-3">
        <label htmlFor={`t-${s.id}`} className="text-[12.5px] text-muted shrink-0 w-[120px]">Creativity {temp.toFixed(1)}</label>
        <input id={`t-${s.id}`} type="range" min={0} max={1} step={0.1} value={temp} onChange={(e) => setTemp(Number(e.target.value))} className="flex-1 accent-[var(--green-strong)]" />
      </div>
      {dirty && <div className="mt-3 flex justify-end gap-2"><Button size="sm" onClick={() => { setPrompt(s.prompt); setTemp(s.temperature); }}>Discard</Button><Button size="sm" variant="primary" loading={saving} onClick={() => void put({ prompt, temperature: temp }, 'Strategy saved.')}>Save</Button></div>}
    </Card>
  );
}

/* ---------------- Connectors ---------------- */
export function Connectors() {
  const { data, error, loading, reload } = useFetch<ConnectorsData>('/api/connectors');
  return (
    <>
      <PageHeader title="Connectors" subtitle={data && !data.viaGateway ? 'On Fly.io, Forkcast calls the model and GitHub through Sprites connectors. In local mode it calls them directly.' : 'Forkcast calls the model and GitHub through Sprites connectors. The gateway attaches each key, so neither is stored on a Sprite.'}
        actions={<Button size="sm" onClick={reload} icon={<IconRefresh size={14} />}>Check again</Button>} />
      <Card className="p-4 mb-5 flex items-start gap-3 border-green/30">
        <span className="text-green mt-0.5"><IconShield size={20} /></span>
        <div className="text-[13.5px]"><p className="font-semibold">Futures hold no keys.</p><p className="text-text-2 mt-0.5">They get no connector access at all, and their network is limited to package registries. {data && !data.viaGateway ? 'On Fly.io, only Forkcast’s own Sprite' : 'Only Forkcast’s own Sprite'} can use the connectors. It also holds one limited token, which can only manage Sprites named fc-* and expires on its own.</p></div>
      </Card>
      {error && <ErrorState error={error} onRetry={reload} />}
      {data?.gateway === 'unreachable' && <div className="mb-4"><ErrorState error={{ message: `The Sprites gateway didn't answer: ${data.gatewayError ?? 'unknown error'}. Connectors only work from inside a running Sprite.` }} onRetry={reload} /></div>}
      {data?.viaGateway && !data.spritesToken && <div className="mb-4"><ErrorState error={{ message: 'Forkcast has no Sprites token, so it can’t create futures. Save one with sprite/set-token.ps1, then run sprite/setup.sh again.' }} onRetry={reload} /></div>}
      <Card className="overflow-hidden">
        {loading && !data ? <div className="p-5 space-y-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div> : (
          <ul className="divide-y divide-line">
            {data?.rows.map((r) => (
              <li key={r.provider} className="px-5 py-4 flex flex-wrap items-center gap-4">
                <span className={`size-9 rounded-lg grid place-items-center shrink-0 ${r.configured ? 'bg-green-soft text-green' : 'bg-surface-3 text-muted'}`}>{r.configured ? <IconCheck size={17} /> : <IconX size={17} />}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap"><span className="font-semibold">{r.label}</span>{r.required ? <Pill>Required</Pill> : <Pill tone="violet">Partner add-on</Pill>}</div>
                  <p className="text-[13px] text-text-2 mt-0.5">{r.purpose}</p>
                  {r.note && <p className="text-[12px] text-muted mt-0.5">{r.note}</p>}
                </div>
                {r.configured ? <Pill tone="green" dot>Connected</Pill> : r.setupUrl ? <a href={r.setupUrl} target="_blank" rel="noreferrer noopener"><Button size="sm" icon={<IconExternal size={13} />}>Set up</Button></a> : <Pill tone={r.required ? 'amber' : 'neutral'}>Not set up</Pill>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {data && data.others.length > 0 && <p className="text-[12.5px] text-muted mt-3">Other connectors this Sprite can reach: {data.others.map((o) => o.label).join(', ')}.</p>}
      <p className="text-[12.5px] text-muted mt-4">To add one: Fly.io dashboard → Sprites → Connectors → Add connector. Turn off “Allow all sprites” and grant the name prefix <code className="font-mono">forkcast</code>.</p>
    </>
  );
}

/* ---------------- Settings ---------------- */
export function SettingsPage() {
  const { data, error, loading, reload, setData } = useFetch<SettingsData>('/api/settings');
  const toast = useToast();
  const [polling, setPolling] = useState(false);
  const put = async (patch: Partial<SettingsData>) => {
    if (!data) return;
    const prev = data; setData({ ...data, ...patch });
    try { setData(await api<SettingsData>('/api/settings', { method: 'PUT', json: patch })); toast('Settings saved.'); }
    catch (e) { setData(prev); toast((e as Error).message, 'error'); }
  };
  const poll = async () => { setPolling(true); try { const r = await api<{ started: number }>('/api/watcher/poll', { method: 'POST' }); toast(r.started ? `Started ${r.started} forecast${r.started === 1 ? '' : 's'}.` : 'No new labelled issues.'); } catch (e) { toast((e as Error).message, 'error'); } finally { setPolling(false); } };
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <div className="space-y-3"><Skeleton className="h-8 w-40" />{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}</div>;
  return (
    <>
      <PageHeader title="Settings" subtitle="Defaults for new forecasts. Each forecast can still change them." />
      <div className="grid gap-4 max-w-3xl">
        <Card className="p-5 space-y-4">
          <h2 className="font-semibold">When a future wins</h2>
          <Segmented label="Ship mode" value={data.shipMode} onChange={(v) => void put({ shipMode: v })} options={[{ value: 'ask', label: 'Ask me', hint: 'You review, then open the PR' }, { value: 'auto', label: 'Open a draft PR', hint: 'Right away, as a draft' }]} />
          <Toggle checked={data.commentOnIssue} onChange={(v) => void put({ commentOnIssue: v })} label="Comment on the issue" description="Post a short note with the pull request link." />
        </Card>
        <Card className="p-5 space-y-4">
          <h2 className="font-semibold">Budgets</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <NumberField label="Futures per forecast" value={data.defaultFutures} min={1} max={8} onCommit={(v) => void put({ defaultFutures: v })} />
            <NumberField label="Minutes per future" value={data.budget.maxMinutes} min={1} max={30} onCommit={(v) => void put({ budget: { ...data.budget, maxMinutes: v } })} />
            <NumberField label="Tool calls per future" value={data.budget.maxToolCalls} min={5} max={100} onCommit={(v) => void put({ budget: { ...data.budget, maxToolCalls: v } })} />
            <NumberField label="Model requests per forecast" value={data.budget.maxRequests} min={6} max={1000} onCommit={(v) => void put({ budget: { ...data.budget, maxRequests: v } })} />
            <NumberField label="Tokens per future" value={data.budget.maxTokens} min={20000} max={2000000} step={10000} onCommit={(v) => void put({ budget: { ...data.budget, maxTokens: v } })} />
          </div>
          <p className="text-[12.5px] text-muted">A free OpenRouter account allows 50 model requests a day. Each future needs at least 4, and the judge needs 2.</p>
        </Card>
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-3"><h2 className="font-semibold">GitHub label watcher</h2><Button size="sm" onClick={poll} loading={polling} icon={<IconRefresh size={13} />}>Check now</Button></div>
          <Toggle checked={data.watcherEnabled} onChange={(v) => void put({ watcherEnabled: v })} label="Watch repositories" description="Start a forecast when an issue in a watched repository gets the label. Only works while the Forkcast Sprite is awake." />
          <div className="grid sm:grid-cols-2 gap-4">
            <TextField label="Label" value={data.label} onCommit={(v) => void put({ label: v })} />
            <NumberField label="Check every (minutes)" value={data.pollMinutes} min={1} max={60} onCommit={(v) => void put({ pollMinutes: v })} />
          </div>
        </Card>
        <Card className="p-5 space-y-4">
          <h2 className="font-semibold">Sharing and records</h2>
          <Toggle checked={data.publicShare} onChange={(v) => void put({ publicShare: v })} label="Share links for new forecasts" description="Lets this forecast be opened on the public share address and exported as a replay. Code from private repositories is never shown there." />
          <Toggle checked={data.boxArchive} onChange={(v) => void put({ boxArchive: v })} label="Save reports to Box" description="When a repository has a Box folder, each Forecast report is saved in it." />
        </Card>
      </div>
    </>
  );
}

function NumberField({ label, value, min, max, step = 1, onCommit }: { label: string; value: number; min: number; max: number; step?: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState(String(value)); useEffect(() => setV(String(value)), [value]);
  const id = label.replace(/\W+/g, '-').toLowerCase();
  const commit = () => { const n = Number(v); if (!Number.isFinite(n)) { setV(String(value)); return; } const c = Math.max(min, Math.min(max, Math.round(n / step) * step)); setV(String(c)); if (c !== value) onCommit(c); };
  return <Field label={label} htmlFor={id} hint={`${min.toLocaleString()} to ${max.toLocaleString()}`}><input id={id} className="input tnum" inputMode="numeric" value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} /></Field>;
}
function TextField({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value); useEffect(() => setV(value), [value]);
  const id = label.replace(/\W+/g, '-').toLowerCase();
  return <Field label={label} htmlFor={id}><input id={id} className="input input-mono" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() && v !== value && onCommit(v.trim())} /></Field>;
}

/* ---------------- Public share home ---------------- */
export function ShareHome() {
  const { data, error, loading, reload } = useFetch<RunSummary[]>('/api/public/runs');
  return (
    <div className="max-w-3xl mx-auto">
      <div className="text-center py-10 sm:py-14">
        <LogoMark size={64} className="mx-auto" />
        <h1 className="mt-5 text-[30px] sm:text-[40px] font-semibold tracking-[-0.03em] leading-[1.1]">Every bug, fixed in forked futures.</h1>
        <p className="mt-3 text-text-2 text-[15px] max-w-xl mx-auto">Forkcast reproduces a bug once on a Fly.io Sprite, checkpoints the computer, forks it into futures that each try a different fix against the real tests, and opens a pull request with the one that passes.</p>
      </div>
      <h2 className="font-semibold mb-3">Recent forecasts</h2>
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !data ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16" />)}</div>
        : data?.length === 0 ? <Card><EmptyState title="Nothing shared yet" body="Shared forecasts appear here once they finish." /></Card>
        : (
          <Card className="overflow-hidden"><ul className="divide-y divide-line">
            {data?.map((r) => (
              <li key={r.id}><Link to={`/s/${r.shareToken}`} className="flex items-center gap-4 px-5 py-4 hover:bg-surface-2/70 group">
                <div className="min-w-0 flex-1"><div className="font-medium truncate">{r.title}</div><div className="text-[12.5px] text-muted">{r.repo} · {ago(r.createdAt)}</div></div>
                <MiniBranches results={r.results} winner={r.winner} />
                <IconChevron size={16} className="text-muted group-hover:text-text" />
              </Link></li>
            ))}
          </ul></Card>
        )}
      <p className="text-center text-[12.5px] text-muted mt-8">Built for Fly.io Hack-mas 2026 on Sprites and Sprites connectors.</p>
    </div>
  );
}

export function NotFound() {
  return <Card><EmptyState title="Page not found" body="That address doesn't match anything in Forkcast." action={<Link to="/"><Button>Go to the overview</Button></Link>} /></Card>;
}
