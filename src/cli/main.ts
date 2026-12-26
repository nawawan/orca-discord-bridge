#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { postReply } from "../discord/reply.js";
import { ConfigError, loadConfig, resolveConfigPath } from "../platform/config.js";
import { RotatingLogFile } from "../platform/log-file.js";
import { log, logToFile, registerSecret } from "../platform/log.js";
import { getDiscordToken } from "../platform/token.js";
import { createBridge } from "../server/bridge.js";
import { CONFIG_FLAG, parseCliArgs, type CliArgs } from "./args.js";
import { buildReplyCommand } from "./reply-command.js";

const USAGE = `orca-discord-bridge — unofficial Discord → Orca bot bridge

Usage:
  orca-discord-bridge run [${CONFIG_FLAG} <path>]
      Connect to Discord and forward accepted messages to the configured Orca bot chat.
  orca-discord-bridge reply [${CONFIG_FLAG} <path>] <channel_id> <message_id> <file|->
      Post the contents of <file> (or stdin with -) as a reply to a Discord message.
  orca-discord-bridge check-config [${CONFIG_FLAG} <path>]
      Validate the config file and print the effective settings (never the token).

Config path: ${CONFIG_FLAG}, else $ORCA_DISCORD_BRIDGE_CONFIG, else ./config.json.
Token: $DISCORD_BOT_TOKEN (configurable), else the macOS Keychain item named in the config.`;

async function main(): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 2;
  }
  const { help, cmd, config, rest } = args;
  if (help || !cmd) {
    console.log(USAGE);
    return help ? 0 : 1;
  }
  const configPath = resolveConfigPath(config);

  if (cmd === "check-config") {
    const cfg = loadConfig(configPath);
    console.log(`config OK: ${configPath}`);
    console.log(JSON.stringify(cfg, null, 2));
    return 0;
  }

  if (cmd === "reply") {
    const [channelId, messageId, file] = rest;
    if (!channelId || !messageId || !file) {
      console.error(USAGE);
      return 2;
    }
    const cfg = loadConfig(configPath);
    const text = readFileSync(file === "-" ? 0 : file, "utf8");
    const token = await getDiscordToken(cfg);
    registerSecret(token);
    const ids = await postReply(token, channelId, messageId, text);
    console.log(`posted ${ids.length} message(s): ${ids.join(", ")}`);
    return 0;
  }

  if (cmd === "run") {
    const cfg = loadConfig(configPath);
    if (cfg.log.file !== null) {
      logToFile(new RotatingLogFile(cfg.log.file, { maxBytes: cfg.log.maxMegabytes * 1024 * 1024, keep: cfg.log.keep }));
    }
    const token = await getDiscordToken(cfg);
    registerSecret(token);
    const cliPath = fileURLToPath(import.meta.url);
    const replyCommand = buildReplyCommand(process.execPath, cliPath, configPath);
    const bridge = createBridge({ cfg, env: process.env, replyCommand });
    const shutdown = (sig: string) => {
      log.info(`received ${sig}, shutting down`);
      bridge.stop().finally(() => process.exit(0));
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
    await bridge.start(token);
    return -1; // keep running
  }

  console.error(`unknown command: ${cmd}\n\n${USAGE}`);
  return 2;
}

main().then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (err: unknown) => {
    if (err instanceof ConfigError) log.error(err.message);
    else log.error("fatal:", err instanceof Error ? err : String(err));
    process.exit(1);
  },
);
