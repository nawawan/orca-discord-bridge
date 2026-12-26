import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../../src/cli/args.js";

describe("parseCliArgs", () => {
  it("accepts --config <path> and --config=<path>, before or after the command", () => {
    const expected = { help: false, cmd: "run", config: "a b.json", files: [], rest: [] };
    expect(parseCliArgs(["run", "--config", "a b.json"])).toEqual(expected);
    expect(parseCliArgs(["run", "--config=a b.json"])).toEqual(expected);
    expect(parseCliArgs(["--config", "a b.json", "run"])).toEqual(expected);
  });

  it("leaves config unset when the option is not given", () => {
    expect(parseCliArgs(["check-config"])).toEqual({ help: false, cmd: "check-config", config: undefined, files: [], rest: [] });
  });

  it("keeps the reply arguments in order, with - for stdin", () => {
    expect(parseCliArgs(["reply", "--config", "c.json", "1", "2", "-"])).toEqual({
      help: false,
      cmd: "reply",
      config: "c.json",
      files: [],
      rest: ["1", "2", "-"],
    });
  });

  it("collects every --file in order, wherever it stands", () => {
    const args = parseCliArgs(["reply", "--file", "a b.png", "1", "2", "-", "--file=c.csv"]);
    expect(args.files).toEqual(["a b.png", "c.csv"]);
    expect(args.rest).toEqual(["1", "2", "-"]);
  });

  it("rejects --file without a value or for another command", () => {
    expect(() => parseCliArgs(["reply", "1", "2", "--file"])).toThrow(/--file/);
    expect(() => parseCliArgs(["reply", "1", "2", "--file="])).toThrow(/--file/);
    expect(() => parseCliArgs(["run", "--file", "a.png"])).toThrow(/only for the reply command/);
  });

  it.each([["help"], ["--help"], ["-h"]])("recognises %s", (arg) => {
    expect(parseCliArgs([arg]).help).toBe(true);
  });

  it("has no command and no help for empty arguments", () => {
    expect(parseCliArgs([])).toEqual({ help: false, cmd: undefined, config: undefined, files: [], rest: [] });
  });

  it.each([[["run", "--config"]], [["run", "--config="]], [["run", "--config", "--help"]]])("rejects a missing --config value: %j", (argv) => {
    expect(() => parseCliArgs(argv)).toThrow(/--config/);
  });

  it("rejects an unknown option", () => {
    expect(() => parseCliArgs(["run", "--confg", "c.json"])).toThrow(/--confg/);
  });
});
