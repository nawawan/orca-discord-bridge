import { describe, expect, it } from "vitest";
import { ChatRouter, chatTitle, routeKey, type RouteInput, type StoredRoute } from "../../src/domain/routing.js";
import { deferred, makeConfig } from "../helpers.js";

const ROOM = "333333333333333333";
const DEV = "444444444444444444";
const THREAD = "555555555555555555";
const DEFAULT = "chat:00000000-0000-0000-0000-000000000000";

function channel(id: string, name: string, extra: Partial<RouteInput> = {}): RouteInput {
  return { isDM: false, channelId: id, parentChannelId: null, channelName: name, guildName: "テストサーバー", authorName: "Tester", ...extra };
}
const dm: RouteInput = { isDM: true, channelId: "1500000000000000001", parentChannelId: null, channelName: null, guildName: null, authorName: "Tester" };

class MemStore {
  routes: Record<string, StoredRoute> = {};
  get(k: string) {
    return this.routes[k]?.chat ?? null;
  }
  set(k: string, r: StoredRoute) {
    this.routes[k] = r;
  }
}

const seeded = makeConfig({ orca: { chat: DEFAULT, channelChats: { [ROOM]: DEFAULT, dm: DEFAULT } } });

describe("route keys and titles", () => {
  it("routes a thread by its parent channel", () => {
    expect(routeKey(channel(THREAD, "thread", { parentChannelId: DEV }))).toBe(DEV);
    expect(routeKey(channel(DEV, "開発-sample"))).toBe(DEV);
  });
  it("titles a chat from the channel name", () => {
    expect(chatTitle(channel(DEV, "開発-sample"))).toBe("Discord #開発-sample");
    expect(chatTitle(dm)).toBe("Discord DM Tester");
  });
});

describe("ChatRouter", () => {
  it("keeps the configured routes: the room and DMs go to the old chat", async () => {
    const created: string[] = [];
    const router = new ChatRouter(seeded, { store: new MemStore(), createChat: async (t) => (created.push(t), "chat:x") });
    expect(await router.resolve(channel(ROOM, "aliceの部屋"))).toEqual({ chat: DEFAULT, source: "config" });
    expect(await router.resolve(dm)).toEqual({ chat: DEFAULT, source: "config" });
    expect(created).toEqual([]);
  });

  it("a thread uses its own fixed route first, then its parent's", async () => {
    const cfg = makeConfig({ orca: { channelChats: { [ROOM]: "chat:room", [THREAD]: "chat:thread" } } });
    const router = new ChatRouter(cfg, { store: new MemStore(), createChat: async () => "chat:new" });
    expect((await router.resolve(channel(THREAD, "t", { parentChannelId: ROOM }))).chat).toBe("chat:thread");
    expect((await router.resolve(channel("1599999999999999999", "t2", { parentChannelId: ROOM }))).chat).toBe("chat:room");
  });

  it("creates a chat for a new channel once, remembers it, and reuses it", async () => {
    const store = new MemStore();
    const calls: [string, string][] = [];
    const router = new ChatRouter(seeded, { store, createChat: async (t, i) => (calls.push([t, i]), "chat:dev") });
    expect(await router.resolve(channel(DEV, "開発-sample"))).toEqual({ chat: "chat:dev", source: "created" });
    expect(await router.resolve(channel(DEV, "開発-sample"))).toEqual({ chat: "chat:dev", source: "state" });
    // A thread in that channel shares the channel's chat.
    expect((await router.resolve(channel(THREAD, "t", { parentChannelId: DEV }))).chat).toBe("chat:dev");
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe("Discord #開発-sample");
    expect(calls[0]![1]).toContain(DEV);
    expect(calls[0]![1]).toContain("never with orchestration mail");
    expect(store.routes[DEV]).toMatchObject({ chat: "chat:dev", title: "Discord #開発-sample" });
  });

  it("concurrent messages for one new channel create a single chat", async () => {
    const gate = deferred<string>();
    let creations = 0;
    const router = new ChatRouter(seeded, {
      store: new MemStore(),
      createChat: () => {
        creations++;
        return gate.promise;
      },
    });
    const a = router.resolve(channel(DEV, "dev"));
    const b = router.resolve(channel(DEV, "dev"));
    const c = router.resolve(channel(THREAD, "t", { parentChannelId: DEV }));
    gate.resolve("chat:dev");
    const results = await Promise.all([a, b, c]);
    expect(creations).toBe(1);
    expect(results.map((r) => r.chat)).toEqual(["chat:dev", "chat:dev", "chat:dev"]);
    expect(results.map((r) => r.source)).toEqual(["created", "state", "state"]);
  });

  it("falls back to the default chat when creation fails, and tries again next time", async () => {
    let n = 0;
    const router = new ChatRouter(seeded, {
      store: new MemStore(),
      createChat: async () => {
        if (n++ === 0) throw new Error("orca is down");
        return "chat:dev";
      },
    });
    expect(await router.resolve(channel(DEV, "dev"))).toEqual({ chat: null, source: "fallback", error: "orca is down" });
    expect(await router.resolve(channel(DEV, "dev"))).toEqual({ chat: "chat:dev", source: "created" });
  });

  it("still uses a created chat when saving the state file fails", async () => {
    const warnings: string[] = [];
    const store = new MemStore();
    store.set = () => {
      throw new Error("disk full");
    };
    const router = new ChatRouter(seeded, { store, createChat: async () => "chat:dev", warn: (m) => warnings.push(m) });
    expect(await router.resolve(channel(DEV, "dev"))).toEqual({ chat: "chat:dev", source: "created" });
    expect(warnings[0]).toMatch(/disk full/);
  });

  it('with unmappedChannels "default", never creates a chat', async () => {
    const cfg = makeConfig({ orca: { unmappedChannels: "default" } });
    const router = new ChatRouter(cfg, { store: new MemStore(), createChat: async () => { throw new Error("no"); } });
    expect(await router.resolve(channel(DEV, "dev"))).toEqual({ chat: null, source: "default" });
  });
});
