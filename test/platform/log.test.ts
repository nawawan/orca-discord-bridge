import { describe, expect, it } from "vitest";
import { redact, registerSecret } from "../../src/platform/log.js";

describe("redact", () => {
  it("hides registered secrets and token-shaped strings", () => {
    registerSecret("super-secret-value-123");
    expect(redact("x super-secret-value-123 y")).toBe("x [REDACTED] y");
    const fake = `${"A".repeat(26)}.${"B".repeat(6)}.${"C".repeat(38)}`;
    expect(redact(`token=${fake}`)).toBe("token=[REDACTED]");
  });
});
