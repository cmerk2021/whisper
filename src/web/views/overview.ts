import type { Confession, ConfessionStats } from '../../db/confessions.js';
import type { ActivityEntry, AuditEntry } from '../../db/moderation.js';
import { html, type SafeHtml } from '../html.js';
import { icon } from '../icons.js';
import { guildIcon } from '../layout.js';
import { badge, card, emptyState, fmtDate, linkButton, stat, statusBadge } from '../ui.js';
import { confessionBody } from './confessions.js';
import { activityLine, METHOD_LABEL } from './moderation.js';
import type { ViewCtx } from './common.js';

export type CheckStatus = 'ok' | 'warn' | 'error' | 'info';

export interface HealthCheck {
  label: string;
  status: CheckStatus;
  detail: string | SafeHtml;
  href?: string;
  action?: string;
}

export interface OverviewData {
  guild: { id: string; name: string; icon: string | null; memberCount: number | null };
  bot: { ready: boolean; ping: number | null; tag: string | null };
  stats: ConfessionStats;
  activity30d: number;
  pending: Confession[];
  recent: Confession[];
  activity: ActivityEntry[];
  reveals: AuditEntry[];
  names: Map<string, string>;
  checks: HealthCheck[];
  setup: { complete: boolean; done: number; total: number };
}

const CHECK_ICON = { ok: 'circle-check', warn: 'triangle-alert', error: 'circle-x', info: 'info' } as const;

export function healthList(checks: HealthCheck[]): SafeHtml {
  return html`<ul class="health-list">${checks.map(
    (c) => html`<li class="health-item health-${c.status}">
      ${icon(CHECK_ICON[c.status], { className: 'health-icon' })}
      <div class="health-text"><p class="health-label">${c.label}</p><p class="health-detail">${c.detail}</p></div>
      ${c.href ? html`<a class="btn btn-ghost btn-sm" href="${c.href}">${c.action ?? 'Fix'}${icon('chevron-right')}</a>` : ''}
    </li>`,
  )}</ul>`;
}

