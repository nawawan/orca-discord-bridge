import { toForwarded, toIncoming, toRoute } from "../discord/convert.js";
import { createGateway, type GatewayHandlers } from "../discord/gateway.js";
import { TypingTracker } from "../discord/typing.js";
import { ConversationWindows } from "../domain/conversation.js";
import { shouldForward, skipLogLine } from "../domain/filter.js";
import { formatForOrca, formatSubject } from "../domain/format.js";
import { OutageReporter } from "../domain/outage.js";
import { ChatRouter, routeKey } from "../domain/routing.js";
import { createChat, resolveDefaultChat } from "../orca/chats.js";
import { childEnv, runOrca, type Env, type OrcaRunner } from "../orca/runner.js";
import { sendToChat } from "../orca/send.js";
import { ChatStore } from "../platform/chat-store.js";
import type { BridgeConfig } from "../platform/config.js";
import { log } from "../platform/log.js";
import { KeyedQueue } from "./keyed-queue.js";

export type BridgeOptions = {
  cfg: BridgeConfig;
  /** The bridge's own environment; the orca child gets a filtered copy. */
  env: Env;
  /** Command prefix shown to the Orca bot for the reply helper. */
  replyCommand: string;
};

export type Bridge = {
  /** Connect to Discord. Messages are forwarded from then on. */
  start(token: string): Promise<void>;
  /** Stop the typing indicators and disconnect. */
  stop(): Promise<void>;
};

export function createBridge({ cfg, env, replyCommand }: BridgeOptions): Bridge {
  const typing = new TypingTracker(cfg.typing.timeoutSeconds * 1000);
  const conversations = new ConversationWindows(cfg.listen.conversationMinutes);
  const orcaEnv = childEnv(env, cfg.token.env);
  const run: OrcaRunner = (cmd, timeoutMs) => runOrca(cmd, orcaEnv, timeoutMs);
  const store = new ChatStore(cfg.stateFile);
  const router = new ChatRouter(cfg, {
    store,
    createChat: (title, intro) => createChat(cfg, title, intro, { run, warn: (m) => log.warn(m) }),
    warn: (m) => log.warn(m),
  });
  // One message at a time per channel, so each chat sees its messages in order (and a new
  // channel's chat is created once); different channels do not wait for each other.
  const queue = new KeyedQueue();

  const onReady = (self: { id: string; tag: string }) => {
    log.info(`connected to Discord as ${self.tag} (${self.id}); forwarding to Orca bot "${cfg.orca.bot}"` +
      ` via ${cfg.orca.method}; default chat ${cfg.orca.chat ?? "(current Home Chat)"}, ` +
      `${Object.keys(cfg.orca.channelChats).length} fixed route(s), ${Object.keys(store.all()).length} remembered in ${cfg.stateFile}, ` +
      `unmapped channels: ${cfg.orca.unmappedChannels}`);
  };

  const onMessage: GatewayHandlers["message"] = (msg, selfId) => {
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
    queue.run(routeKey(route), async () => {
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
  };

  const outage = new OutageReporter();
  const logLine = (line: string | null) => {
    if (line) log.info(line);
  };
  const gateway = createGateway({
    ready: onReady,
    connected: () => logLine(outage.up(Date.now())),
    message: onMessage,
    error: (err) => log.error("discord client error:", err),
    disconnected: () => logLine(outage.down(Date.now())),
    reconnecting: () => logLine(outage.attempt(Date.now())),
    gaveUp: (id, code) => log.error(`gateway shard ${id} closed with code ${code}; Discord does not allow reconnecting`),
  });

  return {
    start: (token) => gateway.connect(token),
    stop() {
      typing.stopAll();
      return gateway.close();
    },
  };
}
