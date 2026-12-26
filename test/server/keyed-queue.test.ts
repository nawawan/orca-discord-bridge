import { describe, expect, it } from "vitest";
import { KeyedQueue } from "../../src/server/keyed-queue.js";
import { deferred } from "../helpers.js";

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
