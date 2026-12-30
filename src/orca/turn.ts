import { classifyError, FailureReason } from "../domain/turn-failure.js";
import { bareChatId, parseResult } from "./chats.js";
import type { OrcaConfig } from "./config.js";
import { describeFailure, type OrcaCommand, type OrcaResponse, type OrcaRunner } from "./runner.js";

/** One `orca agent wait`. A turn stopped at a question is only noticed when the wait runs out, so keep it short. */
const WAIT_SECONDS = 60;
/** The CLI itself waits up to 10 s longer than asked. */
const WAIT_GRACE_MS = 20_000;
const RETRY_MS = 30_000;
/** Consecutive waits without a usable answer (for example while Orca restarts) before giving up. */
const MAX_UNREADABLE = 10;
const MAX_FOLLOW_MS = 24 * 60 * 60_000;

/** `orca agent send --json` */
export type SendResponse = OrcaResponse<{
  status: "accepted";
  receipt: { orcaSessionId: string; requestId: string; delivery: "admitted_queued" | "admitted_submitted" };
}>;

export const WaitStatus = {
  Done: "done",
  TimedOut: "timed_out",
  Refused: "refused",
  Unproven: "unproven",
  Fenced: "fenced",
} as const;
export type WaitStatus = (typeof WaitStatus)[keyof typeof WaitStatus];

/** Whether this message opened the turn, or joined one another message opened. */
export const WaitTurn = {
  Own: "own",
  Shared: "shared",
} as const;
export type WaitTurn = (typeof WaitTurn)[keyof typeof WaitTurn];

export const WaitOutcome = {
  Success: "success",
  Failure: "failure",
  Cancellation: "cancellation",
} as const;
export type WaitOutcome = (typeof WaitOutcome)[keyof typeof WaitOutcome];

/** What a running turn needs a person for. */
export const WaitBlocker = {
  Permission: "permission",
  Question: "question",
} as const;
export type WaitBlocker = (typeof WaitBlocker)[keyof typeof WaitBlocker];

/** The reasons of an unproven wait that are told apart here; Orca has more. */
export const UnprovenReason = {
  Interrupted: "interrupted",
  Unverifiable: "unverifiable",
  Unread: "unread",
  HostStopped: "host_stopped",
} as const;
export type UnprovenReason = (typeof UnprovenReason)[keyof typeof UnprovenReason];

/** `orca agent wait --json` */
export type WaitResponse = OrcaResponse<WaitResult>;
export type WaitResult = {
  requestId: string;
  /** Missing when Orca has no receipt for the request. */
  orcaSessionId?: string;
  status: WaitStatus;
  /** Only when done. */
  turn?: WaitTurn;
  /** Only when done. */
  outcome?: WaitOutcome;
  /** Only when timed out. */
  stage?: "queued" | "submitted" | "turn_running";
  /** Only when timed out while the turn waits for a person. */
  blockedOn?: WaitBlocker;
  /** Only when refused, unproven (see UnprovenReason) or fenced. */
  reason?: string;
  /** Only when refused, and not always then. */
  message?: string;
};

export const EntryKind = {
  Message: "message",
  Error: "error",
  Tool: "tool",
  Approval: "approval",
  Question: "question",
} as const;
export type EntryKind = (typeof EntryKind)[keyof typeof EntryKind];

export const EntryRole = {
  User: "user",
  Assistant: "assistant",
  System: "system",
} as const;
export type EntryRole = (typeof EntryRole)[keyof typeof EntryRole];

/** `orca agent read --json`, for a chat */
export type ReadResponse = OrcaResponse<{ orcaSessionId: string; kind: "chat"; entries: ChatEntry[]; limited: boolean }>;
/** One item of the chat's history. `shortened` is set when Orca cut the entry. */
export type ChatEntry = { shortened?: boolean } & (
  | { kind: typeof EntryKind.Message; role: EntryRole; text: string }
  | { kind: typeof EntryKind.Error; text: string }
  | { kind: typeof EntryKind.Tool; name: string; state: string }
  | { kind: typeof EntryKind.Approval | typeof EntryKind.Question; text: string; pending: boolean }
);

/** Pick the request id out of `orca agent send --json`. Pure function. */
export function pickRequestId(stdout: string): string | null {
  const requestId = parseResult<SendResponse>(stdout)?.receipt?.requestId;
  return typeof requestId === "string" ? requestId : null;
}

/** How a turn stands, as far as Orca tells. */
export const TurnState = {
  Answered: "answered",
  Failed: "failed",
  /** Someone stopped it. */
  Stopped: "stopped",
  Running: "running",
  /** Orca will never say how it ended, or it was taken over by something the person did. */
  Untracked: "untracked",
  /** No usable answer this time; asking again may help. */
  Unreadable: "unreadable",
} as const;
export type TurnState = (typeof TurnState)[keyof typeof TurnState];

