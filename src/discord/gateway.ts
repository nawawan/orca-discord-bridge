import { Client, Events, GatewayIntentBits, Partials, type Message } from "discord.js";

export type GatewayHandlers = {
  ready: (self: { id: string; tag: string }) => void;
  /** Every message the bot can see, including its own. */
  message: (msg: Message, selfId: string) => void;
  error: (err: Error) => void;
  disconnected: (shardId: number) => void;
  reconnecting: (shardId: number) => void;
};

export type Gateway = {
  connect(token: string): Promise<void>;
  close(): Promise<void>;
};

/** The outbound WebSocket connection to Discord. Nothing is sent or received before `connect`. */
export function createGateway(on: GatewayHandlers): Gateway {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel], // required to receive DMs
  });
  client.once(Events.ClientReady, (c) => on.ready({ id: c.user.id, tag: c.user.tag }));
  client.on(Events.MessageCreate, (msg) => {
    const selfId = client.user?.id;
    if (selfId) on.message(msg, selfId);
  });
  client.on(Events.Error, (err) => on.error(err));
  client.on(Events.ShardDisconnect, (_e, id) => on.disconnected(id));
  client.on(Events.ShardReconnecting, (id) => on.reconnecting(id));

  return {
    async connect(token) {
      await client.login(token);
    },
    close: () => client.destroy(),
  };
}
