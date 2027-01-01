import { MAX_CONFESSION_LENGTH, renderTitle } from '../../bot/service.js';
import { html, type SafeHtml } from '../html.js';
import { icon } from '../icons.js';
import { ARCHIVE_OPTIONS, fieldLabel, SECTION_FIELDS, type FormValues, type SettingsSection } from '../settingsSchema.js';
import { callout, card, csrfField, input, linkButton, pageHeader, postButton, saveBar, select, settingRow, toggle, badge } from '../ui.js';
import type { ViewCtx } from './common.js';

export interface ChannelOpt {
  id: string;
  name: string;
}
export interface RoleOpt {
  id: string;
  name: string;
  color: string;
  managed: boolean;
}

export interface PermCheck {
  label: string;
  channelName: string | null;
  /** Channel configured but gone. */
  missing: boolean;
  perms: { name: string; ok: boolean }[];
}

export interface SettingsData {
  values: FormValues;
  errors: Record<string, string>;
  channels: ChannelOpt[];
  roles: RoleOpt[];
  nextNumber: number;
  panel: { channelName: string | null; posted: boolean; stale: boolean };
  blockedWordCount: number;
  authorStats: { withAuthor: number; authorWiped: number };
  permChecks: PermCheck[];
  inviteUrl: string;
}

export const SECTION_META: Record<SettingsSection, { title: string; description: string }> = {
  general: { title: 'General Settings', description: 'Where confessions are posted and how they look in Discord.' },
  submission: { title: 'Submission Settings', description: 'Limits on how often members can confess, and what they can attach.' },
  moderation: { title: 'Moderation Settings', description: 'Review confessions before they are posted, and decide what happens to blocked words.' },
  privacy: { title: 'Privacy Settings', description: 'How long Whisper keeps the link between a confession and its author.' },
  permissions: { title: 'Permissions', description: 'Who can moderate confessions, and whether the bot has what it needs.' },
  threads: { title: 'Thread Settings', description: 'Discussion threads created under each published confession.' },
};

const str = (v: string | string[] | undefined): string => (typeof v === 'string' ? v : Array.isArray(v) ? (v[0] ?? '') : '');
const arr = (v: string | string[] | undefined): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []);
const on = (v: string | string[] | undefined) => ['on', 'true', '1'].includes(str(v));

function channelSelect(name: string, d: SettingsData): SafeHtml {
  const value = str(d.values[name]);
  const options = [{ value: '', label: '— Not set —' }, ...d.channels.map((c) => ({ value: c.id, label: `# ${c.name}` }))];
  // Keep a configured channel selectable even if it disappeared, so saving another section doesn't silently clear it.
  if (value && !d.channels.some((c) => c.id === value)) options.push({ value, label: `Unknown channel (${value})` });
  return select({ name, id: name, options, value, error: d.errors[name] });
}

export function permChecksList(checks: PermCheck[]): SafeHtml {
  if (!checks.length) return html`<p class="muted small">Pick a channel to check the bot's permissions in it.</p>`;
  return html`<div class="perm-checks">${checks.map((c) => {
    const bad = c.missing || c.perms.some((p) => !p.ok);
    return html`<div class="perm-check">
      <div class="perm-check-head">${icon(bad ? 'triangle-alert' : 'circle-check', { className: bad ? 'text-danger' : 'text-success' })}<strong>${c.label}</strong><span class="muted">${c.channelName ? `#${c.channelName}` : ''}</span></div>
      ${c.missing
        ? html`<p class="small text-danger">This channel no longer exists. Pick another one.</p>`
        : html`<ul class="perm-list">${c.perms.map((p) => html`<li class="${p.ok ? 'is-ok' : 'is-missing'}">${icon(p.ok ? 'check' : 'x', { size: 12 })}${p.name}</li>`)}</ul>`}
    </div>`;
  })}</div>`;
}

