import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { IconAlert, IconCheck, IconX } from './icons';

/* ---------- Logo ---------- */
export function LogoMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs><linearGradient id={`w${id}`} x1="32" y1="40" x2="32" y2="6" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#0E9F6E" /><stop offset="1" stopColor="#3EE3A0" /></linearGradient></defs>
      <g fill="none" strokeLinecap="round" strokeWidth="4.6">
        <path d="M32 38 C32 28 17 29 17 17.5" stroke="var(--branch)" />
        <path d="M32 38 C32 28 47 29 47 17.5" stroke="var(--branch)" />
        <path d="M32 52 L32 38" stroke="var(--text)" />
        <path d="M32 38 L32 14" stroke={`url(#w${id})`} />
      </g>
      <circle cx="17" cy="14.5" r="3.6" fill="var(--bg)" stroke="var(--branch)" strokeWidth="2.6" />
      <circle cx="47" cy="14.5" r="3.6" fill="var(--bg)" stroke="var(--branch)" strokeWidth="2.6" />
      <circle cx="32" cy="9.5" r="6.2" fill={`url(#w${id})`} />
      <circle cx="32" cy="9.5" r="2.2" fill="var(--bg)" />
      <circle cx="32" cy="55.5" r="4.2" fill="var(--text)" />
    </svg>
  );
}
export function Logo({ size = 26 }: { size?: number }) {
  return <span className="inline-flex items-center gap-2"><LogoMark size={size} /><span className="font-semibold tracking-[-0.02em]" style={{ fontSize: size * 0.72 }}>forkcast</span></span>;
}

