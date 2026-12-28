import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS: string[] = [
  `CREATE TABLE repos (
     id INTEGER PRIMARY KEY, full_name TEXT NOT NULL UNIQUE, source TEXT NOT NULL DEFAULT 'github',
     default_branch TEXT, setup_cmd TEXT, test_cmd TEXT, repro_cmd TEXT, lint_cmd TEXT,
     watched INTEGER NOT NULL DEFAULT 0, box_folder_id TEXT, private INTEGER NOT NULL DEFAULT 0, description TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE TABLE goldens (
     id INTEGER PRIMARY KEY, repo_id INTEGER NOT NULL REFERENCES repos(id), cache_key TEXT NOT NULL, commit_sha TEXT,
     base_sprite TEXT NOT NULL, checkpoint_id TEXT NOT NULL, toolchain TEXT, test_cmd TEXT, baseline_json TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE INDEX goldens_key ON goldens(cache_key);
   CREATE TABLE runs (
     id TEXT PRIMARY KEY, repo_id INTEGER NOT NULL REFERENCES repos(id), issue_number INTEGER, title TEXT NOT NULL,
     prompt TEXT NOT NULL, repro_cmd TEXT, status TEXT NOT NULL, phase_detail TEXT, futures INTEGER NOT NULL,
     strategies_json TEXT NOT NULL, budget_json TEXT NOT NULL, ship_mode TEXT NOT NULL DEFAULT 'ask',
     commit_sha TEXT, base_sprite TEXT, checkpoint_id TEXT, repro_output TEXT, baseline_json TEXT, test_cmd TEXT, context_json TEXT, notes_json TEXT, winner_future_id INTEGER, pr_url TEXT, patch TEXT, report TEXT,
     error TEXT, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
     share_token TEXT NOT NULL, is_public INTEGER NOT NULL DEFAULT 0, model TEXT, driver TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), started_at TEXT, finished_at TEXT);
   CREATE TABLE futures (
     id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), n INTEGER NOT NULL, strategy TEXT NOT NULL,
     sprite_name TEXT NOT NULL, status TEXT NOT NULL, last_action TEXT, summary TEXT,
     tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, tool_calls INTEGER NOT NULL DEFAULT 0,
     tests_passed INTEGER, tests_failed INTEGER, repro_ok INTEGER, tests_ok INTEGER, lint_ok INTEGER,
     files_changed INTEGER, insertions INTEGER, deletions INTEGER, diff TEXT, test_output TEXT,
     destroyed INTEGER NOT NULL DEFAULT 0, disqualified TEXT, score_det REAL, score_model REAL, score_total REAL, reasons_json TEXT, rank INTEGER,
     started_at TEXT, finished_at TEXT);
   CREATE INDEX futures_run ON futures(run_id);
   CREATE TABLE events (
     id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, future_n INTEGER, ts TEXT NOT NULL, kind TEXT NOT NULL, data_json TEXT NOT NULL);
   CREATE INDEX events_run ON events(run_id, id);
   CREATE TABLE strategies (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, intent TEXT NOT NULL, prompt TEXT NOT NULL,
     temperature REAL NOT NULL DEFAULT 0.4, enabled INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  `ALTER TABLE futures ADD COLUMN files_json TEXT;
   ALTER TABLE futures ADD COLUMN requests INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE runs ADD COLUMN requests INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE runs ADD COLUMN lanes INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE runs ADD COLUMN served_by TEXT;`,
];

export type DB = DatabaseSync;

export function openDb(dataDir: string): DB {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'forkcast.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (n INTEGER PRIMARY KEY)');
  const done = new Set((db.prepare('SELECT n FROM _migrations').all() as { n: number }[]).map((r) => r.n));
  MIGRATIONS.forEach((sql, i) => {
    if (done.has(i)) return;
    db.exec('BEGIN');
    try { db.exec(sql); db.prepare('INSERT INTO _migrations (n) VALUES (?)').run(i); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  });
  return db;
}

export function getSetting<T>(db: DB, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : fallback;
}

export function setSetting(db: DB, key: string, value: unknown) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
