import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { ConditionFeed } from '../src/events/condition-feed.js';
import { SignalHub } from '../src/events/signals.js';
import { Store } from '../src/store/index.js';

it('imports condition transitions in bounded pages and resumes from the same source after restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'chives-condition-feed-'));
  const legacyDirectory = join(directory, 'hub');
  mkdirSync(legacyDirectory);
  const legacyPath = join(legacyDirectory, 'hub.db');
  const at = new Date('2026-12-10T02:00:00Z');
  let store = Store.open(directory);
  try {
    let hub = new SignalHub(store.db, () => at);
    let feed = new ConditionFeed(directory, store, hub);
    expect(feed.sync(at)).toBe(0);
    expect(feed.status().state).toBe('waiting');

    const legacy = new DatabaseSync(legacyPath);
    try {
      legacy.exec(`CREATE TABLE triggers (id INTEGER PRIMARY KEY, ts TEXT, kind TEXT, card_id INTEGER, code TEXT,
        name TEXT, from_state TEXT, to_state TEXT, reason TEXT, context TEXT, judgement TEXT)`);
      const insert = legacy.prepare("INSERT INTO triggers VALUES (?,?,'card_execute',7,'600519.SH','贵州茅台','await_confirm','execute',?,'private context','private feedback')");
      for (let id = 1; id <= 201; id++) insert.run(id, '2026-12-10T09:43:00+08:00', '达到确认条件');
      insert.run(202, '2026-12-10T10:01:00+08:00', '稍后记录');

      expect(feed.sync(at)).toBe(200);
      expect(feed.status().through).toBe(200);
      store.close();
      store = Store.open(directory);
      hub = new SignalHub(store.db, () => at);
      feed = new ConditionFeed(directory, store, hub);
      expect(feed.sync(at)).toBe(1);
      expect(feed.sync(at)).toBe(0);
      expect(feed.status()).toEqual({state: 'ready', checkedAt: at.toISOString(), through: 201});
      expect(hub.read({kinds: ['research.condition'], since: '2026-12-10T01:30:00Z', newest: true, limit: 1})[0])
        .toMatchObject({kind: 'research.condition', subject: '600519.SH', occurredAt: '2026-12-10T01:43:00.000Z',
          payload: {triggerId: 201, cardId: 7, fromState: 'await_confirm', toState: 'execute', reason: '达到确认条件'}});
      expect(JSON.stringify(hub.read({limit: 300}))).not.toContain('private context');
      expect(hub.read({kinds: ['trade.plan', 'trade.execution']})).toEqual([]);

      legacy.exec('DELETE FROM triggers');
      insert.run(1, '2026-12-10T09:55:00+08:00', '从旧备份恢复后的新记录');
      expect(feed.sync(at)).toBe(1);
      expect(feed.sync(at)).toBe(0);
      expect(feed.status().through).toBe(1);
      expect(hub.read({kinds: ['research.condition'], since: '2026-12-10T01:50:00Z'})).toHaveLength(1);
    } finally {
      legacy.close();
    }
  } finally {
    store.close();
    rmSync(directory, {recursive: true, force: true});
  }
});
