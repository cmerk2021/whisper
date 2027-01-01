import type { Session } from '../../db/sessions.js';

/** What every guild view needs to know about the request. */
export interface ViewCtx {
  guildId: string;
  session: Session | null;
  /** Administrator or moderator role: may reveal, block, approve, reject, delete. */
  authorized: boolean;
}

/** Build a query string, skipping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}
