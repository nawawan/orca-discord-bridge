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

/** `orca bot chats --json` */
export type ListChatsResponse = OrcaResponse<{ bot: string; chats: ChatRow[] }>;
export type ChatRow = {
  id: string;
  home: boolean;
  /** Only on a Home Chat: whose it is, e.g. "owner". */
  homeOf?: string;
  closed: boolean;
};

/** `orca automations create --json` */
export type CreateAutomationResponse = OrcaResponse<{ automation?: { id: string } }>;

/** `orca automations run --json` */
export type RunAutomationResponse = OrcaResponse<{ runId?: string; run?: { id: string } }>;

/** Orca's own status of an automation run, as `orca automations runs` prints it. For the new chat, see ChatCreationState. */
export const AutomationRunStatus = {
  Pending: "pending",
  Dispatching: "dispatching",
  Dispatched: "dispatched",
  Completed: "completed",
  DispatchFailed: "dispatch_failed",
  SkippedPrecheck: "skipped_precheck",
  SkippedMissed: "skipped_missed",
  SkippedUnavailable: "skipped_unavailable",
  SkippedNeedsInteractiveAuth: "skipped_needs_interactive_auth",
  // Not in the list of the Orca version checked (December 2026); still handled in case another version sends them.
  Failed: "failed",
  Cancelled: "cancelled",
} as const;
export type AutomationRunStatus = (typeof AutomationRunStatus)[keyof typeof AutomationRunStatus];

/** The run is over and did not succeed. */
const FAILED_AUTOMATION_RUN_STATUSES: readonly AutomationRunStatus[] = [
  AutomationRunStatus.DispatchFailed,
  AutomationRunStatus.SkippedPrecheck,
  AutomationRunStatus.SkippedMissed,
  AutomationRunStatus.SkippedUnavailable,
  AutomationRunStatus.SkippedNeedsInteractiveAuth,
  AutomationRunStatus.Failed,
  AutomationRunStatus.Cancelled,
];

/** `orca automations runs --json` */
export type ListRunsResponse = OrcaResponse<{ runs: AutomationRunRow[] }>;
export type AutomationRunRow = {
  id: string;
  status: AutomationRunStatus;
  /** Not set until the run has opened its chat. */
  chatSessionId?: string | null;
  /** Why the run failed, as text. null if it did not. */
  error?: string | null;
};

/** The `result` of a command's output, or null if there is none. */
export function parseResult<R extends OrcaResponse<object>>(stdout: string): R["result"] | null {
  try {
    const j = JSON.parse(stdout) as R | null;
    return j && typeof j.result === "object" && j.result !== null ? j.result : null;
  } catch {
    return null;
  }
}

/** Pick the open Home Chat id out of `orca bot chats --json` output. Pure function. */
export function pickHomeChat(json: string): string | null {
  const chats = parseResult<ListChatsResponse>(json)?.chats;
  if (!Array.isArray(chats)) return null;
  const open = chats.filter((c) => c.home === true && c.closed !== true && typeof c.id === "string");
  // Prefer the owner's Home Chat if more than one is listed.
  const home = open.find((c) => c.homeOf === "owner") ?? open[0];
  return home ? bareChatId(home.id) : null;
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
  const a = parseResult<CreateAutomationResponse>(stdout)?.automation;
  return typeof a?.id === "string" ? a.id : null;
}

/** Pick the run id out of `orca automations run --json`. Pure function. */
export function pickRunId(stdout: string): string | null {
  const r = parseResult<RunAutomationResponse>(stdout);
  const id = r?.runId ?? r?.run?.id;
  return typeof id === "string" ? id : null;
}

/** How far the bridge is with creating a chat. Worked out from the run's chat id and AutomationRunStatus; Orca never sends it. */
export const ChatCreationState = {
  Pending: "pending",
  Ready: "ready",
  Failed: "failed",
} as const;
export type ChatCreationState = (typeof ChatCreationState)[keyof typeof ChatCreationState];

export type ChatCreation =
  | { state: typeof ChatCreationState.Pending }
  | { state: typeof ChatCreationState.Ready; chatId: string }
  | { state: typeof ChatCreationState.Failed; error: string };

/** Tell from one run in `orca automations runs --id <automation> --json` how its chat is coming along. Pure function. */
export function pickChatCreation(stdout: string, runId: string): ChatCreation {
  const runs = parseResult<ListRunsResponse>(stdout)?.runs;
  if (!Array.isArray(runs)) return { state: ChatCreationState.Pending };
  const run = runs.find((r) => r.id === runId);
  if (!run) return { state: ChatCreationState.Pending };
  if (typeof run.chatSessionId === "string" && run.chatSessionId) return { state: ChatCreationState.Ready, chatId: run.chatSessionId };
  if (FAILED_AUTOMATION_RUN_STATUSES.includes(run.status)) {
    return { state: ChatCreationState.Failed, error: `automation run ${String(run.status)}${run.error ? `: ${JSON.stringify(run.error).slice(0, 200)}` : ""}` };
  }
  return { state: ChatCreationState.Pending };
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
      const st: ChatCreation = runs.ok ? pickChatCreation(runs.stdout, runId) : { state: ChatCreationState.Pending };
      if (st.state === ChatCreationState.Ready) chatId = st.chatId;
      else if (st.state === ChatCreationState.Failed) throw new Error(st.error);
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
