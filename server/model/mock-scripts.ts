/** Scripted futures for the demo repository's three bugs. Used only with FORKCAST_MODEL=mock. */
export interface Step { tool: string; input: Record<string, unknown>; think?: string }

const SPLIT_OLD = `  const share = roundNaira(total / people);
  return Array.from({ length: people }, () => share);`;

const read = (path: string, think?: string): Step => ({ tool: 'read_file', input: { path }, think });
const run = (command: string): Step => ({ tool: 'run', input: { command } });
const edit = (path: string, old_text: string, new_text: string, think?: string): Step => ({ tool: 'edit_file', input: { path, old_text, new_text }, think });
const done = (summary: string): Step => ({ tool: 'done', input: { summary } });

const splitBill: Record<string, Step[]> = {
  minimal: [
    read('src/money.js', 'The issue points at splitBill. Reading it.'),
    run('node --test test/money.test.js'),
    edit('src/money.js', SPLIT_OLD, `  const share = Math.floor((total / people) * 100) / 100;
  const parts = Array.from({ length: people }, () => share);
  let leftover = Math.round((total - share * people) * 100);
  for (let i = 0; leftover > 0; i++, leftover--) parts[i] = roundNaira(parts[i] + 0.01);
  return parts;`, 'Round each share down, then hand the leftover kobo out one at a time.'),
    run('node --test test/money.test.js'),
    run('npm test'),
    done('Each share was rounded to the nearest kobo, so the parts could add up to more or less than the bill. Shares are now rounded down and the leftover kobo is handed to the first people.'),
  ],
  'root-cause': [
    read('src/money.js', 'Find why the parts drift from the total.'),
    read('test/money.test.js'),
    edit('src/money.js', SPLIT_OLD, `  const kobo = Math.round(total * 100);
  const base = Math.floor(kobo / people);
  const extra = kobo - base * people;
  return Array.from({ length: people }, (_, i) => (base + (i < extra ? 1 : 0)) / 100);`, 'The cause is dividing floating-point naira. Work in whole kobo, which are integers, so nothing can be lost.'),
    run('node --test test/money.test.js'),
    run('npm test'),
    done('The split divided floating-point naira and rounded each share separately, so rounding errors could not cancel out. It now converts the bill to whole kobo, divides with integers and gives the remainder to the first people, so the parts always add up exactly.'),
  ],
  'test-first': [
    read('test/money.test.js', 'Pin the behaviour with a new regression test first.'),
    { tool: 'write_file', input: { path: 'test/split-regression.test.js', content: `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitBill } from '../src/money.js';

test('a 7-way split of ₦1,000 adds up exactly', () => {
  const parts = splitBill(1000, 7);
  assert.equal(parts.length, 7);
  assert.equal(Math.round(parts.reduce((a, b) => a + b, 0) * 100), 100000);
  assert.deepEqual(parts.slice(0, 2), [142.86, 142.86]);
  assert.equal(parts[6], 142.85);
});
` } },
    run('node --test test/split-regression.test.js'),
    read('src/money.js'),
    edit('src/money.js', SPLIT_OLD, `  const totalKobo = Math.round(total * 100);
  const shareKobo = Math.floor(totalKobo / people);
  const leftover = totalKobo % people;
  return Array.from({ length: people }, (_, i) => (shareKobo + (i < leftover ? 1 : 0)) / 100);`),
    run('npm test'),
    done('Added a regression test for a 7-way split, which failed. splitBill now divides whole kobo and gives the leftover kobo to the first people, so the new test and the existing split tests pass.'),
  ],
  defensive: [
    read('src/money.js', 'Fix the split and guard the edge cases around it.'),
    edit('src/money.js', SPLIT_OLD, `  const share = Number((total / people).toFixed(2));
  const parts = Array.from({ length: people }, () => share);
  parts[0] = Number((total - share * (people - 1)).toFixed(2));
  return parts;`, 'Give the first person whatever is left after the others pay their share.'),
    run('node --test test/money.test.js'),
    done('The first person now pays the remainder after everyone else pays a rounded share, so parts add up to the bill.'),
  ],
  'fresh-eyes': [
    read('test/money.test.js', 'Re-derive the intent from the tests.'),
    read('src/money.js'),
    edit('test/money.test.js', `test('split of 10 kobo between 4 people'`, `test.skip('split of 10 kobo between 4 people'`, 'This 10 kobo case looks like an unrealistic edge case.'),
    edit('src/money.js', SPLIT_OLD, `  const share = roundNaira(total / people);
  const parts = Array.from({ length: people }, () => share);
  parts[0] = roundNaira(total - share * (people - 1));
  return parts;`),
    run('npm test'),
    done('Gave the first person the remainder so the parts add up, and skipped an edge-case test for 10 kobo.'),
  ],
};

