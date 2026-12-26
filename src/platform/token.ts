import { execFile } from "node:child_process";
import type { BridgeConfig } from "./config.js";

/**
 * Get the Discord bot token from the environment, or on macOS from the Keychain.
 * The value is never logged; callers should register it with `registerSecret` for redaction.
 */
export async function getDiscordToken(cfg: BridgeConfig): Promise<string> {
  const { env, keychainAccount: account, keychainService: service } = cfg.token;
  const fromEnv = readTokenFromEnv(env);
  if (fromEnv) return fromEnv;
  if (process.platform !== "darwin") throw new Error(`Discord token not found: set ${env}`);

  const fromKeychain = await readTokenFromKeychain(account, service);
  if (fromKeychain === null) {
    throw new Error(`Discord token not found: ${env} is unset and the Keychain item (account "${account}", service "${service}") could not be read`);
  }
  if (!fromKeychain) throw new Error("Discord token from Keychain is empty");
  return fromKeychain;
}

/** Works on any OS. null if the variable is unset or blank. */
function readTokenFromEnv(name: string): string | null {
  return process.env[name]?.trim() || null;
}

/** macOS only. null if the item could not be read. */
function readTokenFromKeychain(account: string, service: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-a", account, "-s", service, "-w"],
      { timeout: 15_000 },
      // The error is dropped on purpose: it must not carry stdout, which could hold the secret.
      (err, stdout) => resolve(err ? null : stdout.trim()),
    );
  });
}
