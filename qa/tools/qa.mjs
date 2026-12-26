// Browser: set CHROME_PATH, or install Playwright's Chromium (npx playwright install chromium).
import { chromium as pw } from 'playwright';
import fs from 'node:fs';
const base = 'http://localhost:8080'; const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const b = await pw.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage(); const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('pageerror', (e) => errors.push(e.message));
const results = { demoRuns: [], axe: {}, errors };
// 1. Demo path three times: overview → Run the sample forecast → winner → Evidence tab → Forecast report tab → Download patch link present.
for (let i = 1; i <= 3; i++) {
  await p.goto(base + '/'); const t0 = Date.now();
  await p.getByRole('button', { name: 'Run the sample forecast' }).first().click();
  await p.waitForURL(/\/forecasts\//);
  await p.getByText(/Winner · future/).waitFor({ timeout: 120000 });
  const t1 = Date.now();
  await p.getByRole('tab', { name: 'Evidence' }).click(); await p.getByText('No new failures').first().waitFor();
  await p.getByRole('tab', { name: 'Forecast report' }).click(); await p.getByText(/futures raced to fix this bug/).waitFor();
  const patch = await p.getByRole('link', { name: /Download patch/ }).getAttribute('href');
  await p.getByRole('button', { name: /Future 5, Fresh eyes/ }).click(); await p.getByText(/Disqualified|Skipped or focused/).first().waitFor();
  await p.keyboard.press('Escape');
  results.demoRuns.push({ run: i, secondsToWinner: (t1 - t0) / 1000, patch: Boolean(patch) });
  await p.screenshot({ path: `${out}/demo-run-${i}.png` });
}
// 2. Keyboard: N opens new forecast; Tab reaches the main action.
await p.goto(base + '/'); await p.getByRole('heading', { name: 'Overview' }).waitFor(); await p.keyboard.press('n'); await p.waitForURL(/\/new$/); results.keyboardN = true;
// 3. Accessibility audit (axe) on every page, both themes.
const axe = fs.readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const url = p.url().replace('/new', '');
const runId = (await (await fetch(base + '/api/runs')).json())[0].id;
for (const theme of ['dark', 'light']) {
  await ctx.addInitScript((t) => localStorage.setItem('fc-theme', t), theme);
  for (const path of ['/', '/new', `/forecasts/${runId}`, '/repos', '/strategies', '/connectors', '/settings']) {
    await p.goto(base + path); await p.waitForTimeout(900);
    await p.addScriptTag({ content: axe });
    const r = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes[0]?.target?.join(' ') })));
    results.axe[`${theme} ${path}`] = r;
  }
}
// 4. Slow and failed network.
await p.route('**/api/overview', async (r) => { await new Promise((x) => setTimeout(x, 2500)); await r.continue(); });
await p.goto(base + '/'); await p.waitForTimeout(500); await p.screenshot({ path: `${out}/state-loading.png` });
await p.unroute('**/api/overview');
await p.route('**/api/overview', (r) => r.abort('failed'));
await p.goto(base + '/'); await p.waitForTimeout(800); await p.screenshot({ path: `${out}/state-network-error.png` });
results.networkErrorShown = await p.getByText('Something went wrong').count() > 0;
await p.unroute('**/api/overview');
await b.close();
fs.writeFileSync(`${out}/qa-results.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify({ demoRuns: results.demoRuns, keyboardN: results.keyboardN, networkErrorShown: results.networkErrorShown, axe: Object.fromEntries(Object.entries(results.axe).map(([k, v]) => [k, v.map((x) => `${x.id}(${x.nodes}) ${x.sample}`)])), errors }, null, 1));
