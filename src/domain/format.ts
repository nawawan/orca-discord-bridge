import { MAX_FILE_MIB, MAX_FILES } from "./attachment.js";

/** Everything the Orca bot needs to know about one Discord message. */
export type ForwardedMessage = {
  authorId: string;
  authorName: string;
  /** null for DMs. */
  guildId: string | null;
  guildName: string | null;
  channelId: string;
  channelName: string | null;
  /** Set when the message is inside a thread: channelId is then the thread id. */
  threadParentId: string | null;
  messageId: string;
  url: string;
  isDM: boolean;
  text: string;
  attachments: { name: string; url: string }[];
  /** ISO timestamp. */
  createdAt: string;
  /** Set when the message is delivered late: how long after it was sent, e.g. "3 h 5 min". */
  delayedBy?: string;
};

/** Remove the bot's own mention tokens (<@id> / <@!id>) and tidy whitespace. */
export function stripBotMention(text: string, botId: string): string {
  return text
    .replace(new RegExp(`<@!?${botId}>`, "g"), "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Short, single-line subject for the Orca message. */
export function formatSubject(m: ForwardedMessage): string {
  const where = m.isDM ? "DM" : `#${m.channelName ?? m.channelId}`;
  const preview = m.text.replace(/\s+/g, " ").trim();
  const clipped = preview.length > 60 ? `${preview.slice(0, 57)}...` : preview;
  const delayed = m.delayedBy ? " (delayed)" : "";
  return `Discord ${where} from ${m.authorName}${delayed}: ${clipped || "(no text)"}`;
}

/**
 * The body given to the Orca bot: metadata, the text, and how to answer.
 * `replyCommand` is the full command prefix for the bridge's reply helper.
 */
export function formatForOrca(m: ForwardedMessage, replyCommand: string): string {
  const lines: string[] = [];
  lines.push("[orca-discord-bridge] New Discord message for you.");
  lines.push("");
  lines.push(`Author: ${m.authorName} (Discord user ID ${m.authorId})`);
  if (m.isDM) {
    lines.push(`Where: direct message (DM channel ID ${m.channelId})`);
  } else {
    lines.push(`Guild: ${m.guildName ?? "?"} (guild ID ${m.guildId ?? "?"})`);
    if (m.threadParentId) {
      lines.push(`Channel: thread ${m.channelName ?? "?"} (thread ID ${m.channelId}, parent channel ID ${m.threadParentId})`);
    } else {
      lines.push(`Channel: #${m.channelName ?? "?"} (channel ID ${m.channelId})`);
    }
  }
  lines.push(`Message ID (reply to this): ${m.messageId}`);
  lines.push(`Link: ${m.url}`);
  lines.push(`Sent: ${m.createdAt}`);
  if (m.delayedBy) {
    lines.push(`DELAYED: this message was sent ${m.delayedBy} ago, while the bridge was disconnected from Discord, and is only`);
    lines.push("reaching you now. You are answering late: say so briefly, and check that the request still makes sense.");
  }
  lines.push("");
  lines.push("Message text (as written in Discord, between the markers):");
  lines.push("<<<DISCORD_MESSAGE");
  // Neutralise anything in the text that could fake the end marker.
  const safeText = m.text.replace(/<<<DISCORD_MESSAGE|DISCORD_MESSAGE>>>/g, (t) => t.replace(/[<>]/g, ""));
  lines.push(safeText.length > 0 ? safeText : "(no text)");
  lines.push("DISCORD_MESSAGE>>>");
  if (m.attachments.length > 0) {
    lines.push("");
    lines.push("Attachments:");
    for (const a of m.attachments) lines.push(`- ${a.name}: ${a.url}`);
  }
  lines.push("");
  lines.push("How to answer: your reply must be posted back to Discord, as a reply to the message above");
  lines.push(`(channel ID ${m.channelId}, message ID ${m.messageId}). The person is waiting in Discord and will not`);
  lines.push("see an answer that stays only in this Orca chat. Use your own Discord posting tool, or write the");
  lines.push("reply to a file and run:");
  lines.push(`  ${replyCommand} ${m.channelId} ${m.messageId} <file>`);
  lines.push("(use - instead of <file> to read the reply from stdin).");
  lines.push(`To attach files or images, add --file <path> for each (up to ${MAX_FILES}, ${MAX_FILE_MIB} MiB each); <file> may then be left out.`);
  return lines.join("\n");
}
