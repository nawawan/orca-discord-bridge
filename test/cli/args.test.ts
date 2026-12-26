import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../../src/cli/args.js";

describe("parseCliArgs", () => {
  it("accepts --config <path> and --config=<path>, before or after the command", () => {
    const expected = { help: false, cmd: "run", config: "a b.json", rest: [] };
    expect(parseCliArgs(["run", "--config", "a b.json"])).toEqual(expected);
    expect(parseCliArgs(["run", "--config=a b.json"])).toEqual(expected);
    expect(parseCliArgs(["--config", "a b.json", "run"])).toEqual(expected);
  });

  it("leaves config unset when the option is not given", () => {
    expect(parseCliArgs(["check-config"])).toEqual({ help: false, cmd: "check-config", config: undefined, rest: [] });
  });

  it("keeps the reply arguments in order, with - for stdin", () => {
    expect(parseCliArgs(["reply", "--config", "c.json", "1", "2", "-"])).toEqual({
      help: false,
      cmd: "reply",
      config: "c.json",
      rest: ["1", "2", "-"],
    });
  });

  it.each([["help"], ["--help"], ["-h"]])("recognises %s", (arg) => {
    expect(parseCliArgs([arg]).help).toBe(true);
  });

  it("has no command and no help for empty arguments", () => {
    expect(parseCliArgs([])).toEqual({ help: false, cmd: undefined, config: undefined, rest: [] });
  });

  it.each([[["run", "--config"]], [["run", "--config="]], [["run", "--config", "--help"]]])("rejects a missing --config value: %j", (argv) => {
    expect(() => parseCliArgs(argv)).toThrow(/--config/);
  });

  it("rejects an unknown option", () => {
    expect(() => parseCliArgs(["run", "--confg", "c.json"])).toThrow(/--confg/);
  });
});
