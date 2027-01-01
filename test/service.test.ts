import { randomBytes } from 'node:crypto';
import { ChannelType } from 'discord.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { BLOCKED_MESSAGE, ConfessionService } from '../src/bot/service.js';
import type { AppContext } from '../src/context.js';
import { deriveKeys } from '../src/crypto/index.js';
import { getConfessionByNumber } from '../src/db/confessions.js';
import { getGuild, updateGuildSettings } from '../src/db/guilds.js';
import { openDatabase } from '../src/db/index.js';
import { addBlockedWord, listAudit } from '../src/db/moderation.js';

const G = '100000000000000001';
const CH = '100000000000000002';
const MOD = '100000000000000003';
const USER = '100000000000000004';
const MODERATOR = '100000000000000005';

/** Minimal fake of the discord.js surface the service uses. */
function fakeDiscord() {
  const sent: { channel: string; payload: any; id: string; deleted?: boolean; edits: any[] }[] = [];
  let n = 0;
  const makeChannel = (id: string) => {
    const channel: any = {
      id,
      name: id === CH ? 'confessions' : 'mods',
      type: ChannelType.GuildText,
      send: async (payload: any) => {
        const rec = { channel: id, payload, id: `9${String(++n).padStart(17, '0')}`, edits: [] as any[] };
        sent.push(rec);
        return {
          id: rec.id,
          startThread: async () => ({ id: `8${String(n).padStart(17, '0')}` }),
          attachments: { first: () => undefined },
          edit: async (p: any) => rec.edits.push(p),
        };
      },
      messages: {
        fetch: async (mid: string) => {
          const rec = sent.find((s) => s.id === mid);
          if (!rec) throw new Error('unknown');
          return { id: mid, attachments: { first: () => undefined }, edit: async (p: any) => rec.edits.push(p) };
        },
        delete: async (mid: string) => {
          const rec = sent.find((s) => s.id === mid);
          if (rec) rec.deleted = true;
        },
      },
    };
    return channel;
  };
  const channels = new Map([
    [CH, makeChannel(CH)],
    [MOD, makeChannel(MOD)],
  ]);
  const guild: any = { id: G, channels: { cache: channels, fetch: async (id: string) => channels.get(id) ?? null } };
  const client: any = {
    guilds: { cache: new Map([[G, guild]]), fetch: async () => guild },
    users: { fetch: async (id: string) => ({ id, username: 'confessor' }) },
    channels: { fetch: async () => ({ delete: async () => undefined }) },
  };
  return { client, sent };
}

let ctx: AppContext;
let svc: ConfessionService;
let sent: ReturnType<typeof fakeDiscord>['sent'];

function configure(patch: Partial<ReturnType<typeof getGuild>>) {
  const { id: _i, panelChannelId: _p, panelMessageId: _m, ...cur } = getGuild(ctx.db, G);
  updateGuildSettings(ctx.db, G, { ...cur, ...patch } as any);
}

beforeEach(() => {
  const d = fakeDiscord();
  sent = d.sent;
  ctx = { db: openDatabase(':memory:'), keys: deriveKeys(randomBytes(32)), client: d.client, config: {} as any };
  svc = new ConfessionService(ctx);
  configure({ confessionChannelId: CH, cooldownSeconds: 0 });
});

