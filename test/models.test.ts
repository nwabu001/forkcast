import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadConfig } from '../server/config.ts';
import { findConnection, SpritesGateway, type Gateway } from '../server/gateway.ts';
import { callModel, Pacer, QuotaError } from '../server/model/limits.ts';
import { GeminiModel } from '../server/model/gemini.ts';
import { OpenRouterModel, parseArgs } from '../server/model/openrouter.ts';
import type { CompleteRequest, ToolSpec } from '../server/model/types.ts';
import { RequestPool } from '../server/pipeline/requests.ts';
import { AbortedError } from '../server/util.ts';

interface Call { provider: string; method: string; path: string; body: Record<string, any> }
type Reply = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> };

function fakeGateway(reply: (c: Call, n: number) => Reply) {
  const calls: Call[] = [];
  const gw: Gateway = {
    list: async () => [], base: async () => 'http://x',
    fetch: async (provider, path, init = {}) => {
      const c = { provider, path, method: String(init.method ?? 'GET'), body: init.body ? JSON.parse(String(init.body)) : {} };
      if (path.endsWith('/models')) return Response.json({ data: [] });
      calls.push(c);
      const r = reply(c, calls.length);
      return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...r.headers } });
    },
  };
  return { gw, calls };
}

const tools: ToolSpec[] = [{ name: 'read_file', description: 'Read', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }];
const talk: CompleteRequest = {
  system: [{ type: 'text', text: 'Rules' }, { type: 'text', text: 'Strategy' }], tools, temperature: 0.2, maxTokens: 100,
  messages: [
    { role: 'user', content: 'Go' },
    { role: 'assistant', content: [{ type: 'text', text: 'Looking' }, { type: 'tool_use', id: 'c1', name: 'read_file', input: { path: 'a.js' }, signature: 'SIG' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'code' }, { type: 'text', text: '2 turns left' }] },
  ],
};
const answer = { model: 'z/b:free', choices: [{ finish_reason: 'tool_calls', message: { content: 'ok', tool_calls: [{ id: 'c2', function: { name: 'read_file', arguments: '{"path":"b.js"}' } }] } }], usage: { prompt_tokens: 50, completion_tokens: 7, cost: 0, prompt_tokens_details: { cached_tokens: 20 } } };
const openrouter = (gw: Gateway) => new OpenRouterModel(gw, { modelId: 'z/a:free', fallbacks: ['z/b:free'], baseMs: 1 });

describe('OpenRouter adapter', () => {
  it('converts the conversation both ways and reports the model that answered', async () => {
    const { gw, calls } = fakeGateway(() => ({ json: answer }));
    const r = await openrouter(gw).complete(talk);
    expect(calls[0]).toMatchObject({ provider: 'openrouter', path: '/chat/completions', method: 'POST' });
    expect(calls[0].body).toMatchObject({ model: 'z/a:free', models: ['z/a:free', 'z/b:free'], provider: { require_parameters: true, max_price: { prompt: 0, completion: 0 } } });
    expect(calls[0].body.messages).toEqual([
      { role: 'system', content: 'Rules\n\nStrategy' }, { role: 'user', content: 'Go' },
      { role: 'assistant', content: 'Looking', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'code' }, { role: 'user', content: '2 turns left' },
    ]);
    expect(r).toMatchObject({ servedBy: 'z/b:free', requests: 1, costUsd: 0, usage: { input: 30, output: 7, cacheRead: 20 } });
    expect(r.content).toEqual([{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'c2', name: 'read_file', input: { path: 'b.js' } }]);
  });
  it('refuses models that can cost money unless told otherwise', () => {
    const { gw } = fakeGateway(() => ({}));
    expect(() => new OpenRouterModel(gw, { modelId: 'openai/gpt-5' })).toThrow(/can cost money/);
    expect(() => new OpenRouterModel(gw, { modelId: 'z/a:free', fallbacks: ['openai/gpt-5'] })).toThrow(/openai\/gpt-5 can cost money/);
    expect(new OpenRouterModel(gw, { modelId: 'openai/gpt-5', allowPaid: true }).free).toBe(false);
  });
  it('stops at once on the daily limit, and retries a per-minute one', async () => {
    const day = fakeGateway(() => ({ status: 429, json: { error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } } }));
    await expect(openrouter(day.gw).complete(talk)).rejects.toBeInstanceOf(QuotaError);
    expect(day.calls).toHaveLength(1);
    const minute = fakeGateway((_, n) => (n === 1 ? { status: 429, json: { error: { message: 'free-models-per-min' } }, headers: { 'retry-after': '0' } } : { json: answer }));
    expect((await openrouter(minute.gw).complete(talk)).requests).toBe(2);
  });
  it('treats an error inside a 200 answer as an error', async () => {
    const { gw, calls } = fakeGateway((_, n) => ({ json: n === 1 ? { error: { code: 502, message: 'upstream down' } } : answer }));
    await openrouter(gw).complete(talk);
    expect(calls).toHaveLength(2);
  });
  it('reads the daily allowance', async () => {
    const { gw } = fakeGateway(() => ({ json: { data: { free_model_daily_requests: { used: 38, limit: 50, remaining: 12 } } } }));
    expect(await openrouter(gw).allowance()).toEqual({ used: 38, limit: 50, remaining: 12 });
  });
  it('keeps broken tool arguments instead of crashing', () => {
    expect(parseArgs('{"path": "a')).toEqual({ input: {}, badInput: '{"path": "a' });
    expect(parseArgs('')).toEqual({ input: {} });
    expect(parseArgs('[1]').badInput).toBe('[1]');
  });
});

