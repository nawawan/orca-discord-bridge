import type { Message } from "discord.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Gateway, GatewayHandlers } from "../../src/discord/gateway.js";
import type { History } from "../../src/discord/history.js";
import type { OrcaCommand, OrcaResult } from "../../src/orca/runner.js";
import { log } from "../../src/platform/log.js";
import { createBridge } from "../../src/server/bridge.js";
import { makeConfig, OWNER, SELF } from "../helpers.js";

const discord = vi.hoisted(() => ({
  handlers: undefined as GatewayHandlers | undefined,
  history: vi.fn<() => Promise<History>>(),
}));
const orca = vi.hoisted(() => ({ run: vi.fn<(cmd: OrcaCommand) => Promise<OrcaResult>>() }));

vi.mock("../../src/discord/gateway.js", () => ({
  createGateway: (handlers: GatewayHandlers): Gateway => {
    discord.handlers = handlers;
    return {
      connect: () => Promise.resolve(),
      close: () => Promise.resolve(),
      lastAliveAt: () => Date.now(),
      history: discord.history,
    };
  },
}));
vi.mock("../../src/orca/runner.js", async (original) => ({
  ...(await original<typeof import("../../src/orca/runner.js")>()),
  runOrca: orca.run,
}));

const CHANNEL = "444444444444444444";

/** A mention in a thread. If its parent cannot be read, it fails after typing started and before the queue. */
function mention(id: string, isBroken: boolean) {
  const sendTyping = vi.fn(() => Promise.resolve());
  const react = vi.fn(() => Promise.resolve());
  const msg = {
    id,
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
    channelId: CHANNEL,
    channel: {
      id: CHANNEL,
      type: 11,
      isThread: () => true,
      isDMBased: () => false,
      get parent() {
        if (isBroken) throw new Error("no parent");
        return null;
      },
      sendTyping,
    },
    react,
  } as object as Message;
  return { msg, sendTyping, react };
}

/** A bridge that was last connected an hour ago, so that it catches up when it connects. */
function bridgeAfterOutage() {
  const dir = mkdtempSync(join(tmpdir(), "odb-"));
  const lastConnectedAt = new Date(Date.now() - 3_600_000).toISOString();
  writeFileSync(join(dir, "gateway-state.json"), JSON.stringify({ version: 1, lastConnectedAt, deliveredIds: [] }));
  const cfg = makeConfig({ stateFile: join(dir, "channel-chats.json"), orca: { channelChats: { [CHANNEL]: "chat-1" } } });
  return createBridge({ cfg, env: {}, replyCommand: "reply" });
}

describe("createBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    discord.history.mockReset().mockResolvedValue({ messages: [], channels: 0, warnings: [], errors: [] });
    orca.run.mockReset().mockResolvedValue({ ok: true, code: 0, stdout: "{}", stderr: "" });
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

    const { msg, sendTyping, react } = mention("900000000000000001", true);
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

  it("treats an unexpected error in a missed delivery the same way, and still delivers the other messages", async () => {
    const error = vi.spyOn(log, "error").mockImplementation(() => {});
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const broken = mention("900000000000000001", true);
    const good = mention("900000000000000002", false);
    discord.history.mockResolvedValue({ messages: [broken.msg, good.msg], channels: 1, warnings: [], errors: [] });
    const bridge = bridgeAfterOutage();

    discord.handlers?.connected(false, SELF);
    await vi.advanceTimersByTimeAsync(10 * 60_000); // longer than every history retry
    expect(error.mock.calls).toEqual([[`delivery to Orca failed for message ${broken.msg.id}: Error: no parent`]]);
    expect(broken.react.mock.calls).toEqual([["⚠️"]]);
    expect(broken.sendTyping).toHaveBeenCalledTimes(1);
    expect(good.react).not.toHaveBeenCalled();
    expect(orca.run).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(discord.history).toHaveBeenCalledTimes(1);

    discord.handlers?.message(broken.msg, SELF);
    await vi.advanceTimersByTimeAsync(0);
    expect(broken.sendTyping).toHaveBeenCalledTimes(2); // the claim was released
    await bridge.stop();
  });

  it.each([
    { name: "a history retry", isConnectionLost: false },
    { name: "a connection lost during the catch-up", isConnectionLost: true },
  ])("does not send a failed message again after $name", async ({ isConnectionLost }) => {
    vi.spyOn(log, "error").mockImplementation(() => {});
    vi.spyOn(log, "warn").mockImplementation(() => {});
    const broken = mention("900000000000000001", true);
    const timedOut = mention("900000000000000002", false);
    const found = { messages: [broken.msg, timedOut.msg], channels: 1, warnings: [], errors: [] };
    discord.history.mockResolvedValue(found).mockResolvedValueOnce({ ...found, errors: ["channel 5: timeout"] });
    orca.run.mockResolvedValueOnce({ ok: false, code: null, stdout: "", stderr: "timeout" });
    const bridge = bridgeAfterOutage();

    discord.handlers?.connected(false, SELF);
    await vi.advanceTimersByTimeAsync(10_000); // both have failed; the history retry is still to come
    if (isConnectionLost) {
      discord.handlers?.disconnected();
      discord.handlers?.connected(false, SELF);
    }
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(discord.history).toHaveBeenCalledTimes(2);
    expect(orca.run).toHaveBeenCalledTimes(1);
    expect(broken.react).toHaveBeenCalledTimes(1);
    expect(timedOut.react).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining("delivering 0, already delivered 0, already failed 2,"));
    await bridge.stop();
  });
});
