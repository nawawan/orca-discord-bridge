const secrets = new Set<string>();

/** Register a value (e.g. the bot token) that must never appear in logs. */
export function registerSecret(value: string): void {
  if (value.length >= 8) secrets.add(value);
}

/** Replace registered secrets, and anything shaped like a Discord bot token, with a placeholder. */
export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join("[REDACTED]");
  // Discord bot tokens: base64 user id . timestamp . hmac
  return out.replace(/[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}/g, "[REDACTED]");
}

function fmt(args: unknown[]): string {
  return redact(
    args
      .map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : JSON.stringify(a)))
      .join(" "),
  );
}

export const log = {
  info: (...args: unknown[]) => console.log(`${new Date().toISOString()} INFO  ${fmt(args)}`),
  warn: (...args: unknown[]) => console.warn(`${new Date().toISOString()} WARN  ${fmt(args)}`),
  error: (...args: unknown[]) => console.error(`${new Date().toISOString()} ERROR ${fmt(args)}`),
};
