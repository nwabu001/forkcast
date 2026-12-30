<p align="center"><img src="brand/forkcast-lockup.svg" alt="Forkcast" width="340"></p>

<p align="center"><b>Every bug, fixed in forked futures. Merge the one that passes.</b></p>

<p align="center">
  <a href="https://forkcast-replay.pages.dev/s/seoxtgifxzw4rn32h">Live replay</a> ·
  <a href="deck/forkcast-deck.pdf">Slides</a> ·
  Built for <a href="https://fly.io/hackmas/">Fly.io Hack-mas 2026</a>
</p>

[![A real forecast: three futures branch from one checkpoint, all three pass, and the minimal patch wins with 94 points](qa/screenshots/real-forecast-dark.png)](https://forkcast-replay.pages.dev/s/seoxtgifxzw4rn32h)

**Watch it for real:** Forkcast took [this issue](https://github.com/nwabu001/forkcast-demo-shop/issues/1), tried three fixes on Fly.io Sprites in 3 minutes 8 seconds, and opened [this pull request](https://github.com/nwabu001/forkcast-demo-shop/pull/2). All three passed; the judge picked the smallest. It used 21 requests to a free Gemini model. **[Replay the forecast →](https://forkcast-replay.pages.dev/s/seoxtgifxzw4rn32h)**

**Forkcast is an agent for Fly.io Sprites that fixes one bug several ways, each from the same checkpoint.** It reproduces the failure on a Sprite, checkpoints the whole computer, forks it into futures that each try a different strategy against the project's real test suite, and opens a pull request with the winner and the evidence. The futures hold no keys at all: the model, GitHub and Box are reached only by Forkcast's own Sprite, through Sprites connectors.

## Why

Coding agents make one attempt in one context. When the guess is wrong you find out in review, and "tests pass" is often the agent's own word. Sprites can snapshot a whole Linux machine in about a second and fork it, so Forkcast stops guessing and compares:

1. **Reproduce once.** Download the repo into a base Sprite, install it, run the failing command.
2. **Checkpoint.** Snapshot the machine with the bug reproduced. Every future is a fork of it (default 3, up to 8).
3. **Race.** Each future runs an agent loop with its own strategy: *Minimal patch, Root cause, Test first, Defensive, Fresh eyes*.
4. **Prove.** Every future runs the full suite and the reproduction on its own computer. Futures that skip, delete or rewrite existing tests are disqualified.
5. **Judge.** 60 points come from that evidence and decide who can win; a code review adds up to 40.
6. **Clean up.** A future's Sprite is removed as soon as its evidence is saved.
7. **Ship.** One click (or automatically, as a draft) opens a pull request with a Forecast report: every future, what it tried, and why it lost.

## How it runs on free plans

This entry runs without paying for anything, and says so where it matters:

- **One future at a time.** Fly.io's Free plan allows 3 Sprites in all: Forkcast, the prepared base, and one future. So futures take turns, always from the same checkpoint, and a slow one can't affect the next. With a bigger plan, `FORKCAST_MAX_SPRITES=7` runs five side by side; nothing else changes.
- **Free models.** The default is a free OpenRouter model with two free fallbacks, called with your own key. Forkcast refuses an OpenRouter model that can cost money unless you set `FORKCAST_ALLOW_PAID_MODELS=1`. Google Gemini and Claude work too.
- **A request budget.** A free OpenRouter account allows 50 model requests a day. A forecast uses at most 40 by default, shared between the futures with two kept for the judge. It checks what's left before it uses any Sprite. If the allowance runs out halfway, it stops and ranks the futures that did finish.
- **A replay that wakes nothing.** `forkcast export` writes a finished forecast as static files, so the public page never touches the Sprite.

## How it uses Fly.io Sprites

| Sprites feature | Where Forkcast uses it |
|---|---|
| Checkpoints and forks | The core idea: one reproduced bug, identical computers for every attempt (`server/engine.ts`, `server/sprites/remote.ts`) |
| **Connectors** | OpenRouter or Google Gemini (model and judge), GitHub (issues, code, pull requests), Box (team docs in, reports out) |
| Network policies | Set once on the base after installing, and inherited by every fork: futures can only reach package registries (`server/sprites/remote.ts`) |
| Services and URLs | `http` serves the private dashboard; an optional `share` service serves read-only replays |
| Keep-awake leases | Held only while a forecast runs, so the Sprite can sleep the rest of the time (`server/sprites/awake.ts`) |

The agent loop runs in the orchestrator; futures are pure "hands": every tool call (`read_file`, `edit_file`, `run`, …) executes inside a future through the Sprites API. That's why futures need no credentials at all.

## Run it

```sh
npm install
npm run build
npm start            # dashboard on :8080, share pages on :8081
```

Locally this uses folders in place of Sprites and a scripted model, so the whole flow works with no accounts: open http://localhost:8080 and press **Run the sample forecast**. The scripted model is for development and is labelled everywhere it's used. For a real one, set `OPENROUTER_API_KEY`, `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`; see [.env.example](.env.example). To deploy, see [On a Sprite](#on-a-sprite).

```sh
npm test             # engine end to end, plan limits, model adapters, API, parsers, anti-cheat, Sprites API calls
npm run typecheck
npm run forkcast -- run owner/repo#123    # CLI, streams a forecast in the terminal
npm run forkcast -- export <id> --out replay   # a finished forecast as a static site
```

### On a Sprite

1. In the Fly.io dashboard, open Sprites → Tokens and create a token limited to the name prefix `fc-`, at most 80 Sprites, with an expiry date.
2. Under Connectors, add **GitHub**, and **OpenRouter** or **Google Gemini** with your own key. Limit each to the Sprite name prefix `forkcast`.
3. Create the Sprite: `fly sprites create --skip-console forkcast`, then cap its spending: `fly sprites spend-limit set forkcast 0.70`.
4. On your computer, run `sprite/set-token.ps1` and paste the token. It goes to one private file on that Sprite.
5. Inside it (`fly sprites console -s forkcast`), clone this repository and run `bash sprite/spike.sh` to check the connectors and forks, then `bash sprite/setup.sh`. For Gemini, put `FORKCAST_MODEL=gemini` before the second command.

## Use it

- **Dashboard:** New forecast → pick a repository and an issue (or paste a description and a failing command) → choose how many futures and which strategies.
- **GitHub label:** add a repository on *Repositories*, then label any issue `forkcast`. With the watcher on (Settings) and the Sprite awake, Forkcast picks it up and comments on the issue with the pull request.
- **Box (partner add-on):** set a Box folder on a repository. Its specs and notes are given to every future, and each Forecast report is saved back into it.

## Safety

- Model, GitHub and Box keys stay in Sprites connectors, and every connector's access policy names only the `forkcast` Sprite.
- Futures hold no secrets. The `forkcast` Sprite holds one, because Fly.io doesn't let a connector wrap its own Sprites API: a token limited to Sprites named `fc-*`, with a cap on how many it may create and an expiry date.
- Repository and issue text are treated as untrusted input; shipping is a fixed code path, never a model decision.
- Forkcast never merges and never pushes to a default branch.

## Built during Hack-mas

All product code was written from Dec 26, 2026, during the event (see the commit history). The idea, design and logo were prepared before, as the rules allow. Built with Claude.

## Layout

```
server/        engine.ts (forecast pipeline), http.ts (API + share service), sprites/ (local + remote drivers),
               agent/ (tools, prompts, strategies), pipeline/ (prepare, evidence, report), integrations/ (GitHub, Box),
               model/ (OpenRouter, Gemini, Claude, scripted), export.ts (static replay)
web/           React dashboard (Vite, Tailwind)
demo/          forkcast-demo-shop: the sample repository with three real bugs
sprite/        set-token.ps1 (save the limited token), spike.sh (connector and fork check), setup.sh (deploy inside a Sprite)
test/          Vitest suites
qa/            test-gate results, screenshots at 375 and 1440 px, QA scripts
deck/          slides
docs/          product, architecture, design, Sprites API notes
```

MIT licensed.
