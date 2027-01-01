import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type MessageContextMenuCommandInteraction,
  type ModalSubmitInteraction,
  type RepliableInteraction,
} from 'discord.js';
import { randomBytes } from 'node:crypto';
import type { AppContext } from '../context.js';
import { getConfessionByMessage } from '../db/confessions.js';
import { getGuild as getGuildSettings } from '../db/guilds.js';
import { DENIED_MESSAGE, isAuthorized } from '../util/authz.js';
import { log } from '../util/logger.js';
import { REVEAL_CONTEXT_MENU } from './commands.js';
import { CUSTOM_IDS, MAX_CONFESSION_LENGTH, type ConfessionService, type ImageSource, type Result } from './service.js';

const EPHEMERAL = MessageFlags.Ephemeral;
const NO_MENTIONS = { parse: [] as [] };

/**
 * When /confess is used with an attachment but no text we open a modal and
 * keep the attachment reference here until the modal is submitted.
 */
const STASH_TTL_MS = 15 * 60 * 1000;
const attachmentStash = new Map<string, { userId: string; guildId: string; image: ImageSource; expires: number }>();
function stashAttachment(userId: string, guildId: string, image: ImageSource): string {
  const now = Date.now();
  for (const [k, v] of attachmentStash) if (v.expires < now) attachmentStash.delete(k);
  const nonce = randomBytes(9).toString('base64url');
  attachmentStash.set(nonce, { userId, guildId, image, expires: now + STASH_TTL_MS });
  return nonce;
}

/** Authorization check from interaction data. Runs on every mod action. */
function authorized(ctx: AppContext, i: RepliableInteraction): boolean {
  if (!i.inGuild() || !i.guildId) return false;
  const settings = getGuildSettings(ctx.db, i.guildId);
  const isAdministrator = i.memberPermissions?.has('Administrator') ?? false;
  const member = i.member;
  const roleIds = member ? (Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()]) : [];
  return isAuthorized({ isAdministrator, roleIds }, settings.allowedRoleIds);
}

async function reply(i: RepliableInteraction, r: Result | string): Promise<void> {
  const content = typeof r === 'string' ? r : r.message;
  if (i.deferred || i.replied) await i.editReply({ content, allowedMentions: NO_MENTIONS });
  else await i.reply({ content, flags: EPHEMERAL, allowedMentions: NO_MENTIONS });
}

function buildConfessModal(imagesEnabled: boolean, nonce: string | null, requireText: boolean): ModalBuilder {
  const modal = new ModalBuilder().setCustomId(nonce ? `${CUSTOM_IDS.modal}:${nonce}` : CUSTOM_IDS.modal).setTitle('Anonymous confession');
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('text')
        .setLabel('Your confession')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(MAX_CONFESSION_LENGTH)
        .setRequired(requireText),
    ),
  );
  if (imagesEnabled && !nonce) {
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('image_url')
          .setLabel('Image URL (optional, https only)')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(1000)
          .setRequired(false),
      ),
    );
  }
  return modal;
}

