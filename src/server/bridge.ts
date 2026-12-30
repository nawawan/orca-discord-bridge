import type { Message } from "discord.js";
import { toForwarded, toIncoming, toRoute } from "../discord/convert.js";
import { createGateway } from "../discord/gateway.js";
import { postReply } from "../discord/reply.js";
import { TypingTracker } from "../discord/typing.js";
import { ConversationWindows } from "../domain/conversation.js";
import { DeliveryLedger } from "../domain/delivery-ledger.js";
import { formatDuration } from "../domain/duration.js";
import { shouldForward, skipLogLine, type FilterDecision } from "../domain/filter.js";
import { formatForOrca, formatSubject } from "../domain/format.js";
import { OutageReporter } from "../domain/outage.js";
import { ChatRouter, DM_KEY, routeKey } from "../domain/routing.js";
import { failureNotice, NoticeLimiter } from "../domain/turn-failure.js";
import { createChat, resolveDefaultChat } from "../orca/chats.js";
import { childEnv, runOrca, type Env, type OrcaRunner } from "../orca/runner.js";
import { sendToChat } from "../orca/send.js";
import { followTurn, TurnState } from "../orca/turn.js";
import { ChatStore } from "../platform/chat-store.js";
import type { BridgeConfig } from "../platform/config.js";
import { gatewayStatePath, readGatewayState, writeGatewayState } from "../platform/gateway-state.js";
import { log } from "../platform/log.js";
import { CatchUp } from "./catch-up.js";
import { KeyedQueue } from "./keyed-queue.js";

