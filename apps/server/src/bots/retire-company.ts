import type { Store } from '../store/index.js';
import { transaction } from '../store/db.js';

const migration = 'migration.fund-managers.v1';

/** Keep old conversation evidence, retire its execution state before any scheduler starts. */
export function retireCompany(store: Store, now: Date) {
  transaction(store.db, () => {
    if (store.settings.get(migration)) return;
    const at = now.toISOString();
    const { db, settings } = store;
    const routines = db.prepare('SELECT * FROM routines').all();
    const custom = settings.get('bots.custom.v1');
    const running = db.prepare("SELECT id FROM tasks WHERE status='running'").all();
    db.prepare("UPDATE tasks SET status='cancelled', ended_at=?, harness_session_id=NULL WHERE status='running'").run(at);
    db.prepare("UPDATE approvals SET decision='reject', decided_at=?, decided_by='migration' WHERE decision IS NULL").run(at);
    db.prepare("UPDATE notifications SET read_at=? WHERE read_at IS NULL AND bot_id <> 'system'").run(at);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reasoning_outbox'").get())
      db.exec('DELETE FROM reasoning_outbox');
    db.exec(`
      DELETE FROM routines;
      UPDATE desk_handoffs SET status='cancelled' WHERE status IN ('pending','queued','running');
      DELETE FROM bots;
    `);
    for (const key of ['bots.custom.v1','bots.custom.permanent.v1','bots.hired.v1','sidebar.botOrder',
      'onboarding.briefing.pending','desk.memory.task']) settings.delete(key);
    settings.set(migration, { at, routines, running, custom });
  });
}
