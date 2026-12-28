import { useMediaQuery } from '../lib/hooks';
import type { Status } from '../lib/api';

export interface Lane { n: number; name: string; status: string; progress: number; score?: number | null }

const color = (s: string) =>
  s === 'waiting' || s === 'skipped' ? 'var(--branch)' : s === 'winner' || s === 'passed' ? 'var(--green)' : s === 'failed' || s === 'disqualified' ? 'var(--ember)' : s === 'verifying' ? 'var(--amber)' : s === 'forking' || s === 'ready' ? 'var(--violet)' : 'var(--frost)';

/**
 * The forecast drawn as the logo, alive: the reproduced bug on the left, one checkpoint, and a branch per future.
 * Branches animate while futures work and settle into green, red or the winning glow.
 */
export function Timeline({ status, lanes, checkpoint, winner }: { status: Status; lanes: Lane[]; checkpoint?: string; winner?: number | null }) {
  const compact = useMediaQuery('(max-width: 640px)');
  const W = compact ? 420 : 1000;
  const n = Math.max(lanes.length, 1);
  const gap = compact ? 34 : 44;
  const H = Math.max(compact ? 170 : 210, n * gap + 56);
  const mid = H / 2;
  const x0 = compact ? 18 : 28; const cpX = compact ? 92 : 190; const forkX = compact ? 128 : 260; const bendX = compact ? 210 : 430; const endX = W - (compact ? 22 : 40);
  const ys = lanes.map((_, i) => (n === 1 ? mid : 28 + i * ((H - 56) / (n - 1))));
  const prepping = ['queued', 'preparing', 'reproducing'].includes(status);
  const hasCheckpoint = Boolean(checkpoint) || !prepping;
  const stemColor = prepping ? 'var(--frost)' : 'var(--text)';
  const fontMain = compact ? 11 : 13;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label={`Forecast timeline: ${lanes.length} futures${winner ? `, future ${winner} won` : ''}`}>
      <defs>
        {/* Sized by the drawing, not the shape: the middle lane is a flat line, and a flat shape has no box to size by. */}
        <linearGradient id="tl-win" gradientUnits="userSpaceOnUse" x1={forkX} x2={endX} y1="0" y2="0"><stop offset="0" stopColor="#0E9F6E" /><stop offset="1" stopColor="#3EE3A0" /></linearGradient>
        <filter id="tl-glow" filterUnits="userSpaceOnUse" x="0" y="-20" width={W} height={H + 40}><feGaussianBlur stdDeviation="5" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
        <pattern id="tl-grid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="var(--line)" strokeWidth="1" opacity=".55" /></pattern>
      </defs>
      <rect width={W} height={H} fill="url(#tl-grid)" opacity=".5" />

      {/* stem: the reproduced bug → checkpoint → fork point */}
      <path d={`M${x0} ${mid} H${hasCheckpoint ? forkX : cpX}`} stroke={stemColor} strokeWidth={compact ? 4 : 5} strokeLinecap="round" fill="none" className="draw" style={{ ['--len' as string]: 400 }} />
      {prepping && <path d={`M${x0} ${mid} H${cpX}`} stroke="var(--frost)" strokeWidth={2} className="flow" fill="none" opacity=".9" />}
      <circle cx={x0} cy={mid} r={compact ? 6 : 7.5} fill="var(--ember)" />
      {!compact && <text x={x0 - 2} y={mid + 26} fontSize={12} fill="var(--muted)">bug</text>}
      <g>
        {prepping && <circle cx={cpX} cy={mid} r={10} fill="none" stroke="var(--frost)" strokeWidth={2} className="pulse-ring" />}
        <rect x={cpX - 9} y={mid - 9} width={18} height={18} rx={5} fill={hasCheckpoint ? 'var(--text)' : 'var(--surface-3)'} stroke={hasCheckpoint ? 'none' : 'var(--frost)'} strokeWidth={2} transform={`rotate(45 ${cpX} ${mid})`} />
        {!compact && <text x={cpX} y={mid + 30} fontSize={12} textAnchor="middle" fill="var(--muted)" className="tnum">{checkpoint ? `checkpoint ${checkpoint}` : prepping ? 'reproducing…' : 'checkpoint'}</text>}
      </g>

      {/* branches */}
      {hasCheckpoint && lanes.map((l, i) => {
        const y = ys[i]; const c = color(l.status); const isWin = l.n === winner || l.status === 'winner';
        const path = `M${forkX} ${mid} C${forkX + (bendX - forkX) * 0.55} ${mid}, ${bendX - (bendX - forkX) * 0.45} ${y}, ${bendX} ${y} H${endX}`;
        const working = l.status === 'working';
        const dq = l.status === 'disqualified';
        const px = bendX + (endX - bendX) * Math.min(1, Math.max(0.02, l.progress));
        return (
          <g key={l.n} style={{ animationDelay: `${i * 80}ms` }}>
            <path d={path} fill="none" stroke="var(--branch)" strokeWidth={compact ? 3 : 3.5} strokeLinecap="round" opacity={l.status === 'waiting' || l.status === 'skipped' ? '.3' : '.55'} strokeDasharray={l.status === 'skipped' ? '2 8' : undefined} className={l.status === 'skipped' ? undefined : 'draw'} style={{ ['--len' as string]: 1200, animationDelay: `${i * 80}ms` }} />
            {(working || l.status === 'verifying') && <path d={`M${bendX} ${y} H${px}`} stroke={c} strokeWidth={compact ? 3 : 3.5} strokeLinecap="round" fill="none" />}
            {working && <path d={`M${px} ${y} H${endX}`} stroke={c} strokeWidth={2} fill="none" className="flow" opacity=".7" />}
            {['passed', 'failed', 'winner', 'disqualified'].includes(l.status) && (
              <path d={path} fill="none" stroke={isWin ? 'url(#tl-win)' : c} strokeWidth={isWin ? (compact ? 5 : 6) : compact ? 3 : 3.5} strokeLinecap="round"
                strokeDasharray={dq ? '6 7' : undefined} filter={isWin ? 'url(#tl-glow)' : undefined} opacity={isWin || l.status === 'passed' ? 1 : 0.85} />
            )}
            {working && <circle cx={px} cy={y} r={compact ? 4 : 5} fill={c}><animate attributeName="r" values={compact ? '3.5;5;3.5' : '4;6.5;4'} dur="1.4s" repeatCount="indefinite" /></circle>}
            {/* end node */}
            <circle cx={endX} cy={y} r={isWin ? (compact ? 9 : 11) : compact ? 6 : 7.5} fill={['passed', 'winner'].includes(l.status) ? (isWin ? 'url(#tl-win)' : 'var(--green)') : ['failed', 'disqualified'].includes(l.status) ? 'var(--ember)' : 'var(--surface)'} stroke={c} strokeWidth={2.5} />
            {isWin && <circle cx={endX} cy={y} r={compact ? 3 : 4} fill="var(--bg)" />}
            {/* labels */}
            <text x={bendX + 8} y={y - (compact ? 7 : 9)} fontSize={fontMain} fontWeight={isWin ? 650 : 500} fill={isWin ? 'var(--green)' : l.status === 'waiting' || l.status === 'skipped' ? 'var(--muted)' : 'var(--text-2)'}>
              {compact ? `${l.n}` : `${l.n} · ${l.name}${l.status === 'waiting' ? ' · waiting' : l.status === 'skipped' ? ' · not run' : ''}`}
            </text>
            {!compact && l.score != null && ['passed', 'winner', 'failed'].includes(l.status) && (
              <text x={endX - 18} y={y - 10} fontSize={12} textAnchor="end" fill="var(--muted)" className="tnum">{l.score.toFixed(0)}</text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** Tiny branch glyph for lists: one dot per future, coloured by result. */
export function MiniBranches({ results, winner }: { results: string[]; winner: number | null }) {
  if (!results.length) return <span className="inline-block w-[72px] h-4" />;
  const W = 14 + results.length * 11;
  return (
    <svg width={W} height={18} viewBox={`0 0 ${W} 18`} aria-hidden="true">
      <path d={`M2 9H${W - 4}`} stroke="var(--branch)" strokeWidth={1.5} />
      {results.map((r, i) => (
        <circle key={i} cx={10 + i * 11} cy={9} r={i + 1 === winner ? 4.6 : 3.6} fill={color(r === 'winner' ? 'winner' : r)} stroke={i + 1 === winner ? 'var(--bg)' : 'none'} strokeWidth={1.5} />
      ))}
    </svg>
  );
}
