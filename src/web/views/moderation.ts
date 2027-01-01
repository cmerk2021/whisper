import type { Confession } from '../../db/confessions.js';
import type { ActivityEntry, ActivityKind, AuditEntry, BlockedWord, BlockEntry, RevealMethod } from '../../db/moderation.js';
import { html, type SafeHtml } from '../html.js';
import { icon, type IconName } from '../icons.js';
import {
  badge,
  callout,
  card,
  csrfField,
  emptyState,
  fmtDate,
  input,
  linkButton,
  pageHeader,
  pagination,
  postButton,
  select,
  tabs,
  type Tone,
} from '../ui.js';
import { confessionBody } from './confessions.js';
import { qs, type ViewCtx } from './common.js';

export const METHOD_LABEL: Record<RevealMethod, string> = { command: '/getconfession', context_menu: 'Context menu', web: 'Dashboard' };

const userCell = (names: Map<string, string>, id: string) =>
  html`<span class="user-cell"><span class="user-name">${names.get(id) ?? 'unknown user'}</span><span class="muted mono small">${id}</span></span>`;

const confLink = (guildId: string, n: number | null) =>
  n === null ? html`<span class="muted">—</span>` : html`<a class="mono" href="/g/${guildId}/confessions?view=${n}" data-drawer>#${n}</a>`;

// ------------------------------------------------------------------ queue

export interface QueueData {
  pending: Confession[];
  totalPending: number;
  approvalRequired: boolean;
  filterAction: 'reject' | 'queue';
  modChannelName: string | null;
}

export function queuePage(d: QueueData, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}`;
  const mode = d.approvalRequired
    ? 'Every confession needs approval.'
    : d.filterAction === 'queue'
      ? 'Only confessions that match a blocked word come here.'
      : 'Approval is off, and blocked words are rejected automatically, so nothing new will arrive here.';
  return html`
    ${pageHeader({
      title: 'Approval Queue',
      description: html`${mode} ${d.modChannelName ? html`Moderators can also act from <strong>#${d.modChannelName}</strong> in Discord.` : ''}`,
      actions: linkButton({ href: `${base}/settings/moderation`, label: 'Queue settings', icon: 'sliders', variant: 'ghost' }),
    })}
    ${!v.authorized && d.pending.length ? callout('neutral', 'You can read pending confessions, but approving and rejecting need Administrator or a moderator role.', 'View only') : ''}
    ${d.pending.length === 0
      ? html`<div class="table-card">${emptyState({ icon: 'circle-check', title: 'All caught up', body: 'No confessions are waiting for review.', action: linkButton({ href: `${base}/confessions`, label: 'Browse confessions', size: 'sm' }) })}</div>`
      : html`
        <p class="list-summary">${icon('inbox', { size: 14 })}<strong>${d.totalPending}</strong> waiting, oldest first${d.totalPending > d.pending.length ? ` (showing the first ${d.pending.length})` : ''}</p>
        <div class="queue">${d.pending.map(
          (c) => html`<article class="queue-item${c.flagged ? ' is-flagged' : ''}" aria-labelledby="q-${c.id}">
            <header class="queue-item-head">
              <h2 class="queue-item-title" id="q-${c.id}">Confession #${c.number}</h2>
              ${c.flagged ? badge('Matched a blocked word', 'warning', 'flag') : ''}
              ${c.hasImage ? badge('Image', 'neutral', 'image', 'The image is attached to the review message in Discord') : ''}
              <span class="queue-item-time muted small">${icon('clock', { size: 12 })}${fmtDate(c.createdAt)}</span>
            </header>
            <div class="queue-item-body">${confessionBody(c)}</div>
            <footer class="queue-item-actions">
              ${v.authorized
                ? html`${postButton({ action: `${base}/queue/${c.id}/approve`, session: v.session, label: 'Approve', icon: 'check', variant: 'success', size: 'sm' })}
                  ${postButton({
                    action: `${base}/queue/${c.id}/reject`,
                    session: v.session,
                    label: 'Reject',
                    icon: 'x',
                    variant: 'danger-soft',
                    size: 'sm',
                    confirm: { title: `Reject confession #${c.number}?`, body: 'Its text and author are discarded and it will not be posted. This cannot be undone.', confirmLabel: 'Reject' },
                  })}`
                : ''}
              <a class="btn btn-ghost btn-sm ml-auto" href="${base}/confessions?view=${c.number}" data-drawer>Details${icon('chevron-right')}</a>
            </footer>
          </article>`,
        )}</div>`}`;
}

