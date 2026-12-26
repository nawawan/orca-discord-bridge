import { DiscordAPIError, SnowflakeUtil, type Client, type Message, type TextBasedChannel } from "discord.js";

const PAGE_SIZE = 100; // Discord's maximum
const MAX_SCAN_PER_CHANNEL = 500;

export type HistoryRequest = {
  /** Fetch messages sent at or after this time (ms since the epoch). */
  since: number;
  /** Channels or threads to look in even if they are not in the cache, such as archived threads. */
  channelIds: string[];
  /** Users whose DM channel with the bot to look in. */
  dmUserIds: string[];
};

export type History = {
  messages: Message[];
  /** How many channels had messages to look at. */
  channels: number;
  /** Things worth logging that a retry would not change, such as missing access. */
  warnings: string[];
  /** Temporary failures: asking again may work. */
  errors: string[];
};

/**
 * Read recent messages over REST from every server channel and active thread the bot can see, plus the
 * requested ones. The channel list that arrives on connecting names each channel's last message, so
 * quiet channels cost no request.
 */
export async function fetchHistory(client: Client, req: HistoryRequest): Promise<History> {
  const history: History = { messages: [], channels: 0, warnings: [], errors: [] };

  const attempt = async (what: string, task: () => Promise<void>) => {
    try {
      await task();
    } catch (err) {
      const line = `${what}: ${err instanceof Error ? err.message : String(err)}`;
      const permanent = err instanceof DiscordAPIError && err.status >= 400 && err.status < 500 && err.status !== 429;
      (permanent ? history.warnings : history.errors).push(line);
    }
  };

  const read = async (channel: TextBasedChannel) => {
    if (!hasMessagesSince(channel, req.since)) return;
    history.channels += 1;
    const { messages, truncated } = await readChannel(channel, req.since);
    history.messages.push(...messages);
    if (truncated) history.warnings.push(`channel ${channel.id}: only the newest ${messages.length} messages were checked`);
  };

  const visible = client.channels.cache.filter((ch) => !ch.isDMBased() && ch.isTextBased() && ch.viewable);
  const others = req.channelIds.filter((id) => !client.channels.cache.has(id));
  await Promise.all([
    ...visible.map((ch) => attempt(`channel ${ch.id}`, async () => {
      if (ch.isTextBased()) await read(ch);
    })),
    ...others.map((id) => attempt(`channel ${id}`, async () => {
      const ch = await client.channels.fetch(id);
      if (ch?.isTextBased() && !ch.isDMBased()) await read(ch);
    })),
    // Bots cannot list their DM channels, but opening one that exists returns it (and notifies nobody).
    // force: a cached DM channel may not know its last message.
    ...req.dmUserIds.map((id) => attempt(`DM channel of user ${id}`, async () => {
      await read(await client.users.createDM(id, { force: true }));
    })),
  ]);
  return history;
}

function hasMessagesSince(channel: TextBasedChannel, since: number): boolean {
  const last = channel.lastMessageId;
  return typeof last === "string" && SnowflakeUtil.timestampFrom(last) >= since;
}

/** Page backwards from the newest message, so that a busy channel loses its oldest messages. */
async function readChannel(channel: TextBasedChannel, since: number): Promise<{ messages: Message[]; truncated: boolean }> {
  const messages: Message[] = [];
  let before: { before?: string } = {};
  while (messages.length < MAX_SCAN_PER_CHANNEL) {
    const page = [...(await channel.messages.fetch({ limit: PAGE_SIZE, ...before, cache: false })).values()];
    const recent = page.filter((m) => m.createdTimestamp >= since);
    messages.push(...recent);
    if (page.length < PAGE_SIZE || recent.length < page.length) return { messages, truncated: false };
    before = { before: page.reduce((oldest, m) => (m.createdTimestamp < oldest.createdTimestamp ? m : oldest)).id };
  }
  return { messages, truncated: true };
}
