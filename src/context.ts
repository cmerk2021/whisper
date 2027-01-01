import type { Client } from 'discord.js';
import type { AppConfig } from './config/index.js';
import type { Keys } from './crypto/index.js';
import type { DB } from './db/index.js';

/** Shared dependencies, created once in index.ts and passed to bot, web and jobs. */
export interface AppContext {
  config: AppConfig;
  db: DB;
  keys: Keys;
  client: Client;
}
