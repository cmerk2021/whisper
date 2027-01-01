import type { ConfessionStatus } from '../db/confessions.js';
import type { Session } from '../db/sessions.js';
import { html, type SafeHtml } from './html.js';
import { icon, type IconName } from './icons.js';

/**
 * Shared dashboard components. Everything here renders through `html`, so
 * interpolated values are escaped. Interactive behaviour lives in
 * public/app.js and is progressive: every form and link works without it.
 */

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'pending' | 'info';

export function csrfField(s: Session | null): SafeHtml {
  return html`<input type="hidden" name="_csrf" value="${s?.csrfToken ?? ''}">`;
}

export function badge(label: string | number, tone: Tone = 'neutral', ic?: IconName, tip?: string): SafeHtml {
  return html`<span class="badge badge-${tone}"${tip ? html` data-tooltip="${tip}"` : ''}>${ic ? icon(ic, { size: 12 }) : ''}${label}</span>`;
}

export function dot(tone: Tone): SafeHtml {
  return html`<span class="status-dot status-dot-${tone}" aria-hidden="true"></span>`;
}

const STATUS: Record<ConfessionStatus, { label: string; tone: Tone; icon: IconName }> = {
  pending: { label: 'Pending', tone: 'pending', icon: 'clock' },
  posted: { label: 'Published', tone: 'success', icon: 'circle-check' },
  rejected: { label: 'Rejected', tone: 'danger', icon: 'circle-x' },
  deleted: { label: 'Deleted', tone: 'neutral', icon: 'trash' },
};

export function statusLabel(s: ConfessionStatus): string {
  return STATUS[s].label;
}

export function statusBadge(s: ConfessionStatus): SafeHtml {
  const m = STATUS[s];
  return badge(m.label, m.tone, m.icon);
}

export interface Crumb {
  label: string;
  href?: string;
}

export function pageHeader(o: { title: string; description?: string | SafeHtml; actions?: SafeHtml; eyebrow?: SafeHtml }): SafeHtml {
  return html`<header class="page-header">
    <div class="page-header-text">
      ${o.eyebrow ?? ''}
      <h1 class="page-title">${o.title}</h1>
      ${o.description ? html`<p class="page-description">${o.description}</p>` : ''}
    </div>
    ${o.actions ? html`<div class="page-actions">${o.actions}</div>` : ''}
  </header>`;
}

export function card(o: { title?: string; description?: string | SafeHtml; actions?: SafeHtml; body: SafeHtml; flush?: boolean; id?: string; className?: string; icon?: IconName }): SafeHtml {
  const head =
    o.title || o.actions
      ? html`<div class="card-header">
          <div class="card-heading">${o.icon ? html`<span class="card-icon">${icon(o.icon)}</span>` : ''}<div>${o.title ? html`<h2 class="card-title">${o.title}</h2>` : ''}${o.description ? html`<p class="card-description">${o.description}</p>` : ''}</div></div>
          ${o.actions ? html`<div class="card-actions">${o.actions}</div>` : ''}
        </div>`
      : '';
  return html`<section class="card${o.flush ? ' card-flush' : ''}${o.className ? ` ${o.className}` : ''}"${o.id ? html` id="${o.id}"` : ''}>${head}<div class="card-body">${o.body}</div></section>`;
}

export function emptyState(o: { icon: IconName; title: string; body?: string | SafeHtml; action?: SafeHtml; compact?: boolean }): SafeHtml {
  return html`<div class="empty${o.compact ? ' empty-compact' : ''}">
    <div class="empty-icon">${icon(o.icon, { size: o.compact ? 18 : 22 })}</div>
    <p class="empty-title">${o.title}</p>
    ${o.body ? html`<p class="empty-body">${o.body}</p>` : ''}
    ${o.action ?? ''}
  </div>`;
}

const CALLOUT_ICON: Record<Tone, IconName> = {
  neutral: 'info',
  accent: 'info',
  info: 'info',
  success: 'circle-check',
  warning: 'triangle-alert',
  danger: 'circle-x',
  pending: 'clock',
};

export function callout(tone: Tone, body: string | SafeHtml, title?: string, role?: 'alert' | 'status'): SafeHtml {
  return html`<div class="callout callout-${tone}"${role ? html` role="${role}"` : ''}>
    ${icon(CALLOUT_ICON[tone], { className: 'callout-icon' })}
    <div class="callout-content">${title ? html`<p class="callout-title">${title}</p>` : ''}<div class="callout-body">${body}</div></div>
  </div>`;
}

export interface ConfirmOpts {
  title: string;
  body: string;
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  /** When set, the dialog has a checkbox with this text that must be ticked. */
  ack?: string;
}

