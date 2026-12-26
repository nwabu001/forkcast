/**
 * A "Sprite" as Forkcast uses it: a Linux computer with a home folder where the repository lives.
 * Every path given to a driver is relative to that home folder.
 */
export interface ExecResult { code: number; stdout: string; stderr: string; truncated: boolean; ms: number }
export interface ExecOptions { cwd?: string; timeoutMs?: number; env?: Record<string, string>; signal?: AbortSignal }

export interface SpriteDriver {
  readonly kind: 'local' | 'sprites';
  exists(name: string): Promise<boolean>;
  create(name: string): Promise<void>;
  exec(name: string, cmd: string, opts?: ExecOptions): Promise<ExecResult>;
  readFile(name: string, path: string): Promise<string>;
  writeFile(name: string, path: string, content: string | Uint8Array): Promise<void>;
  checkpoint(name: string, comment: string): Promise<string>;
  fork(source: string, checkpointId: string, newName: string): Promise<void>;
  destroy(name: string): Promise<void>;
  /** Limit outbound traffic to these domains. A no-op where the platform can't do it. */
  restrictEgress(name: string, domains: string[]): Promise<void>;
}

/** Package registries a fork may still reach, so installs keep working while everything else is closed. */
export const FORK_EGRESS = [
  'registry.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org',
  'proxy.golang.org', 'sum.golang.org', 'index.crates.io', 'static.crates.io', 'rubygems.org',
];

export const REPO_DIR = 'repo';
