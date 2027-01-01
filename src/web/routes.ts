import { ChannelType, PermissionFlagsBits, type Guild } from 'discord.js';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import type { ConfessionService, Result } from '../bot/service.js';
import { fetchMember, memberAuthInfo } from '../bot/discord.js';
import type { AppContext } from '../context.js';
import {
  confessionStats,
  countPending,
  getConfessionById,
  getConfessionByNumber,
  listConfessions,
  listPending,
  type ConfessionFilter,
} from '../db/confessions.js';
import { getGuild as getSettings, peekGuild, updateGuildSettings, type GuildSettings } from '../db/guilds.js';
import {
  ACTIVITY_KINDS,
  addBlockedWord,
  countActivitySince,
  listActivity,
  listBlockedWords,
  listBlocks,
  queryAudit,
  removeBlock,
  removeBlockedWord,
  type ActivityKind,
  type RevealMethod,
} from '../db/moderation.js';
import { isAuthorized } from '../util/authz.js';
import { compileMatcher, validateEntry } from '../util/blockedWords.js';
import { canManage, locals, refreshGuildsIfStale, requireLogin, setFlash } from './auth.js';
import { type SafeHtml } from './html.js';
import { errorPage, layout, type GuildNav } from './layout.js';
import {
  fieldErrors,
  isSection,
  mergeSection,
  SECTION_FIELDS,
  SettingsFormSchema,
  toEditable,
  toForm,
  validateAgainstGuildFields,
  type FormValues,
  type SettingsSection,
} from './settingsSchema.js';
import type { Crumb } from './ui.js';
import type { ViewCtx } from './views/common.js';
import { browserPage, type RevealOutcome } from './views/confessions.js';
import { activityPage, auditPage, blocksPage, queuePage, wordsPage } from './views/moderation.js';
import { overviewPage, type HealthCheck } from './views/overview.js';
import { serversPage } from './views/servers.js';
import { SECTION_META, settingsPage, type PermCheck, type SettingsData } from './views/settings.js';
import { SETUP_STEPS, setupPage } from './views/setup.js';

const PAGE_SIZE = 25;
const DAY_MS = 24 * 60 * 60 * 1000;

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

/**
 * Where a POST may send the user afterwards (`_return` form field). Only
 * relative paths inside the current guild that match this list are honoured,
 * so it can't be used as an open redirect.
 */
const RETURN_RE = /^(overview|queue|confessions(\?view=\d{1,9})?|settings\/(general|submission|moderation|privacy|permissions|threads)|setup\/[1-6])$/;

export function safeReturn(v: unknown, fallback: string): string {
  return typeof v === 'string' && RETURN_RE.test(v) ? v : fallback;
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

const permName = (p: bigint): string =>
  (Object.entries(PermissionFlagsBits).find(([, v]) => v === p)?.[0] ?? String(p)).replace(/([a-z])([A-Z])/g, '$1 $2');

const BASE_PERMS = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles];

/** Permissions the bot needs in each configured channel (unchanged from the original settings page). */
function neededPerms(s: GuildSettings) {
  return {
    confession: [
      ...BASE_PERMS,
      ...(s.threadsEnabled ? [PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.ManageThreads] : []),
      PermissionFlagsBits.ManageMessages,
    ],
    mod: [...BASE_PERMS, PermissionFlagsBits.ReadMessageHistory],
  };
}

function channelCheck(g: Guild, id: string | null, label: string, needs: bigint[]): PermCheck | null {
  if (!id) return null;
  const ch = g.channels.cache.get(id);
  if (!ch) return { label, channelName: null, missing: true, perms: [] };
  const me = g.members.me;
  if (!me) return null; // can't verify without the bot's own member; report nothing rather than guess
  const perms = ch.permissionsFor(me);
  return { label, channelName: ch.name, missing: false, perms: needs.map((p) => ({ name: permName(p), ok: !!perms?.has(p) })) };
}

function permChecks(g: Guild, s: GuildSettings): PermCheck[] {
  const n = neededPerms(s);
  return [channelCheck(g, s.confessionChannelId, 'Confession channel', n.confession), channelCheck(g, s.modChannelId, 'Moderator channel', n.mod)].filter(
    (c): c is PermCheck => c !== null,
  );
}

