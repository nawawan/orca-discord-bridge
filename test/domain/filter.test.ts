import { describe, expect, it } from "vitest";
import { ConversationWindows } from "../../src/domain/conversation.js";
import { shouldForward, skipLogLine, type IncomingMessage } from "../../src/domain/filter.js";
import { makeConfig, OWNER, SELF, STRANGER } from "../helpers.js";

const base: IncomingMessage = {
  authorId: OWNER,
  authorIsBot: false,
  isSystemOrWebhook: false,
  isDM: false,
  mentionsBot: false,
  channelId: "333333333333333333",
  parentChannelId: null,
  repliesToBot: false,
  inConversation: false,
};
const msg = (o: Partial<IncomingMessage>) => ({ ...base, ...o });

describe("shouldForward", () => {
  const cfg = makeConfig();

  it("forwards a mention from an allowed user", () => {
    expect(shouldForward(msg({ mentionsBot: true }), cfg, SELF)).toEqual({ forward: true, reason: "mention" });
  });

  it("forwards a DM from an allowed user", () => {
    expect(shouldForward(msg({ isDM: true }), cfg, SELF)).toEqual({ forward: true, reason: "dm" });
  });

  it("ignores a guild message that does not mention the bot", () => {
    expect(shouldForward(msg({}), cfg, SELF)).toEqual({ forward: false, reason: "not-addressed" });
  });

  it("ignores users not on the allowlist, even in DMs or with a mention", () => {
    expect(shouldForward(msg({ authorId: STRANGER, isDM: true }), cfg, SELF).forward).toBe(false);
    expect(shouldForward(msg({ authorId: STRANGER, mentionsBot: true }), cfg, SELF)).toEqual({
      forward: false,
      reason: "not-allowed",
    });
  });

  it("ignores its own messages", () => {
    expect(shouldForward(msg({ authorId: SELF, mentionsBot: true }), cfg, SELF)).toEqual({ forward: false, reason: "self" });
  });

  it("ignores other bots, even if their ID is allowlisted", () => {
    expect(shouldForward(msg({ authorIsBot: true, mentionsBot: true }), cfg, SELF)).toEqual({ forward: false, reason: "bot" });
  });

  it("ignores webhook and system messages", () => {
    expect(shouldForward(msg({ isSystemOrWebhook: true, mentionsBot: true }), cfg, SELF).reason).toBe("system");
  });

  it("respects listen.dms = false", () => {
    const c = makeConfig({ listen: { dms: false } });
    expect(shouldForward(msg({ isDM: true }), c, SELF)).toEqual({ forward: false, reason: "not-addressed" });
  });

  it("respects listen.mentions = false", () => {
    const c = makeConfig({ listen: { mentions: false } });
    expect(shouldForward(msg({ mentionsBot: true }), c, SELF).forward).toBe(false);
  });

  it("does not listen to whole channels by default", () => {
    expect(cfg.listen.channels).toEqual([]);
  });

  it("forwards every allowed message in a configured channel, and in its threads", () => {
    const c = makeConfig({ listen: { channels: ["333333333333333333"] } });
    expect(shouldForward(msg({}), c, SELF)).toEqual({ forward: true, reason: "channel" });
    expect(
      shouldForward(msg({ channelId: "444444444444444444", parentChannelId: "333333333333333333" }), c, SELF),
    ).toEqual({ forward: true, reason: "channel" });
    expect(shouldForward(msg({ channelId: "555555555555555555" }), c, SELF).forward).toBe(false);
  });

  it("still applies the allowlist in configured channels", () => {
    const c = makeConfig({ listen: { channels: ["333333333333333333"] } });
    expect(shouldForward(msg({ authorId: STRANGER }), c, SELF).forward).toBe(false);
  });
});

