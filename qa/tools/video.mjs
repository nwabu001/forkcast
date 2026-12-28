// Records the narrated, captioned 1080p demo from a finished forecast's exported replay.
//   node qa/tools/video.mjs --site https://<project>.pages.dev --token <share token> --out media/demo
//     [--dash http://localhost:8080]  also films New forecast and Connectors on the private dashboard. Starts nothing.
//     [--code github.com/owner/repo]  shown on the end card
//     [--voice am_michael]            Kokoro voice, at normal speed
//     [--rehearsal]                   allows a simulated forecast, and stamps every frame as a rehearsal
// Every number spoken or shown comes from the forecast's own record. The voice is made first with Kokoro (KOKORO_DIR = the
// folder with its .venv and models), so each scene lasts as long as its line. Needs ffmpeg, Chrome (CHROME_PATH) and playwright-core
// (PLAYWRIGHT_CORE = its folder, if it isn't installed here).
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module'; import { execFileSync, spawnSync } from 'node:child_process';
const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? undefined : process.argv[i + 1]; };
const site = arg('site')?.replace(/\/$/, ''); const token = arg('token'); const out = arg('out') ?? 'media/demo'; const dash = arg('dash')?.replace(/\/$/, '');
const rehearsal = process.argv.includes('--rehearsal');
if (!site || !token) { console.error('Needs --site and --token.'); process.exit(1); }
const require = createRequire(process.env.PLAYWRIGHT_CORE ? path.join(process.env.PLAYWRIGHT_CORE, 'package.json') : import.meta.url);
const { chromium } = require('playwright-core');

// ---- The facts, from the record ----
const run = await (await fetch(`${site}/data/runs/${token}.json`)).json();
if (run.simulated && !rehearsal) { console.error('This forecast used the simulated model. Record a real one, or pass --rehearsal.'); process.exit(1); }
const name = Object.fromEntries(run.strategies.map((s) => [s.id, s.name]));
const ran = run.futuresDetail.filter((f) => f.status !== 'skipped'); const green = ran.filter((f) => ['passed', 'winner'].includes(f.status));
const cheats = ran.filter((f) => f.status === 'disqualified'); const winner = ran.find((f) => f.n === run.winner);
const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];
const iso = (t) => new Date(/Z$|[+-]\d\d:\d\d$/.test(t) ? t : `${t.replace(' ', 'T')}Z`).getTime();
const secs = Math.round((iso(run.finishedAt) - iso(run.startedAt)) / 1000); const took = secs < 90 ? `${secs} seconds` : `${Math.round(secs / 60)} minutes`;
const list = [...new Set(ran.map((f) => name[f.strategy] ?? f.strategy))].map((s) => s.toLowerCase()); const strategies = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
const onSprites = run.driver === 'sprites'; const computer = onSprites ? 'Fly.io Sprite' : 'computer';

