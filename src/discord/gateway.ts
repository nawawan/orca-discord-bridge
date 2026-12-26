import { Client, Events, GatewayIntentBits, Partials, type Message } from "discord.js";
import { fetchHistory, type History, type HistoryRequest } from "./history.js";
import { ReconnectBackoff } from "./reconnect.js";

export type GatewayHandlers = {
  /** The first time the gateway is ready. */
  ready: (self: { id: string; tag: string }) => void;
  /**
   * The gateway is connected, the first time (after `ready`) and after every reconnect. `resumed` is true
   * if Discord continued the old session, in which case it has already sent the messages missed meanwhile.
   */
  connected: (resumed: boolean, selfId: string) => void;
  /** Every message the bot can see, including its own. */
  message: (msg: Message, selfId: string) => void;
  error: (err: Error) => void;
  /** The connection closed. Also called when an attempt to reconnect fails. */
  disconnected: () => void;
  /** A reconnect attempt is starting. */
  reconnecting: () => void;
  /** Discord refused the connection for good (for example a bad token); there are no more attempts. */
  gaveUp: (shardId: number, code: number) => void;
};

export type Gateway = {
  connect(token: string): Promise<void>;
  close(): Promise<void>;
  /**
   * The last time (ms since the epoch) the connection is known to have worked: when it became ready, or
   * when Discord last answered a heartbeat. A dead network is noticed only a while after this.
   */
  lastAliveAt(): number;
  history(req: HistoryRequest): Promise<History>;
};

/** The outbound WebSocket connection to Discord. Nothing is sent or received before `connect`. */
export function createGateway(on: GatewayHandlers): Gateway {
  const backoff = new ReconnectBackoff(on.reconnecting);
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel], // required to receive DMs
    ws: { buildStrategy: (manager) => backoff.buildStrategy(manager) },
  });
  let connectedAt = 0;
  let closing = false;
  const connected = (resumed: boolean) => {
    // Not ready yet: ClientReady follows and reports the first connection.
    if (!client.isReady()) return;
    connectedAt = Date.now();
    backoff.reset();
    on.connected(resumed, client.user.id);
  };

  client.once(Events.ClientReady, (c) => {
    on.ready({ id: c.user.id, tag: c.user.tag });
    connected(false);
  });
  client.on(Events.ShardReady, () => connected(false));
  client.on(Events.ShardResume, () => connected(true));
  client.on(Events.MessageCreate, (msg) => {
    const selfId = client.user?.id;
    if (selfId) on.message(msg, selfId);
  });
  client.on(Events.Error, (err) => on.error(err));
  client.on(Events.ShardDisconnect, (event, id) => {
    on.disconnected();
    on.gaveUp(id, event.code);
  });
  client.on(Events.ShardReconnecting, () => {
    // Also emitted when we close the connection ourselves.
    if (!closing) on.disconnected();
  });

  return {
    async connect(token) {
      await client.login(token);
    },
    close() {
      closing = true;
      backoff.stop();
      return client.destroy();
    },
    lastAliveAt: () => Math.max(connectedAt, ...client.ws.shards.map((s) => s.lastPingTimestamp)),
    history: (req) => fetchHistory(client, req),
  };
}
