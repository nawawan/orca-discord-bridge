import { describe, expect, it } from "vitest";
import type { OrcaCommand, OrcaResult } from "../../src/orca/runner.js";
import { sendToChat } from "../../src/orca/send.js";
import {
  followTurn,
  parseWait,
  pickPendingQuestion,
  pickRequestId,
  pickTurnError,
  type ChatEntry,
  type ReadResponse,
  type SendResponse,
  type WaitResponse,
  type WaitResult,
  type WaitState,
} from "../../src/orca/turn.js";
import { makeConfig } from "../helpers.js";

const json = <R extends SendResponse | WaitResponse | ReadResponse>(result: R["result"]) => JSON.stringify({ ok: true, result });
const SENT = json<SendResponse>({ status: "accepted", receipt: { orcaSessionId: "c", requestId: "r1", delivery: "admitted_submitted" } });
const wait = (result: Omit<WaitResult, "requestId">) => json<WaitResponse>({ requestId: "r1", ...result });
const chat = (entries: ChatEntry[]) => json<ReadResponse>({ orcaSessionId: "c", kind: "chat", entries, limited: false });
const user = (text: string): ChatEntry => ({ kind: "message", role: "user", text });
const error = (text: string): ChatEntry => ({ kind: "error", text });
const question = (text: string, pending = true): ChatEntry => ({ kind: "question", text, pending });
const CYBER = "API Error: Opus 4.8's safeguards flagged this message. Details: `[cyber]`";
const SUCCESS = wait({ status: "done", turn: "own", outcome: "success" });
const FAILURE = wait({ status: "done", turn: "own", outcome: "failure" });

describe("pickRequestId", () => {
  it("reads the receipt of agent send", () => {
    expect(pickRequestId(SENT)).toBe("r1");
    expect(pickRequestId('{"ok":true,"result":{}}')).toBeNull();
    expect(pickRequestId("not json")).toBeNull();
  });
  it("is passed on by sendToChat, for the agent method only", async () => {
    const run = async () => ({ ok: true, code: 0, stdout: SENT, stderr: "" });
    expect(await sendToChat(makeConfig(), run, "chat:c", "s", "b")).toEqual({ ok: true, requestId: "r1" });
    const orchestration = makeConfig({ orca: { method: "orchestration" } });
    expect(await sendToChat(orchestration, run, "chat:c", "s", "b")).toEqual({ ok: true, requestId: null });
  });
});

describe("parseWait", () => {
  it.each<[Omit<WaitResult, "requestId">, WaitState]>([
    [{ status: "done", turn: "own", outcome: "success" }, { state: "answered" }],
    [{ status: "done", turn: "shared", outcome: "failure" }, { state: "failed", shared: true }],
    [{ status: "done", turn: "own", outcome: "cancellation" }, { state: "stopped", shared: false }],
    [{ status: "refused", reason: "rejected_before_turn" }, { state: "failed", shared: false }],
    [{ status: "unproven", reason: "interrupted" }, { state: "failed", shared: false }],
    [{ status: "unproven", reason: "unverifiable" }, { state: "failed", shared: false }],
    [{ status: "unproven", reason: "unread" }, { state: "unreadable", why: "unproven unread" }],
    [{ status: "unproven", reason: "superseded" }, { state: "untracked", why: "unproven superseded" }],
    [{ status: "unproven", reason: "host_stopped" }, { state: "unreadable", why: "unproven host_stopped" }],
    [{ status: "fenced", reason: "context_replaced" }, { state: "untracked", why: "fenced context_replaced" }],
    [{ status: "timed_out", stage: "queued" }, { state: "running", question: false }],
    [{ status: "timed_out", stage: "turn_running", blockedOn: "question" }, { state: "running", question: true }],
  ])("%j", (result, expected) => {
    expect(parseWait(wait(result))).toEqual(expected);
  });
  it("treats missing output as unreadable", () => {
    expect(parseWait("")).toEqual({ state: "unreadable", why: "no result" });
  });
});

describe("pickTurnError", () => {
  it("takes the errors of this message's turn only", () => {
    const entries: ChatEntry[] = [user("id 1"), error("old"), user("id 2"), user("joined"), error("a"), { kind: "message", role: "assistant", text: "x" }, error("b"), user("id 3"), error("later")];
    expect(pickTurnError(chat(entries), "id 2")).toBe("a\nb");
  });
  it("is empty when the message or an error is missing", () => {
    expect(pickTurnError(chat([user("id 1"), error("old")]), "id 2")).toBe("");
    expect(pickTurnError(chat([user("id 2")]), "id 2")).toBe("");
    expect(pickTurnError("", "id 2")).toBe("");
  });
});

describe("pickPendingQuestion", () => {
  it("ignores answered questions", () => {
    expect(pickPendingQuestion(chat([question("old", false)]))).toBe("");
    expect(pickPendingQuestion(chat([question("q")]))).toBe("q");
  });
});

describe("followTurn", () => {
  /** Answers each `agent wait` with the next of `waits` (the last one repeats). */
  const follow = async (waits: string[], entries: ChatEntry[] = []) => {
    const cmds: OrcaCommand[] = [];
    let clock = 0;
    let i = 0;
    const run = async (cmd: OrcaCommand): Promise<OrcaResult> => {
      cmds.push(cmd);
      clock += 60_000;
      const stdout = cmd.args[1] === "wait" ? waits[Math.min(i++, waits.length - 1)]! : chat(entries);
      return { ok: true, code: 0, stdout, stderr: "" };
    };
    const end = await followTurn(makeConfig(), "chat:c", "r1", "id 1", { run, now: () => clock, sleep: async () => {} });
    return { end, cmds };
  };

  it("keeps waiting while the turn is queued or running, then reports success without reading the chat", async () => {
    const running = wait({ status: "timed_out", stage: "turn_running" });
    const { end, cmds } = await follow([running, running, SUCCESS]);
    expect(end).toEqual({ state: "answered" });
    expect(cmds.map((c) => c.args)).toEqual(Array(3).fill(["agent", "wait", "r1", "--timeout", "60", "--json"]));
  });
  it("gives the reason of a failure", async () => {
    expect((await follow([FAILURE], [user("id 1"), error(CYBER)])).end).toEqual({ state: "failed", reason: "safeguard", shared: false });
    expect((await follow([FAILURE], [user("id 1"), error("API Error: 500")])).end).toMatchObject({ reason: "error" });
    expect((await follow([FAILURE])).end).toMatchObject({ reason: "unknown" });
  });
  it("reports a turn stopped at a safeguard question, but not at any other question", async () => {
    const asking = wait({ status: "timed_out", stage: "turn_running", blockedOn: "question" });
    expect((await follow([asking], [question("Opus 5.5's safeguards flagged this session.")])).end).toMatchObject({ reason: "safeguard-question" });
    expect((await follow([asking, SUCCESS], [question("Which colour?")])).end).toEqual({ state: "answered" });
  });
  it("survives a restart of Orca, but does not ask forever", async () => {
    expect((await follow(["", "", FAILURE])).end).toMatchObject({ state: "failed" });
    expect((await follow([""])).end).toMatchObject({ state: "untracked" });
    expect((await follow([wait({ status: "timed_out", stage: "queued" })])).end).toMatchObject({ state: "untracked" });
  });
});
