import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OrcaCommand, OrcaResult } from "../src/orca.js";
import { createChat, pickRunChat } from "../src/orca.js";
import { ChatRouter, ChatStore, KeyedQueue, chatTitle, routeKey, type RouteInput, type StoredRoute } from "../src/routing.js";
import { makeConfig } from "./helpers.js";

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

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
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

describe("KeyedQueue", () => {
  it("runs one task at a time per key, in order, and keys in parallel", async () => {
    const q = new KeyedQueue();
    const log: string[] = [];
    const gate = deferred<void>();
    const a1 = q.run("a", async () => {
      log.push("a1 start");
      await gate.promise;
      log.push("a1 end");
    });
    const a2 = q.run("a", async () => void log.push("a2"));
    const b1 = q.run("b", async () => void log.push("b1"));
    await b1;
    expect(log).toEqual(["a1 start", "b1"]); // b is not blocked by a; a2 waits for a1
    gate.resolve();
    await Promise.all([a1, a2]);
    expect(log).toEqual(["a1 start", "b1", "a1 end", "a2"]);
  });

  it("keeps going after a task fails, and forgets idle keys", async () => {
    const q = new KeyedQueue();
    await expect(q.run("a", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await q.run("a", async () => 42)).toBe(42);
    await new Promise((r) => setTimeout(r, 0));
    expect(q.size).toBe(0);
  });
});

describe("ChatStore", () => {
  it("starts empty, persists routes privately, and reloads them", () => {
    const dir = mkdtempSync(join(tmpdir(), "odb-"));
    const path = join(dir, "sub", "channel-chats.json");
    const s = new ChatStore(path);
    expect(s.get(DEV)).toBeNull();
    s.set(DEV, { chat: "chat:dev", title: "Discord #dev", createdAt: "2026-12-14T00:00:00.000Z" });
    expect(new ChatStore(path).get(DEV)).toBe("chat:dev");
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
  it("refuses a corrupt state file instead of forgetting every route", () => {
    const dir = mkdtempSync(join(tmpdir(), "odb-"));
    const path = join(dir, "s.json");
    writeFileSync(path, "{nope");
    expect(() => new ChatStore(path)).toThrow(/not valid JSON/);
  });
});

describe("createChat", () => {
  const ok = (result: unknown): OrcaResult => ({ ok: true, code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const cfg = makeConfig({ orca: { timeoutSeconds: 5 } });

  function fakeOrca(runsReplies: OrcaResult[], overrides: Partial<Record<string, OrcaResult>> = {}) {
    const calls: string[][] = [];
    const run = async (cmd: OrcaCommand): Promise<OrcaResult> => {
      calls.push(cmd.args);
      const verb = cmd.args.slice(0, 2).join(" ");
      if (overrides[verb]) return overrides[verb]!;
      if (verb === "automations create") return ok({ automation: { id: "auto-1" } });
      if (verb === "automations run") return ok({ run: { id: "run-1" }, runId: "run-1" });
      if (verb === "automations runs") return runsReplies.shift() ?? ok({ runs: [] });
      return ok({ applied: true, removed: true });
    };
    return { run, calls };
  }

  it("creates, waits for the chat id, renames, and removes the automation", async () => {
    const { run, calls } = fakeOrca([
      ok({ runs: [{ id: "run-1", status: "pending", chatSessionId: null }] }),
      ok({ runs: [{ id: "run-1", status: "running", chatSessionId: "f7cf0c05" }] }),
    ]);
    const chat = await createChat(cfg, "Discord #dev", "intro", { run, sleep: async () => {} });
    expect(chat).toBe("chat:f7cf0c05");
    expect(calls[0]).toEqual(["automations", "create", "--name", "Discord #dev", "--bot", "alice", "--runs-in", "new",
      "--trigger", "weekly", "--disabled", "--prompt", "intro", "--json"]);
    expect(calls.map((c) => c.slice(0, 2).join(" "))).toEqual([
      "automations create", "automations run", "automations runs", "automations runs", "chat rename", "automations remove",
    ]);
    expect(calls[4]).toEqual(["chat", "rename", "--session", "f7cf0c05", "--name", "Discord #dev", "--json"]);
  });

  it("removes the automation and throws when the run fails", async () => {
    const { run, calls } = fakeOrca([ok({ runs: [{ id: "run-1", status: "failed", chatSessionId: null, error: "x" }] })]);
    await expect(createChat(cfg, "t", "i", { run, sleep: async () => {} })).rejects.toThrow(/failed/);
    expect(calls.at(-1)!.slice(0, 2)).toEqual(["automations", "remove"]);
  });

  it("times out if no chat appears", async () => {
    let t = 0;
    const { run, calls } = fakeOrca([]);
    await expect(createChat(cfg, "t", "i", { run, sleep: async () => void (t += 1000), now: () => t })).rejects.toThrow(/within 5s/);
    expect(calls.at(-1)!.slice(0, 2)).toEqual(["automations", "remove"]);
  });

  it("throws without running anything when the automation cannot be created", async () => {
    const fail: OrcaResult = { ok: false, code: 1, stdout: JSON.stringify({ ok: false, error: { code: "x", message: "nope" } }), stderr: "" };
    const { run, calls } = fakeOrca([], { "automations create": fail });
    await expect(createChat(cfg, "t", "i", { run })).rejects.toThrow(/x: nope/);
    expect(calls).toHaveLength(1);
  });

  it("a rename failure only warns", async () => {
    const warnings: string[] = [];
    const { run } = fakeOrca([ok({ runs: [{ id: "run-1", chatSessionId: "abc" }] })], {
      "chat rename": { ok: false, code: 1, stdout: "", stderr: "denied" },
    });
    expect(await createChat(cfg, "t", "i", { run, warn: (m) => warnings.push(m) })).toBe("chat:abc");
    expect(warnings[0]).toMatch(/could not rename/);
  });

  it("pickRunChat ignores other runs and unknown output", () => {
    expect(pickRunChat("not json", "r")).toEqual({ state: "pending" });
    expect(pickRunChat(JSON.stringify({ result: { runs: [{ id: "other", chatSessionId: "x" }] } }), "r")).toEqual({ state: "pending" });
  });
});
