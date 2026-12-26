import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RotatingLogFile } from "../../src/platform/log-file.js";

const tempLog = () => join(mkdtempSync(join(tmpdir(), "odb-")), "logs", "bridge.log");
const read = (path: string) => readFileSync(path, "utf8");

describe("RotatingLogFile", () => {
  it("rotates by size and keeps a fixed number of old files", () => {
    const path = tempLog();
    const file = new RotatingLogFile(path, { maxBytes: 10, keep: 3 });
    for (const line of ["aaaa", "bbbb", "cccc", "dddd", "eeee", "ffff", "gggg", "hhhh", "iiii", "jjjj"]) file.write(line);
    expect(readdirSync(join(path, "..")).sort()).toEqual(["bridge.log", "bridge.log.1", "bridge.log.2", "bridge.log.3"]);
    expect([path, `${path}.1`, `${path}.2`, `${path}.3`].map(read)).toEqual(["iiii\njjjj\n", "gggg\nhhhh\n", "eeee\nffff\n", "cccc\ndddd\n"]);
  });
  it("counts what an earlier run wrote", () => {
    const path = tempLog();
    new RotatingLogFile(path, { maxBytes: 10, keep: 1 });
    writeFileSync(path, "12345678\n");
    new RotatingLogFile(path, { maxBytes: 10, keep: 1 }).write("new");
    expect(read(path)).toBe("new\n");
    expect(read(`${path}.1`)).toBe("12345678\n");
  });
  it("writes a line longer than the limit without rotating an empty file", () => {
    const path = tempLog();
    new RotatingLogFile(path, { maxBytes: 4, keep: 1 }).write("long line");
    expect(read(path)).toBe("long line\n");
    expect(existsSync(`${path}.1`)).toBe(false);
  });
  it("starts a new file if the log was moved away", () => {
    const path = tempLog();
    const file = new RotatingLogFile(path, { maxBytes: 100, keep: 1 });
    file.write("one");
    renameSync(path, `${path}.old`);
    file.write("two");
    expect(read(path)).toBe("two\n");
  });
});
