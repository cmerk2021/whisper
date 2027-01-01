/**
 * Submission rate limits: a per-user cooldown between confessions and a cap
 * on confessions per rolling 24-hour window. Pure so it can be unit-tested.
 */
export interface RateSettings {
  cooldownSeconds: number; // 0 = off
  dailyCap: number; // 0 = unlimited
}

export type RateResult =
  | { ok: true }
  | { ok: false; reason: 'cooldown' | 'daily_cap'; retryAfterMs: number };

export const DAY_MS = 24 * 60 * 60 * 1000;

/** `timestamps` are previous submissions (ms since epoch) by this user in this guild. */
export function checkRateLimit(timestamps: number[], now: number, s: RateSettings): RateResult {
  const recent = timestamps.filter((t) => t > now - DAY_MS && t <= now).sort((a, b) => a - b);

  if (s.cooldownSeconds > 0 && recent.length > 0) {
    const last = recent[recent.length - 1]!;
    const until = last + s.cooldownSeconds * 1000;
    if (until > now) return { ok: false, reason: 'cooldown', retryAfterMs: until - now };
  }

  if (s.dailyCap > 0 && recent.length >= s.dailyCap) {
    // The window frees up when the oldest submission that counts toward the cap ages out.
    const oldestCounted = recent[recent.length - s.dailyCap]!;
    return { ok: false, reason: 'daily_cap', retryAfterMs: oldestCounted + DAY_MS - now };
  }

  return { ok: true };
}

export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}h ${rm}m` : `${h} hour${h === 1 ? '' : 's'}`;
}
