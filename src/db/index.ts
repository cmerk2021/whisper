import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

/**
 * Schema migrations, applied in order and tracked with PRAGMA user_version.
 * Never edit a released migration; append a new one.
 */
const MIGRATIONS: string[] = [
  /* 1 */ `
  CREATE TABLE guilds (
    id                          TEXT PRIMARY KEY,
    confession_channel_id       TEXT,
    mod_channel_id              TEXT,
    embed_title_template        TEXT NOT NULL DEFAULT 'Anonymous Confession #{number}',
    embed_color                 TEXT NOT NULL DEFAULT '#5865F2',
    embed_footer                TEXT,
    threads_enabled             INTEGER NOT NULL DEFAULT 1,
    thread_auto_archive_minutes INTEGER NOT NULL DEFAULT 1440,
    approval_required           INTEGER NOT NULL DEFAULT 0,
    filter_action               TEXT NOT NULL DEFAULT 'reject' CHECK (filter_action IN ('reject','queue')),
    images_enabled              INTEGER NOT NULL DEFAULT 0,
    cooldown_seconds            INTEGER NOT NULL DEFAULT 60,
    daily_cap                   INTEGER NOT NULL DEFAULT 10,
    retention_days              INTEGER,
    allowed_role_ids            TEXT NOT NULL DEFAULT '[]',
    panel_channel_id            TEXT,
    panel_message_id            TEXT,
    next_number                 INTEGER NOT NULL DEFAULT 1,
    created_at                  INTEGER NOT NULL,
    updated_at                  INTEGER NOT NULL
  );

  CREATE TABLE confessions (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id           TEXT NOT NULL REFERENCES guilds(id),
    number             INTEGER NOT NULL,
    status             TEXT NOT NULL CHECK (status IN ('pending','posted','rejected','deleted')),
    content            TEXT,
    author_enc         TEXT,
    has_image          INTEGER NOT NULL DEFAULT 0,
    flagged            INTEGER NOT NULL DEFAULT 0,
    channel_id         TEXT,
    channel_message_id TEXT,
    thread_id          TEXT,
    mod_channel_id     TEXT,
    mod_message_id     TEXT,
    resolved_by        TEXT,
    created_at         INTEGER NOT NULL,
    posted_at          INTEGER,
    resolved_at        INTEGER,
    author_wiped_at    INTEGER,
    UNIQUE (guild_id, number)
  );
  CREATE INDEX idx_confessions_msg ON confessions(channel_message_id);
  CREATE INDEX idx_confessions_status ON confessions(guild_id, status, number);
  CREATE INDEX idx_confessions_created ON confessions(created_at);

  CREATE TABLE blocks (
    guild_id      TEXT NOT NULL,
    author_hash   TEXT NOT NULL,
    added_by      TEXT NOT NULL,
    source        TEXT NOT NULL CHECK (source IN ('confession','user')),
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (guild_id, author_hash)
  );

  CREATE TABLE blocked_words (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT NOT NULL,
    pattern     TEXT NOT NULL,
    is_regex    INTEGER NOT NULL DEFAULT 0,
    created_by  TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    UNIQUE (guild_id, pattern, is_regex)
  );

  CREATE TABLE reveal_audit (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id          TEXT NOT NULL,
    confession_number INTEGER NOT NULL,
    revealer_id       TEXT NOT NULL,
    method            TEXT NOT NULL CHECK (method IN ('command','context_menu','web')),
    created_at        INTEGER NOT NULL
  );
  CREATE INDEX idx_audit_guild ON reveal_audit(guild_id, created_at);

  CREATE TABLE rate_events (
    guild_id    TEXT NOT NULL,
    author_hash TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX idx_rate ON rate_events(guild_id, author_hash, created_at);

  CREATE TABLE sessions (
    id_hash          TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL,
    username         TEXT NOT NULL,
    avatar           TEXT,
    csrf_token       TEXT NOT NULL,
    access_token_enc TEXT,
    guilds_json      TEXT NOT NULL DEFAULT '[]',
    guilds_fetched_at INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL,
    expires_at       INTEGER NOT NULL
  );
  CREATE INDEX idx_sessions_exp ON sessions(expires_at);
  `,
];

export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    }).immediate();
  }
}

export function openDatabase(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  // Overwrite deleted content on disk instead of leaving it in free pages.
  db.pragma('secure_delete = ON');
  migrate(db);
  return db;
}