function confirmAttrs(c: ConfirmOpts | undefined): SafeHtml {
  if (!c) return html``;
  return html` data-confirm="${c.body}" data-confirm-title="${c.title}" data-confirm-label="${c.confirmLabel}" data-confirm-tone="${c.tone ?? 'danger'}"${c.ack ? html` data-confirm-ack="${c.ack}"` : ''}`;
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success' | 'danger-soft';

/** A single-button POST form. */
export function postButton(o: {
  action: string;
  session: Session | null;
  label: string;
  icon?: IconName;
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  confirm?: ConfirmOpts;
  hidden?: Record<string, string | undefined>;
  iconOnly?: boolean;
  className?: string;
}): SafeHtml {
  const hidden = Object.entries(o.hidden ?? {})
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
  const cls = `btn btn-${o.variant ?? 'secondary'}${o.size === 'sm' ? ' btn-sm' : ''}${o.iconOnly ? ' btn-icon' : ''}${o.className ? ` ${o.className}` : ''}`;
  return html`<form class="inline-form" method="post" action="${o.action}"${confirmAttrs(o.confirm)}>${csrfField(o.session)}${hidden}<button type="submit" class="${cls}"${o.iconOnly ? html` aria-label="${o.label}" data-tooltip="${o.label}"` : ''}>${o.icon ? icon(o.icon) : ''}${o.iconOnly ? '' : html`<span>${o.label}</span>`}</button></form>`;
}

export function linkButton(o: { href: string; label: string; icon?: IconName; variant?: ButtonVariant; size?: 'sm' | 'md'; external?: boolean; iconAfter?: IconName; attrs?: SafeHtml }): SafeHtml {
  return html`<a class="btn btn-${o.variant ?? 'secondary'}${o.size === 'sm' ? ' btn-sm' : ''}" href="${o.href}"${o.external ? html` target="_blank" rel="noopener noreferrer"` : ''}${o.attrs ?? ''}>${o.icon ? icon(o.icon) : ''}<span>${o.label}</span>${o.iconAfter ? icon(o.iconAfter) : o.external ? icon('external-link', { size: 14, className: 'icon-after' }) : ''}</a>`;
}

export function stat(o: { label: string; value: number | string; icon: IconName; tone?: Tone; href?: string; hint?: string | SafeHtml }): SafeHtml {
  const inner = html`<div class="stat-top"><span class="stat-label">${o.label}</span><span class="stat-icon stat-icon-${o.tone ?? 'neutral'}">${icon(o.icon)}</span></div>
    <div class="stat-value">${typeof o.value === 'number' ? o.value.toLocaleString('en-US') : o.value}</div>
    ${o.hint ? html`<div class="stat-hint">${o.hint}</div>` : ''}`;
  return o.href ? html`<a class="stat" href="${o.href}">${inner}</a>` : html`<div class="stat">${inner}</div>`;
}

// ------------------------------------------------------------------- forms

export function settingRow(o: { label: string; description?: string | SafeHtml; htmlFor?: string; control: SafeHtml; error?: string | undefined; stacked?: boolean; id?: string }): SafeHtml {
  return html`<div class="setting${o.stacked ? ' setting-stacked' : ''}${o.error ? ' has-error' : ''}"${o.id ? html` id="${o.id}"` : ''}>
    <div class="setting-text">
      ${o.htmlFor ? html`<label class="setting-label" for="${o.htmlFor}">${o.label}</label>` : html`<span class="setting-label">${o.label}</span>`}
      ${o.description ? html`<p class="setting-description">${o.description}</p>` : ''}
    </div>
    <div class="setting-control">${o.control}${o.error ? html`<p class="field-error" id="${o.htmlFor ?? 'x'}-error" role="alert">${icon('circle-x', { size: 14 })}${o.error}</p>` : ''}</div>
  </div>`;
}

export function toggle(o: { name: string; id: string; checked: boolean; label: string }): SafeHtml {
  return html`<label class="toggle"><input type="checkbox" role="switch" name="${o.name}" id="${o.id}"${o.checked ? html` checked` : ''}><span class="toggle-track" aria-hidden="true"><span class="toggle-thumb"></span></span><span class="sr-only">${o.label}</span></label>`;
}

export function select(o: { name: string; id: string; options: { value: string; label: string }[]; value: string; error?: string | undefined; attrs?: SafeHtml }): SafeHtml {
  return html`<div class="select-wrap"><select class="input" name="${o.name}" id="${o.id}"${o.error ? html` aria-invalid="true" aria-describedby="${o.id}-error"` : ''}${o.attrs ?? ''}>${o.options.map(
    (op) => html`<option value="${op.value}"${op.value === o.value ? html` selected` : ''}>${op.label}</option>`,
  )}</select>${icon('chevrons-up-down', { size: 14, className: 'select-icon' })}</div>`;
}

export function input(o: { name?: string; id: string; value: string; type?: string; error?: string | undefined; attrs?: SafeHtml; suffix?: string; prefix?: SafeHtml }): SafeHtml {
  const el = html`<input class="input" ${o.name ? html`name="${o.name}" ` : ''}id="${o.id}" type="${o.type ?? 'text'}" value="${o.value}"${o.error ? html` aria-invalid="true" aria-describedby="${o.id}-error"` : ''}${o.attrs ?? ''}>`;
  if (!o.suffix && !o.prefix) return el;
  return html`<div class="input-group">${o.prefix ? html`<span class="input-affix">${o.prefix}</span>` : ''}${el}${o.suffix ? html`<span class="input-affix">${o.suffix}</span>` : ''}</div>`;
}

/** A save bar for settings forms. app.js toggles it between "saved" and "unsaved changes". */
export function saveBar(label = 'Save changes'): SafeHtml {
  return html`<div class="savebar" role="region" aria-label="Save changes">
    <p class="savebar-status"><span class="savebar-dirty">${dot('warning')}You have unsaved changes</span><span class="savebar-clean">${icon('circle-check', { size: 14 })}All changes saved</span></p>
    <div class="savebar-actions">
      <button type="reset" class="btn btn-ghost needs-js" data-reset>${icon('undo')}<span>Discard</span></button>
      <button type="submit" class="btn btn-primary">${icon('check')}<span>${label}</span></button>
    </div>
  </div>`;
}

// ------------------------------------------------------------------- misc

export function pagination(base: string, params: Record<string, string | number | undefined>, page: number, total: number, pageSize: number): SafeHtml {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return html``;
  const link = (p: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
    if (p > 1) q.set('page', String(p));
    const qs = q.toString();
    return qs ? `${base}?${qs}` : base;
  };
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const nums: (number | null)[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) nums.push(p);
    else if (nums[nums.length - 1] !== null) nums.push(null);
  }
  return html`<nav class="pager" aria-label="Pagination">
    <p class="pager-summary">${from > total ? 'No results on this page' : html`Showing <strong>${from.toLocaleString('en-US')}–${to.toLocaleString('en-US')}</strong> of <strong>${total.toLocaleString('en-US')}</strong>`}</p>
    ${pages > 1
      ? html`<div class="pager-pages">
        ${page > 1 ? html`<a class="btn btn-ghost btn-sm btn-icon" href="${link(page - 1)}" aria-label="Previous page" rel="prev">${icon('chevron-left')}</a>` : html`<span class="btn btn-ghost btn-sm btn-icon is-disabled" aria-hidden="true">${icon('chevron-left')}</span>`}
        ${nums.map((p) =>
          p === null
            ? html`<span class="pager-gap">…</span>`
            : p === page
              ? html`<span class="pager-num is-current" aria-current="page">${p}</span>`
              : html`<a class="pager-num" href="${link(p)}">${p}</a>`,
        )}
        ${page < pages ? html`<a class="btn btn-ghost btn-sm btn-icon" href="${link(page + 1)}" aria-label="Next page" rel="next">${icon('chevron-right')}</a>` : html`<span class="btn btn-ghost btn-sm btn-icon is-disabled" aria-hidden="true">${icon('chevron-right')}</span>`}
      </div>`
      : ''}
  </nav>`;
}

/** Absolute UTC timestamp; app.js adds a relative label and keeps the absolute one as a tooltip. */
export function fmtDate(ms: number, opts: { relative?: boolean } = {}): SafeHtml {
  const d = new Date(ms);
  const abs = `${d.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  return html`<time datetime="${d.toISOString()}" title="${abs}"${opts.relative === false ? '' : html` data-relative`}>${abs}</time>`;
}

export function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}` : id;
}

/** Tabs rendered as links (filter bars). */
export function tabs(items: { label: string; href: string; active: boolean; count?: number; tone?: Tone }[], label: string): SafeHtml {
  return html`<nav class="tabs" aria-label="${label}">${items.map(
    (t) => html`<a class="tab${t.active ? ' is-active' : ''}" href="${t.href}"${t.active ? html` aria-current="page"` : ''}>${t.label}${t.count !== undefined ? html`<span class="tab-count">${t.count.toLocaleString('en-US')}</span>` : ''}</a>`,
  )}</nav>`;
}

export function kv(rows: [string, SafeHtml | string][]): SafeHtml {
  return html`<dl class="kv">${rows.map(([k, v]) => html`<div class="kv-row"><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;
}
