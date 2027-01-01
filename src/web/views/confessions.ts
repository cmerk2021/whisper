import type { Result } from '../../bot/service.js';
import type { Confession, ConfessionFilter, ConfessionStats } from '../../db/confessions.js';
import type { AuditEntry } from '../../db/moderation.js';
import { html, type SafeHtml } from '../html.js';
import { icon } from '../icons.js';
import { badge, callout, emptyState, fmtDate, input, linkButton, pageHeader, pagination, postButton, select, statusBadge, tabs } from '../ui.js';
import { qs, type ViewCtx } from './common.js';

export interface BrowserFilters {
  q: string;
  status: ConfessionFilter | undefined;
  number: number | undefined;
  sort: 'newest' | 'oldest';
}

export interface DetailData {
  conf: Confession;
  audit: AuditEntry[];
  names: Map<string, string>;
}

export interface RevealOutcome {
  number: number;
  result: Result & { userId?: string; username?: string };
}

export interface BrowserData {
  rows: Confession[];
  total: number;
  page: number;
  pageSize: number;
  filters: BrowserFilters;
  counts: ConfessionStats;
  detail: DetailData | null;
  /** `view` was requested but no such confession exists. */
  detailMissing: number | null;
  reveal: RevealOutcome | null;
}

const METHOD = { command: '/getconfession', context_menu: 'Context menu', web: 'Dashboard' } as const;

/** Links to the Discord message and thread. Deleted confessions have neither any more. */
export function discordLink(guildId: string, c: Pick<Confession, 'status' | 'channelId' | 'channelMessageId'>): string | null {
  return c.status !== 'deleted' && c.channelId && c.channelMessageId ? `https://discord.com/channels/${guildId}/${c.channelId}/${c.channelMessageId}` : null;
}

export function threadLink(guildId: string, c: Pick<Confession, 'status' | 'threadId'>): string | null {
  return c.status !== 'deleted' && c.threadId ? `https://discord.com/channels/${guildId}/${c.threadId}` : null;
}

/** Confession text is untrusted: it only ever goes through `html` and is styled with white-space: pre-wrap. */
export function confessionBody(c: Confession, opts: { clamp?: boolean } = {}): SafeHtml {
  if (c.content) return html`<div class="confession-text${opts.clamp ? ' clamp-2' : ''}">${c.content}</div>`;
  if (c.hasImage) return html`<div class="confession-text muted">${icon('image', { size: 14 })} Image only</div>`;
  if (c.status === 'rejected' || c.status === 'deleted') return html`<div class="confession-text is-cleared">Content discarded when the confession was ${c.status}</div>`;
  return html`<div class="confession-text is-cleared">No text</div>`;
}

function authorState(c: Confession): SafeHtml {
  if (c.authorEnc) return badge('Encrypted', 'accent', 'lock', 'Stored encrypted. Only a moderator reveal can read it.');
  if (c.authorWipedAt) return html`${badge('Erased', 'neutral', 'trash')} <span class="muted small">by retention, ${fmtDate(c.authorWipedAt)}</span>`;
  return badge('Erased', 'neutral', 'trash', 'Rejected and deleted confessions keep no author.');
}

