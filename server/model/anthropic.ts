import type { Gateway } from '../gateway.ts';
import { HttpError, retry } from '../util.ts';
import type { CompleteRequest, CompleteResponse, ModelClient } from './types.ts';

/** Claude through the Anthropic Sprites connector (Messages API). */
export class AnthropicModel implements ModelClient {
  readonly simulated = false;
  readonly label: string;
  private gw: Gateway; private modelId: string;
  constructor(gw: Gateway, modelId: string) { this.gw = gw; this.modelId = modelId; this.label = modelId; }

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    const body: Record<string, unknown> = {
      model: this.modelId,
      max_tokens: req.maxTokens ?? 4096,
      system: req.system,
      messages: req.messages,
    };
    if (req.tools?.length) {
      const tools = req.tools.map((t) => ({ ...t }));
      (tools[tools.length - 1] as Record<string, unknown>).cache_control = { type: 'ephemeral' };
      body.tools = tools;
    }
    if (req.temperature !== undefined) body.temperature = req.temperature;
    const json = await retry(async () => {
      const r = await this.gw.fetch('anthropic', '/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(body),
        signal: req.signal ?? AbortSignal.timeout(180_000),
      });
      const text = await r.text();
      if (!r.ok) throw new HttpError(r.status, text, 'Calling the model');
      return JSON.parse(text) as { content: CompleteResponse['content']; stop_reason: string; usage: Record<string, number> };
    }, { tries: 4, baseMs: 1500, signal: req.signal });
    return {
      content: json.content,
      stopReason: json.stop_reason,
      usage: { input: json.usage.input_tokens ?? 0, output: json.usage.output_tokens ?? 0, cacheRead: json.usage.cache_read_input_tokens ?? 0, cacheWrite: json.usage.cache_creation_input_tokens ?? 0 },
    };
  }

  /** Model ids the connector offers, newest first; used to check FORKCAST_MODEL_ID at start-up. */
  async models(): Promise<string[]> {
    const r = await this.gw.fetch('anthropic', '/v1/models?limit=100', { headers: { 'anthropic-version': '2023-06-01' } });
    if (!r.ok) throw new HttpError(r.status, await r.text(), 'Listing models');
    return ((await r.json()) as { data: { id: string }[] }).data.map((m) => m.id);
  }
}
