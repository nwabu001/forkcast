// Usage: node shots.mjs <outDir> <baseUrl> <name>=<path>[@<waitMs>] ...
// Browser: set CHROME_PATH, or install Playwright's Chromium (npx playwright install chromium).
import { chromium as pw } from 'playwright';
import fs from 'node:fs';
const [out, base, ...pages] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await pw.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
const errors = [];
for (const theme of (process.env.THEMES ?? 'dark').split(',')) for (const [w, h, tag] of [[1440, 900, 'desktop'], [375, 812, 'phone']]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: tag === 'phone' ? 2 : 1, colorScheme: theme });
  await ctx.addInitScript((t) => localStorage.setItem('fc-theme', t), theme);
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${tag} ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${tag} pageerror ${e.message}`));
  for (const spec of pages) {
    const [name, rest] = spec.split('='); const [path, wait] = rest.split('@');
    await p.goto(base + path, { waitUntil: 'load' }).catch((e) => errors.push(`${name}: ${e.message}`));
    await p.waitForTimeout(Number(wait ?? 1200));
    await p.screenshot({ path: `${out}/${name}-${tag}-${theme}.png`, fullPage: true });
  }
  await ctx.close();
}
await b.close();
console.log(errors.length ? 'CONSOLE ERRORS:\n' + errors.join('\n') : 'no console errors');
