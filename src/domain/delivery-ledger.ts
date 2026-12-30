export const MAX_DELIVERED_IDS = 1000;

/** Which messages were delivered recently or are on their way, so that none is delivered twice. */
export class DeliveryLedger {
  private delivered: Set<string>;
  /** Message id → when it was sent (ms since the epoch). */
  private pending = new Map<string, number>();
  /** Kept in memory only, so a restart forgets them. */
  private failed = new Set<string>();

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
    this.failed.delete(id);
    this.delivered.add(id);
    this.trim(this.delivered);
  }

  /**
   * The delivery failed. The message can be claimed again, but a catch-up leaves it out: the send may
   * have arrived after all, so whether to send it again is up to its author.
   */
  release(id: string): void {
    this.pending.delete(id);
    this.failed.add(id);
    this.trim(this.failed);
  }

  hasFailed(id: string): boolean {
    return this.failed.has(id);
  }

  /** When the oldest message still on its way was sent, or null. */
  oldestPending(): number | null {
    return this.pending.size > 0 ? Math.min(...this.pending.values()) : null;
  }

  /** Delivered ids, oldest first. */
  ids(): string[] {
    return [...this.delivered];
  }

  private trim(ids: Set<string>): void {
    const excess = ids.size - this.limit;
    if (excess > 0) for (const old of [...ids].slice(0, excess)) ids.delete(old);
  }
}
