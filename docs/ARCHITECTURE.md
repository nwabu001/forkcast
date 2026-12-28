# Forkcast: architecture

> **As built, Dec 28.** The plan below still holds, with these differences:
> - **Lanes.** Futures run in `max(1, FORKCAST_MAX_SPRITES − 2)` lanes. The default of 3 Sprites, Fly's Free plan, gives one lane: fork → work → verify → save the diff and changed files → remove the Sprite → next. `Engine.race` and `Engine.runFuture`.
> - **The winner's Sprite isn't kept.** Changed files are saved in SQLite at verification, so a pull request can be opened any time later.
> - **Model.** `server/model/openrouter.ts` (default, free models), `gemini.ts`, `anthropic.ts`, all behind `ModelClient`. `limits.ts` paces calls, retries short limits and turns a daily limit into `QuotaError`, which ends the forecast early with the evidence so far. `pipeline/requests.ts` shares one request budget between futures and the judge.
> - **Not always on.** A 15-minute keep-awake lease is renewed during a forecast (`sprites/awake.ts`). The label watcher is off by default.
> - **Clean start.** Leftover `fc-*` Sprites are removed before a run. A new commit gets a new base Sprite, because the old one's network is already closed.
> - **Public replay.** `server/export.ts` writes finished forecasts as static files. The `share` service is optional.

## Pieces
```
                      Fly.io Sprites gateway (connectors hold every key)
             ┌──────────────┬──────────────────┬───────────────────────┐
             │ OpenRouter   │ GitHub           │ Custom API: Sprites   │  (+ optional Pinecone,
             │ (model)      │ (issues, PRs,    │ API, scoped token     │   Deepgram, Box, Slack)
             │              │  tarballs)       │ (fc- prefix only)     │
             └──────▲───────┴────────▲─────────┴───────────▲───────────┘
                    │                │                     │
        ┌───────────┴────────────────┴─────────────────────┴──────────┐
        │  Sprite "forkcast" (awake only while a forecast runs)        │
        │  orchestrator (Node 22, Hono) + SQLite + dashboard (React)   │
        │  service "http" on :8080  → https://forkcast-xxxx.sprites.app│
        └───────┬───────────────────────────────────────┬─────────────┘
                │ Sprites API (via connector):          │
                │ create, fs, exec, checkpoint, fork    │
        ┌───────▼────────┐   checkpoint   ┌─────────────▼──────────────┐
        │ fc-base-<repo> │ ─────────────► │ fc-run42-f1 … fc-run42-f5  │
        │ deps installed │     fork ×N    │ no keys, egress = package  │
        │ failure repro'd│                │ registries only            │
        └────────────────┘                └────────────────────────────┘
```

- **Orchestrator Sprite** (`forkcast`): runs the server, the agent loops, the judge, the database and the dashboard. It is the only Sprite allowed to use the connectors.
- **Base Sprites** (`fc-base-<repo-slug>`): one per repository. Holds the checked-out code with dependencies installed and the failure reproduced. Checkpointed as the "golden" state.
- **Fork Sprites** (`fc-<run>-f<n>`): forked from the golden checkpoint; destroyed when the run ends (the winner is kept for 1 hour for inspection).

## Key design choice: the agent loop runs in the orchestrator
Each fork is a pure "hands" computer. The orchestrator holds the model conversation for each future and executes every tool call inside that future's Sprite through the Sprites API (`exec`, `fs`). So:
- forks never need a model key, a GitHub token or the gateway;
- the orchestrator can stream, budget and kill every future from one place;
- a fork's state is exactly the files on its disk, which is what we verify and diff.

## Connectors
| Connector | Used for | Access policy |
|---|---|---|
| OpenRouter or Google Gemini | Agent loops and judge | name prefix `forkcast` exactly (only the orchestrator) |
| GitHub | List repos/issues, read issue text, download tarball, create blobs/tree/commit/ref, open PR, comment | name prefix `forkcast` |
| Custom API "sprites-api" | Wraps `https://api.sprites.dev` with a **scoped Sprites token** (`name_prefix: "fc-"`, `max_sprites: 80`, actions as in HANDOVER.md, a ttl) | name prefix `forkcast` |
| Optional: Pinecone, Deepgram, Box, Slack | Partner add-ons | name prefix `forkcast` |

