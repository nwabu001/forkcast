/**
 * forkcast run owner/repo#123 [--futures 3] [--repro "npm test -- money"] [--auto]
 * forkcast sample
 * forkcast list
 * forkcast export <id> [<id>…] --out <folder> [--url https://your-site.pages.dev]
 * Talks to a running Forkcast server (FORKCAST_URL, default http://localhost:8080) and streams progress.
 */
const URL_ = (process.env.FORKCAST_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const [cmd, target, ...rest] = process.argv.slice(2);
const flag = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };

async function api<T>(method: string, p: string, body?: unknown): Promise<T> {
  const r = await fetch(URL_ + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json() as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}

async function follow(id: string) {
  console.log(`Forecast ${id}: ${URL_}/forecasts/${id}`);
  const res = await fetch(`${URL_}/api/runs/${id}/events`);
  const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = '';
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = chunk.split('\n').find((l) => l.startsWith('data: '))?.slice(6);
      if (!data || data === '{}') continue;
      const ev = JSON.parse(data) as { kind: string; futureN: number | null; data: Record<string, unknown> };
      const who = ev.futureN ? `  future ${ev.futureN}` : '';
      if (ev.kind === 'phase') { console.log(`▸ ${ev.data.status}: ${ev.data.detail}`); if (['ready', 'shipped', 'failed', 'cancelled'].includes(String(ev.data.status))) return; }
      else if (ev.kind === 'action') console.log(`${who}  ${ev.data.action}`);
      else if (ev.kind === 'log') console.log(`${who}  ${ev.data.level === 'info' ? '' : `[${ev.data.level}] `}${ev.data.text}`);
      else if (ev.kind === 'judged') console.log(`★ ${ev.data.summary}`);
      else if (ev.kind === 'shipped') console.log(`✔ Pull request: ${ev.data.url}`);
    }
  }
}

try {
  if (cmd === 'run' && target) {
    const m = /^([\w.-]+\/[\w.-]+)(?:#(\d+))?$/.exec(target);
    if (!m) throw new Error('Use owner/repo#123');
    const { id } = await api<{ id: string }>('POST', '/api/runs', { repo: m[1], issueNumber: m[2] ? Number(m[2]) : undefined, futures: flag('futures') ? Number(flag('futures')) : undefined, reproCmd: flag('repro'), prompt: flag('prompt'), shipMode: rest.includes('--auto') ? 'auto' : undefined });
    await follow(id);
  } else if (cmd === 'sample') {
    const { id } = await api<{ id: string }>('POST', '/api/runs/sample');
    await follow(id);
  } else if (cmd === 'list') {
    for (const r of await api<{ id: string; status: string; repo: string; title: string }[]>('GET', '/api/runs?limit=20')) console.log(`${r.id}  ${r.status.padEnd(10)} ${r.repo}  ${r.title}`);
  } else if (cmd === 'export' && target) {
    // Reads this machine's database directly, so it works with or without a running server.
    const { exportReplay } = await import('./export.ts');
    const { createApp } = await import('./app.ts');
    const out = flag('out') ?? 'replay';
    const ids = [target, ...rest.slice(0, rest.findIndex((a) => a.startsWith('--')) < 0 ? undefined : rest.findIndex((a) => a.startsWith('--')))];
    const files = exportReplay(createApp(), ids, out, { url: flag('url'), allowSimulated: rest.includes('--allow-simulated') });
    console.log(`Wrote ${files.length} files to ${out}. Pages: ${ids.length} forecast${ids.length === 1 ? '' : 's'}.\nNothing is published yet: look at it first, then upload the folder to a static host.`);
  } else {
    console.log('Usage:\n  forkcast run owner/repo#123 [--futures 3] [--repro "<command>"] [--auto]\n  forkcast sample\n  forkcast list\n  forkcast export <id> [<id>…] --out <folder> [--url <public address>]');
    process.exitCode = cmd ? 1 : 0;
  }
} catch (e) { console.error(`forkcast: ${(e as Error).message}`); process.exitCode = 1; }
