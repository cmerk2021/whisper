import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authorAad, authorHash, decrypt, deriveKeys, encrypt } from '../src/crypto/index.js';
import { parseKey } from '../src/config/index.js';

const keys = deriveKeys(randomBytes(32));

describe('crypto', () => {
  it('round-trips encrypt/decrypt', () => {
    const aad = authorAad('111111111111111111', 7);
    const ct = encrypt(keys.enc, '123456789012345678', aad);
    expect(ct).not.toContain('123456789012345678');
    expect(decrypt(keys.enc, ct, aad)).toBe('123456789012345678');
  });

  it('uses a fresh IV every time', () => {
    const aad = authorAad('1', 1);
    expect(encrypt(keys.enc, 'x', aad)).not.toBe(encrypt(keys.enc, 'x', aad));
  });

  it('fails when the AAD does not match (ciphertext moved to another row)', () => {
    const ct = encrypt(keys.enc, 'user', authorAad('111111111111111111', 1));
    expect(() => decrypt(keys.enc, ct, authorAad('111111111111111111', 2))).toThrow();
    expect(() => decrypt(keys.enc, ct, authorAad('222222222222222222', 1))).toThrow();
  });

  it('fails with the wrong key', () => {
    const aad = authorAad('1', 1);
    const ct = encrypt(keys.enc, 'user', aad);
    expect(() => decrypt(deriveKeys(randomBytes(32)).enc, ct, aad)).toThrow();
  });

  it('fails when the ciphertext is tampered with', () => {
    const aad = authorAad('1', 1);
    const ct = encrypt(keys.enc, 'user', aad);
    const buf = Buffer.from(ct.slice(3), 'base64');
    buf[buf.length - 1]! ^= 1;
    expect(() => decrypt(keys.enc, `v1.${buf.toString('base64')}`, aad)).toThrow();
  });

  it('derives independent sub-keys', () => {
    expect(keys.enc.equals(keys.hmac)).toBe(false);
    expect(keys.hmac.equals(keys.session)).toBe(false);
  });

  it('author hash is stable, keyed and per-guild', () => {
    const h = authorHash(keys.hmac, 'g1', 'u1');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(authorHash(keys.hmac, 'g1', 'u1')).toBe(h);
    expect(authorHash(keys.hmac, 'g2', 'u1')).not.toBe(h);
    expect(authorHash(deriveKeys(randomBytes(32)).hmac, 'g1', 'u1')).not.toBe(h);
  });

  it('parses hex and base64 keys and rejects bad lengths', () => {
    const k = randomBytes(32);
    expect(parseKey(k.toString('hex')).equals(k)).toBe(true);
    expect(parseKey(k.toString('base64')).equals(k)).toBe(true);
    expect(() => parseKey(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
