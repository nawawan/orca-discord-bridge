import { formatDuration } from "./duration.js";

export const OUTAGE_SUMMARY_MS = 10 * 60_000;

/**
 * Decides what to log about a lost connection: the first failure, a summary every
 * OUTAGE_SUMMARY_MS, and the recovery. Each method returns the line to log, or null.
 */
export class OutageReporter {
  private since: number | null = null;
  private lastLogged = 0;
  private attempts = 0;

  /** The connection closed. Closes of failed reconnect attempts belong to the same outage. */
  down(now: number): string | null {
    if (this.since !== null) return null;
    this.since = now;
    this.lastLogged = now;
    this.attempts = 0;
    return "gateway disconnected; reconnecting with backoff";
  }

  /** A reconnect attempt is about to be made. */
  attempt(now: number): string | null {
    this.attempts += 1;
    if (this.since === null || now - this.lastLogged < OUTAGE_SUMMARY_MS) return null;
    this.lastLogged = now;
    return `gateway still disconnected for ${formatDuration(now - this.since)}, ${this.attempts} attempts`;
  }

  /** The gateway is ready again. */
  up(now: number): string | null {
    if (this.since === null) return null;
    const line = `gateway reconnected after ${formatDuration(now - this.since)}, ${this.attempts} attempt(s)`;
    this.since = null;
    return line;
  }
}
