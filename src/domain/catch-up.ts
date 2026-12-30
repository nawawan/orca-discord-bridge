import { ConversationWindows } from "./conversation.js";
import { shouldForward, type FilterConfig, type FilterDecision, type IncomingMessage } from "./filter.js";

/** Gaps shorter than this are not worth a history request. */
export const CATCH_UP_MIN_GAP_MS = 5_000;
/** Older messages are not caught up on. */
export const CATCH_UP_MAX_AGE_MS = 24 * 60 * 60_000;
export const CATCH_UP_MAX_PER_CHANNEL = 50;

/** A period in which messages may have been missed, in ms since the epoch. */
export type Gap = { from: number; to: number };

/** The gap to catch up on, or null if there is none worth it. `lastConnected` is null on the first run. */
export function catchUpGap(lastConnected: number | null, now: number): Gap | null {
  if (lastConnected === null || now - lastConnected < CATCH_UP_MIN_GAP_MS) return null;
  return { from: Math.max(lastConnected, now - CATCH_UP_MAX_AGE_MS), to: now };
}

/**
 * Where the history has to start: one conversation window before the gap, so that a window that
 * was open when the connection was lost is seen again.
 */
export function historyStart(gap: Gap, cfg: FilterConfig): number {
  return gap.from - cfg.listen.conversationMinutes * 60_000;
}

export type HistoryMessage = {
  id: string;
  /** ms since the epoch. */
  createdAt: number;
  incoming: Omit<IncomingMessage, "inConversation">;
};

export type CatchUpSelection<T> = {
  /** To deliver, oldest first. */
  selected: { message: T; reason: FilterDecision["reason"] }[];
  alreadyDelivered: number;
  /** Failed before; a catch-up does not send them again. */
  alreadyFailed: number;
  /** Older messages left out because their channel had more than the cap. */
  overCap: number;
};

/**
 * Pick the messages in the gap that the bridge would have forwarded if it had been connected.
 * Replays the history in order through the normal filter, with its own conversation windows. Pure function.
 */
export function selectMissed<T extends HistoryMessage>(
  history: T[],
  gap: Gap,
  cfg: FilterConfig,
  selfId: string,
  isDelivered: (id: string) => boolean,
  hasFailed: (id: string) => boolean,
  maxPerChannel: number = CATCH_UP_MAX_PER_CHANNEL,
): CatchUpSelection<T> {
  const windows = new ConversationWindows(cfg.listen.conversationMinutes);
  const wanted: CatchUpSelection<T>["selected"] = [];
  let alreadyDelivered = 0;
  let alreadyFailed = 0;

  // The history of a channel can hold a message twice if it was fetched twice.
  const unique = [...new Map(history.map((m) => [m.id, m])).values()];
  for (const message of unique.sort(byId)) {
    const { incoming, createdAt } = message;
    if (incoming.authorId === selfId) {
      windows.open(incoming.channelId, createdAt);
      continue;
    }
    const inConversation = windows.isOpen(incoming.channelId, createdAt);
    const decision = shouldForward({ ...incoming, inConversation }, cfg, selfId);
    if (!decision.forward) continue;
    if (!incoming.isDM) windows.open(incoming.channelId, createdAt);
    if (createdAt < gap.from || createdAt > gap.to) continue;
    if (isDelivered(message.id)) alreadyDelivered += 1;
    else if (hasFailed(message.id)) alreadyFailed += 1;
    else wanted.push({ message, reason: decision.reason });
  }

  const perChannel = new Map<string, number>();
  const newestFirst = [...wanted].reverse().filter(({ message }) => {
    const count = (perChannel.get(message.incoming.channelId) ?? 0) + 1;
    perChannel.set(message.incoming.channelId, count);
    return count <= maxPerChannel;
  });
  return { selected: newestFirst.reverse(), alreadyDelivered, alreadyFailed, overCap: wanted.length - newestFirst.length };
}

/** Discord ids are numbers that grow with time. */
function byId(a: HistoryMessage, b: HistoryMessage): number {
  const [x, y] = [BigInt(a.id), BigInt(b.id)];
  return x < y ? -1 : x > y ? 1 : 0;
}
