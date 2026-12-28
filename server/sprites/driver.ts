/**
 * A "Sprite" as Forkcast uses it: a Linux computer with a home folder where the repository lives.
 * Every path given to a driver is relative to that home folder.
 */
export interface ExecResult { code: number; stdout: string; stderr: string; truncated: boolean; ms: number }
export interface ExecOptions { cwd?: string; timeoutMs?: number; env?: Record<string, string>; signal?: AbortSignal }

export interface SpriteDriver {
  readonly kind: 'local' | 'sprites';
  exists(name: string): Promise<boolean>;
  /** Names of the Sprites that start with a prefix. */
  list(prefix: string): Promise<string[]>;
  create(name: string): Promise<void>;
  exec(name: string, cmd: string, opts?: ExecOptions): Promise<ExecResult>;
  readFile(name: string, path: string): Promise<string>;
  writeFile(name: string, path: string, content: string | Uint8Array): Promise<void>;
  checkpoint(name: string, comment: string): Promise<string>;
  fork(source: string, checkpointId: string, newName: string): Promise<void>;
  /** Remove a Sprite and wait until it no longer counts toward the plan's limit. */
  destroy(name: string): Promise<void>;
  /** Close outbound traffic except package registries. Forks inherit it. A no-op where the platform can't do it. */
  restrictEgress(name: string): Promise<void>;
}

export const REPO_DIR = 'repo';
