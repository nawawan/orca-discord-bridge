import { parseArgs } from "node:util";

// The only place option names are written; everything else derives from here.
const CONFIG_OPTION = "config";
const FILE_OPTION = "file";
const HELP_OPTION = "help";
export const CONFIG_FLAG = `--${CONFIG_OPTION}`;
export const FILE_FLAG = `--${FILE_OPTION}`;

export type CliArgs = {
  /** True for `help`, `--help` or `-h`. */
  help: boolean;
  cmd: string | undefined;
  config: string | undefined;
  /** Files to attach, in order (`reply` only). */
  files: string[];
  /** Positional arguments after the command. A lone `-` (stdin) counts as one. */
  rest: string[];
};

/** Parse the arguments after `node <script>`. Throws on an unknown option, an option without its value, or files for a command other than `reply`. */
export function parseCliArgs(argv: string[]): CliArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      [CONFIG_OPTION]: { type: "string" },
      [FILE_OPTION]: { type: "string", multiple: true },
      [HELP_OPTION]: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  const config = values[CONFIG_OPTION];
  const files = values[FILE_OPTION] ?? [];
  // `--config=` passes parseArgs as an empty string.
  if (config === "") throw new Error(`Option '${CONFIG_FLAG} <value>' argument missing`);
  if (files.includes("")) throw new Error(`Option '${FILE_FLAG} <value>' argument missing`);
  const [cmd, ...rest] = positionals;
  const help = values[HELP_OPTION] === true || cmd === "help";
  if (files.length > 0 && cmd !== "reply" && !help) throw new Error(`Option '${FILE_FLAG}' is only for the reply command`);
  return { help, cmd, config, files, rest };
}
