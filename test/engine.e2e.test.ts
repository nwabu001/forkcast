import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, type App } from '../server/app.ts';

const DEMO = path.resolve('demo/forkcast-demo-shop');

describe('a forecast end to end (local driver, simulated model)', () => {
  let app: App;
  beforeAll(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forkcast-e2e-'));
    app = createApp({ cfg: { driver: 'local', model: 'mock', dataDir: dir, publicUrl: 'https://share.example' } });
    app.engine.winnerKeepMs = 50;
  });

  it('reproduces, forks five futures, verifies, disqualifies the cheat and picks the root-cause fix', async () => {
    const id = await app.engine.create({ repo: `local:${DEMO}`, title: 'Splitting a bill loses a kobo', prompt: 'splitBill(100, 3) adds up to 99.99.', reproCmd: 'node --test test/money.test.js', futures: 5 });
    const run = await app.engine.waitFor(id, 120_000);
    expect(run.error).toBeNull();
    expect(run.status).toBe('ready');
    const fs_ = app.engine.futures(id);
    expect(fs_).toHaveLength(5);
    const by = Object.fromEntries(fs_.map((f) => [f.strategy, f]));
    expect(by['root-cause'].status).toBe('winner');
    expect(by.minimal.status).toBe('passed');
    expect(by['test-first'].status).toBe('passed');
    expect(by.defensive.status).toBe('failed');
    expect(by['fresh-eyes'].status).toBe('disqualified');
    expect(by['fresh-eyes'].disqualified).toMatch(/Skipped/);
    expect(run.report).toMatch(/5 futures raced to fix this bug; 3 passed/);
    expect(run.report).toMatch(/Replay this forecast/);
    expect(run.patch).toMatch(/Math\.floor\(kobo \/ people\)/);
    const kinds = new Set(app.bus.history(id).map((e) => e.kind));
    for (const k of ['phase', 'reproduced', 'checkpoint', 'futures', 'action', 'future', 'judged']) expect(kinds.has(k)).toBe(true);
  });

  it('stops with a clear message when the bug does not reproduce', async () => {
    const id = await app.engine.create({ repo: `local:${DEMO}`, title: 'Formatting', prompt: 'Check formatting', reproCmd: 'node --test --test-name-pattern=formats test/money.test.js' });
    const run = await app.engine.waitFor(id, 60_000);
    expect(run.status).toBe('failed');
    expect(run.phase_detail).toBe('Could not reproduce');
    expect(run.error).toMatch(/nothing to fix yet/);
  });

  it('reports "no green future" when nobody fixes it', async () => {
    const id = await app.engine.create({ repo: `local:${DEMO}`, title: 'Something vague', prompt: 'It is broken somewhere.', reproCmd: 'npm test', futures: 2 });
    const run = await app.engine.waitFor(id, 60_000);
    expect(run.status).toBe('ready');
    expect(run.winner_future_id).toBeNull();
    expect(app.engine.futures(id).every((f) => f.disqualified === null && f.status === 'failed')).toBe(true);
  });

  it('cancels a running forecast and cleans up its futures', async () => {
    const slow = createApp({ cfg: { driver: 'local', model: 'mock', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'forkcast-c-')) } });
    (slow.model as unknown as { delayMs: number }).delayMs = 300;
    const id = await slow.engine.create({ repo: `local:${DEMO}`, title: 'Splitting a bill loses a kobo', prompt: 'split', reproCmd: 'node --test test/money.test.js', futures: 3 });
    await new Promise<void>((r) => { const off = slow.bus.on(id, (e) => { if (e.kind === 'action') { off(); r(); } }); });
    expect(slow.engine.cancel(id)).toBe(true);
    const run = await slow.engine.waitFor(id, 30_000);
    expect(run.status).toBe('cancelled');
  });
});