function panelInfo(g: Guild, s: GuildSettings) {
  const posted = !!s.panelMessageId;
  return {
    posted,
    channelName: s.panelChannelId ? (g.channels.cache.get(s.panelChannelId)?.name ?? null) : null,
    stale: posted && s.panelChannelId !== s.confessionChannelId,
  };
}

export function isSetupComplete(s: Pick<GuildSettings, 'confessionChannelId' | 'panelMessageId' | 'panelChannelId'>): boolean {
  return !!s.confessionChannelId && !!s.panelMessageId && s.panelChannelId === s.confessionChannelId;
}

function normalizeBody(body: Record<string, unknown>): FormValues {
  const out: FormValues = {};
  for (const [k, v] of Object.entries(body)) {
    if (typeof v === 'string') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  }
  return out;
}

export function guildRouter(ctx: AppContext, service: ConfessionService): Router {
  const r = express.Router();
  const { db, client } = ctx;

  // ---------------------------------------------------------------- helpers

  const viewCtx = (res: Response): ViewCtx => ({ guildId: access(res).guild.id, session: locals(res).session, authorized: access(res).authorized });

  const page = (_req: Request, res: Response, o: { title: string; active: string; body: SafeHtml; crumbs?: Crumb[]; status?: number }) => {
    const a = access(res);
    const session = locals(res).session!;
    const nav: GuildNav = {
      id: a.guild.id,
      name: a.guild.name,
      icon: a.guild.icon,
      active: o.active,
      authorized: a.authorized,
      pendingCount: countPending(db, a.guild.id),
      setupComplete: isSetupComplete(a.settings),
    };
    const guilds = session.guilds.filter((g) => canManage(g) && client.guilds.cache.has(g.id)).map((g) => ({ id: g.id, name: g.name, icon: g.icon }));
    if (!guilds.some((g) => g.id === a.guild.id)) guilds.unshift({ id: a.guild.id, name: a.guild.name, icon: a.guild.icon });
    res.status(o.status ?? 200).send(
      layout({
        title: o.title,
        session,
        flash: locals(res).flash,
        guild: nav,
        guilds,
        botReady: client.isReady(),
        crumbs: [{ label: a.guild.name, href: `/g/${a.guild.id}/overview` }, ...(o.crumbs ?? [{ label: o.title }])],
        body: o.body,
      }),
    );
  };

  /** Flash a result and redirect to `_return` (if allowed) or the fallback path inside this guild. */
  const back = (req: Request, res: Response, fallback: string, result: Result | { ok: boolean; message: string }) => {
    setFlash(ctx, res, result.ok ? 'ok' : 'error', result.message);
    res.redirect(`/g/${access(res).guild.id}/${safeReturn((req.body as Record<string, unknown> | undefined)?._return, fallback)}`);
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

  const userLabels = async (ids: (string | null | undefined)[]): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    await Promise.all(
      [...new Set(ids.filter((x): x is string => !!x))].map(async (id) => {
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

  r.get('/g/:guildId', (_req, res) => res.redirect(`/g/${access(res).guild.id}/overview`));

  // --------------------------------------------------------------- overview

  r.get('/g/:guildId/overview', async (req, res) => {
    const { guild, settings: s } = access(res);
    const stats = confessionStats(db, guild.id);
    const pending = listPending(db, guild.id).slice(0, 5);
    const recent = listConfessions(db, guild.id, { page: 1, pageSize: 6 }).rows;
    const activity = listActivity(db, guild.id, { page: 1, pageSize: 6 }).rows;
    const reveals = queryAudit(db, guild.id, { page: 1, pageSize: 5 }).rows;
    const names = await userLabels([...activity.map((a) => a.actorId), ...reveals.map((a) => a.revealerId)]);

    const checks: HealthCheck[] = [];
    const base = `/g/${guild.id}`;
    const ping = client.ws.ping;
    checks.push(
      client.isReady()
        ? { label: 'Discord connection', status: 'ok', detail: `Connected${client.user ? ` as ${client.user.tag}` : ''}${ping >= 0 ? ` · ${Math.round(ping)} ms` : ''}` }
        : { label: 'Discord connection', status: 'error', detail: 'The bot is not connected to the Discord gateway. Check the server logs.' },
    );
    const pc = permChecks(guild, s);
    const confCheck = pc.find((c) => c.label === 'Confession channel');
    const modCheck = pc.find((c) => c.label === 'Moderator channel');
    const missingOf = (c: PermCheck | undefined) => (c ? c.perms.filter((p) => !p.ok).map((p) => p.name) : []);
    if (!s.confessionChannelId) {
      checks.push({ label: 'Confession channel', status: 'error', detail: "Not set, so members can't confess yet.", href: `${base}/settings/general`, action: 'Set' });
    } else if (confCheck?.missing) {
      checks.push({ label: 'Confession channel', status: 'error', detail: 'The configured channel no longer exists.', href: `${base}/settings/general`, action: 'Fix' });
    } else if (missingOf(confCheck).length) {
      checks.push({ label: 'Confession channel', status: 'error', detail: `In #${confCheck!.channelName}, the bot is missing: ${missingOf(confCheck).join(', ')}.`, href: `${base}/settings/permissions`, action: 'Review' });
    } else {
      checks.push({ label: 'Confession channel', status: 'ok', detail: `#${confCheck?.channelName ?? guild.channels.cache.get(s.confessionChannelId)?.name ?? s.confessionChannelId}` });
    }
    const queueUsed = s.approvalRequired || s.filterAction === 'queue';
    if (!s.modChannelId) {
      checks.push(
        queueUsed
          ? { label: 'Moderator channel', status: 'error', detail: 'The approval queue is in use but no moderator channel is set.', href: `${base}/settings/moderation`, action: 'Set' }
          : { label: 'Moderator channel', status: 'info', detail: 'Not set. Only needed for the approval queue.' },
      );
    } else if (modCheck?.missing) {
      checks.push({ label: 'Moderator channel', status: queueUsed ? 'error' : 'warn', detail: 'The configured channel no longer exists.', href: `${base}/settings/moderation`, action: 'Fix' });
    } else if (missingOf(modCheck).length) {
      checks.push({ label: 'Moderator channel', status: queueUsed ? 'error' : 'warn', detail: `In #${modCheck!.channelName}, the bot is missing: ${missingOf(modCheck).join(', ')}.`, href: `${base}/settings/permissions`, action: 'Review' });
    } else {
      checks.push({ label: 'Moderator channel', status: 'ok', detail: `#${modCheck?.channelName ?? s.modChannelId}${queueUsed ? '' : ' · approval queue currently unused'}` });
    }
    const liveRoles = s.allowedRoleIds.filter((id) => guild.roles.cache.has(id));
    const goneRoles = s.allowedRoleIds.length - liveRoles.length;
    if (goneRoles > 0) {
      checks.push({ label: 'Moderator roles', status: 'warn', detail: `${goneRoles} configured role${goneRoles === 1 ? ' no longer exists' : 's no longer exist'}.`, href: `${base}/settings/permissions`, action: 'Review' });
    } else if (liveRoles.length === 0) {
      checks.push({ label: 'Moderator roles', status: 'info', detail: 'None set, so only Administrators can moderate.', href: `${base}/settings/permissions`, action: 'Add' });
    } else {
      checks.push({ label: 'Moderator roles', status: 'ok', detail: `${liveRoles.length} role${liveRoles.length === 1 ? '' : 's'} can moderate` });
    }
    const panel = panelInfo(guild, s);
    if (!panel.posted) checks.push({ label: 'Confess panel', status: 'warn', detail: 'Not posted yet. Members can still use /confess.', href: `${base}/settings/general`, action: 'Post' });
    else if (panel.stale) checks.push({ label: 'Confess panel', status: 'warn', detail: `Posted in #${panel.channelName ?? 'a previous channel'}, not the current confession channel.`, href: `${base}/settings/general`, action: 'Move' });
    else checks.push({ label: 'Confess panel', status: 'ok', detail: `Posted in #${panel.channelName ?? 'the confession channel'}` });
    checks.push(
      s.retentionDays
        ? { label: 'Privacy', status: 'ok', detail: `Authors encrypted; erased after ${s.retentionDays} day${s.retentionDays === 1 ? '' : 's'}` }
        : { label: 'Privacy', status: 'info', detail: 'Authors encrypted and kept until a confession is deleted.', href: `${base}/settings/privacy`, action: 'Review' },
    );

    const setupDone = 1 + (s.confessionChannelId ? 1 : 0) + (isSetupComplete(s) ? 1 : 0);
    page(req, res, {
      title: 'Overview',
      active: 'overview',
      crumbs: [{ label: 'Overview' }],
      body: overviewPage(
        {
          guild: { id: guild.id, name: guild.name, icon: guild.icon, memberCount: typeof guild.memberCount === 'number' ? guild.memberCount : null },
          bot: { ready: client.isReady(), ping: ping >= 0 ? ping : null, tag: client.user?.tag ?? null },
          stats,
          activity30d: countActivitySince(db, guild.id, Date.now() - 30 * DAY_MS),
          pending,
          recent,
          activity,
          reveals,
          names,
          checks,
          setup: { complete: isSetupComplete(s), done: setupDone, total: 3 },
        },
        viewCtx(res),
      ),
    });
  });

  // --------------------------------------------------------------- settings

  const textChannels = (g: Guild) =>
    [...g.channels.cache.values()]
      .filter((c) => c.type === ChannelType.GuildText)
      .sort((a, b) => (a as { rawPosition: number }).rawPosition - (b as { rawPosition: number }).rawPosition);
  const roles = (g: Guild) => [...g.roles.cache.values()].filter((r) => r.id !== g.id).sort((a, b) => b.position - a.position);

  const settingsData = (res: Response, values: FormValues, errors: Record<string, string>): SettingsData => {
    const { guild, settings } = access(res);
    const stats = confessionStats(db, guild.id);
    return {
      values,
      errors,
      channels: textChannels(guild).map((c) => ({ id: c.id, name: c.name })),
      roles: roles(guild).map((r) => ({ id: r.id, name: r.name, color: r.hexColor, managed: r.managed })),
      nextNumber: stats.maxNumber + 1,
      panel: panelInfo(guild, settings),
      blockedWordCount: listBlockedWords(db, guild.id).length,
      authorStats: { withAuthor: stats.withAuthor, authorWiped: stats.authorWiped },
      permChecks: permChecks(guild, settings),
      inviteUrl: inviteUrl(ctx.config.clientId, guild.id),
    };
  };

  const renderSection = (req: Request, res: Response, section: SettingsSection, values: FormValues, errors: Record<string, string> = {}, status = 200) => {
    page(req, res, {
      title: SECTION_META[section].title,
      active: `settings:${section}`,
      crumbs: [{ label: 'Settings', href: `/g/${access(res).guild.id}/settings/general` }, { label: SECTION_META[section].title }],
      status,
      body: settingsPage(section, settingsData(res, values, errors), viewCtx(res)),
    });
  };

  const renderSetup = (req: Request, res: Response, step: number, values?: FormValues, errors: Record<string, string> = {}, status = 200) => {
    const { guild, settings: s } = access(res);
    const me = guild.members.me;
    page(req, res, {
      title: 'Setup Guide',
      active: 'setup',
      crumbs: [{ label: 'Setup Guide', href: `/g/${guild.id}/setup` }, { label: SETUP_STEPS[step - 1]!.title }],
      status,
      body: setupPage(
        {
          step,
          settings: settingsData(res, values ?? toForm(s), errors),
          guildName: guild.name,
          botPerms: me
            ? Object.entries(PermissionFlagsBits)
                .filter(([, v]) => (BOT_PERMISSIONS & v) === v)
                .map(([, v]) => ({ name: permName(v), ok: me.permissions.has(v) }))
            : [],
          channelName: s.confessionChannelId ? (guild.channels.cache.get(s.confessionChannelId)?.name ?? null) : null,
          summary: { approval: s.approvalRequired, retentionDays: s.retentionDays, roleCount: s.allowedRoleIds.length, threads: s.threadsEnabled },
        },
        viewCtx(res),
      ),
    });
  };

  r.get('/g/:guildId/settings', (_req, res) => res.redirect(`/g/${access(res).guild.id}/settings/general`));

  r.get('/g/:guildId/settings/:section', (req, res) => {
    const section = req.params.section;
    if (!isSection(section)) return void res.status(404).send(errorPage(locals(res).session, 404, 'Page not found', "That settings page doesn't exist."));
    renderSection(req, res, section, toForm(access(res).settings));
  });

  /**
   * Saves settings. A sectioned form (`_section`) posts only its own fields
   * and the rest are taken from the stored settings; a form without
   * `_section` must contain every field, as before.
   */
  r.post('/g/:guildId/settings', (req, res) => {
    const { guild, settings } = access(res);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const section = isSection(body._section) ? body._section : null;
    const values = section ? mergeSection(settings, section, body) : normalizeBody(body);

    const fail = (errors: Record<string, string>) => {
      const m = /^setup\/([2-6])$/.exec(typeof body._return === 'string' ? body._return : '');
      if (m && section) return renderSetup(req, res, Number(m[1]) - 1, values, errors, 400);
      return renderSection(req, res, section ?? 'general', values, errors, 400);
    };

    const parsed = SettingsFormSchema.safeParse(section ? values : body);
    if (!parsed.success) return fail(fieldErrors(parsed.error));
    const next = toEditable(parsed.data);
    const here = section ? new Set<string>(SECTION_FIELDS[section]) : null;
    const guildErrors = validateAgainstGuildFields(next, {
      isTextChannel: (id) => guild.channels.cache.get(id)?.type === ChannelType.GuildText,
      isAssignableRole: (id) => id !== guild.id && guild.roles.cache.has(id),
    }).filter((e) => !here || here.has(e.field));
    if (guildErrors.length) {
      const errs: Record<string, string> = {};
      for (const e of guildErrors) errs[e.field] ??= e.message;
      return fail(errs);
    }
    updateGuildSettings(db, guild.id, next);
    memberCache.clear(); // role changes may alter who is authorized
    back(req, res, section ? `settings/${section}` : 'settings/general', { ok: true, message: 'Settings saved.' });
  });

  r.post('/g/:guildId/panel', async (req, res) => back(req, res, 'settings/general', await service.postPanel(access(res).guild.id)));

  // ------------------------------------------------------------------ setup

  r.get('/g/:guildId/setup', (_req, res) => {
    const s = access(res).settings;
    res.redirect(`/g/${access(res).guild.id}/setup/${s.confessionChannelId && !isSetupComplete(s) ? 6 : 1}`);
  });

  r.get('/g/:guildId/setup/:step', (req, res) => {
    const step = intParam(req.params.step);
    if (!step || step > SETUP_STEPS.length) return void res.redirect(`/g/${access(res).guild.id}/setup/1`);
    renderSetup(req, res, step);
  });

  // ------------------------------------------------------------ approval queue

  r.get('/g/:guildId/queue', (req, res) => {
    const { guild, settings: s } = access(res);
    page(req, res, {
      title: 'Approval Queue',
      active: 'queue',
      body: queuePage(
        {
          pending: listPending(db, guild.id),
          totalPending: countPending(db, guild.id),
          approvalRequired: s.approvalRequired,
          filterAction: s.filterAction,
          modChannelName: s.modChannelId ? (guild.channels.cache.get(s.modChannelId)?.name ?? null) : null,
        },
        viewCtx(res),
      ),
    });
  });

  r.post('/g/:guildId/queue/:id/:action', requireMod, async (req, res) => {
    const { guild } = access(res);
    const id = intParam(req.params.id);
    const conf = id ? getConfessionById(db, id) : null;
    if (!conf || conf.guildId !== guild.id) return back(req, res, 'queue', { ok: false, message: 'That confession was not found.' });
    const mod = locals(res).session!.userId;
    if (req.params.action === 'approve') return back(req, res, 'queue', await service.approve(guild.id, conf.id, mod));
    if (req.params.action === 'reject') return back(req, res, 'queue', await service.reject(guild.id, conf.id, mod));
    back(req, res, 'queue', { ok: false, message: 'Unknown action.' });
  });

  // -------------------------------------------------------- confession browser

  const STATUS_FILTERS: ConfessionFilter[] = ['pending', 'posted', 'approved', 'rejected', 'deleted'];

  const renderBrowser = async (req: Request, res: Response, reveal?: RevealOutcome) => {
    const { guild } = access(res);
    const q = (req.method === 'GET' ? req.query : {}) as Record<string, unknown>;
    const status = STATUS_FILTERS.includes(q.status as ConfessionFilter) ? (q.status as ConfessionFilter) : undefined;
    const number = intParam(q.number);
    const search = typeof q.q === 'string' ? q.q.slice(0, 200) : '';
    const sort = q.sort === 'oldest' ? 'oldest' : 'newest';
    const pg = intParam(q.page) ?? 1;
    const { rows, total } = listConfessions(db, guild.id, { status, number, search, sort, page: pg, pageSize: PAGE_SIZE });

    const view = reveal?.number ?? intParam(q.view);
    const conf = view ? getConfessionByNumber(db, guild.id, view) : null;
    let detail = null;
    if (conf) {
      const audit = queryAudit(db, guild.id, { number: conf.number, page: 1, pageSize: 100, sort: 'oldest' }).rows;
      detail = { conf, audit, names: await userLabels([conf.resolvedBy, ...audit.map((a) => a.revealerId)]) };
    }

    page(req, res, {
      title: conf ? `Confession #${conf.number}` : 'Confessions',
      active: 'confessions',
      crumbs: conf ? [{ label: 'Confessions', href: `/g/${guild.id}/confessions` }, { label: `#${conf.number}` }] : [{ label: 'Confessions' }],
      body: browserPage(
        {
          rows,
          total,
          page: pg,
          pageSize: PAGE_SIZE,
          filters: { q: search, status, number, sort },
          counts: confessionStats(db, guild.id),
          detail,
          detailMissing: view && !conf ? view : null,
          reveal: reveal ?? null,
        },
        viewCtx(res),
      ),
    });
  };

  r.get('/g/:guildId/confessions', (req, res) => renderBrowser(req, res));

  r.post('/g/:guildId/confessions/:number/:action', requireMod, async (req, res) => {
    const { guild } = access(res);
    const number = intParam(req.params.number);
    const mod = locals(res).session!.userId;
    if (!number || !getConfessionByNumber(db, guild.id, number)) return back(req, res, 'confessions', { ok: false, message: 'That confession was not found.' });
    switch (req.params.action) {
      case 'reveal': {
        const result = await service.revealByNumber(guild.id, number, mod, 'web');
        res.setHeader('Cache-Control', 'no-store');
        return renderBrowser(req, res, { number, result });
      }
      case 'block':
        return back(req, res, `confessions?view=${number}`, service.blockAuthor(guild.id, number, mod));
      case 'delete':
        return back(req, res, `confessions?view=${number}`, await service.deleteConfession(guild.id, number, mod));
      default:
        return back(req, res, 'confessions', { ok: false, message: 'Unknown action.' });
    }
  });

  // ------------------------------------------------------------ blocked words

  const renderWords = async (req: Request, res: Response, extra: { test?: string; testResult?: string | null; error?: string; form?: { pattern: string; isRegex: boolean } } = {}, status = 200) => {
    const { guild, settings } = access(res);
    const words = listBlockedWords(db, guild.id);
    page(req, res, {
      title: 'Blocked Words',
      active: 'words',
      status,
      crumbs: [{ label: 'Settings', href: `/g/${guild.id}/settings/general` }, { label: 'Blocked Words' }],
      body: wordsPage({ words, names: await userLabels(words.map((w) => w.createdBy)), filterAction: settings.filterAction, ...extra }, viewCtx(res)),
    });
  };

  r.get('/g/:guildId/words', (req, res) => renderWords(req, res));

  r.post('/g/:guildId/words', (req, res) => {
    const { guild } = access(res);
    const body = req.body as Record<string, unknown>;
    const pattern = typeof body.pattern === 'string' ? body.pattern : '';
    const isRegex = body.is_regex === 'on';
    const v = validateEntry(pattern, isRegex);
    if (!v.ok) return renderWords(req, res, { error: v.error, form: { pattern, isRegex } }, 400);
    const stored = isRegex ? pattern : pattern.trim();
    const added = addBlockedWord(db, guild.id, stored, isRegex, locals(res).session!.userId);
    back(req, res, 'words', { ok: true, message: added ? 'Blocked word added.' : 'That entry is already on the list.' });
  });

  r.post('/g/:guildId/words/test', (req, res) => {
    const text = typeof (req.body as Record<string, unknown>).text === 'string' ? String((req.body as Record<string, unknown>).text).slice(0, 4000) : '';
    const result = compileMatcher(listBlockedWords(db, access(res).guild.id)).match(text);
    return renderWords(req, res, { test: text, testResult: result });
  });

  r.post('/g/:guildId/words/:id/delete', (req, res) => {
    const id = intParam(req.params.id);
    const removed = id ? removeBlockedWord(db, access(res).guild.id, id) : false;
    back(req, res, 'words', { ok: removed, message: removed ? 'Blocked word removed.' : 'That entry was not found.' });
  });

  // ---------------------------------------------------------------- block list

  r.get('/g/:guildId/blocks', async (req, res) => {
    const { guild } = access(res);
    const blocks = listBlocks(db, guild.id);
    page(req, res, {
      title: 'Blocked Authors',
      active: 'blocks',
      body: blocksPage({ blocks, names: await userLabels(blocks.map((b) => b.addedBy)) }, viewCtx(res)),
    });
  });

  r.post('/g/:guildId/blocks', requireMod, (req, res) => {
    const id = String((req.body as Record<string, unknown>).user_id ?? '').trim();
    if (!/^\d{17,20}$/.test(id)) return back(req, res, 'blocks', { ok: false, message: 'That is not a valid Discord user ID.' });
    const result = service.blockUser(access(res).guild.id, id, locals(res).session!.userId);
    back(req, res, 'blocks', { ok: result.ok, message: result.message.replace(`<@${id}>`, `User ${id}`) });
  });

  r.post('/g/:guildId/blocks/unblock', requireMod, (req, res) => {
    const hash = String((req.body as Record<string, unknown>).hash ?? '');
    if (!/^[0-9a-f]{64}$/.test(hash)) return back(req, res, 'blocks', { ok: false, message: 'Invalid entry.' });
    const removed = removeBlock(db, access(res).guild.id, hash);
    back(req, res, 'blocks', { ok: removed, message: removed ? `Entry ${hash.slice(0, 8)} unblocked.` : 'That entry was not found.' });
  });

  // ------------------------------------------------------------ moderation log

  r.get('/g/:guildId/moderation', async (req, res) => {
    const { guild } = access(res);
    const kind = ACTIVITY_KINDS.includes(req.query.type as ActivityKind) ? (req.query.type as ActivityKind) : undefined;
    const pg = intParam(req.query.page) ?? 1;
    const { rows, total } = listActivity(db, guild.id, { kind, page: pg, pageSize: PAGE_SIZE });
    page(req, res, {
      title: 'Moderation',
      active: 'moderation',
      body: activityPage({ rows, total, page: pg, pageSize: PAGE_SIZE, kind, names: await userLabels(rows.map((a) => a.actorId)) }, viewCtx(res)),
    });
  });

  // ----------------------------------------------------------------- audit log

  const METHODS: RevealMethod[] = ['command', 'context_menu', 'web'];

  r.get('/g/:guildId/audit', async (req, res) => {
    const { guild } = access(res);
    const pg = intParam(req.query.page) ?? 1;
    const number = intParam(req.query.number);
    const method = METHODS.includes(req.query.method as RevealMethod) ? (req.query.method as RevealMethod) : undefined;
    const revealer = typeof req.query.revealer === 'string' && /^\d{17,20}$/.test(req.query.revealer.trim()) ? req.query.revealer.trim() : '';
    const sort = req.query.sort === 'oldest' ? 'oldest' : 'newest';
    const { rows, total } = queryAudit(db, guild.id, { page: pg, pageSize: PAGE_SIZE, number, method, revealerId: revealer || undefined, sort });
    page(req, res, {
      title: 'Reveal Audit Log',
      active: 'audit',
      body: auditPage({ rows, total, page: pg, pageSize: PAGE_SIZE, names: await userLabels(rows.map((a) => a.revealerId)), filters: { number, method, revealer, sort } }, viewCtx(res)),
    });
  });

  return r;
}

// -------------------------------------------------------------- server list

export function serverListRouter(ctx: AppContext): Router {
  const r = express.Router();

  r.get('/servers', requireLogin, async (_req, res) => {
    const s = locals(res).session!;
    const guilds = (await refreshGuildsIfStale(ctx, s)).filter(canManage);
    const withBot = guilds
      .filter((g) => ctx.client.guilds.cache.has(g.id))
      .map((g) => {
        const settings = peekGuild(ctx.db, g.id);
        return { id: g.id, name: g.name, icon: g.icon, pending: countPending(ctx.db, g.id), configured: settings ? isSetupComplete(settings) : false };
      });
    const withoutBot = guilds.filter((g) => !ctx.client.guilds.cache.has(g.id));
    res.send(
      layout({
        title: 'Your servers',
        session: s,
        flash: locals(res).flash,
        active: 'servers',
        botReady: ctx.client.isReady(),
        crumbs: [{ label: 'Your servers' }],
        body: serversPage({ withBot, withoutBot, invite: inviteUrl(ctx.config.clientId), inviteFor: (id) => inviteUrl(ctx.config.clientId, id) }, s),
      }),
    );
  });

  r.post('/servers/refresh', requireLogin, async (_req, res) => {
    await refreshGuildsIfStale(ctx, locals(res).session!, true);
    res.redirect('/servers');
  });

  return r;
}
