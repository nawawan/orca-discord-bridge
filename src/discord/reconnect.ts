import { SimpleShardingStrategy, WebSocketShardStatus } from "discord.js";
import { backoffDelay } from "../domain/backoff.js";

// The manager from @discordjs/ws; discord.js exports a different class under the same name.
type WebSocketManager = ConstructorParameters<typeof SimpleShardingStrategy>[0];

/**
 * Spaces out the gateway's reconnect attempts. @discordjs/ws has no option for this: after every
 * close, `WebSocketShard.destroy()` waits a fixed 500 ms and connects again. But before a shard opens
 * its socket it asks the manager for the session to resume, and that step may take as long as it
 * likes, so that is where the backoff waits (on top of the library's 500 ms).
 */
export class ReconnectBackoff {
  private started = false;
  private attempts = 0;
  private stopped = false;

  constructor(
    private onAttempt: () => void,
    private delay: (attempt: number) => number = backoffDelay,
  ) {}

  /** The gateway is ready: the next failure starts from the shortest delay again. */
  reset(): void {
    this.attempts = 0;
  }

  /** Never connect again. */
  stop(): void {
    this.stopped = true;
  }

  /** For discord.js's `ws.buildStrategy` option. */
  buildStrategy(manager: WebSocketManager): SimpleShardingStrategy {
    const strategy = new SimpleShardingStrategy(manager);
    const { options } = manager;
    const retrieve = options.retrieveSessionInfo.bind(options);
    options.retrieveSessionInfo = async (shardId) => {
      // Also called for every heartbeat and event; the shard is idle only when it is about to connect.
      const status = (await strategy.fetchStatus()).get(shardId);
      if (status === WebSocketShardStatus.Idle) await this.beforeConnect();
      return retrieve(shardId);
    };
    return strategy;
  }

  private async beforeConnect(): Promise<void> {
    if (this.started) {
      this.attempts += 1;
      const ms = this.delay(this.attempts);
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (!this.stopped) this.onAttempt();
    }
    this.started = true;
    // An idle shard ignores destroy(), so a pending reconnect has to be held back here.
    if (this.stopped) await new Promise<never>(() => {});
  }
}