describe('Gemini adapter', () => {
  it('uses generateContent and sends thought signatures back unchanged', async () => {
    const { gw, calls } = fakeGateway(() => ({ json: { modelVersion: 'gemini-x', candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'hmm', thought: true }, { functionCall: { name: 'read_file', args: { path: 'b.js' } }, thoughtSignature: 'S2' }] } }], usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 3, thoughtsTokenCount: 4 } } }));
    const m = new GeminiModel(gw, 'gemini-x', { baseMs: 1 });
    const r = await m.complete(talk);
    expect(calls[0]).toMatchObject({ provider: 'gemini', path: '/v1beta/models/gemini-x:generateContent' });
    expect(calls[0].body.contents[1].parts[1]).toEqual({ functionCall: { id: 'c1', name: 'read_file', args: { path: 'a.js' } }, thoughtSignature: 'SIG' });
    expect(calls[0].body.contents[2].parts[0]).toEqual({ functionResponse: { id: 'c1', name: 'read_file', response: { output: 'code' } } });
    expect(r.usage.output).toBe(7);
    expect(r.content).toHaveLength(1);
    const use = r.content[0]; if (use.type !== 'tool_use') throw new Error('expected a tool call');
    expect(use.signature).toBe('S2');
    // Gemini sent no id, so the one made up here must not go back.
    await m.complete({ ...talk, messages: [...talk.messages, { role: 'assistant', content: r.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'no', is_error: true }] }] });
    expect(calls[1].body.contents.at(-1).parts[0]).toEqual({ functionResponse: { name: 'read_file', response: { error: 'no' } } });
  });
  it('knows a daily limit from a per-minute one', async () => {
    const day = fakeGateway(() => ({ status: 429, json: { error: { code: 429, details: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] } } }));
    await expect(new GeminiModel(day.gw, 'g', { baseMs: 1 }).complete(talk)).rejects.toBeInstanceOf(QuotaError);
  });
});

describe('limits', () => {
  it('waits instead of going over the per-minute limit', async () => {
    const p = new Pacer(2, 120); const t = Date.now();
    await Promise.all([p.take(), p.take(), p.take()]);
    expect(Date.now() - t).toBeGreaterThanOrEqual(110);
  });
  it('counts every attempt, and a cancel interrupts the wait', async () => {
    const o = { dailyLimit: () => undefined, pacer: new Pacer(100), what: 'x', baseMs: 1 };
    const e = await callModel({ ...o, send: async () => new Response('busy', { status: 503 }) }).catch((x) => x);
    expect(e.requests).toBe(4);
    const ac = new AbortController(); setTimeout(() => ac.abort(), 30);
    const t = Date.now();
    await expect(callModel({ ...o, signal: ac.signal, send: async () => new Response('', { status: 429, headers: { 'retry-after': '60' } }) })).rejects.toBeInstanceOf(AbortedError);
    expect(Date.now() - t).toBeLessThan(5000);
  });
  it('shares requests between futures and passes on what is left over', () => {
    const p = new RequestPool(40, 3, 2);
    const a = p.claim(); expect(a).toBe(12);
    p.giveBack(a - 4);
    expect(p.claim()).toBe(17); expect(p.claim()).toBe(17);
  });
});

describe('configuration', () => {
  it('defaults to a free model and three Sprites on Fly.io', () => {
    const c = loadConfig({ FORKCAST_DRIVER: 'sprites' });
    expect(c.model).toBe('openrouter'); expect([c.modelId, ...c.modelFallbacks].every((m) => m.endsWith(':free'))).toBe(true);
    expect(c.maxSprites).toBe(3); expect(c.gatewayLists[0]).toBe('http://sprite.internal/v1/gateway/list');
    expect(() => loadConfig({ FORKCAST_MAX_SPRITES: '2' })).toThrow(/3 or more/);
    expect(() => loadConfig({ FORKCAST_MODEL: 'nope' })).toThrow(/must be one of/);
  });
});

describe('Sprites gateway', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('falls back to the second address and finds a custom connector by name', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => { asked.push(u); return u.includes('internal') ? new Response('no', { status: 404 }) : Response.json({ connected: [{ provider: 'custom_api', name: 'My Sprites API', gateway_base_url: 'http://g/custom/' }] }); });
    const gw = new SpritesGateway(loadConfig({ FORKCAST_DRIVER: 'sprites' }));
    expect(await gw.base('sprites-api')).toBe('http://g/custom');
    expect(asked).toHaveLength(2);
    expect(findConnection([], 'gemini')).toBeUndefined();
  });
});
