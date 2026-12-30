import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DM_KEY, type UnmappedPolicy } from "../domain/routing.js";

export const DEFAULT_ORCA_BIN = "/Applications/Orca.app/Contents/Resources/bin/orca";

export type DeliveryMethod = "orchestration" | "agent";
export type OrcaMessageType = "handoff" | "question";

/** Default location of the channel → chat state file (written by the bridge, not by you). */
export const DEFAULT_STATE_FILE = join(homedir(), "Library", "Application Support", "orca-discord-bridge", "channel-chats.json");

export type BridgeConfig = {
  orca: {
    /** Orca bot name, e.g. "alice". Used by the "orchestration" method. */
    bot: string;
    /**
     * Default chat: an id from `orca bot chats --bot <name>`, or null for the bot's current Home Chat.
     * Used for channels routed to the default, and as the fallback when creating a chat fails.
     */
    chat: string | null;
    /**
     * Fixed routes: Discord channel (or thread / DM channel) id → chat id. The key "dm" matches every DM.
     * A thread with no entry of its own uses its parent channel's.
     */
    channelChats: Record<string, string>;
    /**
     * For a channel with no fixed route and no remembered chat: "new-chat" (default) starts a new chat
     * for it on its first message and remembers it in the state file; "default" uses orca.chat.
     */
    unmappedChannels: UnmappedPolicy;
    /**
     * "agent" (default) = `orca agent send <chat>`: works from launchd, no Orca terminal needed.
     * "orchestration" = `orca orchestration send --to bot:<bot>`: needs an Orca sender handle
     * (run inside an Orca terminal, or set orca.from).
     */
    method: DeliveryMethod;
    /** Sender handle for the "orchestration" method (passed as --from). */
    from: string | null;
    /** Message type for the "orchestration" method. */
    messageType: OrcaMessageType;
    /** Absolute path to the orca CLI (launchd does not have the Orca PATH). */
    bin: string;
    /** Max seconds to wait for the orca CLI before treating delivery as failed. */
    timeoutSeconds: number;
  };
  /** Discord user IDs whose messages are forwarded. Everyone else is ignored. */
  allowedUserIds: string[];
  listen: {
    /** Forward messages that @mention the bot. */
    mentions: boolean;
    /** Forward direct messages to the bot. */
    dms: boolean;
    /** Forward Discord replies to one of the bot's own messages, even with the reply ping off. */
    replies: boolean;
    /**
     * Conversation window: after the bot posts in a channel or thread (or a message there is
     * forwarded), forward allowed users' messages there without a mention for this many minutes.
     * 0 disables it.
     */
    conversationMinutes: number;
    /** Forward every message (from allowed users) in these channel IDs (threads inherit from their parent). */
    channels: string[];
  };
  typing: {
    enabled: boolean;
    /** Stop showing the typing indicator after this many seconds even if no reply arrived. */
    timeoutSeconds: number;
  };
  token: {
    /** Environment variable checked first. */
    env: string;
    /** macOS Keychain generic-password account/service used when the env var is unset. */
    keychainAccount: string;
    keychainService: string;
  };
  /** If true, react with ⚠️ on the Discord message when delivery to Orca fails. */
  reactOnFailure: boolean;
  /** If true, reply with a short notice when Orca took the message but its turn failed ("agent" method only). */
  notifyOnTurnFailure: boolean;
  /** JSON file where the bridge remembers the chats it created per channel. */
  stateFile: string;
  log: {
    /** Log file of the `run` command, rotated by size. null = log to stdout and stderr. */
    file: string | null;
    /** Rotate the log file at this size. */
    maxMegabytes: number;
    /** How many rotated files to keep. */
    keep: number;
  };
};

type Section = "orca" | "listen" | "typing" | "token" | "log";

/** What config.json holds: the same settings, each of which may be left out. */
export type ConfigFile = Partial<Omit<BridgeConfig, Section>> & { [S in Section]?: Partial<BridgeConfig[S]> };

