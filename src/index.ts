import { createClient, wireBot } from './bot/client.js';
import { ConfessionService } from './bot/service.js';
import { loadConfig } from './config/index.js';
import type { AppContext } from './context.js';
import { deriveKeys } from './crypto/index.js';
import { openDatabase } from './db/index.js';
import { startJobs } from './jobs/index.js';
import { log, setLogLevel } from './util/logger.js';
import { startWeb } from './web/server.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  setLogLevel(config.logLevel);

  const db = openDatabase(config.databasePath);
  const ctx: AppContext = { config, db, keys: deriveKeys(config.masterKey), client: createClient() };
  const service = new ConfessionService(ctx);

  wireBot(ctx, service);
  const server = await startWeb(ctx, service);
  const stopJobs = startJobs(db);
  try {
    await ctx.client.login(config.discordToken);
  } catch (e) {
    log.error('could not log in to Discord. Check DISCORD_TOKEN.', e);
    process.exit(1);
  }

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info(`received ${signal}, shutting down`);
    stopJobs();
    server.close();
    void ctx.client.destroy().finally(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', e));
}

void main().catch((e) => {
  log.error('fatal startup error', e);
  process.exit(1);
});
