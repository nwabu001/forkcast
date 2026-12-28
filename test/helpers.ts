import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createApp, type App, type AppOverrides } from '../server/app.ts';
import { MockModel } from '../server/model/mock.ts';
import { QuotaError } from '../server/model/limits.ts';
import type { ModelClient } from '../server/model/types.ts';
import { LocalDriver } from '../server/sprites/local.ts';

export const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
export const BUG = { repo: `local:${path.resolve('demo/forkcast-demo-shop')}`, title: 'Splitting a bill loses a kobo', prompt: 'splitBill(100, 3) adds up to 99.99.', reproCmd: 'node --test test/money.test.js' };

/** Counts Sprites the way the plan does. */
export class CountingDriver extends LocalDriver {
  peak = 0;
  private async count() { this.peak = Math.max(this.peak, (await this.list('fc-')).length); }
  override async create(n: string) { await super.create(n); await this.count(); }
  override async fork(a: string, b: string, c: string) { await super.fork(a, b, c); await this.count(); }
}
export function make(o: AppOverrides = {}): { app: App; driver: CountingDriver } {
  const dataDir = tmp('fc-l-'); const driver = new CountingDriver(dataDir);
  return { driver, app: createApp({ ...o, driver, cfg: { driver: 'local', model: 'mock', dataDir, publicUrl: '', ...o.cfg } }) };
}
/** A mock whose allowance runs out after some answers. */
export class Limited implements ModelClient {
  readonly label = 'limited:free'; readonly simulated = false; readonly provider = 'openrouter'; readonly free = true;
  private inner = new MockModel(); private n: number; private left?: number;
  constructor(answers: number, left?: number) { this.n = answers; this.left = left; }
  async allowance() { return this.left === undefined ? undefined : { used: 50 - this.left, limit: 50, remaining: this.left }; }
  async complete(req: Parameters<MockModel['complete']>[0]) {
    if (this.n-- <= 0) throw new QuotaError('Free requests for today are used up.', 1);
    return { ...(await this.inner.complete(req)), servedBy: this.label };
  }
}
