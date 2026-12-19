import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  type Message,
  type TextBasedChannel,
} from "discord.js";
import type { BridgeConfig } from "./config.js";
import { ConversationWindows, shouldForward, skipLogLine, type IncomingMessage } from "./filter.js";
import { formatForOrca, formatSubject, stripBotMention, type ForwardedMessage } from "./format.js";
import { log } from "./log.js";
import { childEnv, createChat, resolveDefaultChat, runOrca, sendToChat, type OrcaRunner } from "./orca.js";
import { ChatRouter, ChatStore, KeyedQueue, routeKey, type RouteInput } from "./routing.js";

const TYPING_REFRESH_MS = 8_000; // Discord shows typing for ~10s per call

function toIncoming(msg: Message, selfId: string, inConversation: boolean): IncomingMessage {
  const ch = msg.channel;
  return {
    authorId: msg.author.id,
    authorIsBot: msg.author.bot,
    isSystemOrWebhook: msg.system || msg.webhookId !== null,
    isDM: ch.type === ChannelType.DM,
    mentionsBot: msg.mentions.users.has(selfId),
    // repliedUser comes from the referenced message's author, so it is set even with the ping off.
    repliesToBot: msg.reference !== null && msg.mentions.repliedUser?.id === selfId,
    inConversation,
    channelId: msg.channelId,
    parentChannelId: ch.isThread() ? ch.parentId : null,
  };
}

function toForwarded(msg: Message, selfId: string): ForwardedMessage {
  const ch = msg.channel;
  const isDM = ch.type === ChannelType.DM;
  return {
    authorId: msg.author.id,
    authorName: msg.member?.displayName ?? msg.author.globalName ?? msg.author.username,
    guildId: msg.guildId,
    guildName: msg.guild?.name ?? null,
    channelId: msg.channelId,
    channelName: "name" in ch && typeof ch.name === "string" ? ch.name : null,
    threadParentId: ch.isThread() ? ch.parentId : null,
    messageId: msg.id,
    url: msg.url,
    isDM,
    text: stripBotMention(msg.content, selfId),
    attachments: [...msg.attachments.values()].map((a) => ({ name: a.name, url: a.url })),
    createdAt: msg.createdAt.toISOString(),
  };
}

