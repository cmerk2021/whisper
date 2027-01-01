import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Environment configuration. Everything is validated at startup so a
 * misconfigured deployment fails fast with a readable message.
 */
const required = (hint: string) => z.string({ error: `is required (${hint})` }).min(1, `is required (${hint})`);

const EnvSchema = z.object({
  DISCORD_TOKEN: required('bot token from the Discord developer portal'),
  DISCORD_CLIENT_ID: required('application ID from the Discord developer portal').regex(/^\d{17,20}$/, 'must be a Discord application ID'),
  DISCORD_CLIENT_SECRET: required('OAuth2 client secret from the Discord developer portal'),
  PUBLIC_URL: required('e.g. https://whisper.example.com')
    .url('must be a full URL, e.g. https://whisper.example.com')
    .transform((u) => u.replace(/\/+$/, '')),
  ENCRYPTION_KEY: z.string().optional(),
  ENCRYPTION_KEY_FILE: z.string().optional(),
  DATABASE_PATH: z.string().default('/data/whisper.db'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  TRUST_PROXY: z.string().default('false'),
  SOURCE_URL: z.string().url().default('https://github.com/cmerk2021/whisper'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export interface AppConfig {
  discordToken: string;
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  secureCookies: boolean;
  masterKey: Buffer;
  databasePath: string;
  port: number;
  host: string;
  trustProxy: boolean | number | string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  sourceUrl: string;
}

/** Parse a 32-byte key given as 64 hex chars or base64/base64url. */
export function parseKey(raw: string): Buffer {
  const v = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, 'hex');
  const b = Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (b.length === 32) return b;
  throw new Error(
    'ENCRYPTION_KEY must be exactly 32 bytes, encoded as 64 hex characters or base64. ' +
      'Generate one with: openssl rand -base64 32',
  );
}

function parseTrustProxy(v: string): boolean | number | string {
  if (v === 'true') return true;
  if (v === 'false' || v === '') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  const e = parsed.data;
  let keyRaw = e.ENCRYPTION_KEY;
  if (!keyRaw && e.ENCRYPTION_KEY_FILE) keyRaw = readFileSync(e.ENCRYPTION_KEY_FILE, 'utf8');
  if (!keyRaw) throw new Error('Invalid configuration:\n  - ENCRYPTION_KEY (or ENCRYPTION_KEY_FILE) is required');

  return {
    discordToken: e.DISCORD_TOKEN,
    clientId: e.DISCORD_CLIENT_ID,
    clientSecret: e.DISCORD_CLIENT_SECRET,
    publicUrl: e.PUBLIC_URL,
    secureCookies: e.PUBLIC_URL.startsWith('https://'),
    masterKey: parseKey(keyRaw),
    databasePath: e.DATABASE_PATH,
    port: e.PORT,
    host: e.HOST,
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    logLevel: e.LOG_LEVEL,
    sourceUrl: e.SOURCE_URL,
  };
}
