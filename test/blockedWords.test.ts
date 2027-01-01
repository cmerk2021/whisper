import { describe, expect, it } from 'vitest';
import { compileMatcher, regexSafetyError, validateEntry } from '../src/util/blockedWords.js';

describe('blocked words matcher', () => {
  it('matches plain words case-insensitively as whole words', () => {
    const m = compileMatcher([{ pattern: 'Secret', isRegex: false }]);
    expect(m.match('this is a SECRET!')).toBe('Secret');
    expect(m.match('secretly not')).toBeNull();
    expect(m.match('nothing here')).toBeNull();
  });

  it('handles phrases and regex metacharacters in plain entries literally', () => {
    const m = compileMatcher([{ pattern: 'a.b (c)', isRegex: false }]);
    expect(m.match('x a.b (c) y')).toBe('a.b (c)');
    expect(m.match('aXb (c)')).toBeNull();
  });

  it('normalizes fullwidth and zero-width evasion', () => {
    const m = compileMatcher([{ pattern: 'bad', isRegex: false }]);
    expect(m.match('ｂａｄ')).toBe('bad');
    expect(m.match('b\u200Bad')).toBe('bad');
  });

  it('matches regex entries', () => {
    const m = compileMatcher([{ pattern: 'fo+bar', isRegex: true }]);
    expect(m.match('xx FOOOBAR yy')).toBe('fo+bar');
  });

  it('skips invalid entries instead of throwing', () => {
    const m = compileMatcher([{ pattern: '(a+)+$', isRegex: true }, { pattern: 'ok', isRegex: false }]);
    expect(m.match('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!')).toBeNull();
    expect(m.match('ok')).toBe('ok');
  });
});

describe('regex safety guard', () => {
  it.each(['(a+)+', '(a*)*b', '(a|aa)+', '(?:x+y?)*', '((ab)*)+', '(\\w+\\s?)*$', '(a+){2,}'])('rejects ReDoS-prone %s', (p) => {
    expect(regexSafetyError(p)).not.toBeNull();
    expect(validateEntry(p, true).ok).toBe(false);
  });

  it.each(['foo', 'fo+bar', '\\bcat(s)?\\b', '[a-z]+@[a-z]+', '(ab)+', '(?:foo|bar)', '\\d{3}-\\d{4}'])('accepts safe %s', (p) => {
    expect(regexSafetyError(p)).toBeNull();
    expect(validateEntry(p, true).ok).toBe(true);
  });

  it('rejects backreferences, lookarounds, overly long and syntactically invalid patterns', () => {
    expect(validateEntry('(a)\\1', true).ok).toBe(false);
    expect(validateEntry('foo(?=bar)', true).ok).toBe(false);
    expect(validateEntry('a'.repeat(201), true).ok).toBe(false);
    expect(validateEntry('[unclosed', true).ok).toBe(false);
    expect(validateEntry('(a', true).ok).toBe(false);
  });

  it('caps the number of quantifiers', () => {
    expect(regexSafetyError('a+'.repeat(11))).toMatch(/quantifiers/);
  });

  it('validates plain entries', () => {
    expect(validateEntry('  ', false).ok).toBe(false);
    expect(validateEntry('x'.repeat(101), false).ok).toBe(false);
    expect(validateEntry('(a+)+', false).ok).toBe(true); // literal text, no regex risk
  });

  it('accepted patterns run quickly on adversarial input', () => {
    const m = compileMatcher([{ pattern: '[a-z]+@[a-z]+\\.com', isRegex: true }]);
    const start = performance.now();
    m.match('a'.repeat(4000) + '!');
    expect(performance.now() - start).toBeLessThan(200);
  });
});
