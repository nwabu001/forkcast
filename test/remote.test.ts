import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { RemoteDriver } from '../server/sprites/remote.ts';
import { loadConfig } from '../server/config.ts';

/** Checks the exact Sprites API calls Forkcast makes. */
function fakeApi(reply: (method: string, path: string, body: string | undefined) => { status?: number; body: string; headers?: Record<string, string> }) {
  const calls: { method: string; path: string; headers: Record<string, string>; body?: string }[] = [];
  const send = (async (url: string, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? init.body : init.body ? '[binary]' : undefined;
    const path = url.replace('https://api.sprites.dev', ''); const method = String(init.method ?? 'GET');
    calls.push({ method, path, headers: init.headers as Record<string, string>, body });
    const r = reply(method, path, body);
    return new Response(r.body, { status: r.status ?? 200, headers: r.headers });
  }) as typeof fetch;
  return { send, calls };
}

describe('RemoteDriver', () => {
  const cfg = { ...loadConfig({}), driver: 'sprites' as const, spritesToken: 'fm2_test' };
  it('runs commands with the exec API and reads the final event', async () => {
    const { send, calls } = fakeApi(() => ({ body: `${JSON.stringify({ type: 'exec_status', status: 'running' })}\n${JSON.stringify({ type: 'exec', exit_status: 3, stdout: 'out', stderr: 'err', truncated: false })}\n` }));
    const r = await new RemoteDriver(cfg, send).exec('fc-a', 'npm test', { cwd: 'repo', timeoutMs: 5000 });
    expect(r).toMatchObject({ code: 3, stdout: 'out', stderr: 'err' });
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/sprites/fc-a/exec' });
    expect(calls[0].headers['Sprites-Api-Version']).toBe('2026-12-01');
    expect(calls[0].headers.authorization).toBe('Bearer fm2_test');
    const body = JSON.parse(calls[0].body!);
    expect(body).toMatchObject({ timeout_ms: 5000, stream: false });
    expect(body.argv[2]).toContain("cd '/home/sprite/repo'");
  });
  it('checkpoints from the NDJSON stream and forks with the documented body', async () => {
    const { send, calls } = fakeApi((m, p) => {
      if (p.endsWith('/checkpoint')) return { body: '{"type":"info","data":"Saving"}\n{"type":"complete","data":"Checkpoint v8 created"}\n' };
      if (p.endsWith('/fork')) return { body: '{"type":"fork_status","status":"copying"}\n{"type":"fork","sprite_name":"fc-r1-f1"}\n' };
      return { body: '{}' };
    });
    const d = new RemoteDriver(cfg, send);
    expect(await d.checkpoint('fc-base', 'x')).toBe('v8');
    await d.fork('fc-base', 'v8', 'fc-r1-f1');
    const fork = calls.find((c) => c.path.endsWith('/fork'))!;
    expect(JSON.parse(fork.body!)).toEqual({ id: 'v8', new_sprite_name: 'fc-r1-f1' });
  });
  it('surfaces exec errors that arrive with HTTP 200', async () => {
    const { send } = fakeApi(() => ({ body: JSON.stringify({ type: 'error', error: { code: 'sprite_stopped', message: 'sprite is stopped' } }) }));
    await expect(new RemoteDriver(cfg, send).exec('fc-a', 'ls')).rejects.toThrow(/sprite is stopped/);
  });
  it('gives a command that ran too long back as a result', async () => {
    const { send } = fakeApi(() => ({ body: JSON.stringify({ type: 'error', error: { code: 'exec_timeout', message: 'killed' } }) }));
    const r = await new RemoteDriver(cfg, send).exec('fc-a', 'sleep 99', { timeoutMs: 1000 });
    expect(r.code).toBe(137); expect(r.stderr).toContain('timed out');
  });
  it('repeats a refused command but never one that may have started', async () => {
    let n = 0;
    const busy = fakeApi(() => (++n === 1 ? { status: 429, body: 'slow down', headers: { 'retry-after': '0' } } : { body: JSON.stringify({ type: 'exec', exit_status: 0, stdout: 'ok', stderr: '' }) }));
    expect((await new RemoteDriver(cfg, busy.send).exec('fc-a', 'ls')).stdout).toBe('ok');
    const broken = fakeApi(() => ({ status: 500, body: 'oops' }));
    await expect(new RemoteDriver(cfg, broken.send).exec('fc-a', 'ls')).rejects.toThrow(/HTTP 500/);
    expect(broken.calls).toHaveLength(1);
  });
  it('waits for a busy source when forking, and for a deleted sprite to be gone', async () => {
    let forks = 0; let gets = 0;
    const { send } = fakeApi((m, p) => {
      if (p.endsWith('/fork')) return ++forks === 1 ? { status: 409, body: '{"error":{"code":"fork_source_busy"}}', headers: { 'retry-after': '0' } } : { body: '{"type":"fork","sprite_name":"x"}' };
      if (m === 'GET') return ++gets < 3 ? { body: '{"status":"deleting"}' } : { status: 404, body: '' };
      return { body: '' };
    });
    const d = new RemoteDriver(cfg, send); d.pollMs = 1;
    await d.fork('fc-base', 'v1', 'x'); expect(forks).toBe(2);
    await d.destroy('x'); expect(gets).toBe(3);
  });
  it('closes the network with one POST and lists sprites by prefix', async () => {
    const { send, calls } = fakeApi((m) => (m === 'GET' ? { body: JSON.stringify({ sprites: [{ name: 'fc-a' }, { name: 'fc-b', status: 'deleting' }] }) } : { body: '{}' }));
    const d = new RemoteDriver(cfg, send);
    await d.restrictEgress('fc-base-x');
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/sprites/fc-base-x/policy/network' });
    expect(JSON.parse(calls[0].body!)).toEqual({ rules: [{ include: 'package-registries' }] });
    expect(await d.list('fc-')).toEqual(['fc-a']);
  });
  it('treats a missing sprite as absent, and reads and writes files as the sprite user', async () => {
    const { send, calls } = fakeApi((m, p) => (m === 'GET' && p === '/v1/sprites/nope' ? { status: 404, body: 'not found' } : { body: JSON.stringify({ type: 'exec', exit_status: 0, stdout: 'hello', stderr: '' }) }));
    const d = new RemoteDriver(cfg, send);
    expect(await d.exists('nope')).toBe(false);
    await d.writeFile('fc-a', 'repo/a.js', 'x');
    expect(calls.at(-2)!.path).toMatch(/^\/v1\/sprites\/fc-a\/fs\/write\?path=%2Ftmp%2Fforkcast-\w+&mode=0644$/);
    expect(JSON.parse(calls.at(-1)!.body!).argv[2]).toMatch(/cat \/tmp\/forkcast-\w+ > 'repo\/a\.js'/);
    expect(await d.readFile('fc-a', 'repo/a.js')).toBe('hello');
    expect(JSON.parse(calls.at(-1)!.body!).argv[2]).toContain("cat -- 'repo/a.js'");
  });
  it('creates a Sprite without labels, which a token limited by name prefix may not set', async () => {
    const { send, calls } = fakeApi(() => ({ status: 201, body: '{}' }));
    await new RemoteDriver(cfg, send).create('fc-a');
    expect(JSON.parse(calls[0].body!)).toEqual({ name: 'fc-a', wait_for_capacity: true });
  });
  it('says what to do when there is no Sprites token, and reads one from a private file', async () => {
    await expect(new RemoteDriver({ ...cfg, spritesToken: undefined }).exists('fc-a')).rejects.toThrow(/no Sprites token/);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fc-token-')), 'token'); fs.writeFileSync(file, 'fm2_file\n');
    expect(loadConfig({ SPRITES_TOKEN_FILE: file }).spritesToken).toBe('fm2_file');
    expect(() => loadConfig({ SPRITES_TOKEN_FILE: `${file}-missing` })).toThrow(/set-token/);
  });
});
