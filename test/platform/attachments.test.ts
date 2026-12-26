import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AttachmentError } from "../../src/domain/attachment.js";
import { readAttachments } from "../../src/platform/attachments.js";

const MIB = 1024 * 1024;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bridge-attachments-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function makeFile(name: string, size = 3): string {
  const path = join(dir, name);
  writeFileSync(path, "abc");
  truncateSync(path, size);
  return path;
}

async function failure(paths: string[]): Promise<string> {
  const err = await readAttachments(paths).then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(AttachmentError);
  return (err as AttachmentError).message;
}

describe("readAttachments", () => {
  it("reads files in order, named without their directory", async () => {
    const files = await readAttachments([makeFile("b.txt"), makeFile("画像 1.png", 2)]);
    expect(files.map((f) => [f.name, new TextDecoder().decode(f.data)])).toEqual([["b.txt", "abc"], ["画像 1.png", "ab"]]);
  });

  it("returns nothing for no paths", async () => {
    expect(await readAttachments([])).toEqual([]);
  });

  it("names a missing file", async () => {
    const path = join(dir, "missing.png");
    expect(await failure([makeFile("ok.txt"), path])).toBe(`cannot attach ${path}: no such file`);
  });

  it.skipIf(process.getuid?.() === 0)("names an unreadable file", async () => {
    const path = makeFile("secret.txt");
    chmodSync(path, 0o000);
    expect(await failure([path])).toBe(`cannot attach ${path}: permission denied`);
  });

  it("refuses a directory", async () => {
    const path = join(dir, "sub");
    mkdirSync(path);
    expect(await failure([path])).toBe(`cannot attach ${path}: not a regular file`);
  });

  it.skipIf(process.platform === "win32")("refuses a named pipe without hanging", async () => {
    const path = join(dir, "pipe");
    execFileSync("mkfifo", [path]);
    expect(await failure([path])).toContain("not a regular file");
  });

  it("allows 10 files and refuses 11", async () => {
    const path = makeFile("a.txt");
    expect(await readAttachments(Array<string>(10).fill(path))).toHaveLength(10);
    expect(await failure(Array<string>(11).fill(path))).toContain("too many files: 11");
  });

  it("allows a file of exactly 20 MiB and refuses one byte more", async () => {
    expect(await readAttachments([makeFile("max.bin", 20 * MIB)])).toHaveLength(1);
    const path = makeFile("big.bin", 20 * MIB + 1);
    expect(await failure([path])).toContain(`file too large: ${path} is 20.01 MiB`);
  });

  it("refuses files that do not fit in one request together", async () => {
    expect(await failure([makeFile("a.bin", 13 * MIB), makeFile("b.bin", 12 * MIB)])).toContain("files too large together: 25.00 MiB");
  });
});
