import type { DatabaseSync } from 'node:sqlite';
import type { WatchInboxKind, WatchInboxItem } from '../api/protocol.js';

export function watchInboxUnread(db: DatabaseSync): number {
  return Number(db.prepare(`SELECT count(*) AS n FROM watch_inbox i
    WHERE NOT EXISTS (SELECT 1 FROM watch_inbox_reads r WHERE r.id=i.id)`).get()?.n);
}

export function watchInboxPage(db: DatabaseSync, kind: WatchInboxKind, before: string | null) {
  const items=db.prepare(`SELECT i.id,i.botId,i.title,i.createdAt,i.taskId,i.messageId,
      substr(coalesce(nullif(m.content,''),i.detail),1,240) AS body,
      r.read_at AS readAt
    FROM watch_inbox i LEFT JOIN messages m ON m.id=i.messageId
    LEFT JOIN watch_inbox_reads r ON r.id=i.id
    WHERE i.kind=? AND (? IS NULL OR (i.createdAt,i.id) <
      (SELECT createdAt,id FROM watch_inbox WHERE kind=? AND id=?))
    ORDER BY i.createdAt DESC,i.id DESC LIMIT 7`).all(kind,before,kind,before) as unknown as WatchInboxItem[];
  const entries=items.slice(0,6);
  return {entries,next:items.length>entries.length?entries.at(-1)!.id:null};
}

export function readWatchInbox(db: DatabaseSync, id: string | null, at: string) {
  db.prepare(`INSERT OR IGNORE INTO watch_inbox_reads(id,read_at)
    SELECT id,? FROM watch_inbox WHERE ? IS NULL OR id=?`).run(at,id,id);
  return {unread:watchInboxUnread(db)};
}
