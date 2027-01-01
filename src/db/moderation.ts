import type { DB } from './index.js';

// ---------- blocks ----------

export interface BlockEntry {
  authorHash: string;
  addedBy: string;
  source: 'confession' | 'user';
  createdAt: number;
}

export function isBlocked(db: DB, guildId: string, hash: string): boolean {
  return !!db.prepare('SELECT 1 FROM blocks WHERE guild_id = ? AND author_hash = ?').get(guildId, hash);
}

/** Returns false if the hash was already blocked. */
export function addBlock(db: DB, guildId: string, hash: string, addedBy: string, source: BlockEntry['source']): boolean {
  return (
    db
      .prepare('INSERT OR IGNORE INTO blocks (guild_id, author_hash, added_by, source, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(guildId, hash, addedBy, source, Date.now()).changes > 0
  );
}

export function removeBlock(db: DB, guildId: string, hash: string): boolean {
  return db.prepare('DELETE FROM blocks WHERE guild_id = ? AND author_hash = ?').run(guildId, hash).changes > 0;
}

export function listBlocks(db: DB, guildId: string): BlockEntry[] {
  return (
    db
      .prepare('SELECT author_hash, added_by, source, created_at FROM blocks WHERE guild_id = ? ORDER BY created_at DESC')
      .all(guildId) as { author_hash: string; added_by: string; source: BlockEntry['source']; created_at: number }[]
  ).map((r) => ({ authorHash: r.author_hash, addedBy: r.added_by, source: r.source, createdAt: r.created_at }));
}

// ---------- blocked words ----------

export interface BlockedWord {
  id: number;
  pattern: string;
  isRegex: boolean;
  createdBy: string;
  createdAt: number;
}

export function listBlockedWords(db: DB, guildId: string): BlockedWord[] {
  return (
    db
      .prepare('SELECT id, pattern, is_regex, created_by, created_at FROM blocked_words WHERE guild_id = ? ORDER BY id')
      .all(guildId) as { id: number; pattern: string; is_regex: number; created_by: string; created_at: number }[]
  ).map((r) => ({ id: r.id, pattern: r.pattern, isRegex: !!r.is_regex, createdBy: r.created_by, createdAt: r.created_at }));
}

export function addBlockedWord(db: DB, guildId: string, pattern: string, isRegex: boolean, by: string): boolean {
  return (
    db
      .prepare('INSERT OR IGNORE INTO blocked_words (guild_id, pattern, is_regex, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(guildId, pattern, isRegex ? 1 : 0, by, Date.now()).changes > 0
  );
}

export function removeBlockedWord(db: DB, guildId: string, id: number): boolean {
  return db.prepare('DELETE FROM blocked_words WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;
}

// ---------- reveal audit ----------

export type RevealMethod = 'command' | 'context_menu' | 'web';

export interface AuditEntry {
  id: number;
  confessionNumber: number;
  revealerId: string;
  method: RevealMethod;
  createdAt: number;
}

/** Records who revealed which confession. The author is never stored here. */
export function addAudit(db: DB, guildId: string, number: number, revealerId: string, method: RevealMethod): void {
  db.prepare('INSERT INTO reveal_audit (guild_id, confession_number, revealer_id, method, created_at) VALUES (?, ?, ?, ?, ?)').run(
    guildId,
    number,
    revealerId,
    method,
    Date.now(),
  );
}

export function listAudit(db: DB, guildId: string, page: number, pageSize: number): { rows: AuditEntry[]; total: number } {
  const total = (db.prepare('SELECT COUNT(*) AS n FROM reveal_audit WHERE guild_id = ?').get(guildId) as { n: number }).n;
  const rows = (
    db
      .prepare(
        'SELECT id, confession_number, revealer_id, method, created_at FROM reveal_audit WHERE guild_id = ? ORDER BY id DESC LIMIT ? OFFSET ?',
      )
      .all(guildId, pageSize, (page - 1) * pageSize) as {
      id: number;
      confession_number: number;
      revealer_id: string;
      method: RevealMethod;
      created_at: number;
    }[]
  ).map((r) => ({ id: r.id, confessionNumber: r.confession_number, revealerId: r.revealer_id, method: r.method, createdAt: r.created_at }));
  return { rows, total };
}

export interface AuditQuery {
  page: number;
  pageSize: number;
  number?: number | undefined;
  method?: RevealMethod | undefined;
  revealerId?: string | undefined;
  sort?: 'newest' | 'oldest' | undefined;
}

/** Filtered, sorted view of the reveal audit log. Read-only. */
export function queryAudit(db: DB, guildId: string, q: AuditQuery): { rows: AuditEntry[]; total: number } {
  const where = ['guild_id = @guildId'];
  if (q.number !== undefined) where.push('confession_number = @number');
  if (q.method) where.push('method = @method');
  if (q.revealerId) where.push('revealer_id = @revealerId');
  const w = where.join(' AND ');
  const params = { guildId, number: q.number, method: q.method, revealerId: q.revealerId, limit: q.pageSize, offset: (q.page - 1) * q.pageSize };
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM reveal_audit WHERE ${w}`).get(params) as { n: number }).n;
  const rows = (
    db
      .prepare(
        `SELECT id, confession_number, revealer_id, method, created_at FROM reveal_audit WHERE ${w}
         ORDER BY id ${q.sort === 'oldest' ? 'ASC' : 'DESC'} LIMIT @limit OFFSET @offset`,
      )
      .all(params) as { id: number; confession_number: number; revealer_id: string; method: RevealMethod; created_at: number }[]
  ).map((r) => ({ id: r.id, confessionNumber: r.confession_number, revealerId: r.revealer_id, method: r.method, createdAt: r.created_at }));
  return { rows, total };
}

// ---------- moderation activity ----------

export type ActivityKind = 'approved' | 'rejected' | 'deleted' | 'revealed' | 'blocked';
export const ACTIVITY_KINDS: readonly ActivityKind[] = ['approved', 'rejected', 'deleted', 'revealed', 'blocked'];

export interface ActivityEntry {
  kind: ActivityKind;
  confessionNumber: number | null;
  actorId: string;
  /** Reveal method, or block source. */
  detail: string | null;
  at: number;
}

/**
 * A timeline of moderator actions, assembled from data Whisper already keeps:
 * confessions resolved by a moderator (approve / reject / delete), reveal
 * audit entries and block-list entries. Automatic rejections (blocked words)
 * have no moderator and are not included. Each confession row only remembers
 * its latest resolution, and unblocks are not recorded anywhere.
 */
const ACTIVITY_SQL = `
  SELECT CASE status WHEN 'posted' THEN 'approved' ELSE status END AS kind,
         number AS confessionNumber, resolved_by AS actorId, NULL AS detail, resolved_at AS at
    FROM confessions
   WHERE guild_id = @guildId AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND status != 'pending'
  UNION ALL
  SELECT 'revealed', confession_number, revealer_id, method, created_at FROM reveal_audit WHERE guild_id = @guildId
  UNION ALL
  SELECT 'blocked', NULL, added_by, source, created_at FROM blocks WHERE guild_id = @guildId`;

export function listActivity(
  db: DB,
  guildId: string,
  o: { kind?: ActivityKind | undefined; page: number; pageSize: number },
): { rows: ActivityEntry[]; total: number } {
  const filter = o.kind ? 'WHERE kind = @kind' : '';
  const params = { guildId, kind: o.kind, limit: o.pageSize, offset: (o.page - 1) * o.pageSize };
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM (${ACTIVITY_SQL}) ${filter}`).get(params) as { n: number }).n;
  const rows = db
    .prepare(`SELECT * FROM (${ACTIVITY_SQL}) ${filter} ORDER BY at DESC LIMIT @limit OFFSET @offset`)
    .all(params) as ActivityEntry[];
  return { rows, total };
}

export function countActivitySince(db: DB, guildId: string, since: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM (${ACTIVITY_SQL}) WHERE at >= @since`).get({ guildId, since }) as { n: number }).n;
}

// ---------- rate events ----------

export const RATE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function recentRateEvents(db: DB, guildId: string, hash: string, now = Date.now()): number[] {
  return (
    db
      .prepare('SELECT created_at FROM rate_events WHERE guild_id = ? AND author_hash = ? AND created_at > ? ORDER BY created_at')
      .all(guildId, hash, now - RATE_WINDOW_MS) as { created_at: number }[]
  ).map((r) => r.created_at);
}

export function addRateEvent(db: DB, guildId: string, hash: string, now = Date.now()): void {
  db.prepare('INSERT INTO rate_events (guild_id, author_hash, created_at) VALUES (?, ?, ?)').run(guildId, hash, now);
}

/** Rate events are only useful for 24 hours; drop them afterwards. */
export function pruneRateEvents(db: DB, now = Date.now()): number {
  return db.prepare('DELETE FROM rate_events WHERE created_at <= ?').run(now - RATE_WINDOW_MS).changes;
}
