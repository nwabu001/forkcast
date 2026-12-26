import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createApp, type App } from '../server/app.ts';
import { adminApp, shareApp } from '../server/http.ts';

describe('HTTP API', () => {
  let app: App; let admin: ReturnType<typeof adminApp>; let share: ReturnType<typeof shareApp>;
  beforeAll(() => {
    app = createApp({ cfg: { driver: 'local', model: 'mock', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fc-h-')), publicUrl: 'https://share.example' } });
    admin = adminApp(app); share = shareApp(app);
  });

  it('runs the sample forecast and exposes it on the share service', async () => {
    const r = await admin.request('/api/runs/sample', { method: 'POST' });
    expect(r.status).toBe(201);
    const { id } = await r.json() as { id: string };
    await app.engine.waitFor(id, 120_000);
    const detail = await (await admin.request(`/api/runs/${id}`)).json() as { status: string; futuresDetail: { status: string }[]; shareUrl: string; report: string };
    expect(detail.status).toBe('ready');
    expect(detail.futuresDetail.map((f) => f.status)).toEqual(['passed', 'winner', 'passed', 'failed', 'disqualified']);
    expect(detail.shareUrl).toMatch(/^https:\/\/share\.example\/s\//);
    const token = detail.shareUrl.split('/s/')[1];
    const pub = await share.request(`/api/share/${token}`);
    expect(pub.status).toBe(200);
    expect((await share.request('/api/runs')).status).toBe(403);
    expect((await share.request('/api/runs/sample', { method: 'POST' })).status).toBe(403);
    const patch = await admin.request(`/api/runs/${id}/patch`);
    expect(await patch.text()).toContain('kobo');
    const ov = await (await admin.request('/api/overview')).json() as { week: { forecasts: number; greenRate: number }; recent: unknown[] };
    expect(ov.week.forecasts).toBe(1); expect(ov.week.greenRate).toBe(1);
    const html = await (await share.request(`/s/${token}`)).text();
    expect(html).toContain('Forkcast');
    const hidden = await admin.request(`/api/runs/${id}/visibility`, { method: 'POST', body: JSON.stringify({ public: false }), headers: { 'content-type': 'application/json' } });
    expect(hidden.status).toBe(200);
    expect((await share.request(`/api/share/${token}`)).status).toBe(404);
  });

  it('returns friendly errors', async () => {
    const bad = await admin.request('/api/runs', { method: 'POST', body: JSON.stringify({ repo: 'not a repo' }), headers: { 'content-type': 'application/json' } });
    expect(bad.status).toBe(400);
    expect((await bad.json() as { error: string }).error).toMatch(/owner\/name/);
    expect((await admin.request('/api/runs/nope')).status).toBe(404);
    const ship = await admin.request('/api/runs/nope/ship', { method: 'POST' });
    expect(ship.status).toBe(400);
  });

  it('protects the last strategy and validates settings', async () => {
    for (const id of ['minimal', 'root-cause', 'test-first', 'defensive']) await admin.request(`/api/strategies/${id}`, { method: 'PUT', body: JSON.stringify({ enabled: false }), headers: { 'content-type': 'application/json' } });
    const last = await admin.request('/api/strategies/fresh-eyes', { method: 'PUT', body: JSON.stringify({ enabled: false }), headers: { 'content-type': 'application/json' } });
    expect(last.status).toBe(400);
    const s = await (await admin.request('/api/settings', { method: 'PUT', body: JSON.stringify({ defaultFutures: 3 }), headers: { 'content-type': 'application/json' } })).json() as { defaultFutures: number };
    expect(s.defaultFutures).toBe(3);
  });

  it('lists connectors with what each is for', async () => {
    const c = await (await admin.request('/api/connectors')).json() as { rows: { provider: string; configured: boolean }[] };
    expect(c.rows.map((r) => r.provider)).toEqual(['anthropic', 'github', 'sprites-api', 'box']);
    expect(c.rows.find((r) => r.provider === 'sprites-api')!.configured).toBe(true);
  });
});
