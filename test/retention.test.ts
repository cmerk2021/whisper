import { describe, expect, it } from 'vitest';
import { createConfession, getConfessionByNumber } from '../src/db/confessions.js';
import { updateGuildSettings, getGuild } from '../src/db/guilds.js';
import { openDatabase } from '../src/db/index.js';
import { addRateEvent, recentRateEvents } from '../src/db/moderation.js';
import { runMaintenance, runRetention } from '../src/jobs/index.js';

const DAY = 24 * 60 * 60 * 1000;

function setRetention(db: ReturnType<typeof openDatabase>, guildId: string, days: number | null) {
  const { id: _id, panelChannelId: _p, panelMessageId: _m, ...rest } = getGuild(db, guildId);
  updateGuildSettings(db, guildId, { ...rest, retentionDays: days });
}

describe('retention wipe job', () => {
  it('erases authors older than retention_days and keeps newer ones', () => {
    const db = openDatabase(':memory:');
    const now = Date.now();
    const mk = (g: string, age: number) =>
      createConfession(db, { guildId: g, status: 'posted', content: 'c', hasImage: false, encryptAuthor: () => 'v1.enc', now: now - age });
    mk('g1', 10 * DAY); // #1 old
    mk('g1', 1 * DAY); // #2 recent
    mk('g2', 100 * DAY); // g2 keeps forever
    setRetention(db, 'g1', 7);

    expect(runRetention(db, now)).toBe(1);
    const old = getConfessionByNumber(db, 'g1', 1)!;
    expect(old.authorEnc).toBeNull();
    expect(old.authorWipedAt).toBe(now);
    expect(old.content).toBe('c'); // public content is left alone
    expect(getConfessionByNumber(db, 'g1', 2)!.authorEnc).toBe('v1.enc');
    expect(getConfessionByNumber(db, 'g2', 1)!.authorEnc).toBe('v1.enc');

    expect(runRetention(db, now)).toBe(0); // idempotent
  });

  it('does nothing when retention is null (keep forever)', () => {
    const db = openDatabase(':memory:');
    createConfession(db, { guildId: 'g', status: 'posted', content: 'c', hasImage: false, encryptAuthor: () => 'v1.enc', now: 0 });
    setRetention(db, 'g', null);
    expect(runRetention(db)).toBe(0);
  });

  it('maintenance prunes rate events older than 24h', () => {
    const db = openDatabase(':memory:');
    const now = Date.now();
    addRateEvent(db, 'g', 'h', now - 2 * DAY);
    addRateEvent(db, 'g', 'h', now - 1000);
    runMaintenance(db, now);
    const left = db.prepare('SELECT COUNT(*) AS n FROM rate_events').get() as { n: number };
    expect(left.n).toBe(1);
    expect(recentRateEvents(db, 'g', 'h', now)).toHaveLength(1);
  });
});
