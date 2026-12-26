// Browser: set CHROME_PATH, or install Playwright's Chromium (npx playwright install chromium).
import { chromium as pw } from 'playwright';
const [html, out] = process.argv.slice(2);
const b = await pw.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await p.goto('file://' + html, { waitUntil: 'load' }); await p.waitForTimeout(800);
await p.pdf({ path: `${out}/forkcast-deck.pdf`, width: '1920px', height: '1080px', printBackground: true });
const n = await p.locator('section.slide').count();
for (let i = 0; i < n; i++) await p.locator('section.slide').nth(i).screenshot({ path: `${out}/slide-${i + 1}.png` });
await b.close(); console.log(n, 'slides');
