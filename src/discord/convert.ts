import { ChannelType, type Message } from "discord.js";
import type { IncomingMessage } from "../domain/filter.js";
import { stripBotMention, type ForwardedMessage } from "../domain/format.js";
import type { RouteInput } from "../domain/routing.js";

/** The filter input, except for the conversation window, which Discord knows nothing about. */
export function toIncoming(msg: Message, selfId: string): Omit<IncomingMessage, "inConversation"> {
  const ch = msg.channel;
  return {
    authorId: msg.author.id,
    authorIsBot: msg.author.bot,
    isSystemOrWebhook: msg.system || msg.webhookId !== null,
    isDM: ch.type === ChannelType.DM,
    mentionsBot: msg.mentions.users.has(selfId),
    // repliedUser comes from the referenced message's author, so it is set even with the ping off.
    repliesToBot: msg.reference !== null && msg.mentions.repliedUser?.id === selfId,
    channelId: msg.channelId,
    parentChannelId: ch.isThread() ? ch.parentId : null,
  };
}

export function toForwarded(msg: Message, selfId: string): ForwardedMessage {
  const ch = msg.channel;
  const isDM = ch.type === ChannelType.DM;
  return {
    authorId: msg.author.id,
    authorName: msg.member?.displayName ?? msg.author.globalName ?? msg.author.username,
    guildId: msg.guildId,
    guildName: msg.guild?.name ?? null,
    channelId: msg.channelId,
    channelName: ch.isDMBased() ? null : ch.name,
    threadParentId: ch.isThread() ? ch.parentId : null,
    messageId: msg.id,
    url: msg.url,
    isDM,
    text: stripBotMention(msg.content, selfId),
    attachments: [...msg.attachments.values()].map((a) => ({ name: a.name, url: a.url })),
    createdAt: msg.createdAt.toISOString(),
  };
}

export function toRoute(msg: Message, fwd: ForwardedMessage): RouteInput {
  const ch = msg.channel;
  const parent = ch.isThread() ? ch.parent : null;
  return {
    isDM: fwd.isDM,
    channelId: fwd.channelId,
    parentChannelId: fwd.threadParentId,
    channelName: parent && "name" in parent ? parent.name : fwd.channelName,
    guildName: fwd.guildName,
    authorName: fwd.authorName,
  };
}
