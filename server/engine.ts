import type { Config } from './config.ts';
import type { DB } from './db.ts';
import { getSetting } from './db.ts';
import type { Bus } from './bus.ts';
import type { SpriteDriver } from './sprites/driver.ts';
import { REPO_DIR } from './sprites/driver.ts';
import type { ModelClient, Message, Block } from './model/types.ts';
import type { CompleteResponse } from './model/types.ts';
import { QuotaError } from './model/limits.ts';
import { RequestPool } from './pipeline/requests.ts';
import { keepAwake } from './sprites/awake.ts';
import type { GitHub, ChangedFile } from './integrations/github.ts';
import type { Box } from './integrations/box.ts';
import { TOOL_SPECS, runTool } from './agent/tools.ts';
import { KICKOFF, JUDGE_SYSTEM, USE_TOOLS, sharedContext, strategyBlock, turnsLeft, type ContextPack } from './agent/prompts.ts';
import { DEFAULT_STRATEGIES, type Strategy } from './agent/strategies.ts';
import { detectToolchain, packLocal, repoMap, unpack } from './pipeline/prepare.ts';
import { judgeEvidence, parseTestOutput, score, type ModelReview, type Verdict } from './pipeline/evidence.ts';
import { forecastReport, greenCount, type ReportFuture } from './pipeline/report.ts';
import { AbortedError, HttpError, clip, id, sha256, slug, throwIfAborted } from './util.ts';

export type RunStatus = 'queued' | 'preparing' | 'reproducing' | 'forking' | 'racing' | 'verifying' | 'judging' | 'ready' | 'shipping' | 'shipped' | 'failed' | 'cancelled';
export const ACTIVE: RunStatus[] = ['queued', 'preparing', 'reproducing', 'forking', 'racing', 'verifying', 'judging', 'shipping'];

/** Tool calls, tokens and minutes are per future. Model requests are for the whole forecast, the judge included. */
export interface Budget { maxToolCalls: number; maxTokens: number; maxMinutes: number; maxRequests: number }
/** Sized for a free OpenRouter account: 50 requests a day, so one forecast must leave a few over. */
export const DEFAULT_BUDGET: Budget = { maxToolCalls: 30, maxTokens: 250_000, maxMinutes: 10, maxRequests: 40 };
const JUDGE_REQUESTS = 2;
const MIN_TURNS = 4;
/** Below this, changed files are kept with the forecast, so a pull request can be opened after the Sprite is gone. */
const MAX_KEPT_FILES = 5_000_000;

export interface NewRun {
  repo: string;
  issueNumber?: number;
  title?: string;
  prompt?: string;
  reproCmd?: string;
  futures?: number;
  strategies?: string[];
  budget?: Partial<Budget>;
  shipMode?: 'ask' | 'auto';
}

export interface RepoRow { id: number; full_name: string; source: string; default_branch: string | null; setup_cmd: string | null; test_cmd: string | null; repro_cmd: string | null; lint_cmd: string | null; watched: number; box_folder_id: string | null }
export interface RunRow { id: string; repo_id: number; issue_number: number | null; title: string; prompt: string; repro_cmd: string | null; status: RunStatus; phase_detail: string | null; futures: number; strategies_json: string; budget_json: string; ship_mode: string; commit_sha: string | null; base_sprite: string | null; checkpoint_id: string | null; repro_output: string | null; baseline_json: string | null; test_cmd: string | null; context_json: string | null; winner_future_id: number | null; pr_url: string | null; patch: string | null; report: string | null; error: string | null; tokens_in: number; tokens_out: number; cost_usd: number; share_token: string; is_public: number; model: string | null; driver: string | null; created_at: string; started_at: string | null; finished_at: string | null; notes_json: string | null; requests: number; lanes: number; served_by: string | null }
export interface FutureRow { id: number; run_id: string; n: number; strategy: string; sprite_name: string; status: string; last_action: string | null; summary: string | null; tokens_in: number; tokens_out: number; tool_calls: number; tests_passed: number | null; tests_failed: number | null; repro_ok: number | null; tests_ok: number | null; lint_ok: number | null; files_changed: number | null; insertions: number | null; deletions: number | null; diff: string | null; test_output: string | null; destroyed: number; disqualified: string | null; score_det: number | null; score_model: number | null; score_total: number | null; reasons_json: string | null; rank: number | null; started_at: string | null; finished_at: string | null; files_json: string | null; requests: number }

type Prep = Awaited<ReturnType<Engine['prepare']>>;
interface RaceContext { run: RunRow; repo: RepoRow; prep: Prep; checkpoint: string; baseline: ReturnType<typeof parseTestOutput>; ctx: ContextPack; budget: Budget; pool: RequestPool; signal: AbortSignal }
interface FutureOutcome { verdict?: Verdict; error?: Error; outOfQuota?: boolean }

interface Deps { cfg: Config; db: DB; bus: Bus; driver: SpriteDriver; model: ModelClient; github: GitHub; box: Box }

/**
 * Runs forecasts: reproduce once → checkpoint → fork, race and verify each future → judge → ship.
 * Futures run in lanes. A plan that allows 3 Sprites has room for Forkcast, the prepared base and one future,
 * so there each future is forked, verified and removed before the next one starts.
 */
export class Engine {
  private d: Deps;
  private controllers = new Map<string, AbortController>();
  private queue: string[] = [];
  private running = 0;
  maxConcurrent = 1;

  constructor(d: Deps) { this.d = d; }

  get model() { return this.d.model; }

  /** How many futures may exist at the same time, next to Forkcast itself and the prepared base. */
  lanes(futures = Infinity) { return Math.max(1, Math.min(futures, this.d.cfg.maxSprites - 2)); }

