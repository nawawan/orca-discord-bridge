import { spawn } from "node:child_process";
import type { BridgeConfig } from "./config.js";

export interface OrcaCommand {
  bin: string;
  args: string[];
  /** Written to the child's stdin. */
  stdin: string;
}

export interface OrcaResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Normalise "chat:<id>", "orca_session_id:<id>" or a bare id to a bare id. */
export function bareChatId(id: string): string {
  return id.replace(/^(chat|orca_session_id):/, "");
}

/** `orca bot chats --bot <bot> --json`, used to find the bot's current Home Chat. Pure function. */
export function buildListChatsCommand(cfg: BridgeConfig): OrcaCommand {
  return { bin: cfg.orca.bin, args: ["bot", "chats", "--bot", cfg.orca.bot, "--json"], stdin: "" };
}

interface ChatRow {
  id?: unknown;
  home?: unknown;
  homeOf?: unknown;
  closed?: unknown;
}

/** Pick the open Home Chat id out of `orca bot chats --json` output. Pure function. */
export function pickHomeChat(json: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const chats = (parsed as { result?: { chats?: unknown } })?.result?.chats;
  if (!Array.isArray(chats)) return null;
  const open = (chats as ChatRow[]).filter((c) => c.home === true && c.closed !== true && typeof c.id === "string");
  // Prefer the owner's Home Chat if more than one is listed.
  const home = open.find((c) => c.homeOf === "owner") ?? open[0];
  return home ? bareChatId(home.id as string) : null;
}

/** Build the orca CLI invocation that delivers one message. Pure function. */
export function buildOrcaCommand(cfg: BridgeConfig, chatId: string | null, subject: string, body: string): OrcaCommand {
  const o = cfg.orca;
  if (o.method === "agent") {
    if (!chatId) throw new Error("agent method needs a chat id");
    // `orca agent send` has no stdin/file option, so the text goes on the command line.
    const text = `${subject}\n\n${body}`;
    return { bin: o.bin, args: ["agent", "send", `orca_session_id:${bareChatId(chatId)}`, "--text", text, "--json"], stdin: "" };
  }
  const args = ["orchestration", "send"];
  if (o.from) args.push("--from", o.from);
  args.push("--to", `bot:${o.bot}`);
  if (chatId) args.push("--chat", bareChatId(chatId));
  args.push("--type", o.messageType, "--subject", subject, "--body-file", "-", "--json");
  return { bin: o.bin, args, stdin: body };
}

/**
 * Environment for the orca child: drop Orca session variables so the send is not
 * attributed to whatever agent session happened to start the bridge, and drop the token.
 */
export function childEnv(base: NodeJS.ProcessEnv, tokenEnvName: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (k === tokenEnvName) continue; // the orca CLI never needs the Discord token
    if (/^ORCA_(TERMINAL_HANDLE|AGENT_SESSION_ID|AGENT_SESSION_SPAWN_TOKEN|STRUCTURED_SESSION)$/.test(k)) continue;
    env[k] = v;
  }
  return env;
}

/** True if the CLI's JSON output says `"ok": false` (belt and braces next to the exit code). */
function reportsFailure(stdout: string): boolean {
  try {
    return (JSON.parse(stdout) as { ok?: unknown }).ok === false;
  } catch {
    return false;
  }
}

export function runOrca(cmd: OrcaCommand, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<OrcaResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd.bin, cmd.args, { env, stdio: ["pipe", "pipe", "pipe"], timeout: timeoutMs });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (err) => resolve({ ok: false, code: null, stdout, stderr: stderr + String(err) }));
    child.on("close", (code) => resolve({ ok: code === 0 && !reportsFailure(stdout), code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(cmd.stdin);
  });
}

/**
 * The orca CLI prints `{"ok": false, "error": {...}}` on failure; return a short,
 * log-safe description (code + message only).
 */
export function describeFailure(res: OrcaResult): string {
  try {
    const j = JSON.parse(res.stdout) as { ok?: boolean; error?: { code?: string; message?: string } };
    if (j.error) return `${j.error.code ?? "error"}: ${j.error.message ?? ""}`.slice(0, 500);
  } catch {
    /* not JSON */
  }
  return `exit ${res.code}: ${res.stderr.trim().slice(0, 500)}`;
}

