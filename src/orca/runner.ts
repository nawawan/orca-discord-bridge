import { spawn } from "node:child_process";

/** Environment variables by name. */
export type Env = Record<string, string | undefined>;

export type OrcaCommand = {
  bin: string;
  args: string[];
  /** Written to the child's stdin. */
  stdin: string;
};

export type OrcaResult = {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
};

/** The part of the output that every `orca … --json` command has in common. */
export type OrcaStatus = {
  id: string;
  ok: boolean;
  /** Set when `ok` is false. */
  error?: { code?: string; message?: string };
  _meta: { runtimeId: string };
};

/** What one `orca … --json` command prints. There is no result when it failed. */
export type OrcaResponse<Result> = OrcaStatus & { result?: Result };

/**
 * Environment for the orca child: drop Orca session variables so the send is not
 * attributed to whatever agent session happened to start the bridge, and drop the token.
 */
export function childEnv(base: Env, tokenEnvName: string): Env {
  const env: Env = {};
  for (const [k, v] of Object.entries(base)) {
    if (k === tokenEnvName) continue; // the orca CLI never needs the Discord token
    if (/^ORCA_(TERMINAL_HANDLE|AGENT_SESSION_ID|AGENT_SESSION_SPAWN_TOKEN|STRUCTURED_SESSION)$/.test(k)) continue;
    env[k] = v;
  }
  return env;
}

/** True if the CLI's JSON output says `"ok": false` (belt and braces next to the exit code). */
function reportsFailure(stdout: string): boolean {
  try {
    return (JSON.parse(stdout) as OrcaStatus).ok === false;
  } catch {
    return false;
  }
}

export function runOrca(cmd: OrcaCommand, env: Env, timeoutMs: number): Promise<OrcaResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd.bin, cmd.args, { env, stdio: ["pipe", "pipe", "pipe"], timeout: timeoutMs });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (err) => resolve({ ok: false, code: null, stdout, stderr: stderr + String(err) }));
    child.on("close", (code) => resolve({ ok: code === 0 && !reportsFailure(stdout), code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(cmd.stdin);
  });
}

/**
 * The orca CLI prints `{"ok": false, "error": {...}}` on failure; return a short,
 * log-safe description (code + message only).
 */
export function describeFailure(res: OrcaResult): string {
  try {
    const j = JSON.parse(res.stdout) as OrcaStatus;
    if (j.error) return `${j.error.code ?? "error"}: ${j.error.message ?? ""}`.slice(0, 500);
  } catch {
    /* not JSON */
  }
  return `exit ${res.code}: ${res.stderr.trim().slice(0, 500)}`;
}

export type OrcaRunner = (cmd: OrcaCommand, timeoutMs: number) => Promise<OrcaResult>;
