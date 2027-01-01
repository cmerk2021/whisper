import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfessionService } from '../src/bot/service.js';
import type { AppContext } from '../src/context.js';
import { authorAad, deriveKeys, encrypt, sha256Hmac } from '../src/crypto/index.js';
import { createConfession, markPosted, markRejected } from '../src/db/confessions.js';
import { getGuild, updateGuildSettings } from '../src/db/guilds.js';
import { openDatabase } from '../src/db/index.js';
import { addBlock, addBlockedWord, listAudit } from '../src/db/moderation.js';
import { createSession } from '../src/db/sessions.js';
import { safeReturn } from '../src/web/routes.js';
import { createWebApp } from '../src/web/server.js';

const G = '200000000000000001';
const CH = '200000000000000002';
const MODCH = '200000000000000003';
const ROLE = '200000000000000004';
const AUTHOR = '200000000000000010';
const ADMIN = '200000000000000020'; // Administrator
const MANAGER = '200000000000000021'; // Manage Server only
const NOBODY = '200000000000000022'; // no Manage Server

const perms: Record<string, bigint[]> = {
  [ADMIN]: [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild],
  [MANAGER]: [PermissionFlagsBits.ManageGuild],
  [NOBODY]: [],
};

function fakeClient() {
  const channel = (id: string, name: string, pos: number) => ({ id, name, type: ChannelType.GuildText, rawPosition: pos, permissionsFor: () => ({ has: () => true }) });
  const guild: any = {
    id: G,
    name: 'Test <Server>',
    icon: null,
    memberCount: 42,
    ownerId: '1',
    channels: { cache: new Map([[CH, channel(CH, 'confessions', 1)], [MODCH, channel(MODCH, 'mods', 2)]]) },
    roles: { cache: new Map([[G, { id: G, name: '@everyone', hexColor: '#000000', position: 0, managed: false }], [ROLE, { id: ROLE, name: 'Mods', hexColor: '#ff0000', position: 1, managed: false }]]) },
    members: {
      me: { permissions: { has: () => true } },
      fetch: async ({ user }: { user: string }) => ({
        id: user,
        guild,
        permissions: { has: (p: bigint) => (perms[user] ?? []).includes(p) },
        roles: { cache: new Map() },
      }),
    },
  };
  return {
    guilds: { cache: new Map([[G, guild]]), fetch: async () => guild },
    users: { cache: new Map(), fetch: async (id: string) => ({ id, username: id === AUTHOR ? 'the_author' : `user${id.slice(-2)}` }) },
    channels: { fetch: async () => null },
    isReady: () => true,
    ws: { ping: 42 },
    user: { tag: 'Whisper#0001' },
  } as any;
}

let server: Server;
let base = '';
let ctx: AppContext;
const sessions: Record<string, { cookie: string; csrf: string }> = {};

function login(userId: string) {
  const token = randomBytes(16).toString('hex');
  const csrf = randomBytes(16).toString('hex');
  createSession(ctx.db, {
    idHash: sha256Hmac(ctx.keys.session, `sid:${token}`),
    userId,
    username: `user${userId.slice(-2)}`,
    avatar: null,
    csrfToken: csrf,
    accessTokenEnc: null,
    guilds: [{ id: G, name: 'Test <Server>', icon: null, owner: false, permissions: '32' }],
    guildsFetchedAt: Date.now(),
    expiresAt: Date.now() + 3_600_000,
  });
  sessions[userId] = { cookie: `whisper_sid=${token}`, csrf };
}