export type OrcaRunner = (cmd: OrcaCommand, timeoutMs: number) => Promise<OrcaResult>;

/** The default chat: orca.chat, else (agent method) the bot's current Home Chat; null = let Orca pick. */
export async function resolveDefaultChat(cfg: BridgeConfig, run: OrcaRunner): Promise<string | null> {
  if (cfg.orca.chat || cfg.orca.method !== "agent") return cfg.orca.chat;
  const list = await run(buildListChatsCommand(cfg), cfg.orca.timeoutSeconds * 1000);
  if (!list.ok) throw new Error(`could not list chats of bot "${cfg.orca.bot}": ${describeFailure(list)}`);
  const home = pickHomeChat(list.stdout);
  if (!home) throw new Error(`bot "${cfg.orca.bot}" has no open Home Chat`);
  return home;
}

/** Send one message to a chat (null = the orchestration method's Home Chat). */
export async function sendToChat(
  cfg: BridgeConfig,
  run: OrcaRunner,
  chatId: string | null,
  subject: string,
  body: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await run(buildOrcaCommand(cfg, chatId, subject, body), cfg.orca.timeoutSeconds * 1000);
  return res.ok ? { ok: true } : { ok: false, error: describeFailure(res) };
}

// ---- Creating a chat -------------------------------------------------------------------------
//
// `orca orchestration send --chat new` needs a sender terminal, which launchd does not have, and a
// chat cannot be named as --from. A one-off bot automation can start a new chat from anywhere:
// create it (disabled, so it never fires on its schedule), run it once, read the run's chat id,
// rename the chat, and remove the automation again.

function parseJsonResult(stdout: string): Record<string, unknown> | null {
  try {
    const j = JSON.parse(stdout) as { result?: unknown };
    return j && typeof j.result === "object" && j.result !== null ? (j.result as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Pure function. */
export function buildCreateAutomationCommand(cfg: BridgeConfig, name: string, prompt: string): OrcaCommand {
  return {
    bin: cfg.orca.bin,
    args: ["automations", "create", "--name", name, "--bot", cfg.orca.bot, "--runs-in", "new", "--trigger", "weekly",
      "--disabled", "--prompt", prompt, "--json"],
    stdin: "",
  };
}

/** Pick the new automation's id out of `orca automations create --json`. Pure function. */
export function pickAutomationId(stdout: string): string | null {
  const a = parseJsonResult(stdout)?.automation as { id?: unknown } | undefined;
  return typeof a?.id === "string" ? a.id : null;
}

/** Pick the run id out of `orca automations run --json`. Pure function. */
export function pickRunId(stdout: string): string | null {
  const r = parseJsonResult(stdout);
  const id = r?.runId ?? (r?.run as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : null;
}

export type RunState = { state: "pending" } | { state: "ready"; chatId: string } | { state: "failed"; error: string };

/** Find one run in `orca automations runs --id <automation> --json`. Pure function. */
export function pickRunChat(stdout: string, runId: string): RunState {
  const runs = parseJsonResult(stdout)?.runs;
  if (!Array.isArray(runs)) return { state: "pending" };
  const run = (runs as { id?: unknown; status?: unknown; chatSessionId?: unknown; error?: unknown }[]).find((r) => r.id === runId);
  if (!run) return { state: "pending" };
  if (typeof run.chatSessionId === "string" && run.chatSessionId) return { state: "ready", chatId: run.chatSessionId };
  if (run.status === "failed" || run.status === "cancelled" || run.status === "skipped_precheck") {
    return { state: "failed", error: `automation run ${String(run.status)}${run.error ? `: ${JSON.stringify(run.error).slice(0, 200)}` : ""}` };
  }
  return { state: "pending" };
}

export interface CreateChatDeps {
  run: OrcaRunner;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  warn?: (msg: string) => void;
}

/**
 * Start a new chat on the bot, titled `title`, whose first turn is `intro`. Returns the chat id
 * ("chat:<id>"). Throws if the chat could not be created; the automation is removed either way.
 */
export async function createChat(cfg: BridgeConfig, title: string, intro: string, deps: CreateChatDeps): Promise<string> {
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
