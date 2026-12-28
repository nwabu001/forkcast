import { AbortedError, HttpError, retryAfterMs, sleep, throwIfAborted } from '../util.ts';

/**
 * The provider's daily allowance is used up. Waiting a few seconds won't help, so nothing retries this:
 * the forecast stops asking, keeps the evidence it already has, and says so.
 */
export class QuotaError extends Error {
  readonly retryable = false;
  requests: number;
  constructor(message: string, requests = 0) { super(message); this.name = 'QuotaError'; this.requests = requests; }
}

/** Keeps calls under a per-minute limit by waiting before a call, instead of being refused after it. */
export class Pacer {
  private sent: number[] = [];
  private turn: Promise<void> = Promise.resolve();
  private perWindow: number; private windowMs: number;
  constructor(perWindow: number, windowMs = 60_000) { this.perWindow = perWindow; this.windowMs = windowMs; }

  take(signal?: AbortSignal): Promise<void> {
    const mine = this.turn.then(async () => {
      throwIfAborted(signal);
      const live = () => { const now = Date.now(); this.sent = this.sent.filter((t) => now - t < this.windowMs); };
      live();
      while (this.sent.length >= this.perWindow) { await sleep(this.windowMs - (Date.now() - this.sent[0]) + 5, signal); live(); }
      this.sent.push(Date.now());
    });
    this.turn = mine.catch(() => undefined);
    return mine;
  }
}

export interface CallOptions {
  /** Makes one HTTP request. */
  send: () => Promise<Response>;
  /** A daily-limit message when this refusal is about the day's allowance, otherwise undefined. */
  dailyLimit: (status: number, body: string) => string | undefined;
  pacer: Pacer;
  what: string;
  tries?: number;
  baseMs?: number;
  signal?: AbortSignal;
}

/** One model call with pacing and retries. Every attempt is counted, because refused calls can use up a free allowance too. */
export async function callModel(o: CallOptions): Promise<{ json: Record<string, unknown>; requests: number }> {
  const tries = o.tries ?? 4;
  let requests = 0; let last: unknown;
  for (let i = 0; i < tries; i++) {
    await o.pacer.take(o.signal);
    requests++;
    try {
      const r = await o.send();
      const text = await r.text();
      let json: Record<string, unknown> | undefined;
      try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* handled below */ }
      // A gateway can answer 200 and still carry an error in the body.
      const inner = json?.error as { code?: number; message?: string } | undefined;
      const status = r.ok && inner ? Number(inner.code) || 502 : r.status;
      if (r.ok && json && !inner) return { json, requests };
      const daily = status === 429 || status === 402 ? o.dailyLimit(status, text) : undefined;
      if (daily) throw new QuotaError(daily, requests);
      throw new HttpError(r.ok && !json ? 502 : status, inner?.message ?? text, o.what, retryAfterMs(r.headers));
    } catch (e) {
      if (o.signal?.aborted) throw new AbortedError();
      last = e;
      if ((e as { retryable?: boolean }).retryable === false || i === tries - 1) break;
      const base = o.baseMs ?? 2000;
      await sleep((e as HttpError).retryAfterMs ?? base * 2 ** i * (1 + Math.random() * 0.25), o.signal);
    }
  }
  (last as { requests?: number }).requests = requests;
  throw last;
}