const get = (path: string, as = ADMIN) => fetch(base + path, { headers: { cookie: sessions[as]!.cookie }, redirect: 'manual' });
const post = (path: string, body: Record<string, string | string[]>, as = ADMIN, csrf = true) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
  if (csrf) p.set('_csrf', sessions[as]!.csrf);
  return fetch(base + path, { method: 'POST', body: p, headers: { cookie: sessions[as]!.cookie, 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
};

beforeAll(async () => {
  const db = openDatabase(':memory:');
  const keys = deriveKeys(randomBytes(32));
  ctx = {
    db,
    keys,
    client: fakeClient(),
    config: { publicUrl: 'http://127.0.0.1', clientId: '200000000000000099', sourceUrl: 'https://example.com/src', secureCookies: false, trustProxy: false } as any,
  };
  updateGuildSettings(db, G, { ...getGuild(db, G), confessionChannelId: CH, modChannelId: MODCH });
  const enc = (n: number) => encrypt(keys.enc, AUTHOR, authorAad(G, n));
  const c1 = createConfession(db, { guildId: G, status: 'pending', content: '<script>alert(1)</script> pending one', hasImage: false, flagged: true, encryptAuthor: enc });
  const c2 = createConfession(db, { guildId: G, status: 'pending', content: 'posted & approved', hasImage: false, encryptAuthor: enc });
  markPosted(db, c2.id, { channelId: CH, messageId: '200000000000000050', threadId: '200000000000000051', resolvedBy: ADMIN });
  const c3 = createConfession(db, { guildId: G, status: 'pending', content: 'to reject', hasImage: true, encryptAuthor: enc });
  markRejected(db, c3.id, ADMIN);
  void c1;
  addBlock(db, G, 'a'.repeat(64), ADMIN, 'user');
  addBlockedWord(db, G, 'badword', false, ADMIN);
  const app = createWebApp(ctx, new ConfessionService(ctx));
  server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  login(ADMIN);
  login(MANAGER);
  login(NOBODY);
});

afterAll(() => {
  server?.close();
});

describe('dashboard pages render', () => {
  const pages = [
    '/servers',
    `/g/${G}/overview`,
    `/g/${G}/confessions`,
    `/g/${G}/confessions?view=1`,
    `/g/${G}/confessions?status=approved&q=approved&sort=oldest`,
    `/g/${G}/confessions?q=%25_`,
    `/g/${G}/confessions?view=999`,
    `/g/${G}/queue`,
    `/g/${G}/moderation`,
    `/g/${G}/moderation?type=approved`,
    `/g/${G}/blocks`,
    `/g/${G}/words`,
    `/g/${G}/audit`,
    `/g/${G}/audit?method=web&sort=oldest&number=1`,
    ...['general', 'submission', 'moderation', 'privacy', 'permissions', 'threads'].map((s) => `/g/${G}/settings/${s}`),
    ...[1, 2, 3, 4, 5, 6].map((n) => `/g/${G}/setup/${n}`),
  ];
  for (const p of pages) {
    it(`GET ${p}`, async () => {
      const res = await get(p);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain('<main class="content"');
      expect(body).not.toMatch(/>undefined<|="undefined"|\[object Object\]|>NaN</);
      // Guild name is escaped everywhere it appears.
      if (p.startsWith('/g/')) expect(body).not.toContain('Test <Server>');
    });
  }

  it('redirects legacy entry points', async () => {
    expect((await get(`/g/${G}`)).headers.get('location')).toBe(`/g/${G}/overview`);
    expect((await get(`/g/${G}/settings`)).headers.get('location')).toBe(`/g/${G}/settings/general`);
    expect((await get(`/g/${G}/settings/nope`)).status).toBe(404);
  });

  it('escapes confession text', async () => {
    for (const p of [`/g/${G}/confessions`, `/g/${G}/overview`, `/g/${G}/queue`, `/g/${G}/confessions?view=1`]) {
      const body = await (await get(p)).text();
      expect(body).not.toContain('<script>alert(1)</script>');
      expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });

  it('filters by approved status and search', async () => {
    const body = await (await get(`/g/${G}/confessions?status=approved`)).text();
    expect(body).toContain('posted &amp; approved');
    expect(body).not.toContain('pending one');
    const s = await (await get(`/g/${G}/confessions?q=REJECT`)).text();
    expect(s).toContain('No confessions match');
  });
});

describe('authorization is unchanged', () => {
  it('forbids users without Manage Server', async () => {
    expect((await get(`/g/${G}/overview`, NOBODY)).status).toBe(403);
  });

  it('hides moderator actions from managers and rejects their POSTs', async () => {
    const body = await (await get(`/g/${G}/confessions?view=1`, MANAGER)).text();
    expect(body).not.toContain('/reveal"');
    expect(body).toContain('View only');
    expect((await post(`/g/${G}/confessions/1/reveal`, { ack: 'on' }, MANAGER)).status).toBe(403);
    expect((await post(`/g/${G}/queue/1/approve`, {}, MANAGER)).status).toBe(403);
    expect((await post(`/g/${G}/blocks/unblock`, { hash: 'a'.repeat(64) }, MANAGER)).status).toBe(403);
  });

  it('requires a CSRF token', async () => {
    expect((await post(`/g/${G}/settings`, { _section: 'privacy', retention_days: '5' }, ADMIN, false)).status).toBe(403);
  });
});

describe('settings', () => {
  it('saves one section and keeps the others', async () => {
    const before = getGuild(ctx.db, G);
    const res = await post(`/g/${G}/settings`, { _section: 'privacy', _return: 'settings/privacy', retention_days: '30' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/g/${G}/settings/privacy`);
    const after = getGuild(ctx.db, G);
    expect(after.retentionDays).toBe(30);
    expect({ ...after, retentionDays: before.retentionDays }).toEqual(before);
  });

  it('treats unchecked boxes in a section as off', async () => {
    await post(`/g/${G}/settings`, { _section: 'submission', cooldown_seconds: '5', daily_cap: '3', images_enabled: 'on' });
    expect(getGuild(ctx.db, G).imagesEnabled).toBe(true);
    await post(`/g/${G}/settings`, { _section: 'submission', cooldown_seconds: '5', daily_cap: '3' });
    const s = getGuild(ctx.db, G);
    expect(s.imagesEnabled).toBe(false);
    expect(s.cooldownSeconds).toBe(5);
    expect(s.threadsEnabled).toBe(true);
  });

  it('shows inline errors and keeps the input on failure', async () => {
    const res = await post(`/g/${G}/settings`, { _section: 'general', confession_channel_id: CH, embed_title_template: 'Kept title', embed_color: 'red', embed_footer: '' });
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).toContain('field-error');
    expect(body).toContain('Embed color must be a hex color');
    expect(body).toContain('value="Kept title"');
    expect(getGuild(ctx.db, G).embedTitleTemplate).not.toBe('Kept title');
  });

  it('enforces cross-field rules on a section', async () => {
    const res = await post(`/g/${G}/settings`, { _section: 'moderation', approval_required: 'on', mod_channel_id: '', filter_action: 'reject' });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Moderator channel is required when the approval queue is used');
  });

  it('re-renders the setup step on a wizard error', async () => {
    const res = await post(`/g/${G}/settings`, { _section: 'privacy', _return: 'setup/5', retention_days: '0' });
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).toContain('Step 4 of 6');
    expect(body).toContain('must be at least 1');
  });

  it('still accepts the original full form', async () => {
    const res = await post(`/g/${G}/settings`, {
      confession_channel_id: CH,
      mod_channel_id: MODCH,
      embed_title_template: 'Confession #{number}',
      embed_color: '#112233',
      embed_footer: '',
      threads_enabled: 'on',
      thread_auto_archive_minutes: '60',
      filter_action: 'queue',
      cooldown_seconds: '10',
      daily_cap: '5',
      retention_days: '',
      allowed_role_ids: [ROLE],
    });
    expect(res.status).toBe(302);
    const s = getGuild(ctx.db, G);
    expect(s.embedColor).toBe('#112233');
    expect(s.allowedRoleIds).toEqual([ROLE]);
    expect(s.retentionDays).toBeNull();
  });

  it('ignores unsafe return paths', () => {
    expect(safeReturn('//evil.example', 'queue')).toBe('queue');
    expect(safeReturn('../../servers', 'queue')).toBe('queue');
    expect(safeReturn('confessions?view=3', 'queue')).toBe('confessions?view=3');
    expect(safeReturn('confessions?view=3&x=1', 'queue')).toBe('queue');
    expect(safeReturn('setup/6', 'queue')).toBe('setup/6');
  });
});

describe('reveal', () => {
  it('reveals to a moderator and records the audit entry', async () => {
    const res = await post(`/g/${G}/confessions/2/reveal`, { ack: 'on' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.text();
    expect(body).toContain('the_author');
    expect(body).toContain(AUTHOR);
    expect(listAudit(ctx.db, G, 1, 10).rows[0]).toMatchObject({ confessionNumber: 2, revealerId: ADMIN, method: 'web' });
    const audit = await (await get(`/g/${G}/audit`)).text();
    expect(audit).not.toContain(AUTHOR);
    const activity = await (await get(`/g/${G}/moderation?type=revealed`)).text();
    expect(activity).toContain('#2');
    // The author never appears on ordinary pages.
    for (const p of [`/g/${G}/confessions?view=2`, `/g/${G}/overview`, `/g/${G}/moderation`]) {
      const b = await (await get(p)).text();
      expect(b).not.toContain(AUTHOR);
      expect(b).not.toContain('the_author');
    }
  });
});
