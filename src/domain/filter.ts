/** The settings the filter reads. */
export type FilterConfig = {
  allowedUserIds: string[];
  listen: { mentions: boolean; dms: boolean; replies: boolean; conversationMinutes: number; channels: string[] };
};

/** The parts of a Discord message the filter needs, independent of discord.js. */
export interface IncomingMessage {
  authorId: string;
  authorIsBot: boolean;
  /** True for webhook / system messages. */
  isSystemOrWebhook: boolean;
  isDM: boolean;
  /** True if the bot user itself is @mentioned (not via @everyone/@here or a role). */
  mentionsBot: boolean;
  channelId: string;
  /** Parent channel of a thread, if the message is in a thread. */
  parentChannelId: string | null;
  /** True if this is a Discord reply to one of the bot's own messages (ping on or off). */
  repliesToBot: boolean;
  /** True if a conversation window is open in this channel/thread (see ConversationWindows). */
  inConversation: boolean;
}

export type FilterDecision =
  | { forward: true; reason: "dm" | "mention" | "reply" | "conversation" | "channel" }
  | { forward: false; reason: "self" | "bot" | "system" | "not-allowed" | "not-addressed" };

/** Decide whether a Discord message should be handed to the Orca bot. Pure function. */
export function shouldForward(msg: IncomingMessage, cfg: FilterConfig, selfId: string): FilterDecision {
  if (msg.authorId === selfId) return { forward: false, reason: "self" };
  if (msg.authorIsBot) return { forward: false, reason: "bot" };
  if (msg.isSystemOrWebhook) return { forward: false, reason: "system" };
  if (!cfg.allowedUserIds.includes(msg.authorId)) return { forward: false, reason: "not-allowed" };

  if (msg.isDM) {
    return cfg.listen.dms ? { forward: true, reason: "dm" } : { forward: false, reason: "not-addressed" };
  }
  if (cfg.listen.mentions && msg.mentionsBot) return { forward: true, reason: "mention" };
  if (cfg.listen.replies && msg.repliesToBot) return { forward: true, reason: "reply" };
  const channels = cfg.listen.channels;
  if (channels.includes(msg.channelId) || (msg.parentChannelId !== null && channels.includes(msg.parentChannelId))) {
    return { forward: true, reason: "channel" };
  }
  if (cfg.listen.conversationMinutes > 0 && msg.inConversation) return { forward: true, reason: "conversation" };
  return { forward: false, reason: "not-addressed" };
}

/**
 * The INFO log line for a message that is not forwarded: ids and the reason only, never the text.
 */
export function skipLogLine(messageId: string, authorId: string, channelId: string, reason: string): string {
  return `skipped message ${messageId} from user ${authorId} in channel ${channelId}: ${reason}`;
}
