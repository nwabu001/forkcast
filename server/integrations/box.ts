import type { Gateway } from '../gateway.ts';
import { HttpError } from '../util.ts';

/**
 * Box through the Box Sprites connector (Hack-mas partner add-on).
 * - Context: text files in a repo's linked Box folder (specs, design notes, runbooks) are given to every future.
 * - Archive: each finished Forecast report is saved into that folder, so the team keeps a record of what the agent tried.
 */
export interface BoxDoc { id: string; name: string; text: string }

const TEXT = /\.(md|markdown|txt|rst|adoc|json|ya?ml|csv)$/i;

export class Box {
  private gw: Gateway;
  constructor(gw: Gateway) { this.gw = gw; }

  async available() { return Boolean(await this.gw.base('box')); }

  async folderName(folderId: string): Promise<string> {
    const r = await this.gw.fetch('box', `/2.0/folders/${encodeURIComponent(folderId)}?fields=name`);
    if (!r.ok) throw new HttpError(r.status, await r.text(), 'Reading the Box folder');
    return ((await r.json()) as { name: string }).name;
  }

  /** Up to `max` text documents from the folder, each cut to `perDoc` characters. */
  async context(folderId: string, max = 6, perDoc = 6000): Promise<BoxDoc[]> {
    const r = await this.gw.fetch('box', `/2.0/folders/${encodeURIComponent(folderId)}/items?fields=id,name,type,size&limit=100`);
    if (!r.ok) throw new HttpError(r.status, await r.text(), 'Listing the Box folder');
    const items = ((await r.json()) as { entries: { id: string; name: string; type: string; size: number }[] }).entries;
    const files = items.filter((e) => e.type === 'file' && TEXT.test(e.name) && !e.name.startsWith('forkcast-report-')).slice(0, max);
    const docs: BoxDoc[] = [];
    for (const f of files) {
      const c = await this.gw.fetch('box', `/2.0/files/${f.id}/content`, { redirect: 'follow' });
      if (!c.ok) continue;
      docs.push({ id: f.id, name: f.name, text: (await c.text()).slice(0, perDoc) });
    }
    return docs;
  }

  /** Save a report as a new file in the folder. Returns the Box file id. */
  async archive(folderId: string, fileName: string, markdown: string): Promise<string> {
    const form = new FormData();
    form.append('attributes', JSON.stringify({ name: fileName, parent: { id: folderId } }));
    form.append('file', new Blob([markdown], { type: 'text/markdown' }), fileName);
    const r = await this.gw.fetch('box', '/2.0/files/content', { method: 'POST', body: form });
    if (!r.ok) throw new HttpError(r.status, await r.text(), 'Saving the report to Box');
    return ((await r.json()) as { entries: { id: string }[] }).entries[0].id;
  }
}
