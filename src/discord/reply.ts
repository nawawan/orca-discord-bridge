import { REST } from "discord.js";
import { Routes } from "discord.js";

const SNOWFLAKE = /^\d{15,22}$/;
export const DISCORD_MAX_LEN = 2000;

/** Split text into Discord-sized chunks, preferring newline, then space boundaries. Pure function. */
export function splitMessage(text: string, max = DISCORD_MAX_LEN): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

/**
 * Post `text` to Discord as a reply to `messageId` in `channelId`, using the REST API only
 * (no Gateway connection, so it works while the bridge is running). Mentions in the text
 * are not turned into pings, except the replied-to author.
 */
export async function postReply(token: string, channelId: string, messageId: string, text: string): Promise<string[]> {
  if (!SNOWFLAKE.test(channelId)) throw new Error("channel id must be a Discord snowflake");
  if (!SNOWFLAKE.test(messageId)) throw new Error("message id must be a Discord snowflake");
  const chunks = splitMessage(text);
  if (chunks.length === 0) throw new Error("reply text is empty");

  const rest = new REST({ version: "10" }).setToken(token);
  const ids: string[] = [];
  for (const [i, content] of chunks.entries()) {
    const body: Record<string, unknown> = {
      content,
      allowed_mentions: { parse: [], replied_user: true },
    };
    if (i === 0) body.message_reference = { message_id: messageId, channel_id: channelId, fail_if_not_exists: false };
    const res = (await rest.post(Routes.channelMessages(channelId), { body })) as { id: string };
    ids.push(res.id);
  }
  return ids;
}
