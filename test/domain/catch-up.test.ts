import { describe, expect, it } from "vitest";
import { CATCH_UP_MAX_AGE_MS, catchUpGap, historyStart, selectMissed, type HistoryMessage } from "../../src/domain/catch-up.js";
import { makeConfig, OWNER, SELF, STRANGER } from "../helpers.js";

const cfg = makeConfig();
const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 1);
const gap = { from: T0, to: T0 + 120 * MIN };
const DEV = "444444444444444444";
const OTHER = "555555555555555555";
const never = () => false;

/** A plain message by the owner `minutes` after the start of the gap. */
function msg(minutes: number, incoming: Partial<HistoryMessage["incoming"]> = {}): HistoryMessage {
  const createdAt = T0 + minutes * MIN;
  return {
    id: String(BigInt(createdAt) << 22n),
    createdAt,
    incoming: {
      authorId: OWNER,
      authorIsBot: false,
      isSystemOrWebhook: false,
      isDM: false,
      mentionsBot: false,
      repliesToBot: false,
      channelId: DEV,
      parentChannelId: null,
      ...incoming,
    },
  };
}
const select = (history: HistoryMessage[], isDelivered: (id: string) => boolean = never, cap?: number) =>
  selectMissed(history, gap, cfg, SELF, isDelivered, never, cap);
const picked = (history: HistoryMessage[]) => select(history).selected.map((s) => [s.message.id, s.reason]);

describe("catchUpGap", () => {
  it("needs an earlier connection and more than a few seconds", () => {
    expect(catchUpGap(null, T0)).toBeNull();
    expect(catchUpGap(T0 - 4_000, T0)).toBeNull();
    expect(catchUpGap(T0 - 60_000, T0)).toEqual({ from: T0 - 60_000, to: T0 });
  });
  it("goes back 24 hours at most", () => {
    expect(catchUpGap(T0 - 3 * CATCH_UP_MAX_AGE_MS, T0)).toEqual({ from: T0 - CATCH_UP_MAX_AGE_MS, to: T0 });
  });
});

describe("selectMissed", () => {
  it("picks mentions, replies and DMs across channels in chronological order", () => {
    const mention = msg(30, { mentionsBot: true });
    const reply = msg(20, { repliesToBot: true, channelId: OTHER });
    const dm = msg(10, { isDM: true, channelId: "666666666666666666" });
    expect(picked([mention, reply, dm])).toEqual([[dm.id, "dm"], [reply.id, "reply"], [mention.id, "mention"]]);
  });
  it("applies the normal filter", () => {
    expect(picked([
      msg(1),
      msg(2, { mentionsBot: true, authorId: STRANGER }),
      msg(3, { mentionsBot: true, authorIsBot: true }),
      msg(4, { authorId: SELF, channelId: OTHER }),
    ])).toEqual([]);
  });
  it("ignores messages outside the gap", () => {
    expect(picked([msg(-1, { mentionsBot: true }), msg(121, { mentionsBot: true })])).toEqual([]);
  });
  it("replays conversation windows, including one opened before the gap", () => {
    expect(historyStart(gap, cfg)).toBe(T0 - 10 * MIN);
    const ownPost = msg(-5, { authorId: SELF });
    const inside = msg(4);
    const extended = msg(12); // `inside` extended the window
    const elsewhere = msg(5, { channelId: OTHER });
    const late = msg(40);
    expect(picked([late, elsewhere, extended, inside, ownPost])).toEqual([
      [inside.id, "conversation"],
      [extended.id, "conversation"],
    ]);
  });
  it("skips delivered messages, but they still open a conversation window", () => {
    const first = msg(1, { mentionsBot: true });
    const followUp = msg(2);
    const res = select([first, followUp], (id) => id === first.id);
    expect(res.selected.map((s) => s.message.id)).toEqual([followUp.id]);
    expect(res.alreadyDelivered).toBe(1);
  });
  it("counts a message once if it was fetched twice", () => {
    expect(picked([msg(1, { mentionsBot: true }), msg(1, { mentionsBot: true })])).toHaveLength(1);
  });
  it("keeps the newest messages when a channel is over the cap", () => {
    const busy = [1, 2, 3].map((m) => msg(m, { mentionsBot: true }));
    const quiet = msg(0, { mentionsBot: true, channelId: OTHER });
    const res = select([...busy, quiet], never, 2);
    expect(res.selected.map((s) => s.message.id)).toEqual([quiet.id, busy[1]?.id, busy[2]?.id]);
    expect(res.overCap).toBe(1);
  });
});
