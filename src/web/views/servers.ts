import { html, type SafeHtml } from '../html.js';
import { icon } from '../icons.js';
import { guildIcon } from '../layout.js';
import { badge, csrfField, emptyState, linkButton, pageHeader } from '../ui.js';
import type { Session } from '../../db/sessions.js';

export interface ServerTile {
  id: string;
  name: string;
  icon: string | null;
  pending?: number;
  configured?: boolean;
}

export function serversPage(d: { withBot: ServerTile[]; withoutBot: ServerTile[]; invite: string; inviteFor: (id: string) => string }, session: Session): SafeHtml {
  return html`
    ${pageHeader({
      title: 'Your servers',
      description: 'Servers where you have Manage Server. Pick one to manage Whisper there.',
      actions: html`<form method="post" action="/servers/refresh" class="inline-form">${csrfField(session)}<button class="btn btn-ghost" type="submit" data-tooltip="Fetch your server list from Discord again">${icon('refresh-cw')}<span>Refresh</span></button></form>
        ${linkButton({ href: d.invite, label: 'Invite the bot', icon: 'user-plus', variant: 'primary', external: true })}`,
    })}
    <section class="stack">
      <h2 class="section-heading">Manage <span class="muted">${d.withBot.length}</span></h2>
      ${d.withBot.length
        ? html`<div class="server-grid">${d.withBot.map(
            (g) => html`<a class="server-card" href="/g/${g.id}/overview">
              ${guildIcon(g.id, g.name, g.icon, 48)}
              <span class="server-card-text"><span class="server-card-name">${g.name}</span>
              <span class="server-card-meta">${g.configured === false ? badge('Setup needed', 'warning') : badge('Active', 'success')}${g.pending ? badge(`${g.pending} pending`, 'pending', 'clock') : ''}</span></span>
              ${icon('chevron-right', { className: 'server-card-chevron' })}
            </a>`,
          )}</div>`
        : html`<div class="table-card">${emptyState({ icon: 'server', title: "Whisper isn't in any server you manage yet", body: 'Invite it to a server below, then refresh this page.' })}</div>`}
    </section>
    ${d.withoutBot.length
      ? html`<section class="stack">
        <h2 class="section-heading">Add Whisper <span class="muted">${d.withoutBot.length}</span></h2>
        <div class="server-grid">${d.withoutBot.map(
          (g) => html`<a class="server-card server-card-invite" href="${d.inviteFor(g.id)}" target="_blank" rel="noopener noreferrer">
            ${guildIcon(g.id, g.name, g.icon, 48)}
            <span class="server-card-text"><span class="server-card-name">${g.name}</span><span class="server-card-meta muted small">Not installed</span></span>
            <span class="btn btn-secondary btn-sm">${icon('plus')}<span>Invite</span></span>
          </a>`,
        )}</div>
      </section>`
      : ''}`;
}

export function landingPage(invite: string): SafeHtml {
  return html`<div class="auth-card">
    <h1 class="auth-title">Anonymous confessions for your Discord server</h1>
    <p class="auth-lead">Self-hosted and open source. Authors are encrypted, reveals are audited, and moderators stay in control.</p>
    <div class="auth-actions">
      <a class="btn btn-primary btn-lg" href="/login" data-no-ajax>${icon('log-out', { className: 'flip' })}<span>Log in with Discord</span></a>
      <a class="btn btn-secondary btn-lg" href="${invite}" target="_blank" rel="noopener noreferrer">${icon('user-plus')}<span>Invite the bot</span></a>
    </div>
    <ul class="auth-features">
      <li>${icon('lock')}<span>Authors encrypted at rest</span></li>
      <li>${icon('inbox')}<span>Optional approval queue</span></li>
      <li>${icon('history')}<span>Every reveal is audited</span></li>
    </ul>
  </div>`;
}
