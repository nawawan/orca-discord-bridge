import type { Message } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { History, HistoryRequest } from "../../src/discord/history.js";
import { DeliveryLedger } from "../../src/domain/delivery-ledger.js";
import { CatchUp } from "../../src/server/catch-up.js";
import { makeConfig, OWNER, SELF } from "../helpers.js";

const NOW = Date.UTC(2026, 0, 2);
const HOUR = 3_600_000;

/** A mention of the bot, as far as the catch-up reads it. */
function mention(createdTimestamp: number, n = 0): Message {
  return {
    id: String((BigInt(createdTimestamp) << 22n) + BigInt(n)),
    createdTimestamp,
    author: { id: OWNER, bot: false },
    system: false,
    webhookId: null,
    reference: null,
    mentions: { users: new Map([[SELF, {}]]), repliedUser: null },
    channelId: "444444444444444444",
    channel: { type: 0, isThread: () => false },
  } as unknown as Message;
}

function setup(lastConnectedAt: number | null, histories: Partial<History>[]) {
  const ledger = new DeliveryLedger();
  const order: string[] = [];
  const requests: HistoryRequest[] = [];
  const saveLastConnected = vi.fn();
  let alive = NOW;
  const catchUp = new CatchUp({
    cfg: makeConfig(),
    gateway: {
      lastAliveAt: () => alive,
      history: async (req) => {
        requests.push(req);
        return { messages: [], channels: 1, warnings: [], errors: [], ...histories.shift() };
      },
    },
    ledger,
    channelIds: () => [],
    onLive: (m) => order.push(`live ${m.id}`),
    deliverMissed: async (m) => {
      if (!ledger.claim(m.id, m.createdTimestamp)) return;
      order.push(`missed ${m.id}`);
      ledger.confirm(m.id);
    },
    saveLastConnected,
    lastConnectedAt,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    retryMs: [1000],
  });
  return { catchUp, order, requests, saveLastConnected, setAlive: (at: number) => (alive = at) };
}

describe("CatchUp", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not look back on the first run", async () => {
    const t = setup(null, []);
    await t.catchUp.connected(false, SELF);
    expect(t.requests).toEqual([]);
    expect(t.saveLastConnected).toHaveBeenLastCalledWith(NOW);
  });

  it("delivers missed messages before live ones that arrive meanwhile, after a restart", async () => {
    const [a, b] = [mention(NOW - 2 * HOUR), mention(NOW - HOUR)];
    const live = mention(NOW);
    const t = setup(NOW - 3 * HOUR, [{ messages: [b, a] }]);
    const done = t.catchUp.connected(false, SELF);
    t.catchUp.live(live, SELF);
    await done;
    expect(t.order).toEqual([`missed ${a.id}`, `missed ${b.id}`, `live ${live.id}`]);
    expect(t.saveLastConnected).toHaveBeenLastCalledWith(NOW);
  });

  it("does not ask for history when the session was resumed", async () => {
    const t = setup(null, []);
    await t.catchUp.connected(false, SELF);
    t.catchUp.disconnected();
    vi.setSystemTime(NOW + HOUR);
    await t.catchUp.connected(true, SELF);
    expect(t.requests).toEqual([]);
  });

  it("retries after a temporary error without delivering twice", async () => {
    const [a, b] = [mention(NOW - 2 * HOUR), mention(NOW - HOUR)];
    const t = setup(NOW - 3 * HOUR, [{ messages: [a], errors: ["timeout"] }, { messages: [a, b] }]);
    const done = t.catchUp.connected(false, SELF);
    await vi.advanceTimersByTimeAsync(999);
    expect(t.order).toEqual([`missed ${a.id}`]);
    expect(t.saveLastConnected).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(t.order).toEqual([`missed ${a.id}`, `missed ${b.id}`]);
  });

  it("starts from the same point again if the connection is lost during the catch-up", async () => {
    const missed = mention(NOW - HOUR);
    const t = setup(NOW - 3 * HOUR, [{ messages: [missed] }, { messages: [missed] }]);
    const cut = t.catchUp.connected(false, SELF);
    t.catchUp.disconnected();
    await cut;
    expect(t.order).toEqual([]);
    expect(t.saveLastConnected).not.toHaveBeenCalled();
    await t.catchUp.connected(true, SELF);
    expect(t.requests[1]).toEqual(t.requests[0]);
    expect(t.order).toEqual([`missed ${missed.id}`]);
  });
});
