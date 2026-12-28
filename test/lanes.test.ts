import { describe, it, expect } from 'vitest';
import { BUG, Limited, make } from './helpers.ts';

describe('running inside the free plan', () => {
  it('never holds more than the base and one future, clears leftovers, and ships after the winner is gone', async () => {
    const { app, driver } = make();
    await driver.create('fc-old-f1'); await driver.create('fc-base-other'); driver.peak = 0;
    const id = await app.engine.create(BUG);
    const run = await app.engine.waitFor(id);
    expect(run).toMatchObject({ status: 'ready', lanes: 1, winner_future_id: 2 });
    expect(await driver.list('fc-')).toEqual(['fc-base-local-forkcast-demo-shop']);
    expect(driver.peak).toBe(2); // plus Forkcast's own Sprite makes three
    expect(run.report).toContain('running one after another');
    expect(run.report).not.toContain('Fly.io Sprite');
    expect(app.engine.futures(id).every((f) => f.destroyed)).toBe(true);

    app.db.prepare("UPDATE repos SET source = 'github'").run();
    let files: { path: string; content?: string }[] = [];
    app.github.openPullRequest = async (o) => { files = o.files; return 'https://github.com/x/y/pull/1'; };
    expect(await app.engine.ship(id)).toBe('https://github.com/x/y/pull/1');
    expect(files.map((f) => f.path)).toEqual(['src/money.js']);
    expect(files[0].content).toContain('Math.floor(kobo / people)');
  });

  it('runs lanes side by side when the plan allows more', async () => {
    const { app, driver } = make({ cfg: { maxSprites: 4 } });
    const run = await app.engine.waitFor(await app.engine.create({ ...BUG, futures: 4 }));
    expect(run).toMatchObject({ status: 'ready', lanes: 2 });
    expect(driver.peak).toBeLessThanOrEqual(3);
  });

  it('keeps the evidence it has when the allowance runs out', async () => {
    const { app, driver } = make({ model: new Limited(9) });
    const id = await app.engine.create(BUG);
    const run = await app.engine.waitFor(id);
    const status = app.engine.futures(id).map((f) => f.status);
    expect(run.status).toBe('ready'); expect(run.winner_future_id).not.toBeNull(); expect(status).toContain('winner'); expect(status[2]).toBe('skipped');
    expect(run.report).toContain('did not run'); expect(run.served_by).toBe('limited:free');
    expect(await driver.list('fc-')).toHaveLength(1);
  });

  it('stops before using any Sprite when too little of the allowance is left', async () => {
    const { app, driver } = make({ model: new Limited(99, 6) });
    const run = await app.engine.waitFor(await app.engine.create(BUG));
    expect(run).toMatchObject({ status: 'failed', phase_detail: 'Model allowance used up' });
    expect(run.error).toMatch(/Only 6 of today's 50/);
    expect(driver.peak).toBe(0);
  });

  it('refuses a request budget too small for the futures', async () => {
    const { app } = make();
    await expect(app.engine.create({ ...BUG, futures: 8, budget: { maxRequests: 10 } })).rejects.toThrow(/at least 34 model requests/);
  });
});
