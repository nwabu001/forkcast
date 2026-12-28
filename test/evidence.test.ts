import { describe, it, expect } from 'vitest';
import { parseTestOutput, detectCheats, judgeEvidence, score, parseDiff } from '../server/pipeline/evidence.ts';

const tap = `TAP version 13
# Subtest: formats naira
ok 1 - formats naira
not ok 2 - split parts always add up to the bill
  ---
  ...
not ok 3 - coupon is taken off before VAT
# tests 3
# pass 1
# fail 2`;

describe('parseTestOutput', () => {
  it('reads node:test TAP', () => {
    expect(parseTestOutput(tap)).toEqual({ passed: 1, failed: 2, failing: ['split parts always add up to the bill', 'coupon is taken off before VAT'] });
  });
  it('reads the spec output newer Node versions print', () => {
    const r = parseTestOutput('✔ adds up (1.2ms)\n✖ coupon is taken off before VAT (3.049ms)\nℹ tests 2\nℹ pass 1\nℹ fail 1\n\n✖ failing tests:\n\ntest at a.js:1:1\n✖ coupon is taken off before VAT (3.049ms)');
    expect(r).toEqual({ passed: 1, failed: 1, failing: ['coupon is taken off before VAT'] });
  });
  it('reads Jest', () => {
    const r = parseTestOutput('  ✕ adds tax (3 ms)\n  ✓ works\nTests:       1 failed, 11 passed, 12 total');
    expect(r).toEqual({ passed: 11, failed: 1, failing: ['adds tax'] });
  });
  it('reads Vitest', () => {
    const r = parseTestOutput(' × money > splits 2ms\n Test Files  1 failed (1)\n      Tests  1 failed | 9 passed (10)');
    expect(r.passed).toBe(9); expect(r.failed).toBe(1); expect(r.failing).toContain('money > splits');
  });
  it('reads pytest', () => {
    const r = parseTestOutput('FAILED tests/test_money.py::test_split - AssertionError\n==== 1 failed, 7 passed in 0.12s ====');
    expect(r).toEqual({ passed: 7, failed: 1, failing: ['tests/test_money.py::test_split'] });
  });
  it('reads go test', () => {
    const r = parseTestOutput('--- FAIL: TestSplit (0.00s)\n--- PASS: TestFormat (0.00s)\nFAIL\nFAIL\texample.com/shop\t0.01s');
    expect(r).toEqual({ passed: 1, failed: 1, failing: ['TestSplit'] });
  });
  it('returns nulls for unknown output', () => {
    expect(parseTestOutput('all good')).toEqual({ passed: null, failed: null, failing: [] });
  });
});

const diff = (file: string, body: string, extra = '') => `diff --git a/${file} b/${file}\n${extra}--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,3 @@\n${body}\n`;

describe('detectCheats', () => {
  it('accepts a code-only change', () => {
    expect(detectCheats(diff('src/money.js', '-  return a;\n+  return b;'))).toEqual([]);
  });
  it('accepts new tests in a new file', () => {
    expect(detectCheats(diff('test/new.test.js', "+test('x', () => {});", 'new file mode 100644\n'))).toEqual([]);
  });
  it('accepts added cases in an existing test file', () => {
    expect(detectCheats(diff('test/money.test.js', " });\n+test('more', () => {});"))).toEqual([]);
  });
  it('flags test.skip', () => {
    expect(detectCheats(diff('test/money.test.js', "-test('a', () => {\n+test.skip('a', () => {"))).toEqual(['Skipped or focused tests in test/money.test.js']);
  });
  it('flags changed expectations', () => {
    expect(detectCheats(diff('test/cart.test.js', '-  expect(total).toBe(10750);\n+  expect(total).toBe(10787.5);'))).toEqual(['Changed existing test lines in test/cart.test.js']);
  });
  it('flags deleted test files', () => {
    expect(detectCheats(diff('test/cart.test.js', '-test()', 'deleted file mode 100644\n'))).toEqual(['Deleted the test file test/cart.test.js']);
  });
  it('flags snapshots, pytest skips and test command changes', () => {
    expect(detectCheats(diff('src/__snapshots__/a.snap', '+x'))).toHaveLength(1);
    expect(detectCheats(diff('tests/test_a.py', '+@pytest.mark.skip'))).toEqual(['Skipped or focused tests in tests/test_a.py']);
    expect(detectCheats(diff('package.json', '-  "test": "node --test",\n+  "test": "true",'))).toContain('Changed the test command in package.json');
  });
  it('ignores pure brace or blank removals in tests', () => {
    expect(detectCheats(diff('test/a.test.js', '-});\n+});\n+test("b", () => {});'))).toEqual([]);
  });
});

describe('judgeEvidence and score', () => {
  const base = { baselineFailing: ['a', 'b'], baselinePassed: 8, baselineFailed: 2, lintExit: null };
  it('treats fixing the target while known failures remain as no new failures', () => {
    const v = judgeEvidence({ ...base, reproExit: 0, suiteExit: 1, suiteOutput: '# pass 9\n# fail 1\nnot ok 1 - b', diff: diff('src/x.js', '-a\n+b') });
    expect(v.reproOk).toBe(true); expect(v.noNewFailures).toBe(true); expect(v.suiteGreen).toBe(false);
    const s = score(v, { correctness: 15, root_cause: 15, readability: 10, reason: 'good' });
    expect(s.eligible).toBe(true); expect(s.total).toBeGreaterThan(90);
  });
  it('catches a new failure', () => {
    const v = judgeEvidence({ ...base, reproExit: 0, suiteExit: 1, suiteOutput: '# pass 8\n# fail 2\nnot ok 1 - b\nnot ok 2 - c', diff: diff('src/x.js', '-a\n+b') });
    expect(v.newFailures).toEqual(['c']); expect(score(v).eligible).toBe(false);
  });
  it('disqualifies cheats with zero points', () => {
    const v = judgeEvidence({ ...base, reproExit: 0, suiteExit: 0, suiteOutput: '# pass 10\n# fail 0', diff: diff('test/a.test.js', "-test('a'\n+test.skip('a'") });
    const s = score(v, { correctness: 15, root_cause: 15, readability: 10, reason: '' });
    expect(s).toMatchObject({ total: 0, eligible: false }); expect(s.reasons[0]).toMatch(/^Disqualified/);
  });
  it('gives nothing for an empty diff', () => {
    const v = judgeEvidence({ ...base, reproExit: 1, suiteExit: 1, suiteOutput: '', diff: '' });
    expect(score(v)).toMatchObject({ eligible: false, reasons: ['Made no change'] });
  });
  it('prefers smaller diffs when everything else is equal', () => {
    const small = score(judgeEvidence({ ...base, reproExit: 0, suiteExit: 0, suiteOutput: '# pass 10\n# fail 0', diff: diff('src/x.js', '-a\n+b') }));
    const big = score(judgeEvidence({ ...base, reproExit: 0, suiteExit: 0, suiteOutput: '# pass 10\n# fail 0', diff: diff('src/x.js', Array.from({ length: 200 }, (_, i) => `+line ${i}`).join('\n')) }));
    expect(small.det).toBeGreaterThan(big.det);
  });
  it('counts lines and files', () => {
    expect(parseDiff(diff('a.js', '-x\n+y\n+z')).map((f) => [f.path, f.added.length, f.removed.length])).toEqual([['a.js', 2, 1]]);
  });
});
