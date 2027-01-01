import { z } from 'zod';
import type { EditableSettings } from '../db/guilds.js';

const snowflake = z.string().regex(/^\d{17,20}$/, 'must be a Discord ID');
const optionalSnowflake = z.preprocess((v) => (v === '' || v === undefined ? null : v), snowflake.nullable());
const checkbox = z.preprocess((v) => v === 'on' || v === 'true' || v === '1' || v === true, z.boolean());
const intIn = (min: number, max: number) => z.coerce.number().int('must be a whole number').min(min).max(max);

export const ARCHIVE_OPTIONS = [60, 1440, 4320, 10080] as const;

/** Form → settings. Cross-checks against the live guild happen in validateAgainstGuild. */
export const SettingsFormSchema = z
  .object({
    confession_channel_id: optionalSnowflake,
    mod_channel_id: optionalSnowflake,
    embed_title_template: z.string().trim().min(1, 'is required').max(256, 'must be at most 256 characters'),
    embed_color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a hex color like #5865F2'),
    embed_footer: z.preprocess((v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v), z.string().trim().max(2048).nullable()),
    threads_enabled: checkbox,
    thread_auto_archive_minutes: z.coerce.number().refine((n) => (ARCHIVE_OPTIONS as readonly number[]).includes(n), 'must be 60, 1440, 4320 or 10080'),
    approval_required: checkbox,
    filter_action: z.enum(['reject', 'queue']),
    images_enabled: checkbox,
    cooldown_seconds: intIn(0, 86_400),
    daily_cap: intIn(0, 1000),
    retention_days: z.preprocess((v) => (v === '' || v === undefined ? null : v), intIn(1, 3650).nullable()),
    allowed_role_ids: z.preprocess((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]), z.array(snowflake).max(50)),
  })
  .superRefine((s, ctx) => {
    if ((s.approval_required || s.filter_action === 'queue') && !s.mod_channel_id) {
      ctx.addIssue({ code: 'custom', path: ['mod_channel_id'], message: 'is required when the approval queue is used' });
    }
  });

export function toEditable(s: z.infer<typeof SettingsFormSchema>): EditableSettings {
  return {
    confessionChannelId: s.confession_channel_id,
    modChannelId: s.mod_channel_id,
    embedTitleTemplate: s.embed_title_template,
    embedColor: s.embed_color.toUpperCase(),
    embedFooter: s.embed_footer,
    threadsEnabled: s.threads_enabled,
    threadAutoArchiveMinutes: s.thread_auto_archive_minutes as EditableSettings['threadAutoArchiveMinutes'],
    approvalRequired: s.approval_required,
    filterAction: s.filter_action,
    imagesEnabled: s.images_enabled,
    cooldownSeconds: s.cooldown_seconds,
    dailyCap: s.daily_cap,
    retentionDays: s.retention_days,
    allowedRoleIds: [...new Set(s.allowed_role_ids)],
  };
}

export interface GuildLookup {
  isTextChannel(id: string): boolean;
  isAssignableRole(id: string): boolean;
}

export function validateAgainstGuild(s: EditableSettings, g: GuildLookup): string[] {
  const errors: string[] = [];
  if (s.confessionChannelId && !g.isTextChannel(s.confessionChannelId)) errors.push('Confession channel must be a text channel in this server.');
  if (s.modChannelId && !g.isTextChannel(s.modChannelId)) errors.push('Moderator channel must be a text channel in this server.');
  for (const r of s.allowedRoleIds) if (!g.isAssignableRole(r)) errors.push(`Role ${r} does not exist in this server.`);
  return errors;
}

export function formatZodErrors(e: z.ZodError): string[] {
  return e.issues.map((i) => `${String(i.path[0] ?? 'form').replace(/_/g, ' ')} ${i.message}`);
}
