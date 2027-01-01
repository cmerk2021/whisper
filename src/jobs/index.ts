import type { DB } from '../db/index.js';
import { wipeAuthorsBefore } from '../db/confessions.js';
import { listGuildsWithRetention } from '../db/guilds.js';
import { pruneRateEvents } from '../db/moderation.js';
import { pruneSessions } from '../db/sessions.js';
import { log } from '../util/logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * For every guild with retention_days set, erase the encrypted author of
 * confessions older than that. After this, those confessions can no longer be
 * revealed or blocked by number.
 */
export function runRetention(db: DB, now = Date.now()): number {
  let total = 0;
  for (const g of listGuildsWithRetention(db)) {
    if (g.retentionDays === null || g.retentionDays < 1) continue;
    total += wipeAuthorsBefore(db, g.id, now - g.retentionDays * DAY_MS, now);
  }
  return total;
}

export function runMaintenance(db: DB, now = Date.now()): void {
  try {
    const wiped = runRetention(db, now);
    const rate = pruneRateEvents(db, now);
    const sessions = pruneSessions(db, now);
    if (wiped || rate || sessions) log.info('maintenance', { authorsWiped: wiped, rateEventsPruned: rate, sessionsPruned: sessions });
  } catch (e) {
    log.error('maintenance failed', e);
  }
}

export function startJobs(db: DB, intervalMs = 15 * 60 * 1000): () => void {
  runMaintenance(db);
  const t = setInterval(() => runMaintenance(db), intervalMs);
  t.unref();
  return () => clearInterval(t);
}
