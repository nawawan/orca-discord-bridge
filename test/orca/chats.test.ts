import { describe, expect, it } from "vitest";
import {
  createChat,
  pickHomeChat,
  pickChatCreation,
  type ChatRow,
  type CreateAutomationResponse,
  type ListRunsResponse,
  type RunAutomationResponse,
  type AutomationRunStatus,
} from "../../src/orca/chats.js";
import type { OrcaCommand, OrcaResult } from "../../src/orca/runner.js";
import { makeConfig } from "../helpers.js";

describe("pickHomeChat", () => {
  const out = (chats: ChatRow[]) => JSON.stringify({ ok: true, result: { bot: "alice", chats } });

  it("picks the open owner Home Chat", () => {
    expect(
      pickHomeChat(
        out([
          { id: "old", home: true, closed: true },
          { id: "other", home: false, closed: false },
          { id: "home-1", home: true, homeOf: "owner", closed: false },
        ]),
      ),
    ).toBe("home-1");
  });

  it("returns null when there is no open Home Chat or the output is not JSON", () => {
    expect(pickHomeChat(out([{ id: "x", home: false, closed: false }]))).toBeNull();
    expect(pickHomeChat("not json")).toBeNull();
  });
});

describe("createChat", () => {
  type FakeResult =
    | CreateAutomationResponse["result"]
    | RunAutomationResponse["result"]
    | ListRunsResponse["result"]
    | { applied: boolean; removed: boolean };
  const ok = (result: FakeResult): OrcaResult => ({ ok: true, code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const cfg = makeConfig({ orca: { timeoutSeconds: 5 } });

  function fakeOrca(runsReplies: OrcaResult[], overrides: Partial<Record<string, OrcaResult>> = {}) {
    const calls: string[][] = [];
    const run = async (cmd: OrcaCommand): Promise<OrcaResult> => {
      calls.push(cmd.args);
      const verb = cmd.args.slice(0, 2).join(" ");
      if (overrides[verb]) return overrides[verb]!;
      if (verb === "automations create") return ok({ automation: { id: "auto-1" } });
      if (verb === "automations run") return ok({ run: { id: "run-1" }, runId: "run-1" });
      if (verb === "automations runs") return runsReplies.shift() ?? ok({ runs: [] });
      return ok({ applied: true, removed: true });
    };
    return { run, calls };
  }

  it("creates, waits for the chat id, renames, and removes the automation", async () => {
    const { run, calls } = fakeOrca([
      ok({ runs: [{ id: "run-1", status: "pending", chatSessionId: null }] }),
      ok({ runs: [{ id: "run-1", status: "dispatched", chatSessionId: "f7cf0c05" }] }),
    ]);
    const chat = await createChat(cfg, "Discord #dev", "intro", { run, sleep: async () => {} });
    expect(chat).toBe("chat:f7cf0c05");
    expect(calls[0]).toEqual(["automations", "create", "--name", "Discord #dev", "--bot", "alice", "--runs-in", "new",
      "--trigger", "weekly", "--disabled", "--prompt", "intro", "--json"]);
    expect(calls.map((c) => c.slice(0, 2).join(" "))).toEqual([
      "automations create", "automations run", "automations runs", "automations runs", "chat rename", "automations remove",
    ]);
    expect(calls[4]).toEqual(["chat", "rename", "--session", "f7cf0c05", "--name", "Discord #dev", "--json"]);
  });

  it("removes the automation and throws when the run fails", async () => {
    const { run, calls } = fakeOrca([ok({ runs: [{ id: "run-1", status: "failed", chatSessionId: null, error: "x" }] })]);
    await expect(createChat(cfg, "t", "i", { run, sleep: async () => {} })).rejects.toThrow(/failed/);
    expect(calls.at(-1)!.slice(0, 2)).toEqual(["automations", "remove"]);
  });

  it.each<AutomationRunStatus>(["dispatch_failed", "skipped_precheck", "skipped_missed", "skipped_unavailable", "skipped_needs_interactive_auth"])(
    "gives up at once with the reason when the run ends as %s",
    async (status) => {
      let t = 0;
      const deps = { sleep: async () => void (t += 1000), now: () => t };
      const failedRun = (error: string | null) => fakeOrca([ok({ runs: [{ id: "run-1", status, chatSessionId: null, error }] })]).run;
      await expect(createChat(cfg, "t", "i", { ...deps, run: failedRun("no host") })).rejects.toThrow(
        new Error(`automation run ${status}: "no host"`),
      );
      await expect(createChat(cfg, "t", "i", { ...deps, run: failedRun(null) })).rejects.toThrow(new Error(`automation run ${status}`));
      expect(t).toBe(0);
    },
  );

  it.each<AutomationRunStatus>(["pending", "dispatching", "dispatched"])("keeps waiting while the run is %s", (status) => {
    const stdout = JSON.stringify({ result: { runs: [{ id: "r", status, chatSessionId: null, error: null }] } });
    expect(pickChatCreation(stdout, "r")).toEqual({ state: "pending" });
  });

  it("times out if no chat appears", async () => {
    let t = 0;
    const { run, calls } = fakeOrca([]);
    await expect(createChat(cfg, "t", "i", { run, sleep: async () => void (t += 1000), now: () => t })).rejects.toThrow(/within 5s/);
    expect(calls.at(-1)!.slice(0, 2)).toEqual(["automations", "remove"]);
  });

  it("throws without running anything when the automation cannot be created", async () => {
    const fail: OrcaResult = { ok: false, code: 1, stdout: JSON.stringify({ ok: false, error: { code: "x", message: "nope" } }), stderr: "" };
    const { run, calls } = fakeOrca([], { "automations create": fail });
    await expect(createChat(cfg, "t", "i", { run })).rejects.toThrow(/x: nope/);
    expect(calls).toHaveLength(1);
  });

  it("a rename failure only warns", async () => {
    const warnings: string[] = [];
    const { run } = fakeOrca([ok({ runs: [{ id: "run-1", status: "dispatched", chatSessionId: "abc" }] })], {
      "chat rename": { ok: false, code: 1, stdout: "", stderr: "denied" },
    });
    expect(await createChat(cfg, "t", "i", { run, warn: (m) => warnings.push(m) })).toBe("chat:abc");
    expect(warnings[0]).toMatch(/could not rename/);
  });

  it("pickChatCreation ignores other runs and unknown output", () => {
    expect(pickChatCreation("not json", "r")).toEqual({ state: "pending" });
    expect(pickChatCreation(JSON.stringify({ result: { runs: [{ id: "other", chatSessionId: "x" }] } }), "r")).toEqual({ state: "pending" });
  });
});
