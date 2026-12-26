// Browser: set CHROME_PATH, or install Playwright's Chromium (npx playwright install chromium).
import { chromium as pw } from 'playwright';
import fs from 'node:fs';
const base = 'http://localhost:8080'; const out = process.argv[2]; const logo = fs.readFileSync(process.argv[3], 'utf8');
fs.mkdirSync(out, { recursive: true });
const b = await pw.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
const W = 1920, H = 1080;
const ctx = await b.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: out, size: { width: W, height: H } } });
await ctx.addInitScript(() => {
  localStorage.setItem('fc-theme', 'dark');
  const add = () => {
    if (document.getElementById('cap')) return;
    const st = document.createElement('style');
    st.textContent = `#cap{position:fixed;left:50%;bottom:44px;transform:translateX(-50%);z-index:9999;background:rgba(6,10,18,.88);color:#fff;font:600 30px/1.3 "Inter Variable",Inter,sans-serif;padding:16px 28px;border-radius:14px;max-width:1300px;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.45);transition:opacity .3s;border:1px solid rgba(255,255,255,.08)}#cap:empty{opacity:0}#cap b{color:#3EE3A0}#cur{position:fixed;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:rgba(62,227,160,.35);border:2px solid #3EE3A0;z-index:9998;pointer-events:none;transition:left .5s ease,top .5s ease}`;
    document.head.appendChild(st);
    const c = document.createElement('div'); c.id = 'cap'; document.body.appendChild(c);
    const k = document.createElement('div'); k.id = 'cur'; k.style.left = '-50px'; document.body.appendChild(k);
    document.addEventListener('mousemove', (e) => { k.style.left = e.clientX + 'px'; k.style.top = e.clientY + 'px'; }, true);
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', add) : add();
});
const p = await ctx.newPage();
const cap = async (html, ms = 0) => { await p.evaluate((h) => { const c = document.getElementById('cap'); if (c) c.innerHTML = h; }, html); if (ms) await p.waitForTimeout(ms); };
const click = async (loc) => { const bb = await loc.boundingBox(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 12 }); await p.waitForTimeout(450); await loc.click(); };
const card = (inner) => `data:text/html;charset=utf-8,${encodeURIComponent(`<html><body style="margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 75% 10%,#14304A,#0B1220 70%);font-family:Inter,sans-serif;color:#fff">${inner}</body></html>`)}`;

// 1. Title card
await p.goto(card(`<div style="text-align:center"><div style="width:180px;margin:0 auto">${logo}</div><div style="font-size:96px;font-weight:650;letter-spacing:-.03em;margin-top:24px">forkcast</div><div style="font-size:40px;color:#C9D3E3;margin-top:12px">Every bug, fixed in parallel futures.</div></div>`));
await p.waitForTimeout(3200);
// 2. Problem
await p.goto(card(`<div style="text-align:center;max-width:1300px;font-size:58px;font-weight:600;line-height:1.25">AI coding agents get <span style="color:#F2685B">one shot</span> at a bug.<br/>What if they got <span style="color:#3EE3A0">five</span>, on five real computers, at once?</div>`));
await p.waitForTimeout(3800);
// 3. Overview
await p.goto(base + '/'); await p.getByRole('heading', { name: 'Overview' }).waitFor();
await cap('This shop library splits bills wrong: <b>₦100</b> three ways comes to ₦99.99.', 3200);
await click(p.getByRole('button', { name: 'Run the sample forecast' }).first());
await p.waitForURL(/forecasts/);
await cap('Forkcast <b>reproduces the failure once</b> on a Fly.io Sprite…', 2600);
await p.getByText(/^checkpoint v/).first().waitFor({ timeout: 60000 }).catch(() => {});
await cap('…then <b>checkpoints the whole computer</b> and forks it into five futures.', 3400);
await cap('Each future tries a <b>different strategy</b>: minimal patch, root cause, test first, defensive, fresh eyes.', 4500);
await cap('Every future edits real files and runs the <b>real test suite</b> on its own Sprite.', 4500);
await p.getByText(/Disqualified/).first().waitFor({ timeout: 90000 });
await cap('One future <b>skipped a test</b> to look green. Forkcast disqualified it.', 3800);
await p.getByText(/Winner · future/).waitFor({ timeout: 90000 });
await cap('Three passed. The judge scores <b>evidence first</b>, then reviews the code.', 3600);
const winner = p.getByText(/Winner · future/);
await winner.scrollIntoViewIfNeeded(); await p.mouse.wheel(0, 200); await p.waitForTimeout(600);
await cap('The winner fixes the <b>cause</b>: whole kobo, integer maths, nothing lost.', 4200);
await click(p.getByRole('tab', { name: 'Evidence' }));
await cap('The proof comes from the runs, <b>not the agent\'s word</b>.', 3200);
await click(p.getByRole('tab', { name: 'Forecast report' }));
await cap('One click opens a pull request with this <b>Forecast report</b>, alternatives included.', 4200);
// 4. Connectors
await cap('');
await p.goto(base + '/connectors'); await p.getByText('No keys live on any Sprite.').waitFor();
await cap('And <b>no key ever touches a Sprite</b>: Anthropic, GitHub and the Sprites API all go through connectors.', 5200);
// 5. End card
await p.goto(card(`<div style="text-align:center"><div style="width:140px;margin:0 auto">${logo}</div><div style="font-size:84px;font-weight:650;letter-spacing:-.03em;margin-top:18px">forkcast</div><div style="font-size:36px;color:#3EE3A0;margin-top:10px">Merge the one that passes.</div><div style="font-size:26px;color:#8B98AD;margin-top:36px">Built on Fly.io Sprites and Sprites connectors · #Hackmas</div></div>`));
await p.waitForTimeout(3600);
const v = await p.video().path(); await ctx.close(); await b.close();
fs.renameSync(v, `${out}/raw.webm`); console.log('ok');