The orchestrator discovers connection ids at start-up with `GET http://sprite.internal/v1/gateway/list` and caches `gateway_base_url` per provider. Nothing is hard-coded except provider names.

**Fallback** if the Custom API connector can't wrap the Sprites API: put the same scoped child token in `SPRITES_TOKEN` on the orchestrator only. The README must then say so honestly. Check this first on Dec 26 (BUILD-PLAN Day 1).

## Run lifecycle (state machine)
`queued → preparing → reproducing → checkpointing → forking → racing → verifying → judging → ready → shipped | failed | cancelled`

1. **prepare**: resolve repo + ref through GitHub; golden cache key = `sha256(repo, commitSha, lockfileHash, setupCmd)`. On a miss: create or wake `fc-base-<slug>`, download the tarball through the GitHub connector in the orchestrator, upload it with the Sprites `fs` API, extract, detect toolchain (package.json / pyproject / go.mod / Cargo.toml) and run setup (`npm ci`, `pip install -e .[test]`, …), then `git init && git add -A && git commit` inside so every fork can `git diff`.
2. **reproduce**: run the reproduction command (from the issue, the form, or the detected test command). Save the failing output. If nothing fails, stop with "Could not reproduce" and show the output.
3. **checkpoint**: Sprites checkpoint of the base; store its id with the cache key.
4. **fork**: fork the checkpoint N times, names `fc-<runId>-f<n>`. Apply an egress policy allowing only package registries.
5. **race**: N agent loops, as many at a time as there are lanes. Each gets: the issue text, the repro output, a repo map (file tree + top-level symbols), the strategy prompt, and tools.
6. **verify**: in each fork that says it is done (or hits its budget): run test, repro and lint commands; collect exit codes, pass/fail counts (parse common reporters: Jest/Vitest/Mocha JSON, pytest junit, `go test -json`, else exit code), `git diff --stat` and `git diff`.
7. **judge**: deterministic score + one model call that sees every candidate's diff and evidence and returns strict JSON. Winner = highest total among candidates whose tests and repro pass. If none pass, report "No green future" with the best attempt.
8. **ship**: for the winner, read changed files from the fork, then through GitHub: create blobs → tree (base_tree = commit sha) → commit → ref `forkcast/<issue-or-run>` → PR (draft in Auto mode) with the Forecast report as the body. Optional issue comment.
9. **cleanup**: destroy losing forks immediately, the winner after 1 hour; keep the base and its checkpoint (most recent 3 per repo).

## Agent tools (executed inside the fork)
| Tool | What it does |
|---|---|
| `list_files(path, depth)` | tree view, respects .gitignore |
| `read_file(path, start?, end?)` | with line numbers, 400-line cap per call |
| `search(pattern, path?)` | ripgrep |
| `write_file(path, content)` | whole file |
| `edit_file(path, old, new)` | exact replace, must match once |
| `run(cmd, timeout_s)` | bash in repo dir, output capped at 16 KB (head+tail) |
| `done(summary)` | ends the loop |

Loop limits per future: max tool calls (default 40), max tokens (default 300k), wall time (default 8 min). Prompt caching on the shared prefix (issue + repo map) to cut cost.

## Judge scoring
- Deterministic (0–60): repro fixed 25, full tests green 20, no new failures 5, lint clean 3, diff size (smaller is better, log scale) 4, touched no test-only cheat (didn't delete or skip tests, didn't edit snapshot to match) 3. **Any test deletion, `.skip`, or edits to the repro test itself disqualify.**
- Model review (0–40): correctness 15, root cause vs symptom 15, readability/style fit 10. Strict JSON schema; retried once on parse failure.

