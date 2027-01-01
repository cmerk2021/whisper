import type { DB } from './index.js';

export interface GuildSettings {
  id: string;
  confessionChannelId: string | null;
  modChannelId: string | null;
  embedTitleTemplate: string;
  embedColor: string;
  embedFooter: string | null;
  threadsEnabled: boolean;
  threadAutoArchiveMinutes: 60 | 1440 | 4320 | 10080;
  approvalRequired: boolean;
  filterAction: 'reject' | 'queue';
  imagesEnabled: boolean;
  cooldownSeconds: number;
  dailyCap: number;
  retentionDays: number | null;
  allowedRoleIds: string[];
  panelChannelId: string | null;
  panelMessageId: string | null;
}

export type EditableSettings = Omit<GuildSettings, 'id' | 'panelChannelId' | 'panelMessageId'>;

interface GuildRow {
  id: string;
  confession_channel_id: string | null;
  mod_channel_id: string | null;
  embed_title_template: string;
  embed_color: string;
  embed_footer: string | null;
  threads_enabled: number;
  thread_auto_archive_minutes: number;
  approval_required: number;
  filter_action: 'reject' | 'queue';
  images_enabled: number;
  cooldown_seconds: number;
  daily_cap: number;
  retention_days: number | null;
  allowed_role_ids: string;
  panel_channel_id: string | null;
  panel_message_id: string | null;
}

function parseRoles(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function fromRow(r: GuildRow): GuildSettings {
  return {
    id: r.id,
    confessionChannelId: r.confession_channel_id,
    modChannelId: r.mod_channel_id,
    embedTitleTemplate: r.embed_title_template,
    embedColor: r.embed_color,
    embedFooter: r.embed_footer,
    threadsEnabled: !!r.threads_enabled,
    threadAutoArchiveMinutes: r.thread_auto_archive_minutes as GuildSettings['threadAutoArchiveMinutes'],
    approvalRequired: !!r.approval_required,
    filterAction: r.filter_action,
    imagesEnabled: !!r.images_enabled,
    cooldownSeconds: r.cooldown_seconds,
    dailyCap: r.daily_cap,
    retentionDays: r.retention_days,
    allowedRoleIds: parseRoles(r.allowed_role_ids),
    panelChannelId: r.panel_channel_id,
    panelMessageId: r.panel_message_id,
  };
}

export function ensureGuild(db: DB, guildId: string, now = Date.now()): void {
  db.prepare('INSERT OR IGNORE INTO guilds (id, created_at, updated_at) VALUES (?, ?, ?)').run(guildId, now, now);
}

export function getGuild(db: DB, guildId: string): GuildSettings {
  ensureGuild(db, guildId);
  const row = db.prepare('SELECT * FROM guilds WHERE id = ?').get(guildId) as GuildRow;
  return fromRow(row);
}

/** Like getGuild, but read-only: returns null instead of creating the row. */
export function peekGuild(db: DB, guildId: string): GuildSettings | null {
  const row = db.prepare('SELECT * FROM guilds WHERE id = ?').get(guildId) as GuildRow | undefined;
  return row ? fromRow(row) : null;
}

export function listGuildsWithRetention(db: DB): GuildSettings[] {
  return (db.prepare('SELECT * FROM guilds WHERE retention_days IS NOT NULL').all() as GuildRow[]).map(fromRow);
}

export function updateGuildSettings(db: DB, guildId: string, s: EditableSettings, now = Date.now()): void {
  ensureGuild(db, guildId);
  db.prepare(
    `UPDATE guilds SET
      confession_channel_id = @confessionChannelId,
      mod_channel_id = @modChannelId,
      embed_title_template = @embedTitleTemplate,
      embed_color = @embedColor,
      embed_footer = @embedFooter,
      threads_enabled = @threadsEnabled,
      thread_auto_archive_minutes = @threadAutoArchiveMinutes,
      approval_required = @approvalRequired,
      filter_action = @filterAction,
      images_enabled = @imagesEnabled,
      cooldown_seconds = @cooldownSeconds,
      daily_cap = @dailyCap,
      retention_days = @retentionDays,
      allowed_role_ids = @allowedRoleIds,
      updated_at = @now
     WHERE id = @id`,
  ).run({
    ...s,
    threadsEnabled: s.threadsEnabled ? 1 : 0,
    approvalRequired: s.approvalRequired ? 1 : 0,
    imagesEnabled: s.imagesEnabled ? 1 : 0,
    allowedRoleIds: JSON.stringify(s.allowedRoleIds),
    id: guildId,
    now,
  });
}

export function setPanel(db: DB, guildId: string, channelId: string | null, messageId: string | null): void {
  db.prepare('UPDATE guilds SET panel_channel_id = ?, panel_message_id = ?, updated_at = ? WHERE id = ?').run(
    channelId,
    messageId,
    Date.now(),
    guildId,
  );
}
