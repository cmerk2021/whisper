import { readFileSync } from 'node:fs';
import type { Session } from '../db/sessions.js';
import { html, raw, type SafeHtml } from './html.js';
import { icon, type IconName } from './icons.js';
import { csrfField, type Crumb } from './ui.js';

// Re-exported for existing importers.
export { csrfField, fmtDate, pagination } from './ui.js';

export interface GuildNav {
  id: string;
  name: string;
  icon: string | null;
  /** Active nav key, e.g. 'overview' or 'settings:general'. */
  active: string;
  authorized: boolean;
  pendingCount: number;
  /** False until a confession channel is set and the panel has been posted. */
  setupComplete?: boolean;
}

export interface GuildSwitchItem {
  id: string;
  name: string;
  icon: string | null;
}

let sourceUrl = 'https://github.com/cmerk2021/whisper';
/** AGPL §13: the dashboard links to the source of the running version. */
export function setSourceUrl(url: string): void {
  sourceUrl = url;
}

export const APP_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '';
  } catch {
    return '';
  }
})();

export interface LayoutOpts {
  title: string;
  session: Session | null;
  flash?: { type: 'ok' | 'error'; message: string } | null;
  guild?: GuildNav;
  /** Other servers the user can switch to (bot present, Manage Server). */
  guilds?: GuildSwitchItem[];
  crumbs?: Crumb[];
  /** Whether the bot's gateway connection is up. Shown in the top bar. */
  botReady?: boolean;
  /** Sidebar key for pages outside a server (e.g. 'servers'). */
  active?: string;
  body: SafeHtml;
}

export function guildIcon(id: string, name: string, icon: string | null, size = 48): SafeHtml {
  if (icon) {
    return html`<img class="gicon gicon-${size}" src="https://cdn.discordapp.com/icons/${id}/${icon}.png?size=${size * 2}" alt="" width="${size}" height="${size}">`;
  }
  const initials = name
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 3);
  return html`<span class="gicon gicon-text gicon-${size}" aria-hidden="true">${initials}</span>`;
}

