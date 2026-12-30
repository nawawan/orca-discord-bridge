import {
  REST,
  Routes,
  type RESTOptions,
  type RESTPostAPIChannelMessageJSONBody,
  type RESTPostAPIChannelMessageResult,
} from "discord.js";
import type { Attachment } from "../domain/attachment.js";

const SNOWFLAKE = /^\d{15,22}$/;
export const DISCORD_MAX_LEN = 2000;
/**
 * discord.js gives up on a request after 15 seconds and sends it again. A large upload on a slow
 * connection takes longer than that, and a repeated one could be posted twice.
 */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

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
 *
 * Long text becomes several messages. The first one carries all the `files`, so if Discord refuses
 * them, nothing has been posted yet. The text may be empty if there are files.
 */
export async function postReply(
  token: string,
  channelId: string,
  messageId: string,
  text: string,
  files: Attachment[] = [],
  restOptions: Partial<RESTOptions> = {},
): Promise<string[]> {
  if (!SNOWFLAKE.test(channelId)) throw new Error("channel id must be a Discord snowflake");
  if (!SNOWFLAKE.test(messageId)) throw new Error("message id must be a Discord snowflake");
  const chunks = splitMessage(text);
  if (chunks.length === 0) {
    if (files.length === 0) throw new Error("reply text is empty");
    chunks.push("");
  }

  const rest = new REST({
    version: "10",
    ...(files.length > 0 && { timeout: UPLOAD_TIMEOUT_MS }),
    ...restOptions,
  }).setToken(token);
  const ids: string[] = [];
  for (const [i, content] of chunks.entries()) {
    const body: RESTPostAPIChannelMessageJSONBody = {
      ...(content && { content }),
      allowed_mentions: { parse: [], replied_user: true },
    };
    if (i === 0) body.message_reference = { message_id: messageId, channel_id: channelId, fail_if_not_exists: false };
    const attach = i === 0 ? files : [];
    const res = (await rest.post(Routes.channelMessages(channelId), {
      body,
      ...(attach.length > 0 && { files: attach.map(({ name, data }) => ({ name, data })) }),
    })) as RESTPostAPIChannelMessageResult;
    const attached = res.attachments.length;
    if (attached < attach.length) {
      throw new Error(`message ${res.id} was posted with only ${attached} of ${attach.length} files`);
    }
    ids.push(res.id);
  }
  return ids;
}
