import type { JsonObject, JsonValue } from "../domain/json.js";
import type { OrcaConfig } from "./config.js";
import { describeFailure, type OrcaCommand, type OrcaResponse, type OrcaRunner } from "./runner.js";

/** Normalise "chat:<id>", "orca_session_id:<id>" or a bare id to a bare id. */
export function bareChatId(id: string): string {
  return id.replace(/^(chat|orca_session_id):/, "");
}

/** `orca bot chats --bot <bot> --json`, used to find the bot's current Home Chat. Pure function. */
export function buildListChatsCommand(cfg: OrcaConfig): OrcaCommand {
  return { bin: cfg.orca.bin, args: ["bot", "chats", "--bot", cfg.orca.bot, "--json"], stdin: "" };
}

/** One chat in `orca bot chats --json`, before its fields are checked. */
type ChatRow = {
  id?: JsonValue;
  home?: JsonValue;
  homeOf?: JsonValue;
  closed?: JsonValue;
};

/** Pick the open Home Chat id out of `orca bot chats --json` output. Pure function. */
export function pickHomeChat(json: string): string | null {
  let parsed: OrcaResponse | null;
  try {
    parsed = JSON.parse(json) as OrcaResponse | null;
  } catch {
    return null;
  }
  const chats = (parsed?.result as JsonObject | null | undefined)?.chats;
  if (!Array.isArray(chats)) return null;
  const open = (chats as ChatRow[]).filter((c) => c.home === true && c.closed !== true && typeof c.id === "string");
  // Prefer the owner's Home Chat if more than one is listed.
  const home = open.find((c) => c.homeOf === "owner") ?? open[0];
  return home ? bareChatId(home.id as string) : null;
}

/** The default chat: orca.chat, else (agent method) the bot's current Home Chat; null = let Orca pick. */
export async function resolveDefaultChat(cfg: OrcaConfig, run: OrcaRunner): Promise<string | null> {
  if (cfg.orca.chat || cfg.orca.method !== "agent") return cfg.orca.chat;
  const list = await run(buildListChatsCommand(cfg), cfg.orca.timeoutSeconds * 1000);
  if (!list.ok) throw new Error(`could not list chats of bot "${cfg.orca.bot}": ${describeFailure(list)}`);
  const home = pickHomeChat(list.stdout);
  if (!home) throw new Error(`bot "${cfg.orca.bot}" has no open Home Chat`);
  return home;
}

// ---- Creating a chat -------------------------------------------------------------------------
//
// `orca orchestration send --chat new` needs a sender terminal, which launchd does not have, and a
// chat cannot be named as --from. A one-off bot automation can start a new chat from anywhere:
// create it (disabled, so it never fires on its schedule), run it once, read the run's chat id,
// rename the chat, and remove the automation again.

/** An automation, or one run of it, in `orca automations … --json`, before its fields are checked. */
type AutomationRow = { id?: JsonValue };
type RunRow = { id?: JsonValue; status?: JsonValue; chatSessionId?: JsonValue; error?: JsonValue };

function parseJsonResult(stdout: string): JsonObject | null {
  try {
    const j = JSON.parse(stdout) as OrcaResponse | null;
    return j && typeof j.result === "object" && j.result !== null ? (j.result as JsonObject) : null;
  } catch {
    return null;
  }
}

/** Pure function. */
export function buildCreateAutomationCommand(cfg: OrcaConfig, name: string, prompt: string): OrcaCommand {
  return {
    bin: cfg.orca.bin,
    args: ["automations", "create", "--name", name, "--bot", cfg.orca.bot, "--runs-in", "new", "--trigger", "weekly",
      "--disabled", "--prompt", prompt, "--json"],
    stdin: "",
  };
}

/** Pick the new automation's id out of `orca automations create --json`. Pure function. */
export function pickAutomationId(stdout: string): string | null {
  const a = parseJsonResult(stdout)?.automation as AutomationRow | null | undefined;
  return typeof a?.id === "string" ? a.id : null;
}

/** Pick the run id out of `orca automations run --json`. Pure function. */
export function pickRunId(stdout: string): string | null {
  const r = parseJsonResult(stdout);
  const id = r?.runId ?? (r?.run as RunRow | null | undefined)?.id;
  return typeof id === "string" ? id : null;
}

export type RunState = { state: "pending" } | { state: "ready"; chatId: string } | { state: "failed"; error: string };

/** Find one run in `orca automations runs --id <automation> --json`. Pure function. */
export function pickRunChat(stdout: string, runId: string): RunState {
  const runs = parseJsonResult(stdout)?.runs;
  if (!Array.isArray(runs)) return { state: "pending" };
  const run = (runs as RunRow[]).find((r) => r.id === runId);
  if (!run) return { state: "pending" };
  if (typeof run.chatSessionId === "string" && run.chatSessionId) return { state: "ready", chatId: run.chatSessionId };
  if (run.status === "failed" || run.status === "cancelled" || run.status === "skipped_precheck") {
    return { state: "failed", error: `automation run ${String(run.status)}${run.error ? `: ${JSON.stringify(run.error).slice(0, 200)}` : ""}` };
  }
  return { state: "pending" };
}

export type CreateChatDeps = {
  run: OrcaRunner;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  warn?: (msg: string) => void;
};

/**
 * Start a new chat on the bot, titled `title`, whose first turn is `intro`. Returns the chat id
 * ("chat:<id>"). Throws if the chat could not be created; the automation is removed either way.
 */
export async function createChat(cfg: OrcaConfig, title: string, intro: string, deps: CreateChatDeps): Promise<string> {
  const { run } = deps;
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? 1000;
  const timeoutMs = cfg.orca.timeoutSeconds * 1000;
  const o = (args: string[]): OrcaCommand => ({ bin: cfg.orca.bin, args: [...args, "--json"], stdin: "" });

  const created = await run(buildCreateAutomationCommand(cfg, title, intro), timeoutMs);
  const automationId = created.ok ? pickAutomationId(created.stdout) : null;
  if (!automationId) throw new Error(`could not create an automation on bot "${cfg.orca.bot}": ${describeFailure(created)}`);
  try {
    const started = await run(o(["automations", "run", "--id", automationId]), timeoutMs);
    const runId = started.ok ? pickRunId(started.stdout) : null;
    if (!runId) throw new Error(`could not run the automation: ${describeFailure(started)}`);

    let chatId: string | null = null;
    const deadline = now() + timeoutMs;
    while (!chatId) {
      const runs = await run(o(["automations", "runs", "--id", automationId, "--limit", "5"]), timeoutMs);
      const st: RunState = runs.ok ? pickRunChat(runs.stdout, runId) : { state: "pending" };
      if (st.state === "ready") chatId = st.chatId;
      else if (st.state === "failed") throw new Error(st.error);
      else if (now() >= deadline) throw new Error(`the automation run did not open a chat within ${cfg.orca.timeoutSeconds}s`);
      else await sleep(pollMs);
    }

    const renamed = await run(o(["chat", "rename", "--session", bareChatId(chatId), "--name", title]), timeoutMs);
    if (!renamed.ok) deps.warn?.(`created chat ${chatId} but could not rename it: ${describeFailure(renamed)}`);
    return `chat:${bareChatId(chatId)}`;
  } finally {
    const removed = await run(o(["automations", "remove", "--id", automationId]), timeoutMs);
    if (!removed.ok) deps.warn?.(`could not remove helper automation ${automationId}: ${describeFailure(removed)}`);
  }
}
