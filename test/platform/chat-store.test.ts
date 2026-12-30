import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { JsonObject } from "../../src/domain/json.js";
import { ChatStore } from "../../src/platform/chat-store.js";

const DEV = "444444444444444444";

describe("ChatStore", () => {
  it("starts empty, persists routes privately, and reloads them", () => {
    const dir = mkdtempSync(join(tmpdir(), "odb-"));
    const path = join(dir, "sub", "channel-chats.json");
    const s = new ChatStore(path);
    expect(s.get(DEV)).toBeNull();
    s.set(DEV, { chat: "chat:dev", title: "Discord #dev", createdAt: "2026-12-14T00:00:00.000Z" });
    expect(new ChatStore(path).get(DEV)).toBe("chat:dev");
    expect((JSON.parse(readFileSync(path, "utf8")) as JsonObject).version).toBe(1);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
  it("refuses a corrupt state file instead of forgetting every route", () => {
    const dir = mkdtempSync(join(tmpdir(), "odb-"));
    const path = join(dir, "s.json");
    writeFileSync(path, "{nope");
    expect(() => new ChatStore(path)).toThrow(/not valid JSON/);
  });
});
