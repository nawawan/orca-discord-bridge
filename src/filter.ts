import type { BridgeConfig } from "./config.js";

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
export function shouldForward(msg: IncomingMessage, cfg: BridgeConfig, selfId: string): FilterDecision {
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
 * Per-channel conversation windows. A window opens (or is extended) when the bot posts in a
 * channel/thread or a message there is forwarded, and stays open for `minutes`.
 * Keyed by the exact channel id, so a thread has its own window. Time is passed in for testing.
 */
export class ConversationWindows {
  private expires = new Map<string, number>();

  constructor(private minutes: number) {}

  open(channelId: string, now: number = Date.now()): void {
    if (this.minutes <= 0) return;
    this.expires.set(channelId, now + this.minutes * 60_000);
    // Drop expired entries so the map cannot grow without bound.
    for (const [id, until] of this.expires) if (until <= now) this.expires.delete(id);
  }

  isOpen(channelId: string, now: number = Date.now()): boolean {
    const until = this.expires.get(channelId);
    if (until === undefined) return false;
    if (until <= now) {
      this.expires.delete(channelId);
      return false;
    }
    return true;
  }
}

/**
 * The INFO log line for a message that is not forwarded: ids and the reason only, never the text.
 */
export function skipLogLine(messageId: string, authorId: string, channelId: string, reason: string): string {
  return `skipped message ${messageId} from user ${authorId} in channel ${channelId}: ${reason}`;
}
