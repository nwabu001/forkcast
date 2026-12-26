import { useMemo } from 'react';

interface Line { kind: 'add' | 'del' | 'ctx' | 'hunk'; text: string; a?: number; b?: number }
interface File { path: string; status: 'added' | 'deleted' | 'modified'; lines: Line[]; adds: number; dels: number }

export function parseUnified(diff: string): File[] {
  const files: File[] = []; let f: File | null = null; let a = 0; let b = 0;
  for (const raw of diff.split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    if (head) { f = { path: head[2], status: 'modified', lines: [], adds: 0, dels: 0 }; files.push(f); continue; }
    if (!f) continue;
    if (raw.startsWith('new file mode')) { f.status = 'added'; continue; }
    if (raw.startsWith('deleted file mode')) { f.status = 'deleted'; continue; }
    if (raw.startsWith('index ') || raw.startsWith('--- ') || raw.startsWith('+++ ') || raw.startsWith('similarity') || raw.startsWith('rename ')) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) { a = Number(h[1]); b = Number(h[2]); f.lines.push({ kind: 'hunk', text: raw }); continue; }
    if (raw.startsWith('+')) { f.lines.push({ kind: 'add', text: raw.slice(1), b: b++ }); f.adds++; }
    else if (raw.startsWith('-')) { f.lines.push({ kind: 'del', text: raw.slice(1), a: a++ }); f.dels++; }
    else if (raw.startsWith(' ') || raw === '') { if (raw === '' && f.lines.length === 0) continue; f.lines.push({ kind: 'ctx', text: raw.slice(1), a: a++, b: b++ }); }
  }
  return files;
}

export function DiffView({ diff, empty = 'No changes.' }: { diff: string | null; empty?: string }) {
  const files = useMemo(() => parseUnified(diff ?? ''), [diff]);
  if (!files.length) return <p className="text-muted text-[13px] p-4">{empty}</p>;
  return (
    <div className="space-y-3">
      {files.map((f) => (
        <div key={f.path} className="rounded-lg border border-line overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-3 py-2 bg-surface-2 border-b border-line text-[12.5px]">
            <span className="font-mono truncate min-w-0">{f.path}</span>
            <span className="shrink-0 font-mono tnum"><span className="text-green">+{f.adds}</span> <span className="text-ember">−{f.dels}</span>{f.status !== 'modified' && <span className="ml-2 text-muted">{f.status}</span>}</span>
          </div>
          <div className="overflow-x-auto scroll-thin" tabIndex={0} role="region" aria-label={`Changes in ${f.path}`}>
            <table className="w-full font-mono text-[12px] leading-[1.6] border-collapse">
              <tbody>
                {f.lines.map((l, i) => l.kind === 'hunk' ? (
                  <tr key={i}><td colSpan={3} className="px-3 py-0.5 text-muted bg-surface-2/60 select-none">{l.text}</td></tr>
                ) : (
                  <tr key={i} style={{ background: l.kind === 'add' ? 'var(--diff-add)' : l.kind === 'del' ? 'var(--diff-del)' : undefined }}>
                    <td className="w-10 text-right pr-2 pl-2 text-muted select-none tnum align-top">{l.a ?? ''}</td>
                    <td className="w-10 text-right pr-2 text-muted select-none tnum align-top">{l.b ?? ''}</td>
                    <td className="pl-2 pr-4 whitespace-pre align-top">
                      <span className={`select-none inline-block w-3 ${l.kind === 'add' ? 'text-green' : l.kind === 'del' ? 'text-ember' : 'text-transparent'}`}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>{l.text}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}