/* ---------- Buttons ---------- */
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
export function Button({ variant = 'secondary', size = 'md', loading, icon, children, className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean; icon?: ReactNode }) {
  const v: Record<Variant, string> = {
    primary: 'bg-green-strong text-[#04150E] hover:brightness-110 shadow-[0_1px_0_rgb(255_255_255/.25)_inset] font-semibold',
    secondary: 'bg-surface border border-line-strong text-text hover:bg-surface-2',
    ghost: 'text-text-2 hover:bg-surface-2 hover:text-text',
    danger: 'bg-surface border border-line-strong text-ember hover:bg-ember-soft',
  };
  const s = { sm: 'h-8 px-3 text-[13px] gap-1.5 rounded-lg', md: 'h-9 px-3.5 text-[13.5px] gap-2 rounded-lg', lg: 'h-11 px-5 text-[15px] gap-2 rounded-xl' }[size];
  return (
    <button {...p} disabled={p.disabled || loading} className={`inline-flex items-center justify-center whitespace-nowrap transition select-none disabled:opacity-55 disabled:cursor-not-allowed cursor-pointer ${v[variant]} ${s} ${className}`}>
      {loading ? <Spinner size={14} /> : icon}
      {children}
    </button>
  );
}
export function Spinner({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" className="spin" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".25" strokeWidth="3" fill="none" /><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" fill="none" strokeLinecap="round" /></svg>;
}

/* ---------- Pills ---------- */
const TONES = {
  neutral: 'bg-surface-2 text-text-2 border-line', green: 'bg-green-soft text-green border-transparent', frost: 'bg-frost-soft text-frost border-transparent',
  amber: 'bg-amber-soft text-amber border-transparent', ember: 'bg-ember-soft text-ember border-transparent', violet: 'bg-violet-soft text-violet border-transparent',
};
export type Tone = keyof typeof TONES;
export function Pill({ tone = 'neutral', children, dot, pulse, className = '' }: { tone?: Tone; children: ReactNode; dot?: boolean; pulse?: boolean; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-[2px] text-[12px] font-medium whitespace-nowrap ${TONES[tone]} ${className}`}>
      {dot && <span className={`size-1.5 rounded-full bg-current ${pulse ? 'blink' : ''}`} />}
      {children}
    </span>
  );
}
export function statusTone(s: string): Tone {
  if (['ready', 'shipped', 'passed', 'winner'].includes(s)) return 'green';
  if (['failed', 'disqualified'].includes(s)) return 'ember';
  if (['cancelled', 'waiting', 'skipped'].includes(s)) return 'neutral';
  if (s === 'queued' || s === 'forking') return 'violet';
  return 'frost';
}

/* ---------- Layout bits ---------- */
export function Card({ children, className = '', ...p }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return <div {...p} className={`card ${className}`}>{children}</div>;
}
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
      <div className="min-w-0">
        <h1 className="text-[24px] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
        {subtitle && <p className="text-muted mt-1 text-[13.5px]">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>*]:flex-1">{actions}</div>}
    </div>
  );
}
export function Skeleton({ className = '' }: { className?: string }) { return <div className={`skeleton ${className}`} />; }

export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center text-center px-6 py-14">
      {icon && <div className="mb-4 text-muted">{icon}</div>}
      <h3 className="text-[15.5px] font-semibold">{title}</h3>
      {body && <p className="mt-1.5 max-w-md text-muted text-[13.5px]">{body}</p>}
      {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
export function ErrorState({ error, onRetry }: { error: { message: string }; onRetry?: () => void }) {
  return (
    <div role="alert" className="card flex items-start gap-3 p-4 border-ember/40">
      <span className="text-ember mt-0.5"><IconAlert size={18} /></span>
      <div className="flex-1 min-w-0"><p className="font-medium">Something went wrong</p><p className="text-muted text-[13px] mt-0.5 break-words">{error.message}</p></div>
      {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

/* ---------- Form controls ---------- */
export function Field({ label, hint, children, htmlFor, error }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string; error?: string }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[13px] font-medium text-text">{label}</label>
      {children}
      {error ? <p className="text-[12.5px] text-ember">{error}</p> : hint ? <p className="text-[12.5px] text-muted">{hint}</p> : null}
    </div>
  );
}
export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0"><label htmlFor={id} className="font-medium text-[13.5px] cursor-pointer">{label}</label>{description && <p className="text-muted text-[12.5px] mt-0.5">{description}</p>}</div>
      <button id={id} role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={`relative shrink-0 h-6 w-10 rounded-full transition cursor-pointer disabled:opacity-50 ${checked ? 'bg-green-strong' : 'bg-surface-3 border border-line-strong'}`}>
        <span className={`absolute top-[3px] size-[18px] rounded-full bg-white shadow transition-all ${checked ? 'left-[19px]' : 'left-[3px]'}`} />
      </button>
    </div>
  );
}
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; hint?: string }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-2" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={`text-left rounded-lg border px-3 py-2.5 transition cursor-pointer ${value === o.value ? 'border-green-strong bg-green-soft' : 'border-line-strong bg-surface hover:bg-surface-2'}`}>
          <span className="block font-medium text-[13.5px]">{o.label}</span>
          {o.hint && <span className="block text-[12px] text-muted mt-0.5">{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

/* ---------- Toasts ---------- */
interface Toast { id: number; text: string; tone: 'ok' | 'error' }
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'error') => void>(() => {});
export function useToast() { return useContext(ToastCtx); }
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const n = useRef(0);
  const push = useCallback((text: string, tone: 'ok' | 'error' = 'ok') => {
    const id = ++n.current;
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="fixed z-50 bottom-4 right-4 left-4 sm:left-auto flex flex-col gap-2 items-stretch sm:items-end pointer-events-none">
        {toasts.map((t) => (
          <div key={t.id} className="rise pointer-events-auto card px-3.5 py-2.5 flex items-center gap-2.5 text-[13.5px] max-w-md shadow-lg">
            <span className={t.tone === 'ok' ? 'text-green' : 'text-ember'}>{t.tone === 'ok' ? <IconCheck size={16} /> : <IconX size={16} />}</span>
            <span className="min-w-0 break-words">{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------- Copy ---------- */
export function useCopy() {
  const toast = useToast();
  return async (text: string, what = 'Copied') => {
    try { await navigator.clipboard.writeText(text); toast(what); } catch { toast('Copy failed. Select the text and copy it yourself.', 'error'); }
  };
}

/* ---------- Drawer ---------- */
export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); prev?.focus(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div ref={ref} tabIndex={-1} className="absolute right-0 top-0 bottom-0 w-full sm:w-[640px] bg-surface border-l border-line flex flex-col outline-none rise">
        <div className="flex items-center justify-between gap-3 px-5 h-14 border-b border-line shrink-0">
          <div className="font-semibold min-w-0 truncate">{title}</div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close"><IconX /></Button>
        </div>
        <div className="flex-1 overflow-auto scroll-thin">{children}</div>
      </div>
    </div>
  );
}
