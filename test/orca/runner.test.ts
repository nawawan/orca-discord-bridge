import { describe, expect, it } from "vitest";
import { childEnv, describeFailure } from "../../src/orca/runner.js";

describe("describeFailure", () => {
  it("reports the CLI's JSON error code and message", () => {
    const res = { ok: false, code: 1, stderr: "", stdout: JSON.stringify({ ok: false, error: { code: "agent_unknown", message: "No agent" } }) };
    expect(describeFailure(res)).toBe("agent_unknown: No agent");
  });
});

describe("childEnv", () => {
  it("drops the Discord token and Orca session identity", () => {
    const env = childEnv(
      { PATH: "/bin", DISCORD_BOT_TOKEN: "x", ORCA_TERMINAL_HANDLE: "t", ORCA_AGENT_SESSION_ID: "s", HOME: "/h" },
      "DISCORD_BOT_TOKEN",
    );
    expect(env).toEqual({ PATH: "/bin", HOME: "/h" });
  });
});
