import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

export type LogFileOptions = {
  /** Rotate before the file would grow past this size. */
  maxBytes: number;
  /** How many old files to keep: <path>.1 (newest) to <path>.<keep>. */
  keep: number;
};

/** Appends lines to a file and rotates it by size. Writes are synchronous, so none is lost on exit. */
export class RotatingLogFile {
  constructor(
    private path: string,
    private opts: LogFileOptions,
  ) {
    mkdirSync(dirname(path), { recursive: true });
  }

  write(line: string): void {
    const data = Buffer.from(`${line}\n`);
    // Ask the file system every time, so moving the file away by hand also works.
    const size = statSync(this.path, { throwIfNoEntry: false })?.size ?? 0;
    if (size > 0 && size + data.length > this.opts.maxBytes) this.rotate();
    appendFileSync(this.path, data, { mode: 0o600 });
  }

  private rotate(): void {
    const { keep } = this.opts;
    // <path>.<keep> falls off the end; every other file moves up by one.
    const names = [this.path, ...Array.from({ length: keep }, (_, i) => `${this.path}.${i + 1}`)];
    rmSync(names[keep] ?? this.path, { force: true });
    const moves = names.slice(0, -1).map((from, i) => ({ from, to: names[i + 1] ?? from }));
    for (const { from, to } of moves.reverse()) {
      if (statSync(from, { throwIfNoEntry: false })) renameSync(from, to);
    }
  }
}
