import { ChannelType, PermissionFlagsBits, type Guild } from 'discord.js';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import type { ConfessionService, Result } from '../bot/service.js';
import { fetchMember, memberAuthInfo } from '../bot/discord.js';
import type { AppContext } from '../context.js';
import { getConfessionById, getConfessionByNumber, listConfessions, listPending, type ConfessionStatus } from '../db/confessions.js';
import { getGuild as getSettings, updateGuildSettings, type GuildSettings } from '../db/guilds.js';
import { addBlockedWord, listAudit, listBlockedWords, listBlocks, removeBlock, removeBlockedWord } from '../db/moderation.js';
import { isAuthorized } from '../util/authz.js';
import { compileMatcher, validateEntry } from '../util/blockedWords.js';
import { canManage, locals, refreshGuildsIfStale, requireLogin, setFlash } from './auth.js';
import { html, type SafeHtml } from './html.js';
import { csrfField, errorPage, fmtDate, guildIcon, layout, pagination, type GuildNav } from './layout.js';
import { ARCHIVE_OPTIONS, formatZodErrors, SettingsFormSchema, toEditable, validateAgainstGuild } from './settingsSchema.js';

const PAGE_SIZE = 25;

export const BOT_PERMISSIONS =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.AttachFiles |
  PermissionFlagsBits.CreatePublicThreads |
  PermissionFlagsBits.SendMessagesInThreads |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.ManageThreads |
  PermissionFlagsBits.ReadMessageHistory;

export function inviteUrl(clientId: string, guildId?: string): string {
  const u = new URL('https://discord.com/oauth2/authorize');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('scope', 'bot applications.commands');
  u.searchParams.set('permissions', BOT_PERMISSIONS.toString());
  if (guildId) {
    u.searchParams.set('guild_id', guildId);
    u.searchParams.set('disable_guild_select', 'true');
  }
  return u.toString();
}

interface GuildAccess {
  guild: Guild;
  settings: GuildSettings;
  authorized: boolean;
}

function access(res: Response): GuildAccess {
  return res.locals.access as GuildAccess;
}

/** Short cache of member permission lookups so each page view doesn't hit the API repeatedly. */
const memberCache = new Map<string, { manage: boolean; isAdministrator: boolean; roleIds: readonly string[]; exp: number }>();
const MEMBER_TTL_MS = 30_000;

