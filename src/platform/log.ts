import type { RotatingLogFile } from "./log-file.js";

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

let file: RotatingLogFile | null = null;

/** Send log lines to this file from now on, instead of stdout and stderr. */
export function logToFile(target: RotatingLogFile): void {
  file = target;
}

function write(level: string, args: unknown[], print: (line: string) => void): void {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${fmt(args)}`;
  if (!file) return print(line);
  try {
    file.write(line);
  } catch (err) {
    // A full disk must not stop the bridge.
    console.error(`${line}\n(cannot write the log file: ${err instanceof Error ? err.message : String(err)})`);
  }
}

export const log = {
  info: (...args: unknown[]) => write("INFO", args, console.log),
  warn: (...args: unknown[]) => write("WARN", args, console.warn),
  error: (...args: unknown[]) => write("ERROR", args, console.error),
};
