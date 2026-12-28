import type { Block, CompleteRequest, CompleteResponse, ModelClient } from './types.ts';
import { MOCK_SCRIPTS, MOCK_JUDGE, type Step } from './mock-scripts.ts';

/**
 * A scripted stand-in for the model, used by the test suite and local development without a key.
 * The dashboard labels every forecast run with it as "Simulated model".
 * It picks a script from a marker in the issue text and the future's strategy, and plays it one step per turn.
 */
export class MockModel implements ModelClient {
  readonly label = 'Simulated model';
  readonly simulated = true;
  readonly provider = 'none';
  readonly free = true;
  delayMs: number;
  constructor(delayMs = 0) { this.delayMs = delayMs; }

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs * (0.6 + Math.random() * 0.8)));
    const usage = { input: 1800 + req.messages.length * 400, output: 220, cacheRead: req.messages.length > 1 ? 1500 : 0, cacheWrite: req.messages.length > 1 ? 0 : 1500 };
    const allText = req.system.map((s) => s.text).join('\n');
    if (req.hint?.purpose === 'judge') {
      const futures = [...allText.matchAll(/^## Future (\d+) \(([a-z-]+)\)/gm), ...JSON.stringify(req.messages).matchAll(/## Future (\d+) \(([a-z-]+)\)/g)];
      const seen = new Map<number, string>();
      for (const m of futures) seen.set(Number(m[1]), m[2]);
      const candidates = [...seen].map(([future, strategy]) => ({ future, ...(MOCK_JUDGE[strategy] ?? { correctness: 10, root_cause: 8, readability: 7, reason: 'Fixes the reported case.' }) }));
      const best = [...candidates].sort((a, b) => (b.correctness + b.root_cause + b.readability) - (a.correctness + a.root_cause + a.readability))[0];
      const text = JSON.stringify({ candidates, summary: best ? `Future ${best.future} fixes the cause rather than the symptom, so it is the safest to merge.` : 'No candidate to judge.' });
      return { content: [{ type: 'text', text }], stopReason: 'end_turn', usage, requests: 1, servedBy: this.label, costUsd: 0 };
    }
    const issue = /<issue[^>]*>([\s\S]*?)<\/issue>/.exec(allText)?.[1] ?? allText;
    const key = /split/i.test(issue) ? 'split-bill' : /coupon/i.test(issue) ? 'coupon' : /cut-?off/i.test(issue) ? 'cut-off' : undefined;
    const strategy = req.hint?.strategy ?? 'minimal';
    const script: Step[] = (key && (MOCK_SCRIPTS[key][strategy] ?? MOCK_SCRIPTS[key].minimal)) || MOCK_SCRIPTS.unknown.minimal;
    const turn = req.messages.filter((m) => m.role === 'assistant').length;
    const step = script[Math.min(turn, script.length - 1)];
    const content: Block[] = [];
    if (step.think) content.push({ type: 'text', text: step.think });
    content.push({ type: 'tool_use', id: `toolu_mock_${turn}_${Math.random().toString(36).slice(2, 8)}`, name: step.tool, input: step.input });
    return { content, stopReason: 'tool_use', usage, requests: 1, servedBy: this.label, costUsd: 0 };
  }
}
