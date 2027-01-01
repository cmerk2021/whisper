import { z } from 'zod';
import type { EditableSettings } from '../db/guilds.js';

const snowflake = z.string().regex(/^\d{17,20}$/, 'must be a Discord ID');
const optionalSnowflake = z.preprocess((v) => (v === '' || v === undefined ? null : v), snowflake.nullable());
const checkbox = z.preprocess((v) => v === 'on' || v === 'true' || v === '1' || v === true, z.boolean());
const intIn = (min: number, max: number) =>
  z.coerce
    .number({ error: 'must be a number' })
    .int('must be a whole number')
    .min(min, `must be at least ${min}`)
    .max(max, `must be at most ${max}`);

export const ARCHIVE_OPTIONS = [60, 1440, 4320, 10080] as const;

/** Form → settings. Cross-checks against the live guild happen in validateAgainstGuild. */
export const SettingsFormSchema = z
  .object({
    confession_channel_id: optionalSnowflake,
    mod_channel_id: optionalSnowflake,
    embed_title_template: z.string().trim().min(1, 'is required').max(256, 'must be at most 256 characters'),
    embed_color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a hex color like #5865F2'),
    embed_footer: z.preprocess((v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v), z.string().trim().max(2048, 'must be at most 2048 characters').nullable()),
    threads_enabled: checkbox,
    thread_auto_archive_minutes: z.coerce.number().refine((n) => (ARCHIVE_OPTIONS as readonly number[]).includes(n), 'must be 60, 1440, 4320 or 10080'),
    approval_required: checkbox,
    filter_action: z.enum(['reject', 'queue'], { error: 'must be reject or queue' }),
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
  return validateAgainstGuildFields(s, g).map((e) => e.message);
}

/** Same checks as validateAgainstGuild, keyed by form field so errors can be shown inline. */
export function validateAgainstGuildFields(s: EditableSettings, g: GuildLookup): { field: FormField; message: string }[] {
  const errors: { field: FormField; message: string }[] = [];
  if (s.confessionChannelId && !g.isTextChannel(s.confessionChannelId))
    errors.push({ field: 'confession_channel_id', message: 'Confession channel must be a text channel in this server.' });
  if (s.modChannelId && !g.isTextChannel(s.modChannelId))
    errors.push({ field: 'mod_channel_id', message: 'Moderator channel must be a text channel in this server.' });
  for (const r of s.allowedRoleIds) if (!g.isAssignableRole(r)) errors.push({ field: 'allowed_role_ids', message: `Role ${r} does not exist in this server.` });
  return errors;
}

export function formatZodErrors(e: z.ZodError): string[] {
  return e.issues.map((i) => `${String(i.path[0] ?? 'form').replace(/_/g, ' ')} ${i.message}`);
}

// ------------------------------------------------------------ sectioned forms

export type FormField = keyof z.input<typeof SettingsFormSchema>;

/**
 * The dashboard edits settings one section at a time. A section form posts
 * `_section` plus only its own fields; the rest are filled in from the stored
 * settings and the whole object is validated with SettingsFormSchema, so the
 * rules are identical to a full-form save.
 */
export const SETTINGS_SECTIONS = ['general', 'submission', 'moderation', 'privacy', 'permissions', 'threads'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SECTION_FIELDS: Record<SettingsSection, readonly FormField[]> = {
  general: ['confession_channel_id', 'embed_title_template', 'embed_color', 'embed_footer'],
  submission: ['cooldown_seconds', 'daily_cap', 'images_enabled'],
  moderation: ['approval_required', 'mod_channel_id', 'filter_action'],
  privacy: ['retention_days'],
  permissions: ['allowed_role_ids'],
  threads: ['threads_enabled', 'thread_auto_archive_minutes'],
};

export function isSection(v: unknown): v is SettingsSection {
  return typeof v === 'string' && (SETTINGS_SECTIONS as readonly string[]).includes(v);
}

export type FormValues = Record<string, string | string[]>;

/** Stored settings → the shape a submitted form has. */
export function toForm(s: EditableSettings): FormValues {
  const on = (b: boolean) => (b ? 'on' : '');
  return {
    confession_channel_id: s.confessionChannelId ?? '',
    mod_channel_id: s.modChannelId ?? '',
    embed_title_template: s.embedTitleTemplate,
    embed_color: s.embedColor,
    embed_footer: s.embedFooter ?? '',
    threads_enabled: on(s.threadsEnabled),
    thread_auto_archive_minutes: String(s.threadAutoArchiveMinutes),
    approval_required: on(s.approvalRequired),
    filter_action: s.filterAction,
    images_enabled: on(s.imagesEnabled),
    cooldown_seconds: String(s.cooldownSeconds),
    daily_cap: String(s.dailyCap),
    retention_days: s.retentionDays === null ? '' : String(s.retentionDays),
    allowed_role_ids: [...s.allowedRoleIds],
  };
}

/** Overlay one section's submitted fields on the stored settings. Absent fields (unchecked boxes, no roles) count as empty. */
export function mergeSection(current: EditableSettings, section: SettingsSection, body: Record<string, unknown>): FormValues {
  const out = toForm(current);
  for (const f of SECTION_FIELDS[section]) {
    const v = Object.prototype.hasOwnProperty.call(body, f) ? body[f] : undefined;
    if (typeof v === 'string') out[f] = v;
    else if (Array.isArray(v)) out[f] = v.filter((x): x is string => typeof x === 'string');
    else out[f] = f === 'allowed_role_ids' ? [] : '';
  }
  return out;
}

const FIELD_LABELS: Record<FormField, string> = {
  confession_channel_id: 'Confession channel',
  mod_channel_id: 'Moderator channel',
  embed_title_template: 'Title template',
  embed_color: 'Embed color',
  embed_footer: 'Footer',
  threads_enabled: 'Threads',
  thread_auto_archive_minutes: 'Auto-archive',
  approval_required: 'Require approval',
  filter_action: 'Blocked word action',
  images_enabled: 'Images',
  cooldown_seconds: 'Cooldown',
  daily_cap: 'Daily cap',
  retention_days: 'Retention',
  allowed_role_ids: 'Moderator roles',
};

export function fieldLabel(f: string): string {
  return FIELD_LABELS[f as FormField] ?? f.replace(/_/g, ' ');
}

/** Zod issues → one readable message per form field. */
export function fieldErrors(e: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of e.issues) {
    const f = String(i.path[0] ?? 'form');
    out[f] ??= `${fieldLabel(f)} ${i.message}.`;
  }
  return out;
}
