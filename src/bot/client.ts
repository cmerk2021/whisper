import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import type { AppContext } from '../context.js';
import { ensureGuild } from '../db/guilds.js';
import { log } from '../util/logger.js';
import { commandDefinitions } from './commands.js';
import { createInteractionHandler } from './handlers.js';
import type { ConfessionService } from './service.js';

export function createClient(): Client {
  // Only the Guilds intent: no message content, no members list, no presences.
  return new Client({ intents: [GatewayIntentBits.Guilds], partials: [Partials.Channel] });
}

export function wireBot(ctx: AppContext, service: ConfessionService): void {
  const { client, db } = ctx;

  client.once(Events.ClientReady, async (c) => {
    log.info(`logged in as ${c.user.tag}`, { guilds: c.guilds.cache.size });
    for (const id of c.guilds.cache.keys()) ensureGuild(db, id);
    try {
      // Bulk overwrite is idempotent: re-running it with the same definitions changes nothing.
      await c.application.commands.set(commandDefinitions());
      log.info('global commands registered');
    } catch (e) {
      log.error('failed to register commands', e);
    }
  });

  client.on(Events.GuildCreate, (g) => {
    ensureGuild(db, g.id);
    log.info('joined guild', { guild: g.id });
  });

  // Data is intentionally kept when the bot leaves, so re-inviting restores everything.
  client.on(Events.GuildDelete, (g) => log.info('left guild (data kept)', { guild: g.id }));

  client.on(Events.InteractionCreate, createInteractionHandler(ctx, service));
  client.on(Events.Error, (e) => log.error('discord client error', e));
}
