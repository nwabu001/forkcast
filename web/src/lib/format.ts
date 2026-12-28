export function ago(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export function parseTime(iso: string | null | undefined) { return iso ? Date.parse(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z') : NaN; }
export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !isFinite(seconds)) return '–';
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
  const m = Math.floor(seconds / 60); const s = Math.round(seconds % 60);
  return m < 60 ? `${m}m ${String(s).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
export function usd(n: number) { return n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(n >= 100 ? 0 : 2)}`; }
export function compact(n: number) { return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n); }
export function pct(n: number | null) { return n === null ? '–' : `${Math.round(n * 100)}%`; }

export const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued', preparing: 'Preparing', reproducing: 'Reproducing', forking: 'Forking', racing: 'Running futures', verifying: 'Verifying', judging: 'Judging',
  ready: 'Ready', shipping: 'Opening PR', shipped: 'PR opened', failed: 'Failed', cancelled: 'Cancelled',
};
export const FUTURE_LABEL: Record<string, string> = {
  waiting: 'Waiting', skipped: 'Not run', forking: 'Forking', ready: 'Starting', working: 'Working', verifying: 'Verifying', passed: 'Passed', failed: 'Failed', disqualified: 'Disqualified', winner: 'Winner',
};
