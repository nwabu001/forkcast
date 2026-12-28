export type Block =
  | { type: 'text'; text: string }
  /** `signature` is Gemini's thought signature, which must be sent back unchanged. `badInput` holds arguments that weren't valid JSON. */
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; signature?: string; badInput?: string }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export interface Message { role: 'user' | 'assistant'; content: Block[] | string }
export interface ToolSpec { name: string; description: string; input_schema: Record<string, unknown> }
export interface SystemBlock { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }

export interface CompleteRequest {
  system: SystemBlock[];
  messages: Message[];
  tools?: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Used by the mock model to pick a script; ignored by real models. */
  hint?: { strategy?: string; purpose?: 'agent' | 'judge' };
}
export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface CompleteResponse {
  content: Block[]; stopReason: string; usage: Usage;
  /** Requests this answer used, retries included. They count toward a free daily allowance. */
  requests: number;
  /** The model that actually answered, which can be a fallback. */
  servedBy: string;
  costUsd: number;
}

/** What is left of a provider's daily allowance, where the provider reports it. */
export interface Allowance { used: number; limit: number; remaining: number }

export interface ModelClient {
  readonly label: string;
  readonly simulated: boolean;
  /** The Sprites connector this model is called through. */
  readonly provider: string;
  /** True when the model costs nothing to call. */
  readonly free: boolean;
  complete(req: CompleteRequest): Promise<CompleteResponse>;
  allowance?(): Promise<Allowance | undefined>;
  /** Start-up check: a warning when the chosen model isn't offered, or undefined when all is well. */
  check?(): Promise<string | undefined>;
}

/** USD per million tokens, for Claude only. OpenRouter reports its own cost, and free models cost nothing. */
export function estimateCost(modelId: string, u: { input: number; output: number; cacheRead?: number; cacheWrite?: number }) {
  const p = /opus/.test(modelId) ? { i: 5, o: 25 } : /haiku/.test(modelId) ? { i: 1, o: 5 } : { i: 3, o: 15 };
  return ((u.input * p.i) + (u.output * p.o) + ((u.cacheRead ?? 0) * p.i * 0.1) + ((u.cacheWrite ?? 0) * p.i * 1.25)) / 1_000_000;
}