export const DEFAULT_CONFIG: BridgeConfig = {
  orca: {
    bot: "alice",
    chat: null,
    channelChats: {},
    unmappedChannels: "new-chat",
    method: "agent",
    from: null,
    messageType: "handoff",
    bin: DEFAULT_ORCA_BIN,
    timeoutSeconds: 60,
  },
  allowedUserIds: [],
  listen: { mentions: true, dms: true, replies: true, conversationMinutes: 10, channels: [] },
  typing: { enabled: true, timeoutSeconds: 180 },
  token: {
    env: "DISCORD_BOT_TOKEN",
    keychainAccount: "alice",
    keychainService: "alice-discord-bot-token",
  },
  reactOnFailure: true,
  notifyOnTurnFailure: true,
  stateFile: DEFAULT_STATE_FILE,
  log: { file: null, maxMegabytes: 5, keep: 3 },
};

const SNOWFLAKE = /^\d{15,22}$/;
const BOT_NAME = /^[A-Za-z0-9._-]+$/;

export class ConfigError extends Error {}

// The types below say what the file should hold. Nothing guarantees that it does, so every value is checked.

function isObject<T extends object>(v: T | null | undefined): v is T {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function pick<S extends object, K extends keyof S, T extends S[K]>(src: S, key: K, fallback: T, check: (v: T) => boolean, what: string): T {
  if (!(key in src) || src[key] === undefined) return fallback;
  const v = src[key] as T;
  if (!check(v)) throw new ConfigError(`config: "${what}" is invalid`);
  return v;
}

const isBool = (v: boolean) => typeof v === "boolean";
const isStr = (v: string | null) => typeof v === "string" && v.length > 0;
const isPosNum = (v: number) => typeof v === "number" && Number.isFinite(v) && v > 0;
const isNonNegNum = (v: number) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isPosInt = (v: number) => Number.isInteger(v) && v > 0;
const isChatMap = (v: Record<string, string>) =>
  isObject(v) && Object.entries(v).every(([k, c]) => (k === DM_KEY || SNOWFLAKE.test(k)) && isStr(c));
const isSnowflakeList = (v: string[]) => Array.isArray(v) && v.every((x) => typeof x === "string" && SNOWFLAKE.test(x));

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}

