import { WebSocketManager, WebSocketShardEvents, type SessionInfo } from "@discordjs/ws";
import type { REST } from "discord.js";
import { createServer, type AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { ReconnectBackoff } from "../../src/discord/reconnect.js";

/** A gateway that closes every connection straight away. */
async function refusingGateway() {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

describe("ReconnectBackoff", () => {
  it("waits before every reconnect of the real gateway client, longer each time, until stopped", async () => {
    const { url, server } = await refusingGateway();
    const delay = vi.fn<(attempt: number) => number>(() => 10);
    const onAttempt = vi.fn();
    const backoff = new ReconnectBackoff(onAttempt, delay);
    const info = { url, shards: 1, session_start_limit: { total: 1, remaining: 1, reset_after: 60_000, max_concurrency: 1 } };
    const manager = new WebSocketManager({
      token: "x",
      intents: 0,
      rest: { get: async () => info } as Partial<REST> as REST,
      retrieveSessionInfo: (): SessionInfo | null => null,
      buildStrategy: (m) => backoff.buildStrategy(m),
    });
    const closed = vi.fn();
    manager.on(WebSocketShardEvents.Closed, closed);
    manager.on(WebSocketShardEvents.Error, () => {});
    manager.connect().catch(() => {});

    await vi.waitFor(() => expect(onAttempt).toHaveBeenCalledTimes(3), { timeout: 4000 });
    expect(delay.mock.calls).toEqual([[1], [2], [3]]); // the first connection does not wait

    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(4));
    backoff.reset();
    await vi.waitFor(() => expect(delay).toHaveBeenCalledTimes(4), { timeout: 2000 });
    expect(delay).toHaveBeenLastCalledWith(1);

    backoff.stop();
    const attempts = onAttempt.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(onAttempt.mock.calls.length).toBeLessThanOrEqual(attempts + 1);
    server.close();
  }, 10_000);
});
