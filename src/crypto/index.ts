import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Crypto helpers.
 *
 * A single 32-byte master key (ENCRYPTION_KEY) is expanded with HKDF into
 * independent sub-keys, so the key used for encryption is never reused as an
 * HMAC key and vice versa.
 *
 *  - author IDs are encrypted with AES-256-GCM. The AAD binds the ciphertext
 *    to its guild + confession number, so a ciphertext copied onto a different
 *    row fails to decrypt.
 *  - block-list entries store HMAC-SHA256(guildId:userId). Without the key the
 *    hash cannot be linked to a user, and it differs per guild.
 */

const VERSION = 'v1';

export interface Keys {
  enc: Buffer;
  hmac: Buffer;
  session: Buffer;
}

export function deriveKeys(master: Buffer): Keys {
  if (master.length !== 32) throw new Error('master key must be 32 bytes');
  const d = (info: string) => Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), `whisper/${info}`, 32));
  return { enc: d('enc/v1'), hmac: d('author-hash/v1'), session: d('session/v1') };
}

export function encrypt(key: Buffer, plaintext: string, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}.${Buffer.concat([iv, tag, ct]).toString('base64')}`;
}

/** Throws if the key or AAD is wrong or the ciphertext was tampered with. */
export function decrypt(key: Buffer, payload: string, aad: string): string {
  const [ver, body] = payload.split('.', 2);
  if (ver !== VERSION || !body) throw new Error('unsupported ciphertext format');
  const buf = Buffer.from(body, 'base64');
  if (buf.length < 28) throw new Error('ciphertext too short');
  const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

export function authorAad(guildId: string, number: number): string {
  return `whisper:author:${guildId}:${number}`;
}

/** Stable, per-guild, keyed hash of a user. Used for blocks and rate limits. */
export function authorHash(key: Buffer, guildId: string, userId: string): string {
  return createHmac('sha256', key).update(`${guildId}:${userId}`).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hmac(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
