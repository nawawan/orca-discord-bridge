import { parseConfig, type BridgeConfig, type ConfigFile } from "../src/platform/config.js";

export const OWNER = "123456789012345678";
export const SELF = "111111111111111111";
export const STRANGER = "222222222222222222";

export function makeConfig(overrides: ConfigFile = {}): BridgeConfig {
  return parseConfig({ allowedUserIds: [OWNER], ...overrides });
}

export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
