import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RouteStore, StoredRoute } from "../domain/routing.js";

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
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`state file ${path} is not valid JSON (fix or remove it)`);
    }
    const routes = (json as Partial<StateFile> | null)?.channelChats;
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

  /** Remember a route and write the file atomically (temp file + rename), readable only by you. */
  set(key: string, route: StoredRoute): void {
    this.routes = { ...this.routes, [key]: route };
    const data: StateFile = { version: 1, channelChats: this.routes };
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
