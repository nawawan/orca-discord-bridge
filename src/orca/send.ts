import { bareChatId } from "./chats.js";
import type { OrcaConfig } from "./config.js";
import { describeFailure, type OrcaCommand, type OrcaRunner } from "./runner.js";
import { pickRequestId } from "./turn.js";

/** Build the orca CLI invocation that delivers one message. Pure function. */
export function buildOrcaCommand(cfg: OrcaConfig, chatId: string | null, subject: string, body: string): OrcaCommand {
  const o = cfg.orca;
  if (o.method === "agent") {
    if (!chatId) throw new Error("agent method needs a chat id");
    // `orca agent send` has no stdin/file option, so the text goes on the command line.
    const text = `${subject}\n\n${body}`;
    return { bin: o.bin, args: ["agent", "send", `orca_session_id:${bareChatId(chatId)}`, "--text", text, "--json"], stdin: "" };
  }
  const args = ["orchestration", "send"];
  if (o.from) args.push("--from", o.from);
  args.push("--to", `bot:${o.bot}`);
  if (chatId) args.push("--chat", bareChatId(chatId));
  args.push("--type", o.messageType, "--subject", subject, "--body-file", "-", "--json");
  return { bin: o.bin, args, stdin: body };
}

/**
 * Send one message to a chat (null = the orchestration method's Home Chat). `requestId` is what
 * followTurn needs; the orchestration method has none.
 */
export async function sendToChat(
  cfg: OrcaConfig,
  run: OrcaRunner,
  chatId: string | null,
  subject: string,
  body: string,
): Promise<{ ok: true; requestId: string | null } | { ok: false; error: string }> {
  const res = await run(buildOrcaCommand(cfg, chatId, subject, body), cfg.orca.timeoutSeconds * 1000);
  if (!res.ok) return { ok: false, error: describeFailure(res) };
  return { ok: true, requestId: cfg.orca.method === "agent" ? pickRequestId(res.stdout) : null };
}