  strategies(): Strategy[] {
    const rows = this.d.db.prepare('SELECT * FROM strategies ORDER BY sort').all() as unknown as (Omit<Strategy, 'enabled'> & { enabled: number })[];
    if (!rows.length) return DEFAULT_STRATEGIES;
    return rows.map((r) => ({ ...r, enabled: Boolean(r.enabled) }));
  }

  repo(fullName: string): RepoRow | undefined {
    return this.d.db.prepare('SELECT * FROM repos WHERE full_name = ?').get(fullName) as RepoRow | undefined;
  }

  ensureRepo(fullName: string, source = 'github'): RepoRow {
    const existing = this.repo(fullName);
    if (existing) return existing;
    this.d.db.prepare('INSERT INTO repos (full_name, source) VALUES (?, ?)').run(fullName, source);
    return this.repo(fullName)!;
  }

  run(id: string): RunRow | undefined { return this.d.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined; }
  futures(runId: string): FutureRow[] { return this.d.db.prepare('SELECT * FROM futures WHERE run_id = ? ORDER BY n').all(runId) as unknown as FutureRow[]; }

  private setRun(runId: string, fields: Partial<RunRow>) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.d.db.prepare(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => (fields as Record<string, unknown>)[k] as never), runId);
  }

  private setFuture(runId: string, n: number, fields: Partial<FutureRow>, emit = true) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.d.db.prepare(`UPDATE futures SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE run_id = ? AND n = ?`).run(...keys.map((k) => (fields as Record<string, unknown>)[k] as never), runId, n);
    if (emit) {
      const { diff, test_output, files_json: _files, ...rest } = fields;
      this.d.bus.emit(runId, n, 'future', { ...rest, ...(diff !== undefined ? { hasDiff: true } : {}), ...(test_output !== undefined ? { hasOutput: true } : {}) });
    }
  }

  private phase(runId: string, status: RunStatus, detail: string) {
    this.setRun(runId, { status, phase_detail: detail });
    this.d.bus.emit(runId, null, 'phase', { status, detail });
  }

  private log(runId: string, text: string, level: 'info' | 'warn' | 'error' = 'info', n: number | null = null) {
    this.d.bus.emit(runId, n, 'log', { text, level });
  }

  /** Record a new forecast and queue it. Issue text is fetched from GitHub when an issue number is given. */
  async create(input: NewRun): Promise<string> {
    const source = input.repo.startsWith('local:') ? input.repo : 'github';
    const fullName = source === 'github' ? input.repo.trim() : `local/${slug(input.repo.slice(6).split(/[\\/]/).filter(Boolean).pop() ?? 'repo')}`;
    if (source === 'github' && !/^[\w.-]+\/[\w.-]+$/.test(fullName)) throw new UserError('Repository must look like owner/name.');
    const repo = this.ensureRepo(fullName, source);
    if (source !== 'github' && repo.source !== source) this.d.db.prepare('UPDATE repos SET source = ? WHERE id = ?').run(source, repo.id);
    let title = input.title?.trim() ?? ''; let prompt = input.prompt?.trim() ?? '';
    if (input.issueNumber && source === 'github') {
      const issue = await this.d.github.issue(fullName, input.issueNumber);
      title ||= issue.title; prompt = [issue.body, prompt].filter(Boolean).join('\n\n');
    }
    if (!title && !prompt) throw new UserError('Describe the bug or pick an issue.');
    title ||= prompt.split('\n')[0].slice(0, 90);
    const enabled = this.strategies().filter((s) => s.enabled);
    const chosen = input.strategies?.length ? input.strategies.filter((s) => enabled.some((e) => e.id === s)) : enabled.map((s) => s.id);
    if (!chosen.length) throw new UserError('Turn on at least one strategy.');
    const n = Math.max(1, Math.min(8, input.futures ?? getSetting(this.d.db, 'defaultFutures', 3)));
    const strategies = Array.from({ length: n }, (_, i) => chosen[i % chosen.length]);
    const budget = { ...DEFAULT_BUDGET, ...getSetting<Partial<Budget>>(this.d.db, 'budget', {}), ...input.budget };
    const needed = n * MIN_TURNS + JUDGE_REQUESTS;
    if (budget.maxRequests < needed) throw new UserError(`${n} future${n === 1 ? '' : 's'} need at least ${needed} model requests. Use fewer futures or raise the request budget.`);
    const runId = id('r');
    this.d.db.prepare(`INSERT INTO runs (id, repo_id, issue_number, title, prompt, repro_cmd, status, futures, strategies_json, budget_json, ship_mode, share_token, is_public, model, driver, lanes)
      VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      runId, repo.id, input.issueNumber ?? null, title, prompt, input.reproCmd?.trim() || null, n, JSON.stringify(strategies), JSON.stringify(budget),
      input.shipMode ?? getSetting(this.d.db, 'shipMode', 'ask'), id('s') + id(), getSetting(this.d.db, 'publicShare', true) ? 1 : 0, this.d.model.label, this.d.driver.kind, this.lanes(n));
    this.d.bus.emit(runId, null, 'phase', { status: 'queued', detail: 'Waiting to start' });
    this.queue.push(runId);
    this.pump();
    return runId;
  }

  private pump() {
    while (this.running < this.maxConcurrent && this.queue.length) {
      const runId = this.queue.shift()!;
      this.running++;
      this.execute(runId).finally(() => { this.running--; this.pump(); });
    }
  }

  /** Resolves when the run reaches a resting state. Used by the CLI and tests. */
  waitFor(runId: string, timeoutMs = 600_000): Promise<RunRow> {
    return new Promise((resolve, reject) => {
      const done = () => { const r = this.run(runId); return r && !ACTIVE.includes(r.status) ? r : undefined; };
      const now = done(); if (now) return resolve(now);
      const timer = setTimeout(() => { off(); reject(new Error('Timed out waiting for the forecast')); }, timeoutMs);
      const off = this.d.bus.on(runId, () => { const r = done(); if (r) { clearTimeout(timer); off(); resolve(r); } });
    });
  }

  cancel(runId: string) {
    const r = this.run(runId);
    if (!r || !ACTIVE.includes(r.status)) return false;
    const q = this.queue.indexOf(runId);
    if (q >= 0) { this.queue.splice(q, 1); this.finish(runId, 'cancelled', 'Cancelled before it started'); return true; }
    this.controllers.get(runId)?.abort();
    return true;
  }

  private finish(runId: string, status: RunStatus, detail: string, extra: Partial<RunRow> = {}) {
    this.setRun(runId, { ...extra, status, phase_detail: detail, finished_at: new Date().toISOString() });
    this.d.bus.emit(runId, null, 'phase', { status, detail });
  }

  private addRequests(runId: string, n: number, requests: number) {
    this.d.db.prepare('UPDATE runs SET requests = requests + ? WHERE id = ?').run(requests, runId);
    if (n > 0) this.d.db.prepare('UPDATE futures SET requests = requests + ? WHERE run_id = ? AND n = ?').run(requests, runId, n);
  }

  private addUsage(runId: string, n: number, res: CompleteResponse) {
    const u = res.usage;
    this.addRequests(runId, n, res.requests);
    const served = (this.run(runId)!.served_by ?? '').split(', ').filter(Boolean);
    if (!served.includes(res.servedBy)) this.setRun(runId, { served_by: [...served, res.servedBy].join(', ') });
    const input = u.input + u.cacheRead + u.cacheWrite;
    this.d.db.prepare('UPDATE runs SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, cost_usd = cost_usd + ? WHERE id = ?').run(input, u.output, res.costUsd, runId);
    if (n > 0) this.d.db.prepare('UPDATE futures SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE run_id = ? AND n = ?').run(input, u.output, runId, n);
  }

  private async execute(runId: string) {
    const ac = new AbortController();
    this.controllers.set(runId, ac);
    const signal = ac.signal;
    const started = Date.now();
    this.setRun(runId, { started_at: new Date().toISOString() });
    let letSleep: (() => void) | undefined;
    try {
      const run = this.run(runId)!;
      const repo = this.d.db.prepare('SELECT * FROM repos WHERE id = ?').get(run.repo_id) as unknown as RepoRow;
      const strategies = JSON.parse(run.strategies_json) as string[];
      const budget = JSON.parse(run.budget_json) as Budget;

      if (this.d.driver.kind === 'sprites') letSleep = await keepAwake((m) => this.log(runId, `Could not hold this Sprite awake: ${m}`, 'warn'));
      const pool = new RequestPool(await this.affordableRequests(runId, strategies.length, budget), strategies.length, JUDGE_REQUESTS);

      // 1. Prepare the base computer (cached per commit and setup command).
      const prep = await this.prepare(runId, repo, signal);

      // 2. Reproduce the failure once.
      this.phase(runId, 'reproducing', `Running ${prep.reproCmd}`);
      const base = prep.baseSprite;
      await this.d.driver.exec(base, 'git checkout -q -- . && git clean -fdq', { cwd: REPO_DIR });
      const repro = await this.d.driver.exec(base, prep.reproCmd, { cwd: REPO_DIR, timeoutMs: 600_000, signal });
      const reproOut = clip(`${repro.stdout}${repro.stderr ? `\n${repro.stderr}` : ''}`, 12_000);
      this.log(runId, `$ ${prep.reproCmd} → exit code ${repro.code}`);
      if (repro.code === 0) {
        this.finish(runId, 'failed', 'Could not reproduce', { repro_output: reproOut, error: `Forkcast ran \`${prep.reproCmd}\` and it passed, so there is nothing to fix yet. Add a command that fails because of the bug.` });
        return;
      }
      let suiteOut = reproOut; let suiteExit = repro.code;
      if (prep.testCmd !== prep.reproCmd) {
        const s = await this.d.driver.exec(base, prep.testCmd, { cwd: REPO_DIR, timeoutMs: 600_000, signal });
        suiteOut = `${s.stdout}\n${s.stderr}`; suiteExit = s.code;
      }
      const baseline = parseTestOutput(suiteOut);
      this.setRun(runId, { repro_output: reproOut, test_cmd: prep.testCmd, repro_cmd: prep.reproCmd, baseline_json: JSON.stringify({ ...baseline, exit: suiteExit }) });
      this.d.bus.emit(runId, null, 'reproduced', { exit: repro.code, failing: baseline.failing.slice(0, 20), passed: baseline.passed, failed: baseline.failed });
      await this.d.driver.exec(base, 'git checkout -q -- . && git clean -fdq', { cwd: REPO_DIR });

      // 3. Checkpoint the whole computer. Every future starts from here.
      this.phase(runId, 'forking', 'Checkpointing the reproduced bug');
      const cp = await this.d.driver.checkpoint(base, `forkcast ${runId}`);
      this.setRun(runId, { checkpoint_id: cp });
      this.d.bus.emit(runId, null, 'checkpoint', { sprite: base, id: cp });
      for (let i = 0; i < strategies.length; i++) {
        const n = i + 1; const sprite = `fc-${runId.slice(1, 9)}-f${n}`;
        this.d.db.prepare("INSERT INTO futures (run_id, n, strategy, sprite_name, status) VALUES (?, ?, ?, ?, 'waiting')").run(runId, n, strategies[i], sprite);
      }
      this.d.bus.emit(runId, null, 'futures', { list: strategies.map((s, i) => ({ n: i + 1, strategy: s })) });

      // 4. Race: each future is forked, works, is verified with real commands, and is removed.
      const ctx: ContextPack = { repo: repo.full_name, issueTitle: run.title, issueBody: run.prompt, reproCmd: prep.reproCmd, reproOutput: reproOut, testCmd: prep.testCmd, repoMap: prep.map, docs: prep.docs };
      this.setRun(runId, { context_json: JSON.stringify({ docs: (prep.docs ?? []).map((d) => d.name) }) });
      const { verdicts, outOfQuota } = await this.race({ run: this.run(runId)!, repo, prep, checkpoint: cp, baseline, ctx, budget, pool, signal });

      // 5. Judge.
      this.phase(runId, 'judging', 'Scoring the evidence and reviewing the code');
      const judged = await this.judge(runId, verdicts, signal, !outOfQuota);
      const futures = this.futures(runId);
      const winner = judged.winner;
      const minutes = (Date.now() - started) / 60000;
      const report = this.buildReport(runId, judged.summary, minutes);
      this.setRun(runId, { winner_future_id: winner ?? null, report, patch: winner ? futures.find((f) => f.n === winner)?.diff ?? null : null });
      this.d.bus.emit(runId, null, 'judged', { winner, summary: judged.summary, green: greenCount(this.reportFutures(runId)) });

      // Archive to Box when the repo has a linked folder.
      if (repo.box_folder_id && getSetting(this.d.db, 'boxArchive', true)) {
        try {
          const fileId = await this.d.box.archive(repo.box_folder_id, `forkcast-report-${runId}.md`, `# ${run.title}\n\n${report}`);
          this.log(runId, 'Saved the Forecast report to Box.'); this.d.bus.emit(runId, null, 'box', { fileId });
        } catch (e) { this.log(runId, `Could not save the report to Box: ${(e as Error).message}`, 'warn'); }
      }

      if (!winner) { this.finish(runId, 'ready', 'No future passed every check'); return; }
      this.finish(runId, 'ready', `Future ${winner} won`);
      const fresh = this.run(runId)!;
      if (fresh.ship_mode === 'auto' && repo.source === 'github') await this.ship(runId).catch((e) => this.log(runId, `Automatic pull request failed: ${(e as Error).message}`, 'error'));
    } catch (e) {
      if (e instanceof AbortedError || signal.aborted) {
        this.skipWaiting(runId, 'Cancelled before it started');
        this.finish(runId, 'cancelled', 'Cancelled');
      } else {
        const msg = (e as Error).message ?? String(e);
        this.log(runId, msg, 'error');
        this.skipWaiting(runId, 'The forecast stopped first');
        this.finish(runId, 'failed', e instanceof QuotaError ? 'Model allowance used up' : 'Stopped by an error', { error: msg });
      }
    } finally {
      letSleep?.();
      this.controllers.delete(runId);
    }
  }

  /** Model requests this forecast may use. Stops here, before any Sprite is used, when today's free allowance is too small. */
  private async affordableRequests(runId: string, futures: number, budget: Budget): Promise<number> {
    const a = await this.d.model.allowance?.().catch((e) => { this.log(runId, `Could not read the model's allowance: ${(e as Error).message}`, 'warn'); return undefined; });
    if (!a) return budget.maxRequests;
    const needed = futures * MIN_TURNS + JUDGE_REQUESTS;
    if (a.remaining < needed) throw new QuotaError(`Only ${a.remaining} of today's ${a.limit} free model requests are left, and ${futures} futures need at least ${needed}. The count resets at 00:00 UTC.`);
    this.log(runId, `${a.remaining} of ${a.limit} free model requests left today; this forecast may use up to ${Math.min(a.remaining, budget.maxRequests)}.`);
    return Math.min(a.remaining, budget.maxRequests);
  }

  /** Remove leftovers from earlier forecasts, so the plan's Sprite limit has room for this one. */
  private async reclaim(runId: string, base: string) {
    try {
      const others = (await this.d.driver.list('fc-')).filter((n) => n !== base);
      const strays = others.filter((n) => !n.startsWith('fc-base-'));
      const bases = others.filter((n) => n.startsWith('fc-base-'));
      const room = Math.max(0, this.d.cfg.maxSprites - 2 - this.run(runId)!.lanes);
      for (const name of [...strays, ...bases.slice(room)]) { await this.d.driver.destroy(name); this.log(runId, `Removed ${name} to stay within ${this.d.cfg.maxSprites} Sprites.`); }
    } catch (e) { this.log(runId, `Could not clear old Sprites: ${(e as Error).message}`, 'warn'); }
  }

  private skipWaiting(runId: string, reason: string) {
    for (const f of this.futures(runId)) if (f.status === 'waiting') this.setFuture(runId, f.n, { status: 'skipped', last_action: reason });
  }

  private async race(c: RaceContext): Promise<{ verdicts: Map<number, Verdict>; outOfQuota: boolean }> {
    const runId = c.run.id;
    const todo = this.futures(runId); const total = todo.length;
    const verdicts = new Map<number, Verdict>(); const errors: Error[] = [];
    let outOfQuota = false;
    if (c.run.lanes > 1) this.phase(runId, 'racing', c.run.lanes < total ? `${total} futures, ${c.run.lanes} at a time` : `${total} futures are working`);
    const lane = async () => {
      for (let f = todo.shift(); f && !outOfQuota; f = todo.shift()) {
        throwIfAborted(c.signal);
        if (c.run.lanes === 1) this.phase(runId, 'racing', `Future ${f.n} of ${total} is working`);
        const r = await this.runFuture(f, c);
        if (r.verdict) verdicts.set(f.n, r.verdict);
        if (r.error) errors.push(r.error);
        outOfQuota ||= Boolean(r.outOfQuota);
      }
    };
    // Wait for every lane, even after one stops, so no future is still running when this returns.
    const ended = await Promise.allSettled(Array.from({ length: c.run.lanes }, lane));
    throwIfAborted(c.signal);
    for (const e of ended) if (e.status === 'rejected') throw e.reason;
    if (outOfQuota) this.skipWaiting(runId, "Not run: the model's allowance ran out");
    if (!verdicts.size) throw errors[0] ?? new Error('No future could run.');
    return { verdicts, outOfQuota };
  }

  /** One future from fork to verdict. Its Sprite is always removed before this returns, which frees the lane. */
  private async runFuture(f: FutureRow, c: RaceContext): Promise<FutureOutcome> {
    const runId = c.run.id;
    try {
      this.setFuture(runId, f.n, { status: 'forking', last_action: 'Forking from the checkpoint' });
      await this.d.driver.fork(c.prep.baseSprite, c.checkpoint, f.sprite_name);
      const strategy = this.strategies().find((s) => s.id === f.strategy) ?? DEFAULT_STRATEGIES[0];
      const quota = await this.raceOne(runId, f, strategy, c);
      if (quota && !this.futures(runId).find((x) => x.n === f.n)!.tool_calls) {
        this.setFuture(runId, f.n, { status: 'skipped', last_action: "Not run: the model's allowance ran out" });
        return { error: quota, outOfQuota: true };
      }
      return { verdict: await this.verifyOne(runId, f, c.prep, c.baseline, c.repo.lint_cmd, c.signal), outOfQuota: Boolean(quota) };
    } catch (e) {
      if (e instanceof AbortedError || c.signal.aborted) { this.setFuture(runId, f.n, { status: 'skipped', last_action: 'Cancelled' }); throw new AbortedError(); }
      const error = e as Error;
      this.log(runId, `Future ${f.n} could not run: ${error.message}`, 'error', f.n);
      this.setFuture(runId, f.n, { status: 'failed', last_action: 'Could not run', summary: error.message, finished_at: new Date().toISOString() });
      return { error };
    } finally {
      await this.destroyFuture(runId, f);
    }
  }

  private async prepare(runId: string, repo: RepoRow, signal: AbortSignal) {
    this.phase(runId, 'preparing', `Fetching ${repo.full_name}`);
    let tgz: Uint8Array | null = null; let sha: string;
    let defaultBranch = repo.default_branch ?? 'main';
    if (repo.source.startsWith('local:')) {
      const packed = await packLocal(repo.source.slice(6)); tgz = packed.bytes; sha = packed.sha;
    } else {
      const info = await this.d.github.repo(repo.full_name);
      defaultBranch = info.defaultBranch;
      sha = await this.d.github.headSha(repo.full_name, defaultBranch);
      this.d.db.prepare('UPDATE repos SET default_branch = ?, private = ?, description = ? WHERE id = ?').run(defaultBranch, info.private ? 1 : 0, info.description ?? null, repo.id);
    }
    this.setRun(runId, { commit_sha: sha });
    const key = sha256(repo.full_name, sha, repo.setup_cmd ?? '', this.d.driver.kind);
    const baseSprite = `fc-base-${slug(repo.full_name.replace('/', '-')).slice(0, 30)}`;
    const golden = this.d.db.prepare('SELECT * FROM goldens WHERE cache_key = ? ORDER BY id DESC LIMIT 1').get(key) as { base_sprite: string; toolchain: string; test_cmd: string } | undefined;
    await this.reclaim(runId, baseSprite);
    let toolchain: { kind: string; setupCmd: string | null; testCmd: string | null };
    if (golden && await this.d.driver.exists(golden.base_sprite)) {
      this.log(runId, `Reusing the prepared computer for ${sha.slice(0, 7)} (dependencies already installed).`);
      toolchain = JSON.parse(golden.toolchain);
    } else {
      // Always start from a new computer: an old base holds other code, and its network is already closed.
      this.d.db.prepare('DELETE FROM goldens WHERE base_sprite = ?').run(baseSprite);
      if (await this.d.driver.exists(baseSprite)) await this.d.driver.destroy(baseSprite);
      this.phase(runId, 'preparing', `Creating the Sprite ${baseSprite}`);
      await this.d.driver.create(baseSprite);
      if (!tgz) { this.phase(runId, 'preparing', `Downloading ${repo.full_name}@${sha.slice(0, 7)}`); tgz = await this.d.github.tarball(repo.full_name, sha); }
      throwIfAborted(signal);
      await unpack(this.d.driver, baseSprite, tgz);
      toolchain = await detectToolchain(this.d.driver, baseSprite);
      const setup = repo.setup_cmd ?? toolchain.setupCmd;
      if (setup) {
        this.phase(runId, 'preparing', `Installing: ${setup}`);
        const r = await this.d.driver.exec(baseSprite, setup, { cwd: REPO_DIR, timeoutMs: 600_000, signal });
        if (r.code !== 0) throw new Error(`Setup failed (\`${setup}\`, exit code ${r.code}): ${clip(r.stderr || r.stdout, 1500)}`);
      }
      await this.d.driver.restrictEgress(baseSprite).catch((e) => this.log(runId, `Could not close the network of ${baseSprite}, so futures can reach the internet: ${(e as Error).message}`, 'warn'));
      this.d.db.prepare('INSERT INTO goldens (repo_id, cache_key, commit_sha, base_sprite, checkpoint_id, toolchain, test_cmd) VALUES (?, ?, ?, ?, ?, ?, ?)').run(repo.id, key, sha, baseSprite, '', JSON.stringify(toolchain), toolchain.testCmd ?? '');
    }
    const testCmd = repo.test_cmd ?? toolchain.testCmd;
    const run = this.run(runId)!;
    const reproCmd = run.repro_cmd ?? repo.repro_cmd ?? testCmd;
    if (!testCmd || !reproCmd) throw new UserError(`Forkcast couldn't find a test command for ${repo.full_name}. Set one on the Repositories page.`);
    const map = await repoMap(this.d.driver, baseSprite);
    let docs: { name: string; text: string }[] | undefined;
    if (repo.box_folder_id) {
      try { docs = await this.d.box.context(repo.box_folder_id); this.log(runId, `Read ${docs.length} team document${docs.length === 1 ? '' : 's'} from Box.`); }
      catch (e) { this.log(runId, `Could not read the Box folder: ${(e as Error).message}`, 'warn'); }
    }
    return { baseSprite, testCmd, reproCmd, map, docs, defaultBranch, sha };
  }

  /** The agent loop. Returns the quota error when the model's allowance ran out partway. */
  private async raceOne(runId: string, f: FutureRow, strategy: Strategy, { ctx, budget, pool, signal }: RaceContext): Promise<QuotaError | undefined> {
    const n = f.n; const started = Date.now();
    const share = pool.claim(); let used = 0;
    this.setFuture(runId, n, { status: 'working', started_at: new Date().toISOString(), last_action: 'Reading the issue' });
    const system = [
      { type: 'text' as const, text: sharedContext(ctx), cache_control: { type: 'ephemeral' as const } },
      { type: 'text' as const, text: strategyBlock(strategy) },
    ];
    const messages: Message[] = [{ role: 'user', content: KICKOFF }];
    let calls = 0; let tokens = 0; let summary: string | null = null; let wrote = false; let nudged = false;
    try {
      while (true) {
        throwIfAborted(signal);
        if (calls >= budget.maxToolCalls) { this.log(runId, `Stopped after ${calls} tool calls (budget).`, 'warn', n); break; }
        if (used >= share) { this.log(runId, `Stopped after ${used} model requests (this future's share).`, 'warn', n); break; }
        if (tokens >= budget.maxTokens) { this.log(runId, 'Stopped at the token budget.', 'warn', n); break; }
        if (Date.now() - started > budget.maxMinutes * 60_000) { this.log(runId, 'Stopped at the time budget.', 'warn', n); break; }
        const res = await this.d.model.complete({ system, messages, tools: TOOL_SPECS, maxTokens: 8000, temperature: strategy.temperature, signal, hint: { strategy: strategy.id, purpose: 'agent' } });
        used += res.requests;
        tokens += res.usage.input + res.usage.output + res.usage.cacheRead + res.usage.cacheWrite;
        this.addUsage(runId, n, res);
        messages.push({ role: 'assistant', content: res.content });
        const thought = res.content.find((b): b is Extract<Block, { type: 'text' }> => b.type === 'text');
        if (thought?.text.trim()) this.d.bus.emit(runId, n, 'thought', { text: thought.text.trim().slice(0, 400) });
        const uses = res.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
        if (!uses.length) {
          summary = thought?.text.trim().slice(0, 600) ?? null;
          if (wrote || nudged) break;
          nudged = true;
          messages.push({ role: 'user', content: USE_TOOLS });
          continue;
        }
        const results: Block[] = [];
        let finished = false;
        for (const u of uses) {
          calls++;
          if (u.badInput !== undefined) { results.push({ type: 'tool_result', tool_use_id: u.id, content: `The arguments for ${u.name} were not valid JSON, so nothing ran. Send them again as one JSON object.`, is_error: true }); continue; }
          const out = await runTool(this.d.driver, f.sprite_name, u.name, u.input, signal);
          this.setFuture(runId, n, { last_action: out.action, tool_calls: calls });
          this.d.bus.emit(runId, n, 'action', { tool: u.name, action: out.action, error: out.isError, ...(u.name === 'run' ? { output: clip(out.output, 2000) } : {}) });
          results.push({ type: 'tool_result', tool_use_id: u.id, content: out.output, ...(out.isError ? { is_error: true } : {}) });
          wrote ||= Boolean(out.wrote);
          if (out.done !== undefined) { summary = out.done; finished = true; }
        }
        if (finished) break;
        const left = share - used;
        if (left > 0 && left <= 3) results.push({ type: 'text', text: turnsLeft(left) });
        messages.push({ role: 'user', content: results });
      }
      this.setFuture(runId, n, { status: 'verifying', summary, last_action: 'Finished; waiting for verification', finished_at: new Date().toISOString() });
    } catch (e) {
      if (e instanceof AbortedError || signal.aborted) throw new AbortedError();
      const failed = (e as { requests?: number }).requests ?? 0;
      used += failed; this.addRequests(runId, n, failed);
      this.log(runId, `Future ${n} stopped: ${(e as Error).message}`, 'error', n);
      this.setFuture(runId, n, { status: 'verifying', summary: summary ?? `Stopped early: ${(e as Error).message}`, last_action: 'Stopped by an error', finished_at: new Date().toISOString() });
      if (e instanceof QuotaError) return e;
    } finally { pool.giveBack(share - used); }
    return undefined;
  }

  private async verifyOne(runId: string, f: FutureRow, prep: { testCmd: string; reproCmd: string }, baseline: ReturnType<typeof parseTestOutput>, lintCmd: string | null, signal: AbortSignal): Promise<Verdict> {
    const n = f.n; const sp = f.sprite_name;
    this.setFuture(runId, n, { status: 'verifying', last_action: 'Running the full test suite' });
    const diffR = await this.d.driver.exec(sp, 'git add -A && git diff --cached --no-color -U3', { cwd: REPO_DIR, signal });
    const diff = diffR.stdout;
    const files = await this.changedFiles(sp);
    const suite = await this.d.driver.exec(sp, prep.testCmd, { cwd: REPO_DIR, timeoutMs: 600_000, signal });
    const suiteOut = `${suite.stdout}${suite.stderr ? `\n${suite.stderr}` : ''}`;
    this.setFuture(runId, n, { last_action: 'Running the reproduction' }, true);
    const repro = prep.reproCmd === prep.testCmd ? suite : await this.d.driver.exec(sp, prep.reproCmd, { cwd: REPO_DIR, timeoutMs: 600_000, signal });
    let lintExit: number | null = null;
    if (lintCmd) lintExit = (await this.d.driver.exec(sp, lintCmd, { cwd: REPO_DIR, timeoutMs: 300_000, signal })).code;
    const base = JSON.parse(this.run(runId)!.baseline_json ?? '{}') as { passed: number | null; failed: number | null };
    const v = judgeEvidence({ reproExit: repro.code, suiteExit: suite.code, suiteOutput: suiteOut, lintExit, diff, baselineFailing: baseline.failing, baselinePassed: base.passed, baselineFailed: base.failed });
    const ok = !v.cheats.length && !v.emptyDiff && v.reproOk && v.noNewFailures;
    this.setFuture(runId, n, {
      status: v.cheats.length ? 'disqualified' : ok ? 'passed' : 'failed',
      diff, files_json: files, test_output: clip(suiteOut, 20_000), repro_ok: v.reproOk ? 1 : 0, tests_ok: v.noNewFailures ? 1 : 0, lint_ok: v.lintOk === null ? null : v.lintOk ? 1 : 0,
      tests_passed: v.testsPassed, tests_failed: v.testsFailed, files_changed: v.filesChanged, insertions: v.insertions, deletions: v.deletions,
      disqualified: v.cheats.join('; ') || null, last_action: v.cheats.length ? 'Disqualified' : v.emptyDiff ? 'Made no change' : ok ? 'Passed every check' : 'Failed verification',
    });
    return v;
  }

  private async judge(runId: string, verdicts: Map<number, Verdict>, signal: AbortSignal, review = true): Promise<{ winner: number | null; summary: string }> {
    const futures = this.futures(runId).filter((f) => verdicts.has(f.n));
    const all = this.strategies();
    const candidates = futures.filter((f) => { const v = verdicts.get(f.n)!; return !v.cheats.length && !v.emptyDiff; });
    let reviews = new Map<number, ModelReview>(); let summary = '';
    if (!review) this.log(runId, "The model's allowance ran out, so the ranking uses the test evidence only.", 'warn');
    if (review && candidates.length) {
      const body = candidates.map((f) => {
        const v = verdicts.get(f.n)!;
        return `## Future ${f.n} (${f.strategy})\nStrategy: ${all.find((s) => s.id === f.strategy)?.name ?? f.strategy}\nEvidence: reproduction ${v.reproOk ? 'passes' : 'still fails'}; ${v.noNewFailures ? 'no new test failures' : `new failures: ${v.newFailures.join(', ')}`}; whole suite ${v.suiteGreen ? 'green' : 'not green'}; +${v.insertions} −${v.deletions} lines.\nAgent's summary (a claim): ${f.summary ?? '(none)'}\n\n\`\`\`diff\n${clip(f.diff ?? '', 6000)}\n\`\`\``;
      }).join('\n\n');
      const run = this.run(runId)!;
      const ask = async () => {
        const res = await this.d.model.complete({ system: [{ type: 'text', text: JUDGE_SYSTEM }], messages: [{ role: 'user', content: `Bug: ${run.title}\n${clip(run.prompt, 3000)}\n\n${body}` }], maxTokens: 2000, temperature: 0, signal, hint: { purpose: 'judge' } });
        this.addUsage(runId, 0, res);
        const text = res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('');
        const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { candidates: (ModelReview & { future: number })[]; summary: string };
        return json;
      };
      try {
        let j; try { j = await ask(); } catch (e) { if (signal.aborted || e instanceof QuotaError || e instanceof HttpError) throw e; j = await ask(); }
        reviews = new Map(j.candidates.map((c) => [Number(c.future), c]));
        summary = j.summary ?? '';
      } catch (e) {
        if (signal.aborted) throw new AbortedError();
        this.addRequests(runId, 0, (e as { requests?: number }).requests ?? 0);
        this.log(runId, `The code review step failed, so the ranking uses the test evidence only: ${(e as Error).message}`, 'warn');
      }
    }
    const scored = futures.map((f) => ({ f, s: score(verdicts.get(f.n)!, reviews.get(f.n)) }));
    const ranked = [...scored].sort((a, b) => Number(b.s.eligible) - Number(a.s.eligible) || b.s.total - a.s.total || a.f.n - b.f.n);
    ranked.forEach(({ f, s }, i) => this.setFuture(runId, f.n, { score_det: s.det, score_model: s.model, score_total: s.total, reasons_json: JSON.stringify(s.reasons), rank: i + 1 }));
    const top = ranked.find((r) => r.s.eligible);
    if (top) this.setFuture(runId, top.f.n, { status: 'winner' });
    if (!summary) summary = top ? `Future ${top.f.n} passed every check with the best score.` : 'No future passed every check.';
    return { winner: top?.f.n ?? null, summary };
  }

  reportFutures(runId: string): ReportFuture[] {
    const names = new Map(this.strategies().map((s) => [s.id, s.name]));
    return this.futures(runId).map((f) => ({
      n: f.n, strategy: f.strategy, strategyName: names.get(f.strategy) ?? f.strategy, status: f.status,
      reproOk: f.repro_ok === null ? null : Boolean(f.repro_ok), testsOk: f.tests_ok === null ? null : Boolean(f.tests_ok),
      testsPassed: f.tests_passed, testsFailed: f.tests_failed, insertions: f.insertions, deletions: f.deletions,
      scoreTotal: f.score_total, disqualified: f.disqualified, summary: f.summary, diff: f.diff, reasons: JSON.parse(f.reasons_json ?? '[]'), rank: f.rank,
    }));
  }

  shareUrl(run: RunRow) { return this.d.cfg.publicUrl && run.is_public ? `${this.d.cfg.publicUrl}/s/${run.share_token}` : undefined; }

  private buildReport(runId: string, judgeSummary: string, minutes: number) {
    const run = this.run(runId)!;
    const repo = this.d.db.prepare('SELECT full_name FROM repos WHERE id = ?').get(run.repo_id) as { full_name: string };
    const fs = this.reportFutures(runId);
    const winner = fs.find((f) => f.status === 'winner');
    const winnerRow = this.futures(runId).find((f) => f.n === winner?.n);
    return forecastReport({
      id: run.id, title: run.title, repo: repo.full_name, issueNumber: run.issue_number, reproCmd: run.repro_cmd ?? '', testCmd: run.test_cmd ?? '', reproOutput: run.repro_output ?? '',
      judgeSummary, model: this.d.model.simulated ? 'a simulated model' : run.served_by ?? this.d.model.label, lanes: run.lanes, onSprites: run.driver === 'sprites', shareUrl: this.shareUrl(run), winnerTestOutput: winnerRow?.test_output?.slice(-4000), minutes,
    }, fs, winner?.n ?? null);
  }

  /** Open a pull request with the winning future's change. Never merges, never pushes to the default branch. */
  async ship(runId: string): Promise<string | null> {
    const run = this.run(runId);
    if (!run) throw new UserError('Forecast not found.');
    if (run.pr_url) return run.pr_url;
    if (run.status !== 'ready') throw new UserError('This forecast has no winner ready to ship.');
    const winner = this.futures(runId).find((f) => f.n === run.winner_future_id);
    if (!winner) throw new UserError('This forecast has no winner.');
    const repo = this.d.db.prepare('SELECT * FROM repos WHERE id = ?').get(run.repo_id) as unknown as RepoRow;
    if (!repo.source.startsWith('github')) throw new UserError('This repository is local, so there is no pull request to open. Download the patch instead.');
    this.phase(runId, 'shipping', 'Opening the pull request');
    try {
      const files = keptFiles(winner);
      const all = this.reportFutures(runId);
      const green = greenCount(all); const ran = all.filter((f) => f.status !== 'skipped').length;
      const title = `Fix: ${run.title.replace(/^fix:\s*/i, '')} (Forkcast, ${green} of ${ran} futures passed)`;
      const branch = `forkcast/${run.issue_number ? `issue-${run.issue_number}` : run.id}`;
      const url = await this.d.github.openPullRequest({
        fullName: repo.full_name, base: repo.default_branch ?? 'main', baseSha: run.commit_sha!, branch, title, body: run.report ?? '', files,
        draft: run.ship_mode === 'auto', commitMessage: `${title}\n\n${winner.summary ?? ''}\n\nOpened by Forkcast, the best of ${ran} attempts made on Fly.io Sprites.`,
      });
      this.setRun(runId, { pr_url: url });
      if (run.issue_number && getSetting(this.d.db, 'commentOnIssue', true)) {
        await this.d.github.comment(repo.full_name, run.issue_number, `🔮 Forkcast tried ${ran} fixes for this issue; ${green} passed. The winner is in ${url}.${this.shareUrl(run) ? ` [Replay the forecast](${this.shareUrl(run)}).` : ''}`).catch((e) => this.log(runId, `Could not comment on the issue: ${(e as Error).message}`, 'warn'));
      }
      this.finish(runId, 'shipped', 'Pull request opened');
      this.d.bus.emit(runId, null, 'shipped', { url });
      return url;
    } catch (e) {
      this.finish(runId, 'ready', 'Pull request failed');
      throw e;
    }
  }

  /** The files a future changed, as JSON, read before its Sprite is removed. Null when there is nothing to keep or too much. */
  private async changedFiles(sprite: string): Promise<string | null> {
    const st = await this.d.driver.exec(sprite, 'git add -A && git diff --cached --name-status --no-renames', { cwd: REPO_DIR });
    const out: ChangedFile[] = [];
    for (const line of st.stdout.split('\n').filter(Boolean)) {
      const [code, p] = line.split('\t');
      const status = code.startsWith('D') ? 'D' : code.startsWith('A') ? 'A' : 'M';
      out.push({ path: p, status, content: status === 'D' ? undefined : await this.d.driver.readFile(sprite, `${REPO_DIR}/${p}`) });
      if (out.reduce((a, x) => a + (x.content?.length ?? 0), 0) > MAX_KEPT_FILES) return null;
    }
    return out.length ? JSON.stringify(out) : null;
  }

  private async destroyFuture(runId: string, f: FutureRow) {
    try {
      await this.d.driver.destroy(f.sprite_name);
      this.d.db.prepare('UPDATE futures SET destroyed = 1 WHERE id = ?').run(f.id);
    } catch (e) { this.log(runId, `Could not remove ${f.sprite_name}: ${(e as Error).message}`, 'warn', f.n); }
  }

  /** On start-up: mark runs that were active when the server stopped, and remove stray futures. */
  async recover() {
    const stale = this.d.db.prepare(`SELECT id FROM runs WHERE status IN (${ACTIVE.map(() => '?').join(',')})`).all(...ACTIVE) as { id: string }[];
    for (const r of stale) { this.skipWaiting(r.id, 'The forecast stopped first'); this.finish(r.id, 'failed', 'Interrupted', { error: 'Forkcast restarted while this forecast was running. Run it again.' }); }
    const left = this.d.db.prepare("SELECT * FROM futures WHERE destroyed = 0 AND status != 'skipped'").all() as unknown as FutureRow[];
    for (const f of left) await this.destroyFuture(f.run_id, f);
  }
}

function keptFiles(f: FutureRow): ChangedFile[] {
  if (!f.files_json) throw new UserError(f.diff ? 'This change is too large to open as a pull request from here. Download the patch instead.' : 'The winning future has no changes to ship.');
  return JSON.parse(f.files_json) as ChangedFile[];
}

export class UserError extends Error {
  constructor(msg: string) { super(msg); this.name = 'UserError'; }
}