/** Validate a parsed JSON object and merge it over the defaults. */
export function parseConfig(raw: ConfigFile | null): BridgeConfig {
  if (!isObject(raw)) throw new ConfigError("config: top level must be an object");
  if (isObject(raw.token)) {
    for (const tk of Object.keys(raw.token)) {
      if (!["env", "keychainAccount", "keychainService"].includes(tk)) {
        // Refuse anything that might be a literal token in the config file.
        throw new ConfigError(`config: unknown key "token.${tk}" (the token itself must never be stored in config)`);
      }
    }
  }
  const d = DEFAULT_CONFIG;
  const orcaRaw = isObject(raw.orca) ? raw.orca : {};
  const listenRaw = isObject(raw.listen) ? raw.listen : {};
  const typingRaw = isObject(raw.typing) ? raw.typing : {};
  const tokenRaw = isObject(raw.token) ? raw.token : {};
  const logRaw = isObject(raw.log) ? raw.log : {};
  const logFile = pick(logRaw, "file", d.log.file, (v) => v === null || isStr(v), "log.file");

  const cfg: BridgeConfig = {
    orca: {
      bot: pick(orcaRaw, "bot", d.orca.bot, (v) => isStr(v) && BOT_NAME.test(v), "orca.bot"),
      chat: pick(orcaRaw, "chat", d.orca.chat, (v) => v === null || isStr(v), "orca.chat"),
      channelChats: { ...pick(orcaRaw, "channelChats", d.orca.channelChats, isChatMap, "orca.channelChats") },
      unmappedChannels: pick(orcaRaw, "unmappedChannels", d.orca.unmappedChannels, (v) => v === "new-chat" || v === "default", "orca.unmappedChannels"),
      method: pick(orcaRaw, "method", d.orca.method, (v) => v === "orchestration" || v === "agent", "orca.method"),
      from: pick(orcaRaw, "from", d.orca.from, (v) => v === null || isStr(v), "orca.from"),
      messageType: pick(orcaRaw, "messageType", d.orca.messageType, (v) => v === "handoff" || v === "question", "orca.messageType"),
      bin: pick(orcaRaw, "bin", d.orca.bin, isStr, "orca.bin"),
      timeoutSeconds: pick(orcaRaw, "timeoutSeconds", d.orca.timeoutSeconds, isPosNum, "orca.timeoutSeconds"),
    },
    allowedUserIds: pick(raw, "allowedUserIds", d.allowedUserIds, isSnowflakeList, "allowedUserIds"),
    listen: {
      mentions: pick(listenRaw, "mentions", d.listen.mentions, isBool, "listen.mentions"),
      dms: pick(listenRaw, "dms", d.listen.dms, isBool, "listen.dms"),
      replies: pick(listenRaw, "replies", d.listen.replies, isBool, "listen.replies"),
      conversationMinutes: pick(listenRaw, "conversationMinutes", d.listen.conversationMinutes, isNonNegNum, "listen.conversationMinutes"),
      channels: pick(listenRaw, "channels", d.listen.channels, isSnowflakeList, "listen.channels"),
    },
    typing: {
      enabled: pick(typingRaw, "enabled", d.typing.enabled, isBool, "typing.enabled"),
      timeoutSeconds: pick(typingRaw, "timeoutSeconds", d.typing.timeoutSeconds, isPosNum, "typing.timeoutSeconds"),
    },
    token: {
      env: pick(tokenRaw, "env", d.token.env, isStr, "token.env"),
      keychainAccount: pick(tokenRaw, "keychainAccount", d.token.keychainAccount, isStr, "token.keychainAccount"),
      keychainService: pick(tokenRaw, "keychainService", d.token.keychainService, isStr, "token.keychainService"),
    },
    reactOnFailure: pick(raw, "reactOnFailure", d.reactOnFailure, isBool, "reactOnFailure"),
    notifyOnTurnFailure: pick(raw, "notifyOnTurnFailure", d.notifyOnTurnFailure, isBool, "notifyOnTurnFailure"),
    stateFile: expandHome(pick(raw, "stateFile", d.stateFile, isStr, "stateFile")),
    log: {
      file: logFile === null ? null : expandHome(logFile),
      maxMegabytes: pick(logRaw, "maxMegabytes", d.log.maxMegabytes, isPosNum, "log.maxMegabytes"),
      keep: pick(logRaw, "keep", d.log.keep, isPosInt, "log.keep"),
    },
  };

  if (cfg.allowedUserIds.length === 0) {
    throw new ConfigError("config: allowedUserIds must list at least one Discord user ID");
  }
  return cfg;
}

/** Resolve which config file to use: the explicit path, then $ORCA_DISCORD_BRIDGE_CONFIG, then ./config.json. */
export function resolveConfigPath(explicit?: string): string {
  return resolve(explicit ?? process.env.ORCA_DISCORD_BRIDGE_CONFIG ?? "config.json");
}

export function loadConfig(path: string): BridgeConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new ConfigError(`config: cannot read ${path} (copy config.example.json to config.json)`);
  }
  let json: ConfigFile | null;
  try {
    json = JSON.parse(text) as ConfigFile | null;
  } catch {
    throw new ConfigError(`config: ${path} is not valid JSON`);
  }
  const cfg = parseConfig(json);
  // Relative paths are relative to the config file, not to the working directory.
  cfg.stateFile = resolve(dirname(path), cfg.stateFile);
  if (cfg.log.file !== null) cfg.log.file = resolve(dirname(path), cfg.log.file);
  return cfg;
}