function toRoute(msg: Message, fwd: ForwardedMessage): RouteInput {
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

/** Keeps the typing indicator alive per channel until the bot posts there or the timeout passes. */
class TypingTracker {
  private timers = new Map<string, { interval: NodeJS.Timeout; stop: NodeJS.Timeout }>();

  constructor(private timeoutMs: number) {}

  start(channel: TextBasedChannel): void {
    if (!("sendTyping" in channel)) return;
    this.stop(channel.id);
    const send = () => channel.sendTyping().catch(() => this.stop(channel.id));
    void send();
    const interval = setInterval(send, TYPING_REFRESH_MS);
    const stop = setTimeout(() => this.stop(channel.id), this.timeoutMs);
    this.timers.set(channel.id, { interval, stop });
  }

  stop(channelId: string): void {
    const t = this.timers.get(channelId);
    if (!t) return;
    clearInterval(t.interval);
    clearTimeout(t.stop);
    this.timers.delete(channelId);
  }

  stopAll(): void {
    for (const id of [...this.timers.keys()]) this.stop(id);
  }
}

export interface BridgeOptions {
  cfg: BridgeConfig;
  token: string;
  /** Command prefix shown to the Orca bot for the reply helper. */
  replyCommand: string;
}

export async function runBridge({ cfg, token, replyCommand }: BridgeOptions): Promise<void> {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel], // required to receive DMs
  });
  const typing = new TypingTracker(cfg.typing.timeoutSeconds * 1000);
  const conversations = new ConversationWindows(cfg.listen.conversationMinutes);
  const env = childEnv(process.env, cfg.token.env);
  const run: OrcaRunner = (cmd, timeoutMs) => runOrca(cmd, env, timeoutMs);
  const store = new ChatStore(cfg.stateFile);
  const router = new ChatRouter(cfg, {
    store,
    createChat: (title, intro) => createChat(cfg, title, intro, { run, warn: (m) => log.warn(m) }),
    warn: (m) => log.warn(m),
  });
  // One message at a time per channel, so each chat sees its messages in order (and a new
  // channel's chat is created once); different channels do not wait for each other.
  const queue = new KeyedQueue();

  client.once(Events.ClientReady, (c) => {
    log.info(`connected to Discord as ${c.user.tag} (${c.user.id}); forwarding to Orca bot "${cfg.orca.bot}"` +
      ` via ${cfg.orca.method}; default chat ${cfg.orca.chat ?? "(current Home Chat)"}, ` +
      `${Object.keys(cfg.orca.channelChats).length} fixed route(s), ${Object.keys(store.all()).length} remembered in ${cfg.stateFile}, ` +
      `unmapped channels: ${cfg.orca.unmappedChannels}`);
  });

  client.on(Events.MessageCreate, (msg) => {
    const selfId = client.user?.id;
    if (!selfId) return;
    // Our own message in a channel means the reply arrived: stop typing there,
    // and it opens a conversation window there.
    if (msg.author.id === selfId) {
      typing.stop(msg.channelId);
      conversations.open(msg.channelId);
      log.info(skipLogLine(msg.id, msg.author.id, msg.channelId, cfg.listen.conversationMinutes > 0 ? "self (own post; conversation window opened)" : "self (own post)"));
      return;
    }
    const decision = shouldForward(toIncoming(msg, selfId, conversations.isOpen(msg.channelId)), cfg, selfId);
    if (!decision.forward) {
      // Never log the text: only ids and the reason.
      log.info(skipLogLine(msg.id, msg.author.id, msg.channelId, decision.reason));
      return;
    }
    if (!msg.channel.isDMBased()) conversations.open(msg.channelId);

    const fwd = toForwarded(msg, selfId);
    log.info(`forwarding message ${msg.id} from user ${msg.author.id} in channel ${msg.channelId} (${decision.reason})`);
    if (cfg.typing.enabled) typing.start(msg.channel);

    const route = toRoute(msg, fwd);
    void queue.run(routeKey(route), async () => {
      const fail = async (error: string) => {
        log.error(`delivery to Orca failed for message ${msg.id}: ${error}`);
        typing.stop(msg.channelId);
        if (cfg.reactOnFailure) await msg.react("⚠️").catch(() => {});
      };
      try {
        const target = await router.resolve(route);
        if (target.source === "created") log.info(`created chat ${target.chat} for channel ${routeKey(route)}`);
        if (target.source === "fallback") {
          log.error(`could not create a chat for channel ${routeKey(route)}, using the default chat: ${target.error}`);
        }
        const chatId = target.chat ?? (await resolveDefaultChat(cfg, run));
        const res = await sendToChat(cfg, run, chatId, formatSubject(fwd), formatForOrca(fwd, replyCommand));
        if (res.ok) {
          log.info(`delivered message ${msg.id} to Orca bot "${cfg.orca.bot}"${chatId ? ` chat ${chatId}` : ""} (${target.source})`);
        } else {
          await fail(res.error);
        }
      } catch (err) {
        await fail(err instanceof Error ? err.message : String(err));
      }
    });
  });

  client.on(Events.Error, (err) => log.error("discord client error:", err));
  client.on(Events.ShardDisconnect, (_e, id) => log.warn(`gateway shard ${id} disconnected`));
  client.on(Events.ShardReconnecting, (id) => log.info(`gateway shard ${id} reconnecting`));

  const shutdown = (sig: string) => {
    log.info(`received ${sig}, shutting down`);
    typing.stopAll();
    void client.destroy().finally(() => process.exit(0));
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));

  await client.login(token);
}
