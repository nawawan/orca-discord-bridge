import { resolve } from "node:path";

/** Shell-quote one argument for display. */
function shellQuote(s: string): string {
  return /^[A-Za-z0-9_./:=@-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * The reply-helper command prefix shown to the Orca bot. All paths are made absolute so the
 * bot can run it from any working directory.
 */
export function buildReplyCommand(nodePath: string, cliPath: string, configPath: string): string {
  return [resolve(nodePath), resolve(cliPath), "reply", "--config", resolve(configPath)].map(shellQuote).join(" ");
}
