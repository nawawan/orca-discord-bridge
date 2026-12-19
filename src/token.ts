import { execFile } from "node:child_process";
import type { BridgeConfig } from "./config.js";

/**
 * Get the Discord bot token from the environment, or on macOS from the Keychain.
 * The value is never logged; callers should register it with `registerSecret` for redaction.
 */
export async function getDiscordToken(cfg: BridgeConfig): Promise<string> {
  const fromEnv = process.env[cfg.token.env];
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();

  if (process.platform !== "darwin") {
    throw new Error(`Discord token not found: set ${cfg.token.env}`);
  }
  const { keychainAccount: account, keychainService: service } = cfg.token;
  const token = await new Promise<string>((resolve, reject) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-a", account, "-s", service, "-w"],
      { timeout: 15_000 },
      (err, stdout) => {
        // Never include stdout/stderr in the error: stdout could hold the secret.
        if (err) reject(new Error(`Discord token not found: ${cfg.token.env} is unset and the Keychain item (account "${account}", service "${service}") could not be read`));
        else resolve(stdout.trim());
      },
    );
  });
  if (!token) throw new Error("Discord token from Keychain is empty");
  return token;
}