export function overviewPage(d: OverviewData, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}`;
  const s = d.stats;
  const problems = d.checks.filter((c) => c.status === 'error').length;
  const warnings = d.checks.filter((c) => c.status === 'warn').length;
  const health =
    problems > 0
      ? badge(`${problems} problem${problems === 1 ? '' : 's'}`, 'danger', 'circle-x')
      : warnings > 0
        ? badge(`${warnings} warning${warnings === 1 ? '' : 's'}`, 'warning', 'triangle-alert')
        : badge('Healthy', 'success', 'circle-check');

  return html`
    <header class="page-header overview-header">
      <div class="overview-identity">
        ${guildIcon(d.guild.id, d.guild.name, d.guild.icon, 48)}
        <div>
          <h1 class="page-title">${d.guild.name}</h1>
          <div class="header-badges">
            ${d.bot.ready ? badge('Bot connected', 'success', 'bot') : badge('Bot offline', 'danger', 'bot')}
            ${d.setup.complete ? badge('Configured', 'success', 'check') : badge('Setup incomplete', 'warning', 'list-checks')}
            ${d.guild.memberCount !== null ? html`<span class="muted small">${d.guild.memberCount.toLocaleString('en-US')} members</span>` : ''}
          </div>
        </div>
      </div>
      <div class="page-actions">
        ${linkButton({ href: `${base}/confessions`, label: 'Browse', icon: 'message-square', variant: 'secondary' })}
        ${s.pending ? linkButton({ href: `${base}/queue`, label: `Review queue (${s.pending})`, icon: 'inbox', variant: 'primary' }) : linkButton({ href: `${base}/settings/general`, label: 'Settings', icon: 'sliders', variant: 'secondary' })}
      </div>
    </header>

    ${!d.setup.complete
      ? html`<section class="setup-banner">
          <div class="setup-banner-icon">${icon('list-checks', { size: 20 })}</div>
          <div class="setup-banner-text">
            <h2>Finish setting up Whisper</h2>
            <p class="muted">Pick a confession channel and post the Confess panel so members can start confessing.</p>
            <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${d.setup.total}" aria-valuenow="${d.setup.done}" aria-label="Setup progress"><span class="progress-bar" data-progress="${Math.round((d.setup.done / d.setup.total) * 100)}"></span></div>
          </div>
          ${linkButton({ href: `${base}/setup`, label: 'Continue setup', variant: 'primary', iconAfter: 'arrow-right' })}
        </section>`
      : ''}

    <section class="stats" aria-label="Statistics">
      ${stat({ label: 'Total confessions', value: s.total, icon: 'message-square', tone: 'accent', href: `${base}/confessions`, hint: html`<strong>${s.recent.toLocaleString('en-US')}</strong> in the last 7 days` })}
      ${stat({ label: 'Pending approval', value: s.pending, icon: 'clock', tone: 'pending', href: `${base}/queue`, hint: s.flaggedPending ? html`<strong>${s.flaggedPending}</strong> flagged by blocked words` : 'Waiting for a moderator' })}
      ${stat({ label: 'Published', value: s.posted, icon: 'circle-check', tone: 'success', href: `${base}/confessions?status=posted`, hint: html`<strong>${s.approved.toLocaleString('en-US')}</strong> approved by moderators` })}
      ${stat({ label: 'Rejected', value: s.rejected, icon: 'circle-x', tone: 'danger', href: `${base}/confessions?status=rejected`, hint: html`<strong>${s.deleted.toLocaleString('en-US')}</strong> deleted after posting` })}
      ${stat({ label: 'Moderator actions', value: d.activity30d, icon: 'shield', tone: 'info', href: `${base}/moderation`, hint: 'In the last 30 days' })}
    </section>

    <div class="overview-grid">
      <div class="overview-main">
        ${card({
          title: 'Pending approval',
          icon: 'inbox',
          flush: true,
          actions: s.pending ? linkButton({ href: `${base}/queue`, label: 'Open queue', size: 'sm', variant: 'ghost', iconAfter: 'arrow-right' }) : undefined,
          body: d.pending.length
            ? html`<ul class="item-list">${d.pending.map(
                (c) => html`<li><a class="item-link" href="${base}/confessions?view=${c.number}" data-drawer>
                  <span class="item-num mono">#${c.number}</span>
                  <span class="item-main">${confessionBody(c, { clamp: true })}</span>
                  <span class="item-meta">${c.flagged ? badge('Flagged', 'warning', 'flag') : ''}${fmtDate(c.createdAt)}</span>
                </a></li>`,
              )}</ul>${s.pending > d.pending.length ? html`<p class="card-footer-note"><a href="${base}/queue">${s.pending - d.pending.length} more waiting</a></p>` : ''}`
            : emptyState({ icon: 'circle-check', title: 'Nothing waiting', body: 'The approval queue is empty.', compact: true }),
        })}
        ${card({
          title: 'Recent confessions',
          icon: 'message-square',
          flush: true,
          actions: linkButton({ href: `${base}/confessions`, label: 'View all', size: 'sm', variant: 'ghost', iconAfter: 'arrow-right' }),
          body: d.recent.length
            ? html`<ul class="item-list">${d.recent.map(
                (c) => html`<li><a class="item-link" href="${base}/confessions?view=${c.number}" data-drawer>
                  <span class="item-num mono">#${c.number}</span>
                  <span class="item-main">${confessionBody(c, { clamp: true })}</span>
                  <span class="item-meta">${statusBadge(c.status)}${fmtDate(c.createdAt)}</span>
                </a></li>`,
              )}</ul>`
            : emptyState({ icon: 'message-square', title: 'No confessions yet', body: 'They will appear here as soon as members start confessing.', compact: true }),
        })}
      </div>
      <div class="overview-side">
        ${card({ title: 'Server health', icon: 'activity', actions: health, flush: true, body: healthList(d.checks) })}
        ${card({
          title: 'Moderation activity',
          icon: 'shield',
          flush: true,
          actions: d.activity.length ? linkButton({ href: `${base}/moderation`, label: 'All', size: 'sm', variant: 'ghost', iconAfter: 'arrow-right' }) : undefined,
          body: d.activity.length
            ? html`<ul class="activity-list">${d.activity.map((a) => activityLine(a, d.names, v.guildId))}</ul>`
            : emptyState({ icon: 'shield', title: 'No moderator actions yet', compact: true }),
        })}
        ${card({
          title: 'Recent reveals',
          icon: 'eye',
          flush: true,
          actions: linkButton({ href: `${base}/audit`, label: 'Audit log', size: 'sm', variant: 'ghost', iconAfter: 'arrow-right' }),
          body: d.reveals.length
            ? html`<ul class="activity-list">${d.reveals.map(
                (a) => html`<li class="activity-item"><span class="timeline-icon timeline-warning">${icon('eye', { size: 12 })}</span><p class="activity-text"><strong>${d.names.get(a.revealerId) ?? 'unknown user'}</strong> revealed <a class="mono" href="${base}/confessions?view=${a.confessionNumber}" data-drawer>#${a.confessionNumber}</a> <span class="muted">via ${METHOD_LABEL[a.method]}</span></p><span class="activity-time muted small">${fmtDate(a.createdAt)}</span></li>`,
              )}</ul>`
            : emptyState({ icon: 'eye', title: 'No authors have been revealed', compact: true }),
        })}
      </div>
    </div>`;
}
