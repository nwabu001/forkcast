import type { SpriteDriver } from '../sprites/driver.ts';
import { REPO_DIR } from '../sprites/driver.ts';
import type { ToolSpec } from '../model/types.ts';
import { clip, shellQuote } from '../util.ts';

export const TOOL_SPECS: ToolSpec[] = [
  { name: 'list_files', description: 'List files under a directory of the repository (respects .gitignore).', input_schema: { type: 'object', properties: { path: { type: 'string', description: 'Directory relative to the repo root. Default "."' }, depth: { type: 'integer', description: 'Max depth, default 3' } } } },
  { name: 'read_file', description: 'Read a file with line numbers. At most 400 lines per call.', input_schema: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer' }, end: { type: 'integer' } }, required: ['path'] } },
  { name: 'search', description: 'Search the repository with a regular expression (ripgrep or grep).', input_schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } },
  { name: 'write_file', description: 'Create or overwrite a whole file.', input_schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'edit_file', description: 'Replace one exact occurrence of old_text with new_text in a file. old_text must appear exactly once.', input_schema: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } },
  { name: 'run', description: 'Run a shell command in the repository root (bash). Output is cut to 16 KB. No network except package registries.', input_schema: { type: 'object', properties: { command: { type: 'string' }, timeout_s: { type: 'integer', description: 'Default 120, max 600' } }, required: ['command'] } },
  { name: 'done', description: 'Finish. Call this once the fix is complete and the tests pass.', input_schema: { type: 'object', properties: { summary: { type: 'string', description: 'Two or three sentences: the cause and the fix.' } }, required: ['summary'] } },
];

export interface ToolOutcome { output: string; isError: boolean; action: string; done?: string; wrote?: string }

function safePath(p: unknown): string {
  const s = String(p ?? '.').replace(/^\.\/+/, '');
  if (s.startsWith('/') || s.split('/').includes('..')) throw new Error(`Path must stay inside the repository: ${s}`);
  return s || '.';
}

/** Run one tool call inside a future's Sprite. Errors become tool results the model can read. */
export async function runTool(driver: SpriteDriver, sprite: string, name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutcome> {
  const repoPath = (p: string) => `${REPO_DIR}/${p}`;
  try {
    switch (name) {
      case 'list_files': {
        const p = safePath(input.path); const depth = Math.min(Number(input.depth ?? 3), 6);
        const r = await driver.exec(sprite, `(git ls-files --cached --others --exclude-standard -- ${shellQuote(p)} 2>/dev/null || find ${shellQuote(p)} -type f) | awk -F/ 'NF<=${depth + (p === '.' ? 0 : p.split('/').length)}' | head -400`, { cwd: REPO_DIR, signal });
        return { output: r.stdout || '(no files)', isError: r.code !== 0, action: `Listing ${p}` };
      }
      case 'read_file': {
        const p = safePath(input.path);
        const text = await driver.readFile(sprite, repoPath(p));
        const lines = text.split('\n');
        const start = Math.max(1, Number(input.start ?? 1)); const end = Math.min(lines.length, Number(input.end ?? start + 399), start + 399);
        const body = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(4)}  ${l}`).join('\n');
        return { output: `${p} (lines ${start}-${end} of ${lines.length})\n${body}`, isError: false, action: `Reading ${p}` };
      }
      case 'search': {
        const pat = String(input.pattern ?? ''); const p = safePath(input.path);
        const r = await driver.exec(sprite, `(command -v rg >/dev/null && rg -n --no-heading -S -e ${shellQuote(pat)} ${shellQuote(p)} || grep -rnE --exclude-dir=node_modules --exclude-dir=.git -e ${shellQuote(pat)} ${shellQuote(p)}) | head -200`, { cwd: REPO_DIR, signal });
        return { output: r.stdout || 'No matches.', isError: false, action: `Searching for ${pat.slice(0, 40)}` };
      }
      case 'write_file': {
        const p = safePath(input.path);
        await driver.writeFile(sprite, repoPath(p), String(input.content ?? ''));
        return { output: `Wrote ${p}.`, isError: false, action: `Writing ${p}`, wrote: p };
      }
      case 'edit_file': {
        const p = safePath(input.path); const oldT = String(input.old_text ?? ''); const newT = String(input.new_text ?? '');
        const raw = await driver.readFile(sprite, repoPath(p));
        // Models write plain newlines. Match and edit with those, and give a Windows-style file its line endings back.
        const crlf = raw.includes('\r\n') && !/(^|[^\r])\n/.test(raw);
        const [text, oldText, newText] = crlf ? [raw, oldT, newT].map((s) => s.replaceAll('\r\n', '\n')) : [raw, oldT, newT];
        const count = oldText ? text.split(oldText).length - 1 : 0;
        if (count !== 1) return { output: `old_text must appear exactly once in ${p}; it appears ${count} times. Read the file again and copy the text exactly.`, isError: true, action: `Editing ${p}` };
        const next = text.replace(oldText, () => newText);
        await driver.writeFile(sprite, repoPath(p), crlf ? next.replaceAll('\n', '\r\n') : next);
        return { output: `Edited ${p}.`, isError: false, action: `Editing ${p}`, wrote: p };
      }
      case 'run': {
        const cmd = String(input.command ?? ''); const t = Math.min(Number(input.timeout_s ?? 120), 600);
        const r = await driver.exec(sprite, cmd, { cwd: REPO_DIR, timeoutMs: t * 1000, signal });
        return { output: clip(`$ ${cmd}\nexit code ${r.code}\n${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`), isError: false, action: `Running ${cmd.slice(0, 60)}` };
      }
      case 'done':
        return { output: 'Finished.', isError: false, action: 'Finished', done: String(input.summary ?? '') };
      default:
        return { output: `Unknown tool ${name}.`, isError: true, action: `Unknown tool ${name}` };
    }
  } catch (e) {
    return { output: `Error: ${(e as Error).message}`, isError: true, action: `Failed ${name}` };
  }
}