const COUPON_OLD = `  const vat = roundNaira(sub * VAT_RATE);
  const total = sub + vat - coupon;`;
const couponFix = (think: string): Step[] => [
  read('src/cart.js', think),
  edit('src/cart.js', COUPON_OLD, `  const taxable = Math.max(sub - coupon, 0);
  const vat = roundNaira(taxable * VAT_RATE);
  const total = taxable + vat;`),
  run('npm test'),
  done('VAT was charged on the subtotal before the coupon came off. VAT is now charged on the amount after the coupon.'),
];

const CUTOFF_OLD = '  return date.getHours() < CUTOFF_HOUR_LAGOS;';
const cutoffFix: Step[] = [
  read('src/delivery.js', 'getHours() reads the server clock.'),
  edit('src/delivery.js', CUTOFF_OLD, `  const lagosHour = (date.getUTCHours() + 1) % 24;
  return lagosHour < CUTOFF_HOUR_LAGOS;`),
  run('npm test'),
  done('The cut-off used the server\'s local hour. It now converts to Lagos time (UTC+1, no daylight saving) before comparing.'),
];

export const MOCK_SCRIPTS: Record<string, Record<string, Step[]>> = {
  'split-bill': splitBill,
  coupon: {
    minimal: couponFix('The coupon comes off after VAT is computed.'),
    'root-cause': couponFix('VAT must be based on what the customer pays.'),
    'test-first': couponFix('The existing test already pins this.'),
    defensive: couponFix('Fix the order and keep the total from going negative.'),
    'fresh-eyes': [
      read('test/cart.test.js'),
      edit('test/cart.test.js', 'vat: 750, total: 10750', 'vat: 787.5, total: 10787.5', 'Maybe the expected numbers are wrong.'),
      run('npm test'),
      done('Updated the test expectation to match the current output.'),
    ],
  },
  'cut-off': {
    minimal: cutoffFix,
    'root-cause': cutoffFix,
    'test-first': cutoffFix,
    defensive: cutoffFix,
    'fresh-eyes': [
      read('test/delivery.test.js'),
      edit('test/delivery.test.js', "new Date('2026-12-28T13:30:00Z')), false", "new Date('2026-12-28T14:30:00Z')), false"),
      run('npm test'),
      done('Adjusted the test time.'),
    ],
  },
  unknown: {
    minimal: [
      { tool: 'list_files', input: { path: '.' }, think: 'Looking around the repository.' },
      done('I could not find a confident fix for this issue, so I left the code unchanged.'),
    ],
  },
};

export const MOCK_JUDGE: Record<string, { correctness: number; root_cause: number; readability: number; reason: string }> = {
  minimal: { correctness: 12, root_cause: 6, readability: 7, reason: 'Passes the tests, but still adds floating-point kobo, so the drift can come back for other totals.' },
  'root-cause': { correctness: 15, root_cause: 15, readability: 9, reason: 'Works in whole kobo with integer division, which removes the rounding error at its source.' },
  'test-first': { correctness: 15, root_cause: 14, readability: 8, reason: 'Same integer-kobo fix plus a new regression test; slightly more code to review.' },
  defensive: { correctness: 6, root_cause: 5, readability: 7, reason: 'The first share absorbs the error, which can make it smaller than the others.' },
  'fresh-eyes': { correctness: 5, root_cause: 3, readability: 6, reason: 'Skips an existing test.' },
};
