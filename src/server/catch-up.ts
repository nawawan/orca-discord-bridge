import type { Message } from "discord.js";
import { toIncoming } from "../discord/convert.js";
import type { Gateway } from "../discord/gateway.js";
import { catchUpGap, historyStart, selectMissed, type Gap } from "../domain/catch-up.js";
import { formatDuration } from "../domain/duration.js";
import type { DeliveryLedger } from "../domain/delivery-ledger.js";
import type { FilterConfig, FilterDecision } from "../domain/filter.js";

/** Waits before asking Discord again after a temporary failure to read the history. */
export const HISTORY_RETRY_MS = [30_000, 60_000, 120_000, 300_000];
const ALIVE_SAVE_MS = 30_000;

export type CatchUpDeps = {
  cfg: FilterConfig;
  gateway: Pick<Gateway, "history" | "lastAliveAt">;
  ledger: DeliveryLedger;
  /** Channels to look in besides the ones the bot sees anyway. */
  channelIds: () => string[];
  /** Handle a live message. */
  onLive: (msg: Message, selfId: string) => void;
  /** Deliver a missed message. Resolves when it was delivered or has failed. */
  deliverMissed: (msg: Message, selfId: string, reason: FilterDecision["reason"]) => Promise<void>;
  /** Save the time up to which every message has been handled. */
  saveLastConnected: (at: number) => void;
  lastConnectedAt: number | null;
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void };
  retryMs?: number[];
};

/**
 * Keeps track of up to when messages have been handled, and after a reconnect delivers what was missed.
 * Live messages wait until the missed ones are queued, so that each channel stays in order.
 */
export class CatchUp {
  private lastConnectedAt: number | null;
  private isConnected = false;
  /** False while messages sent after lastConnectedAt may still be missing. */
  private caughtUp = false;
  /** Live messages waiting for the catch-up; null = not waiting. */
  private held: { msg: Message; selfId: string }[] | null = [];
  /** Changes on every connect and disconnect, so that an outdated catch-up stops. */
  private generation = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private deps: CatchUpDeps) {
    this.lastConnectedAt = deps.lastConnectedAt;
  }

  live(msg: Message, selfId: string): void {
    if (this.held) this.held.push({ msg, selfId });
    else this.deps.onLive(msg, selfId);
  }

  /** Resolves when the catch-up, if one was needed, is over. */
  async connected(resumed: boolean, selfId: string): Promise<void> {
    this.isConnected = true;
    this.generation += 1;
    this.timer ??= setInterval(() => this.saveAlive(), ALIVE_SAVE_MS);
    const generation = this.generation;
    // A resumed session has already replayed what was missed, unless an earlier catch-up was cut short.
    if (!(resumed && this.caughtUp)) {
      this.caughtUp = false;
      const gap = catchUpGap(this.lastConnectedAt, Date.now());
      if (gap && !(await this.run(gap, selfId, generation))) return;
      this.caughtUp = true;
    }
    this.releaseHeld();
    this.saveAlive();
  }

  disconnected(): void {
    if (!this.isConnected) return; // a failed reconnect attempt
    this.saveAlive();
    this.isConnected = false;
    this.generation += 1;
    this.held ??= [];
  }

  stop(): void {
    this.disconnected();
    clearInterval(this.timer);
  }

  private saveAlive(): void {
    if (!this.isConnected || !this.caughtUp) return;
    // Stay before a message that is still on its way to Orca, in case the process dies first.
    const handled = Math.min(this.deps.gateway.lastAliveAt(), (this.deps.ledger.oldestPending() ?? Infinity) - 1);
    this.lastConnectedAt = Math.max(this.lastConnectedAt ?? 0, handled);
    this.deps.saveLastConnected(this.lastConnectedAt);
  }

  private releaseHeld(): void {
    const held = this.held ?? [];
    this.held = null;
    for (const { msg, selfId } of held) this.deps.onLive(msg, selfId);
  }

  /** False if the connection was lost before it finished; the next one starts from the same point. */
  private async run(gap: Gap, selfId: string, generation: number): Promise<boolean> {
    const { log, retryMs = HISTORY_RETRY_MS } = this.deps;
    for (const wait of [...retryMs, null]) {
      const errors = await this.runOnce(gap, selfId, generation).catch((err: Error) => [String(err)]);
      if (generation !== this.generation) return false;
      this.releaseHeld();
      if (errors.length === 0) return true;
      const what = `catch-up: could not read some history (${errors.join("; ")})`;
      if (wait === null) {
        log.error(`${what}; giving up, messages there may have been missed`);
        return true;
      }
      log.warn(`${what}; trying again in ${formatDuration(wait)}`);
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (generation !== this.generation) return false;
    }
    return true;
  }

  /** Returns the temporary errors. */
  private async runOnce(gap: Gap, selfId: string, generation: number): Promise<string[]> {
    const { cfg, gateway, ledger, log } = this.deps;
    const history = await gateway.history({
      since: historyStart(gap, cfg),
      channelIds: this.deps.channelIds(),
      dmUserIds: cfg.listen.dms ? cfg.allowedUserIds : [],
    });
    if (generation !== this.generation) return [];

    const candidates = history.messages.map((msg) => ({
      id: msg.id,
      createdAt: msg.createdTimestamp,
      incoming: toIncoming(msg, selfId),
      msg,
    }));
    const { selected, alreadyDelivered, alreadyFailed, overCap } = selectMissed(
      candidates,
      gap,
      cfg,
      selfId,
      (id) => ledger.has(id),
      (id) => ledger.hasFailed(id),
    );
    for (const warning of history.warnings) log.warn(`catch-up: ${warning}`);
    log.info(
      `catch-up: messages from ${new Date(gap.from).toISOString()} to ${new Date(gap.to).toISOString()}` +
        ` (${formatDuration(gap.to - gap.from)}): checked ${candidates.length} in ${history.channels} channel(s), ` +
        `delivering ${selected.length}, already delivered ${alreadyDelivered}, already failed ${alreadyFailed}, left out over the per-channel cap ${overCap}`,
    );
    const deliveries = selected.map(({ message, reason }) => this.deps.deliverMissed(message.msg, selfId, reason));
    this.releaseHeld();
    await Promise.all(deliveries);
    return history.errors;
  }
}