export function guildRouter(ctx: AppContext, service: ConfessionService): Router {
  const r = express.Router();
  const { db, client } = ctx;

  // ---------------------------------------------------------------- helpers

  const page = (req: Request, res: Response, title: string, active: string, body: SafeHtml, status = 200) => {
    const a = access(res);
    const nav: GuildNav = {
      id: a.guild.id,
      name: a.guild.name,
      icon: a.guild.icon,
      active,
      authorized: a.authorized,
      pendingCount: listPending(db, a.guild.id).length,
    };
    res.status(status).send(layout({ title, session: locals(res).session, flash: locals(res).flash, guild: nav, body }));
  };

  const back = (res: Response, path: string, result: Result | { ok: boolean; message: string }) => {
    setFlash(ctx, res, result.ok ? 'ok' : 'error', result.message);
    res.redirect(`/g/${access(res).guild.id}/${path}`);
  };

  const requireMod = (req: Request, res: Response, next: NextFunction) => {
    if (!access(res).authorized) {
      res
        .status(403)
        .send(errorPage(locals(res).session, 403, 'Not allowed', 'Revealing, blocking, approving and deleting need Administrator or one of the moderator roles set for Whisper.'));
      return;
    }
    next();
  };

  const userLabels = async (ids: string[]): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        const u = client.users.cache.get(id) ?? (await client.users.fetch(id).catch(() => null));
        out.set(id, u ? u.username : 'unknown user');
      }),
    );
    return out;
  };

  const intParam = (v: unknown): number | undefined => {
    const n = Number(v);
    return typeof v === 'string' && v !== '' && Number.isInteger(n) && n > 0 ? n : undefined;
  };

  // ------------------------------------------------------ access control

  /**
   * Every /g/:guildId route passes through here: the user must be logged in,
   * the bot must be in the guild, and the bot-fetched member must have Manage
   * Server. `authorized` (reveal/block/approve/delete) is computed from the
   * same live member data.
   */
  r.use('/g/:guildId', requireLogin, async (req, res, next) => {
    const s = locals(res).session!;
    const guildId = String(req.params.guildId ?? '');
    if (!/^\d{17,20}$/.test(guildId)) return void res.status(404).send(errorPage(s, 404, 'Not found', 'That server does not exist.'));
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      return void res.status(404).send(errorPage(s, 404, 'Bot not in server', 'Whisper is not in that server. Invite it from your server list first.'));
    }
    const key = `${guildId}:${s.userId}`;
    let m = memberCache.get(key);
    // State-changing requests always re-fetch the member so revoked roles take effect immediately.
    if (!m || m.exp < Date.now() || req.method !== 'GET') {
      const member = await fetchMember(client, guildId, s.userId);
      if (!member) {
        memberCache.delete(key);
        return void res.status(403).send(errorPage(s, 403, 'Not allowed', "You're not a member of that server."));
      }
      const info = memberAuthInfo(member);
      m = { manage: member.permissions.has(PermissionFlagsBits.ManageGuild) || info.isAdministrator, ...info, exp: Date.now() + MEMBER_TTL_MS };
      memberCache.set(key, m);
    }
    if (!m.manage) return void res.status(403).send(errorPage(s, 403, 'Not allowed', 'You need the Manage Server permission to manage Whisper in that server.'));
    const settings = getSettings(db, guildId);
    res.locals.access = { guild, settings, authorized: isAuthorized(m, settings.allowedRoleIds) } satisfies GuildAccess;
    next();
  });

  r.get('/g/:guildId', (_req, res) => res.redirect(`/g/${access(res).guild.id}/settings`));

  // --------------------------------------------------------------- settings

  const textChannels = (g: Guild) =>
    [...g.channels.cache.values()]
      .filter((c) => c.type === ChannelType.GuildText)
      .sort((a, b) => (a as { rawPosition: number }).rawPosition - (b as { rawPosition: number }).rawPosition);
  const roles = (g: Guild) => [...g.roles.cache.values()].filter((r) => r.id !== g.id).sort((a, b) => b.position - a.position);

  const channelWarnings = (g: Guild, id: string | null, label: string, needs: bigint[]): string[] => {
    if (!id) return [];
    const ch = g.channels.cache.get(id);
    const me = g.members.me;
    if (!ch) return [`The ${label} channel no longer exists.`];
    if (!me) return [];
    const perms = ch.permissionsFor(me);
    const missing = needs.filter((p) => !perms?.has(p));
    if (!missing.length) return [];
    const names = Object.entries(PermissionFlagsBits)
      .filter(([, v]) => missing.includes(v))
      .map(([k]) => k.replace(/([a-z])([A-Z])/g, '$1 $2'));
    return [`In #${ch.name} (${label}) the bot is missing: ${names.join(', ')}.`];
  };

  const renderSettings = (req: Request, res: Response, s: GuildSettings, errors: string[] = [], status = 200) => {
    const { guild } = access(res);
    const session = locals(res).session;
    const base = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles];
    const warnings = [
      ...channelWarnings(guild, s.confessionChannelId, 'confessions', [
        ...base,
        ...(s.threadsEnabled ? [PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.ManageThreads] : []),
        PermissionFlagsBits.ManageMessages,
      ]),
      ...channelWarnings(guild, s.modChannelId, 'moderator', [...base, PermissionFlagsBits.ReadMessageHistory]),
    ];
    const chOptions = (sel: string | null) => html`<option value="">— none —</option>${textChannels(guild).map(
      (c) => html`<option value="${c.id}"${c.id === sel ? html` selected` : ''}>#${c.name}</option>`,
    )}`;
    const check = (name: string, on: boolean, label: string, hint?: string) =>
      html`<label class="switch"><input type="checkbox" name="${name}"${on ? html` checked` : ''}><span class="slider"></span><span>${label}${hint ? html`<small>${hint}</small>` : ''}</span></label>`;

    page(
      req,
      res,
      'Settings',
      'settings',
      html`
      ${errors.length ? html`<div class="alert alert-error" role="alert"><strong>Please fix the following:</strong><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
      ${warnings.length ? html`<div class="alert alert-warn"><ul>${warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}
      <form method="post" action="/g/${guild.id}/settings" class="stack">
        ${csrfField(session)}
        <section class="card">
          <h2>Channels</h2>
          <div class="grid2">
            <label>Confession channel<select name="confession_channel_id">${chOptions(s.confessionChannelId)}</select></label>
            <label>Moderator channel <small>(needed for the approval queue)</small><select name="mod_channel_id">${chOptions(s.modChannelId)}</select></label>
          </div>
        </section>
        <section class="card">
          <h2>Embed</h2>
          <div class="grid2">
            <label>Title template <small>{number} is replaced with the confession number</small>
              <input name="embed_title_template" maxlength="256" required value="${s.embedTitleTemplate}"></label>
            <label>Color<input type="color" name="embed_color" value="${s.embedColor}"></label>
            <label class="span2">Footer <small>(optional)</small><input name="embed_footer" maxlength="2048" value="${s.embedFooter ?? ''}"></label>
          </div>
        </section>
        <section class="card">
          <h2>Threads</h2>
          ${check('threads_enabled', s.threadsEnabled, 'Create a discussion thread for each confession')}
          <label>Auto-archive threads after
            <select name="thread_auto_archive_minutes">${ARCHIVE_OPTIONS.map(
              (m) => html`<option value="${m}"${m === s.threadAutoArchiveMinutes ? html` selected` : ''}>${{ 60: '1 hour', 1440: '24 hours', 4320: '3 days', 10080: '1 week' }[m]}</option>`,
            )}</select></label>
        </section>
        <section class="card">
          <h2>Moderation</h2>
          ${check('approval_required', s.approvalRequired, 'Require approval', 'Confessions wait in the moderator channel until approved.')}
          <label>When a confession contains a blocked word
            <select name="filter_action">
              <option value="reject"${s.filterAction === 'reject' ? html` selected` : ''}>Reject it</option>
              <option value="queue"${s.filterAction === 'queue' ? html` selected` : ''}>Send it to the approval queue</option>
            </select></label>
          ${check('images_enabled', s.imagesEnabled, 'Allow images', 'PNG, JPEG, GIF or WebP up to 8 MB. All metadata is stripped.')}
          <fieldset>
            <legend>Moderator roles <small>Members with these roles (and Administrators) can reveal, block, approve and delete.</small></legend>
            <div class="roles">${roles(guild).map(
              (role) => html`<label class="role"><input type="checkbox" name="allowed_role_ids" value="${role.id}"${s.allowedRoleIds.includes(role.id) ? html` checked` : ''}><span class="dot" data-color="${role.hexColor}"></span>${role.name}</label>`,
            )}</div>
          </fieldset>
        </section>
        <section class="card">
          <h2>Limits &amp; privacy</h2>
          <div class="grid3">
            <label>Cooldown (seconds) <small>0 = off</small><input type="number" name="cooldown_seconds" min="0" max="86400" value="${s.cooldownSeconds}"></label>
            <label>Daily cap <small>per user, rolling 24h, 0 = unlimited</small><input type="number" name="daily_cap" min="0" max="1000" value="${s.dailyCap}"></label>
            <label>Retention (days) <small>erase authors after this many days; empty = keep forever</small><input type="number" name="retention_days" min="1" max="3650" value="${s.retentionDays ?? ''}"></label>
          </div>
        </section>
        <div class="actions"><button class="btn">Save settings</button></div>
      </form>
      <section class="card">
        <h2>Confess panel</h2>
        <p class="muted">Posts (or updates) a message with a <strong>Confess</strong> button in the confession channel.</p>
        <form method="post" action="/g/${guild.id}/panel">${csrfField(session)}<button class="btn btn-secondary">Post / refresh confess panel</button></form>
      </section>`,
      status,
    );
  };

  r.get('/g/:guildId/settings', (req, res) => renderSettings(req, res, access(res).settings));

  r.post('/g/:guildId/settings', (req, res) => {
    const { guild, settings } = access(res);
    const parsed = SettingsFormSchema.safeParse(req.body);
    if (!parsed.success) return renderSettings(req, res, settings, formatZodErrors(parsed.error), 400);
    const next = toEditable(parsed.data);
    const errors = validateAgainstGuild(next, {
      isTextChannel: (id) => guild.channels.cache.get(id)?.type === ChannelType.GuildText,
      isAssignableRole: (id) => id !== guild.id && guild.roles.cache.has(id),
    });
    if (errors.length) return renderSettings(req, res, { ...settings, ...next }, errors, 400);
    updateGuildSettings(db, guild.id, next);
    memberCache.clear(); // role changes may alter who is authorized
    back(res, 'settings', { ok: true, message: 'Settings saved.' });
  });

  r.post('/g/:guildId/panel', async (_req, res) => back(res, 'settings', await service.postPanel(access(res).guild.id)));

  // ------------------------------------------------------------ approval queue

  const confessionText = (content: string | null, hasImage: boolean) =>
    html`<div class="confession-text">${content ?? html`<em class="muted">(no text)</em>`}</div>${hasImage ? html`<div class="muted small">📎 includes an image</div>` : ''}`;

  r.get('/g/:guildId/queue', (req, res) => {
    const { guild, authorized } = access(res);
    const session = locals(res).session;
    const pending = listPending(db, guild.id);
    page(
      req,
      res,
      'Approval queue',
      'queue',
      html`${pending.length === 0
        ? html`<div class="card empty"><div class="big">✅</div><h2>All caught up</h2><p class="muted">No confessions are waiting for review.</p></div>`
        : pending.map(
            (c) => html`<article class="card confession">
              <header><strong>#${c.number}</strong>${c.flagged ? html` <span class="pill pill-warn">matched a blocked word</span>` : ''}<span class="spacer"></span>${fmtDate(c.createdAt)}</header>
              ${confessionText(c.content, c.hasImage)}
              ${authorized
                ? html`<div class="row-actions">
                    <form method="post" action="/g/${guild.id}/queue/${c.id}/approve">${csrfField(session)}<button class="btn btn-success btn-sm">Approve</button></form>
                    <form method="post" action="/g/${guild.id}/queue/${c.id}/reject" data-confirm="Reject confession #${c.number}? Its content will be discarded.">${csrfField(session)}<button class="btn btn-danger btn-sm">Reject</button></form>
                  </div>`
                : ''}
            </article>`,
          )}`,
    );
  });

  r.post('/g/:guildId/queue/:id/:action', requireMod, async (req, res) => {
    const { guild } = access(res);
    const id = intParam(req.params.id);
    const conf = id ? getConfessionById(db, id) : null;
    if (!conf || conf.guildId !== guild.id) return back(res, 'queue', { ok: false, message: 'That confession was not found.' });
    const mod = locals(res).session!.userId;
    if (req.params.action === 'approve') return back(res, 'queue', await service.approve(guild.id, conf.id, mod));
    if (req.params.action === 'reject') return back(res, 'queue', await service.reject(guild.id, conf.id, mod));
    back(res, 'queue', { ok: false, message: 'Unknown action.' });
  });

  // -------------------------------------------------------- confession browser

  const STATUSES: ConfessionStatus[] = ['pending', 'posted', 'rejected', 'deleted'];

  const renderBrowser = async (req: Request, res: Response, revealed?: { number: number; result: Result & { userId?: string; username?: string } }) => {
    const { guild, authorized } = access(res);
    const session = locals(res).session;
    const q = req.method === 'GET' ? req.query : {};
    const status = STATUSES.includes(q.status as ConfessionStatus) ? (q.status as ConfessionStatus) : undefined;
    const number = intParam(q.number);
    const pg = intParam(q.page) ?? 1;
    const { rows, total } = listConfessions(db, guild.id, { status, number, page: pg, pageSize: PAGE_SIZE });

    const jump = (c: { channelId: string | null; channelMessageId: string | null }) =>
      c.channelId && c.channelMessageId ? html`<a href="https://discord.com/channels/${guild.id}/${c.channelId}/${c.channelMessageId}" target="_blank" rel="noopener noreferrer">open ↗</a>` : '';

    page(
      req,
      res,
      'Confessions',
      'confessions',
      html`
      ${revealed
        ? html`<dialog open class="dialog" id="reveal-dialog">
            <h2>Confession #${revealed.number}</h2>
            ${revealed.result.ok && revealed.result.userId
              ? html`<p>Submitted by <strong>${revealed.result.username ?? ''}</strong></p><p class="mono">User ID: ${revealed.result.userId}</p><p class="muted small">This reveal was recorded in the audit log.</p>`
              : html`<p class="alert alert-error">${revealed.result.message}</p>`}
            <form method="dialog"><a class="btn" href="/g/${guild.id}/confessions">Close</a></form>
          </dialog>`
        : ''}
      <form class="card filters" method="get" action="/g/${guild.id}/confessions">
        <label>Number<input type="number" name="number" min="1" value="${number ?? ''}" placeholder="e.g. 42"></label>
        <label>Status<select name="status"><option value="">All</option>${STATUSES.map((s) => html`<option value="${s}"${s === status ? html` selected` : ''}>${s}</option>`)}</select></label>
        <button class="btn btn-secondary">Search</button>
        ${number || status ? html`<a class="btn btn-ghost" href="/g/${guild.id}/confessions">Clear</a>` : ''}
      </form>
      ${rows.length === 0
        ? html`<div class="card empty"><p class="muted">No confessions found.</p></div>`
        : html`<div class="card table-wrap"><table class="table">
          <thead><tr><th>#</th><th>Status</th><th>Confession</th><th>Created</th><th></th></tr></thead>
          <tbody>${rows.map(
            (c) => html`<tr>
              <td class="mono">${c.number}</td>
              <td><span class="pill pill-${c.status}">${c.status}</span>${c.authorWipedAt ? html`<br><span class="muted small">author erased</span>` : ''}</td>
              <td class="text-cell">${c.content || c.hasImage ? confessionText(c.content, c.hasImage) : html`<em class="muted">content cleared</em>`} ${jump(c)}</td>
              <td class="nowrap">${fmtDate(c.createdAt)}</td>
              <td class="row-actions">${authorized && c.authorEnc
                ? html`<form method="post" action="/g/${guild.id}/confessions/${c.number}/reveal" data-confirm="Reveal the author of confession #${c.number}? This will be recorded in the audit log.">${csrfField(session)}<button class="btn btn-sm">Reveal</button></form>
                  <form method="post" action="/g/${guild.id}/confessions/${c.number}/block" data-confirm="Block the author of #${c.number} from confessing? You won't see who it is.">${csrfField(session)}<button class="btn btn-secondary btn-sm">Block author</button></form>`
                : ''}${authorized && c.status !== 'deleted'
                ? html`<form method="post" action="/g/${guild.id}/confessions/${c.number}/delete" data-confirm="Delete confession #${c.number} and its thread? This cannot be undone.">${csrfField(session)}<button class="btn btn-danger btn-sm">Delete</button></form>`
                : ''}</td>
            </tr>`,
          )}</tbody></table></div>
          ${pagination(`/g/${guild.id}/confessions`, { status, number }, pg, total, PAGE_SIZE)}`}`,
    );
  };

  r.get('/g/:guildId/confessions', (req, res) => renderBrowser(req, res));

  r.post('/g/:guildId/confessions/:number/:action', requireMod, async (req, res) => {
    const { guild } = access(res);
    const number = intParam(req.params.number);
    const mod = locals(res).session!.userId;
    if (!number || !getConfessionByNumber(db, guild.id, number)) return back(res, 'confessions', { ok: false, message: 'That confession was not found.' });
    switch (req.params.action) {
      case 'reveal': {
        const result = await service.revealByNumber(guild.id, number, mod, 'web');
        res.setHeader('Cache-Control', 'no-store');
        return renderBrowser(req, res, { number, result });
      }
      case 'block':
        return back(res, 'confessions', service.blockAuthor(guild.id, number, mod));
      case 'delete':
        return back(res, 'confessions', await service.deleteConfession(guild.id, number, mod));
      default:
        return back(res, 'confessions', { ok: false, message: 'Unknown action.' });
    }
  });

  // ------------------------------------------------------------ blocked words

  const renderWords = (req: Request, res: Response, extra?: { test?: string; testResult?: string | null; error?: string; form?: { pattern: string; isRegex: boolean } }) => {
    const { guild } = access(res);
    const session = locals(res).session;
    const words = listBlockedWords(db, guild.id);
    page(
      req,
      res,
      'Blocked words',
      'words',
      html`
      <section class="card">
        <h2>Add a blocked word</h2>
        <p class="muted small">Plain words match whole words, ignoring case. Regular expressions are checked for patterns that could freeze the bot (e.g. nested quantifiers).</p>
        ${extra?.error ? html`<div class="alert alert-error">${extra.error}</div>` : ''}
        <form method="post" action="/g/${guild.id}/words" class="inline-form">
          ${csrfField(session)}
          <input name="pattern" maxlength="200" required placeholder="word or regex" value="${extra?.form?.pattern ?? ''}">
          <label class="check"><input type="checkbox" name="is_regex"${extra?.form?.isRegex ? html` checked` : ''}> Regex</label>
          <button class="btn">Add</button>
        </form>
      </section>
      <section class="card">
        <h2>Test</h2>
        <form method="post" action="/g/${guild.id}/words/test" class="stack">
          ${csrfField(session)}
          <textarea name="text" rows="3" maxlength="4000" placeholder="Type a sample confession…">${extra?.test ?? ''}</textarea>
          <div><button class="btn btn-secondary">Test against the list</button></div>
        </form>
        ${extra?.test !== undefined
          ? extra.testResult
            ? html`<div class="alert alert-warn">Blocked: matches <code>${extra.testResult}</code></div>`
            : html`<div class="alert alert-ok">No blocked words matched.</div>`
          : ''}
      </section>
      <section class="card">
        <h2>Current list (${words.length})</h2>
        ${words.length === 0
          ? html`<p class="muted">No blocked words yet.</p>`
          : html`<ul class="list">${words.map(
              (w) => html`<li><code>${w.pattern}</code> ${w.isRegex ? html`<span class="pill">regex</span>` : ''}<span class="spacer"></span>
                <form method="post" action="/g/${guild.id}/words/${w.id}/delete">${csrfField(session)}<button class="btn btn-ghost btn-sm">Remove</button></form></li>`,
            )}</ul>`}
      </section>`,
    );
  };

  r.get('/g/:guildId/words', (req, res) => renderWords(req, res));

  r.post('/g/:guildId/words', (req, res) => {
    const { guild } = access(res);
    const body = req.body as Record<string, unknown>;
    const pattern = typeof body.pattern === 'string' ? body.pattern : '';
    const isRegex = body.is_regex === 'on';
    const v = validateEntry(pattern, isRegex);
    if (!v.ok) return renderWords(req, res, { error: v.error, form: { pattern, isRegex } });
    const stored = isRegex ? pattern : pattern.trim();
    const added = addBlockedWord(db, guild.id, stored, isRegex, locals(res).session!.userId);
    back(res, 'words', { ok: true, message: added ? 'Blocked word added.' : 'That entry is already on the list.' });
  });

  r.post('/g/:guildId/words/test', (req, res) => {
    const text = typeof (req.body as Record<string, unknown>).text === 'string' ? String((req.body as Record<string, unknown>).text).slice(0, 4000) : '';
    const result = compileMatcher(listBlockedWords(db, access(res).guild.id)).match(text);
    renderWords(req, res, { test: text, testResult: result });
  });

  r.post('/g/:guildId/words/:id/delete', (req, res) => {
    const id = intParam(req.params.id);
    const removed = id ? removeBlockedWord(db, access(res).guild.id, id) : false;
    back(res, 'words', { ok: removed, message: removed ? 'Blocked word removed.' : 'That entry was not found.' });
  });

  // ---------------------------------------------------------------- block list

  r.get('/g/:guildId/blocks', async (req, res) => {
    const { guild, authorized } = access(res);
    const session = locals(res).session;
    const blocks = listBlocks(db, guild.id);
    const names = await userLabels(blocks.map((b) => b.addedBy));
    page(
      req,
      res,
      'Block list',
      'blocks',
      html`
      ${authorized
        ? html`<section class="card"><h2>Block a user by ID</h2>
          <form method="post" action="/g/${guild.id}/blocks" class="inline-form">${csrfField(session)}
            <input name="user_id" inputmode="numeric" pattern="\\d{17,20}" required placeholder="User ID, e.g. 123456789012345678">
            <button class="btn">Block</button></form></section>`
        : ''}
      <section class="card">
        <h2>Blocked (${blocks.length})</h2>
        <p class="muted small">Entries are stored as keyed hashes. Whisper cannot show who they belong to.</p>
        ${blocks.length === 0
          ? html`<p class="muted">Nobody is blocked.</p>`
          : html`<div class="table-wrap"><table class="table"><thead><tr><th>Entry</th><th>Source</th><th>Added by</th><th>Date</th><th></th></tr></thead><tbody>
            ${blocks.map(
              (b) => html`<tr><td class="mono">${b.authorHash.slice(0, 8)}</td>
                <td>${b.source === 'confession' ? 'blocked from a confession' : 'blocked by user'}</td>
                <td>${names.get(b.addedBy) ?? b.addedBy}</td><td class="nowrap">${fmtDate(b.createdAt)}</td>
                <td>${authorized
                  ? html`<form method="post" action="/g/${guild.id}/blocks/unblock" data-confirm="Unblock entry ${b.authorHash.slice(0, 8)}?">${csrfField(session)}<input type="hidden" name="hash" value="${b.authorHash}"><button class="btn btn-ghost btn-sm">Unblock</button></form>`
                  : ''}</td></tr>`,
            )}</tbody></table></div>`}
      </section>`,
    );
  });

  r.post('/g/:guildId/blocks', requireMod, (req, res) => {
    const id = String((req.body as Record<string, unknown>).user_id ?? '').trim();
    if (!/^\d{17,20}$/.test(id)) return back(res, 'blocks', { ok: false, message: 'That is not a valid Discord user ID.' });
    const r = service.blockUser(access(res).guild.id, id, locals(res).session!.userId);
    back(res, 'blocks', { ok: r.ok, message: r.message.replace(`<@${id}>`, `User ${id}`) });
  });

  r.post('/g/:guildId/blocks/unblock', requireMod, (req, res) => {
    const hash = String((req.body as Record<string, unknown>).hash ?? '');
    if (!/^[0-9a-f]{64}$/.test(hash)) return back(res, 'blocks', { ok: false, message: 'Invalid entry.' });
    const removed = removeBlock(db, access(res).guild.id, hash);
    back(res, 'blocks', { ok: removed, message: removed ? `Entry ${hash.slice(0, 8)} unblocked.` : 'That entry was not found.' });
  });

  // ----------------------------------------------------------------- audit log

  r.get('/g/:guildId/audit', async (req, res) => {
    const { guild } = access(res);
    const pg = intParam(req.query.page) ?? 1;
    const { rows, total } = listAudit(db, guild.id, pg, PAGE_SIZE);
    const names = await userLabels(rows.map((r) => r.revealerId));
    const method = { command: '/getconfession', context_menu: 'Context menu', web: 'Dashboard' } as const;
    page(
      req,
      res,
      'Reveal audit log',
      'audit',
      html`<section class="card">
        <p class="muted small">Every time someone reveals a confession's author it is recorded here. The author is never stored in this log.</p>
        ${rows.length === 0
          ? html`<p class="muted">No reveals yet.</p>`
          : html`<div class="table-wrap"><table class="table"><thead><tr><th>Revealed by</th><th>Confession</th><th>Method</th><th>Time</th></tr></thead><tbody>
            ${rows.map((a) => html`<tr><td>${names.get(a.revealerId) ?? ''} <span class="muted mono small">${a.revealerId}</span></td><td class="mono">#${a.confessionNumber}</td><td>${method[a.method]}</td><td class="nowrap">${fmtDate(a.createdAt)}</td></tr>`)}
            </tbody></table></div>${pagination(`/g/${guild.id}/audit`, {}, pg, total, PAGE_SIZE)}`}
      </section>`,
    );
  });

  return r;
}

