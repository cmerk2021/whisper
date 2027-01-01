import type { DB } from './index.js';

export type ConfessionStatus = 'pending' | 'posted' | 'rejected' | 'deleted';

export interface Confession {
  id: number;
  guildId: string;
  number: number;
  status: ConfessionStatus;
  content: string | null;
  authorEnc: string | null;
  hasImage: boolean;
  flagged: boolean;
  channelId: string | null;
  channelMessageId: string | null;
  threadId: string | null;
  modChannelId: string | null;
  modMessageId: string | null;
  resolvedBy: string | null;
  createdAt: number;
  postedAt: number | null;
  resolvedAt: number | null;
  authorWipedAt: number | null;
}

interface Row {
  id: number;
  guild_id: string;
  number: number;
  status: ConfessionStatus;
  content: string | null;
  author_enc: string | null;
  has_image: number;
  flagged: number;
  channel_id: string | null;
  channel_message_id: string | null;
  thread_id: string | null;
  mod_channel_id: string | null;
  mod_message_id: string | null;
  resolved_by: string | null;
  created_at: number;
  posted_at: number | null;
  resolved_at: number | null;
  author_wiped_at: number | null;
}

function fromRow(r: Row): Confession {
  return {
    id: r.id,
    guildId: r.guild_id,
    number: r.number,
    status: r.status,
    content: r.content,
    authorEnc: r.author_enc,
    hasImage: !!r.has_image,
    flagged: !!r.flagged,
    channelId: r.channel_id,
    channelMessageId: r.channel_message_id,
    threadId: r.thread_id,
    modChannelId: r.mod_channel_id,
    modMessageId: r.mod_message_id,
    resolvedBy: r.resolved_by,
    createdAt: r.created_at,
    postedAt: r.posted_at,
    resolvedAt: r.resolved_at,
    authorWipedAt: r.author_wiped_at,
  };
}

export interface NewConfession {
  guildId: string;
  status: 'pending' | 'posted' | 'rejected';
  content: string | null;
  hasImage: boolean;
  flagged?: boolean;
  /** Called inside the transaction once the number is known (the number is part of the AAD). */
  encryptAuthor: ((number: number) => string) | null;
  /** Optional side effect run inside the same transaction, e.g. recording a rate event. */
  alsoInTx?: () => void;
  now?: number;
}

/**
 * Allocates the next per-guild number and inserts the row atomically.
 * BEGIN IMMEDIATE takes the write lock up front, so concurrent writers (even
 * from other processes) serialize and can never receive the same number.
 */
export function createConfession(db: DB, c: NewConfession): Confession {
  const now = c.now ?? Date.now();
  const tx = db.transaction((): Confession => {
    db.prepare('INSERT OR IGNORE INTO guilds (id, created_at, updated_at) VALUES (?, ?, ?)').run(c.guildId, now, now);
    const { number } = db
      .prepare('UPDATE guilds SET next_number = next_number + 1 WHERE id = ? RETURNING next_number - 1 AS number')
      .get(c.guildId) as { number: number };
    const authorEnc = c.encryptAuthor ? c.encryptAuthor(number) : null;
    const row = db
      .prepare(
        `INSERT INTO confessions (guild_id, number, status, content, author_enc, has_image, flagged, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(c.guildId, number, c.status, c.content, authorEnc, c.hasImage ? 1 : 0, c.flagged ? 1 : 0, now) as Row;
    c.alsoInTx?.();
    return fromRow(row);
  });
  return tx.immediate();
}

export function getConfessionByNumber(db: DB, guildId: string, number: number): Confession | null {
  const r = db.prepare('SELECT * FROM confessions WHERE guild_id = ? AND number = ?').get(guildId, number) as Row | undefined;
  return r ? fromRow(r) : null;
}

export function getConfessionById(db: DB, id: number): Confession | null {
  const r = db.prepare('SELECT * FROM confessions WHERE id = ?').get(id) as Row | undefined;
  return r ? fromRow(r) : null;
}

export function getConfessionByMessage(db: DB, guildId: string, messageId: string): Confession | null {
  const r = db
    .prepare('SELECT * FROM confessions WHERE guild_id = ? AND channel_message_id = ?')
    .get(guildId, messageId) as Row | undefined;
  return r ? fromRow(r) : null;
}

export function setModMessage(db: DB, id: number, channelId: string, messageId: string): void {
  db.prepare('UPDATE confessions SET mod_channel_id = ?, mod_message_id = ? WHERE id = ?').run(channelId, messageId, id);
}

export function markPosted(
  db: DB,
  id: number,
  p: { channelId: string; messageId: string; threadId: string | null; resolvedBy: string | null },
  now = Date.now(),
): void {
  db.prepare(
    `UPDATE confessions SET status = 'posted', channel_id = ?, channel_message_id = ?, thread_id = ?,
       posted_at = ?, resolved_by = COALESCE(?, resolved_by), resolved_at = CASE WHEN ? IS NULL THEN resolved_at ELSE ? END
     WHERE id = ?`,
  ).run(p.channelId, p.messageId, p.threadId, now, p.resolvedBy, p.resolvedBy, now, id);
}

/** Rejected confessions keep no content and no author; the row stays only to hold its number. */
export function markRejected(db: DB, id: number, modId: string | null, now = Date.now()): boolean {
  const r = db
    .prepare(
      `UPDATE confessions SET status = 'rejected', content = NULL, author_enc = NULL, has_image = 0,
         resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`,
    )
    .run(modId, now, id);
  return r.changes > 0;
}

export function markDeleted(db: DB, id: number, modId: string, now = Date.now()): void {
  db.prepare(
    `UPDATE confessions SET status = 'deleted', content = NULL, author_enc = NULL, has_image = 0,
       resolved_by = ?, resolved_at = ? WHERE id = ?`,
  ).run(modId, now, id);
}

export interface ListOptions {
  status?: ConfessionStatus | undefined;
  number?: number | undefined;
  page: number;
  pageSize: number;
}

export function listConfessions(db: DB, guildId: string, o: ListOptions): { rows: Confession[]; total: number } {
  const where = ['guild_id = @guildId'];
  if (o.status) where.push('status = @status');
  if (o.number !== undefined) where.push('number = @number');
  const params = { guildId, status: o.status, number: o.number, limit: o.pageSize, offset: (o.page - 1) * o.pageSize };
  const w = where.join(' AND ');
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM confessions WHERE ${w}`).get(params) as { n: number }).n;
  const rows = db
    .prepare(`SELECT * FROM confessions WHERE ${w} ORDER BY number DESC LIMIT @limit OFFSET @offset`)
    .all(params) as Row[];
  return { rows: rows.map(fromRow), total };
}

export function listPending(db: DB, guildId: string): Confession[] {
  return (
    db.prepare("SELECT * FROM confessions WHERE guild_id = ? AND status = 'pending' ORDER BY number ASC LIMIT 100").all(guildId) as Row[]
  ).map(fromRow);
}

/**
 * Retention: wipe the encrypted author of every confession in the guild that
 * is older than the cutoff. Content already posted publicly is left alone;
 * only the link back to the author is destroyed.
 */
export function wipeAuthorsBefore(db: DB, guildId: string, cutoff: number, now = Date.now()): number {
  return db
    .prepare(
      `UPDATE confessions SET author_enc = NULL, author_wiped_at = ?
       WHERE guild_id = ? AND created_at < ? AND author_enc IS NOT NULL`,
    )
    .run(now, guildId, cutoff).changes;
}
