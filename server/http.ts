import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import fs from 'node:fs';
import path from 'node:path';
import type { App } from './app.ts';
import { UserError, ACTIVE, type RunRow, type FutureRow, type RepoRow } from './engine.ts';
import { ConnectorMissingError, findConnection } from './gateway.ts';
import type { ModelKind } from './config.ts';
import { QuotaError } from './model/limits.ts';
import { HttpError } from './util.ts';
import { readSettings, writeSettings } from './settings.ts';
import type { Watcher } from './watcher.ts';

export const WEB_DIST = path.resolve(import.meta.dirname, '../web/dist');
const DEMO_REPO = path.resolve(import.meta.dirname, '../demo/forkcast-demo-shop');
export const VERSION = '1.0.0';

/** What each connector does for Forkcast, shown on the Connectors page. */
const MODEL_CONNECTOR: Record<ModelKind, { provider: string; label: string }> = {
  openrouter: { provider: 'openrouter', label: 'OpenRouter' },
  gemini: { provider: 'gemini', label: 'Google Gemini' },
  anthropic: { provider: 'anthropic', label: 'Anthropic' },
  mock: { provider: 'openrouter', label: 'OpenRouter' },
};
const CONNECTOR_PURPOSE: Record<string, { label: string; purpose: string; required: boolean }> = {
  github: { label: 'GitHub', purpose: 'Reads issues and code, opens pull requests and comments.', required: true },
  'sprites-api': { label: 'Sprites API (Custom API)', purpose: 'Creates, checkpoints, forks and removes the futures, with a token that only reaches Sprites named fc-*.', required: true },
  box: { label: 'Box', purpose: 'Gives futures your team\'s specs and archives every Forecast report.', required: false },
};

function errorResponse(c: Context, e: unknown) {
  if (e instanceof UserError) return c.json({ error: e.message }, 400);
  if (e instanceof QuotaError) return c.json({ error: e.message }, 429);
  if (e instanceof ConnectorMissingError) return c.json({ error: e.message, provider: e.provider }, 424);
  if (e instanceof HttpError && (e.status === 401 || e.status === 403) && /GitHub/.test(e.message)) return c.json({ error: 'GitHub refused the request. Check that the GitHub connector is set up and can reach this repository.', provider: 'github' }, 424);
  if (e instanceof HttpError) return c.json({ error: e.status === 404 ? 'GitHub could not find that repository or issue, or the connector has no access to it.' : e.message }, e.status === 404 ? 404 : 502);
  console.error(e);
  return c.json({ error: (e as Error).message ?? 'Something went wrong.' }, 500);
}

export function runSummary(app: App, r: RunRow) {
  const repo = app.db.prepare('SELECT full_name, source FROM repos WHERE id = ?').get(r.repo_id) as { full_name: string; source: string };
  const futures = app.db.prepare('SELECT n, strategy, status FROM futures WHERE run_id = ? ORDER BY n').all(r.id) as { n: number; strategy: string; status: string }[];
  return {
    id: r.id, repo: repo.full_name, local: repo.source !== 'github', issueNumber: r.issue_number, title: r.title, status: r.status, detail: r.phase_detail,
    futures: r.futures, results: futures.map((f) => f.status), winner: r.winner_future_id, prUrl: r.pr_url, costUsd: r.cost_usd,
    tokens: r.tokens_in + r.tokens_out, createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at, model: r.model, requests: r.requests, shareToken: r.share_token,
  };
}

function futureView(f: FutureRow, opts: { code: boolean }) {
  return {
    n: f.n, strategy: f.strategy, sprite: f.sprite_name, status: f.status, lastAction: f.last_action, summary: f.summary,
    tokens: f.tokens_in + f.tokens_out, toolCalls: f.tool_calls, testsPassed: f.tests_passed, testsFailed: f.tests_failed,
    reproOk: f.repro_ok === null ? null : Boolean(f.repro_ok), testsOk: f.tests_ok === null ? null : Boolean(f.tests_ok), lintOk: f.lint_ok === null ? null : Boolean(f.lint_ok),
    filesChanged: f.files_changed, insertions: f.insertions, deletions: f.deletions, disqualified: f.disqualified,
    scoreDet: f.score_det, scoreModel: f.score_model, scoreTotal: f.score_total, reasons: JSON.parse(f.reasons_json ?? '[]'), rank: f.rank,
    diff: opts.code ? f.diff : null, testOutput: opts.code ? f.test_output : null, startedAt: f.started_at, finishedAt: f.finished_at, destroyed: Boolean(f.destroyed),
  };
}

