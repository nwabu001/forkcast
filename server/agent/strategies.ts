export interface Strategy { id: string; name: string; intent: string; prompt: string; temperature: number; enabled: boolean; sort: number }

export const DEFAULT_STRATEGIES: Strategy[] = [
  {
    id: 'minimal', name: 'Minimal patch', sort: 1, temperature: 0.2, enabled: true,
    intent: 'The smallest change that makes the failing tests pass.',
    prompt: 'Make the smallest, safest change that fixes the reported behaviour. Touch as few lines and files as you can. Do not refactor.',
  },
  {
    id: 'root-cause', name: 'Root cause', sort: 2, temperature: 0.3, enabled: true,
    intent: 'Find why it breaks and fix it where it starts.',
    prompt: 'Before editing, explain to yourself why the bug happens. Fix the underlying cause where it originates, even if that touches more lines than a patch would. Prefer a fix that makes this whole class of bug impossible.',
  },
  {
    id: 'test-first', name: 'Test first', sort: 3, temperature: 0.3, enabled: true,
    intent: 'Pin the bug with a new regression test, then fix it.',
    prompt: 'First add one focused regression test for the reported behaviour (in a new test or a new test case; never edit existing tests). Run it and see it fail. Then fix the code until it and every existing test pass.',
  },
  {
    id: 'defensive', name: 'Defensive', sort: 4, temperature: 0.5, enabled: true,
    intent: 'Fix it and harden the edge cases around it.',
    prompt: 'Fix the bug, then look for the neighbouring edge cases (empty input, zero, boundaries, invalid values) in the same function and handle them sensibly without changing documented behaviour.',
  },
  {
    id: 'fresh-eyes', name: 'Fresh eyes', sort: 5, temperature: 0.8, enabled: true,
    intent: 'Ignore the obvious suspect and re-derive the intent.',
    prompt: 'Do not trust the first suspect. Re-derive what the code is meant to do from the tests, docs and comments, then decide where the real fault is and fix it.',
  },
];
