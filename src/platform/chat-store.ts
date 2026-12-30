import { readFileSync } from "node:fs";
import type { JsonObject, JsonValue } from "../domain/json.js";
import type { RouteStore, StoredRoute } from "../domain/routing.js";
import { writeJsonFile } from "./json-file.js";

type StateFile = {
  version: 1;
  channelChats: Record<string, StoredRoute>;
};

/** The channel → chat ids the bridge created, kept in a JSON file (not in config.json). */
export class ChatStore implements RouteStore {
  private routes: Record<string, StoredRoute>;

  constructor(private path: string) {
    this.routes = ChatStore.read(path);
  }

  private static read(path: string): Record<string, StoredRoute> {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "ENOENT") return {};
      throw new Error(`cannot read state file ${path}: ${(err as Error).message}`);
    }
    let json: JsonValue;
    try {
      json = JSON.parse(text) as JsonValue;
    } catch {
      throw new Error(`state file ${path} is not valid JSON (fix or remove it)`);
    }
    const routes = (json as JsonObject | null)?.channelChats;
    if (typeof routes !== "object" || routes === null) return {};
    const out: Record<string, StoredRoute> = {};
    for (const [k, v] of Object.entries(routes)) {
      if (v && typeof v === "object" && typeof (v as StoredRoute).chat === "string") out[k] = v as StoredRoute;
    }
    return out;
  }

  get(key: string): string | null {
    return this.routes[key]?.chat ?? null;
  }

  all(): Readonly<Record<string, StoredRoute>> {
    return this.routes;
  }

  /** Remember a route and save the file. */
  set(key: string, route: StoredRoute): void {
    this.routes = { ...this.routes, [key]: route };
    const data: StateFile = { version: 1, channelChats: this.routes };
    writeJsonFile(this.path, data);
  }
}
