import { describe, expect, it } from 'vitest';
import { html, raw } from '../src/web/html.js';
import { SettingsFormSchema, toEditable, validateAgainstGuild } from '../src/web/settingsSchema.js';

describe('html escaping', () => {
  it('escapes interpolated confession text', () => {
    const evil = '<script>alert(1)</script><img src=x onerror="y">';
    const out = html`<div>${evil}</div>`.value;
    expect(out).not.toContain('<script>');
    expect(out).not.toContain('"y"');
    expect(out).toContain('&lt;script&gt;');
  });
  it('does not double-escape nested templates', () => {
    expect(html`<p>${html`<b>${'&'}</b>`}</p>`.value).toBe('<p><b>&amp;</b></p>');
    expect(html`${raw('<br>')}`.value).toBe('<br>');
  });
});

describe('settings validation', () => {
  const base = {
    confession_channel_id: '123456789012345678',
    mod_channel_id: '',
    embed_title_template: 'Confession #{number}',
    embed_color: '#5865f2',
    embed_footer: '',
    thread_auto_archive_minutes: '1440',
    filter_action: 'reject',
    cooldown_seconds: '60',
    daily_cap: '10',
    retention_days: '',
  };

  it('parses a valid form', () => {
    const r = SettingsFormSchema.safeParse({ ...base, threads_enabled: 'on', allowed_role_ids: '223456789012345678' });
    expect(r.success).toBe(true);
    const s = toEditable(r.data!);
    expect(s.threadsEnabled).toBe(true);
    expect(s.approvalRequired).toBe(false);
    expect(s.retentionDays).toBeNull();
    expect(s.allowedRoleIds).toEqual(['223456789012345678']);
    expect(s.embedColor).toBe('#5865F2');
  });

  it('requires a mod channel when the queue is used', () => {
    expect(SettingsFormSchema.safeParse({ ...base, approval_required: 'on' }).success).toBe(false);
    expect(SettingsFormSchema.safeParse({ ...base, filter_action: 'queue' }).success).toBe(false);
  });

  it('rejects bad values', () => {
    expect(SettingsFormSchema.safeParse({ ...base, embed_color: 'red' }).success).toBe(false);
    expect(SettingsFormSchema.safeParse({ ...base, cooldown_seconds: '-1' }).success).toBe(false);
    expect(SettingsFormSchema.safeParse({ ...base, thread_auto_archive_minutes: '5' }).success).toBe(false);
  });

  it('checks channels and roles against the guild', () => {
    const s = toEditable(SettingsFormSchema.parse({ ...base, allowed_role_ids: ['223456789012345678'] }));
    expect(validateAgainstGuild(s, { isTextChannel: () => false, isAssignableRole: () => false })).toHaveLength(2);
    expect(validateAgainstGuild(s, { isTextChannel: () => true, isAssignableRole: () => true })).toHaveLength(0);
  });
});
