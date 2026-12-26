import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { AttachmentError, checkFileCount, checkFileSizes, type Attachment } from "../domain/attachment.js";

/**
 * Read the files to attach. Throws an AttachmentError if any of them is missing, unreadable, not a
 * regular file or over Discord's limits. Sizes are checked before any content is read.
 */
export async function readAttachments(paths: string[]): Promise<Attachment[]> {
  checkFileCount(paths.length);
  const files = await Promise.all(paths.map(async (path) => {
    const info = await stat(path).catch((err: unknown) => cannotRead(path, err));
    // Checked before opening: opening a named pipe would hang.
    if (!info.isFile()) throw new AttachmentError(`cannot attach ${path}: not a regular file`);
    return { path, size: info.size };
  }));
  checkFileSizes(files);
  return Promise.all(paths.map(async (path) => ({
    name: basename(path),
    data: await readFile(path).catch((err: unknown) => cannotRead(path, err)),
  })));
}

function cannotRead(path: string, err: unknown): never {
  const code = err instanceof Error && "code" in err ? err.code : undefined;
  if (code === "ENOENT") throw new AttachmentError(`cannot attach ${path}: no such file`);
  if (code === "EACCES" || code === "EPERM") throw new AttachmentError(`cannot attach ${path}: permission denied`);
  throw new AttachmentError(`cannot attach ${path}: ${err instanceof Error ? err.message : String(err)}`);
}
