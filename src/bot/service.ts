import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type Message,
  type ThreadAutoArchiveDuration,
} from 'discord.js';
import type { AppContext } from '../context.js';
import { authorAad, authorHash, decrypt, encrypt } from '../crypto/index.js';
import {
  createConfession,
  getConfessionById,
  getConfessionByNumber,
  markDeleted,
  markPosted,
  markRejected,
  setModMessage,
  type Confession,
} from '../db/confessions.js';
import { getGuild as getGuildSettings, setPanel, type GuildSettings } from '../db/guilds.js';
import {
  addAudit,
  addBlock,
  addRateEvent,
  isBlocked,
  listBlockedWords,
  recentRateEvents,
  removeBlock,
  type RevealMethod,
} from '../db/moderation.js';
import { compileMatcher } from '../util/blockedWords.js';
import { ImageError, MAX_IMAGE_BYTES, sanitizeImage, type ProcessedImage } from '../util/image.js';
import { log } from '../util/logger.js';
import { checkRateLimit, formatDuration } from '../util/rateLimit.js';
import { FetchError, safeFetch } from '../util/ssrf.js';
import { discordErrorMessage, getTextChannel, isGone, UserFacingError } from './discord.js';

export const BLOCKED_MESSAGE = 'You are not able to submit confessions in this server.';
export const MAX_CONFESSION_LENGTH = 4000;

export type Result = { ok: true; message: string } | { ok: false; message: string };
const ok = (message: string): Result => ({ ok: true, message });
const fail = (message: string): Result => ({ ok: false, message });

export type ImageSource =
  | { kind: 'attachment'; url: string; size: number }
  | { kind: 'url'; url: string };

export const CUSTOM_IDS = {
  confess: 'whisper:confess',
  modal: 'whisper:modal',
  approve: 'whisper:approve:',
  reject: 'whisper:reject:',
} as const;

function parseColor(hex: string): number {
  const n = parseInt(hex.replace('#', ''), 16);
  return Number.isFinite(n) ? n : 0x5865f2;
}

export function renderTitle(template: string, number: number): string {
  return template.replaceAll('{number}', String(number)).slice(0, 256);
}

/** Serializes approve/reject/delete on a single confession within this process. */
const inFlight = new Set<number>();
async function withLock<T>(id: number, fn: () => Promise<T>, busy: T): Promise<T> {
  if (inFlight.has(id)) return busy;
  inFlight.add(id);
  try {
    return await fn();
  } finally {
    inFlight.delete(id);
  }
}

export class ConfessionService {
  constructor(private readonly ctx: AppContext) {}

  private hashFor(guildId: string, userId: string): string {
    return authorHash(this.ctx.keys.hmac, guildId, userId);
  }

  // ------------------------------------------------------------------ submit

