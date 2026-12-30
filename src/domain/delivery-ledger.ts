export const MAX_DELIVERED_IDS = 1000;

/** Which messages were delivered recently or are on their way, so that none is delivered twice. */
export class DeliveryLedger {
  private delivered: Set<string>;
  /** Message id → when it was sent (ms since the epoch). */
  private pending = new Map<string, number>();

  constructor(
    deliveredIds: string[] = [],
    private limit: number = MAX_DELIVERED_IDS,
  ) {
    this.delivered = new Set(deliveredIds.slice(-limit));
  }

  has(id: string): boolean {
    return this.delivered.has(id) || this.pending.has(id);
  }

  /** Reserve a message for delivery. False if it was already delivered or reserved. */
  claim(id: string, sentAt: number): boolean {
    if (this.has(id)) return false;
    this.pending.set(id, sentAt);
    return true;
  }

  /** The delivery succeeded: remember it, and forget the oldest ids over the limit. */
  confirm(id: string): void {
    this.pending.delete(id);
    this.delivered.add(id);
    const excess = this.delivered.size - this.limit;
    if (excess > 0) for (const old of [...this.delivered].slice(0, excess)) this.delivered.delete(old);
  }

  /**
   * The delivery failed: forget the message. That does not schedule another try, but a catch-up that
   * reads the same history again, after a history error or a lost connection, selects it again.
   */
  release(id: string): void {
    this.pending.delete(id);
  }

  /** When the oldest message still on its way was sent, or null. */
  oldestPending(): number | null {
    return this.pending.size > 0 ? Math.min(...this.pending.values()) : null;
  }

  /** Delivered ids, oldest first. */
  ids(): string[] {
    return [...this.delivered];
  }
}
