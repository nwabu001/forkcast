import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { adminApp, shareApp } from './http.ts';
import { Watcher } from './watcher.ts';

process.removeAllListeners('warning');
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.warn(w); });

const role = process.env.FORKCAST_ROLE ?? 'all'; // all | engine | share
const app = createApp();
if (role === 'share') {
  serve({ fetch: shareApp(app).fetch, port: app.cfg.sharePort, hostname: '0.0.0.0' }, (i) => console.log(`[forkcast] public share pages on http://0.0.0.0:${i.port}`));
} else {
await app.engine.recover();

app.model.check?.().then((warning) => { if (warning) console.warn(`[forkcast] ${warning}`); }, (e) => console.warn(`[forkcast] Could not check the model: ${(e as Error).message}`));

const watcher = new Watcher(app);
watcher.start();

serve({ fetch: adminApp(app, watcher).fetch, port: app.cfg.port, hostname: '0.0.0.0' }, (i) => console.log(`[forkcast] dashboard on http://0.0.0.0:${i.port} (driver: ${app.driver.kind}, model: ${app.model.label}, at most ${app.cfg.maxSprites} Sprites)`));
if (role === 'all') serve({ fetch: shareApp(app).fetch, port: app.cfg.sharePort, hostname: '0.0.0.0' }, (i) => console.log(`[forkcast] public share pages on http://0.0.0.0:${i.port}`));
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { console.log('[forkcast] stopping'); watcher.stop(); process.exit(0); });
}
