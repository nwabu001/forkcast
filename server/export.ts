import fs from 'node:fs';
import path from 'node:path';
import type { App } from './app.ts';
import { UserError } from './engine.ts';
import { indexHtml, runDetail, runSummary, shareMeta, VERSION, WEB_DIST } from './http.ts';

/** Things that look like credentials. A public page must never carry one, wherever it came from. */
const SECRETS = /sk-or-v1-[\w-]{10,}|sk-ant-[\w-]{10,}|AIza[\w-]{30,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|FlyV1 \S{20,}|fm[12]_[\w+/=-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

const HEADERS = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/data/*
  Cache-Control: public, max-age=60
`;

/**
 * Write finished forecasts as a folder of plain files, so the public replay needs no server and wakes no Sprite.
 * The pages are the same dashboard, reading /data instead of the API.
 */
export function exportReplay(app: App, runIds: string[], out: string, o: { url?: string; allowSimulated?: boolean } = {}): string[] {
  if (!fs.existsSync(path.join(WEB_DIST, 'index.html'))) throw new UserError('Build the dashboard first: npm run build');
  if (fs.existsSync(out) && fs.readdirSync(out).length && !fs.existsSync(path.join(out, 'data', 'meta.json'))) throw new UserError(`${out} already holds something else. Pick an empty folder.`);
  const url = (o.url ?? app.cfg.publicUrl).replace(/\/$/, '');
  const runs = runIds.map((id) => {
    const r = app.engine.run(id);
    if (!r) throw new UserError(`Forecast ${id} not found.`);
    if (!['ready', 'shipped'].includes(r.status)) throw new UserError(`Forecast ${id} hasn't finished, so there is nothing to replay.`);
    const detail = runDetail(app, r, { code: true, share: true });
    if (detail.privateRepo) throw new UserError(`Forecast ${id} is about a private repository, so it can't be published.`);
    if (!r.is_public) throw new UserError(`Sharing is turned off for forecast ${id}.`);
    if (detail.simulated && !o.allowSimulated) throw new UserError(`Forecast ${id} used the simulated model. Only real forecasts belong on a public page.`);
    return { r, detail: { ...detail, shareUrl: url ? `${url}/s/${r.share_token}` : null }, events: app.bus.history(r.id) };
  });

  const files = new Map<string, string>();
  const json = (name: string, v: unknown) => files.set(name, JSON.stringify(v));
  json('data/meta.json', { version: VERSION, share: true, model: runs[0].r.model, simulated: runs.some((x) => x.detail.simulated) });
  json('data/runs.json', runs.map((x) => runSummary(app, x.r)));
  const page = (meta: { title: string; description: string }, p: string) => indexHtml({ ...meta, ...(url ? { url: url + p, image: `${url}/og-image.png` } : {}) })
    .replace('<head>', '<head>\n    <meta name="forkcast-mode" content="static" />');
  for (const x of runs) {
    json(`data/runs/${x.r.share_token}.json`, x.detail);
    json(`data/events/${x.r.share_token}.json`, x.events);
    files.set(`s/${x.r.share_token}.html`, page(shareMeta(app, x.r), `/s/${x.r.share_token}`));
  }
  files.set('index.html', page({ title: 'Forkcast · every bug, fixed in forked futures', description: 'Replays of real forecasts: one bug, several forked futures, and the fix that passed the tests.' }, '/'));
  files.set('404.html', page({ title: 'Page not found · Forkcast', description: 'That address does not match anything in Forkcast.' }, '/'));
  files.set('_headers', HEADERS);
  for (const [name, body] of files) if (SECRETS.test(body)) throw new UserError(`${name} contains something that looks like a key, so nothing was written. Check that forecast's output.`);

  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(WEB_DIST, out, { recursive: true });
  for (const [name, body] of files) { fs.mkdirSync(path.dirname(path.join(out, name)), { recursive: true }); fs.writeFileSync(path.join(out, name), body); }
  return [...files.keys()];
}
