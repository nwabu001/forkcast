import type { Config } from './config.ts';
import type { DB } from './db.ts';
import { getSetting } from './db.ts';
import type { Bus } from './bus.ts';
import type { SpriteDriver } from './sprites/driver.ts';
import { FORK_EGRESS, REPO_DIR } from './sprites/driver.ts';
import type { ModelClient, Message, Block } from './model/types.ts';
import { estimateCost } from './model/types.ts';
import type { GitHub, ChangedFile } from './integrations/github.ts';
import type { Box } from './integrations/box.ts';
import { TOOL_SPECS, runTool } from './agent/tools.ts';
import { KICKOFF, JUDGE_SYSTEM, sharedContext, strategyBlock, type ContextPack } from './agent/prompts.ts';
import { DEFAULT_STRATEGIES, type Strategy } from './agent/strategies.ts';
import { detectToolchain, packLocal, repoMap, unpack } from './pipeline/prepare.ts';
import { judgeEvidence, parseTestOutput, score, type ModelReview, type Verdict } from './pipeline/evidence.ts';
import { forecastReport, greenCount, type ReportFuture } from './pipeline/report.ts';
import { AbortedError, clip, id, sha256, slug, throwIfAborted } from './util.ts';

export type RunStatus = 'queued' | 'preparing' | 'reproducing' | 'forking' | 'racing' | 'verifying' | 'judging' | 'ready' | 'shipping' | 'shipped' | 'failed' | 'cancelled';
export const ACTIVE: RunStatus[] = ['queued', 'preparing', 'reproducing', 'forking', 'racing', 'verifying', 'judging', 'shipping'];

export interface Budget { maxToolCalls: number; maxTokens: number; maxMinutes: number }
export const DEFAULT_BUDGET: Budget = { maxToolCalls: 30, maxTokens: 400_000, maxMinutes: 10 };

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
export interface RunRow { id: string; repo_id: number; issue_number: number | null; title: string; prompt: string; repro_cmd: string | null; status: RunStatus; phase_detail: string | null; futures: number; strategies_json: string; budget_json: string; ship_mode: string; commit_sha: string | null; base_sprite: string | null; checkpoint_id: string | null; repro_output: string | null; baseline_json: string | null; test_cmd: string | null; context_json: string | null; winner_future_id: number | null; pr_url: string | null; patch: string | null; report: string | null; error: string | null; tokens_in: number; tokens_out: number; cost_usd: number; share_token: string; is_public: number; model: string | null; driver: string | null; created_at: string; started_at: string | null; finished_at: string | null; notes_json: string | null }
export interface FutureRow { id: number; run_id: string; n: number; strategy: string; sprite_name: string; status: string; last_action: string | null; summary: string | null; tokens_in: number; tokens_out: number; tool_calls: number; tests_passed: number | null; tests_failed: number | null; repro_ok: number | null; tests_ok: number | null; lint_ok: number | null; files_changed: number | null; insertions: number | null; deletions: number | null; diff: string | null; test_output: string | null; destroyed: number; disqualified: string | null; score_det: number | null; score_model: number | null; score_total: number | null; reasons_json: string | null; rank: number | null; started_at: string | null; finished_at: string | null }

interface Deps { cfg: Config; db: DB; bus: Bus; driver: SpriteDriver; model: ModelClient; github: GitHub; box: Box }

/** Runs forecasts: reproduce once → checkpoint → fork N futures → race → verify → judge → ship. */
export class Engine {
  private d: Deps;
  private controllers = new Map<string, AbortController>();
  private queue: string[] = [];
  private running = 0;
  maxConcurrent = 1;
  winnerKeepMs = 60 * 60 * 1000;

  constructor(d: Deps) { this.d = d; }