/** The fields of one section, as cards. Shared by the settings pages and the setup wizard. */
export function sectionFields(section: SettingsSection, d: SettingsData, v: ViewCtx): SafeHtml {
  const e = d.errors;
  const val = (k: string) => str(d.values[k]);
  switch (section) {
    case 'general': {
      const color = /^#[0-9a-fA-F]{6}$/.test(val('embed_color')) ? val('embed_color') : '#5865F2';
      return html`
      ${card({
        title: 'Confession channel',
        icon: 'hash',
        body: settingRow({
          label: 'Confession channel',
          description: 'Published confessions and the Confess panel go here. Whisper needs a confession channel before members can confess.',
          htmlFor: 'confession_channel_id',
          control: channelSelect('confession_channel_id', d),
          error: e.confession_channel_id,
        }),
      })}
      ${card({
        title: 'Embed appearance',
        icon: 'palette',
        body: html`
          ${settingRow({
            label: 'Title template',
            description: html`<code>{number}</code> is replaced with the confession number.`,
            htmlFor: 'embed_title_template',
            control: input({ name: 'embed_title_template', id: 'embed_title_template', value: val('embed_title_template'), error: e.embed_title_template, attrs: html` maxlength="256" required data-preview-source="title"` }),
            error: e.embed_title_template,
          })}
          ${settingRow({
            label: 'Accent color',
            description: 'The colored bar on the left of each confession embed.',
            htmlFor: 'embed_color',
            control: html`<div class="color-field"><input class="color-swatch" type="color" name="embed_color" id="embed_color" value="${color}" data-preview-source="color"><input class="input input-mono needs-js" type="text" value="${color.toUpperCase()}" maxlength="7" pattern="#[0-9a-fA-F]{6}" aria-label="Hex color" data-color-text spellcheck="false"></div>`,
            error: e.embed_color,
          })}
          ${settingRow({
            label: 'Footer',
            description: 'Optional small text under every confession.',
            htmlFor: 'embed_footer',
            control: input({ name: 'embed_footer', id: 'embed_footer', value: val('embed_footer'), error: e.embed_footer, attrs: html` maxlength="2048" placeholder="No footer" data-preview-source="footer"` }),
            error: e.embed_footer,
          })}
          ${settingRow({
            label: 'Preview',
            description: 'Roughly how the next confession will look in Discord.',
            stacked: true,
            control: html`<div class="embed-preview" data-embed-preview data-number="${d.nextNumber}">
              <span class="embed-bar" data-color="${color}"></span>
              <div class="embed-content">
                <p class="embed-title" data-preview="title">${renderTitle(val('embed_title_template') || 'Anonymous Confession #{number}', d.nextNumber)}</p>
                <p class="embed-text">The confession text appears here.</p>
                <p class="embed-footer${val('embed_footer') ? '' : ' is-empty'}" data-preview="footer">${val('embed_footer')}</p>
              </div>
            </div>`,
          })}`,
      })}`;
    }
    case 'submission':
      return html`
      ${card({
        title: 'Rate limits',
        icon: 'clock',
        body: html`
          ${settingRow({
            label: 'Cooldown',
            description: 'Minimum time between two confessions from the same member. Set to 0 to turn it off.',
            htmlFor: 'cooldown_seconds',
            control: html`${input({ name: 'cooldown_seconds', id: 'cooldown_seconds', type: 'number', value: val('cooldown_seconds'), error: e.cooldown_seconds, suffix: 'seconds', attrs: html` min="0" max="86400" step="1" required inputmode="numeric" data-duration-source` })}<p class="field-hint" data-duration-label></p>`,
            error: e.cooldown_seconds,
          })}
          ${settingRow({
            label: 'Daily cap',
            description: 'Maximum confessions per member in any rolling 24-hour window. Set to 0 for unlimited.',
            htmlFor: 'daily_cap',
            control: input({ name: 'daily_cap', id: 'daily_cap', type: 'number', value: val('daily_cap'), error: e.daily_cap, suffix: 'per day', attrs: html` min="0" max="1000" step="1" required inputmode="numeric"` }),
            error: e.daily_cap,
          })}`,
      })}
      ${card({
        title: 'Content',
        icon: 'image',
        body: html`
          ${settingRow({
            label: 'Allow images',
            description: 'Members can attach one PNG, JPEG, GIF or WebP image up to 8 MB. Whisper re-encodes it and strips all metadata.',
            htmlFor: 'images_enabled',
            control: toggle({ name: 'images_enabled', id: 'images_enabled', checked: on(d.values.images_enabled), label: 'Allow images' }),
            error: e.images_enabled,
          })}
          ${settingRow({
            label: 'Maximum length',
            description: 'Fixed by Whisper; Discord embeds cannot hold much more.',
            control: html`<span class="readonly-value">${MAX_CONFESSION_LENGTH.toLocaleString('en-US')} characters</span>`,
          })}`,
      })}`;
    case 'moderation': {
      const fa = val('filter_action') === 'queue' ? 'queue' : 'reject';
      return html`
      ${card({
        title: 'Approval queue',
        icon: 'inbox',
        body: html`
          ${settingRow({
            label: 'Require approval',
            description: 'Every confession waits in the approval queue until a moderator approves it.',
            htmlFor: 'approval_required',
            control: toggle({ name: 'approval_required', id: 'approval_required', checked: on(d.values.approval_required), label: 'Require approval' }),
            error: e.approval_required,
          })}
          ${settingRow({
            label: 'Moderator channel',
            description: 'Pending confessions are posted here with Approve and Reject buttons. Required if approval is on, or if blocked words go to the queue.',
            htmlFor: 'mod_channel_id',
            control: channelSelect('mod_channel_id', d),
            error: e.mod_channel_id,
          })}`,
      })}
      ${card({
        title: 'Blocked words',
        icon: 'ban',
        actions: linkButton({ href: `/g/${v.guildId}/words`, label: `Manage list (${d.blockedWordCount})`, size: 'sm', variant: 'ghost', iconAfter: 'arrow-right' }),
        body: settingRow({
          label: 'When a confession contains a blocked word',
          stacked: true,
          control: html`<div class="radio-cards" role="radiogroup" aria-label="Blocked word action">
            <label class="radio-card"><input type="radio" name="filter_action" value="reject"${fa === 'reject' ? html` checked` : ''}><span class="radio-card-body"><span class="radio-card-title">${icon('circle-x', { size: 14 })}Reject it</span><span class="radio-card-desc">The member is told it wasn't posted. Nothing is stored.</span></span></label>
            <label class="radio-card"><input type="radio" name="filter_action" value="queue"${fa === 'queue' ? html` checked` : ''}><span class="radio-card-body"><span class="radio-card-title">${icon('inbox', { size: 14 })}Send it to the approval queue</span><span class="radio-card-desc">A moderator decides. It is marked as flagged. Needs a moderator channel.</span></span></label>
          </div>`,
          error: e.filter_action,
        }),
      })}`;
    }
    case 'privacy':
      return html`
      ${card({
        title: 'Author retention',
        icon: 'lock',
        body: settingRow({
          label: 'Erase authors after',
          description: 'After this many days Whisper permanently erases who wrote each confession. The confession stays up, but it can no longer be revealed, and its author can no longer be blocked from it. Leave empty to keep authors until the confession is deleted.',
          htmlFor: 'retention_days',
          control: input({ name: 'retention_days', id: 'retention_days', type: 'number', value: val('retention_days'), error: e.retention_days, suffix: 'days', attrs: html` min="1" max="3650" step="1" placeholder="Keep forever" inputmode="numeric"` }),
          error: e.retention_days,
        }),
      })}
      ${card({
        title: 'How Whisper protects authors',
        icon: 'shield-check',
        description: 'These protections are built in and cannot be turned off.',
        body: html`<ul class="fact-list">
          <li>${icon('key-round')}<div><strong>Encrypted at rest.</strong> Author IDs are encrypted with AES-256-GCM using a key derived from <code>ENCRYPTION_KEY</code>, which is never stored in the database.</div></li>
          <li>${icon('eye')}<div><strong>Every reveal is logged.</strong> Only moderators can reveal an author, and each reveal is recorded in the <a href="/g/${v.guildId}/audit">reveal audit log</a>. The author is never written to the log.</div></li>
          <li>${icon('user-x')}<div><strong>Blocks are anonymous.</strong> Blocked authors are stored as keyed hashes. Nobody, including Whisper, can list who is blocked.</div></li>
          <li>${icon('trash')}<div><strong>Rejected and deleted confessions are erased.</strong> Their text, image flag and author are discarded; only the number is kept.</div></li>
        </ul>
        <div class="inline-stats">
          <div><span class="inline-stat-value">${d.authorStats.withAuthor.toLocaleString('en-US')}</span><span class="inline-stat-label">confessions with a stored (encrypted) author</span></div>
          <div><span class="inline-stat-value">${d.authorStats.authorWiped.toLocaleString('en-US')}</span><span class="inline-stat-label">authors erased by retention</span></div>
        </div>`,
      })}`;
    case 'permissions': {
      const selected = new Set(arr(d.values.allowed_role_ids));
      // Keep selected roles that disappeared from the guild visible, so they can be removed deliberately.
      const unknown = [...selected].filter((id) => !d.roles.some((r) => r.id === id));
      return html`
      ${card({
        title: 'Moderator roles',
        icon: 'users',
        description: 'Members with any of these roles, plus Administrators and the server owner, can reveal, block, approve, reject and delete.',
        body: html`
          ${d.errors.allowed_role_ids ? callout('danger', d.errors.allowed_role_ids) : ''}
          ${d.roles.length > 8 ? html`<div class="search-field needs-js">${icon('search', { size: 14 })}<input class="input input-sm" type="search" placeholder="Filter roles…" aria-label="Filter roles" data-filter="#role-list" data-filter-items=".role-chip"></div>` : ''}
          <div class="role-list" id="role-list">
            ${d.roles.map(
              (r) => html`<label class="role-chip" data-filter-text="${r.name.toLowerCase()}"><input type="checkbox" name="allowed_role_ids" value="${r.id}"${selected.has(r.id) ? html` checked` : ''}><span class="role-dot" data-color="${r.color}"></span><span class="truncate">${r.name}</span>${r.managed ? html`<span class="muted small">bot</span>` : ''}${icon('check', { size: 12, className: 'role-check' })}</label>`,
            )}
            ${unknown.map((id) => html`<label class="role-chip is-unknown"><input type="checkbox" name="allowed_role_ids" value="${id}" checked><span class="role-dot"></span><span>Deleted role ${id}</span>${icon('check', { size: 12, className: 'role-check' })}</label>`)}
          </div>
          ${d.roles.length === 0 ? html`<p class="muted small">This server has no roles besides @everyone.</p>` : ''}`,
      })}`;
    }
    case 'threads':
      return html`
      ${card({
        title: 'Discussion threads',
        icon: 'messages-square',
        body: html`
          ${settingRow({
            label: 'Create a thread for each confession',
            description: 'Whisper opens a public thread under every published confession so members can discuss it.',
            htmlFor: 'threads_enabled',
            control: toggle({ name: 'threads_enabled', id: 'threads_enabled', checked: on(d.values.threads_enabled), label: 'Create threads' }),
            error: e.threads_enabled,
          })}
          ${settingRow({
            label: 'Auto-archive after',
            description: 'Discord archives a thread after this much inactivity. Archived threads can still be reopened by members.',
            htmlFor: 'thread_auto_archive_minutes',
            control: select({
              name: 'thread_auto_archive_minutes',
              id: 'thread_auto_archive_minutes',
              value: val('thread_auto_archive_minutes'),
              options: ARCHIVE_OPTIONS.map((m) => ({ value: String(m), label: { 60: '1 hour', 1440: '24 hours', 4320: '3 days', 10080: '1 week' }[m] })),
              error: e.thread_auto_archive_minutes,
            }),
            error: e.thread_auto_archive_minutes,
          })}`,
      })}
      ${callout('info', 'Threads need the Create Public Threads and Manage Threads permissions in the confession channel. If they are missing, confessions are still posted, just without a thread.')}`;
  }
}

