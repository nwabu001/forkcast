<p align="center"><img src="brand/forkcast-lockup.svg" alt="Forkcast" width="340"></p>

<p align="center"><b>Every bug, fixed in parallel futures. Merge the one that passes.</b></p>

<p align="center">
  <a href="#">Live share page</a> ·
  <a href="media/forkcast-demo-draft.mp4">Demo video</a> ·
  <a href="deck/forkcast-deck.pdf">Slides</a> ·
  Built for <a href="https://fly.io/hackmas/">Fly.io Hack-mas 2026</a>
</p>

![Forkcast forecast view: five futures branch from one checkpoint; three pass, one is disqualified, the root-cause fix wins](qa/screenshots/done-desktop-dark.png)

**Forkcast is an agent for Fly.io Sprites that fixes a bug five ways at once.** It reproduces the failure on a Sprite, checkpoints the whole computer, forks it into five futures that each try a different strategy against the project's real test suite, and opens a pull request with the winner and the evidence. No API key ever lives on a Sprite: the model, GitHub, Box and the Sprites API itself are reached through Sprites connectors.

## Why

Coding agents make one attempt in one context. When the guess is wrong you find out in review, and "tests pass" is often the agent's own word. Sprites can snapshot a whole Linux machine in about a second and fork it, so Forkcast stops guessing and races:

1. **Reproduce once.** Download the repo into a base Sprite, install it, run the failing command.
2. **Checkpoint and fork.** Snapshot the machine with the bug reproduced, fork it into N futures (default 5).
3. **Race.** Each future runs an agent loop with its own strategy: *Minimal patch, Root cause, Test first, Defensive, Fresh eyes*.
4. **Prove.** Every future runs the full suite and the reproduction on its own computer. Futures that skip, delete or rewrite existing tests are disqualified.
5. **Judge.** 60 points come from that evidence and decide who can win; a code review adds up to 40.
6. **Ship.** One click (or automatically, as a draft) opens a pull request with a Forecast report: every future, what it tried, and why it lost.

## How it uses Fly.io Sprites

| Sprites feature | Where Forkcast uses it |
|---|---|
| Checkpoints and forks | The core idea: one reproduced bug, N identical computers (`server/engine.ts`, `server/sprites/remote.ts`) |
| **Connectors** | Anthropic (model and judge), GitHub (issues, code, pull requests), a Custom API connector holding a scoped Sprites token (creates, forks and removes futures; it can only touch Sprites named `fc-*`), Box (team docs in, reports out) |
| Egress policies | Futures can only reach package registries (`server/sprites/driver.ts`) |
| Services and URLs | `http` (private dashboard) and `share` (public, read-only replays) are separate services with separate URLs |
| Always-on Sprite | The orchestrator watches labelled issues and runs forecasts |

The agent loop runs in the orchestrator; futures are pure "hands": every tool call (`read_file`, `edit_file`, `run`, …) executes inside a future through the Sprites exec and filesystem APIs. That's why futures need no credentials at all.

## Run it

```sh
npm install
npm run build
npm start            # dashboard on :8080, share pages on :8081
```

Locally this uses folders in place of Sprites and a scripted model, so the whole flow works with no accounts: open http://localhost:8080 and press **Run the sample forecast**. To use Claude locally, set `ANTHROPIC_API_KEY` and `FORKCAST_MODEL=anthropic`. To deploy on a Sprite, follow [HANDOVER.md](HANDOVER.md#3-nwabus-steps-accounts-connectors-deploy-posting-submitting) and run `sprite/setup.sh` inside the Sprite.

```sh
npm test             # 42 tests: engine end to end, API, parsers, anti-cheat, scoring, Sprites API calls
npm run typecheck
npm run forkcast -- run owner/repo#123    # CLI, streams a forecast in the terminal
```

## Use it

- **Dashboard:** New forecast → pick a repository and an issue (or paste a description and a failing command) → choose how many futures and which strategies.
- **GitHub label:** add a repository on *Repositories*, then label any issue `forkcast`. The watcher picks it up and comments on the issue with the pull request.
- **Box (partner add-on):** set a Box folder on a repository. Its specs and notes are given to every future, and each Forecast report is saved back into it.

## Safety

- No secret on any Sprite; every connector's access policy names only the `forkcast` Sprite.
- The Sprites token behind the Custom API connector is a scoped child token: name prefix `fc-`, at most 20 Sprites.
- Repository and issue text are treated as untrusted input; shipping is a fixed code path, never a model decision.
- Forkcast never merges and never pushes to a default branch.

## Built during Hack-mas

All product code was written from Dec 26, 2026, during the event (see the commit history). The idea, design and logo were prepared before, as the rules allow. Built with Claude.

## Layout

```
server/        engine.ts (forecast pipeline), http.ts (API + share service), sprites/ (local + remote drivers),
               agent/ (tools, prompts, strategies), pipeline/ (prepare, evidence, report), integrations/ (GitHub, Box), model/
web/           React dashboard (Vite, Tailwind)
demo/          forkcast-demo-shop: the sample repository with three real bugs
sprite/        setup.sh (deploy inside a Sprite), spike.sh (connector check)
test/          Vitest suites
qa/            test-gate results, screenshots at 375 and 1440 px, QA scripts
deck/ media/   slides and the demo video draft
docs/          product, architecture, design, rules, build plan
```

MIT licensed.
