import {
  ApplicationCommandType,
  ApplicationIntegrationType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  SlashCommandBuilder,
  type RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import { MAX_CONFESSION_LENGTH } from './service.js';

export const REVEAL_CONTEXT_MENU = 'Reveal Confessor';

const guildOnly = <T extends { setContexts(...c: InteractionContextType[]): T; setIntegrationTypes(...t: ApplicationIntegrationType[]): T }>(b: T) =>
  b.setContexts(InteractionContextType.Guild).setIntegrationTypes(ApplicationIntegrationType.GuildInstall);

const idOption = (b: SlashCommandBuilder, what: string) =>
  b.addIntegerOption((o) => o.setName('id').setDescription(`Confession number ${what}`).setRequired(true).setMinValue(1));

/**
 * All commands. Mod commands deliberately have no default_member_permissions:
 * they are visible to everyone and authorization is enforced in code.
 */
export function commandDefinitions(): RESTPostAPIApplicationCommandsJSONBody[] {
  return [
    guildOnly(
      new SlashCommandBuilder()
        .setName('confess')
        .setDescription('Submit an anonymous confession')
        .addStringOption((o) => o.setName('message').setDescription('Your confession (leave empty to open a form)').setMaxLength(MAX_CONFESSION_LENGTH))
        .addAttachmentOption((o) => o.setName('image').setDescription('Optional image (if this server allows images)')),
    ).toJSON(),
    guildOnly(idOption(new SlashCommandBuilder().setName('getconfession').setDescription('Moderators: reveal who submitted a confession'), 'to reveal')).toJSON(),
    guildOnly(idOption(new SlashCommandBuilder().setName('blockauthor').setDescription("Moderators: block a confession's author without revealing them"), 'whose author to block')).toJSON(),
    guildOnly(idOption(new SlashCommandBuilder().setName('unblockauthor').setDescription("Moderators: unblock a confession's author"), 'whose author to unblock')).toJSON(),
    guildOnly(
      new SlashCommandBuilder()
        .setName('block')
        .setDescription('Moderators: stop a user from submitting confessions')
        .addUserOption((o) => o.setName('user').setDescription('User to block').setRequired(true)),
    ).toJSON(),
    guildOnly(
      new SlashCommandBuilder()
        .setName('unblock')
        .setDescription('Moderators: allow a blocked user to confess again')
        .addUserOption((o) => o.setName('user').setDescription('User to unblock').setRequired(true)),
    ).toJSON(),
    guildOnly(idOption(new SlashCommandBuilder().setName('deleteconfession').setDescription('Moderators: delete a confession and its thread'), 'to delete')).toJSON(),
    guildOnly(new ContextMenuCommandBuilder().setName(REVEAL_CONTEXT_MENU).setType(ApplicationCommandType.Message)).toJSON(),
  ];
}
