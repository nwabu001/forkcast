import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { SpriteDriver } from '../sprites/driver.ts';
import { REPO_DIR } from '../sprites/driver.ts';
import { clip, shellQuote } from '../util.ts';

const run = promisify(execFile);

export interface Toolchain { kind: string; setupCmd: string | null; testCmd: string | null }

/** Pack a folder on this machine as a .tar.gz (used for local repositories such as the bundled demo shop). */
export async function packLocal(dir: string): Promise<{ bytes: Uint8Array; sha: string }> {
  const abs = path.resolve(dir);
  const { stdout } = await run('bash', ['-c', `tar czf - --exclude=node_modules --exclude=.git --exclude=.venv -C ${shellQuote(path.dirname(abs))} ${shellQuote(path.basename(abs))} | base64 -w0`], { maxBuffer: 256 * 1024 * 1024 });
  const bytes = new Uint8Array(Buffer.from(stdout, 'base64'));
  let sha = '';
  try { sha = (await run('git', ['-C', abs, 'rev-parse', 'HEAD'])).stdout.trim(); } catch { /* not a git repo */ }
  if (!sha) sha = (await import('node:crypto')).createHash('sha1').update(bytes).digest('hex');
  return { bytes, sha };
}

/** Unpack a tarball into the sprite's repo folder and make a base commit so every fork can diff against it. */
export async function unpack(driver: SpriteDriver, sprite: string, tgz: Uint8Array) {
  await driver.writeFile(sprite, '.forkcast/src.tgz', tgz);
  const r = await driver.exec(sprite, `rm -rf ${REPO_DIR} && mkdir -p ${REPO_DIR} && tar xzf .forkcast/src.tgz -C ${REPO_DIR} --strip-components=1 && rm .forkcast/src.tgz && cd ${REPO_DIR} && git init -q -b forkcast-base && git config core.autocrlf false && printf 'node_modules/\\n.venv/\\n__pycache__/\\ntarget/\\n.pytest_cache/\\n' >> .git/info/exclude && git add -A && git -c user.email=forkcast@localhost -c user.name=Forkcast commit -qm "forkcast base" --no-verify && git rev-parse HEAD`, { timeoutMs: 300_000 });
  if (r.code !== 0) throw new Error(`Could not unpack the repository: ${clip(r.stderr || r.stdout, 2000)}`);
}

export async function detectToolchain(driver: SpriteDriver, sprite: string): Promise<Toolchain> {
  const ls = await driver.exec(sprite, 'ls -1a', { cwd: REPO_DIR });
  const files = new Set(ls.stdout.split('\n').map((s) => s.trim()).filter(Boolean));
  if (files.has('package.json')) {
    const pkg = JSON.parse(await driver.readFile(sprite, `${REPO_DIR}/package.json`)) as { scripts?: Record<string, string>; dependencies?: object; devDependencies?: object; packageManager?: string };
    const hasDeps = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0;
    let setup: string | null = null;
    if (hasDeps) {
      if (files.has('pnpm-lock.yaml')) setup = 'corepack enable >/dev/null 2>&1; pnpm install --frozen-lockfile';
      else if (files.has('yarn.lock')) setup = 'corepack enable >/dev/null 2>&1; yarn install --frozen-lockfile';
      else if (files.has('package-lock.json')) setup = 'npm ci --no-audit --no-fund';
      else setup = 'npm install --no-audit --no-fund';
    }
    const test = pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test) ? (files.has('pnpm-lock.yaml') ? 'pnpm test' : files.has('yarn.lock') ? 'yarn test' : 'npm test') : null;
    return { kind: 'node', setupCmd: setup, testCmd: test };
  }
  if (files.has('pyproject.toml') || files.has('requirements.txt') || files.has('setup.py')) {
    const install = files.has('requirements.txt') ? '.venv/bin/pip install -q -r requirements.txt' : '.venv/bin/pip install -q -e ".[test]" || .venv/bin/pip install -q -e .';
    return { kind: 'python', setupCmd: `python3 -m venv .venv && .venv/bin/pip install -q --upgrade pip && ${install} && .venv/bin/pip install -q pytest`, testCmd: '.venv/bin/python -m pytest -q' };
  }
  if (files.has('go.mod')) return { kind: 'go', setupCmd: 'go mod download', testCmd: 'go test ./... 2>&1' };
  if (files.has('Cargo.toml')) return { kind: 'rust', setupCmd: 'cargo fetch', testCmd: 'cargo test 2>&1' };
  return { kind: 'unknown', setupCmd: null, testCmd: null };
}

/** A compact map of the repository for the model: the file tree and the manifest. */
export async function repoMap(driver: SpriteDriver, sprite: string): Promise<string> {
  const tree = await driver.exec(sprite, "git ls-files | grep -vE '(^|/)(dist|build|vendor|node_modules)/|\\.(png|jpe?g|gif|svg|ico|lock|woff2?)$' | head -300", { cwd: REPO_DIR });
  const readme = await driver.exec(sprite, 'f=$(ls README* readme* 2>/dev/null | head -1); [ -n "$f" ] && head -40 "$f"', { cwd: REPO_DIR });
  const manifest = await driver.exec(sprite, 'for f in package.json pyproject.toml go.mod Cargo.toml; do [ -f $f ] && { echo "--- $f"; head -60 $f; }; done', { cwd: REPO_DIR });
  return `Files:\n${tree.stdout.trim()}\n\n${manifest.stdout.trim()}\n\nREADME (start):\n${readme.stdout.trim()}`.slice(0, 14_000);
}
