import type { App } from './app.ts';
import { readSettings } from './settings.ts';

/** Picks up GitHub issues carrying the Forkcast label in watched repositories. */
export class Watcher {
  private app: App; private timer?: NodeJS.Timeout; lastRun?: string; lastError?: string;
  constructor(app: App) { this.app = app; }

  start() {
    const tick = async () => {
      const s = readSettings(this.app.db);
      if (s.watcherEnabled) await this.poll().catch((e) => { this.lastError = (e as Error).message; });
      this.timer = setTimeout(tick, s.pollMinutes * 60_000);
      this.timer.unref();
    };
    this.timer = setTimeout(tick, 5_000); this.timer.unref();
  }
  stop() { clearTimeout(this.timer); }

  async poll(): Promise<number> {
    const s = readSettings(this.app.db);
    const repos = this.app.db.prepare("SELECT id, full_name FROM repos WHERE watched = 1 AND source = 'github'").all() as { id: number; full_name: string }[];
    let started = 0;
    for (const r of repos) {
      const issues = await this.app.github.issues(r.full_name, s.label);
      for (const issue of issues) {
        const seen = this.app.db.prepare('SELECT 1 FROM runs WHERE repo_id = ? AND issue_number = ?').get(r.id, issue.number);
        if (seen) continue;
        await this.app.engine.create({ repo: r.full_name, issueNumber: issue.number });
        started++;
      }
    }
    this.lastRun = new Date().toISOString(); this.lastError = undefined;
    return started;
  }
}
