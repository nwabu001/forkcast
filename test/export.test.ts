import { describe, it, expect } from 'vitest';
import fs from 'node:fs'; import path from 'node:path';
import { exportReplay } from '../server/export.ts';
import { WEB_DIST } from '../server/http.ts';
import { BUG, Limited, make, tmp } from './helpers.ts';

describe.skipIf(!fs.existsSync(path.join(WEB_DIST, 'index.html')))('static replay export', () => {
  it('writes a self-contained site, and refuses simulated, private and secret-bearing forecasts', async () => {
    const { app } = make({ model: new Limited(99) });
    const id = await app.engine.create(BUG);
    const run = await app.engine.waitFor(id);
    const out = path.join(tmp('fc-x-'), 'site');
    exportReplay(app, [id], out, { url: 'https://demo.pages.dev/' });
    const read = (p: string) => fs.readFileSync(path.join(out, p), 'utf8');
    const detail = JSON.parse(read(`data/runs/${run.share_token}.json`));
    expect(detail).toMatchObject({ status: 'ready', simulated: false, shareUrl: `https://demo.pages.dev/s/${run.share_token}` });
    expect(JSON.parse(read(`data/events/${run.share_token}.json`)).length).toBeGreaterThan(20);
    expect(read(`s/${run.share_token}.html`)).toContain('name="forkcast-mode" content="static"');
    expect(read(`s/${run.share_token}.html`)).toContain('3 futures tried to fix this bug');
    expect(fs.existsSync(path.join(out, '404.html'))).toBe(true);
    exportReplay(app, [id], out); // a second export replaces the first

    const other = tmp('fc-y-'); fs.writeFileSync(path.join(other, 'keep.txt'), 'x');
    expect(() => exportReplay(app, [id], other)).toThrow(/something else/);
    app.bus.emit(id, null, 'log', { text: `key ghp_${'a'.repeat(36)}` });
    expect(() => exportReplay(app, [id], out)).toThrow(/looks like a key/);
    app.db.prepare('UPDATE repos SET private = 1').run();
    expect(() => exportReplay(app, [id], out)).toThrow(/private/);

    const sim = make().app; const sid = await sim.engine.create(BUG); await sim.engine.waitFor(sid);
    expect(() => exportReplay(sim, [sid], out)).toThrow(/simulated model/);
  });
});
