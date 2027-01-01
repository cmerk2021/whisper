import type { Session } from '../db/sessions.js';
import { html, type SafeHtml } from './html.js';

export interface GuildNav {
  id: string;
  name: string;
  icon: string | null;
  active: string;
  authorized: boolean;
  pendingCount: number;
}

let sourceUrl = 'https://github.com/cmerk2021/whisper';
/** AGPL §13: the dashboard links to the source of the running version. */
export function setSourceUrl(url: string): void {
  sourceUrl = url;
}

export interface LayoutOpts {
  title: string;
  session: Session | null;
  flash?: { type: 'ok' | 'error'; message: string } | null;
  guild?: GuildNav;
  body: SafeHtml;
}

export function guildIcon(id: string, name: string, icon: string | null, size = 48): SafeHtml {
  if (icon) {
    return html`<img class="gicon" src="https://cdn.discordapp.com/icons/${id}/${icon}.png?size=${size * 2}" alt="" width="${size}" height="${size}">`;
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

export function csrfField(s: Session | null): SafeHtml {
  return html`<input type="hidden" name="_csrf" value="${s?.csrfToken ?? ''}">`;
}

function guildNav(g: GuildNav): SafeHtml {
  const item = (key: string, href: string, label: string, extra?: SafeHtml) =>
    html`<a class="nav-item${g.active === key ? ' active' : ''}" href="/g/${g.id}/${href}">${label}${extra ?? ''}</a>`;
  return html`
    <div class="nav-header">${guildIcon(g.id, g.name, g.icon, 32)}<span>${g.name}</span></div>
    <nav class="nav">
      <div class="nav-label">Server</div>
      ${item('settings', 'settings', 'Settings')}
      ${item('words', 'words', 'Blocked words')}
      <div class="nav-label">Moderation</div>
      ${item('queue', 'queue', 'Approval queue', g.pendingCount ? html` <span class="badge">${g.pendingCount}</span>` : undefined)}
      ${item('confessions', 'confessions', 'Confessions')}
      ${item('blocks', 'blocks', 'Block list')}
      ${item('audit', 'audit', 'Reveal audit log')}
    </nav>
    ${g.authorized ? '' : html`<p class="nav-note">You can change settings, but reveal, block, approve and delete need Administrator or a moderator role.</p>`}`;
}

export function layout(o: LayoutOpts): string {
  const s = o.session;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${o.title} · Whisper</title>
<link rel="stylesheet" href="/static/app.css">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<script src="/static/app.js" defer></script>
</head>
<body>
<div class="app">
  <aside class="rail">
    <a class="rail-home${o.guild ? '' : ' active'}" href="/servers" title="Your servers" aria-label="Your servers">🤫</a>
    ${o.guild ? html`<a class="rail-guild active" href="/g/${o.guild.id}/settings" title="${o.guild.name}">${guildIcon(o.guild.id, o.guild.name, o.guild.icon, 48)}</a>` : ''}
  </aside>
  ${o.guild ? html`<aside class="sidebar" id="sidebar">${guildNav(o.guild)}</aside>` : ''}
  <div class="main">
    <header class="topbar">
      ${o.guild ? html`<button class="menu-btn" type="button" data-toggle="sidebar" aria-label="Menu">☰</button>` : ''}
      <h1># ${o.title}</h1>
      <div class="spacer"></div>
      ${s
        ? html`<div class="user"><img src="${avatarUrl(s)}" alt="" width="28" height="28"><span>${s.username}</span>
            <form method="post" action="/logout">${csrfField(s)}<button class="btn btn-ghost btn-sm">Log out</button></form></div>`
        : ''}
    </header>
    <main class="content">
      ${o.flash ? html`<div class="alert alert-${o.flash.type}" role="status">${o.flash.message}</div>` : ''}
      ${o.body}
    </main>
    <footer class="footer"><a href="${sourceUrl}" target="_blank" rel="noopener noreferrer">Source code</a> · Whisper is free software under the AGPL-3.0</footer>
  </div>
</div>
</body>
</html>`.value;
}

export function errorPage(session: Session | null, status: number, title: string, message: string): string {
  return layout({
    title,
    session,
    body: html`<div class="card empty"><div class="big">${status === 404 ? '🔍' : '⚠️'}</div><h2>${title}</h2><p>${message}</p>
      <a class="btn" href="/servers">Back to your servers</a></div>`,
  });
}

export function pagination(base: string, params: Record<string, string | number | undefined>, page: number, total: number, pageSize: number): SafeHtml {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return html``;
  const link = (p: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
    q.set('page', String(p));
    return `${base}?${q.toString()}`;
  };
  return html`<nav class="pager">
    ${page > 1 ? html`<a class="btn btn-ghost btn-sm" href="${link(page - 1)}">← Previous</a>` : html`<span></span>`}
    <span class="muted">Page ${page} of ${pages}</span>
    ${page < pages ? html`<a class="btn btn-ghost btn-sm" href="${link(page + 1)}">Next →</a>` : html`<span></span>`}
  </nav>`;
}

export function fmtDate(ms: number): SafeHtml {
  const d = new Date(ms);
  return html`<time datetime="${d.toISOString()}">${d.toISOString().replace('T', ' ').slice(0, 16)} UTC</time>`;
}
