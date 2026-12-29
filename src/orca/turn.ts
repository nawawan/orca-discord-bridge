import { classifyError, type FailureReason } from "../domain/turn-failure.js";
import { bareChatId } from "./chats.js";
import type { OrcaConfig } from "./config.js";
import { describeFailure, type OrcaCommand, type OrcaRunner } from "./runner.js";

/** One `orca agent wait`. A turn stopped at a question is only noticed when the wait runs out, so keep it short. */
const WAIT_SECONDS = 60;
/** The CLI itself waits up to 10 s longer than asked. */
const WAIT_GRACE_MS = 20_000;
const RETRY_MS = 30_000;
/** Consecutive waits without a usable answer (for example while Orca restarts) before giving up. */
const MAX_UNREADABLE = 10;
const MAX_FOLLOW_MS = 24 * 60 * 60_000;

/** Pick the request id out of `orca agent send --json`. Pure function. */
export function pickRequestId(stdout: string): string | null {
  const receipt = parseResult(stdout)?.receipt as { requestId?: unknown } | undefined;
  return typeof receipt?.requestId === "string" ? receipt.requestId : null;
}

function parseResult(stdout: string): Record<string, unknown> | null {
  try {
    const result = (JSON.parse(stdout) as { result?: unknown } | null)?.result;
    return typeof result === "object" && result !== null ? (result as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export type WaitState =
  | { state: "answered" }
  | { state: "failed"; shared: boolean }
  | { state: "stopped"; shared: boolean }
  | { state: "running"; question: boolean }
  /** Orca will never say how it ended, or it was taken over by something the person did. */
  | { state: "untracked"; why: string }
  /** No usable answer this time; asking again may help. */
  | { state: "unreadable"; why: string };

/** Read the output of `orca agent wait --json`, whose exit code is not 0 for most states. Pure function. */
export function parseWait(stdout: string): WaitState {
  const r = parseResult(stdout);
  const why = [r?.status, r?.outcome ?? r?.reason].filter((v) => typeof v === "string").join(" ");
  switch (r?.status) {
    case "done": {
      const shared = r.turn === "shared";
      if (r.outcome === "success") return { state: "answered" };
      if (r.outcome === "failure") return { state: "failed", shared };
      if (r.outcome === "cancellation") return { state: "stopped", shared };
      return { state: "untracked", why };
    }
    case "timed_out":
      return { state: "running", question: r.blockedOn === "question" };
    case "refused":
      return { state: "failed", shared: false };
    case "unproven":
      // The agent died in the middle of the turn, or Orca lost sight of it: no answer is coming.
      if (r.reason === "interrupted" || r.reason === "unverifiable") return { state: "failed", shared: false };
      if (r.reason === "unread" || r.reason === "host_stopped") return { state: "unreadable", why };
      return { state: "untracked", why };
    case "fenced":
      return { state: "untracked", why };
    default:
      return { state: "unreadable", why: why || "no result" };
  }
}

type Entry = { kind?: unknown; role?: unknown; text?: unknown; pending?: unknown };

function parseEntries(stdout: string): Entry[] {
  const entries = parseResult(stdout)?.entries;
  return Array.isArray(entries) ? (entries as Entry[]) : [];
}

const textOf = (e: Entry | undefined) => (typeof e?.text === "string" ? e.text : "");

/**
 * The error that ended the turn of the message containing `marker`, from `orca agent read --json`:
 * the first errors after it, up to the next message. Empty if there are none. Pure function.
 */
export function pickTurnError(stdout: string, marker: string): string {
  const entries = parseEntries(stdout);
  const isUser = (e: Entry) => e.kind === "message" && e.role === "user";
  const start = entries.findIndex((e) => isUser(e) && textOf(e).includes(marker));
  if (start < 0) return "";
  const after = entries.slice(start + 1);
  const first = after.findIndex((e) => e.kind === "error");
  if (first < 0) return "";
  const rest = after.slice(first);
  const next = rest.findIndex(isUser);
  return rest
    .slice(0, next < 0 ? undefined : next)
    .filter((e) => e.kind === "error")
    .map(textOf)
    .join("\n");
}

/** The question the chat is waiting on, from `orca agent read --json`. Pure function. */
export function pickPendingQuestion(stdout: string): string {
  return textOf(parseEntries(stdout).filter((e) => e.kind === "question" && e.pending === true).at(-1));
}

export type TurnEnd =
  | { state: "answered" }
  | { state: "failed"; reason: FailureReason; shared: boolean }
  | { state: "untracked"; why: string };

export type FollowDeps = {
  run: OrcaRunner;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/**
 * Wait until the turn that took one `orca agent send` ends, or stops at a safeguard question.
 * `marker` is text that only this message contains; it finds the message in the chat's history.
 */
export async function followTurn(
  cfg: OrcaConfig,
  chatId: string,
  requestId: string,
  marker: string,
  deps: FollowDeps,
): Promise<TurnEnd> {
  const { run } = deps;
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const o = (args: string[]): OrcaCommand => ({ bin: cfg.orca.bin, args: ["agent", ...args, "--json"], stdin: "" });
  const readChat = async () =>
    (await run(o(["read", `orca_session_id:${bareChatId(chatId)}`, "--limit", "100"]), cfg.orca.timeoutSeconds * 1000)).stdout;

  const deadline = now() + MAX_FOLLOW_MS;
  let unreadable = 0;
  while (now() < deadline) {
    const res = await run(o(["wait", requestId, "--timeout", String(WAIT_SECONDS)]), WAIT_SECONDS * 1000 + WAIT_GRACE_MS);
    const st = parseWait(res.stdout);
    if (st.state === "answered" || st.state === "untracked") return st;
    if (st.state === "stopped") return { state: "failed", reason: "stopped", shared: st.shared };
    if (st.state === "failed") {
      return { state: "failed", reason: classifyError(pickTurnError(await readChat(), marker)), shared: st.shared };
    }
    if (st.state === "running") {
      unreadable = 0;
      if (st.question && classifyError(pickPendingQuestion(await readChat())) === "safeguard") {
        return { state: "failed", reason: "safeguard-question", shared: false };
      }
      continue;
    }
    unreadable += 1;
    if (unreadable >= MAX_UNREADABLE) {
      return { state: "untracked", why: st.why === "no result" ? describeFailure(res) : st.why };
    }
    await sleep(RETRY_MS);
  }
  return { state: "untracked", why: "still running after 24 h" };
}
