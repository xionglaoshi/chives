import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Store } from '../store/index.js';
import type { SignalDraft, SignalHub } from './signals.js';

type TriggerRow = {
  id: number; ts: string; kind: string; card_id: number | null; code: string | null;
  name: string | null; from_state: string | null; to_state: string | null; reason: string;
};
type Cursor = {id: number; key: string};
const checkpoint = 'condition-feed.v1';
const keyFor = (row: TriggerRow) => createHash('sha256').update(JSON.stringify(row)).digest('hex');
const batchSize = 200;

/** Read the same local condition journal the signal service maintains. */
export class ConditionFeed {
  private readonly path: string;
  private state: 'waiting' | 'ready' | 'error' = 'waiting';
  private checkedAt: string | null = null;

  constructor(directory: string, private readonly store: Store, private readonly hub: SignalHub) {
    this.path = join(directory, 'hub', 'hub.db');
  }

  sync(at: Date): number {
    this.checkedAt = at.toISOString();
    if (!existsSync(this.path)) {
      this.state = 'waiting';
      return 0;
    }

    try {
      const cursor = this.store.settings.get<Cursor>(checkpoint);
      const legacy = new DatabaseSync(this.path, {readOnly: true});
      let rows: TriggerRow[];
      try {
        legacy.exec('PRAGMA busy_timeout=250');
        const after = legacy.prepare(`SELECT id,ts,kind,card_id,code,name,from_state,to_state,reason
          FROM triggers WHERE id>? ORDER BY id LIMIT ?`);
        rows = after.all(cursor ? cursor.id - 1 : 0, batchSize + 1) as TriggerRow[];
        if (cursor) {
          // A restore can replace a source database. Check the last source row before resuming.
          const anchor = rows[0];
          const sameSource = anchor?.id === cursor.id && keyFor(anchor) === cursor.key;
          rows = sameSource ? rows.slice(1) : after.all(0, batchSize) as TriggerRow[];
          if (!rows.length && !sameSource) this.store.settings.delete(checkpoint);
        }
      } finally {
        legacy.close();
      }

      const events: SignalDraft[] = [];
      let next: Cursor | undefined;
      for (const row of rows.slice(0, batchSize)) {
        const occurred = Date.parse(row.ts);
        if (!Number.isFinite(occurred)) throw Error('条件信号时间无效');
        if (occurred > +at) break;
        next = {id: row.id, key: keyFor(row)};
        events.push({kind: 'research.condition', source: 'chives-signals',
          subject: row.code ?? 'A股', key: next.key, occurredAt: row.ts,
          payload: {triggerId: row.id, triggerKind: row.kind, cardId: row.card_id, code: row.code,
            name: row.name, fromState: row.from_state, toState: row.to_state, reason: row.reason},
        });
      }
      // If the process exits between these writes, replay publishes the same event keys again.
      const written = this.hub.publishMany(events);
      if (next) this.store.settings.set(checkpoint, next);
      this.state = 'ready';
      return written;
    } catch {
      this.state = 'error';
      throw Error('条件信号档案读取失败');
    }
  }

  status() {
    return {state: this.state, checkedAt: this.checkedAt,
      through: this.store.settings.get<Cursor>(checkpoint)?.id ?? 0};
  }
}
