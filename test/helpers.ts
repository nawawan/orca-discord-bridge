import { parseConfig, type BridgeConfig } from "../src/config.js";

export const OWNER = "123456789012345678";
export const SELF = "111111111111111111";
export const STRANGER = "222222222222222222";

export function makeConfig(overrides: Record<string, unknown> = {}): BridgeConfig {
  return parseConfig({ allowedUserIds: [OWNER], ...overrides });
}
