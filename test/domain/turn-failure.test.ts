import { describe, expect, it } from "vitest";
import { classifyError, failureNotice, NoticeLimiter, SHARED_TURN_MS } from "../../src/domain/turn-failure.js";

describe("classifyError", () => {
  it("recognises safeguard refusals, which also start with API Error", () => {
    expect(classifyError("API Error: Opus 4.8's safeguards flagged this message.\n\nDetails: `[cyber]`")).toBe("safeguard");
    expect(classifyError("claude · message:system:model_refusal_no_fallback")).toBe("safeguard");
  });
  it("recognises API errors and timeouts", () => {
    expect(classifyError("API Error: 529 overloaded_error")).toBe("error");
    expect(classifyError("Request timed out")).toBe("error");
  });
  it("does not guess otherwise", () => {
    expect(classifyError("")).toBe("unknown");
    expect(classifyError("something else")).toBe("unknown");
  });
});

describe("failureNotice", () => {
  it("names the reason only when it is known", () => {
    expect(failureNotice("safeguard")).toContain("セーフガード");
    expect(failureNotice("error")).toContain("APIエラー");
    expect(failureNotice("unknown")).not.toContain("理由");
  });
  it("does not ask to resend while the chat waits for an answer", () => {
    expect(failureNotice("safeguard-question")).not.toContain("もう一度");
  });
});

describe("NoticeLimiter", () => {
  it("announces a shared turn once per channel, whichever message is seen first", () => {
    const limiter = new NoticeLimiter();
    expect(limiter.claim("a", true, 0)).toBe(true);
    expect(limiter.claim("a", false, 100)).toBe(false);
    expect(limiter.claim("a", true, 200)).toBe(false);
    expect(limiter.claim("b", true, 200)).toBe(true);
  });
  it("announces separate turns separately", () => {
    const limiter = new NoticeLimiter();
    expect(limiter.claim("a", false, 0)).toBe(true);
    expect(limiter.claim("a", false, 100)).toBe(true);
    expect(limiter.claim("a", true, 100 + SHARED_TURN_MS)).toBe(true);
  });
});
