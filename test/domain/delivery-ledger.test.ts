import { describe, expect, it } from "vitest";
import { DeliveryLedger } from "../../src/domain/delivery-ledger.js";

describe("DeliveryLedger", () => {
  it("lets a message be claimed once, also after a restart", () => {
    const l = new DeliveryLedger();
    expect(l.claim("1", 10)).toBe(true);
    expect(l.claim("1", 10)).toBe(false);
    l.confirm("1");
    expect(l.claim("1", 10)).toBe(false);
    expect(new DeliveryLedger(l.ids()).claim("1", 10)).toBe(false);
  });
  it("allows another try after a failure", () => {
    const l = new DeliveryLedger();
    l.claim("1", 10);
    l.release("1");
    expect(l.ids()).toEqual([]);
    expect(l.hasFailed("1")).toBe(true);
    expect(l.claim("1", 10)).toBe(true);
    l.confirm("1");
    expect(l.hasFailed("1")).toBe(false);
  });
  it("remembers only the newest failures", () => {
    const l = new DeliveryLedger([], 2);
    for (const id of ["1", "2", "3"]) l.release(id);
    expect(["1", "2", "3"].filter((id) => l.hasFailed(id))).toEqual(["2", "3"]);
  });
  it("keeps only the newest ids", () => {
    const l = new DeliveryLedger(["1", "2", "3", "4"], 3);
    expect(l.ids()).toEqual(["2", "3", "4"]);
    l.confirm("5");
    expect(l.ids()).toEqual(["3", "4", "5"]);
  });
  it("knows the oldest message still on its way", () => {
    const l = new DeliveryLedger();
    expect(l.oldestPending()).toBeNull();
    l.claim("2", 20);
    l.claim("1", 10);
    expect(l.oldestPending()).toBe(10);
    l.confirm("1");
    expect(l.oldestPending()).toBe(20);
  });
});