// --------------------------------------------------------------- activity

const ACTIVITY: Record<ActivityKind, { label: string; tone: Tone; icon: IconName; verb: string }> = {
  approved: { label: 'Approved', tone: 'success', icon: 'circle-check', verb: 'approved' },
  rejected: { label: 'Rejected', tone: 'danger', icon: 'circle-x', verb: 'rejected' },
  deleted: { label: 'Deleted', tone: 'neutral', icon: 'trash', verb: 'deleted' },
  revealed: { label: 'Revealed', tone: 'warning', icon: 'eye', verb: 'revealed the author of' },
  blocked: { label: 'Blocked', tone: 'info', icon: 'user-x', verb: 'blocked' },
};

export function activityLine(a: ActivityEntry, names: Map<string, string>, guildId: string): SafeHtml {
  const m = ACTIVITY[a.kind];
  const who = html`<strong>${names.get(a.actorId) ?? 'unknown user'}</strong>`;
  const what =
    a.kind === 'blocked'
      ? a.detail === 'confession'
        ? html`the author of a confession`
        : html`a user by ID`
      : confLink(guildId, a.confessionNumber);
  const via = a.kind === 'revealed' && a.detail ? html` <span class="muted">via ${METHOD_LABEL[a.detail as RevealMethod] ?? a.detail}</span>` : '';
  return html`<li class="activity-item"><span class="timeline-icon timeline-${m.tone}">${icon(m.icon, { size: 12 })}</span><p class="activity-text">${who} ${m.verb} ${what}${via}</p><span class="activity-time muted small">${fmtDate(a.at)}</span></li>`;
}

export interface ActivityData {
  rows: ActivityEntry[];
  total: number;
  page: number;
  pageSize: number;
  kind: ActivityKind | undefined;
  names: Map<string, string>;
}

