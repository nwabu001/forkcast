import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ACTIVE, type Overview as OverviewData } from '../lib/api';
import { useFetch, useInterval } from '../lib/hooks';
import { ago, duration, pct, usd, STATUS_LABEL } from '../lib/format';
import { Button, Card, EmptyState, ErrorState, PageHeader, Pill, Skeleton, statusTone, useToast, LogoMark } from '../components/ui';
import { MiniBranches } from '../components/Timeline';
import { IconPlay, IconPlus, IconPR, IconChevron } from '../components/icons';

export function Overview() {
  const { data, error, loading, reload } = useFetch<OverviewData>('/api/overview');
  useInterval(() => void reload(), data?.active ? 4000 : 20000);
  const nav = useNavigate(); const toast = useToast();
  const [starting, setStarting] = useState(false);
  const sample = async () => {
    setStarting(true);
    try { const { id } = await api<{ id: string }>('/api/runs/sample', { method: 'POST' }); nav(`/forecasts/${id}`); }
    catch (e) { toast((e as Error).message, 'error'); setStarting(false); }
  };

  return (
    <>
      <PageHeader title="Overview" subtitle="Every bug, fixed in forked futures. Merge the one that passes."
        actions={<><Button onClick={sample} loading={starting} icon={<IconPlay size={14} />}>Run the sample forecast</Button><Button variant="primary" onClick={() => nav('/new')} icon={<IconPlus size={15} />}>New forecast</Button></>} />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <Stat label="Forecasts this week" value={data ? String(data.week.forecasts) : undefined} />
        <Stat label="Found a passing fix" value={data ? pct(data.week.greenRate) : undefined} hint="Share of finished forecasts with a winner" />
        <Stat label="Median time to a fix" value={data ? duration(data.week.medianSeconds) : undefined} />
        <Stat label="Model spend this week" value={data ? (data.week.spendUsd === 0 ? '$0' : usd(data.week.spendUsd)) : undefined} hint={data ? `${data.week.pullRequests} pull request${data.week.pullRequests === 1 ? '' : 's'} opened` : undefined} />
      </div>

      {error && <ErrorState error={error} onRetry={reload} />}

      <Card>
        <div className="flex items-center justify-between px-5 h-14 border-b border-line">
          <h2 className="font-semibold">Recent forecasts</h2>
          {data?.active ? <Pill tone="frost" dot pulse>{data.active} running</Pill> : null}
        </div>
        {loading && !data ? (
          <div className="p-5 space-y-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : data && data.recent.length === 0 ? (
          <EmptyState icon={<LogoMark size={52} />} title="No forecasts yet"
            body="Point Forkcast at a failing test and watch several futures try to fix it, each from the same checkpoint. The sample forecast uses a small shop library with a real bill-splitting bug, so you can see the whole flow without a repository of your own."
            action={<><Button variant="primary" onClick={sample} loading={starting} icon={<IconPlay size={14} />}>Run the sample forecast</Button><Button onClick={() => nav('/new')}>Fix one of your bugs</Button></>} />
        ) : (
          <ul className="divide-y divide-line">
            {data?.recent.map((r) => (
              <li key={r.id}>
                <Link to={`/forecasts/${r.id}`} className="flex items-center gap-4 px-5 py-3.5 hover:bg-surface-2/70 transition group">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-medium truncate">{r.title}</span>
                      {r.prUrl && <span className="text-green shrink-0" title="Pull request opened"><IconPR size={14} /></span>}
                    </div>
                    <div className="text-[12.5px] text-muted truncate">{r.repo}{r.issueNumber ? ` #${r.issueNumber}` : ''} · {ago(r.createdAt)}{r.model?.startsWith('Simulated') ? ' · simulated model' : ''}</div>
                  </div>
                  <div className="hidden sm:block"><MiniBranches results={r.results} winner={r.winner} /></div>
                  <Pill tone={statusTone(r.status)} dot pulse={ACTIVE.includes(r.status)}>{r.status === 'ready' && r.winner === null ? 'No fix found' : STATUS_LABEL[r.status]}</Pill>
                  <IconChevron size={16} className="text-muted group-hover:text-text shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value?: string; hint?: string }) {
  return (
    <Card className="p-4">
      <div className="text-[12.5px] text-muted">{label}</div>
      {value === undefined ? <Skeleton className="h-8 w-20 mt-2" /> : <div className="text-[28px] font-semibold tracking-[-0.02em] tnum mt-1 leading-none">{value}</div>}
      {hint && <div className="text-[12px] text-muted mt-2">{hint}</div>}
    </Card>
  );
}