function avatarUrl(s: Session): string {
  if (s.avatar) return `https://cdn.discordapp.com/avatars/${s.userId}/${s.avatar}.png?size=64`;
  const idx = Number((BigInt(s.userId) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

const LOGO = raw(
  '<svg class="logo" viewBox="0 0 64 64" aria-hidden="true" width="24" height="24"><rect width="64" height="64" rx="16" fill="#5865F2"/><path d="M16 22a8 8 0 0 1 8-8h16a8 8 0 0 1 8 8v12a8 8 0 0 1-8 8H30l-8 7v-7h-2a4 4 0 0 1-4-4z" fill="#fff"/><circle cx="26" cy="28" r="2.5" fill="#5865F2"/><circle cx="32" cy="28" r="2.5" fill="#5865F2"/><circle cx="38" cy="28" r="2.5" fill="#5865F2"/></svg>',
);

type NavDef = [key: string, path: string, label: string, icon: IconName];

const WORKSPACE: NavDef[] = [
  ['overview', 'overview', 'Overview', 'layout-dashboard'],
  ['confessions', 'confessions', 'Confessions', 'message-square'],
  ['queue', 'queue', 'Approval Queue', 'inbox'],
  ['moderation', 'moderation', 'Moderation', 'shield'],
  ['blocks', 'blocks', 'Blocked Authors', 'user-x'],
];

const MANAGEMENT: NavDef[] = [
  ['settings:general', 'settings/general', 'General Settings', 'sliders'],
  ['settings:submission', 'settings/submission', 'Submission Settings', 'send'],
  ['settings:moderation', 'settings/moderation', 'Moderation Settings', 'shield-check'],
  ['settings:privacy', 'settings/privacy', 'Privacy Settings', 'lock'],
  ['settings:permissions', 'settings/permissions', 'Permissions', 'key-round'],
  ['settings:threads', 'settings/threads', 'Thread Settings', 'messages-square'],
  ['words', 'words', 'Blocked Words', 'ban'],
  ['audit', 'audit', 'Reveal Audit Log', 'history'],
];

function navItem(href: string, label: string, ic: IconName, active: boolean, extra?: SafeHtml): SafeHtml {
  return html`<a class="nav-item${active ? ' is-active' : ''}" href="${href}"${active ? html` aria-current="page"` : ''} data-tooltip="${label}" data-tooltip-side="right">${icon(ic, { size: 16, className: 'nav-icon' })}<span class="nav-label">${label}</span>${extra ?? ''}</a>`;
}

function guildNav(g: GuildNav): SafeHtml {
  const item = ([key, path, label, ic]: NavDef) =>
    navItem(
      `/g/${g.id}/${path}`,
      label,
      ic,
      g.active === key,
      key === 'queue' && g.pendingCount ? html`<span class="nav-count" aria-label="${g.pendingCount} pending">${g.pendingCount > 99 ? '99+' : g.pendingCount}</span>` : undefined,
    );
  return html`<nav class="nav" id="nav" aria-label="Dashboard">
    ${g.setupComplete === false ? html`<div class="nav-group">${navItem(`/g/${g.id}/setup`, 'Setup Guide', 'list-checks', g.active === 'setup', html`<span class="nav-pip" aria-hidden="true"></span>`)}</div>` : ''}
    <div class="nav-group"><p class="nav-heading">Workspace</p>${WORKSPACE.map(item)}</div>
    <div class="nav-group"><p class="nav-heading">Management</p>${MANAGEMENT.map(item)}</div>
  </nav>`;
}

function switcher(g: GuildNav, guilds: GuildSwitchItem[]): SafeHtml {
  return html`<details class="switcher dropdown">
    <summary class="switcher-button" aria-label="Switch server">
      ${guildIcon(g.id, g.name, g.icon, 32)}
      <span class="switcher-text"><span class="switcher-name">${g.name}</span><span class="switcher-sub">${g.authorized ? 'Moderator' : 'Manager'}</span></span>
      ${icon('chevrons-up-down', { size: 14, className: 'switcher-chevron' })}
    </summary>
    <div class="dropdown-menu switcher-menu">
      <p class="dropdown-heading">Servers</p>
      ${guilds.map(
        (o) => html`<a class="dropdown-item${o.id === g.id ? ' is-active' : ''}" href="/g/${o.id}/overview">${guildIcon(o.id, o.name, o.icon, 20)}<span class="truncate">${o.name}</span>${o.id === g.id ? icon('check', { size: 14, className: 'ml-auto' }) : ''}</a>`,
      )}
      <div class="dropdown-sep"></div>
      <a class="dropdown-item" href="/servers">${icon('server', { size: 16 })}<span>All servers</span></a>
    </div>
  </details>`;
}

function userMenu(s: Session): SafeHtml {
  return html`<details class="usermenu dropdown dropdown-up">
    <summary class="usermenu-button" aria-label="Account menu">
      <img class="avatar" src="${avatarUrl(s)}" alt="" width="28" height="28">
      <span class="usermenu-name truncate">${s.username}</span>
      ${icon('chevrons-up-down', { size: 14, className: 'switcher-chevron' })}
    </summary>
    <div class="dropdown-menu">
      <div class="dropdown-user"><img class="avatar" src="${avatarUrl(s)}" alt="" width="32" height="32"><div><p class="truncate">${s.username}</p><p class="muted mono small">${s.userId}</p></div></div>
      <div class="dropdown-sep"></div>
      <div class="needs-js">
        <p class="dropdown-heading">Theme</p>
        <div class="theme-picker" role="radiogroup" aria-label="Theme">
          <button type="button" class="theme-option" data-theme-set="dark" role="radio" aria-checked="false">${icon('moon', { size: 14 })}<span>Dark</span></button>
          <button type="button" class="theme-option" data-theme-set="light" role="radio" aria-checked="false">${icon('sun', { size: 14 })}<span>Light</span></button>
          <button type="button" class="theme-option" data-theme-set="system" role="radio" aria-checked="false">${icon('monitor', { size: 14 })}<span>System</span></button>
        </div>
        <div class="dropdown-sep"></div>
      </div>
      <a class="dropdown-item" href="/servers">${icon('server', { size: 16 })}<span>Your servers</span></a>
      <a class="dropdown-item" href="${sourceUrl}" target="_blank" rel="noopener noreferrer">${icon('code', { size: 16 })}<span>Source code</span>${icon('external-link', { size: 12, className: 'ml-auto muted' })}</a>
      <form method="post" action="/logout" data-no-ajax>${csrfField(s)}<button class="dropdown-item dropdown-item-danger" type="submit">${icon('log-out', { size: 16 })}<span>Log out</span></button></form>
    </div>
  </details>`;
}

function breadcrumbs(crumbs: Crumb[]): SafeHtml {
  return html`<nav class="breadcrumbs" aria-label="Breadcrumb"><ol>${crumbs.map(
    (c, i) =>
      html`<li>${i > 0 ? icon('chevron-right', { size: 14, className: 'crumb-sep' }) : ''}${c.href && i < crumbs.length - 1 ? html`<a href="${c.href}">${c.label}</a>` : html`<span${i === crumbs.length - 1 ? html` aria-current="page"` : ''}>${c.label}</span>`}</li>`,
  )}</ol></nav>`;
}

export function toasts(flash: LayoutOpts['flash']): SafeHtml {
  return html`<div class="toasts" id="toasts" aria-live="polite">${flash
    ? html`<div class="toast toast-${flash.type === 'ok' ? 'success' : 'danger'}" role="${flash.type === 'ok' ? 'status' : 'alert'}">
        ${icon(flash.type === 'ok' ? 'circle-check' : 'circle-x', { className: 'toast-icon' })}
        <p class="toast-message">${flash.message}</p>
        <button type="button" class="toast-close needs-js" data-dismiss aria-label="Dismiss">${icon('x', { size: 14 })}</button>
      </div>`
    : ''}</div>`;
}

function head(title: string): SafeHtml {
  return html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<meta name="color-scheme" content="dark light">
<title>${title} · Whisper</title>
<script src="/static/theme.js"></script>
<link rel="stylesheet" href="/static/app.css">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<script src="/static/app.js" defer></script>`;
}

export function layout(o: LayoutOpts): string {
  const s = o.session;
  if (!s) return bareLayout(o.title, o.body, o.flash);
  const g = o.guild;
  return html`<!doctype html>
<html lang="en">
<head>
${head(o.title)}
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<div class="shell">
  <aside class="sidebar" id="sidebar" aria-label="Sidebar">
    <div class="sidebar-top">
      <a class="brand" href="/servers">${LOGO}<span class="brand-name">Whisper</span></a>
      <button type="button" class="btn btn-ghost btn-icon btn-sm sidebar-collapse needs-js" data-sidebar-collapse aria-label="Collapse sidebar" data-tooltip="Toggle sidebar" data-tooltip-side="right">${icon('panel-left')}</button>
      <button type="button" class="btn btn-ghost btn-icon btn-sm sidebar-close" data-sidebar-close aria-label="Close menu">${icon('x')}</button>
    </div>
    ${g ? switcher(g, o.guilds ?? []) : ''}
    ${g
      ? guildNav(g)
      : html`<nav class="nav" id="nav" aria-label="Dashboard"><div class="nav-group">${navItem('/servers', 'Your servers', 'server', o.active === 'servers')}</div></nav>`}
    <div class="sidebar-bottom">
      ${g && !g.authorized ? html`<p class="sidebar-note">${icon('info', { size: 14 })}<span>You can change settings. Reveal, block, approve and delete need Administrator or a moderator role.</span></p>` : ''}
      ${userMenu(s)}
      <p class="sidebar-version"><a href="${sourceUrl}" target="_blank" rel="noopener noreferrer">Whisper${APP_VERSION ? ` v${APP_VERSION}` : ''}</a> · AGPL-3.0</p>
    </div>
  </aside>
  <div class="sidebar-backdrop" data-sidebar-close></div>
  <div class="main">
    <header class="topbar">
      <button type="button" class="btn btn-ghost btn-icon topbar-menu" data-sidebar-open aria-label="Open menu" aria-controls="sidebar">${icon('menu', { size: 18 })}</button>
      ${breadcrumbs(o.crumbs ?? [{ label: o.title }])}
      <div class="topbar-spacer"></div>
      ${o.botReady === undefined
        ? ''
        : html`<span class="bot-status${o.botReady ? ' is-online' : ''}" data-tooltip="${o.botReady ? 'Connected to the Discord gateway' : 'The bot is not connected to Discord'}" data-tooltip-side="bottom">${o.botReady ? 'Bot online' : 'Bot offline'}</span>`}
    </header>
    <main class="content" id="main" tabindex="-1">
      ${o.body}
    </main>
  </div>
</div>
${toasts(o.flash)}
<div id="drawer-root"></div>
</body>
</html>`.value;
}

/** Logged-out pages: centered, no sidebar. */
export function bareLayout(title: string, body: SafeHtml, flash?: LayoutOpts['flash']): string {
  return html`<!doctype html>
<html lang="en">
<head>
${head(title)}
</head>
<body class="bare">
<main class="bare-main" id="main">
  <a class="brand brand-lg" href="/">${LOGO}<span class="brand-name">Whisper</span></a>
  ${body}
  <p class="bare-footer"><a href="${sourceUrl}" target="_blank" rel="noopener noreferrer">Source code</a> · Whisper${APP_VERSION ? ` v${APP_VERSION}` : ''} is free software under the AGPL-3.0</p>
</main>
${toasts(flash)}
</body>
</html>`.value;
}

export function errorPage(session: Session | null, status: number, title: string, message: string): string {
  const body = html`<div class="error-state">
    <div class="error-code">${status}</div>
    <div class="empty-icon">${icon(status === 404 ? 'search' : status === 403 ? 'lock' : 'triangle-alert', { size: 22 })}</div>
    <h1 class="error-title">${title}</h1>
    <p class="error-message">${message}</p>
    <div class="error-actions">
      ${session ? html`<a class="btn btn-primary" href="/servers">${icon('server')}<span>Back to your servers</span></a>` : html`<a class="btn btn-primary" href="/">${icon('arrow-left')}<span>Back to home</span></a>`}
    </div>
  </div>`;
  return layout({ title, session, body, crumbs: [{ label: title }] });
}