export function activityPage(d: ActivityData, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}/moderation`;
  return html`
    ${pageHeader({ title: 'Moderation', description: 'Moderator actions in this server, newest first: approvals, rejections, deletions, reveals and blocks, from the dashboard and from Discord.' })}
    ${tabs(
      [
        { label: 'All', href: base, active: !d.kind },
        ...(['approved', 'rejected', 'deleted', 'revealed', 'blocked'] as const).map((k) => ({ label: ACTIVITY[k].label, href: base + qs({ type: k }), active: d.kind === k })),
      ],
      'Filter by action',
    )}
    <div class="table-card">
      ${d.rows.length === 0
        ? emptyState({ icon: 'shield', title: d.kind ? `No ${ACTIVITY[d.kind].label.toLowerCase()} actions` : 'No moderator activity yet', body: 'Actions taken by moderators will show up here.' })
        : html`<table class="table table-responsive">
          <thead><tr><th scope="col">Action</th><th scope="col">Confession</th><th scope="col">Moderator</th><th scope="col">Details</th><th scope="col">When</th></tr></thead>
          <tbody>${d.rows.map((a) => {
            const m = ACTIVITY[a.kind];
            return html`<tr>
              <td data-label="Action">${badge(m.label, m.tone, m.icon)}</td>
              <td data-label="Confession">${a.kind === 'blocked' ? html`<span class="muted">—</span>` : confLink(v.guildId, a.confessionNumber)}</td>
              <td data-label="Moderator">${userCell(d.names, a.actorId)}</td>
              <td data-label="Details" class="muted">${a.kind === 'revealed' ? `via ${METHOD_LABEL[a.detail as RevealMethod] ?? a.detail}` : a.kind === 'blocked' ? (a.detail === 'confession' ? 'From a confession' : 'By user ID') : ''}</td>
              <td data-label="When" class="nowrap muted">${fmtDate(a.at)}</td>
            </tr>`;
          })}</tbody></table>
          ${pagination(base, { type: d.kind }, d.page, d.total, d.pageSize)}`}
    </div>
    <p class="footnote">${icon('info', { size: 12 })}Built from what Whisper already stores. Each confession only remembers its latest moderator action, automatic rejections have no moderator, and unblocks are not recorded.</p>`;
}

// ----------------------------------------------------------------- blocks

export function blocksPage(d: { blocks: BlockEntry[]; names: Map<string, string> }, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}`;
  return html`
    ${pageHeader({ title: 'Blocked Authors', description: 'Members on this list cannot submit confessions in this server.' })}
    ${callout('info', html`Blocks are stored as keyed hashes, so Whisper can check them but cannot show who they belong to. The entry code is the start of that hash. To block someone from a confession, use <strong>Block author</strong> on the confession.`)}
    ${v.authorized
      ? card({
          title: 'Block a user by ID',
          icon: 'user-plus',
          description: 'In Discord, enable Developer Mode, right-click a member and choose Copy User ID.',
          body: html`<form method="post" action="${base}/blocks" class="inline-fields" data-confirm="This member won't be able to submit confessions in this server until they are unblocked." data-confirm-title="Block this user?" data-confirm-label="Block user" data-confirm-tone="primary">
            ${csrfField(v.session)}
            ${input({ name: 'user_id', id: 'user_id', value: '', attrs: html` inputmode="numeric" pattern="\\d{17,20}" required placeholder="e.g. 123456789012345678" aria-label="Discord user ID" autocomplete="off" title="A Discord user ID is 17 to 20 digits"` })}
            <button class="btn btn-primary" type="submit">${icon('user-x')}<span>Block user</span></button>
          </form>`,
        })
      : ''}
    <div class="table-card">
      <div class="table-card-header">
        <h2 class="card-title">Blocked <span class="muted">${d.blocks.length}</span></h2>
        ${d.blocks.length > 5 ? html`<div class="search-field needs-js">${icon('search', { size: 14 })}<input class="input input-sm" type="search" placeholder="Search entries…" aria-label="Search blocked entries" data-filter="#blocks-table" data-filter-items="tbody tr" data-hotkey="/"></div>` : ''}
      </div>
      ${d.blocks.length === 0
        ? emptyState({ icon: 'user-x', title: 'Nobody is blocked', body: 'Blocked members will be listed here.', compact: true })
        : html`<table class="table table-responsive" id="blocks-table">
          <thead><tr><th scope="col">Entry</th><th scope="col">Source</th><th scope="col">Blocked by</th><th scope="col">Date</th><th scope="col" class="col-actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${d.blocks.map(
            (b) => html`<tr data-filter-text="${b.authorHash.slice(0, 8)} ${d.names.get(b.addedBy) ?? ''} ${b.addedBy} ${b.source === 'confession' ? 'from a confession' : 'by user id'}">
              <td data-label="Entry"><code class="hash" data-tooltip="Keyed hash; cannot be reversed">${b.authorHash.slice(0, 8)}</code></td>
              <td data-label="Source">${b.source === 'confession' ? badge('From a confession', 'neutral', 'message-square') : badge('By user ID', 'neutral', 'at-sign')}</td>
              <td data-label="Blocked by">${userCell(d.names, b.addedBy)}</td>
              <td data-label="Date" class="nowrap muted">${fmtDate(b.createdAt)}</td>
              <td class="col-actions">${v.authorized
                ? postButton({
                    action: `${base}/blocks/unblock`,
                    session: v.session,
                    label: 'Unblock',
                    variant: 'ghost',
                    size: 'sm',
                    hidden: { hash: b.authorHash },
                    confirm: { title: `Unblock entry ${b.authorHash.slice(0, 8)}?`, body: 'Whoever this entry belongs to will be able to submit confessions again.', confirmLabel: 'Unblock', tone: 'primary' },
                  })
                : ''}</td>
            </tr>`,
          )}</tbody></table>
          <div class="filter-empty" hidden>${emptyState({ icon: 'search', title: 'No matching entries', compact: true })}</div>`}
    </div>`;
}

