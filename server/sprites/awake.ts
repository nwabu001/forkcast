import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LEASE = '15m';
const RENEW_MS = 10 * 60_000;

/**
 * Keep this Sprite awake while a forecast runs, with a short lease that is renewed and then left to lapse.
 * An always-on Sprite would be billed all day, which a small free credit can't cover.
 */
export async function keepAwake(onError: (message: string) => void): Promise<() => void> {
  const lease = () => run('sprite-env', ['keep-awake', '--for', LEASE], { timeout: 20_000 }).then(() => undefined, (e: Error) => onError(e.message));
  await lease();
  const timer = setInterval(() => void lease(), RENEW_MS);
  timer.unref();
  return () => clearInterval(timer);
}
