import { describe, it, expect } from 'vitest';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
import { __test } from '../server/gateway.ts';
import { forecastReport, type ReportFuture } from '../server/pipeline/report.ts';
import { openDb } from '../server/db.ts';
import { readSettings, writeSettings } from '../server/settings.ts';
import { clip, retry, HttpError, slug } from '../server/util.ts';
import { runTool } from '../server/agent/tools.ts';
import { LocalDriver } from '../server/sprites/local.ts';

describe('gateway list parsing', () => {
  it('reads connected and available providers', () => {
    const list = __test.parseList({ connected: [{ provider: 'github', gateway_base_url: 'https://api.sprites.dev/v1/gateway/github/conn_1' }], available: [{ provider: 'box', setup_url: 'https://fly.io/x' }] });
    expect(list).toEqual([
      { provider: 'github', name: undefined, baseUrl: 'https://api.sprites.dev/v1/gateway/github/conn_1', configured: true, setupUrl: undefined },
      { provider: 'box', name: undefined, baseUrl: '', configured: false, setupUrl: 'https://fly.io/x' },
    ]);
  });
  it('accepts a bare array', () => {
    expect(__test.parseList([{ provider: 'anthropic', gateway_base_url: 'u' }])[0].provider).toBe('anthropic');
  });
});

const fut = (p: Partial<ReportFuture>): ReportFuture => ({ n: 1, strategy: 'minimal', strategyName: 'Minimal patch', status: 'passed', reproOk: true, testsOk: true, testsPassed: 9, testsFailed: 0, insertions: 3, deletions: 1, scoreTotal: 80, disqualified: null, summary: 'did it', diff: '+x', reasons: ['ok'], rank: 2, ...p });

describe('forecastReport', () => {
  it('names the winner, links the issue and folds the losers', () => {
    const md = forecastReport({ id: 'r1', title: 'Bug', repo: 'a/b', issueNumber: 7, reproCmd: 'npm test', testCmd: 'npm test', reproOutput: '', judgeSummary: 'Future 2 is best.', model: 'claude', lanes: 1, onSprites: true, minutes: 2.5, shareUrl: 'https://s/x' },
      [fut({}), fut({ n: 2, strategy: 'root-cause', strategyName: 'Root cause', status: 'winner', rank: 1, scoreTotal: 95 }), fut({ n: 3, status: 'disqualified', disqualified: 'Skipped tests', reproOk: true, testsOk: true, rank: 3 })], 2);
    expect(md).toContain('3 futures tried to fix this bug; 2 passed. Winner: Future 2 (Root cause).');
    expect(md).toContain('Fixes #7');
    expect(md).toContain('Disqualified: Skipped tests');
    expect(md).toContain('<details><summary>Future 1 (Minimal patch)');
    expect(md).toContain('[Replay this forecast](https://s/x)');
  });
  it('says when nobody passed', () => {
    expect(forecastReport({ id: 'r', title: 't', repo: 'a/b', issueNumber: null, reproCmd: 'x', testCmd: 'x', reproOutput: '', judgeSummary: '', model: 'm', lanes: 1, onSprites: true, minutes: 1 }, [fut({ reproOk: false, status: 'failed' })], null)).toContain('none passed every check');
  });
});

describe('settings', () => {
  it('clamps values and keeps defaults', () => {
    const db = openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'fc-s-')));
    expect(readSettings(db).defaultFutures).toBe(3);
    const s = writeSettings(db, { defaultFutures: 40, pollMinutes: 0, budget: { maxToolCalls: 1, maxTokens: 5, maxMinutes: 99, maxRequests: 1 } });
    expect(s).toMatchObject({ defaultFutures: 8, pollMinutes: 1, budget: { maxToolCalls: 5, maxTokens: 20000, maxMinutes: 30, maxRequests: 6 } });
    expect(() => writeSettings(db, { shipMode: 'yolo' as never })).toThrow();
  });
});

describe('util', () => {
  it('clips the middle of long output', () => { const s = clip('a'.repeat(300) + 'END', 100); expect(s.length).toBeLessThan(160); expect(s.endsWith('END')).toBe(true); });
  it('retries retryable errors only', async () => {
    let n = 0;
    await expect(retry(async () => { n++; throw new HttpError(400, 'bad', 'x'); }, { baseMs: 1 })).rejects.toThrow(); expect(n).toBe(1);
    n = 0; await expect(retry(async () => { n++; if (n < 3) throw new HttpError(503, 'busy', 'x'); return 'ok'; }, { baseMs: 1 })).resolves.toBe('ok');
  });
  it('slugs names', () => expect(slug('Acme/My Repo!!')).toBe('acme-my-repo'));
});

describe('agent tools in a sprite', () => {
  const driver = new LocalDriver(fs.mkdtempSync(path.join(os.tmpdir(), 'fc-t-')));
  it('reads, edits, refuses ambiguous edits and escapes', async () => {
    await driver.create('t1');
    await driver.writeFile('t1', 'repo/a.js', 'one\ntwo\ntwo\n');
    expect((await runTool(driver, 't1', 'read_file', { path: 'a.js' })).output).toContain('   1  one');
    expect((await runTool(driver, 't1', 'edit_file', { path: 'a.js', old_text: 'two', new_text: 'x' })).isError).toBe(true);
    expect((await runTool(driver, 't1', 'edit_file', { path: 'a.js', old_text: 'one', new_text: 'uno' })).isError).toBe(false);
    expect(await driver.readFile('t1', 'repo/a.js')).toBe('uno\ntwo\ntwo\n');
    await driver.writeFile('t1', 'repo/win.js', 'one\r\ntwo\r\nend\r\n');
    expect((await runTool(driver, 't1', 'edit_file', { path: 'win.js', old_text: 'one\ntwo', new_text: 'a\nb' })).isError).toBe(false);
    expect(await driver.readFile('t1', 'repo/win.js')).toBe('a\r\nb\r\nend\r\n');
    expect((await runTool(driver, 't1', 'read_file', { path: '../../etc/passwd' })).isError).toBe(true);
    const r = await runTool(driver, 't1', 'run', { command: 'echo hi && exit 3' });
    expect(r.output).toContain('exit code 3'); expect(r.output).toContain('hi');
    expect((await runTool(driver, 't1', 'done', { summary: 's' })).done).toBe('s');
  });
  it('times out long commands', async () => {
    await driver.create('t2');
    const r = await driver.exec('t2', 'sleep 5', { timeoutMs: 200 });
    expect(r.code).not.toBe(0); expect(r.stderr).toContain('timed out');
  });
});
