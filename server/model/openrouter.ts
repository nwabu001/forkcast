import crypto from 'node:crypto';
import type { Gateway } from '../gateway.ts';
import { HttpError } from '../util.ts';
import { callModel, Pacer } from './limits.ts';
import type { Allowance, Block, CompleteRequest, CompleteResponse, Message, ModelClient } from './types.ts';

interface ToolCall { id?: string; type?: string; function: { name: string; arguments?: string } }
type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** Free models allow 20 requests a minute. Staying a little under it leaves room for a second client on the same account. */
const PER_MINUTE = 18;

export const isFreeModel = (id: string) => id.endsWith(':free');

/** Any model on OpenRouter, through the user's own-key OpenRouter connector (Chat Completions API). */
export class OpenRouterModel implements ModelClient {
  readonly simulated = false;
  readonly provider = 'openrouter';
  readonly label: string;
  readonly free: boolean;
  private gw: Gateway; private models: string[]; private pacer: Pacer; private baseMs?: number;
  private prefix?: Promise<string>;

  constructor(gw: Gateway, o: { modelId: string; fallbacks?: string[]; allowPaid?: boolean; pacer?: Pacer; baseMs?: number }) {
    this.gw = gw; this.label = o.modelId; this.pacer = o.pacer ?? new Pacer(PER_MINUTE); this.baseMs = o.baseMs;
    // Fallback lists are capped by OpenRouter, and three is plenty.
    this.models = [...new Set([o.modelId, ...(o.fallbacks ?? [])])].slice(0, 3);
    this.free = this.models.every(isFreeModel);
    const paid = this.models.filter((m) => !isFreeModel(m));
    if (paid.length && !o.allowPaid) throw new Error(`${paid.join(', ')} can cost money. Pick OpenRouter models ending in ":free", or set FORKCAST_ALLOW_PAID_MODELS=1 to allow paid ones.`);
  }

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    const body: Record<string, unknown> = {
      model: this.models[0],
      ...(this.models.length > 1 ? { models: this.models } : {}),
      max_tokens: req.maxTokens ?? 4096,
      messages: toChat(req),
      // Only use hosts that support everything sent, such as tools; on free models, refuse any that would charge.
      provider: { require_parameters: true, ...(this.free ? { max_price: { prompt: 0, completion: 0 } } : {}) },
    };
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    if (req.temperature !== undefined) body.temperature = req.temperature;
    const path = `${await this.root()}/chat/completions`;
    const { json, requests } = await callModel({
      pacer: this.pacer, what: 'Calling the model', signal: req.signal, baseMs: this.baseMs, dailyLimit,
      send: () => this.gw.fetch('openrouter', path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
      }),
    });
    return { ...fromChat(json), requests, servedBy: String(json.model ?? this.models[0]) };
  }

  /** Free-model requests left today. The day starts at 00:00 UTC and the count is shared by the whole account. */
  async allowance(): Promise<Allowance | undefined> {
    if (!this.free) return undefined;
    const r = await this.gw.fetch('openrouter', `${await this.root()}/key`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return undefined;
    const d = ((await r.json()) as { data?: { free_model_daily_requests?: Partial<Allowance> } }).data?.free_model_daily_requests;
    return d && typeof d.remaining === 'number' && typeof d.limit === 'number' ? { used: d.used ?? d.limit - d.remaining, limit: d.limit, remaining: d.remaining } : undefined;
  }

  async check() {
    const r = await this.gw.fetch('openrouter', `${await this.root()}/models`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new HttpError(r.status, await r.text(), 'Listing models');
    const all = ((await r.json()) as { data: { id: string; supported_parameters?: string[] }[] }).data;
    const bad = this.models.filter((m) => !all.find((x) => x.id === m)?.supported_parameters?.includes('tools'));
    return bad.length ? `OpenRouter doesn't list ${bad.join(', ')} with tool support today. Free models that have it: ${all.filter((x) => isFreeModel(x.id) && x.supported_parameters?.includes('tools')).map((x) => x.id).slice(0, 8).join(', ')}` : undefined;
  }

  /** Where the API starts behind the connector isn't documented, so ask once with a call that costs nothing. */
  private root(): Promise<string> {
    this.prefix ??= (async () => {
      const fixed = process.env.FORKCAST_OPENROUTER_PREFIX;
      if (fixed !== undefined) return fixed;
      for (const p of ['', '/v1', '/api/v1']) {
        const r = await this.gw.fetch('openrouter', `${p}/models`, { signal: AbortSignal.timeout(20_000) });
        const ok = r.ok && /json/.test(r.headers.get('content-type') ?? '');
        await r.body?.cancel();
        if (ok) return p;
      }
      return '';
    })().catch((e) => { this.prefix = undefined; throw e; });
    return this.prefix;
  }
}

function dailyLimit(status: number, body: string): string | undefined {
  if (status === 402) return 'OpenRouter says this account has a negative balance, which blocks free models too.';
  return /per[-_ ]day|daily/i.test(body) ? "OpenRouter's free requests for today are used up. The count resets at 00:00 UTC." : undefined;
}

export function toChat(req: Pick<CompleteRequest, 'system' | 'messages'>): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (req.system.length) out.push({ role: 'system', content: req.system.map((s) => s.text).join('\n\n') });
  for (const m of req.messages) out.push(...oneMessage(m));
  return out;
}

function oneMessage(m: Message): ChatMessage[] {
  if (typeof m.content === 'string') return [m.role === 'user' ? { role: 'user', content: m.content } : { role: 'assistant', content: m.content }];
  const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  if (m.role === 'assistant') {
    const calls = m.content.filter((b) => b.type === 'tool_use');
    return [{ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}) }];
  }
  const results: ChatMessage[] = m.content.filter((b) => b.type === 'tool_result').map((b) => ({ role: 'tool', tool_call_id: b.tool_use_id, content: b.content }));
  return text ? [...results, { role: 'user', content: text }] : results;
}

function fromChat(json: Record<string, unknown>): Omit<CompleteResponse, 'requests' | 'servedBy'> {
  const choice = (json.choices as { message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }[] | undefined)?.[0];
  if (!choice?.message) throw new Error('The model sent an empty answer.');
  const content: Block[] = [];
  if (choice.message.content?.trim()) content.push({ type: 'text', text: choice.message.content });
  for (const c of choice.message.tool_calls ?? []) content.push({ type: 'tool_use', id: c.id || `call_${crypto.randomUUID()}`, name: c.function.name, ...parseArgs(c.function.arguments) });
  const u = (json.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number } };
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    content, stopReason: choice.finish_reason ?? 'stop', costUsd: u.cost ?? 0,
    usage: { input: Math.max(0, (u.prompt_tokens ?? 0) - cached), output: u.completion_tokens ?? 0, cacheRead: cached, cacheWrite: 0 },
  };
}

/** Small models sometimes write broken JSON. Keep the text, so the agent can be told instead of the future crashing. */
export function parseArgs(raw: string | undefined): { input: Record<string, unknown>; badInput?: string } {
  if (!raw?.trim()) return { input: {} };
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return { input: v as Record<string, unknown> };
  } catch { /* fall through */ }
  return { input: {}, badInput: raw.slice(0, 500) };
}