export function createInteractionHandler(ctx: AppContext, service: ConfessionService) {
  async function handleConfessCommand(i: ChatInputCommandInteraction<'cached' | 'raw'>) {
    const text = i.options.getString('message') ?? '';
    const att = i.options.getAttachment('image');
    const image: ImageSource | null = att ? { kind: 'attachment', url: att.url, size: att.size } : null;
    if (!text.trim()) {
      const settings = getGuildSettings(ctx.db, i.guildId);
      const nonce = image ? stashAttachment(i.user.id, i.guildId, image) : null;
      await i.showModal(buildConfessModal(settings.imagesEnabled, nonce, !image));
      return;
    }
    await i.deferReply({ flags: EPHEMERAL });
    await reply(i, await service.submit({ guildId: i.guildId, userId: i.user.id, text, image }));
  }

  async function handleModal(i: ModalSubmitInteraction<'cached' | 'raw'>) {
    const nonce = i.customId.slice(CUSTOM_IDS.modal.length + 1);
    let image: ImageSource | null = null;
    if (nonce) {
      const s = attachmentStash.get(nonce);
      attachmentStash.delete(nonce);
      if (!s || s.userId !== i.user.id || s.guildId !== i.guildId || s.expires < Date.now()) {
        await reply(i, 'That form expired. Please run /confess again.');
        return;
      }
      image = s.image;
    }
    const text = i.fields.getTextInputValue('text') ?? '';
    let url = '';
    try {
      url = i.fields.getTextInputValue('image_url')?.trim() ?? '';
    } catch {
      /* field not present */
    }
    if (url) image = { kind: 'url', url };
    await i.deferReply({ flags: EPHEMERAL });
    await reply(i, await service.submit({ guildId: i.guildId, userId: i.user.id, text, image }));
  }

  async function handleModCommand(i: ChatInputCommandInteraction<'cached' | 'raw'>) {
    if (!authorized(ctx, i)) return reply(i, DENIED_MESSAGE);
    const g = i.guildId;
    const mod = i.user.id;
    switch (i.commandName) {
      case 'getconfession': {
        await i.deferReply({ flags: EPHEMERAL });
        return reply(i, await service.revealByNumber(g, i.options.getInteger('id', true), mod, 'command'));
      }
      case 'blockauthor':
        return reply(i, service.blockAuthor(g, i.options.getInteger('id', true), mod));
      case 'unblockauthor':
        return reply(i, service.unblockAuthor(g, i.options.getInteger('id', true)));
      case 'block':
        return reply(i, service.blockUser(g, i.options.getUser('user', true).id, mod));
      case 'unblock':
        return reply(i, service.unblockUser(g, i.options.getUser('user', true).id));
      case 'deleteconfession': {
        await i.deferReply({ flags: EPHEMERAL });
        return reply(i, await service.deleteConfession(g, i.options.getInteger('id', true), mod));
      }
    }
  }

  async function handleRevealMenu(i: MessageContextMenuCommandInteraction<'cached' | 'raw'>) {
    if (!authorized(ctx, i)) return reply(i, DENIED_MESSAGE);
    const conf = getConfessionByMessage(ctx.db, i.guildId, i.targetId);
    if (!conf) return reply(i, 'That message is not a confession.');
    await i.deferReply({ flags: EPHEMERAL });
    return reply(i, await service.reveal(conf, i.user.id, 'context_menu'));
  }

  async function handleButton(i: ButtonInteraction<'cached' | 'raw'>) {
    if (i.customId === CUSTOM_IDS.confess) {
      const settings = getGuildSettings(ctx.db, i.guildId);
      await i.showModal(buildConfessModal(settings.imagesEnabled, null, true));
      return;
    }
    const approve = i.customId.startsWith(CUSTOM_IDS.approve);
    const reject = i.customId.startsWith(CUSTOM_IDS.reject);
    if (!approve && !reject) return;
    if (!authorized(ctx, i)) return reply(i, DENIED_MESSAGE);
    const id = Number(i.customId.slice((approve ? CUSTOM_IDS.approve : CUSTOM_IDS.reject).length));
    if (!Number.isInteger(id)) return;
    await i.deferReply({ flags: EPHEMERAL });
    return reply(i, approve ? await service.approve(i.guildId, id, i.user.id) : await service.reject(i.guildId, id, i.user.id));
  }

  return async function onInteraction(i: Interaction): Promise<void> {
    try {
      if (!i.inGuild()) {
        if (i.isRepliable()) await i.reply({ content: 'Whisper only works inside servers.', flags: EPHEMERAL });
        return;
      }
      if (i.isChatInputCommand()) {
        if (i.commandName === 'confess') await handleConfessCommand(i);
        else await handleModCommand(i);
      } else if (i.isMessageContextMenuCommand() && i.commandName === REVEAL_CONTEXT_MENU) {
        await handleRevealMenu(i);
      } else if (i.isModalSubmit() && i.customId.startsWith(CUSTOM_IDS.modal)) {
        await handleModal(i);
      } else if (i.isButton() && i.customId.startsWith('whisper:')) {
        await handleButton(i);
      }
    } catch (e) {
      log.error('interaction failed', e);
      if (i.isRepliable()) await reply(i, 'Something went wrong. Please try again.').catch(() => undefined);
    }
  };
}
