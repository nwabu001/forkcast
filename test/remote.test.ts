import { describe, it, expect } from 'vitest';
import { RemoteDriver } from '../server/sprites/remote.ts';
import { loadConfig } from '../server/config.ts';
import type { Gateway } from '../server/gateway.ts';

/** Checks the exact Sprites API calls Forkcast makes through the Custom API connector. */
function fakeGateway(reply: (method: string, path: string, body: string | undefined) => { status?: number; body: string; headers?: Record<string, string> }) {
  const calls: { provider: string; method: string; path: string; headers: Record<string, string>; body?: string }[] = [];
  const gw: Gateway = {
    list: async () => [], base: async () => 'https://api.sprites.dev/v1/gateway/custom_api/conn',
    fetch: async (provider, path, init = {}) => {
      const body = typeof init.body === 'string' ? init.body : init.body ? '[binary]' : undefined;
      calls.push({ provider, method: String(init.method ?? 'GET'), path, headers: init.headers as Record<string, string>, body });
      const r = reply(String(init.method ?? 'GET'), path, body);
      return new Response(r.body, { status: r.status ?? 200, headers: r.headers });
    },
  };
  return { gw, calls };
}

describe('RemoteDriver', () => {
  const cfg = { ...loadConfig({}), driver: 'sprites' as const, spritesToken: undefined };
  it('runs commands with the exec API and reads the final event', async () => {
    const { gw, calls } = fakeGateway(() => ({ body: `${JSON.stringify({ type: 'exec_status', status: 'running' })}\n${JSON.stringify({ type: 'exec', exit_status: 3, stdout: 'out', stderr: 'err', truncated: false })}\n` }));
    const r = await new RemoteDriver(cfg, gw).exec('fc-a', 'npm test', { cwd: 'repo', timeoutMs: 5000 });
    expect(r).toMatchObject({ code: 3, stdout: 'out', stderr: 'err' });
    expect(calls[0]).toMatchObject({ provider: 'sprites-api', method: 'POST', path: '/v1/sprites/fc-a/exec' });
    expect(calls[0].headers['Sprites-Api-Version']).toBe('2026-12-01');
    const body = JSON.parse(calls[0].body!);
    expect(body).toMatchObject({ timeout_ms: 5000, stream: false });
    expect(body.argv[2]).toContain("cd '/home/sprite/repo'");
  });
  it('checkpoints from the NDJSON stream and forks with the documented body', async () => {
    const { gw, calls } = fakeGateway((m, p) => {
      if (p.endsWith('/checkpoint')) return { body: '{"type":"info","data":"Saving"}\n{"type":"complete","data":"Checkpoint v8 created"}\n' };
      if (p.endsWith('/fork')) return { body: '{"type":"fork_status","status":"copying"}\n{"type":"fork","sprite_name":"fc-r1-f1"}\n' };
      return { body: '{}' };
    });
    const d = new RemoteDriver(cfg, gw);
    expect(await d.checkpoint('fc-base', 'x')).toBe('v8');
    await d.fork('fc-base', 'v8', 'fc-r1-f1');
    const fork = calls.find((c) => c.path.endsWith('/fork'))!;
    expect(JSON.parse(fork.body!)).toEqual({ id: 'v8', new_sprite_name: 'fc-r1-f1' });
  });
  it('surfaces exec errors that arrive with HTTP 200', async () => {
    const { gw } = fakeGateway(() => ({ body: JSON.stringify({ type: 'error', error: { code: 'sprite_stopped', message: 'sprite is stopped' } }) }));
    await expect(new RemoteDriver(cfg, gw).exec('fc-a', 'ls')).rejects.toThrow(/sprite is stopped/);
  });
  it('gives a command that ran too long back as a result', async () => {
    const { gw } = fakeGateway(() => ({ body: JSON.stringify({ type: 'error', error: { code: 'exec_timeout', message: 'killed' } }) }));
    const r = await new RemoteDriver(cfg, gw).exec('fc-a', 'sleep 99', { timeoutMs: 1000 });
    expect(r.code).toBe(137); expect(r.stderr).toContain('timed out');
  });
  it('repeats a refused command but never one that may have started', async () => {
    let n = 0;
    const busy = fakeGateway(() => (++n === 1 ? { status: 429, body: 'slow down', headers: { 'retry-after': '0' } } : { body: JSON.stringify({ type: 'exec', exit_status: 0, stdout: 'ok', stderr: '' }) }));
    expect((await new RemoteDriver(cfg, busy.gw).exec('fc-a', 'ls')).stdout).toBe('ok');
    const broken = fakeGateway(() => ({ status: 500, body: 'oops' }));
    await expect(new RemoteDriver(cfg, broken.gw).exec('fc-a', 'ls')).rejects.toThrow(/HTTP 500/);
    expect(broken.calls).toHaveLength(1);
  });
  it('waits for a busy source when forking, and for a deleted sprite to be gone', async () => {
    let forks = 0; let gets = 0;
    const { gw } = fakeGateway((m, p) => {
      if (p.endsWith('/fork')) return ++forks === 1 ? { status: 409, body: '{"error":{"code":"fork_source_busy"}}', headers: { 'retry-after': '0' } } : { body: '{"type":"fork","sprite_name":"x"}' };
      if (m === 'GET') return ++gets < 3 ? { body: '{"status":"deleting"}' } : { status: 404, body: '' };
      return { body: '' };
    });
    const d = new RemoteDriver(cfg, gw); d.pollMs = 1;
    await d.fork('fc-base', 'v1', 'x'); expect(forks).toBe(2);
    await d.destroy('x'); expect(gets).toBe(3);
  });
  it('closes the network with one POST and lists sprites by prefix', async () => {
    const { gw, calls } = fakeGateway((m) => (m === 'GET' ? { body: JSON.stringify({ sprites: [{ name: 'fc-a' }, { name: 'fc-b', status: 'deleting' }] }) } : { body: '{}' }));
    const d = new RemoteDriver(cfg, gw);
    await d.restrictEgress('fc-base-x');
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/sprites/fc-base-x/policy/network' });
    expect(JSON.parse(calls[0].body!)).toEqual({ rules: [{ include: 'package-registries' }] });
    expect(await d.list('fc-')).toEqual(['fc-a']);
  });
  it('treats a missing sprite as absent, and reads and writes files as the sprite user', async () => {
    const { gw, calls } = fakeGateway((m, p) => (m === 'GET' && p === '/v1/sprites/nope' ? { status: 404, body: 'not found' } : { body: JSON.stringify({ type: 'exec', exit_status: 0, stdout: 'hello', stderr: '' }) }));
    const d = new RemoteDriver(cfg, gw);
    expect(await d.exists('nope')).toBe(false);
    await d.writeFile('fc-a', 'repo/a.js', 'x');
    expect(calls.at(-2)!.path).toMatch(/^\/v1\/sprites\/fc-a\/fs\/write\?path=%2Ftmp%2Fforkcast-\w+&mode=0644$/);
    expect(JSON.parse(calls.at(-1)!.body!).argv[2]).toMatch(/cat \/tmp\/forkcast-\w+ > 'repo\/a\.js'/);
    expect(await d.readFile('fc-a', 'repo/a.js')).toBe('hello');
    expect(JSON.parse(calls.at(-1)!.body!).argv[2]).toContain("cat -- 'repo/a.js'");
  });
});