/** How long stop() waits for deliveries that have already started. */
const DRAIN_MS = 10_000;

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
  /** Disconnect, and let the deliveries that have already started finish. */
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

  const statePath = gatewayStatePath(cfg.stateFile);
  const state = readGatewayState(statePath, (m) => log.warn(m));
  const ledger = new DeliveryLedger(state.deliveredIds);
  const saveState = () => {
    try {
      writeGatewayState(statePath, { lastConnectedAt: state.lastConnectedAt, deliveredIds: ledger.ids() });
    } catch (err) {
      log.error(`cannot save ${statePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const outage = new OutageReporter();
  const notices = new NoticeLimiter();
  /** Set by start(), for posting notices. */
  let discordToken: string | null = null;
  let stopping = false;
  const logLine = (line: string | null) => {
    if (line) log.info(line);
  };

  const onReady = (self: { id: string; tag: string }) => {
    log.info(`connected to Discord as ${self.tag} (${self.id}); forwarding to Orca bot "${cfg.orca.bot}"` +
      ` via ${cfg.orca.method}; default chat ${cfg.orca.chat ?? "(current Home Chat)"}, ` +
      `${Object.keys(cfg.orca.channelChats).length} fixed route(s), ${Object.keys(store.all()).length} remembered in ${cfg.stateFile}, ` +
      `unmapped channels: ${cfg.orca.unmappedChannels}`);
  };

  const onLive = (msg: Message, selfId: string) => {
    // Our own message in a channel means the reply arrived: stop typing there,
    // and it opens a conversation window there.
    if (msg.author.id === selfId) {
      typing.stop(msg.channelId);
      conversations.open(msg.channelId);
      log.info(skipLogLine(msg.id, msg.author.id, msg.channelId, cfg.listen.conversationMinutes > 0 ? "self (own post; conversation window opened)" : "self (own post)"));
      return;
    }
    const decision = shouldForward({ ...toIncoming(msg, selfId), inConversation: conversations.isOpen(msg.channelId) }, cfg, selfId);
    if (!decision.forward) {
      // Never log the text: only ids and the reason.
      log.info(skipLogLine(msg.id, msg.author.id, msg.channelId, decision.reason));
      return;
    }
    // void: deliver handles every failure itself.
    void deliver(msg, selfId, decision.reason, false);
  };

  /** Runs beside the queue: later messages must not wait for this turn to end. */
  const reportTurnFailure = async (msg: Message, chatId: string, requestId: string): Promise<void> => {
    const end = await followTurn(cfg, chatId, requestId, msg.id, { run });
    if (stopping || end.state === TurnState.Answered) return;
    if (end.state === TurnState.Untracked) {
      log.warn(`cannot tell how the turn for message ${msg.id} ended: ${end.why}`);
      return;
    }
    log.warn(`the turn for message ${msg.id} did not complete (${end.reason})`);
    typing.stop(msg.channelId);
    if (discordToken === null || !notices.claim(msg.channelId, end.shared, Date.now())) return;
    await postReply(discordToken, msg.channelId, msg.id, failureNotice(end.reason));
  };

  const fail = async (msg: Message, error: string): Promise<void> => {
    log.error(`delivery to Orca failed for message ${msg.id}: ${error}`);
    ledger.release(msg.id);
    typing.stop(msg.channelId);
    if (cfg.reactOnFailure) await msg.react("⚠️").catch(() => {});
  };

  /** Resolves when the message was delivered or has failed. Live and missed messages fail the same way. */
  const deliver = (msg: Message, selfId: string, reason: FilterDecision["reason"], delayed: boolean): Promise<void> =>
    // forward handles a failure of Orca itself; this is for anything unexpected, such as an error before the queue.
    forward(msg, selfId, reason, delayed).catch((err: Error) => fail(msg, String(err)));

  const forward = async (msg: Message, selfId: string, reason: FilterDecision["reason"], delayed: boolean): Promise<void> => {
    if (!ledger.claim(msg.id, msg.createdTimestamp)) {
      log.info(skipLogLine(msg.id, msg.author.id, msg.channelId, "already delivered"));
      return;
    }
    if (!msg.channel.isDMBased()) conversations.open(msg.channelId);

    const fwd = toForwarded(msg, selfId);
    if (delayed) fwd.delayedBy = formatDuration(Date.now() - msg.createdTimestamp);
    log.info(`forwarding message ${msg.id} from user ${msg.author.id} in channel ${msg.channelId} (${reason}${delayed ? `, sent ${fwd.createdAt}` : ""})`);
    if (cfg.typing.enabled) typing.start(msg.channel);

    const route = toRoute(msg, fwd);
    await queue.run(routeKey(route), async () => {
      try {
        const target = await router.resolve(route);
        if (target.source === "created") log.info(`created chat ${target.chat} for channel ${routeKey(route)}`);
        if (target.source === "fallback") {
          log.error(`could not create a chat for channel ${routeKey(route)}, using the default chat: ${target.error}`);
        }
        const chatId = target.chat ?? (await resolveDefaultChat(cfg, run));
        const res = await sendToChat(cfg, run, chatId, formatSubject(fwd), formatForOrca(fwd, replyCommand));
        if (res.ok) {
          ledger.confirm(msg.id);
          saveState();
          log.info(`delivered message ${msg.id} to Orca bot "${cfg.orca.bot}"${chatId ? ` chat ${chatId}` : ""} (${target.source})`);
          if (cfg.notifyOnTurnFailure && chatId && res.requestId) {
            reportTurnFailure(msg, chatId, res.requestId).catch((err: Error) =>
              log.error(`could not report the failed turn for message ${msg.id}:`, err));
          }
        } else {
          await fail(msg, res.error);
        }
      } catch (err) {
        await fail(msg, err instanceof Error ? err.message : String(err));
      }
    });
  };

  const gateway = createGateway({
    ready: onReady,
    connected: (resumed, selfId) => {
      logLine(outage.up(Date.now()));
      catchUp.connected(resumed, selfId).catch((err: Error) => log.error("catch-up failed:", err));
    },
    message: (msg, selfId) => catchUp.live(msg, selfId),
    error: (err) => log.error("discord client error:", err),
    disconnected: () => {
      logLine(outage.down(Date.now()));
      catchUp.disconnected();
    },
    reconnecting: () => logLine(outage.attempt(Date.now())),
    gaveUp: (id, code) => log.error(`gateway shard ${id} closed with code ${code}; Discord does not allow reconnecting`),
  });

  const catchUp = new CatchUp({
    cfg,
    gateway,
    ledger,
    channelIds: () => [
      ...Object.keys(cfg.orca.channelChats).filter((key) => key !== DM_KEY),
      ...Object.keys(store.all()),
      ...cfg.listen.channels,
    ],
    onLive,
    deliverMissed: (msg, selfId, reason) => deliver(msg, selfId, reason, true),
    saveLastConnected: (at) => {
      state.lastConnectedAt = at;
      saveState();
    },
    lastConnectedAt: state.lastConnectedAt,
    log,
  });

  return {
    start(token) {
      discordToken = token;
      return gateway.connect(token);
    },
    async stop() {
      stopping = true;
      typing.stopAll();
      catchUp.stop();
      await gateway.close();
      await Promise.race([queue.idle(), new Promise((resolve) => setTimeout(resolve, DRAIN_MS))]);
    },
  };
}
