import { describe, expect, it } from 'vitest';
import { checkRateLimit, DAY_MS } from '../src/util/rateLimit.js';

const now = 1_700_000_000_000;

describe('rate limits', () => {
  it('allows the first submission', () => {
    expect(checkRateLimit([], now, { cooldownSeconds: 60, dailyCap: 10 })).toEqual({ ok: true });
  });

  it('enforces the cooldown', () => {
    const r = checkRateLimit([now - 30_000], now, { cooldownSeconds: 60, dailyCap: 10 });
    expect(r).toEqual({ ok: false, reason: 'cooldown', retryAfterMs: 30_000 });
    expect(checkRateLimit([now - 60_000], now, { cooldownSeconds: 60, dailyCap: 10 }).ok).toBe(true);
  });

  it('cooldown 0 disables it', () => {
    expect(checkRateLimit([now - 1], now, { cooldownSeconds: 0, dailyCap: 0 }).ok).toBe(true);
  });

  it('enforces the daily cap over a rolling 24h window', () => {
    const ts = [now - 20 * 3600_000, now - 10 * 3600_000, now - 3600_000];
    const r = checkRateLimit(ts, now, { cooldownSeconds: 0, dailyCap: 3 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('daily_cap');
      // Frees up when the oldest counted one (20h ago) ages out: 4h from now.
      expect(r.retryAfterMs).toBe(4 * 3600_000);
    }
    expect(checkRateLimit(ts, now, { cooldownSeconds: 0, dailyCap: 4 }).ok).toBe(true);
  });

  it('ignores events older than 24h', () => {
    const ts = [now - DAY_MS - 1, now - DAY_MS - 2, now - 3600_000];
    expect(checkRateLimit(ts, now, { cooldownSeconds: 0, dailyCap: 2 }).ok).toBe(true);
  });

  it('daily cap 0 means unlimited', () => {
    const ts = Array.from({ length: 500 }, (_, i) => now - (i + 1) * 60_000);
    expect(checkRateLimit(ts, now, { cooldownSeconds: 0, dailyCap: 0 }).ok).toBe(true);
  });

  it('reports cooldown before the cap', () => {
    const r = checkRateLimit([now - 1000], now, { cooldownSeconds: 60, dailyCap: 1 });
    expect(!r.ok && r.reason).toBe('cooldown');
  });
});