export function runDetail(app: App, r: RunRow, opts: { code: boolean; share: boolean }) {
  const repo = app.db.prepare('SELECT * FROM repos WHERE id = ?').get(r.repo_id) as unknown as RepoRow & { private: number };
  const code = opts.code && !(opts.share && repo.private);
  return {
    ...runSummary(app, r), prompt: opts.share && repo.private ? '' : r.prompt, reproCmd: r.repro_cmd, testCmd: r.test_cmd,
    reproOutput: code ? r.repro_output : null, baseline: r.baseline_json ? JSON.parse(r.baseline_json) : null, checkpointId: r.checkpoint_id,
    baseSprite: r.base_sprite, commitSha: r.commit_sha, shipMode: r.ship_mode, error: r.error, budget: JSON.parse(r.budget_json), lanes: r.lanes, servedBy: r.served_by, report: code ? r.report : null, hasPatch: Boolean(r.patch),
    privateRepo: Boolean(repo.private), simulated: (r.model ?? '').startsWith('Simulated'), driver: r.driver, context: r.context_json ? JSON.parse(r.context_json) : null,
    futuresDetail: app.engine.futures(r.id).map((f) => futureView(f, { code })),
    strategies: app.engine.strategies().map((s) => ({ id: s.id, name: s.name, intent: s.intent })),
    shareUrl: app.engine.shareUrl(r) ?? null, isPublic: Boolean(r.is_public),
  };
}

function events(app: App, c: Context, runId: string) {
  const after = Number(c.req.query('after') ?? c.req.header('last-event-id') ?? 0);
  return streamSSE(c, async (stream) => {
    let closed = false; let last = after; let idle = 0;
    stream.onAbort(() => { closed = true; });
    let wake: (() => void) | null = null;
    const off = app.bus.on(runId, () => wake?.());
    try {
      // Events are read from the database, so a separate share process sees the same stream as the engine.
      while (!closed) {
        const batch = app.bus.history(runId, last);
        for (const ev of batch) { await stream.writeSSE({ id: String(ev.id), event: 'run', data: JSON.stringify(ev) }); last = ev.id; }
        if (batch.length) idle = 0; else if (++idle % 15 === 0) await stream.writeSSE({ event: 'ping', data: '{}' });
        await Promise.race([new Promise<void>((r) => { wake = r; }), stream.sleep(1000)]);
        wake = null;
      }
    } finally { off(); }
  });
}

export function indexHtml(meta?: { title: string; description: string; url?: string; image?: string }) {
  const file = path.join(WEB_DIST, 'index.html');
  if (!fs.existsSync(file)) return '<!doctype html><title>Forkcast</title><p>The dashboard is not built yet. Run <code>npm run build</code>.</p>';
  let html = fs.readFileSync(file, 'utf8');
  if (meta) {
    const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
    html = html.replace(/<title>.*?<\/title>/, `<title>${esc(meta.title)}</title>`)
      .replace(/(<meta name="description" content=")[^"]*/, `$1${esc(meta.description)}`)
      .replace(/(<meta property="og:title" content=")[^"]*/, `$1${esc(meta.title)}`)
      .replace(/(<meta property="og:description" content=")[^"]*/, `$1${esc(meta.description)}`)
      .replace(/(<meta name="twitter:title" content=")[^"]*/, `$1${esc(meta.title)}`);
    if (meta.url) html = html.replace(/(<meta property="og:url" content=")[^"]*/, `$1${esc(meta.url)}`);
    if (meta.image) html = html.replace(/(<meta property="og:image" content=")[^"]*/g, `$1${esc(meta.image)}`).replace(/(<meta name="twitter:image" content=")[^"]*/g, `$1${esc(meta.image)}`);
  }
  return html;
}

export function shareMeta(app: App, r: RunRow) {
  const futures = app.engine.futures(r.id).filter((f) => f.status !== 'skipped');
  const green = futures.filter((f) => f.status === 'passed' || f.status === 'winner').length;
  return { title: `${r.title} · Forkcast`, description: `${futures.length} futures tried to fix this bug${r.driver === 'sprites' ? ' on Fly.io Sprites' : ''}; ${green} passed. Watch the replay.` };
}

