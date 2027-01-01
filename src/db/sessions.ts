import type { DB } from './index.js';

export interface SessionGuild {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
}

export interface Session {
  idHash: string;
  userId: string;
  username: string;
  avatar: string | null;
  csrfToken: string;
  accessTokenEnc: string | null;
  guilds: SessionGuild[];
  guildsFetchedAt: number;
  expiresAt: number;
}

interface Row {
  id_hash: string;
  user_id: string;
  username: string;
  avatar: string | null;
  csrf_token: string;
  access_token_enc: string | null;
  guilds_json: string;
  guilds_fetched_at: number;
  expires_at: number;
}

export function createSession(db: DB, s: Omit<Session, 'guildsFetchedAt'> & { guildsFetchedAt?: number }): void {
  db.prepare(
    `INSERT INTO sessions (id_hash, user_id, username, avatar, csrf_token, access_token_enc, guilds_json, guilds_fetched_at, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    s.idHash,
    s.userId,
    s.username,
    s.avatar,
    s.csrfToken,
    s.accessTokenEnc,
    JSON.stringify(s.guilds),
    s.guildsFetchedAt ?? Date.now(),
    Date.now(),
    s.expiresAt,
  );
}

export function getSession(db: DB, idHash: string, now = Date.now()): Session | null {
  const r = db.prepare('SELECT * FROM sessions WHERE id_hash = ? AND expires_at > ?').get(idHash, now) as Row | undefined;
  if (!r) return null;
  let guilds: SessionGuild[] = [];
  try {
    guilds = JSON.parse(r.guilds_json) as SessionGuild[];
  } catch {
    /* ignore */
  }
  return {
    idHash: r.id_hash,
    userId: r.user_id,
    username: r.username,
    avatar: r.avatar,
    csrfToken: r.csrf_token,
    accessTokenEnc: r.access_token_enc,
    guilds,
    guildsFetchedAt: r.guilds_fetched_at,
    expiresAt: r.expires_at,
  };
}

export function updateSessionGuilds(db: DB, idHash: string, guilds: SessionGuild[]): void {
  db.prepare('UPDATE sessions SET guilds_json = ?, guilds_fetched_at = ? WHERE id_hash = ?').run(JSON.stringify(guilds), Date.now(), idHash);
}

export function deleteSession(db: DB, idHash: string): void {
  db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
}

export function pruneSessions(db: DB, now = Date.now()): number {
  return db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
}
