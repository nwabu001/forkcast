export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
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
export interface CompleteResponse { content: Block[]; stopReason: string; usage: Usage }

export interface ModelClient {
  readonly label: string;
  readonly simulated: boolean;
  complete(req: CompleteRequest): Promise<CompleteResponse>;
}

/** USD per million tokens, used only for the spend estimate shown in the dashboard. */
export function estimateCost(modelId: string, u: { input: number; output: number; cacheRead?: number; cacheWrite?: number }) {
  const p = /opus/.test(modelId) ? { i: 5, o: 25 } : /haiku/.test(modelId) ? { i: 1, o: 5 } : { i: 3, o: 15 };
  return ((u.input * p.i) + (u.output * p.o) + ((u.cacheRead ?? 0) * p.i * 0.1) + ((u.cacheWrite ?? 0) * p.i * 1.25)) / 1_000_000;
}
