/** What to do with a channel that has no chat in orca.channelChats or the state file. */
export type UnmappedPolicy = "new-chat" | "default";

/** Key in orca.channelChats that matches every DM. */
export const DM_KEY = "dm";

/** The settings the router reads. */
export type RoutingConfig = {
  orca: { bot: string; channelChats: Record<string, string>; unmappedChannels: UnmappedPolicy };
};

/** Where one Discord message should go, before a chat is chosen. */
export interface RouteInput {
  isDM: boolean;
  /** The message's channel (the thread id inside a thread, the DM channel id for a DM). */
  channelId: string;
  /** Parent channel id when the message is in a thread, else null. */
  parentChannelId: string | null;
  /** Name used to title a new chat: the parent channel's name inside a thread. */
  channelName: string | null;
  guildName: string | null;
  authorName: string;
}

/**
 * The key a message is routed (and queued) by: the parent channel inside a thread, else the channel.
 * So a thread shares its channel's chat unless orca.channelChats names the thread itself.
 */
export function routeKey(r: RouteInput): string {
  return r.parentChannelId ?? r.channelId;
}

/** Title for a chat created for this route, e.g. "Discord #開発-sample". */
export function chatTitle(r: RouteInput): string {
  if (r.isDM) return `Discord DM ${r.authorName}`;
  return `Discord #${r.channelName ?? routeKey(r)}`;
}

/** First turn of a newly created chat: what it is for and how to answer. */
export function chatIntro(r: RouteInput, bot: string): string {
  const where = r.isDM
    ? `direct messages from ${r.authorName} (DM channel ID ${r.channelId})`
    : `the Discord channel #${r.channelName ?? "?"}${r.guildName ? ` in the server ${r.guildName}` : ""} (channel ID ${routeKey(r)})`;
  return [
    `[orca-discord-bridge] This chat was opened for ${where}, so that conversation keeps its own context.`,
    `From now on every message ${bot} receives from there is delivered to this chat, with the reply-helper command to answer it on Discord.`,
    "Answer Discord messages only with that reply helper, never with orchestration mail or replies.",
    "There is nothing to answer yet: reply with just OK.",
  ].join(" ");
}

export interface StoredRoute {
  chat: string;
  title: string;
  createdAt: string;
}

/** Remembers the chat created for each route key. Where it is kept is up to the implementation. */
export type RouteStore = {
  get(key: string): string | null;
  set(key: string, route: StoredRoute): void;
};

export type RouteSource = "config" | "state" | "created" | "default" | "fallback";

export interface ResolvedRoute {
  /** Chat id, or null for the default chat. */
  chat: string | null;
  source: RouteSource;
  /** Set when source is "fallback": why the chat could not be created. */
  error?: string;
}

export interface RouterDeps {
  store: RouteStore;
  /** Create a chat; resolves to its id. */
  createChat: (title: string, intro: string) => Promise<string>;
  now?: () => Date;
  warn?: (msg: string) => void;
}

/**
 * Chooses the chat for each message. Order: orca.channelChats (thread id, then parent channel id,
 * then "dm" for DMs), then the state file, then the unmapped policy. Creating a chat is single-flight
 * per route key: concurrent messages for one new channel share one creation.
 */
export class ChatRouter {
  private inflight = new Map<string, Promise<string>>();

  constructor(
    private cfg: RoutingConfig,
    private deps: RouterDeps,
  ) {}

  /** The route that needs no Orca call, or null if a chat would have to be created. */
  lookup(r: RouteInput): ResolvedRoute | null {
    const fixed = this.cfg.orca.channelChats;
    const key = routeKey(r);
    const configured = fixed[r.channelId] ?? fixed[key] ?? (r.isDM ? fixed[DM_KEY] : undefined);
    if (configured) return { chat: configured, source: "config" };
    const stored = this.deps.store.get(r.channelId) ?? this.deps.store.get(key);
    if (stored) return { chat: stored, source: "state" };
    if (this.cfg.orca.unmappedChannels === "default") return { chat: null, source: "default" };
    return null;
  }

  async resolve(r: RouteInput): Promise<ResolvedRoute> {
    const known = this.lookup(r);
    if (known) return known;
    const key = routeKey(r);
    let pending = this.inflight.get(key);
    const creator = !pending;
    if (!pending) {
      pending = this.create(key, r);
      this.inflight.set(key, pending);
      void pending.then(
        () => this.inflight.delete(key),
        () => this.inflight.delete(key),
      );
    }
    try {
      return { chat: await pending, source: creator ? "created" : "state" };
    } catch (err) {
      return { chat: null, source: "fallback", error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async create(key: string, r: RouteInput): Promise<string> {
    const title = chatTitle(r);
    const chat = await this.deps.createChat(title, chatIntro(r, this.cfg.orca.bot));
    try {
      this.deps.store.set(key, { chat, title, createdAt: (this.deps.now?.() ?? new Date()).toISOString() });
    } catch (err) {
      // The store keeps the route in memory before writing, so this process still reuses the chat.
      this.deps.warn?.(`created chat ${chat} for channel ${key} but could not save it: ${err instanceof Error ? err.message : String(err)}`);
    }
    return chat;
  }
}
