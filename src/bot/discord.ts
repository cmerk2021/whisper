import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type Client,
  type Guild,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { MemberAuthInfo } from '../util/authz.js';

/** Channel types we accept as a confession / mod channel. */
export const TEXT_CHANNEL_TYPES = [ChannelType.GuildText] as const;

export class UserFacingError extends Error {}

export function discordErrorMessage(e: unknown, what: string): string {
  if (e instanceof DiscordAPIError) {
    switch (e.code) {
      case RESTJSONErrorCodes.MissingPermissions:
        return `I'm missing permissions to ${what}. Check my role's permissions on that channel.`;
      case RESTJSONErrorCodes.MissingAccess:
        return `I can't access the channel needed to ${what}. Make sure I can view it.`;
      case RESTJSONErrorCodes.UnknownChannel:
        return `The channel needed to ${what} no longer exists. Pick a new one in the dashboard.`;
      case RESTJSONErrorCodes.UnknownMessage:
        return `The message needed to ${what} no longer exists.`;
      default:
        return `Discord returned an error while trying to ${what} (code ${e.code}).`;
    }
  }
  if (e instanceof UserFacingError) return e.message;
  return `Something went wrong while trying to ${what}.`;
}

export function isGone(e: unknown): boolean {
  return (
    e instanceof DiscordAPIError &&
    (e.code === RESTJSONErrorCodes.UnknownMessage ||
      e.code === RESTJSONErrorCodes.UnknownChannel ||
      e.code === RESTJSONErrorCodes.UnknownGuild)
  );
}

export async function getGuild(client: Client, guildId: string): Promise<Guild | null> {
  return client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
}

/** Resolve a configured channel as a text channel, or throw a friendly error. */
export async function getTextChannel(client: Client, guildId: string, channelId: string | null, label: string): Promise<TextChannel> {
  if (!channelId) throw new UserFacingError(`No ${label} channel is configured. Set one in the dashboard.`);
  const guild = await getGuild(client, guildId);
  if (!guild) throw new UserFacingError('I am not in that server anymore.');
  let ch;
  try {
    ch = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId));
  } catch (e) {
    if (isGone(e)) throw new UserFacingError(`The ${label} channel no longer exists. Pick a new one in the dashboard.`);
    throw new UserFacingError(discordErrorMessage(e, `open the ${label} channel`));
  }
  if (!ch || ch.type !== ChannelType.GuildText) {
    throw new UserFacingError(`The ${label} channel is missing or is not a text channel. Pick a new one in the dashboard.`);
  }
  return ch;
}

export function memberAuthInfo(member: GuildMember): MemberAuthInfo {
  return {
    isAdministrator: member.permissions.has(PermissionFlagsBits.Administrator) || member.guild.ownerId === member.id,
    roleIds: [...member.roles.cache.keys()],
  };
}

/** Fetch a member through the bot (REST, no privileged intent needed). */
export async function fetchMember(client: Client, guildId: string, userId: string): Promise<GuildMember | null> {
  const guild = await getGuild(client, guildId);
  if (!guild) return null;
  return guild.members.fetch({ user: userId, force: true }).catch(() => null);
}
