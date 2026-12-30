import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig, type ConfigFile } from "../../src/platform/config.js";
import { OWNER } from "../helpers.js";

/** A config file whose values do not fit the type, as a person could write it. */
const wrongFile = (json: string) => JSON.parse(json) as ConfigFile;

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
    expect(() => parseConfig(wrongFile(`{"allowedUserIds":["${OWNER}"],"token":{"value":"abc"}}`))).toThrow(/never be stored/);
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
    expect(() => parseConfig(wrongFile(`{"allowedUserIds":["${OWNER}"],"orca":{"unmappedChannels":"ignore"}}`))).toThrow(/unmappedChannels/);
  });
  it("notifies about failed turns unless turned off", () => {
    expect(parseConfig({ allowedUserIds: [OWNER] }).notifyOnTurnFailure).toBe(true);
    expect(parseConfig({ allowedUserIds: [OWNER], notifyOnTurnFailure: false }).notifyOnTurnFailure).toBe(false);
    expect(() => parseConfig(wrongFile(`{"allowedUserIds":["${OWNER}"],"notifyOnTurnFailure":"no"}`))).toThrow(/notifyOnTurnFailure/);
  });
  it("expands ~ in stateFile", () => {
    expect(parseConfig({ allowedUserIds: [OWNER], stateFile: "~/x.json" }).stateFile).toBe(`${process.env.HOME}/x.json`);
  });
  it("logs to the terminal by default, or to a file rotated at 5 MB with 3 old files", () => {
    expect(parseConfig({ allowedUserIds: [OWNER] }).log).toEqual({ file: null, maxMegabytes: 5, keep: 3 });
    expect(parseConfig({ allowedUserIds: [OWNER], log: { file: "~/x.log" } }).log).toEqual({ file: `${process.env.HOME}/x.log`, maxMegabytes: 5, keep: 3 });
    expect(() => parseConfig({ allowedUserIds: [OWNER], log: { keep: 1.5 } })).toThrow(/log.keep/);
  });
  it("rejects an unknown method", () => {
    expect(() => parseConfig(wrongFile(`{"allowedUserIds":["${OWNER}"],"orca":{"method":"carrier-pigeon"}}`))).toThrow(/orca.method/);
  });
  it("accepts the example config", async () => {
    const { readFileSync } = await import("node:fs");
    const ex = JSON.parse(readFileSync(new URL("../../config.example.json", import.meta.url), "utf8")) as ConfigFile;
    expect(parseConfig(ex).allowedUserIds).toEqual([OWNER]);
  });
});

describe("listen options", () => {
  it("accepts conversationMinutes = 0 and rejects negatives", () => {
    expect(parseConfig({ allowedUserIds: [OWNER], listen: { conversationMinutes: 0 } }).listen.conversationMinutes).toBe(0);
    expect(() => parseConfig({ allowedUserIds: [OWNER], listen: { conversationMinutes: -1 } })).toThrow(/conversationMinutes/);
  });
});
