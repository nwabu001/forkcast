import { EventEmitter } from 'node:events';
import type { DB } from './db.ts';

export interface RunEvent { id: number; runId: string; futureN: number | null; ts: string; kind: string; data: Record<string, unknown> }

/** Every step of a forecast is stored, so a live view and a later replay see exactly the same thing. */
export class Bus {
  private ee = new EventEmitter();
  private db: DB;
  constructor(db: DB) { this.db = db; this.ee.setMaxListeners(500); }

  emit(runId: string, futureN: number | null, kind: string, data: Record<string, unknown> = {}): RunEvent {
    const ts = new Date().toISOString();
    const r = this.db.prepare('INSERT INTO events (run_id, future_n, ts, kind, data_json) VALUES (?, ?, ?, ?, ?)').run(runId, futureN, ts, kind, JSON.stringify(data));
    const ev: RunEvent = { id: Number(r.lastInsertRowid), runId, futureN, ts, kind, data };
    this.ee.emit(runId, ev); this.ee.emit('*', ev);
    return ev;
  }

  history(runId: string, afterId = 0): RunEvent[] {
    const rows = this.db.prepare('SELECT id, run_id, future_n, ts, kind, data_json FROM events WHERE run_id = ? AND id > ? ORDER BY id').all(runId, afterId) as { id: number; run_id: string; future_n: number | null; ts: string; kind: string; data_json: string }[];
    return rows.map((r) => ({ id: r.id, runId: r.run_id, futureN: r.future_n, ts: r.ts, kind: r.kind, data: JSON.parse(r.data_json) }));
  }

  on(runId: string, fn: (ev: RunEvent) => void): () => void {
    this.ee.on(runId, fn);
    return () => this.ee.off(runId, fn);
  }
}