  async submit(input: { guildId: string; userId: string; text: string; image: ImageSource | null }): Promise<Result> {
    const { db } = this.ctx;
    const settings = getGuildSettings(db, input.guildId);
    if (!settings.confessionChannelId) return fail("Confessions aren't set up in this server yet. Ask an admin to pick a confession channel.");

    const hash = this.hashFor(input.guildId, input.userId);
    if (isBlocked(db, input.guildId, hash)) return fail(BLOCKED_MESSAGE);

    const text = input.text.trim();
    if (!text && !input.image) return fail('Your confession is empty.');
    if (text.length > MAX_CONFESSION_LENGTH) return fail(`Confessions are limited to ${MAX_CONFESSION_LENGTH} characters.`);

    const now = Date.now();
    const rate = checkRateLimit(recentRateEvents(db, input.guildId, hash, now), now, settings);
    if (!rate.ok) {
      return fail(
        rate.reason === 'cooldown'
          ? `Slow down! You can confess again in ${formatDuration(rate.retryAfterMs)}.`
          : `You've reached this server's daily confession limit. Try again in ${formatDuration(rate.retryAfterMs)}.`,
      );
    }

    let image: ProcessedImage | null = null;
    if (input.image) {
      if (!settings.imagesEnabled) return fail('Images are not enabled in this server.');
      try {
        image = await this.loadImage(input.image);
      } catch (e) {
        if (e instanceof ImageError || e instanceof FetchError) return fail(e.userMessage);
        log.warn('image processing failed', e);
        return fail('That image could not be processed.');
      }
    }

    const matched = text ? compileMatcher(listBlockedWords(db, input.guildId)).match(text) : null;
    const encryptAuthor = (n: number) => encrypt(this.ctx.keys.enc, input.userId, authorAad(input.guildId, n));
    const recordRate = () => addRateEvent(db, input.guildId, hash, now);

    if (matched && settings.filterAction === 'reject') {
      // Keep the row only for numbering: no content, no author.
      createConfession(db, { guildId: input.guildId, status: 'rejected', content: null, hasImage: false, encryptAuthor: null, alsoInTx: recordRate, now });
      return fail("Your confession contains words that aren't allowed in this server, so it was not posted.");
    }

    const needsReview = settings.approvalRequired || !!matched;
    if (needsReview && !settings.modChannelId) {
      return fail("This server requires confessions to be reviewed, but no moderator channel is set up. Ask an admin to pick one.");
    }

    const conf = createConfession(db, {
      guildId: input.guildId,
      status: 'pending',
      content: text || null,
      hasImage: !!image,
      flagged: !!matched,
      encryptAuthor,
      alsoInTx: recordRate,
      now,
    });

    if (needsReview) {
      try {
        await this.postToModQueue(conf, settings, image);
        return ok(`Your confession was submitted for review. It will appear as #${conf.number} if approved.`);
      } catch (e) {
        markRejected(db, conf.id, null);
        log.warn('posting to mod queue failed', { guild: input.guildId, err: String(e) });
        return fail(`Sorry, your confession could not be submitted: ${discordErrorMessage(e, 'send to the review channel')}`);
      }
    }

    try {
      await this.publish(conf, settings, image, null);
      return ok(`Your confession was posted as #${conf.number}.`);
    } catch (e) {
      markRejected(db, conf.id, null);
      log.warn('publishing confession failed', { guild: input.guildId, err: String(e) });
      return fail(`Sorry, your confession could not be posted: ${discordErrorMessage(e, 'post in the confession channel')}`);
    }
  }

  private async loadImage(src: ImageSource): Promise<ProcessedImage> {
    if (src.kind === 'attachment' && src.size > MAX_IMAGE_BYTES) throw new ImageError('Images must be 8 MB or smaller.');
    const buf = await safeFetch(src.url, { maxBytes: MAX_IMAGE_BYTES, timeoutMs: 10_000, maxRedirects: 3 });
    return sanitizeImage(buf);
  }

  // ----------------------------------------------------------------- posting

  buildConfessionEmbed(conf: Confession, s: GuildSettings, image: ProcessedImage | null): EmbedBuilder {
    const e = new EmbedBuilder().setTitle(renderTitle(s.embedTitleTemplate, conf.number)).setColor(parseColor(s.embedColor));
    if (conf.content) e.setDescription(conf.content);
    if (s.embedFooter) e.setFooter({ text: s.embedFooter.slice(0, 2048) });
    if (image) e.setImage(`attachment://${image.filename}`);
    return e;
  }

