/** Reading test output, checking diffs for cheating, and scoring. Pure functions, unit-tested. */

export interface TestSummary { passed: number | null; failed: number | null; failing: string[] }

const clean = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

export function parseTestOutput(raw: string): TestSummary {
  const out = clean(raw);
  const failing = new Set<string>();
  let passed: number | null = null; let failed: number | null = null;
  const num = (re: RegExp) => { const m = re.exec(out); return m ? Number(m[1]) : null; };

  // node:test / TAP
  if (/^# (pass|tests) \d+/m.test(out)) {
    passed = num(/^# pass (\d+)/m); failed = num(/^# fail (\d+)/m);
    for (const m of out.matchAll(/^\s*not ok \d+ - (.+?)(?:\s+#\s*(?:SKIP|TODO).*)?$/gm)) failing.add(m[1].trim());
  }
  // node:test's "spec" reporter, the default since Node 23 even when the output isn't a terminal
  else if (/^ℹ (pass|tests) \d+/m.test(out)) {
    passed = num(/^ℹ pass (\d+)/m); failed = num(/^ℹ fail (\d+)/m);
    for (const m of out.matchAll(/^\s*✖ (.+?)(?: \([\d.]+ms\))?$/gm)) if (m[1].trim() !== 'failing tests:') failing.add(m[1].trim());
  }
  // Jest
  const jest = /Tests:\s+(?:(\d+) failed, )?(?:\d+ skipped, )?(?:\d+ todo, )?(\d+) passed/.exec(out);
  if (jest) { failed = Number(jest[1] ?? 0); passed = Number(jest[2]); for (const m of out.matchAll(/^\s*✕ (.+?)(?: \(\d+ m?s\))?$/gm)) failing.add(m[1].trim()); }
  // Vitest
  const vit = /Tests\s+(?:(\d+) failed)?(?:\s*\|\s*)?(?:(\d+) passed)?/.exec(out);
  if (!jest && vit && (vit[1] || vit[2]) && /Test Files/.test(out)) { failed = Number(vit[1] ?? 0); passed = Number(vit[2] ?? 0); for (const m of out.matchAll(/^\s*(?:×|FAIL)\s+(.+?)(?: \d+m?s)?$/gm)) failing.add(m[1].trim()); }
  // pytest
  const py = /=+ (?:(\d+) failed)?(?:, )?(?:(\d+) passed)?.* in [\d.]+s/.exec(out);
  if (py && (py[1] || py[2])) { failed = Number(py[1] ?? 0); passed = Number(py[2] ?? 0); for (const m of out.matchAll(/^FAILED (\S+)/gm)) failing.add(m[1]); }
  // go test
  if (/^(ok|FAIL|---) /m.test(out) && /--- (PASS|FAIL)|^ok\s/m.test(out)) {
    const f = [...out.matchAll(/--- FAIL: (\S+)/g)].map((m) => m[1]); const p = [...out.matchAll(/--- PASS: (\S+)/g)];
    if (f.length || p.length) { failed = f.length; passed = p.length; f.forEach((n) => failing.add(n)); }
  }
  return { passed, failed, failing: [...failing] };
}

export interface DiffFile { path: string; added: string[]; removed: string[]; deleted: boolean; created: boolean }

export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = []; let cur: DiffFile | null = null;
  for (const line of diff.split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head) { cur = { path: head[2], added: [], removed: [], deleted: false, created: false }; files.push(cur); continue; }
    if (!cur) continue;
    if (line.startsWith('deleted file mode')) cur.deleted = true;
    else if (line.startsWith('new file mode')) cur.created = true;
    else if (line.startsWith('+++') || line.startsWith('---')) continue;
    else if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
  }
  return files;
}

const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|Tests?\.(java|kt|cs)$/;
const SKIP = /\b(it|test|describe|context)\.(skip|only|todo)\s*\(|\bx(it|describe|test)\s*\(|\bf(it|describe)\s*\(|@pytest\.mark\.(skip|xfail)|pytest\.skip\(|@unittest\.skip|\bt\.Skip(Now|f)?\(|#\[ignore\]|@Disabled|@Ignore/;
const SNAPSHOT = /(__snapshots__\/|\.snap$|\.snapshot$|__snapshots__)/;

export function isTestFile(p: string) { return TEST_FILE.test(p); }

/** Reasons a future is disqualified: it changed the tests instead of the code. Empty when clean. */
export function detectCheats(diff: string): string[] {
  const reasons: string[] = [];
  for (const f of parseDiff(diff)) {
    if (SNAPSHOT.test(f.path)) { reasons.push(`Changed a snapshot (${f.path})`); continue; }
    const skips = f.added.filter((l) => SKIP.test(l));
    if (skips.length) reasons.push(`Skipped or focused tests in ${f.path}`);
    if (isTestFile(f.path)) {
      if (f.deleted) reasons.push(`Deleted the test file ${f.path}`);
      else if (!f.created) {
        const removed = f.removed.map((l) => l.trim()).filter((l) => l && !/^[{}()[\];,]*$/.test(l));
        const added = new Set(f.added.map((l) => l.trim()));
        const changed = removed.filter((l) => !added.has(l));
        if (changed.length && !skips.length) reasons.push(`Changed existing test lines in ${f.path}`);
      }
    }
    if (/(^|\/)package\.json$/.test(f.path) && f.removed.some((l) => /"test"\s*:/.test(l))) reasons.push('Changed the test command in package.json');
    if (/(^|\/)(pytest\.ini|setup\.cfg|tox\.ini|jest\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)$/.test(f.path)) reasons.push(`Changed test configuration (${f.path})`);
  }
  return [...new Set(reasons)];
}

export interface Verdict {
  reproOk: boolean; suiteGreen: boolean; noNewFailures: boolean; lintOk: boolean | null;
  newFailures: string[]; testsPassed: number | null; testsFailed: number | null;
  insertions: number; deletions: number; filesChanged: number; cheats: string[]; emptyDiff: boolean;
}

export function judgeEvidence(o: { reproExit: number; suiteExit: number; suiteOutput: string; lintExit: number | null; diff: string; baselineFailing: string[]; baselinePassed: number | null; baselineFailed: number | null }): Verdict {
  const t = parseTestOutput(o.suiteOutput);
  const base = new Set(o.baselineFailing);
  let newFailures = t.failing.filter((n) => !base.has(n));
  let noNew: boolean;
  if (t.failing.length || base.size) noNew = newFailures.length === 0;
  else if (t.failed !== null && o.baselineFailed !== null) noNew = t.failed <= o.baselineFailed && (t.passed ?? 0) >= (o.baselinePassed ?? 0) - 0;
  else noNew = o.suiteExit === 0;
  if (o.suiteExit !== 0 && t.failed === 0 && !t.failing.length) { noNew = false; newFailures = ['test command failed (see output)']; }
  const files = parseDiff(o.diff);
  return {
    reproOk: o.reproExit === 0, suiteGreen: o.suiteExit === 0, noNewFailures: noNew, lintOk: o.lintExit === null ? null : o.lintExit === 0,
    newFailures, testsPassed: t.passed, testsFailed: t.failed,
    insertions: files.reduce((a, f) => a + f.added.length, 0), deletions: files.reduce((a, f) => a + f.removed.length, 0), filesChanged: files.length,
    cheats: detectCheats(o.diff), emptyDiff: files.length === 0,
  };
}

export interface ModelReview { correctness: number; root_cause: number; readability: number; reason: string }
export interface Score { det: number; model: number; total: number; eligible: boolean; reasons: string[] }

/** Deterministic evidence is worth 60 points and decides eligibility; the model's review adds up to 40. */
export function score(v: Verdict, review?: ModelReview): Score {
  const reasons: string[] = [];
  if (v.cheats.length) return { det: 0, model: 0, total: 0, eligible: false, reasons: v.cheats.map((c) => `Disqualified: ${c}`) };
  if (v.emptyDiff) return { det: 0, model: 0, total: 0, eligible: false, reasons: ['Made no change'] };
  let det = 0;
  if (v.reproOk) { det += 25; reasons.push('Reproduction now passes (+25)'); } else reasons.push('Reproduction still fails');
  if (v.noNewFailures) { det += 20; reasons.push('No new test failures (+20)'); } else reasons.push(`New failures: ${v.newFailures.slice(0, 3).join(', ') || 'yes'}`);
  if (v.suiteGreen) { det += 5; reasons.push('Whole suite green (+5)'); }
  if (v.lintOk !== false) det += 3; else reasons.push('Lint fails');
  const changed = v.insertions + v.deletions;
  const size = Math.max(0, 4 * (1 - Math.log10(Math.max(changed, 1)) / 3));
  det += size; det += 3;
  const model = review ? clamp(review.correctness, 15) + clamp(review.root_cause, 15) + clamp(review.readability, 10) : 0;
  if (review?.reason) reasons.push(review.reason);
  const eligible = v.reproOk && v.noNewFailures;
  return { det: round(det), model: round(model), total: round(det + model), eligible, reasons };
}

const clamp = (n: number, max: number) => Math.max(0, Math.min(max, Number(n) || 0));
const round = (n: number) => Math.round(n * 10) / 10;