function detailDrawer(d: DetailData, v: ViewCtx, closeHref: string): SafeHtml {
  const c = d.conf;
  const name = (id: string | null) => (id ? (d.names.get(id) ?? id) : '');
  const msg = discordLink(v.guildId, c);
  const thread = threadLink(v.guildId, c);
  const base = `/g/${v.guildId}`;

  type Ev = { at: number; icon: Parameters<typeof icon>[0]; tone: string; text: SafeHtml };
  const events: Ev[] = [{ at: c.createdAt, icon: 'message-square', tone: 'neutral', text: html`Submitted anonymously${c.flagged ? html` · ${badge('Flagged', 'warning', 'flag')} matched a blocked word` : ''}` }];
  if (c.postedAt) {
    events.push({ at: c.postedAt, icon: 'circle-check', tone: 'success', text: c.resolvedBy && c.status === 'posted' ? html`Approved by <strong>${name(c.resolvedBy)}</strong> and published` : html`Published` });
  }
  if (c.status === 'rejected') {
    events.push({ at: c.resolvedAt ?? c.createdAt, icon: 'circle-x', tone: 'danger', text: c.resolvedBy ? html`Rejected by <strong>${name(c.resolvedBy)}</strong>` : html`Rejected automatically (blocked word, or it could not be posted)` });
  }
  if (c.status === 'deleted' && c.resolvedAt) events.push({ at: c.resolvedAt, icon: 'trash', tone: 'neutral', text: html`Deleted by <strong>${name(c.resolvedBy)}</strong>` });
  if (c.authorWipedAt) events.push({ at: c.authorWipedAt, icon: 'lock', tone: 'neutral', text: html`Author erased by the retention policy` });
  for (const a of d.audit) events.push({ at: a.createdAt, icon: 'eye', tone: 'warning', text: html`Author revealed by <strong>${name(a.revealerId)}</strong> via ${METHOD[a.method]}` });
  events.sort((a, b) => a.at - b.at);

  const actions: SafeHtml[] = [];
  if (v.authorized && c.status === 'pending') {
    actions.push(
      postButton({ action: `${base}/queue/${c.id}/approve`, session: v.session, label: 'Approve', icon: 'check', variant: 'success', hidden: { _return: `confessions?view=${c.number}` } }),
      postButton({
        action: `${base}/queue/${c.id}/reject`,
        session: v.session,
        label: 'Reject',
        icon: 'x',
        variant: 'danger-soft',
        hidden: { _return: `confessions?view=${c.number}` },
        confirm: { title: `Reject confession #${c.number}?`, body: 'Its text and author are discarded and it will not be posted. This cannot be undone.', confirmLabel: 'Reject' },
      }),
    );
  }
  if (v.authorized && c.authorEnc) {
    actions.push(
      postButton({
        action: `${base}/confessions/${c.number}/block`,
        session: v.session,
        label: 'Block author',
        icon: 'user-x',
        variant: 'secondary',
        confirm: { title: `Block the author of #${c.number}?`, body: "They won't be able to submit confessions in this server. You won't see who they are, and nothing is added to the reveal audit log.", confirmLabel: 'Block author', tone: 'primary' },
      }),
    );
  }
  if (v.authorized && c.status !== 'deleted') {
    actions.push(
      postButton({
        action: `${base}/confessions/${c.number}/delete`,
        session: v.session,
        label: 'Delete',
        icon: 'trash',
        variant: 'danger-soft',
        confirm: { title: `Delete confession #${c.number}?`, body: 'The Discord message and its thread are deleted, and the text and author are erased from Whisper. This cannot be undone.', confirmLabel: 'Delete confession' },
      }),
    );
  }

  return html`<div class="drawer-layer" id="drawer" data-close-href="${closeHref}">
    <a class="drawer-backdrop" href="${closeHref}" data-drawer-close tabindex="-1" aria-hidden="true"></a>
    <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabindex="-1">
      <header class="drawer-header">
        <div class="drawer-heading">
          <p class="eyebrow">Confession</p>
          <h2 class="drawer-title" id="drawer-title">#${c.number} ${statusBadge(c.status)}</h2>
        </div>
        <a class="btn btn-ghost btn-icon" href="${closeHref}" data-drawer-close aria-label="Close details">${icon('x', { size: 18 })}</a>
      </header>
      <div class="drawer-body">
        <section class="drawer-section">
          <div class="confession-box">${confessionBody(c)}</div>
          ${c.hasImage ? html`<p class="meta-line">${icon('image', { size: 14 })}Includes an image. Whisper doesn't store images; ${msg ? html`<a href="${msg}" target="_blank" rel="noopener noreferrer">view it in Discord</a>` : 'it lives on the Discord message'}.</p>` : ''}
          ${msg || thread
            ? html`<div class="button-row">
              ${msg ? linkButton({ href: msg, label: 'Open message', icon: 'message-square', size: 'sm', external: true }) : ''}
              ${thread ? linkButton({ href: thread, label: 'Open thread', icon: 'messages-square', size: 'sm', external: true }) : ''}
            </div>`
            : ''}
        </section>

        <section class="drawer-section">
          <h3 class="section-label">Details</h3>
          <dl class="kv">
            <div class="kv-row"><dt>Status</dt><dd>${statusBadge(c.status)}${c.flagged ? html` ${badge('Flagged', 'warning', 'flag')}` : ''}</dd></div>
            <div class="kv-row"><dt>Submitted</dt><dd>${fmtDate(c.createdAt, { relative: false })}</dd></div>
            ${c.postedAt ? html`<div class="kv-row"><dt>Published</dt><dd>${fmtDate(c.postedAt, { relative: false })}</dd></div>` : ''}
            ${c.resolvedBy ? html`<div class="kv-row"><dt>Handled by</dt><dd>${name(c.resolvedBy)} <span class="muted mono small">${c.resolvedBy}</span></dd></div>` : ''}
            <div class="kv-row"><dt>Thread</dt><dd>${thread ? html`<a href="${thread}" target="_blank" rel="noopener noreferrer">Open thread ${icon('external-link', { size: 12 })}</a>` : html`<span class="muted">None</span>`}</dd></div>
            <div class="kv-row"><dt>Author</dt><dd>${authorState(c)}</dd></div>
          </dl>
        </section>

        <section class="drawer-section">
          <h3 class="section-label">History</h3>
          <ol class="timeline">${events.map((e) => html`<li class="timeline-item"><span class="timeline-icon timeline-${e.tone}">${icon(e.icon, { size: 12 })}</span><div class="timeline-text"><p>${e.text}</p><p class="muted small">${fmtDate(e.at)}</p></div></li>`)}</ol>
        </section>

        ${actions.length ? html`<section class="drawer-section"><h3 class="section-label">Actions</h3><div class="button-row">${actions}</div></section>` : ''}
        ${!v.authorized ? html`<section class="drawer-section">${callout('neutral', 'Approving, rejecting, blocking, deleting and revealing need Administrator or a moderator role.', 'View only')}</section>` : ''}

        ${v.authorized && c.authorEnc
          ? html`<section class="drawer-section danger-zone">
            <h3 class="section-label">${icon('eye', { size: 14 })}Reveal author</h3>
            <p class="small">Revealing shows you the Discord account that wrote this confession. Use it only when a confession breaks the rules.</p>
            <ul class="small reveal-facts">
              <li>Your name, the confession number and the time are permanently recorded in the <a href="${base}/audit">reveal audit log</a>, which every manager of this server can see.</li>
              <li>The author's identity is shown only to you and is not stored in the log.</li>
              <li>To stop someone confessing, <strong>Block author</strong> is usually enough and doesn't reveal anyone.</li>
            </ul>
            <form method="post" action="${base}/confessions/${c.number}/reveal" class="reveal-form"
              data-confirm="You are about to see who wrote confession #${c.number}. This is recorded under your name in the reveal audit log."
              data-confirm-title="Reveal the author of #${c.number}?" data-confirm-label="Reveal author" data-confirm-tone="danger">
              <input type="hidden" name="_csrf" value="${v.session?.csrfToken ?? ''}">
              <label class="checkbox"><input type="checkbox" name="ack" required><span>I understand this reveal will be recorded in the audit log under my name.</span></label>
              <button type="submit" class="btn btn-danger">${icon('eye')}<span>Reveal author</span></button>
            </form>
          </section>`
          : ''}
      </div>
    </aside>
  </div>`;
}

function revealModal(r: RevealOutcome, v: ViewCtx, closeHref: string): SafeHtml {
  const ok = r.result.ok && r.result.userId;
  return html`<div class="modal-layer" id="reveal-result" role="dialog" aria-modal="true" aria-labelledby="reveal-title">
    <a class="modal-backdrop" href="${closeHref}" data-dismiss-layer tabindex="-1" aria-hidden="true"></a>
    <div class="modal modal-sensitive" tabindex="-1">
      <div class="modal-icon modal-icon-${ok ? 'warning' : 'danger'}">${icon(ok ? 'eye' : 'circle-x', { size: 20 })}</div>
      <h2 class="modal-title" id="reveal-title">${ok ? `Author of confession #${r.number}` : 'Reveal failed'}</h2>
      ${ok
        ? html`<div class="reveal-identity">
            <p class="reveal-name">${r.result.username ?? 'unknown user'}</p>
            <div class="reveal-id"><code>${r.result.userId!}</code><button type="button" class="btn btn-ghost btn-sm btn-icon needs-js" data-copy="${r.result.userId!}" aria-label="Copy user ID" data-tooltip="Copy user ID">${icon('copy', { size: 14 })}</button></div>
          </div>
          ${callout('warning', html`This is sensitive. Don't share it beyond the moderators who need it. This reveal was recorded in the <a href="/g/${v.guildId}/audit">reveal audit log</a> under your name.`)}`
        : callout('danger', r.result.message)}
      <div class="modal-actions">
        <a class="btn btn-secondary" href="/g/${v.guildId}/audit">${icon('history')}<span>Audit log</span></a>
        <a class="btn btn-primary" href="${closeHref}" data-dismiss-layer>Close</a>
      </div>
    </div>
  </div>`;
}

export function browserPage(d: BrowserData, v: ViewCtx): SafeHtml {
  const base = `/g/${v.guildId}/confessions`;
  const f = d.filters;
  const keep = { q: f.q, number: f.number, sort: f.sort === 'oldest' ? 'oldest' : undefined, status: f.status, page: d.page > 1 ? d.page : undefined };
  const listHref = base + qs(keep);
  const viewHref = (n: number) => base + qs({ ...keep, view: n });
  const tabHref = (status?: string) => base + qs({ q: f.q, number: f.number, sort: keep.sort, status });
  const c = d.counts;
  const filtered = !!(f.q || f.number || f.status);

  const table = html`<div class="table-card">
    <table class="table table-responsive table-clickable">
      <thead><tr><th scope="col" class="col-num">#</th><th scope="col">Confession</th><th scope="col">Status</th><th scope="col">Submitted</th><th scope="col">Thread</th><th scope="col" class="col-actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${d.rows.map((r) => {
        const thread = threadLink(v.guildId, r);
        const msg = discordLink(v.guildId, r);
        return html`<tr data-href="${viewHref(r.number)}">
          <td class="col-num" data-label="#"><a class="mono row-link" href="${viewHref(r.number)}" data-drawer>#${r.number}</a></td>
          <td class="col-content" data-label="Confession">${confessionBody(r, { clamp: true })}${r.hasImage || r.flagged ? html`<div class="row-meta">${r.hasImage ? badge('Image', 'neutral', 'image') : ''}${r.flagged ? badge('Flagged', 'warning', 'flag') : ''}</div>` : ''}</td>
          <td data-label="Status">${statusBadge(r.status)}</td>
          <td class="nowrap muted" data-label="Submitted">${fmtDate(r.createdAt)}</td>
          <td data-label="Thread"${thread ? '' : html` class="is-empty"`}>${thread ? html`<a class="icon-link" href="${thread}" target="_blank" rel="noopener noreferrer" data-tooltip="Open thread in Discord">${icon('messages-square', { size: 14 })}<span class="sr-only">Open thread</span></a>` : html`<span class="muted">—</span>`}</td>
          <td class="col-actions"><div class="row-actions">
            ${msg ? html`<a class="btn btn-ghost btn-sm btn-icon" href="${msg}" target="_blank" rel="noopener noreferrer" aria-label="Open #${r.number} in Discord" data-tooltip="Open in Discord">${icon('external-link')}</a>` : ''}
            <a class="btn btn-secondary btn-sm" href="${viewHref(r.number)}" data-drawer>View</a>
          </div></td>
        </tr>`;
      })}</tbody>
    </table>
    ${pagination(base, { q: f.q, number: f.number, sort: keep.sort, status: f.status }, d.page, d.total, d.pageSize)}
  </div>`;

  return html`
    ${pageHeader({
      title: 'Confessions',
      description: 'Every confession submitted in this server. Authors are never shown here.',
      actions: c.pending ? linkButton({ href: `/g/${v.guildId}/queue`, label: `Review ${c.pending} pending`, icon: 'inbox', variant: 'primary' }) : undefined,
    })}
    ${tabs(
      [
        { label: 'All', href: tabHref(), active: !f.status, count: c.total },
        { label: 'Pending', href: tabHref('pending'), active: f.status === 'pending', count: c.pending },
        { label: 'Published', href: tabHref('posted'), active: f.status === 'posted', count: c.posted },
        { label: 'Approved', href: tabHref('approved'), active: f.status === 'approved', count: c.approved },
        { label: 'Rejected', href: tabHref('rejected'), active: f.status === 'rejected', count: c.rejected },
        { label: 'Deleted', href: tabHref('deleted'), active: f.status === 'deleted', count: c.deleted },
      ],
      'Filter by status',
    )}
    <form class="toolbar" method="get" action="${base}" role="search" data-autosubmit>
      ${f.status ? html`<input type="hidden" name="status" value="${f.status}">` : ''}
      <div class="search-field grow">${icon('search', { size: 14 })}<input class="input" type="search" name="q" value="${f.q}" placeholder="Search confession text…" aria-label="Search confession text" maxlength="200" data-hotkey="/"></div>
      ${input({ name: 'number', id: 'filter-number', type: 'number', value: f.number ? String(f.number) : '', prefix: icon('hash', { size: 14 }), attrs: html` min="1" placeholder="Number" aria-label="Confession number"` })}
      ${select({ name: 'sort', id: 'filter-sort', value: f.sort, options: [{ value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' }], attrs: html` aria-label="Sort order"` })}
      <button class="btn btn-secondary" type="submit">${icon('filter')}<span>Apply</span></button>
      ${filtered || f.sort === 'oldest' ? html`<a class="btn btn-ghost" href="${base}">${icon('x')}<span>Clear</span></a>` : ''}
    </form>
    ${d.rows.length === 0
      ? html`<div class="table-card">${emptyState(
          filtered
            ? { icon: 'search', title: 'No confessions match', body: 'Try a different search or status filter.', action: linkButton({ href: base, label: 'Clear filters', size: 'sm' }) }
            : { icon: 'message-square', title: 'No confessions yet', body: 'Once members confess with the Confess button or /confess, they appear here.' },
        )}</div>`
      : table}
    ${d.detailMissing ? callout('warning', `Confession #${d.detailMissing} doesn't exist.`) : ''}
    ${d.detail ? detailDrawer(d.detail, v, listHref) : ''}
    ${d.reveal ? revealModal(d.reveal, v, d.detail ? viewHref(d.reveal.number) : listHref) : ''}`;
}