// ---- What is said, and shown as captions. *Stars* highlight. A second string is the spoken version, where it must differ. ----
const low = (n) => (words[n] ?? String(n)).toLowerCase(); const by = (f) => (name[f.strategy] ?? f.strategy).toLowerCase();
const connectors = dash ? await (await fetch(`${dash}/api/connectors`)).json() : null;
const lines = {
  title: ['', 'This is Forkcast. Every bug, fixed in forked futures.'],
  problem: ['', 'A.I. coding agents get one shot at a bug. What if every attempt started from the exact same computer?'],
  ...(dash && { bug: [`Point Forkcast at a bug: *${run.title}*.`, 'You point Forkcast at a bug, and at the command that shows it.'],
    lanes: [run.lanes === 1 ? 'It runs on *free plans*, so the futures take turns.' : `*${run.lanes} futures* run at a time.`] }),
  replay: [`${rehearsal ? 'A' : 'A real'} forecast, replayed. The run took *${took}*.`, `A ${rehearsal ? 'rehearsal' : 'real'} forecast, replayed.`],
  checkpoint: [`It reproduces the failure once, on a ${computer}, then *checkpoints the whole machine*.`],
  forks: [`Each future is a *fork of that checkpoint*, with its own strategy: ${strategies}.`],
  tests: ['Each one edits real files and runs the *real tests*. Then its computer is removed.'],
  result: [`*${words[green.length] ?? green.length} of ${low(ran.length)}* futures passed every check.${cheats.length ? ` ${words[cheats.length]} broke the test rules and ${cheats.length === 1 ? 'was' : 'were'} disqualified.` : ''}`],
  ...(winner && { winner: [`The judge scores *evidence first*, then reviews the code. Winner: *${by(winner)}*.`, `The judge scores evidence first, then reviews the code. The winner is ${by(winner)}.`],
    evidence: ['The proof is the test output, *not the agent\'s word*.'],
    report: ['The report shows *every alternative*, and why it lost.'],
    ...(run.prUrl && { pr: ['One click turned the winner into a *real pull request*, report included.'] }) }),
  ...(connectors && { keys: [connectors.tokenFallback ? 'The model and GitHub are reached through *Sprites connectors*. The futures hold no keys.' : 'The model, GitHub and the Sprites API all go through *Sprites connectors*. *No key touches a Sprite.*'] }),
  end: ['', 'Forkcast. Merge the one that passes.'],
};
const spoken = ([shown, said]) => (said ?? shown).replaceAll('*', '').replaceAll('Fly.io', 'Fly dot I O').replaceAll('API', 'A.P.I.');

