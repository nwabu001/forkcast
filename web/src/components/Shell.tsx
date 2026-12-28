import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import { Logo, Pill, Button } from './ui';
import { IconHome, IconRepo, IconLayers, IconPlug, IconGear, IconPlus, IconSun, IconMoon, IconMenu, IconX } from './icons';
import type { Meta } from '../lib/api';

export function useTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? 'dark');
  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('fc-theme', theme); } catch { /* private mode */ } document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#0B1220' : '#FAFAF7'); }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))] as const;
}

export function ThemeButton() {
  const [theme, toggle] = useTheme();
  return <Button variant="ghost" size="sm" onClick={toggle} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}>{theme === 'dark' ? <IconSun /> : <IconMoon />}</Button>;
}

const NAV = [
  { to: '/', label: 'Overview', icon: IconHome, end: true },
  { to: '/repos', label: 'Repositories', icon: IconRepo },
  { to: '/strategies', label: 'Strategies', icon: IconLayers },
  { to: '/connectors', label: 'Connectors', icon: IconPlug },
  { to: '/settings', label: 'Settings', icon: IconGear },
];

export function Shell({ meta, children }: { meta?: Meta; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'n' || e.key === 'N') { e.preventDefault(); nav('/new'); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [nav]);

  const sidebar = (
    <nav className="flex flex-col h-full" aria-label="Main">
      <div className="h-16 flex items-center px-5"><Link to="/" aria-label="Forkcast home"><Logo size={26} /></Link></div>
      <div className="px-3">
        <Link to="/new" className="flex items-center justify-center gap-2 h-10 rounded-lg bg-green-strong text-[#04150E] font-semibold text-[13.5px] hover:brightness-110 transition">
          <IconPlus size={16} /> New forecast <kbd className="ml-1 text-[11px] font-mono opacity-60 border border-black/20 rounded px-1">N</kbd>
        </Link>
      </div>
      <ul className="mt-5 px-3 space-y-0.5">
        {NAV.map((n) => (
          <li key={n.to}>
            <NavLink to={n.to} end={n.end} className={({ isActive }) => `flex items-center gap-3 h-9 px-3 rounded-lg text-[13.5px] transition ${isActive ? 'bg-surface-3 text-text font-medium' : 'text-text-2 hover:bg-surface-2 hover:text-text'}`}>
              <n.icon size={17} /> {n.label}
            </NavLink>
          </li>
        ))}
      </ul>
      <div className="mt-auto p-4 space-y-3">
        {meta && (
          <div className="rounded-lg border border-line p-3 text-[12px] space-y-1.5">
            <div className="flex items-center justify-between"><span className="text-muted">Model</span>{meta.simulated ? <Pill tone="amber">Simulated</Pill> : <span className="font-medium truncate max-w-[120px]" title={meta.model}>{meta.model}</span>}</div>
            {meta.free && !meta.simulated && <div className="flex items-center justify-between"><span className="text-muted">Model cost</span><span className="font-medium">Free tier</span></div>}
            <div className="flex items-center justify-between"><span className="text-muted">Futures run on</span><span className="font-medium">{meta.driver === 'sprites' ? 'Fly.io Sprites' : 'Local folders'}</span></div>
            {meta.lanes !== undefined && <div className="flex items-center justify-between"><span className="text-muted">At a time</span><span className="font-medium">{meta.lanes === 1 ? 'One future' : `${meta.lanes} futures`}</span></div>}
          </div>
        )}
        <div className="flex items-center justify-between text-[12px] text-muted"><span>Forkcast {meta?.version ?? ''}</span><ThemeButton /></div>
      </div>
    </nav>
  );

  return (
    <div className="min-h-full lg:grid lg:grid-cols-[248px_1fr]">
      <aside className="hidden lg:block sticky top-0 h-screen border-r border-line bg-surface/60">{sidebar}</aside>
      <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between h-14 px-4 border-b border-line bg-bg/90 backdrop-blur">
        <Link to="/" aria-label="Forkcast home"><Logo size={22} /></Link>
        <div className="flex items-center gap-1">
          <Link to="/new" className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-green-strong text-[#04150E] font-semibold text-[13px]"><IconPlus size={15} />New</Link>
          <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label="Open menu"><IconMenu size={18} /></Button>
        </div>
      </header>
      {open && (
        <div className="lg:hidden fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/45" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-0 bottom-0 w-[280px] bg-surface border-r border-line rise">
            <div className="absolute right-2 top-3"><Button variant="ghost" size="sm" onClick={() => setOpen(false)} aria-label="Close menu"><IconX /></Button></div>
            {sidebar}
          </div>
        </div>
      )}
      <main className="min-w-0 px-4 sm:px-6 lg:px-10 py-6 lg:py-9 max-w-[1320px] w-full">{children}</main>
    </div>
  );
}
