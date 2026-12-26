import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gatewayStatePath, readGatewayState, writeGatewayState } from "../../src/platform/gateway-state.js";

const tempState = () => gatewayStatePath(join(mkdtempSync(join(tmpdir(), "odb-")), "channel-chats.json"));

describe("gateway state", () => {
  it("is empty at first and survives a restart", () => {
    const path = tempState();
    const warn = vi.fn();
    expect(readGatewayState(path, warn)).toEqual({ lastConnectedAt: null, deliveredIds: [] });
    const state = { lastConnectedAt: Date.UTC(2026, 0, 1), deliveredIds: ["1", "2"] };
    writeGatewayState(path, state);
    expect(readGatewayState(path, warn)).toEqual(state);
    expect(warn).not.toHaveBeenCalled();
  });
  it("starts over with a warning if the file is corrupt", () => {
    const path = tempState();
    writeFileSync(path, "{nope");
    const warn = vi.fn();
    expect(readGatewayState(path, warn).lastConnectedAt).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });
});