// ---- Make the voice before filming ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forkcast-video-')); const frames = []; const cues = [];
const kokoro = process.env.KOKORO_DIR ?? path.join(os.homedir(), '.local', 'kokoro');
fs.writeFileSync(path.join(dir, 'narration.json'), JSON.stringify(Object.entries(lines).map(([id, l]) => ({ id, text: spoken(l) }))));
execFileSync(path.join(kokoro, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'])),
  [new URL('./tts_kokoro.py', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), kokoro, path.join(dir, 'narration.json'), path.join(dir, 'voice'), arg('voice') ?? 'am_michael', '1.0'], { stdio: 'inherit' });
/** The samples of a 16-bit mono WAV, found by its data chunk. */
const wav = (file) => { const b = fs.readFileSync(file); const d = b.indexOf('data', 12, 'latin1'); return { rate: b.readUInt32LE(24), pcm: b.subarray(d + 8, d + 8 + b.readUInt32LE(d + 4)) }; };
const voice = Object.fromEntries(Object.keys(lines).map((id) => [id, wav(path.join(dir, 'voice', `${id}.wav`))]));

// ---- Browser, pointer, captions ----
const ctx = await chromium.launchPersistentContext(path.join(dir, 'profile'), { executablePath: process.env.CHROME_PATH || undefined, headless: true, viewport: null, colorScheme: 'dark',
  args: ['--force-device-scale-factor=1.5', '--window-size=1296,815', '--hide-scrollbars'] });
await ctx.addInitScript((stamp) => {
  if (window !== top) return;
  const add = () => {
    // Built without innerHTML or <style>, so it also works on pages with a strict content policy, such as GitHub.
    const css = new CSSStyleSheet(); css.replaceSync(`#fcv-cap{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483646;background:rgba(8,13,24,.94);color:#fff;font:600 25px/1.35 Inter,system-ui,sans-serif;padding:13px 24px;border-radius:12px;width:max-content;max-width:1080px;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.12)}#fcv-cap:empty{display:none}#fcv-cap b{color:#3EE3A0;font-weight:650}#fcv-cur{position:fixed;left:-60px;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(62,227,160,.35);border:2px solid #3EE3A0;z-index:2147483647;pointer-events:none}#fcv-stamp{position:fixed;right:14px;top:14px;z-index:2147483647;background:#F2B84B;color:#1A1200;font:700 15px Inter,system-ui,sans-serif;padding:6px 12px;border-radius:8px}`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
    for (const id of ['fcv-cap', 'fcv-cur', ...(stamp ? ['fcv-stamp'] : [])]) { const d = document.createElement('div'); d.id = id; if (id === 'fcv-stamp') d.textContent = stamp; document.documentElement.append(d); }
    addEventListener('mousemove', (e) => { const k = document.getElementById('fcv-cur'); k.style.left = `${e.clientX}px`; k.style.top = `${e.clientY}px`; }, true);
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', add) : add();
}, rehearsal ? 'REHEARSAL · simulated model' : '');
const p = ctx.pages()[0] ?? await ctx.newPage(); const wait = (ms) => p.waitForTimeout(ms);
/** Starts a line's voice now, and waits until it ends. `least` keeps a scene up longer. */
const say = async (id, least = 0) => { cues.push([id, Date.now() / 1000]); await wait(Math.max(least, voice[id].pcm.length / 2 / voice[id].rate * 1000 + 100)); };
/** Shows a line's caption while it is spoken. */
const cap = async (id, least) => { const text = lines[id][0];
  await p.evaluate((t) => { const c = document.getElementById('fcv-cap'); if (!c) return; c.replaceChildren(...t.split('*').map((s, i) => { if (i % 2 === 0) return s; const b = document.createElement('b'); b.textContent = s; return b; })); }, text);
  await say(id, least);
};
let at = { x: 640, y: 330 };
const glide = async (loc, click = true) => {
  await loc.scrollIntoViewIfNeeded(); const b = await loc.boundingBox(); const to = { x: b.x + Math.min(b.width / 2, 160), y: b.y + b.height / 2 };
  for (let i = 1; i <= 24; i++) { const e = (i / 24) ** 2 * (3 - i / 12); await p.mouse.move(at.x + (to.x - at.x) * e, at.y + (to.y - at.y) * e); await wait(16); }
  at = to; await wait(200); if (click) await p.mouse.click(to.x, to.y);
};
const scrollTo = async (loc, top = 90) => { await loc.evaluate((el, t) => scrollTo({ top: el.getBoundingClientRect().top + scrollY - t, behavior: 'smooth' }), top); await wait(900); };
const logo = fs.readFileSync(new URL('../../brand/forkcast-mark-dark.svg', import.meta.url), 'utf8'); const font = fs.readFileSync(new URL('../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', import.meta.url)).toString('base64');
const card = async (inner, id) => { await p.setContent(`<style>@font-face{font-family:Inter;src:url(data:font/woff2;base64,${font});font-weight:100 900}body{margin:0;height:100vh;display:grid;place-items:center;text-align:center;background:radial-gradient(circle at 78% 8%,#14304A,#0B1220 65%);font-family:Inter,sans-serif;color:#fff;letter-spacing:-.02em}i{font-style:normal;color:#3EE3A0}u{text-decoration:none;color:#F2685B}svg{width:120px;height:120px}</style>${inner}${rehearsal ? '<div style="position:fixed;right:14px;top:14px;background:#F2B84B;color:#1A1200;font:700 15px Inter;padding:6px 12px;border-radius:8px">REHEARSAL · simulated model</div>' : ''}`); await wait(id ? 350 : 300); if (id) await say(id); };

// ---- Record real frames with their times ----
const cdp = await ctx.newCDPSession(p);
cdp.on('Page.screencastFrame', (f) => { const file = path.join(dir, `${String(frames.length).padStart(6, '0')}.jpg`); fs.writeFileSync(file, Buffer.from(f.data, 'base64')); frames.push([file, f.metadata.timestamp]); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
await p.goto(`${site}/robots.txt`); await card('');
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 93, maxWidth: 1944, maxHeight: 1223 });

await card(`<div>${logo}<div style="font-size:80px;font-weight:650;margin-top:14px">forkcast</div><div style="font-size:31px;color:#C9D3E3;margin-top:8px">Every bug, fixed in forked futures.</div></div>`, 'title');
await card('<div style="font-size:46px;font-weight:600;line-height:1.3;max-width:1000px">AI coding agents get <u>one shot</u> at a bug.<br>What if every attempt started from<br><i>the exact same computer</i>?</div>', 'problem');
if (dash) {
  await p.goto(`${dash}/new`); await p.getByRole('heading', { name: 'New forecast' }).waitFor(); await p.getByText('Checking the model').waitFor({ state: 'detached' });
  if (!run.local) { await glide(p.getByPlaceholder('owner/name')); await p.keyboard.type(run.repo, { delay: 35 }); }
  await cap('bug'); await scrollTo(p.getByText('Number of futures').first(), 220);
  await cap('lanes');
}
await p.goto(`${site}/s/${token}`); await p.getByRole('button', { name: 'Skip replay' }).waitFor({ timeout: 15000 });
await cap('replay');
await cap('checkpoint');
await cap('forks');
await cap('tests');
await p.getByRole('button', { name: 'Replay', exact: true }).waitFor({ timeout: 60000 });
await cap('result');
if (winner) {
  await scrollTo(p.getByText(/Winner · future/).first());
  await cap('winner');
  await glide(p.getByRole('tab', { name: 'Evidence' })); await cap('evidence');
  await glide(p.getByRole('tab', { name: 'Forecast report' })); await cap('report');
  if (run.prUrl) { await p.goto(run.prUrl); await wait(1200); await cap('pr'); }
}
if (dash) {
  await p.goto(`${dash}/connectors`); await p.getByRole('heading', { name: 'Connectors' }).waitFor(); await wait(800);
  await cap('keys'); }
await card(`<div>${logo}<div style="font-size:64px;font-weight:650;margin-top:10px">Merge the one that passes.</div><div style="font-size:25px;color:#C9D3E3;margin-top:20px">${arg('code') ?? ''}</div><div style="font-size:21px;color:#8B98AD;margin-top:22px">Built on Fly.io Sprites and Sprites connectors</div></div>`, 'end'); await wait(900);
const end = Date.now() / 1000; await cdp.send('Page.stopScreencast'); await ctx.close();

// ---- Encode ----
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(path.join(dir, 'list.txt'), `${frames.map(([f, t], i) => `file '${path.basename(f)}'\nduration ${Math.max(0.001, (frames[i + 1]?.[1] ?? Math.max(end, t + 0.04)) - t).toFixed(4)}`).join('\n')}\nfile '${path.basename(frames.at(-1)[0])}'\n`);
// Each line sits where its scene started, on the same clock as the frames. Then one steady gain to -16 LUFS, with peaks limited.
const rate = voice.title.rate; const track = Buffer.alloc(Math.ceil((end - frames[0][1]) * rate) * 2);
for (const [id, t] of cues) voice[id].pcm.copy(track, Math.max(0, Math.round((t - frames[0][1]) * rate)) * 2);
fs.writeFileSync(path.join(dir, 'voice.pcm'), track); const pcm = ['-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', 'voice.pcm'];
const heard = Number(/"input_i"\s*:\s*"([-\d.]+)"/.exec(spawnSync('ffmpeg', [...pcm, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], { cwd: dir, encoding: 'utf8' }).stderr)?.[1]);
if (!Number.isFinite(heard)) throw new Error('The narration came out silent.');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-i', 'list.txt', ...pcm, '-af', `volume=${(-16 - heard).toFixed(1)}dB,aresample=192000,alimiter=limit=0.7:level=disabled`, '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', '-vf', 'fps=30,scale=1920:-2,crop=1920:1080:0:0,format=yuv420p', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', path.resolve(`${out}.mp4`)], { cwd: dir });
fs.rmSync(dir, { recursive: true, force: true });
console.log(`${out}.mp4: ${Math.round(end - frames[0][1])} s, ${frames.length} frames, ${rehearsal ? 'REHEARSAL' : 'real forecast'}`);
