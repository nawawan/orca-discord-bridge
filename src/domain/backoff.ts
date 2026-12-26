export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;

/**
 * How long to wait before reconnect attempt `attempt` (1 = the first retry): doubles from
 * BACKOFF_BASE_MS up to BACKOFF_MAX_MS, then takes a random 50-100% of that. Pure function.
 */
export function backoffDelay(attempt: number, random: number = Math.random()): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (Math.max(1, attempt) - 1));
  return Math.round(ceiling * (0.5 + random / 2));
}
