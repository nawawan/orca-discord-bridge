#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { postReply } from "../discord/reply.js";
import { AttachmentError, MAX_FILE_MIB, MAX_FILES, MAX_REQUEST_MIB } from "../domain/attachment.js";
import { readAttachments } from "../platform/attachments.js";
import { ConfigError, loadConfig, resolveConfigPath } from "../platform/config.js";
import { RotatingLogFile } from "../platform/log-file.js";
import { log, logToFile, registerSecret } from "../platform/log.js";
import { getDiscordToken } from "../platform/token.js";
import { createBridge } from "../server/bridge.js";
import { CONFIG_FLAG, FILE_FLAG, parseCliArgs, type CliArgs } from "./args.js";
import { buildReplyCommand } from "./reply-command.js";

const USAGE = `orca-discord-bridge — unofficial Discord → Orca bot bridge

Usage:
  orca-discord-bridge run [${CONFIG_FLAG} <path>]
      Connect to Discord and forward accepted messages to the configured Orca bot chat.
  orca-discord-bridge reply [${CONFIG_FLAG} <path>] [${FILE_FLAG} <path>]... <channel_id> <message_id> [<file|->]
      Post the contents of <file> (or stdin with -) as a reply to a Discord message.
      Each ${FILE_FLAG} attaches a file or image: up to ${MAX_FILES}, ${MAX_FILE_MIB} MiB each and ${MAX_REQUEST_MIB} MiB together.
      The text may be left out if there is a ${FILE_FLAG}.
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
  const { help, cmd, config, files, rest } = args;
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
    const [channelId, messageId, textFile] = rest;
    if (!channelId || !messageId || (!textFile && files.length === 0)) {
      console.error(USAGE);
      return 2;
    }
    const cfg = loadConfig(configPath);
    const attachments = await readAttachments(files);
    const text = textFile ? readFileSync(textFile === "-" ? 0 : textFile, "utf8") : "";
    const token = await getDiscordToken(cfg);
    registerSecret(token);
    const ids = await postReply(token, channelId, messageId, text, attachments);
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
      // void: the process exits here whether stop() succeeds or fails, so a rejection has no one left to reach.
      void bridge.stop().finally(() => process.exit(0));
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
  (err: Error) => {
    if (err instanceof ConfigError || err instanceof AttachmentError) log.error(err.message);
    else log.error("fatal:", err instanceof Error ? err : String(err));
    process.exit(1);
  },
);
