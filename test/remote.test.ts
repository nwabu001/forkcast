import { describe, it, expect } from 'vitest';
import { RemoteDriver } from '../server/sprites/remote.ts';
import { loadConfig } from '../server/config.ts';
import type { Gateway } from '../server/gateway.ts';

/** Checks the exact Sprites API calls Forkcast makes through the Custom API connector. */
function fakeGateway(reply: (method: string, path: string, body: string | undefined) => { status?: number; body: string }) {
  const calls: { provider: string; method: string; path: string; headers: Record<string, string>; body?: string }[] = [];
  const gw: Gateway = {
    list: async () => [], base: async () => 'https://api.sprites.dev/v1/gateway/custom_api/conn',
    fetch: async (provider, path, init = {}) => {
      const body = typeof init.body === 'string' ? init.body : init.body ? '[binary]' : undefined;
      calls.push({ provider, method: String(init.method ?? 'GET'), path, headers: init.headers as Record<string, string>, body });
      const r = reply(String(init.method ?? 'GET'), path, body);
      return new Response(r.body, { status: r.status ?? 200 });
    },
  };
  return { gw, calls };
}

describe('RemoteDriver', () => {
  const cfg = { ...loadConfig({}), driver: 'sprites' as const, spritesToken: undefined };
  it('runs commands with the exec API and reads the final event', async () => {
    const { gw, calls } = fakeGateway(() => ({ body: JSON.stringify({ type: 'exec', exit_status: 3, stdout: 'out', stderr: 'err', truncated: false }) }));
    const r = await new RemoteDriver(cfg, gw).exec('fc-a', 'npm test', { cwd: 'repo', timeoutMs: 5000 });
    expect(r).toMatchObject({ code: 3, stdout: 'out', stderr: 'err' });
    expect(calls[0]).toMatchObject({ provider: 'sprites-api', method: 'POST', path: '/v1/sprites/fc-a/exec' });
    expect(calls[0].headers['Sprites-Api-Version']).toBe('2026-12-01');
    const body = JSON.parse(calls[0].body!);
    expect(body).toMatchObject({ timeout_ms: 5000, stream: false });
    expect(body.argv[2]).toContain('cd "/home/sprite/repo"');
  });
  it('checkpoints from the NDJSON stream and forks with the documented body', async () => {
    const { gw, calls } = fakeGateway((m, p) => {
      if (p.endsWith('/checkpoint')) return { body: '{"type":"info","data":"Saving"}\n{"type":"complete","data":"Checkpoint v8 created"}\n' };
      if (p.endsWith('/fork')) return { body: '{}' };
      return { body: '{}' };
    });
    const d = new RemoteDriver(cfg, gw);
    expect(await d.checkpoint('fc-base', 'x')).toBe('v8');
    await d.fork('fc-base', 'v8', 'fc-r1-f1');
    const fork = calls.find((c) => c.path.endsWith('/fork'))!;
    expect(JSON.parse(fork.body!)).toEqual({ id: 'v8', new_sprite_name: 'fc-r1-f1' });
  });
  it('surfaces exec errors that arrive with HTTP 200', async () => {
    const { gw } = fakeGateway(() => ({ body: JSON.stringify({ type: 'error', error: 'sprite is stopped', request_id: 'r' }) }));
    await expect(new RemoteDriver(cfg, gw).exec('fc-a', 'ls')).rejects.toThrow(/sprite is stopped/);
  });
  it('treats a missing sprite as absent and writes files with mkdir', async () => {
    const { gw, calls } = fakeGateway((m, p) => (m === 'GET' && p === '/v1/sprites/nope' ? { status: 404, body: 'not found' } : { body: '{}' }));
    const d = new RemoteDriver(cfg, gw);
    expect(await d.exists('nope')).toBe(false);
    await d.writeFile('fc-a', 'repo/a.js', 'x');
    expect(calls.at(-1)!.path).toBe('/v1/sprites/fc-a/fs/write?path=repo%2Fa.js&workingDir=%2Fhome%2Fsprite&mkdir=true');
  });
});
