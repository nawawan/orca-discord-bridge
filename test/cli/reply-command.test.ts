import { describe, expect, it } from "vitest";
import { buildReplyCommand } from "../../src/cli/reply-command.js";

describe("buildReplyCommand", () => {
  it("makes every path absolute, so it works from any working directory", () => {
    const cmd = buildReplyCommand("/usr/local/bin/node", "dist/cli/main.js", "config.json");
    const parts = cmd.split(" ");
    expect(parts[0]).toBe("/usr/local/bin/node");
    expect(parts[1]!.startsWith("/")).toBe(true);
    expect(parts[1]!.endsWith("/dist/cli/main.js")).toBe(true);
    expect(parts.slice(2, 4)).toEqual(["reply", "--config"]);
    expect(parts[4]!.startsWith("/")).toBe(true);
  });
  it("quotes paths with spaces", () => {
    expect(buildReplyCommand("/n", "/a b/cli.js", "/c.json")).toBe("/n '/a b/cli.js' reply --config /c.json");
  });
});
