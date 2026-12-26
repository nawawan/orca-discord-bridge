/** One file to post to Discord. */
export type Attachment = { name: string; data: Uint8Array };

const MIB = 1024 * 1024;

// Discord's limits, checked in December 2026:
// - 10 attachments per message: `maxItems` of `attachments` in https://github.com/discord/discord-api-spec
// - 20 MiB per file by default: https://docs.discord.com/developers/reference#uploading-files
//   (boosted servers may allow more, but this default is safe everywhere)
// - 25 MiB per request: https://docs.discord.com/developers/resources/message#create-message
export const MAX_FILES = 10;
export const MAX_FILE_MIB = 20;
export const MAX_REQUEST_MIB = 25;
/** Part of the request limit kept free for the text and the multipart headers. */
const REQUEST_OVERHEAD_BYTES = 64 * 1024;

/** The files cannot be attached. The message is meant for the person or bot running the command. */
export class AttachmentError extends Error {}

/** Throws an AttachmentError if Discord would refuse this many files. */
export function checkFileCount(count: number): void {
  if (count > MAX_FILES) throw new AttachmentError(`too many files: ${count} (Discord allows ${MAX_FILES} per message)`);
}

/** Throws an AttachmentError if Discord would refuse files of these sizes (in bytes) in one message. */
export function checkFileSizes(files: { path: string; size: number }[]): void {
  for (const { path, size } of files) {
    if (size > MAX_FILE_MIB * MIB) {
      throw new AttachmentError(`file too large: ${path} is ${toMib(size)} MiB (Discord allows ${MAX_FILE_MIB} MiB per file)`);
    }
  }
  const total = files.reduce((sum, { size }) => sum + size, 0);
  if (total > MAX_REQUEST_MIB * MIB - REQUEST_OVERHEAD_BYTES) {
    throw new AttachmentError(
      `files too large together: ${toMib(total)} MiB (Discord allows ${MAX_REQUEST_MIB} MiB per message, including the text)`,
    );
  }
}

/** Rounded up, so that a file just over a limit does not look as if it were within it. */
function toMib(bytes: number): string {
  return (Math.ceil((bytes / MIB) * 100) / 100).toFixed(2);
}
