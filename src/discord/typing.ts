import type { TextBasedChannel } from "discord.js";

const TYPING_REFRESH_MS = 8_000; // Discord shows typing for ~10s per call

/** Keeps the typing indicator alive per channel until the bot posts there or the timeout passes. */
export class TypingTracker {
  private timers = new Map<string, { interval: ReturnType<typeof setInterval>; stop: ReturnType<typeof setTimeout> }>();

  constructor(private timeoutMs: number) {}

  start(channel: TextBasedChannel): void {
    if (!("sendTyping" in channel)) return;
    this.stop(channel.id);
    const send = () => {
      channel.sendTyping().catch(() => this.stop(channel.id));
    };
    send();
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