export type WaitState =
  | { state: typeof TurnState.Answered }
  | { state: typeof TurnState.Failed; shared: boolean }
  | { state: typeof TurnState.Stopped; shared: boolean }
  | { state: typeof TurnState.Running; question: boolean }
  | { state: typeof TurnState.Untracked; why: string }
  | { state: typeof TurnState.Unreadable; why: string };

const NO_RESULT = "no result";

/** Read the output of `orca agent wait --json`, whose exit code is not 0 for most states. Pure function. */
export function parseWait(stdout: string): WaitState {
  const r = parseResult<WaitResponse>(stdout);
  const why = [r?.status, r?.outcome ?? r?.reason].filter((v) => typeof v === "string").join(" ");
  switch (r?.status) {
    case WaitStatus.Done: {
      const shared = r.turn === WaitTurn.Shared;
      if (r.outcome === WaitOutcome.Success) return { state: TurnState.Answered };
      if (r.outcome === WaitOutcome.Failure) return { state: TurnState.Failed, shared };
      if (r.outcome === WaitOutcome.Cancellation) return { state: TurnState.Stopped, shared };
      return { state: TurnState.Untracked, why };
    }
    case WaitStatus.TimedOut:
      return { state: TurnState.Running, question: r.blockedOn === WaitBlocker.Question };
    case WaitStatus.Refused:
      return { state: TurnState.Failed, shared: false };
    case WaitStatus.Unproven:
      // The agent died in the middle of the turn, or Orca lost sight of it: no answer is coming.
      if (r.reason === UnprovenReason.Interrupted || r.reason === UnprovenReason.Unverifiable) return { state: TurnState.Failed, shared: false };
      if (r.reason === UnprovenReason.Unread || r.reason === UnprovenReason.HostStopped) return { state: TurnState.Unreadable, why };
      return { state: TurnState.Untracked, why };
    case WaitStatus.Fenced:
      return { state: TurnState.Untracked, why };
    default:
      return { state: TurnState.Unreadable, why: why || NO_RESULT };
  }
}

function parseEntries(stdout: string): ChatEntry[] {
  const entries = parseResult<ReadResponse>(stdout)?.entries;
  return Array.isArray(entries) ? entries : [];
}

const textOf = (e: ChatEntry | undefined) => (e && "text" in e && typeof e.text === "string" ? e.text : "");

/**
 * The error that ended the turn of the message containing `marker`, from `orca agent read --json`:
 * the first errors after it, up to the next message. Empty if there are none. Pure function.
 */
export function pickTurnError(stdout: string, marker: string): string {
  const entries = parseEntries(stdout);
  const isUser = (e: ChatEntry) => e.kind === EntryKind.Message && e.role === EntryRole.User;
  const start = entries.findIndex((e) => isUser(e) && textOf(e).includes(marker));
  if (start < 0) return "";
  const after = entries.slice(start + 1);
  const first = after.findIndex((e) => e.kind === EntryKind.Error);
  if (first < 0) return "";
  const rest = after.slice(first);
  const next = rest.findIndex(isUser);
  return rest
    .slice(0, next < 0 ? undefined : next)
    .filter((e) => e.kind === EntryKind.Error)
    .map(textOf)
    .join("\n");
}

/** The question the chat is waiting on, from `orca agent read --json`. Pure function. */
export function pickPendingQuestion(stdout: string): string {
  return textOf(parseEntries(stdout).filter((e) => e.kind === EntryKind.Question && e.pending === true).at(-1));
}

export type TurnEnd =
  | { state: typeof TurnState.Answered }
  | { state: typeof TurnState.Failed; reason: FailureReason; shared: boolean }
  | { state: typeof TurnState.Untracked; why: string };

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
    if (st.state === TurnState.Answered || st.state === TurnState.Untracked) return st;
    if (st.state === TurnState.Stopped) return { state: TurnState.Failed, reason: FailureReason.Stopped, shared: st.shared };
    if (st.state === TurnState.Failed) {
      return { state: TurnState.Failed, reason: classifyError(pickTurnError(await readChat(), marker)), shared: st.shared };
    }
    if (st.state === TurnState.Running) {
      unreadable = 0;
      if (st.question && classifyError(pickPendingQuestion(await readChat())) === FailureReason.Safeguard) {
        return { state: TurnState.Failed, reason: FailureReason.SafeguardQuestion, shared: false };
      }
      continue;
    }
    unreadable += 1;
    if (unreadable >= MAX_UNREADABLE) {
      return { state: TurnState.Untracked, why: st.why === NO_RESULT ? describeFailure(res) : st.why };
    }
    await sleep(RETRY_MS);
  }
  return { state: TurnState.Untracked, why: "still running after 24 h" };
}
