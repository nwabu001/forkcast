import { useMemo } from 'react';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
function inline(s: string) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
}

/** A small, safe Markdown renderer for Forecast reports (escapes all HTML; only &lt;details&gt; blocks are rebuilt). */
export function renderMarkdown(md: string): string {
  const out: string[] = []; const lines = md.split('\n'); let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const fence = /^(`{3,})(\w*)$/.exec(l);
    if (fence) { const body: string[] = []; i++; while (i < lines.length && lines[i] !== fence[1]) body.push(lines[i++]); i++; out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`); continue; }
    if (/^<details>/.test(l)) { const sum = /<summary>(.*)<\/summary>/.exec(l); out.push(`<details><summary>${inline(sum?.[1] ?? 'Details')}</summary>`); i++; continue; }
    if (/^<\/details>/.test(l)) { out.push('</details>'); i++; continue; }
    if (/^#{1,6} /.test(l)) { const lvl = Math.min(3, Math.max(2, l.indexOf(' '))); out.push(`<h${lvl}>${inline(l.replace(/^#+ /, ''))}</h${lvl}>`); i++; continue; }
    if (/^---+$/.test(l)) { out.push('<hr/>'); i++; continue; }
    if (l.startsWith('> ')) { out.push(`<blockquote>${inline(l.slice(2))}</blockquote>`); i++; continue; }
    if (l.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].startsWith('|')) { rows.push(lines[i].split('|').slice(1, -1).map((c) => c.trim())); i++; }
      const [h, , ...body] = rows;
      out.push(`<div style="overflow-x:auto"><table><thead><tr>${h.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^- /.test(l)) { const items: string[] = []; while (i < lines.length && /^- /.test(lines[i])) items.push(`<li>${inline(lines[i++].slice(2))}</li>`); out.push(`<ul>${items.join('')}</ul>`); continue; }
    if (l.trim()) out.push(`<p>${inline(l)}</p>`);
    i++;
  }
  return out.join('\n');
}

export function Markdown({ source }: { source: string }) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  return <div className="prose-report text-[13.5px]" dangerouslySetInnerHTML={{ __html: html }} />;
}