## Data model (SQLite on the orchestrator's persistent disk)
- `repos(id, full_name, default_branch, test_cmd, repro_cmd, lint_cmd, setup_cmd, watched, created_at)`
- `goldens(id, repo_id, cache_key, commit_sha, base_sprite, checkpoint_id, created_at)`
- `runs(id, repo_id, issue_number, title, prompt, status, futures, budget_json, winner_future_id, pr_url, cost_usd, started_at, finished_at, share_token)`
- `futures(id, run_id, n, strategy, sprite_name, status, tokens_in, tokens_out, tool_calls, tests_passed, tests_failed, repro_ok, lint_ok, diff_stat, diff, score_det, score_model, score_total, reasons_json)`
- `events(id, run_id, future_id, ts, kind, data_json)` (streamed to the UI, replayed on share pages)
- `strategies(id, name, prompt, model, temperature, enabled)`
- `settings(key, value)`

## HTTP API (orchestrator)
- `GET /api/overview`, `GET /api/runs`, `POST /api/runs`, `GET /api/runs/:id`, `POST /api/runs/:id/cancel`, `POST /api/runs/:id/ship`
- `GET /api/runs/:id/events` (SSE)
- `GET/PUT /api/repos`, `GET/PUT /api/strategies`, `GET/PUT /api/settings`, `GET /api/connectors`
- `GET /s/:shareToken` public read-only replay
- `GET /healthz`

## Security
- No secret on any Sprite. Every connector's policy names only the orchestrator; fork Sprites get no connector access.
- The Sprites token behind the Custom API connector is a scoped child: it can only touch Sprites named `fc-*`, with a limit on how many it may ever create.
- Forks: egress allow list = npm, PyPI, Go proxy, crates.io, GitHub release downloads. Nothing else.
- Repo content and issue text are untrusted input to the model. The system prompt says so; tools can't reach the network or the orchestrator; ship is a fixed code path, never a model-chosen action.
- Dashboard: Sprite URL is org-private by default. Only `/s/:shareToken` pages are served when public mode is on (a setting), and they never show code for private repos.

## Local mode (for development and tests without Fly)
`FORKCAST_DRIVER=local` swaps the Sprites driver for one that uses temp directories (`cp -a` as "fork", tarball as "checkpoint", child_process as "exec"), and `FORKCAST_MODEL=mock` uses scripted model replies. The whole lifecycle runs on a laptop and in CI. `FORKCAST_DRIVER=sprites` is production.

## Repository layout (as built, Dec 26)
```
server/
  index.ts            entry point; FORKCAST_ROLE=all|engine|share
  app.ts config.ts db.ts bus.ts settings.ts util.ts watcher.ts cli.ts
  http.ts             admin API + SSE, public share service, static dashboard, OG tags
  engine.ts           the forecast pipeline (prepare, reproduce, checkpoint, fork, race, verify, judge, ship, cleanup)
  gateway.ts          Sprites connector discovery (/v1/gateway/list) and fetch; DirectGateway for local development
  sprites/            driver.ts (interface), local.ts (folders), remote.ts (Sprites REST API 2026-12-01)
  agent/              tools.ts, prompts.ts, strategies.ts
  pipeline/           prepare.ts (unpack, toolchain, repo map), evidence.ts (test parsing, anti-cheat, scoring), report.ts
  integrations/       github.ts, box.ts
  model/              openrouter.ts, gemini.ts, anthropic.ts, limits.ts, mock.ts + mock-scripts.ts (tests only), types.ts
web/src/              React dashboard: pages/, components/, lib/
demo/forkcast-demo-shop   sample repository with three seeded bugs
sprite/               setup.sh, spike.sh
test/                 Vitest: engine e2e, http, evidence, units, remote driver
qa/                   test-gate results and screenshots; qa/tools scripts
deck/ media/          slides (PDF + PNG) and the demo video draft
```

Differences from the plan: no Hono/React Router split by package (one package); SQLite is Node's built-in `node:sqlite`; the dashboard uses CSS animation instead of Framer Motion; the watcher runs inside the engine process (while the Sprite is awake) instead of a scheduled Automation.
