import { describe, expect, it } from "vitest";
import { backoffDelay } from "../../src/domain/backoff.js";

describe("backoffDelay", () => {
  it("doubles from 1 s and stops at 60 s", () => {
    const longest = [1, 2, 3, 4, 5, 6, 7, 8, 1000].map((n) => backoffDelay(n, 1));
    expect(longest).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  });
  it("jitters between half and all of the step", () => {
    expect(backoffDelay(3, 0)).toBe(2000);
    expect(backoffDelay(3, 0.5)).toBe(3000);
    const random = Array.from({ length: 200 }, () => backoffDelay(3));
    expect(random.every((ms) => ms >= 2000 && ms <= 4000)).toBe(true);
    expect(new Set(random).size).toBeGreaterThan(1);
  });
});
