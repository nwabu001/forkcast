import type { Gateway } from '../gateway.ts';
import { HttpError, retry } from '../util.ts';

export interface Issue { number: number; title: string; body: string; url: string; labels: string[]; state: string }
export interface RepoInfo { fullName: string; defaultBranch: string; private: boolean; url: string; description?: string }
export interface ChangedFile { path: string; status: 'A' | 'M' | 'D'; content?: string }

/** GitHub through the GitHub Sprites connector. Forkcast never merges and never pushes to a default branch. */
export class GitHub {
  private gw: Gateway;
  constructor(gw: Gateway) { this.gw = gw; }

  private async req<T>(method: string, p: string, body?: unknown, what = `GitHub ${method} ${p}`): Promise<T> {
    return retry(async () => {
      const r = await this.gw.fetch('github', p, {
        method,
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'forkcast', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      if (!r.ok) throw new HttpError(r.status, text, what);
      return (text ? JSON.parse(text) : {}) as T;
    });
  }

  async repo(fullName: string): Promise<RepoInfo> {
    const r = await this.req<{ full_name: string; default_branch: string; private: boolean; html_url: string; description: string | null }>('GET', `/repos/${fullName}`);
    return { fullName: r.full_name, defaultBranch: r.default_branch, private: r.private, url: r.html_url, description: r.description ?? undefined };
  }

  async myRepos(): Promise<RepoInfo[]> {
    const r = await this.req<{ full_name: string; default_branch: string; private: boolean; html_url: string; description: string | null }[]>('GET', '/user/repos?per_page=100&sort=pushed');
    return r.map((x) => ({ fullName: x.full_name, defaultBranch: x.default_branch, private: x.private, url: x.html_url, description: x.description ?? undefined }));
  }

  async issue(fullName: string, n: number): Promise<Issue> {
    const r = await this.req<{ number: number; title: string; body: string | null; html_url: string; labels: { name: string }[]; state: string }>('GET', `/repos/${fullName}/issues/${n}`);
    return { number: r.number, title: r.title, body: r.body ?? '', url: r.html_url, labels: r.labels.map((l) => l.name), state: r.state };
  }

  async issues(fullName: string, label?: string): Promise<Issue[]> {
    const q = label ? `&labels=${encodeURIComponent(label)}` : '';
    const r = await this.req<{ number: number; title: string; body: string | null; html_url: string; labels: { name: string }[]; state: string; pull_request?: unknown }[]>('GET', `/repos/${fullName}/issues?state=open&per_page=50${q}`);
    return r.filter((x) => !x.pull_request).map((x) => ({ number: x.number, title: x.title, body: x.body ?? '', url: x.html_url, labels: x.labels.map((l) => l.name), state: x.state }));
  }

  async headSha(fullName: string, branch: string): Promise<string> {
    const r = await this.req<{ object: { sha: string } }>('GET', `/repos/${fullName}/git/ref/heads/${encodeURIComponent(branch)}`);
    return r.object.sha;
  }

  /** Repository snapshot as a .tar.gz. */
  async tarball(fullName: string, sha: string): Promise<Uint8Array> {
    return retry(async () => {
      let r = await this.gw.fetch('github', `/repos/${fullName}/tarball/${sha}`, { headers: { 'user-agent': 'forkcast' }, redirect: 'manual' });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) r = await fetch(r.headers.get('location')!, { signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new HttpError(r.status, await r.text(), `Downloading ${fullName}@${sha.slice(0, 7)}`);
      return new Uint8Array(await r.arrayBuffer());
    });
  }

  /** Commit the changed files on a new branch and open a pull request. Returns the PR URL. */
  async openPullRequest(o: { fullName: string; base: string; baseSha: string; branch: string; title: string; body: string; files: ChangedFile[]; draft: boolean; commitMessage: string }): Promise<string> {
    const tree = [] as { path: string; mode: string; type: string; sha: string | null }[];
    for (const f of o.files) {
      if (f.status === 'D') { tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null }); continue; }
      const blob = await this.req<{ sha: string }>('POST', `/repos/${o.fullName}/git/blobs`, { content: Buffer.from(f.content ?? '', 'utf8').toString('base64'), encoding: 'base64' });
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const baseCommit = await this.req<{ tree: { sha: string } }>('GET', `/repos/${o.fullName}/git/commits/${o.baseSha}`);
    const newTree = await this.req<{ sha: string }>('POST', `/repos/${o.fullName}/git/trees`, { base_tree: baseCommit.tree.sha, tree });
    const commit = await this.req<{ sha: string }>('POST', `/repos/${o.fullName}/git/commits`, { message: o.commitMessage, tree: newTree.sha, parents: [o.baseSha] });
    let branch = o.branch;
    for (let i = 0; ; i++) {
      try { await this.req('POST', `/repos/${o.fullName}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha }); break; } catch (e) {
        if ((e as HttpError).status === 422 && i < 5) { branch = `${o.branch}-${i + 2}`; continue; }
        throw e;
      }
    }
    const pr = await this.req<{ html_url: string }>('POST', `/repos/${o.fullName}/pulls`, { title: o.title, head: branch, base: o.base, body: o.body, draft: o.draft });
    return pr.html_url;
  }

  async comment(fullName: string, issue: number, body: string) {
    await this.req('POST', `/repos/${fullName}/issues/${issue}/comments`, { body });
  }
}
