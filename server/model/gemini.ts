import crypto from 'node:crypto';
import type { Gateway } from '../gateway.ts';
import { HttpError } from '../util.ts';
import { callModel, Pacer } from './limits.ts';
import type { Block, CompleteRequest, CompleteResponse, ModelClient } from './types.ts';

interface Part {
  text?: string; thought?: boolean; thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}
interface Content { role: 'user' | 'model'; parts: Part[] }

/** The free tier's real limits are only shown in AI Studio, so start low; a 429 still slows it down further. */
const PER_MINUTE = 8;
/** Ids Forkcast made up for calls Gemini sent without one. They must not be sent back. */
const LOCAL_ID = 'fc_';

/** Gemini through the Google Gemini Sprites connector, which forwards generateContent only. */
export class GeminiModel implements ModelClient {
  readonly simulated = false;
  readonly provider = 'gemini';
  readonly label: string;
  /** Assumes a key from a project without billing, which is what HANDOVER.md asks for. */
  readonly free = true;
  private gw: Gateway; private pacer: Pacer; private baseMs?: number;
  constructor(gw: Gateway, modelId: string, o: { pacer?: Pacer; baseMs?: number } = {}) { this.gw = gw; this.label = modelId; this.pacer = o.pacer ?? new Pacer(PER_MINUTE); this.baseMs = o.baseMs; }

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    const body: Record<string, unknown> = {
      systemInstruction: { parts: req.system.map((s) => ({ text: s.text })) },
      contents: toContents(req),
      generationConfig: { maxOutputTokens: req.maxTokens ?? 4096, ...(req.temperature !== undefined ? { temperature: req.temperature } : {}) },
    };
    if (req.tools?.length) body.tools = [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema })) }];
    const { json, requests } = await callModel({
      pacer: this.pacer, what: 'Calling the model', signal: req.signal, baseMs: this.baseMs, dailyLimit,
      send: () => this.gw.fetch('gemini', `/v1beta/models/${this.label}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
      }),
    });
    const cand = (json.candidates as { content?: Content; finishReason?: string }[] | undefined)?.[0];
    if (!cand) throw new Error(`Gemini sent no answer${(json.promptFeedback as { blockReason?: string } | undefined)?.blockReason ? ` (blocked: ${(json.promptFeedback as { blockReason: string }).blockReason})` : ''}.`);
    const u = (json.usageMetadata ?? {}) as { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number };
    const cached = u.cachedContentTokenCount ?? 0;
    return {
      content: fromParts(cand.content?.parts ?? []), stopReason: cand.finishReason ?? 'STOP', requests, servedBy: String(json.modelVersion ?? this.label), costUsd: 0,
      usage: { input: Math.max(0, (u.promptTokenCount ?? 0) - cached), output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), cacheRead: cached, cacheWrite: 0 },
    };
  }

  async check() {
    const r = await this.gw.fetch('gemini', '/v1beta/models?pageSize=200', { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new HttpError(r.status, await r.text(), 'Listing models');
    const ids = ((await r.json()) as { models?: { name: string }[] }).models?.map((m) => m.name.replace(/^models\//, '')) ?? [];
    return ids.includes(this.label) ? undefined : `Gemini doesn't offer ${this.label} to this key. Available: ${ids.filter((i) => /flash/.test(i)).slice(0, 8).join(', ')}`;
  }
}

function dailyLimit(status: number, body: string): string | undefined {
  return status === 429 && /per[-_ ]?day/i.test(body) ? "Gemini's free requests for today are used up. The count resets at midnight Pacific time." : undefined;
}

export function toContents(req: Pick<CompleteRequest, 'messages'>): Content[] {
  const names = new Map<string, string>();
  return req.messages.map((m) => {
    const blocks: Block[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    const parts = blocks.map((b): Part => {
      if (b.type === 'text') return { text: b.text };
      const id = (v: string) => (v.startsWith(LOCAL_ID) ? {} : { id: v });
      if (b.type === 'tool_use') {
        names.set(b.id, b.name);
        return { functionCall: { ...id(b.id), name: b.name, args: b.input }, ...(b.signature ? { thoughtSignature: b.signature } : {}) };
      }
      return { functionResponse: { ...id(b.tool_use_id), name: names.get(b.tool_use_id) ?? 'unknown', response: b.is_error ? { error: b.content } : { output: b.content } } };
    });
    return { role: m.role === 'assistant' ? 'model' : 'user', parts };
  });
}

function fromParts(parts: Part[]): Block[] {
  const out: Block[] = [];
  for (const p of parts) {
    if (p.functionCall) out.push({ type: 'tool_use', id: p.functionCall.id ?? `${LOCAL_ID}${crypto.randomUUID()}`, name: p.functionCall.name, input: p.functionCall.args ?? {}, ...(p.thoughtSignature ? { signature: p.thoughtSignature } : {}) });
    else if (p.text?.trim() && !p.thought) out.push({ type: 'text', text: p.text });
  }
  return out;
}