/** Errors for fields that are not on this page (e.g. cross-section rules). */
export function offPageErrors(section: SettingsSection, errors: Record<string, string>): string[] {
  const here = new Set<string>(SECTION_FIELDS[section]);
  return Object.entries(errors)
    .filter(([f]) => !here.has(f))
    .map(([f, m]) => (m.startsWith(fieldLabel(f)) ? m : `${fieldLabel(f)}: ${m}`));
}

export function settingsPage(section: SettingsSection, d: SettingsData, v: ViewCtx): SafeHtml {
  const meta = SECTION_META[section];
  const hasErrors = Object.keys(d.errors).length > 0;
  const off = offPageErrors(section, d.errors);
  const extra: SafeHtml[] = [];

  if (section === 'general') {
    extra.push(
      card({
        title: 'Confess panel',
        icon: 'megaphone',
        description: 'A message with a Confess button in the confession channel. Members can also use /confess.',
        body: html`<div class="panel-status">
          <div class="panel-status-text">
            ${d.panel.posted
              ? d.panel.stale
                ? html`${badge('Old channel', 'warning', 'triangle-alert')}<span class="muted">The panel is in #${d.panel.channelName ?? 'a previous channel'}. Posting again moves it to the current confession channel.</span>`
                : html`${badge('Posted', 'success', 'circle-check')}<span class="muted">Recorded in #${d.panel.channelName ?? 'unknown'}. Posting again updates it in place.</span>`
              : html`${badge('Not posted', 'neutral')}<span class="muted">Post the panel once a confession channel is saved.</span>`}
          </div>
          ${postButton({ action: `/g/${v.guildId}/panel`, session: v.session, label: d.panel.posted ? 'Refresh panel' : 'Post panel', icon: 'send', variant: 'secondary', hidden: { _return: 'settings/general' } })}
        </div>
        <p class="field-hint needs-js" data-dirty-note="settings-form">${icon('info', { size: 12 })}The panel uses saved settings, so save your changes first.</p>`,
      }),
    );
  }
  if (section === 'permissions') {
    extra.push(
      card({
        title: 'Access levels',
        icon: 'key-round',
        body: html`<div class="access-table">
          <div class="access-row"><div><strong>Manage Server</strong><p class="muted small">Open this dashboard, view confessions and logs, change settings</p></div>${badge('You', 'accent')}</div>
          <div class="access-row"><div><strong>Administrator or a moderator role</strong><p class="muted small">Everything above, plus reveal authors, block, approve, reject and delete, in Discord and here</p></div>${v.authorized ? badge('You', 'accent') : badge('Not you', 'neutral')}</div>
        </div>`,
      }),
      card({
        title: 'Bot permissions',
        icon: 'bot',
        description: 'Checked live against the channels you have configured.',
        actions: linkButton({ href: d.inviteUrl, label: 'Re-invite with permissions', size: 'sm', variant: 'ghost', external: true }),
        body: permChecksList(d.permChecks),
      }),
    );
  }

  return html`
    ${pageHeader({ title: meta.title, description: meta.description })}
    ${hasErrors ? callout('danger', off.length ? html`<ul class="error-list">${off.map((m) => html`<li>${m}</li>`)}</ul>` : 'Some fields need attention. See the highlighted fields below.', "Your changes weren't saved", 'alert') : ''}
    <form method="post" action="/g/${v.guildId}/settings" class="settings-form stack" id="settings-form" data-guard${hasErrors ? html` data-dirty` : ''}>
      ${csrfField(v.session)}
      <input type="hidden" name="_section" value="${section}">
      <input type="hidden" name="_return" value="settings/${section}">
      ${sectionFields(section, d, v)}
      ${saveBar()}
    </form>
    ${extra}`;
}