describe("replies to the bot", () => {
  const cfg = makeConfig();

  it("forwards a reply to one of the bot's messages without a mention (reply ping off)", () => {
    expect(shouldForward(msg({ repliesToBot: true, mentionsBot: false }), cfg, SELF)).toEqual({
      forward: true,
      reason: "reply",
    });
  });

  it("still requires the allowlist", () => {
    expect(shouldForward(msg({ authorId: STRANGER, repliesToBot: true }), cfg, SELF).reason).toBe("not-allowed");
  });

  it("can be turned off with listen.replies = false", () => {
    const c = makeConfig({ listen: { replies: false, conversationMinutes: 0 } });
    expect(shouldForward(msg({ repliesToBot: true }), c, SELF).forward).toBe(false);
  });
});

describe("conversation window", () => {
  it("defaults to 10 minutes", () => {
    expect(makeConfig().listen.conversationMinutes).toBe(10);
  });

  it("forwards an un-mentioned message while a window is open", () => {
    expect(shouldForward(msg({ inConversation: true }), makeConfig(), SELF)).toEqual({
      forward: true,
      reason: "conversation",
    });
  });

  it("does not forward strangers, even in an open window", () => {
    expect(shouldForward(msg({ authorId: STRANGER, inConversation: true }), makeConfig(), SELF).forward).toBe(false);
  });

  it("is disabled by conversationMinutes = 0", () => {
    const c = makeConfig({ listen: { conversationMinutes: 0 } });
    expect(shouldForward(msg({ inConversation: true }), c, SELF).forward).toBe(false);
  });

  it("opens per channel/thread and expires after the configured minutes", () => {
    const w = new ConversationWindows(10);
    const t0 = 1_000_000;
    w.open("chan-a", t0);
    expect(w.isOpen("chan-a", t0 + 9 * 60_000)).toBe(true);
    expect(w.isOpen("chan-b", t0)).toBe(false); // other channel or thread
    expect(w.isOpen("chan-a", t0 + 10 * 60_000)).toBe(false);
  });

  it("is extended when it is opened again", () => {
    const w = new ConversationWindows(10);
    w.open("chan-a", 0);
    w.open("chan-a", 8 * 60_000);
    expect(w.isOpen("chan-a", 15 * 60_000)).toBe(true);
    expect(w.isOpen("chan-a", 18 * 60_000)).toBe(false);
  });

  it("never opens when minutes = 0", () => {
    const w = new ConversationWindows(0);
    w.open("chan-a", 0);
    expect(w.isOpen("chan-a", 0)).toBe(false);
  });

  it("covers the live-test case: mention, bot answers, follow-up without mention", () => {
    const cfg = makeConfig();
    const w = new ConversationWindows(cfg.listen.conversationMinutes);
    const ch = base.channelId;
    expect(shouldForward(msg({ mentionsBot: true, inConversation: w.isOpen(ch, 0) }), cfg, SELF).forward).toBe(true);
    w.open(ch, 30_000); // the bot posts its answer
    expect(shouldForward(msg({ inConversation: w.isOpen(ch, 60_000) }), cfg, SELF)).toEqual({
      forward: true,
      reason: "conversation",
    });
  });
});

describe("skipLogLine", () => {
  it("names the message id and reason, and never includes the text", () => {
    const line = skipLogLine("900000000000000003", OWNER, "333333333333333333", "not-addressed");
    expect(line).toBe(`skipped message 900000000000000003 from user ${OWNER} in channel 333333333333333333: not-addressed`);
  });

  it("has a reason for every way a message can be skipped", () => {
    const cfg = makeConfig({ listen: { conversationMinutes: 0 } });
    const reasons = [
      shouldForward(msg({ authorId: SELF }), cfg, SELF),
      shouldForward(msg({ authorIsBot: true }), cfg, SELF),
      shouldForward(msg({ isSystemOrWebhook: true }), cfg, SELF),
      shouldForward(msg({ authorId: STRANGER }), cfg, SELF),
      shouldForward(msg({}), cfg, SELF),
    ].map((d) => d.reason);
    expect(reasons).toEqual(["self", "bot", "system", "not-allowed", "not-addressed"]);
  });
});
