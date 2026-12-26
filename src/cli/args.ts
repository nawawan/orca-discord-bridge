import { parseArgs } from "node:util";

// The only place option names are written; everything else derives from here.
const CONFIG_OPTION = "config";
const HELP_OPTION = "help";
export const CONFIG_FLAG = `--${CONFIG_OPTION}`;

export type CliArgs = {
  /** True for `help`, `--help` or `-h`. */
  help: boolean;
  cmd: string | undefined;
  config: string | undefined;
  /** Positional arguments after the command. A lone `-` (stdin) counts as one. */
  rest: string[];
};

/** Parse the arguments after `node <script>`. Throws on an unknown option or an option without its value. */
export function parseCliArgs(argv: string[]): CliArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      [CONFIG_OPTION]: { type: "string" },
      [HELP_OPTION]: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  const config = values[CONFIG_OPTION];
  // `--config=` passes parseArgs as an empty string.
  if (config === "") throw new Error(`Option '${CONFIG_FLAG} <value>' argument missing`);
  const [cmd, ...rest] = positionals;
  return { help: values[HELP_OPTION] === true || cmd === "help", cmd, config, rest };
}
