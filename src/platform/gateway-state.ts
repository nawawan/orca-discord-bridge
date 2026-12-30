import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { JsonValue } from "../domain/json.js";
import { writeJsonFile } from "./json-file.js";

export type GatewayState = {
  /** Messages sent before this time (ms since the epoch) have been handled. null = never connected. */
  lastConnectedAt: number | null;
  /** Ids of recently delivered messages, oldest first. */
  deliveredIds: string[];
};

/** The state file as read, before its fields are checked. */
type GatewayStateFile = { lastConnectedAt?: JsonValue; deliveredIds?: JsonValue };

/** The gateway state is kept next to the channel → chat state file. */
export function gatewayStatePath(stateFile: string): string {
  return join(dirname(stateFile), "gateway-state.json");
}

/**
 * Read the state file. A missing file is an empty state. So is an unreadable one, after a warning:
 * losing it costs one catch-up, which is not worth refusing to start.
 */
export function readGatewayState(path: string, warn: (msg: string) => void): GatewayState {
  try {
    const json = JSON.parse(readFileSync(path, "utf8")) as GatewayStateFile | null;
    const at = typeof json?.lastConnectedAt === "string" ? Date.parse(json.lastConnectedAt) : NaN;
    const ids = Array.isArray(json?.deliveredIds) ? json.deliveredIds : [];
    return {
      lastConnectedAt: Number.isNaN(at) ? null : at,
      deliveredIds: ids.filter((id): id is string => typeof id === "string"),
    };
  } catch (err) {
    if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) {
      warn(`ignoring unreadable gateway state ${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { lastConnectedAt: null, deliveredIds: [] };
  }
}

export function writeGatewayState(path: string, state: GatewayState): void {
  writeJsonFile(path, {
    version: 1,
    lastConnectedAt: state.lastConnectedAt === null ? null : new Date(state.lastConnectedAt).toISOString(),
    deliveredIds: state.deliveredIds,
  });
}
