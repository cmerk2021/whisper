import { html, type SafeHtml } from '../html.js';
import { icon } from '../icons.js';
import { badge, callout, card, csrfField, linkButton, pageHeader, postButton } from '../ui.js';
import type { ViewCtx } from './common.js';
import { permChecksList, sectionFields, type SettingsData } from './settings.js';
import type { SettingsSection } from '../settingsSchema.js';

export const SETUP_STEPS: { title: string; description: string; section?: SettingsSection }[] = [
  { title: 'Server', description: 'Check that Whisper can work in this server.' },
  { title: 'Confession channel', description: 'Choose where confessions are posted and how they look.', section: 'general' },
  { title: 'Moderation', description: 'Decide whether confessions need approval before they are posted.', section: 'moderation' },
  { title: 'Privacy', description: 'Choose how long Whisper keeps the link to each author.', section: 'privacy' },
  { title: 'Permissions', description: 'Choose who can moderate, and check the bot’s channel permissions.', section: 'permissions' },
  { title: 'Publish', description: 'Post the Confess panel so members can start confessing.' },
];

export interface SetupData {
  step: number;
  settings: SettingsData;
  guildName: string;
  botPerms: { name: string; ok: boolean }[];
  channelName: string | null;
  summary: { approval: boolean; retentionDays: number | null; roleCount: number; threads: boolean };
}

export function setupPage(d: SetupData, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}/setup`;
  const step = d.step;
  const meta = SETUP_STEPS[step - 1]!;
  const channelDone = !!d.channelName;
  const panelDone = d.settings.panel.posted && !d.settings.panel.stale;
  const done = (n: number) => (n === 2 ? channelDone : n === 6 ? panelDone : n < step);
  const hasErrors = Object.keys(d.settings.errors).length > 0;
  const back = step > 1 ? html`<a class="btn btn-ghost" href="${base}/${step - 1}">${icon('arrow-left')}<span>Back</span></a>` : html`<span></span>`;

  let body: SafeHtml;
  if (meta.section) {
    body = html`<form method="post" action="/g/${v.guildId}/settings" class="stack" data-guard${hasErrors ? html` data-dirty` : ''}>
      ${csrfField(v.session)}
      <input type="hidden" name="_section" value="${meta.section}">
      <input type="hidden" name="_return" value="setup/${step + 1}">
      ${sectionFields(meta.section, d.settings, v)}
      ${meta.section === 'permissions' ? card({ title: 'Bot permissions', icon: 'bot', body: permChecksList(d.settings.permChecks) }) : ''}
      <div class="wizard-nav">${back}<button class="btn btn-primary" type="submit"><span>Save and continue</span>${icon('arrow-right')}</button></div>
    </form>`;
  } else if (step === 1) {
    const missing = d.botPerms.filter((p) => !p.ok);
    body = html`
      ${card({
        title: d.guildName,
        icon: 'server',
        description: 'Whisper is in this server and you have Manage Server, so you can set it up.',
        body: html`<p class="section-label">Server-wide bot permissions</p>
          <ul class="perm-list perm-list-grid">${d.botPerms.map((p) => html`<li class="${p.ok ? 'is-ok' : 'is-missing'}">${icon(p.ok ? 'check' : 'x', { size: 12 })}${p.name}</li>`)}</ul>
          ${missing.length
            ? callout('warning', html`The bot's role is missing ${missing.length} permission${missing.length === 1 ? '' : 's'}. Channel overrides may still grant them. You can check each channel in step 5, or <a href="${d.settings.inviteUrl}" target="_blank" rel="noopener noreferrer">re-invite the bot</a> with the right permissions.`)
            : ''}`,
      })}
      <div class="wizard-nav">${back}<a class="btn btn-primary" href="${base}/2"><span>Continue</span>${icon('arrow-right')}</a></div>`;
  } else {
    const s = d.summary;
    body = html`
      ${card({
        title: 'Review',
        icon: 'list-checks',
        body: html`<ul class="review-list">
          <li>${icon(channelDone ? 'circle-check' : 'circle-x', { className: channelDone ? 'text-success' : 'text-danger' })}<span>Confession channel</span><strong>${d.channelName ? `#${d.channelName}` : 'Not set'}</strong><a href="${base}/2">Edit</a></li>
          <li>${icon('inbox')}<span>Approval</span><strong>${s.approval ? 'Required' : 'Not required'}</strong><a href="${base}/3">Edit</a></li>
          <li>${icon('lock')}<span>Author retention</span><strong>${s.retentionDays ? `${s.retentionDays} days` : 'Keep until deleted'}</strong><a href="${base}/4">Edit</a></li>
          <li>${icon('users')}<span>Moderator roles</span><strong>${s.roleCount ? `${s.roleCount} role${s.roleCount === 1 ? '' : 's'}` : 'Administrators only'}</strong><a href="${base}/5">Edit</a></li>
          <li>${icon('messages-square')}<span>Discussion threads</span><strong>${s.threads ? 'On' : 'Off'}</strong><a href="/g/${v.guildId}/settings/threads">Edit</a></li>
        </ul>`,
      })}
      ${card({
        title: 'Confess panel',
        icon: 'megaphone',
        description: 'A message with a Confess button. Members can also use /confess anywhere in the server.',
        body: html`<div class="panel-status">
          <div class="panel-status-text">${panelDone ? html`${badge('Posted', 'success', 'circle-check')}<span class="muted">In #${d.settings.panel.channelName ?? ''}</span>` : d.settings.panel.stale ? html`${badge('Old channel', 'warning', 'triangle-alert')}<span class="muted">Post again to move it to #${d.channelName ?? ''}</span>` : html`${badge('Not posted', 'neutral')}`}</div>
          ${channelDone
            ? postButton({ action: `/g/${v.guildId}/panel`, session: v.session, label: d.settings.panel.posted ? 'Post again' : 'Post panel', icon: 'send', variant: panelDone ? 'secondary' : 'primary', hidden: { _return: 'setup/6' } })
            : linkButton({ href: `${base}/2`, label: 'Pick a channel first', variant: 'secondary' })}
        </div>`,
      })}
      <div class="wizard-nav">${back}${panelDone ? linkButton({ href: `/g/${v.guildId}/overview`, label: 'Finish', variant: 'primary', iconAfter: 'arrow-right' }) : linkButton({ href: `/g/${v.guildId}/overview`, label: 'Skip for now', variant: 'ghost' })}</div>`;
  }

  return html`
    ${pageHeader({ title: 'Set up Whisper', description: 'A few steps to get confessions running. You can change everything later in Settings.' })}
    <div class="wizard">
      <ol class="wizard-steps" aria-label="Setup steps">${SETUP_STEPS.map(
        (s, i) => html`<li class="wizard-step${i + 1 === step ? ' is-current' : ''}${done(i + 1) ? ' is-done' : ''}">
          <a href="${base}/${i + 1}"${i + 1 === step ? html` aria-current="step"` : ''}><span class="wizard-step-num">${done(i + 1) && i + 1 !== step ? icon('check', { size: 12 }) : i + 1}</span><span class="wizard-step-text"><span class="wizard-step-title">${s.title}</span><span class="wizard-step-desc">${s.description}</span></span></a>
        </li>`,
      )}</ol>
      <div class="wizard-body">
        <div class="wizard-heading"><p class="eyebrow">Step ${step} of ${SETUP_STEPS.length}</p><h2>${meta.title}</h2><p class="muted">${meta.description}</p></div>
        ${hasErrors ? callout('danger', 'Some fields need attention before you can continue.', "Your changes weren't saved", 'alert') : ''}
        ${body}
      </div>
    </div>`;
}
