import { BrowserRouter, Route, Routes, Link } from 'react-router-dom';
import { useFetch } from './lib/hooks';
import type { Meta } from './lib/api';
import { Shell, ThemeButton } from './components/Shell';
import { Logo, ToastProvider } from './components/ui';
import { Overview } from './pages/Overview';
import { NewForecast } from './pages/NewForecast';
import { ForecastPage } from './pages/Forecast';
import { Repos, Strategies, Connectors, SettingsPage, ShareHome, NotFound } from './pages/Manage';

export function App() {
  const meta = useFetch<Meta>('/api/meta');
  const share = meta.data?.share;
  if (!meta.data && meta.loading) return <div className="min-h-full grid place-items-center"><Logo size={30} /></div>;
  return (
    <ToastProvider>
      <BrowserRouter>
        {share ? (
          <div className="min-h-full">
            <header className="sticky top-0 z-30 h-14 border-b border-line bg-bg/85 backdrop-blur">
              <div className="max-w-[1320px] mx-auto h-full px-4 sm:px-6 lg:px-10 flex items-center justify-between">
                <Link to="/" aria-label="Forkcast"><Logo size={24} /></Link>
                <div className="flex items-center gap-2 text-[12.5px] text-muted"><span className="hidden sm:inline">Read-only replay</span><ThemeButton /></div>
              </div>
            </header>
            <main className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9">
              <Routes>
                <Route path="/" element={<ShareHome />} />
                <Route path="/s/:token" element={<ForecastPage share />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </main>
          </div>
        ) : (
          <Shell meta={meta.data}>
            <Routes>
              <Route path="/" element={<Overview />} />
              <Route path="/new" element={<NewForecast />} />
              <Route path="/forecasts/:id" element={<ForecastPage />} />
              <Route path="/s/:token" element={<ForecastPage share />} />
              <Route path="/repos" element={<Repos />} />
              <Route path="/strategies" element={<Strategies />} />
              <Route path="/connectors" element={<Connectors />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Shell>
        )}
      </BrowserRouter>
    </ToastProvider>
  );
}