// -------------------------------------------------------------- server list

export function serverListRouter(ctx: AppContext): Router {
  const r = express.Router();

  r.get('/servers', requireLogin, async (_req, res) => {
    const s = locals(res).session!;
    const guilds = (await refreshGuildsIfStale(ctx, s)).filter(canManage);
    const withBot = guilds.filter((g) => ctx.client.guilds.cache.has(g.id));
    const withoutBot = guilds.filter((g) => !ctx.client.guilds.cache.has(g.id));
    const tile = (g: (typeof guilds)[number], href: string, cta: string, external = false) =>
      html`<a class="server" href="${href}"${external ? html` target="_blank" rel="noopener noreferrer"` : ''}>${guildIcon(g.id, g.name, g.icon, 64)}<span class="server-name">${g.name}</span><span class="btn btn-sm${external ? ' btn-secondary' : ''}">${cta}</span></a>`;
    res.send(
      layout({
        title: 'Your servers',
        session: s,
        flash: locals(res).flash,
        body: html`
        <div class="toolbar">
          <a class="btn" href="${inviteUrl(ctx.config.clientId)}" target="_blank" rel="noopener noreferrer">➕ Invite the bot</a>
          <form method="post" action="/servers/refresh">${csrfField(s)}<button class="btn btn-ghost">↻ Refresh list</button></form>
        </div>
        <h2 class="section-title">Manage</h2>
        ${withBot.length ? html`<div class="servers">${withBot.map((g) => tile(g, `/g/${g.id}/settings`, 'Open'))}</div>` : html`<p class="muted">Whisper isn't in any server you manage yet.</p>`}
        ${withoutBot.length
          ? html`<h2 class="section-title">Add Whisper</h2><div class="servers">${withoutBot.map((g) => tile(g, inviteUrl(ctx.config.clientId, g.id), 'Invite', true))}</div>`
          : ''}`,
      }),
    );
  });

  r.post('/servers/refresh', requireLogin, async (_req, res) => {
    await refreshGuildsIfStale(ctx, locals(res).session!, true);
    res.redirect('/servers');
  });

  return r;
}
