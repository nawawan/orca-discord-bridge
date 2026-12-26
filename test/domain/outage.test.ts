import { describe, expect, it } from "vitest";
import { formatDuration } from "../../src/domain/duration.js";
import { OutageReporter } from "../../src/domain/outage.js";

const MIN = 60_000;

describe("OutageReporter", () => {
  it("logs the first failure, a summary every 10 minutes, and the recovery", () => {
    const o = new OutageReporter();
    expect(o.down(0)).toMatch(/disconnected/);
    const lines = Array.from({ length: 25 }, (_, i) => {
      const line = o.attempt((i + 1) * MIN);
      expect(o.down((i + 1) * MIN)).toBeNull(); // the attempt failed
      return line;
    }).filter((l) => l !== null);
    expect(lines).toEqual([
      "gateway still disconnected for 10 min, 10 attempts",
      "gateway still disconnected for 20 min, 20 attempts",
    ]);
    expect(o.up(26 * MIN)).toBe("gateway reconnected after 26 min, 25 attempt(s)");
  });
  it("says nothing on a first connection, and counts each outage separately", () => {
    const o = new OutageReporter();
    expect(o.up(0)).toBeNull();
    o.down(0);
    o.attempt(1);
    o.up(2);
    expect(o.down(100)).toMatch(/disconnected/);
    expect(o.up(5100)).toBe("gateway reconnected after 5 s, 0 attempt(s)");
  });
});

describe("formatDuration", () => {
  it("is short and readable", () => {
    expect([0, 45_000, 12 * MIN, 60 * MIN, 1755 * MIN].map(formatDuration)).toEqual(["0 s", "45 s", "12 min", "1 h", "29 h 15 min"]);
  });
});
