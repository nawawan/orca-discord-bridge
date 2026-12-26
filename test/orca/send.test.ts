import { describe, expect, it } from "vitest";
import { buildOrcaCommand } from "../../src/orca/send.js";
import { makeConfig } from "../helpers.js";

describe("buildOrcaCommand", () => {
  it("uses orca agent send to the resolved chat by default", () => {
    const cmd = buildOrcaCommand(makeConfig(), "chat:abc-123", "subj", "body text");
    expect(cmd.bin).toBe("/Applications/Orca.app/Contents/Resources/bin/orca");
    expect(cmd.args).toEqual(["agent", "send", "orca_session_id:abc-123", "--text", "subj\n\nbody text", "--json"]);
  });

  it("refuses the agent method without a chat", () => {
    expect(() => buildOrcaCommand(makeConfig(), null, "s", "b")).toThrow();
  });

  it("supports orchestration send with the body on stdin", () => {
    const cfg = makeConfig({ orca: { method: "orchestration", from: "term_x" } });
    const cmd = buildOrcaCommand(cfg, null, "subj", "body text");
    expect(cmd.args).toEqual([
      "orchestration", "send", "--from", "term_x", "--to", "bot:alice", "--type", "handoff",
      "--subject", "subj", "--body-file", "-", "--json",
    ]);
    expect(cmd.stdin).toBe("body text");
  });

  it("passes a configured chat to orchestration send", () => {
    const cmd = buildOrcaCommand(makeConfig({ orca: { method: "orchestration" } }), "chat:abc", "s", "b");
    expect(cmd.args).toContain("--chat");
    expect(cmd.args[cmd.args.indexOf("--chat") + 1]).toBe("abc");
  });
});
