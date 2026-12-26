import crypto from 'node:crypto';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function id(prefix = ''): string {
  return prefix + crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').toLowerCase();
}

export function sha256(...parts: (string | Uint8Array)[]): string {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest('hex');
}

/** Keep the head and tail of long output, so the model sees both the command and the failure. */
export function clip(text: string, max = 16_000): string {
  if (text.length <= max) return text;
  const half = Math.max(1, Math.floor((max - 50) / 2));
  return `${text.slice(0, half)}\n\n… ${text.length - half * 2} characters cut …\n\n${text.slice(-half)}`;
}

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export class AbortedError extends Error {
  constructor(msg = 'Cancelled') { super(msg); this.name = 'AbortedError'; }
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new AbortedError();
}

/** Retry an async call on transient failures (network errors, 429, 5xx). */
export async function retry<T>(fn: () => Promise<T>, opts: { tries?: number; baseMs?: number; signal?: AbortSignal; isRetryable?: (e: unknown) => boolean } = {}): Promise<T> {
  const tries = opts.tries ?? 3;
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    throwIfAborted(opts.signal);
    try { return await fn(); } catch (e) {
      last = e;
      const retryable = opts.isRetryable ? opts.isRetryable(e) : (e as { retryable?: boolean }).retryable !== false;
      if (!retryable || i === tries - 1) break;
      await sleep((opts.baseMs ?? 500) * 2 ** i);
    }
  }
  throw last;
}

export class HttpError extends Error {
  status: number; body: string; retryable: boolean;
  constructor(status: number, body: string, what: string) {
    super(`${what} failed with HTTP ${status}: ${body.slice(0, 300)}`);
    this.status = status; this.body = body; this.retryable = status === 429 || status >= 500;
  }
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}