function staticFiles(h: Hono) {
  h.get('/assets/*', (c) => serveFile(c, c.req.path, 'public, max-age=31536000, immutable'));
  for (const f of ['/favicon.svg', '/og-image.png', '/app-icon.png', '/robots.txt', '/fonts/*']) h.get(f, (c) => serveFile(c, c.req.path, 'public, max-age=86400'));
}

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain', '.json': 'application/json' };
function serveFile(c: Context, p: string, cache: string) {
  const full = path.join(WEB_DIST, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(WEB_DIST) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return c.notFound();
  return c.body(fs.readFileSync(full), 200, { 'content-type': TYPES[path.extname(full)] ?? 'application/octet-stream', 'cache-control': cache });
}

function shareRoutes(app: App, h: Hono) {
  const find = (token: string) => {
    const r = app.db.prepare('SELECT * FROM runs WHERE share_token = ?').get(token) as RunRow | undefined;
    return r && r.is_public ? r : undefined;
  };
  h.get('/api/share/:token', (c) => {
    const r = find(c.req.param('token'));
    if (!r) return c.json({ error: 'This forecast is not shared, or the link is wrong.' }, 404);
    return c.json(runDetail(app, r, { code: true, share: true }));
  });
  h.get('/api/share/:token/events', (c) => {
    const r = find(c.req.param('token'));
    if (!r) return c.json({ error: 'Not found' }, 404);
    return events(app, c, r.id);
  });
  h.get('/api/public/runs', (c) => {
    const rows = app.db.prepare(`SELECT * FROM runs WHERE is_public = 1 AND status IN ('ready','shipped') ORDER BY created_at DESC LIMIT 12`).all() as unknown as RunRow[];
    return c.json(rows.map((r) => ({ ...runSummary(app, r), title: r.title })));
  });
  h.get('/s/:token', (c) => {
    const r = find(c.req.param('token'));
    const base = app.cfg.publicUrl;
    if (!r) return c.html(indexHtml({ title: 'Forkcast', description: 'This forecast is not shared.' }), 404);
    return c.html(indexHtml({ ...shareMeta(app, r), url: base ? `${base}/s/${r.share_token}` : undefined, image: base ? `${base}/og-image.png` : undefined }));
  });
}

/** The private dashboard and API (the Sprite's org-private "http" service). */
export function adminApp(app: App, watcher?: Watcher) {
  const h = new Hono();
  h.onError((e, c) => errorResponse(c, e));
  h.get('/healthz', (c) => c.json({ ok: true, version: VERSION }));

  h.get('/api/meta', (c) => c.json({
    version: VERSION, model: app.model.label, simulated: app.model.simulated, free: app.model.free, driver: app.driver.kind, maxSprites: app.cfg.maxSprites, lanes: app.engine.lanes(), publicUrl: app.cfg.publicUrl || null,
    watcher: watcher ? { lastRun: watcher.lastRun ?? null, lastError: watcher.lastError ?? null } : null,
  }));

  h.get('/api/overview', (c) => {
    const week = app.db.prepare("SELECT status, winner_future_id, cost_usd, started_at, finished_at FROM runs WHERE created_at > datetime('now','-7 days')").all() as { status: string; winner_future_id: number | null; cost_usd: number; started_at: string | null; finished_at: string | null }[];
    const done = week.filter((r) => ['ready', 'shipped'].includes(r.status));
    const green = done.filter((r) => r.winner_future_id !== null);
    const durations = green.filter((r) => r.started_at && r.finished_at).map((r) => (Date.parse(r.finished_at!) - Date.parse(r.started_at!)) / 1000).sort((a, b) => a - b);
    const prs = (app.db.prepare("SELECT COUNT(*) AS c FROM runs WHERE pr_url IS NOT NULL AND created_at > datetime('now','-7 days')").get() as { c: number }).c;
    const recent = app.db.prepare('SELECT * FROM runs ORDER BY created_at DESC, rowid DESC LIMIT 20').all() as unknown as RunRow[];
    return c.json({
      week: { forecasts: week.length, greenRate: done.length ? green.length / done.length : null, medianSeconds: durations.length ? durations[Math.floor(durations.length / 2)] : null, spendUsd: week.reduce((a, r) => a + r.cost_usd, 0), pullRequests: prs },
      active: recent.filter((r) => ACTIVE.includes(r.status)).length,
      recent: recent.map((r) => runSummary(app, r)),
    });
  });

  h.get('/api/runs', (c) => {
    const rows = app.db.prepare('SELECT * FROM runs ORDER BY created_at DESC, rowid DESC LIMIT ?').all(Math.min(200, Number(c.req.query('limit') ?? 50))) as unknown as RunRow[];
    return c.json(rows.map((r) => runSummary(app, r)));
  });

  h.post('/api/runs', async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const id = await app.engine.create({
      repo: String(b.repo ?? ''), issueNumber: b.issueNumber ? Number(b.issueNumber) : undefined, title: b.title as string | undefined, prompt: b.prompt as string | undefined,
      reproCmd: b.reproCmd as string | undefined, futures: b.futures ? Number(b.futures) : undefined, strategies: Array.isArray(b.strategies) ? (b.strategies as string[]) : undefined,
      shipMode: b.shipMode === 'auto' ? 'auto' : b.shipMode === 'ask' ? 'ask' : undefined, budget: b.budget as never,
    });
    return c.json({ id }, 201);
  });

  /** The sample forecast: the bundled demo shop and its bill-splitting bug. Needs no GitHub repository. */
  h.post('/api/runs/sample', async (c) => {
    const id = await app.engine.create({
      repo: `local:${DEMO_REPO}`, title: 'Splitting a bill loses a kobo',
      prompt: '`splitBill(100, 3)` returns three parts of ₦33.33, which add up to ₦99.99. The parts should always add up to the bill exactly, with the leftover kobo going to the first people.',
      reproCmd: 'node --test test/money.test.js',
    });
    return c.json({ id }, 201);
  });

  h.get('/api/runs/:id', (c) => {
    const r = app.engine.run(c.req.param('id'));
    if (!r) return c.json({ error: 'Forecast not found.' }, 404);
    return c.json(runDetail(app, r, { code: true, share: false }));
  });
  h.get('/api/runs/:id/events', (c) => events(app, c, c.req.param('id')));
  h.post('/api/runs/:id/cancel', (c) => c.json({ ok: app.engine.cancel(c.req.param('id')) }));
  h.post('/api/runs/:id/ship', async (c) => c.json({ url: await app.engine.ship(c.req.param('id')) }));
  h.post('/api/runs/:id/visibility', async (c) => {
    const b = await c.req.json<{ public: boolean }>();
    app.db.prepare('UPDATE runs SET is_public = ? WHERE id = ?').run(b.public ? 1 : 0, c.req.param('id'));
    return c.json({ ok: true });
  });
  h.get('/api/runs/:id/patch', (c) => {
    const r = app.engine.run(c.req.param('id'));
    if (!r?.patch) return c.json({ error: 'No patch for this forecast.' }, 404);
    return c.body(r.patch, 200, { 'content-type': 'text/x-diff; charset=utf-8', 'content-disposition': `attachment; filename="forkcast-${r.id}.patch"` });
  });

  h.get('/api/repos', (c) => {
    const rows = app.db.prepare('SELECT r.*, (SELECT COUNT(*) FROM runs WHERE repo_id = r.id) AS runs, (SELECT MAX(created_at) FROM goldens WHERE repo_id = r.id) AS prepared_at, (SELECT commit_sha FROM goldens WHERE repo_id = r.id ORDER BY id DESC LIMIT 1) AS prepared_sha FROM repos r ORDER BY r.full_name').all();
    return c.json(rows);
  });
  h.post('/api/repos', async (c) => {
    const b = await c.req.json<{ fullName: string }>();
    const name = String(b.fullName ?? '').trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(name)) throw new UserError('Repository must look like owner/name.');
    const info = await app.github.repo(name);
    const repo = app.engine.ensureRepo(info.fullName);
    app.db.prepare('UPDATE repos SET default_branch = ?, private = ?, description = ?, watched = 1 WHERE id = ?').run(info.defaultBranch, info.private ? 1 : 0, info.description ?? null, repo.id);
    return c.json(app.engine.repo(info.fullName), 201);
  });
  h.put('/api/repos/:id', async (c) => {
    const b = await c.req.json<Record<string, unknown>>();
    const fields = ['setup_cmd', 'test_cmd', 'repro_cmd', 'lint_cmd', 'watched', 'box_folder_id'] as const;
    for (const f of fields) if (f in b) {
      const v = f === 'watched' ? (b[f] ? 1 : 0) : (String(b[f] ?? '').trim() || null);
      app.db.prepare(`UPDATE repos SET ${f} = ? WHERE id = ?`).run(v, Number(c.req.param('id')));
    }
    return c.json(app.db.prepare('SELECT * FROM repos WHERE id = ?').get(Number(c.req.param('id'))));
  });

  h.get('/api/github/repos', async (c) => {
    try { return c.json({ connected: true, repos: await app.github.myRepos() }); }
    catch (e) { return c.json({ connected: false, error: (e as Error).message, repos: [] }); }
  });
  h.get('/api/github/issues', async (c) => c.json(await app.github.issues(String(c.req.query('repo') ?? ''))));

  h.get('/api/strategies', (c) => c.json(app.engine.strategies()));
  h.put('/api/strategies/:id', async (c) => {
    const b = await c.req.json<{ enabled?: boolean; prompt?: string; temperature?: number; name?: string; intent?: string }>();
    const id = c.req.param('id');
    if (!app.db.prepare('SELECT 1 FROM strategies WHERE id = ?').get(id)) throw new UserError('Unknown strategy.');
    if (b.enabled === false) {
      const on = (app.db.prepare('SELECT COUNT(*) AS c FROM strategies WHERE enabled = 1 AND id != ?').get(id) as { c: number }).c;
      if (!on) throw new UserError('Keep at least one strategy on.');
    }
    if (b.prompt !== undefined && !b.prompt.trim()) throw new UserError('A strategy needs instructions.');
    const set: [string, unknown][] = [];
    if (b.enabled !== undefined) set.push(['enabled', b.enabled ? 1 : 0]);
    if (b.prompt !== undefined) set.push(['prompt', b.prompt.trim().slice(0, 4000)]);
    if (b.temperature !== undefined) set.push(['temperature', Math.max(0, Math.min(1, Number(b.temperature)))]);
    if (b.name !== undefined && b.name.trim()) set.push(['name', b.name.trim().slice(0, 40)]);
    if (b.intent !== undefined && b.intent.trim()) set.push(['intent', b.intent.trim().slice(0, 120)]);
    for (const [k, v] of set) app.db.prepare(`UPDATE strategies SET ${k} = ? WHERE id = ?`).run(v as never, id);
    return c.json(app.engine.strategies().find((s) => s.id === id));
  });

  h.get('/api/settings', (c) => c.json(readSettings(app.db)));
  h.put('/api/settings', async (c) => c.json(writeSettings(app.db, await c.req.json())));
  h.post('/api/watcher/poll', async (c) => c.json({ started: watcher ? await watcher.poll() : 0 }));

  h.get('/api/connectors', async (c) => {
    const list = await app.gw.list().then((l) => ({ ok: true as const, l }), (e: Error) => ({ ok: false as const, error: e.message }));
    const model = MODEL_CONNECTOR[app.cfg.model];
    const wanted = { [model.provider]: { label: model.label, purpose: 'The model behind every future and the judge, called with your own key.', required: true }, ...CONNECTOR_PURPOSE };
    const rows = Object.entries(wanted).map(([p, about]) => {
      const hit = list.ok ? findConnection(list.l, p) : undefined;
      let configured = Boolean(hit?.configured);
      if (p === 'sprites-api' && app.driver.kind === 'local') configured = true;
      const note = p === 'sprites-api' && app.driver.kind === 'local' ? 'Local mode: folders stand in for Sprites.'
        : p === model.provider && app.model.simulated ? 'Simulated model in use, so this isn’t called.'
        : p === model.provider && app.model.free ? `Uses ${app.model.label}, which costs nothing within the provider's daily limit.`
        : p === 'github' && !configured && app.cfg.driver === 'local' ? 'Local mode without GITHUB_TOKEN: public repositories can be read, but no pull requests can be opened.' : null;
      return { provider: p, ...about, configured, setupUrl: hit?.setupUrl ?? null, note };
    });
    const others = list.ok ? list.l.filter((x) => x.configured && !rows.some((r) => r.provider === x.provider || r.provider === x.name)).map((x) => ({ provider: x.provider, label: x.name ?? x.provider })) : [];
    return c.json({ gateway: list.ok ? 'ok' : 'unreachable', gatewayError: list.ok ? null : list.error, viaGateway: app.cfg.driver === 'sprites', tokenFallback: app.cfg.driver === 'sprites' && Boolean(app.cfg.spritesToken), rows, others });
  });

  shareRoutes(app, h);
  staticFiles(h);
  h.get('*', (c) => c.html(indexHtml()));
  return h;
}

/** The public, read-only service (the Sprite's "share" service). Serves shared forecasts and nothing else. */
export function shareApp(app: App) {
  const h = new Hono();
  h.onError((e, c) => errorResponse(c, e));
  h.get('/healthz', (c) => c.json({ ok: true }));
  shareRoutes(app, h);
  staticFiles(h);
  h.get('/api/meta', (c) => c.json({ version: VERSION, share: true, model: app.model.label, simulated: app.model.simulated }));
  h.all('/api/*', (c) => c.json({ error: 'This address only shows shared forecasts.' }, 403));
  h.get('*', (c) => c.html(indexHtml({ title: 'Forkcast · every bug, fixed in forked futures', description: 'Forkcast forks a Fly.io Sprite into several futures that each try to fix a bug against the real tests, then opens a pull request with the winner.' })));
  return h;
}
