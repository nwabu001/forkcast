# Forkcast: product spec

**One line:** Forkcast fixes a bug in several futures, each in its own Sprite forked from the same checkpoint, proves which future passes the tests, and opens a pull request with the winner.

**Tagline:** Every bug, fixed in forked futures. Merge the one that passes.

## The problem
Coding agents make one attempt in one context. When the attempt is wrong you find out late, retry by hand, and still can't tell whether the fix is the right one. Teams also hesitate to give agents a real environment, because that usually means putting API keys and repo tokens on the agent's machine.

## The idea
Sprites can checkpoint a whole Linux computer in about a second and fork it into many independent copies. Forkcast turns that into a product:

1. **Reproduce once.** Forkcast boots a base Sprite for the repository, installs dependencies, runs the tests and captures the failure. Then it checkpoints that computer.
2. **Fork the future.** It forks the checkpoint into N Sprites (default 5). Each fork gets a different fixing strategy, so the attempts don't all make the same mistake.
3. **Race.** Each fork runs Forkcast's agent loop: read code, edit files, run commands. Progress streams live to the dashboard.
4. **Prove.** Each fork runs the full test suite, the failing reproduction and the linter. Evidence is captured, not claimed.
5. **Judge.** A scorecard combines hard checks (tests pass, reproduction fixed, no new failures, diff size, files touched) with a model review of correctness and root cause.
6. **Ship.** Forkcast opens a pull request with the winning diff and a "Forecast report": every future, what it tried, its evidence, and why the winner won. Losing forks are destroyed; their diffs stay in the report as alternatives.

## Why it's different
- **Real computers, not sandboxed snippets.** Every attempt runs the project's actual test suite on a full Linux machine.
- **Zero keys in the futures.** The model and GitHub are reached through connectors, by Forkcast's own Sprite only. The forks have no credentials at all and no network except package registries.
- **Evidence over confidence.** The pull request shows test output from the fork that made the change, plus the alternatives that failed.
- **Built on what only Sprites can do:** sub-second checkpoints, cheap forks, service URLs, connectors.

## Who uses it, and how
- **Maintainers and small teams** who have a backlog of reproducible bugs. Add the label `forkcast` to a GitHub issue, and a pull request arrives with evidence.
- **On-call engineers.** Paste a failing command or stack trace into "New forecast" and get ranked fixes.
- **Reviewers.** The Forecast report makes an AI-written PR reviewable: you see what else was tried and why it lost.

## Features (complete product)
**Triggers**
- Dashboard: "New forecast" (repo, issue or free text, failing command, number of futures, budget).
- GitHub label: issues labelled `forkcast` in watched repos are picked up (polled through the GitHub connector every 2 minutes by a scheduled Automation; no webhook secret needed).
- CLI inside the Sprite: `forkcast run owner/repo#123`.

**Run lifecycle**
- Base prep with caching: one golden checkpoint per repo commit and lockfile hash; later runs on the same commit skip install.
- Strategies (editable library): Minimal patch, Root cause, Test first, Defensive, Fresh eyes (different model or temperature). Each strategy is a short system prompt and settings.
- Budgets per run: max futures, max model tokens per future, max wall time, max tool calls. A kill switch stops every fork at once.
- Live view over Server-Sent Events: phase per fork, last action, tokens used, tests passed, diff stats.
- Verification: runs the repo's test command, the reproduction command and an optional lint command in each fork.
- Judge: deterministic score (60%) plus model review (40%), with the reasons shown.
- Ship modes: **Ask me** (default: the dashboard shows "Open pull request") or **Auto PR** (opens a draft PR as soon as a winner passes). Forkcast never merges and never pushes to the default branch.
- Issue comment with a link to the report (optional).

**Dashboard pages**
- Overview: recent forecasts, success rate, median time to green, spend.
- Forecast view: the branching timeline (the logo, alive), five lanes, scorecard, diff viewer, report, PR button.
- Repositories: watched repos, test/repro/lint commands detected or set, golden checkpoint status.
- Strategies: the library, on/off, edit prompts.
- Connectors: live status from the gateway (`/v1/gateway/list`), with what each is used for.
- Settings: budgets, ship mode, model choice.
- Public share page for a finished forecast (read-only, no code shown unless the repo is public): good for the demo post.

## Out of scope for the hackathon
Merging, multi-repo changes, non-GitHub hosts, billing.

## Success for the demo
A real public demo repository with seeded bugs. One forecast: 5 futures, at least 2 green, the winner chosen with reasons, a real pull request opened, all in under 4 minutes on camera.