  get model() { return this.d.model; }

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
      const { diff, test_output, ...rest } = fields;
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
    const fullName = source === 'github' ? input.repo.trim() : `local/${slug(input.repo.slice(6).split('/').filter(Boolean).pop() ?? 'repo')}`;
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
    const n = Math.max(1, Math.min(8, input.futures ?? getSetting(this.d.db, 'defaultFutures', 5)));
    const strategies = Array.from({ length: n }, (_, i) => chosen[i % chosen.length]);
    const budget = { ...DEFAULT_BUDGET, ...getSetting<Partial<Budget>>(this.d.db, 'budget', {}), ...input.budget };
    const runId = id('r');
    this.d.db.prepare(`INSERT INTO runs (id, repo_id, issue_number, title, prompt, repro_cmd, status, futures, strategies_json, budget_json, ship_mode, share_token, is_public, model, driver)
      VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      runId, repo.id, input.issueNumber ?? null, title, prompt, input.reproCmd?.trim() || null, n, JSON.stringify(strategies), JSON.stringify(budget),
      input.shipMode ?? getSetting(this.d.db, 'shipMode', 'ask'), id('s') + id(), getSetting(this.d.db, 'publicShare', true) ? 1 : 0, this.d.model.label, this.d.driver.kind);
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

  private addUsage(runId: string, n: number, u: { input: number; output: number; cacheRead: number; cacheWrite: number }) {
    const cost = estimateCost(this.d.cfg.modelId, u);
    const input = u.input + u.cacheRead + u.cacheWrite;
    this.d.db.prepare('UPDATE runs SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, cost_usd = cost_usd + ? WHERE id = ?').run(input, u.output, this.d.model.simulated ? 0 : cost, runId);
    if (n > 0) this.d.db.prepare('UPDATE futures SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE run_id = ? AND n = ?').run(input, u.output, runId, n);
  }

  private async execute(runId: string) {
    const ac = new AbortController();
    this.controllers.set(runId, ac);
    const signal = ac.signal;
    const started = Date.now();
    this.setRun(runId, { started_at: new Date().toISOString() });
    try {
      const run = this.run(runId)!;
      const repo = this.d.db.prepare('SELECT * FROM repos WHERE id = ?').get(run.repo_id) as unknown as RepoRow;
      const strategies = JSON.parse(run.strategies_json) as string[];
      const budget = JSON.parse(run.budget_json) as Budget;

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

      // 3. Checkpoint the whole computer, then fork it into N futures.
      this.phase(runId, 'forking', 'Checkpointing the reproduced bug');
      const cp = await this.d.driver.checkpoint(base, `forkcast ${runId}`);
      this.setRun(runId, { checkpoint_id: cp });
      this.d.bus.emit(runId, null, 'checkpoint', { sprite: base, id: cp });
      for (let i = 0; i < strategies.length; i++) {
        const n = i + 1; const sprite = `fc-${runId.slice(1, 9)}-f${n}`;
        this.d.db.prepare("INSERT INTO futures (run_id, n, strategy, sprite_name, status) VALUES (?, ?, ?, ?, 'forking')").run(runId, n, strategies[i], sprite);
      }
      this.d.bus.emit(runId, null, 'futures', { list: strategies.map((s, i) => ({ n: i + 1, strategy: s })) });
      this.phase(runId, 'forking', `Forking ${strategies.length} futures from ${cp}`);
      for (const f of this.futures(runId)) {
        throwIfAborted(signal);
        await this.d.driver.fork(base, cp, f.sprite_name);
        await this.d.driver.restrictEgress(f.sprite_name, FORK_EGRESS).catch((e) => this.log(runId, `Could not restrict network for ${f.sprite_name}: ${(e as Error).message}`, 'warn', f.n));
        this.setFuture(runId, f.n, { status: 'ready' });
      }

      // 4. Race.
      const ctx: ContextPack = { repo: repo.full_name, issueTitle: run.title, issueBody: run.prompt, reproCmd: prep.reproCmd, reproOutput: reproOut, testCmd: prep.testCmd, repoMap: prep.map, docs: prep.docs };
      this.setRun(runId, { context_json: JSON.stringify({ docs: (prep.docs ?? []).map((d) => d.name) }) });
      this.phase(runId, 'racing', `${strategies.length} futures are working`);
      const all = this.strategies();
      await Promise.all(this.futures(runId).map((f) => this.raceOne(runId, f, all.find((s) => s.id === f.strategy) ?? DEFAULT_STRATEGIES[0], ctx, budget, signal)));
      throwIfAborted(signal);

      // 5. Verify every future with real commands.
      this.phase(runId, 'verifying', 'Running the tests in every future');
      const verdicts = new Map<number, Verdict>();
      await Promise.all(this.futures(runId).map(async (f) => {
        const v = await this.verifyOne(runId, f, prep, baseline, repo.lint_cmd, signal);
        verdicts.set(f.n, v);
      }));
      throwIfAborted(signal);

      // 6. Judge.
      this.phase(runId, 'judging', 'Scoring the evidence and reviewing the code');
      const judged = await this.judge(runId, verdicts, signal);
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

      // 7. Clean up losing futures right away; keep the winner for an hour for inspection.
      for (const f of futures) if (f.n !== winner) void this.destroyFuture(runId, f);
      const w = futures.find((f) => f.n === winner);
      if (w) setTimeout(() => void this.destroyFuture(runId, w), this.winnerKeepMs).unref();

      if (!winner) { this.finish(runId, 'ready', 'No future passed every check'); return; }
      this.finish(runId, 'ready', `Future ${winner} won`);
      const fresh = this.run(runId)!;
      if (fresh.ship_mode === 'auto' && repo.source === 'github') await this.ship(runId).catch((e) => this.log(runId, `Automatic pull request failed: ${(e as Error).message}`, 'error'));
    } catch (e) {
      if (e instanceof AbortedError || signal.aborted) {
        for (const f of this.futures(runId)) void this.destroyFuture(runId, f);
        this.finish(runId, 'cancelled', 'Cancelled');
      } else {
        const msg = (e as Error).message ?? String(e);
        this.log(runId, msg, 'error');
        this.finish(runId, 'failed', 'Stopped by an error', { error: msg });
        for (const f of this.futures(runId)) void this.destroyFuture(runId, f);
      }
    } finally {
      this.controllers.delete(runId);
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
    let toolchain: { kind: string; setupCmd: string | null; testCmd: string | null };
    if (golden && await this.d.driver.exists(golden.base_sprite)) {
      this.log(runId, `Reusing the prepared computer for ${sha.slice(0, 7)} (dependencies already installed).`);
      toolchain = JSON.parse(golden.toolchain);
    } else {
      if (!(await this.d.driver.exists(baseSprite))) {
        this.phase(runId, 'preparing', `Creating the Sprite ${baseSprite}`);
        await this.d.driver.create(baseSprite);
      }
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

  private async raceOne(runId: string, f: FutureRow, strategy: Strategy, ctx: ContextPack, budget: Budget, signal: AbortSignal) {
    const n = f.n; const started = Date.now();
    this.setFuture(runId, n, { status: 'working', started_at: new Date().toISOString(), last_action: 'Reading the issue' });
    const system = [
      { type: 'text' as const, text: sharedContext(ctx), cache_control: { type: 'ephemeral' as const } },
      { type: 'text' as const, text: strategyBlock(strategy) },
    ];
    const messages: Message[] = [{ role: 'user', content: KICKOFF }];
    let calls = 0; let tokens = 0; let summary: string | null = null;
    try {
      while (true) {
        throwIfAborted(signal);
        if (calls >= budget.maxToolCalls) { this.log(runId, `Stopped after ${calls} tool calls (budget).`, 'warn', n); break; }
        if (tokens >= budget.maxTokens) { this.log(runId, 'Stopped at the token budget.', 'warn', n); break; }
        if (Date.now() - started > budget.maxMinutes * 60_000) { this.log(runId, 'Stopped at the time budget.', 'warn', n); break; }
        const res = await this.d.model.complete({ system, messages, tools: TOOL_SPECS, maxTokens: 8000, temperature: strategy.temperature, signal, hint: { strategy: strategy.id, purpose: 'agent' } });
        tokens += res.usage.input + res.usage.output + res.usage.cacheRead + res.usage.cacheWrite;
        this.addUsage(runId, n, res.usage);
        messages.push({ role: 'assistant', content: res.content });
        const thought = res.content.find((b): b is Extract<Block, { type: 'text' }> => b.type === 'text');
        if (thought?.text.trim()) this.d.bus.emit(runId, n, 'thought', { text: thought.text.trim().slice(0, 400) });
        const uses = res.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
        if (!uses.length) { summary = thought?.text.trim().slice(0, 600) ?? null; break; }
        const results: Block[] = [];
        let finished = false;
        for (const u of uses) {
          calls++;
          const out = await runTool(this.d.driver, f.sprite_name, u.name, u.input, signal);
          this.setFuture(runId, n, { last_action: out.action, tool_calls: calls });
          this.d.bus.emit(runId, n, 'action', { tool: u.name, action: out.action, error: out.isError, ...(u.name === 'run' ? { output: clip(out.output, 2000) } : {}) });
          results.push({ type: 'tool_result', tool_use_id: u.id, content: out.output, ...(out.isError ? { is_error: true } : {}) });
          if (out.done !== undefined) { summary = out.done; finished = true; }
        }
        messages.push({ role: 'user', content: results });
        if (finished) break;
      }
      this.setFuture(runId, n, { status: 'verifying', summary, last_action: 'Finished; waiting for verification', finished_at: new Date().toISOString() });
    } catch (e) {
      if (e instanceof AbortedError || signal.aborted) throw new AbortedError();
      this.log(runId, `Future ${n} stopped: ${(e as Error).message}`, 'error', n);
      this.setFuture(runId, n, { status: 'verifying', summary: summary ?? `Stopped early: ${(e as Error).message}`, last_action: 'Stopped by an error', finished_at: new Date().toISOString() });
    }
  }

  private async verifyOne(runId: string, f: FutureRow, prep: { testCmd: string; reproCmd: string }, baseline: ReturnType<typeof parseTestOutput>, lintCmd: string | null, signal: AbortSignal): Promise<Verdict> {
    const n = f.n; const sp = f.sprite_name;
    this.setFuture(runId, n, { status: 'verifying', last_action: 'Running the full test suite' });
    const diffR = await this.d.driver.exec(sp, 'git add -A && git diff --cached --no-color -U3', { cwd: REPO_DIR, signal });
    const diff = diffR.stdout;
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
      diff, test_output: clip(suiteOut, 20_000), repro_ok: v.reproOk ? 1 : 0, tests_ok: v.noNewFailures ? 1 : 0, lint_ok: v.lintOk === null ? null : v.lintOk ? 1 : 0,
      tests_passed: v.testsPassed, tests_failed: v.testsFailed, files_changed: v.filesChanged, insertions: v.insertions, deletions: v.deletions,
      disqualified: v.cheats.join('; ') || null, last_action: v.cheats.length ? 'Disqualified' : v.emptyDiff ? 'Made no change' : ok ? 'Passed every check' : 'Failed verification',
    });
    return v;
  }

  private async judge(runId: string, verdicts: Map<number, Verdict>, signal: AbortSignal): Promise<{ winner: number | null; summary: string }> {
    const futures = this.futures(runId);
    const all = this.strategies();
    const candidates = futures.filter((f) => { const v = verdicts.get(f.n)!; return !v.cheats.length && !v.emptyDiff; });
    let reviews = new Map<number, ModelReview>(); let summary = '';
    if (candidates.length) {
      const body = candidates.map((f) => {
        const v = verdicts.get(f.n)!;
        return `## Future ${f.n} (${f.strategy})\nStrategy: ${all.find((s) => s.id === f.strategy)?.name ?? f.strategy}\nEvidence: reproduction ${v.reproOk ? 'passes' : 'still fails'}; ${v.noNewFailures ? 'no new test failures' : `new failures: ${v.newFailures.join(', ')}`}; whole suite ${v.suiteGreen ? 'green' : 'not green'}; +${v.insertions} −${v.deletions} lines.\nAgent's summary (a claim): ${f.summary ?? '(none)'}\n\n\`\`\`diff\n${clip(f.diff ?? '', 6000)}\n\`\`\``;
      }).join('\n\n');
      const run = this.run(runId)!;
      const ask = async () => {
        const res = await this.d.model.complete({ system: [{ type: 'text', text: JUDGE_SYSTEM }], messages: [{ role: 'user', content: `Bug: ${run.title}\n${clip(run.prompt, 3000)}\n\n${body}` }], maxTokens: 2000, temperature: 0, signal, hint: { purpose: 'judge' } });
        this.addUsage(runId, 0, res.usage);
        const text = res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('');
        const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { candidates: (ModelReview & { future: number })[]; summary: string };
        return json;
      };
      try {
        let j; try { j = await ask(); } catch (e) { if (signal.aborted) throw e; j = await ask(); }
        reviews = new Map(j.candidates.map((c) => [Number(c.future), c]));
        summary = j.summary ?? '';
      } catch (e) {
        if (signal.aborted) throw new AbortedError();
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
      judgeSummary, model: this.d.model.simulated ? 'a simulated model' : this.d.cfg.modelId, shareUrl: this.shareUrl(run), winnerTestOutput: winnerRow?.test_output?.slice(-4000), minutes,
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
      const files = await this.changedFiles(winner);
      const green = greenCount(this.reportFutures(runId));
      const title = `Fix: ${run.title.replace(/^fix:\s*/i, '')} (Forkcast, ${green} of ${run.futures} futures passed)`;
      const branch = `forkcast/${run.issue_number ? `issue-${run.issue_number}` : run.id}`;
      const url = await this.d.github.openPullRequest({
        fullName: repo.full_name, base: repo.default_branch ?? 'main', baseSha: run.commit_sha!, branch, title, body: run.report ?? '', files,
        draft: run.ship_mode === 'auto', commitMessage: `${title}\n\n${winner.summary ?? ''}\n\nOpened by Forkcast after ${run.futures} parallel attempts on Fly.io Sprites.`,
      });
      this.setRun(runId, { pr_url: url });
      if (run.issue_number && getSetting(this.d.db, 'commentOnIssue', true)) {
        await this.d.github.comment(repo.full_name, run.issue_number, `🔮 Forkcast raced ${run.futures} fixes for this issue; ${green} passed. The winner is in ${url}.${this.shareUrl(run) ? ` [Replay the forecast](${this.shareUrl(run)}).` : ''}`).catch((e) => this.log(runId, `Could not comment on the issue: ${(e as Error).message}`, 'warn'));
      }
      this.finish(runId, 'shipped', 'Pull request opened');
      this.d.bus.emit(runId, null, 'shipped', { url });
      return url;
    } catch (e) {
      this.finish(runId, 'ready', 'Pull request failed');
      throw e;
    }
  }

  private async changedFiles(f: FutureRow): Promise<ChangedFile[]> {
    if (f.destroyed) {
      throw new UserError('The winning future was cleaned up, so its files are gone. Run the forecast again to ship it.');
    }
    const st = await this.d.driver.exec(f.sprite_name, 'git add -A && git diff --cached --name-status --no-renames', { cwd: REPO_DIR });
    const out: ChangedFile[] = [];
    for (const line of st.stdout.split('\n').filter(Boolean)) {
      const [code, p] = line.split('\t');
      const status = code.startsWith('D') ? 'D' : code.startsWith('A') ? 'A' : 'M';
      out.push({ path: p, status, content: status === 'D' ? undefined : await this.d.driver.readFile(f.sprite_name, `${REPO_DIR}/${p}`) });
    }
    if (!out.length) throw new UserError('The winning future has no changes to ship.');
    return out;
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
    for (const r of stale) this.finish(r.id, 'failed', 'Interrupted', { error: 'Forkcast restarted while this forecast was running. Run it again.' });
    const left = this.d.db.prepare('SELECT f.* FROM futures f JOIN runs r ON r.id = f.run_id WHERE f.destroyed = 0 AND r.status NOT IN (\'ready\') ').all() as unknown as FutureRow[];
    const oldWinners = this.d.db.prepare("SELECT f.* FROM futures f JOIN runs r ON r.id = f.run_id WHERE f.destroyed = 0 AND r.status = 'ready' AND r.finished_at < datetime('now', '-1 hour')").all() as unknown as FutureRow[];
    for (const f of [...left, ...oldWinners]) await this.destroyFuture(f.run_id, f);
  }
}

export class UserError extends Error {
  constructor(msg: string) { super(msg); this.name = 'UserError'; }
}