describe('confession service', () => {
  it('posts a confession with a thread and never includes the author', async () => {
    const r = await svc.submit({ guildId: G, userId: USER, text: 'hello <@123> @everyone', image: null });
    expect(r).toEqual({ ok: true, message: 'Your confession was posted as #1.' });
    expect(sent).toHaveLength(1);
    const payload = sent[0]!.payload;
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(JSON.stringify(payload)).not.toContain(USER);
    expect(payload.embeds[0].data.title).toBe('Anonymous Confession #1');
    const c = getConfessionByNumber(ctx.db, G, 1)!;
    expect(c.status).toBe('posted');
    expect(c.threadId).not.toBeNull();
    expect(c.authorEnc).not.toContain(USER);
  });

  it('reveals the author and writes an audit row without the author', async () => {
    await svc.submit({ guildId: G, userId: USER, text: 'x', image: null });
    const r = await svc.revealByNumber(G, 1, MODERATOR, 'command');
    expect(r.message).toBe(`Confession #1 was submitted by <@${USER}> (confessor)`);
    const audit = listAudit(ctx.db, G, 1, 10).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ confessionNumber: 1, revealerId: MODERATOR, method: 'command' });
    expect(JSON.stringify(ctx.db.prepare('SELECT * FROM reveal_audit').all())).not.toContain(USER);
  });

  it('blocks by confession without revealing, and blocked users get the generic message', async () => {
    await svc.submit({ guildId: G, userId: USER, text: 'x', image: null });
    const r = svc.blockAuthor(G, 1, MODERATOR);
    expect(r.ok).toBe(true);
    expect(r.message).not.toContain(USER);
    expect(listAudit(ctx.db, G, 1, 10).total).toBe(0);
    expect(await svc.submit({ guildId: G, userId: USER, text: 'again', image: null })).toEqual({ ok: false, message: BLOCKED_MESSAGE });
    svc.unblockUser(G, USER);
    expect((await svc.submit({ guildId: G, userId: USER, text: 'again', image: null })).ok).toBe(true);
  });

  it('enforces the cooldown', async () => {
    configure({ cooldownSeconds: 60 });
    expect((await svc.submit({ guildId: G, userId: USER, text: 'a', image: null })).ok).toBe(true);
    const r = await svc.submit({ guildId: G, userId: USER, text: 'b', image: null });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Slow down/);
  });

  it('rejects blocked words without keeping content', async () => {
    addBlockedWord(ctx.db, G, 'forbidden', false, MODERATOR);
    const r = await svc.submit({ guildId: G, userId: USER, text: 'this is forbidden', image: null });
    expect(r.ok).toBe(false);
    const c = getConfessionByNumber(ctx.db, G, 1)!;
    expect(c).toMatchObject({ status: 'rejected', content: null, authorEnc: null });
    expect(sent).toHaveLength(0);
  });

  it('queues for approval, then approves and posts', async () => {
    configure({ approvalRequired: true, modChannelId: MOD });
    const r = await svc.submit({ guildId: G, userId: USER, text: 'needs review', image: null });
    expect(r.message).toMatch(/submitted for review/);
    expect(sent[0]!.channel).toBe(MOD);
    const c = getConfessionByNumber(ctx.db, G, 1)!;
    expect(c.status).toBe('pending');
    const a = await svc.approve(G, c.id, MODERATOR);
    expect(a.ok).toBe(true);
    expect(sent[1]!.channel).toBe(CH);
    expect(getConfessionByNumber(ctx.db, G, 1)!.status).toBe('posted');
    expect(sent[0]!.edits[0].components).toEqual([]);
    expect((await svc.approve(G, c.id, MODERATOR)).ok).toBe(false); // already handled
  });

  it('rejecting from the queue clears content and author', async () => {
    configure({ approvalRequired: true, modChannelId: MOD });
    await svc.submit({ guildId: G, userId: USER, text: 'nope', image: null });
    const c = getConfessionByNumber(ctx.db, G, 1)!;
    expect((await svc.reject(G, c.id, MODERATOR)).ok).toBe(true);
    expect(getConfessionByNumber(ctx.db, G, 1)).toMatchObject({ status: 'rejected', content: null, authorEnc: null });
    expect((await svc.revealByNumber(G, 1, MODERATOR, 'web')).ok).toBe(false);
  });

  it('deletes a confession message and clears stored data', async () => {
    await svc.submit({ guildId: G, userId: USER, text: 'bye', image: null });
    const r = await svc.deleteConfession(G, 1, MODERATOR);
    expect(r.ok).toBe(true);
    expect(sent[0]!.deleted).toBe(true);
    expect(getConfessionByNumber(ctx.db, G, 1)).toMatchObject({ status: 'deleted', content: null, authorEnc: null });
    expect(svc.blockAuthor(G, 1, MODERATOR).ok).toBe(false);
  });

  it('refuses images when disabled and explains missing setup', async () => {
    const r = await svc.submit({ guildId: G, userId: USER, text: 'x', image: { kind: 'url', url: 'https://example.com/a.png' } });
    expect(r).toEqual({ ok: false, message: 'Images are not enabled in this server.' });
    configure({ confessionChannelId: null });
    expect((await svc.submit({ guildId: G, userId: USER, text: 'x', image: null })).message).toMatch(/aren't set up/);
  });
});
