import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config.js";
import { redact, registerSecret } from "../src/log.js";
import { splitMessage } from "../src/reply.js";
import { OWNER } from "./helpers.js";

describe("parseConfig", () => {
  it("fills defaults", () => {
    const c = parseConfig({ allowedUserIds: [OWNER] });
    expect(c.orca.bot).toBe("alice");
    expect(c.listen).toEqual({ mentions: true, dms: true, replies: true, conversationMinutes: 10, channels: [] });
    expect(c.token.keychainService).toBe("alice-discord-bot-token");
  });
  it("requires an allowlist", () => {
    expect(() => parseConfig({})).toThrow(ConfigError);
  });
  it("rejects non-snowflake user IDs", () => {
    expect(() => parseConfig({ allowedUserIds: ["tester"] })).toThrow(/allowedUserIds/);
  });
  it("refuses a token stored in the config", () => {
    expect(() => parseConfig({ allowedUserIds: [OWNER], token: { value: "abc" } })).toThrow(/never be stored/);
  });
  it("defaults to the agent method (works outside an Orca terminal)", () => {
    expect(parseConfig({ allowedUserIds: [OWNER] }).orca.method).toBe("agent");
  });
  it("defaults routing to a new chat per unmapped channel, with the state file in Application Support", () => {
    const c = parseConfig({ allowedUserIds: [OWNER] });
    expect(c.orca.channelChats).toEqual({});
    expect(c.orca.unmappedChannels).toBe("new-chat");
    expect(c.stateFile).toMatch(/Library\/Application Support\/orca-discord-bridge\/channel-chats\.json$/);
  });
  it("accepts channel and dm routes, rejects bad keys and values", () => {
    const routes = { "333333333333333333": "chat:abc", dm: "chat:abc" };
    expect(parseConfig({ allowedUserIds: [OWNER], orca: { channelChats: routes } }).orca.channelChats).toEqual(routes);
    expect(() => parseConfig({ allowedUserIds: [OWNER], orca: { channelChats: { general: "chat:abc" } } })).toThrow(/channelChats/);
    expect(() => parseConfig({ allowedUserIds: [OWNER], orca: { channelChats: { dm: "" } } })).toThrow(/channelChats/);
    expect(() => parseConfig({ allowedUserIds: [OWNER], orca: { unmappedChannels: "ignore" } })).toThrow(/unmappedChannels/);
  });
  it("expands ~ in stateFile", () => {
    expect(parseConfig({ allowedUserIds: [OWNER], stateFile: "~/x.json" }).stateFile).toBe(`${process.env.HOME}/x.json`);
  });
  it("rejects an unknown method", () => {
    expect(() => parseConfig({ allowedUserIds: [OWNER], orca: { method: "carrier-pigeon" } })).toThrow(/orca.method/);
  });
  it("accepts the example config", async () => {
    const { readFileSync } = await import("node:fs");
    const ex = JSON.parse(readFileSync(new URL("../config.example.json", import.meta.url), "utf8"));
    expect(parseConfig(ex).allowedUserIds).toEqual([OWNER]);
  });
});

describe("redact", () => {
  it("hides registered secrets and token-shaped strings", () => {
    registerSecret("super-secret-value-123");
    expect(redact("x super-secret-value-123 y")).toBe("x [REDACTED] y");
    const fake = `${"A".repeat(26)}.${"B".repeat(6)}.${"C".repeat(38)}`;
    expect(redact(`token=${fake}`)).toBe("token=[REDACTED]");
  });
});

describe("splitMessage", () => {
  it("keeps short text whole", () => {
    expect(splitMessage("hello")).toEqual(["hello"]);
  });
  it("splits long text into chunks within the limit, on newlines when possible", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");
    const chunks = splitMessage(text, 2000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(2000);
    expect(chunks.join("\n")).toBe(text);
  });
});

describe("listen options", () => {
  it("accepts conversationMinutes = 0 and rejects negatives", () => {
    expect(parseConfig({ allowedUserIds: [OWNER], listen: { conversationMinutes: 0 } }).listen.conversationMinutes).toBe(0);
    expect(() => parseConfig({ allowedUserIds: [OWNER], listen: { conversationMinutes: -1 } })).toThrow(/conversationMinutes/);
  });
});
