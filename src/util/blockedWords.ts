/**
 * Blocked-words matching.
 *
 * Plain entries match case-insensitively as whole words (Unicode aware).
 * Regex entries are user-supplied, so they pass a safety guard first: JS has
 * no regex timeout, and a catastrophic-backtracking pattern would block the
 * whole process. The guard rejects the classic ReDoS shapes (quantified groups
 * that themselves contain quantifiers or alternation, backreferences) and caps
 * pattern length and quantifier count. Input length is bounded by Discord
 * (4000 chars) and truncated here as well.
 */

export const MAX_PATTERN_LENGTH = 200;
export const MAX_PLAIN_LENGTH = 100;
export const MAX_QUANTIFIERS = 10;
export const MAX_INPUT_LENGTH = 4000;

export interface WordEntry {
  pattern: string;
  isRegex: boolean;
}

export type ValidationResult = { ok: true } | { ok: false; error: string };

/** Normalize text before matching so trivial tricks (fullwidth letters, zero-width chars) don't evade filters. */
export function normalizeText(text: string): string {
  return text
    .slice(0, MAX_INPUT_LENGTH)
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u2060-\u2064\uFEFF\u00AD]/g, '');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Static ReDoS guard. Returns an error message, or null when the pattern is
 * considered safe.
 */
export function regexSafetyError(pattern: string): string | null {
  if (pattern.length === 0) return 'Pattern is empty.';
  if (pattern.length > MAX_PATTERN_LENGTH) return `Pattern is longer than ${MAX_PATTERN_LENGTH} characters.`;
  if (/\\[1-9]|\\k</.test(pattern)) return 'Backreferences are not allowed.';
  if (/\(\?<?[=!]/.test(pattern)) return 'Lookahead and lookbehind are not allowed.';

  interface Frame {
    hasQuantifier: boolean;
    hasAlternation: boolean;
  }
  const stack: Frame[] = [{ hasQuantifier: false, hasAlternation: false }];
  let quantifiers = 0;
  let i = 0;
  // Whether the token immediately before position i was a group that is "dangerous" to quantify.
  let lastGroup: Frame | null = null;

  const readQuantifier = (pos: number): { len: number; unbounded: boolean } | null => {
    const c = pattern[pos];
    if (c === '*' || c === '+') return { len: 1 + (pattern[pos + 1] === '?' ? 1 : 0), unbounded: true };
    if (c === '?') return { len: 1 + (pattern[pos + 1] === '?' ? 1 : 0), unbounded: false };
    if (c === '{') {
      const m = /^\{(\d+)(,(\d*))?\}\??/.exec(pattern.slice(pos));
      if (m) {
        const max = m[2] === undefined ? Number(m[1]) : m[3] === '' ? Infinity : Number(m[3]);
        return { len: m[0].length, unbounded: max > 1 };
      }
    }
    return null;
  };

  while (i < pattern.length) {
    const c = pattern[i]!;
    const top = stack[stack.length - 1]!;

    if (c === '\\') {
      i += 2;
      lastGroup = null;
    } else if (c === '[') {
      // Skip the character class.
      i++;
      if (pattern[i] === '^') i++;
      if (pattern[i] === ']') i++;
      while (i < pattern.length && pattern[i] !== ']') i += pattern[i] === '\\' ? 2 : 1;
      i++;
      lastGroup = null;
    } else if (c === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      i++;
      if (pattern[i] === '?') {
        // (?: or (?<name>
        const m = /^\?(:|<[A-Za-z_][A-Za-z0-9_]*>)/.exec(pattern.slice(i));
        if (!m) return 'Unsupported group syntax.';
        i += m[0].length;
      }
      lastGroup = null;
      continue;
    } else if (c === ')') {
      if (stack.length === 1) return 'Unbalanced parenthesis.';
      const closed = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      if (closed.hasQuantifier) parent.hasQuantifier = true;
      lastGroup = closed;
      i++;
      continue;
    } else if (c === '|') {
      top.hasAlternation = true;
      i++;
      lastGroup = null;
      continue;
    } else {
      const q = readQuantifier(i);
      if (q) {
        quantifiers++;
        if (lastGroup && q.unbounded && (lastGroup.hasQuantifier || lastGroup.hasAlternation)) {
          return 'Nested quantifiers such as (a+)+ or (a|b)* can hang the bot and are not allowed.';
        }
        top.hasQuantifier = true;
        i += q.len;
        lastGroup = null;
        continue;
      }
      i++;
      lastGroup = null;
    }
  }
  if (stack.length !== 1) return 'Unbalanced parenthesis.';
  if (quantifiers > MAX_QUANTIFIERS) return `Too many quantifiers (max ${MAX_QUANTIFIERS}).`;
  return null;
}

export function validateEntry(pattern: string, isRegex: boolean): ValidationResult {
  if (!isRegex) {
    const t = pattern.trim();
    if (!t) return { ok: false, error: 'Word is empty.' };
    if (t.length > MAX_PLAIN_LENGTH) return { ok: false, error: `Words are limited to ${MAX_PLAIN_LENGTH} characters.` };
    return { ok: true };
  }
  const safety = regexSafetyError(pattern);
  if (safety) return { ok: false, error: safety };
  try {
    new RegExp(pattern, 'iu');
  } catch (e) {
    return { ok: false, error: `Invalid regular expression: ${(e as Error).message}` };
  }
  return { ok: true };
}

function compileEntry(e: WordEntry): RegExp | null {
  if (!validateEntry(e.pattern, e.isRegex).ok) return null;
  if (e.isRegex) return new RegExp(e.pattern, 'iu');
  const word = escapeRegex(normalizeText(e.pattern.trim()));
  return new RegExp(`(?<![\\p{L}\\p{N}_])${word}(?![\\p{L}\\p{N}_])`, 'iu');
}

export interface Matcher {
  /** Returns the first matching entry's pattern, or null. */
  match(text: string): string | null;
}

export function compileMatcher(entries: WordEntry[]): Matcher {
  const compiled = entries
    .map((e) => ({ e, re: compileEntry(e) }))
    .filter((x): x is { e: WordEntry; re: RegExp } => x.re !== null);
  return {
    match(text: string): string | null {
      const t = normalizeText(text);
      for (const { e, re } of compiled) if (re.test(t)) return e.pattern;
      return null;
    },
  };
}
