# Forkcast: design

## Brand
**Name:** Forkcast (fork + forecast). Written lowercase in the wordmark, "Forkcast" in sentences.
**Tagline:** Every bug, fixed in forked futures. Merge the one that passes.
**Voice:** calm, precise, evidence first. Say what was tested, never "magic". Short labels.

### Logo
The mark is the product: one checkpoint at the bottom (the reproduced bug), a stem, three futures branching out, and the winning future in green rising highest.
Files in `brand/`:
- `forkcast-mark.svg` / `forkcast-mark-dark.svg` for light and dark backgrounds
- `forkcast-lockup.svg` / `forkcast-lockup-dark.svg` mark + wordmark (wordmark outlined from Inter Display SemiBold, no font needed)
- `app-icon.svg` (512, rounded square) and `favicon.svg`
- `og-image.svg` social card 1200×630
- PNG renders of each
Rules: keep clear space equal to the winning node's diameter; never recolour the winning branch anything but the green gradient; minimum size 16 px (use favicon.svg below 32 px).
The generator is `brand/logo.py` (fonttools + Inter Display) if it needs re-cutting.

### Colour
| Token | Hex | Use |
|---|---|---|
| ink | #0B1220 | text on light, dark background |
| ink-2 | #121A2B | dark surfaces |
| ink-3 | #1B2538 | dark raised surfaces, borders on dark |
| paper | #FAFAF7 | light background |
| mist | #EEF1F5 | light surfaces |
| slate | #64748B | secondary text |
| branch | #A3ADBD (light) / #4A5568 (dark) | idle futures, lines |
| green-1 / green-2 | #3EE3A0 → #0E9F6E | winner, passing, primary action |
| frost | #7CC4FF | running, info |
| amber | #F5B544 | warnings, budget near limit |
| ember | #F2685B | failed future, errors |
The dashboard is dark-first (engineers live in dark mode) with a full light theme. Contrast: all text ≥ 4.5:1.

### Type
- Inter (UI), Inter Display (headings, numbers in big stats), JetBrains Mono (code, logs, diffs). All OFL, self-hosted.
- Scale: 12 / 13 / 14 (body) / 16 / 20 / 24 / 32 / 44. Tabular numbers for every metric.

### Shape and space
- 4 px grid. Radius 10 (cards), 8 (inputs), 999 (status pills).
- Cards: 1 px border (ink-3 on dark, #E3E7EE on light), no heavy shadows; one soft glow only on the winner.

### Motion
- The Forecast timeline animates once per phase: the stem draws up from the checkpoint (300 ms), branches fan out (staggered 80 ms), each lane pulses frost while running, turns green or ember when verified, and the winner's branch lifts and glows.
- Respect `prefers-reduced-motion`: no fan-out, instant colour changes.

## Screens
1. **Overview** – stat row (Forecasts this week, Green rate, Median time to green, Spend), a list of recent forecasts with mini branch glyphs (one dot per future, coloured by result), "New forecast" primary button.
2. **New forecast** – stepper in one card: Repository (search through GitHub) → What's wrong (pick an issue, or paste text / failing command) → Futures (slider 2–8, default 5; strategy chips) → Budget (time, tokens) → Ship mode (Ask me / Auto draft PR). Right side: live cost estimate.
3. **Forecast view** (the hero screen)
   - Header: title, repo#issue, status pill, elapsed timer, Cancel.
   - Timeline canvas: the logo drawn big, with N branches; each branch ends in a node showing its strategy name.
   - Lanes (grid of N cards): strategy, model, status, last action ("Running npm test…"), progress bar of tool calls vs budget, tokens, tests passed/failed, diff stat. Click opens a drawer with the live log and diff.
   - Scorecard (after judging): ranked table, deterministic and model scores, reasons, disqualifications.
   - Winner panel: diff (unified view), evidence (test output), "Open pull request" (primary) / "View PR" once shipped, "Copy share link".
4. **Repositories** – watched repos with detected commands (editable), golden checkpoint status (age, commit), "Re-prepare".
5. **Strategies** – cards with name, one-line intent, model, temperature, toggle, edit prompt (monospace editor).
6. **Connectors** – one row per connector from the gateway list: status dot, what Forkcast uses it for, access policy hint, "Set up" link to Fly dashboard when missing. A banner states "No keys live on any Sprite."
7. **Settings** – budgets, ship mode, label name, polling interval, public share pages on/off.
8. **Share page** – read-only replay of a forecast with the animated timeline, scorecard and PR link. OG image per forecast.
9. **Empty, loading, error states** for every page; skeletons, not spinners. Toasts for actions. Keyboard: `N` opens a new forecast; drawers close with Escape; every control is reachable with Tab.

## Copy samples
- Empty overview: "No forecasts yet. Point Forkcast at a failing test and watch several futures try to fix it, each from the same checkpoint."
- No reproduction: "Forkcast ran `npm test` and everything passed, so there's nothing to fix yet. Add a failing command to reproduce the bug."
- No green future: "None of the 5 futures passed the tests. The closest one fixed 11 of 12 failures; its diff and logs are below."
- PR title: "Fix: <issue title> (Forkcast, 3 of 5 futures green)"