  private async publish(conf: Confession, s: GuildSettings, image: ProcessedImage | null, approvedBy: string | null): Promise<Message> {
    const channel = await getTextChannel(this.ctx.client, conf.guildId, s.confessionChannelId, 'confession');
    const msg = await channel.send({
      embeds: [this.buildConfessionEmbed(conf, s, image)],
      files: image ? [new AttachmentBuilder(image.data, { name: image.filename })] : [],
      allowedMentions: { parse: [] },
    });
    let threadId: string | null = null;
    if (s.threadsEnabled) {
      try {
        const thread = await msg.startThread({
          name: `Confession #${conf.number}`,
          autoArchiveDuration: s.threadAutoArchiveMinutes as ThreadAutoArchiveDuration,
        });
        threadId = thread.id;
      } catch (e) {
        log.warn('could not create thread', { guild: conf.guildId, err: String(e) });
      }
    }
    markPosted(this.ctx.db, conf.id, { channelId: channel.id, messageId: msg.id, threadId, resolvedBy: approvedBy });
    return msg;
  }

  private async postToModQueue(conf: Confession, s: GuildSettings, image: ProcessedImage | null): Promise<void> {
    const channel = await getTextChannel(this.ctx.client, conf.guildId, s.modChannelId, 'moderator');
    const embed = new EmbedBuilder()
      .setTitle(`Pending confession #${conf.number}`)
      .setColor(conf.flagged ? 0xfee75c : 0x5865f2)
      .setDescription(conf.content ?? '*(image only)*');
    if (conf.flagged) embed.addFields({ name: 'Flagged', value: 'This confession matched a blocked word and was sent for review.' });
    if (image) embed.setImage(`attachment://${image.filename}`);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`${CUSTOM_IDS.approve}${conf.id}`).setLabel('Approve').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`${CUSTOM_IDS.reject}${conf.id}`).setLabel('Reject').setStyle(ButtonStyle.Danger),
    );
    const msg = await channel.send({
      embeds: [embed],
      components: [row],
      files: image ? [new AttachmentBuilder(image.data, { name: image.filename })] : [],
      allowedMentions: { parse: [] },
    });
    setModMessage(this.ctx.db, conf.id, channel.id, msg.id);
  }

  private async fetchModMessage(conf: Confession): Promise<Message | null> {
    if (!conf.modChannelId || !conf.modMessageId) return null;
    try {
      const ch = await getTextChannel(this.ctx.client, conf.guildId, conf.modChannelId, 'moderator');
      return await ch.messages.fetch(conf.modMessageId);
    } catch {
      return null;
    }
  }

  /** Replace the queue message with a short status line (and drop its content and image). */
  private async resolveModMessage(conf: Confession, status: string): Promise<void> {
    const msg = await this.fetchModMessage(conf);
    if (!msg) return;
    await msg
      .edit({
        embeds: [new EmbedBuilder().setTitle(`Confession #${conf.number}`).setDescription(status).setColor(0x4e5058)],
        components: [],
        attachments: [],
        allowedMentions: { parse: [] },
      })
      .catch((e: unknown) => log.warn('could not update mod message', { err: String(e) }));
  }

  // ---------------------------------------------------------------- approval

  async approve(guildId: string, confessionId: number, modId: string): Promise<Result> {
    return withLock(
      confessionId,
      async () => {
        const conf = getConfessionById(this.ctx.db, confessionId);
        if (!conf || conf.guildId !== guildId) return fail('That confession was not found.');
        if (conf.status !== 'pending') return fail(`Confession #${conf.number} has already been handled.`);
        const settings = getGuildSettings(this.ctx.db, guildId);

        let image: ProcessedImage | null = null;
        let note = '';
        if (conf.hasImage) {
          // The sanitized image only lives on the queue message in Discord. Re-fetch it from there.
          const modMsg = await this.fetchModMessage(conf);
          const att = modMsg?.attachments.first();
          if (att) {
            try {
              const data = await safeFetch(att.url, { maxBytes: MAX_IMAGE_BYTES, timeoutMs: 10_000 });
              image = { data, filename: att.name };
            } catch (e) {
              log.warn('could not re-fetch queued image', { err: String(e) });
            }
          }
          if (!image) note = ' (its image could not be recovered from the review message and was left out)';
        }

        try {
          await this.publish(conf, settings, image, modId);
        } catch (e) {
          return fail(`Could not post confession #${conf.number}: ${discordErrorMessage(e, 'post in the confession channel')}`);
        }
        await this.resolveModMessage(conf, `Approved by <@${modId}>.`);
        return ok(`Confession #${conf.number} approved and posted${note}.`);
      },
      fail('Someone is already handling that confession.'),
    );
  }

  async reject(guildId: string, confessionId: number, modId: string): Promise<Result> {
    return withLock(
      confessionId,
      async () => {
        const conf = getConfessionById(this.ctx.db, confessionId);
        if (!conf || conf.guildId !== guildId) return fail('That confession was not found.');
        if (!markRejected(this.ctx.db, conf.id, modId)) return fail(`Confession #${conf.number} has already been handled.`);
        await this.resolveModMessage(conf, `Rejected by <@${modId}>. Its content has been discarded.`);
        return ok(`Confession #${conf.number} rejected.`);
      },
      fail('Someone is already handling that confession.'),
    );
  }

  // ------------------------------------------------------------------ reveal

  private decryptAuthor(conf: Confession): string | Result {
    if (!conf.authorEnc) {
      if (conf.status === 'rejected' || conf.status === 'deleted') {
        return fail(`Confession #${conf.number} was ${conf.status}; its author was erased.`);
      }
      if (conf.authorWipedAt) return fail(`The author of confession #${conf.number} was erased by this server's retention policy.`);
      return fail(`Confession #${conf.number} has no stored author.`);
    }
    try {
      return decrypt(this.ctx.keys.enc, conf.authorEnc, authorAad(conf.guildId, conf.number));
    } catch {
      log.error('failed to decrypt author; is ENCRYPTION_KEY correct?', { guild: conf.guildId, number: conf.number });
      return fail('The author could not be decrypted. The encryption key may have changed.');
    }
  }

  /** Reveal and audit. Caller must have already checked authorization. */
  async reveal(conf: Confession, revealerId: string, method: RevealMethod): Promise<Result & { userId?: string; username?: string }> {
    const userId = this.decryptAuthor(conf);
    if (typeof userId !== 'string') return userId;
    addAudit(this.ctx.db, conf.guildId, conf.number, revealerId, method);
    const user = await this.ctx.client.users.fetch(userId).catch(() => null);
    const username = user?.username ?? 'unknown user';
    return { ok: true, message: `Confession #${conf.number} was submitted by <@${userId}> (${username})`, userId, username };
  }

  revealByNumber(guildId: string, number: number, revealerId: string, method: RevealMethod) {
    const conf = getConfessionByNumber(this.ctx.db, guildId, number);
    if (!conf) return Promise.resolve(fail(`Confession #${number} does not exist.`));
    return this.reveal(conf, revealerId, method);
  }

  // ---------------------------------------------------------------- blocking

  blockAuthor(guildId: string, number: number, modId: string): Result {
    const conf = getConfessionByNumber(this.ctx.db, guildId, number);
    if (!conf) return fail(`Confession #${number} does not exist.`);
    const userId = this.decryptAuthor(conf);
    if (typeof userId !== 'string') return fail(`${userId.message} Blocking by confession number is no longer possible.`);
    const added = addBlock(this.ctx.db, guildId, this.hashFor(guildId, userId), modId, 'confession');
    return added ? ok(`The author of confession #${number} is now blocked.`) : ok(`The author of confession #${number} was already blocked.`);
  }

  unblockAuthor(guildId: string, number: number): Result {
    const conf = getConfessionByNumber(this.ctx.db, guildId, number);
    if (!conf) return fail(`Confession #${number} does not exist.`);
    const userId = this.decryptAuthor(conf);
    if (typeof userId !== 'string') return userId;
    return removeBlock(this.ctx.db, guildId, this.hashFor(guildId, userId))
      ? ok(`The author of confession #${number} is unblocked.`)
      : ok(`The author of confession #${number} was not blocked.`);
  }

  blockUser(guildId: string, userId: string, modId: string): Result {
    return addBlock(this.ctx.db, guildId, this.hashFor(guildId, userId), modId, 'user')
      ? ok(`<@${userId}> can no longer submit confessions.`)
      : ok(`<@${userId}> was already blocked.`);
  }

  unblockUser(guildId: string, userId: string): Result {
    return removeBlock(this.ctx.db, guildId, this.hashFor(guildId, userId)) ? ok(`<@${userId}> is unblocked.`) : ok(`<@${userId}> was not blocked.`);
  }

  // ---------------------------------------------------------------- deletion

  async deleteConfession(guildId: string, number: number, modId: string): Promise<Result> {
    const conf = getConfessionByNumber(this.ctx.db, guildId, number);
    if (!conf) return fail(`Confession #${number} does not exist.`);
    return withLock(
      conf.id,
      async () => {
        if (conf.status === 'deleted') return ok(`Confession #${number} was already deleted.`);
        const client = this.ctx.client;
        if (conf.threadId) {
          try {
            const thread = await client.channels.fetch(conf.threadId);
            await thread?.delete();
          } catch (e) {
            if (!isGone(e)) return fail(`Could not delete the thread for #${number}: ${discordErrorMessage(e, 'delete the thread')}`);
          }
        }
        if (conf.channelId && conf.channelMessageId) {
          try {
            const ch = await getTextChannel(client, guildId, conf.channelId, 'confession');
            await ch.messages.delete(conf.channelMessageId);
          } catch (e) {
            const gone = isGone(e) || (e instanceof UserFacingError && /no longer exists|missing/.test(e.message));
            if (!gone) return fail(`Could not delete confession #${number}: ${discordErrorMessage(e, 'delete the message')}`);
          }
        }
        if (conf.status === 'pending') await this.resolveModMessage(conf, `Deleted by <@${modId}>.`);
        markDeleted(this.ctx.db, conf.id, modId);
        return ok(`Confession #${number} was deleted.`);
      },
      fail('Someone is already handling that confession.'),
    );
  }

  // ------------------------------------------------------------------- panel

  async postPanel(guildId: string): Promise<Result> {
    const settings = getGuildSettings(this.ctx.db, guildId);
    let channel;
    try {
      channel = await getTextChannel(this.ctx.client, guildId, settings.confessionChannelId, 'confession');
    } catch (e) {
      return fail(discordErrorMessage(e, 'post the panel'));
    }
    const embed = new EmbedBuilder()
      .setTitle('Anonymous Confessions')
      .setDescription(
        'Press **Confess** to submit an anonymous confession, or use `/confess`.\n\n' +
          'Your name is not shown. Server moderators can reveal who wrote a confession if it breaks the rules, and every reveal is logged.',
      )
      .setColor(parseColor(settings.embedColor));
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(CUSTOM_IDS.confess).setLabel('Confess').setEmoji('🤫').setStyle(ButtonStyle.Primary),
    );

    try {
      if (settings.panelChannelId && settings.panelMessageId) {
        if (settings.panelChannelId === channel.id) {
          const existing = await channel.messages.fetch(settings.panelMessageId).catch(() => null);
          if (existing) {
            await existing.edit({ embeds: [embed], components: [row] });
            return ok('The confess panel was refreshed.');
          }
        } else {
          // The confession channel changed: clean up the old panel if we can.
          const old = await getTextChannel(this.ctx.client, guildId, settings.panelChannelId, 'old panel').catch(() => null);
          await old?.messages.delete(settings.panelMessageId).catch(() => undefined);
        }
      }
      const msg = await channel.send({ embeds: [embed], components: [row] });
      setPanel(this.ctx.db, guildId, channel.id, msg.id);
      return ok(`The confess panel was posted in #${channel.name}.`);
    } catch (e) {
      return fail(discordErrorMessage(e, 'post the panel'));
    }
  }
}