// ------------------------------------------------------------------ audit

export interface AuditData {
  rows: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  names: Map<string, string>;
  filters: { number: number | undefined; method: RevealMethod | undefined; revealer: string; sort: 'newest' | 'oldest' };
}

export function auditPage(d: AuditData, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}/audit`;
  const f = d.filters;
  const filtered = !!(f.number || f.method || f.revealer);
  return html`
    ${pageHeader({ title: 'Reveal Audit Log', description: 'Every time someone reveals who wrote a confession, it is recorded here, from Discord or the dashboard. The author is never stored in this log.' })}
    <form class="toolbar" method="get" action="${base}" data-autosubmit>
      ${input({ name: 'number', id: 'audit-number', type: 'number', value: f.number ? String(f.number) : '', prefix: icon('hash', { size: 14 }), attrs: html` min="1" placeholder="Number" aria-label="Confession number"` })}
      <div class="search-field grow">${icon('search', { size: 14 })}<input class="input" type="search" name="revealer" value="${f.revealer}" placeholder="Moderator user ID" aria-label="Moderator user ID" inputmode="numeric" pattern="\\d{17,20}" title="A Discord user ID is 17 to 20 digits"></div>
      ${select({ name: 'method', id: 'audit-method', value: f.method ?? '', options: [{ value: '', label: 'All methods' }, ...(['web', 'command', 'context_menu'] as const).map((m) => ({ value: m, label: METHOD_LABEL[m] }))], attrs: html` aria-label="Method"` })}
      ${select({ name: 'sort', id: 'audit-sort', value: f.sort, options: [{ value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' }], attrs: html` aria-label="Sort order"` })}
      <button class="btn btn-secondary" type="submit">${icon('filter')}<span>Apply</span></button>
      ${filtered || f.sort === 'oldest' ? html`<a class="btn btn-ghost" href="${base}">${icon('x')}<span>Clear</span></a>` : ''}
    </form>
    <div class="table-card">
      ${d.rows.length === 0
        ? emptyState(filtered ? { icon: 'search', title: 'No reveals match these filters' } : { icon: 'history', title: 'No reveals yet', body: 'When a moderator reveals an author, it will be recorded here.' })
        : html`<table class="table table-responsive">
          <thead><tr><th scope="col">When</th><th scope="col">Revealed by</th><th scope="col">Confession</th><th scope="col">Method</th></tr></thead>
          <tbody>${d.rows.map(
            (a) => html`<tr>
              <td data-label="When" class="nowrap">${fmtDate(a.createdAt, { relative: false })}</td>
              <td data-label="Revealed by"><a class="user-cell-link" href="${base + qs({ revealer: a.revealerId })}" data-tooltip="Show reveals by this moderator">${userCell(d.names, a.revealerId)}</a></td>
              <td data-label="Confession">${confLink(v.guildId, a.confessionNumber)}</td>
              <td data-label="Method">${badge(METHOD_LABEL[a.method], a.method === 'web' ? 'accent' : 'neutral', a.method === 'web' ? 'layout-dashboard' : 'message-square')}</td>
            </tr>`,
          )}</tbody></table>
          ${pagination(base, { number: f.number, method: f.method, revealer: f.revealer, sort: f.sort === 'oldest' ? 'oldest' : undefined }, d.page, d.total, d.pageSize)}`}
    </div>`;
}

// ------------------------------------------------------------ blocked words

export interface WordsData {
  words: BlockedWord[];
  names: Map<string, string>;
  filterAction: 'reject' | 'queue';
  error?: string | undefined;
  form?: { pattern: string; isRegex: boolean } | undefined;
  test?: string | undefined;
  testResult?: string | null | undefined;
}

export function wordsPage(d: WordsData, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}/words`;
  return html`
    ${pageHeader({
      title: 'Blocked Words',
      description: html`Confessions that contain any of these are ${d.filterAction === 'queue' ? html`<strong>sent to the approval queue</strong>` : html`<strong>rejected</strong>`}. <a href="/g/${v.guildId}/settings/moderation">Change</a>`,
    })}
    <div class="grid-2">
      ${card({
        title: 'Add an entry',
        icon: 'plus',
        description: 'Plain words match whole words, ignoring case, accents and look-alike characters. Regular expressions are checked for patterns that could freeze the bot.',
        body: html`<form method="post" action="${base}" class="stack-sm">
          ${csrfField(v.session)}
          <div class="field${d.error ? ' has-error' : ''}">
            <label class="field-label" for="pattern">Word or pattern</label>
            ${input({ name: 'pattern', id: 'pattern', value: d.form?.pattern ?? '', error: d.error, attrs: html` maxlength="200" required placeholder="e.g. badword" autocomplete="off" spellcheck="false"` })}
            ${d.error ? html`<p class="field-error" id="pattern-error" role="alert">${icon('circle-x', { size: 14 })}${d.error}</p>` : ''}
          </div>
          <div class="form-row">
            <label class="checkbox"><input type="checkbox" name="is_regex"${d.form?.isRegex ? html` checked` : ''}><span>Regular expression</span></label>
            <button class="btn btn-primary ml-auto" type="submit">${icon('plus')}<span>Add</span></button>
          </div>
        </form>`,
      })}
      ${card({
        title: 'Test the list',
        icon: 'zap',
        description: 'Check whether a sample confession would be caught. Nothing is saved.',
        body: html`<form method="post" action="${base}/test" class="stack-sm">
          ${csrfField(v.session)}
          <textarea class="input" name="text" rows="3" maxlength="4000" placeholder="Type a sample confession…" aria-label="Sample confession">${d.test ?? ''}</textarea>
          <div class="form-row">
            ${d.test !== undefined
              ? d.testResult
                ? html`<p class="test-result is-blocked" role="status">${icon('ban', { size: 14 })}Caught by <code>${d.testResult}</code></p>`
                : html`<p class="test-result is-clear" role="status">${icon('circle-check', { size: 14 })}Nothing matched</p>`
              : ''}
            <button class="btn btn-secondary ml-auto" type="submit">${icon('zap')}<span>Test</span></button>
          </div>
        </form>`,
      })}
    </div>
    <div class="table-card">
      <div class="table-card-header">
        <h2 class="card-title">Entries <span class="muted">${d.words.length}</span></h2>
        ${d.words.length > 5 ? html`<div class="search-field needs-js">${icon('search', { size: 14 })}<input class="input input-sm" type="search" placeholder="Search entries…" aria-label="Search entries" data-filter="#words-table" data-filter-items="tbody tr" data-hotkey="/"></div>` : ''}
      </div>
      ${d.words.length === 0
        ? emptyState({ icon: 'ban', title: 'No blocked words yet', body: 'Add a word or pattern above.', compact: true })
        : html`<table class="table table-responsive" id="words-table">
          <thead><tr><th scope="col">Entry</th><th scope="col">Type</th><th scope="col">Added by</th><th scope="col">Added</th><th scope="col" class="col-actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${d.words.map(
            (w) => html`<tr data-filter-text="${w.pattern.toLowerCase()}">
              <td data-label="Entry"><code class="word">${w.pattern}</code></td>
              <td data-label="Type">${w.isRegex ? badge('Regex', 'accent', 'code') : badge('Word', 'neutral')}</td>
              <td data-label="Added by" class="muted">${d.names.get(w.createdBy) ?? w.createdBy}</td>
              <td data-label="Added" class="nowrap muted">${fmtDate(w.createdAt)}</td>
              <td class="col-actions">${postButton({
                action: `${base}/${w.id}/delete`,
                session: v.session,
                label: `Remove ${w.pattern}`,
                icon: 'trash',
                variant: 'ghost',
                size: 'sm',
                iconOnly: true,
                confirm: { title: 'Remove this entry?', body: `"${w.pattern}" will no longer be blocked.`, confirmLabel: 'Remove' },
              })}</td>
            </tr>`,
          )}</tbody></table>
          <div class="filter-empty" hidden>${emptyState({ icon: 'search', title: 'No matching entries', compact: true })}</div>`}
    </div>`;
}
