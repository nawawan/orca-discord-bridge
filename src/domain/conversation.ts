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
