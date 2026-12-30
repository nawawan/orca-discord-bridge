import type { Message } from "discord.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Gateway, GatewayHandlers } from "../../src/discord/gateway.js";
import { log } from "../../src/platform/log.js";
import { createBridge } from "../../src/server/bridge.js";
import { makeConfig, OWNER, SELF } from "../helpers.js";

const discord = vi.hoisted(() => ({ handlers: undefined as GatewayHandlers | undefined }));

vi.mock("../../src/discord/gateway.js", () => ({
  createGateway: (handlers: GatewayHandlers): Gateway => {
    discord.handlers = handlers;
    return {
      connect: () => Promise.resolve(),
      close: () => Promise.resolve(),
      lastAliveAt: () => Date.now(),
      history: () => Promise.resolve({ messages: [], channels: 0, warnings: [], errors: [] }),
    };
  },
}));

/** A mention in a thread whose parent cannot be read, which fails after typing started and before the queue. */
function brokenMention() {
  const sendTyping = vi.fn(() => Promise.resolve());
  const react = vi.fn(() => Promise.resolve());
  const msg = {
    id: "900000000000000001",
    createdTimestamp: Date.now(),
    createdAt: new Date(),
    content: "private text",
    url: "https://discord.com/channels/1/2/3",
    author: { id: OWNER, bot: false, username: "owner" },
    system: false,
    webhookId: null,
    reference: null,
    mentions: { users: new Map([[SELF, {}]]), repliedUser: null },
    attachments: new Map(),
    channelId: "444444444444444444",
    channel: {
      id: "444444444444444444",
      type: 11,
      isThread: () => true,
      isDMBased: () => false,
      get parent() {
        throw new Error("no parent");
      },
      sendTyping,
    },
    react,
  } as object as Message;
  return { msg, sendTyping, react };
}

describe("createBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(log, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("cleans up after an unexpected error in a live delivery, so that the message can be tried again", async () => {
    const error = vi.spyOn(log, "error").mockImplementation(() => {});
    const stateFile = join(mkdtempSync(join(tmpdir(), "odb-")), "channel-chats.json");
    const bridge = createBridge({ cfg: makeConfig({ stateFile }), env: {}, replyCommand: "reply" });
    discord.handlers?.connected(false, SELF);
    await vi.advanceTimersByTimeAsync(0);

    const { msg, sendTyping, react } = brokenMention();
    discord.handlers?.message(msg, SELF);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(error.mock.calls).toEqual([[`delivery to Orca failed for message ${msg.id}: Error: no parent`]]);
    expect(react).toHaveBeenCalledTimes(1);
    expect(sendTyping).toHaveBeenCalledTimes(1); // not refreshed: the indicator was stopped

    discord.handlers?.message(msg, SELF);
    await vi.advanceTimersByTimeAsync(0);
    expect(sendTyping).toHaveBeenCalledTimes(2); // not skipped as already delivered
    await bridge.stop();
  });
});
