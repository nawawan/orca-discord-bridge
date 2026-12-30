# orca-discord-bridge

Talk to an Orca bot from Discord, in near real time.

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by the makers of Orca or by Discord.
> "Orca" and "Discord" are trademarks of their respective owners.

A small always-on Node.js process (TypeScript, [discord.js](https://discord.js.org)) runs on the machine where Orca
runs. It connects **out** to the Discord Gateway as an existing Discord bot, so it needs no inbound ports and no
public URL. When someone on its allowlist mentions the bot or sends it a DM, the bridge hands the message to an
Orca bot chat with the `orca` CLI. The Orca bot then posts its answer back to Discord, either with its own Discord
tool or with the reply helper the bridge provides.

```
Discord ──(Gateway, outbound WebSocket)──▶ orca-discord-bridge ──(orca agent send)──▶ Orca bot chat
   ▲                                                                                            │
   └───────────── reply (bot's own Discord tool, or `orca-discord-bridge reply`) ◀──────────────┘
```

## What it does

- Listens to **mentions** of the bot and **DMs** to the bot. Optionally also every message in chosen channels
  (`listen.channels`, off by default; threads inside those channels count too).
- Also forwards a Discord **reply to one of the bot's messages** (ping on or off), and, for a while after the bot
  posts in a channel or thread, **follow-up messages without a mention** (the conversation window, 10 minutes by
  default).
- Passes on only messages from Discord user IDs in `allowedUserIds`. Messages from bots (including itself),
  webhooks and system messages are always ignored.
- **One Orca chat per Discord channel**, so conversations in different channels do not share context. A channel
  listed in `orca.channelChats` goes to that chat; any other channel gets a new chat of its own on its first
  message (titled like `Discord #開発-sample`), which the bridge remembers in a state file. Threads use their
  parent channel's chat. See [Routing channels to chats](#routing-channels-to-chats).
- For each accepted message it finds the target chat and runs `orca agent send orca_session_id:<chat> --text …`.
  The message lands in that chat like a message from you would, queued behind any turn in progress.
  (`orca orchestration send --to bot:<bot>` is also supported, but the Orca CLI refuses it outside an Orca terminal
  with `no_active_sender_terminal`, so it does not work from a background service such as launchd unless you give
  it a sender handle.)
  The message contains the author's name and ID, the guild / channel / thread IDs, the message ID to reply to, a link,
  the text, any attachment URLs, and an instruction that the reply must be posted back to Discord, with the exact
  reply-helper command to use.
- Shows Discord's typing indicator in that channel until the bot's reply appears there (or `typing.timeoutSeconds`
  passes).
- After the connection to Discord was lost, or the bridge was not running, it **catches up** on the messages it
  missed. See [Reconnecting and missed messages](#reconnecting-and-missed-messages).
- If the `orca` CLI fails, it logs the error and reacts to the Discord message with ⚠️.
- Messages are delivered to Orca one at a time per channel, in order; different channels do not wait for each other.

## Architecture

### Components

Everything inside the "Your machine" box runs locally. The bridge only opens outbound connections.

```mermaid
flowchart TB
  user(["Allowed user"]) <--> discord["Discord<br/>Gateway + REST API"]

  subgraph machine["Your machine"]
    subgraph runproc["Bridge: run (always on)"]
      gateway["Gateway connection<br/>src/discord"]
      core["Filter, queue per channel, choose chat<br/>src/server + src/domain"]
      sender["orca CLI runner<br/>src/orca"]
    end
    reply["Bridge: reply (one-shot)<br/>src/cli + src/discord"]
    orca["Orca bot chats<br/>one per Discord channel"]
    config[("config.json")]
    token[("Token<br/>env var or macOS Keychain")]
    state[("State files<br/>channel → chat, delivered ids")]
  end

  discord -->|"messages (WebSocket)"| gateway
  gateway --> core
  core --> sender
  sender -->|"orca agent send"| orca
  orca -->|"runs with its answer"| reply
  reply -->|"posts the reply (REST)"| discord

  config -.-> core
  config -.-> reply
  token -.-> gateway
  token -.-> reply
  core <-.-> state
```

Solid arrows are the path of a message and its answer; dotted arrows are files and settings. The bridge does not get the
answer back from the `orca` CLI: the Orca bot posts it to Discord itself, with the `reply` command or its own Discord
tool. The diagram shows the default `agent` method; the `orchestration` method uses `orca orchestration send` instead.

### One message, step by step

```mermaid
sequenceDiagram
  actor U as Allowed user
  participant D as Discord
  participant B as Bridge (run)
  participant O as Orca bot chat
  participant R as Bridge (reply)

  U->>D: Mentions the bot
  D->>B: Message (WebSocket)
  B->>B: Apply the forwarding rules
  alt Not forwarded
    B->>B: Log the ids and the reason
  else Forwarded
    B->>D: Show the typing indicator
    B->>B: Wait for this channel's turn, choose the chat
    opt First message in this channel
      B->>O: Create a chat
      B->>B: Save channel → chat
    end
    B->>O: orca agent send (text + how to reply)
    alt Delivery failed
      B->>D: React with ⚠️
    else Delivered
      B->>B: Remember the message as delivered
      O->>R: Run the reply command with the answer
      R->>D: Post the reply (REST)
      D->>U: Show the answer
      D->>B: The bot's own post arrives
      B->>B: Stop typing, open the conversation window
      opt The turn failed (orca agent wait)
        B->>D: Reply with a failure notice (REST)
      end
    end
  end
```

After an outage, missed messages are read over the REST API and then follow the same path; see
[Reconnecting and missed messages](#reconnecting-and-missed-messages). How the source is split into layers is under
[Development](#development).

### When a turn fails

A turn can end without an answer, for example when a model safeguard refuses the message or the API returns an error.
The bridge follows each message it delivers with `orca agent wait` and, if the turn failed, was stopped, or is stuck at
a safeguard question in Orca, replies to the Discord message with one short notice (in Japanese) that names the likely
reason: safeguard, API error or timeout, stopped, or none if it cannot tell. The error text itself is not posted.

- A turn that ends successfully never causes a notice. A turn that fails after the bot already posted something does.
- Only the `agent` method is covered; `orchestration` gives no request id to follow.
- Messages delivered before a restart of the bridge are no longer followed.
- Set `notifyOnTurnFailure` to `false` to turn this off.

## Requirements

- The machine where Orca runs, with the `orca` CLI installed.
- Node.js 20.11 or newer.
- A Discord application with a bot user.

### Platform support

**Only macOS has been tested.** The core of the bridge (Discord connection, filtering, routing, the `orca` calls
and the reply helper) is plain Node.js with no macOS-only code. Only three pieces are macOS-specific:

- the Keychain token lookup (used only on macOS, and only when `DISCORD_BOT_TOKEN` is unset);
- the default `orca.bin`, `/Applications/Orca.app/Contents/Resources/bin/orca`;
- the default `stateFile`, `~/Library/Application Support/orca-discord-bridge/channel-chats.json`.

On other operating systems you would set `DISCORD_BOT_TOKEN`, set `orca.bin` to the path of your `orca` CLI and
set `stateFile` to a location of your choice. This has not been tested.

## 1. Create / prepare the Discord bot

1. In the [Discord Developer Portal](https://discord.com/developers/applications), open your application → **Bot**.
2. Under **Privileged Gateway Intents**, turn on **Message Content Intent** (needed to read the text of mentions in
   servers and of channel messages). Server Members and Presence are not needed.
3. Invite the bot to your server with the `bot` scope and at least these permissions: View Channels,
   Send Messages, Send Messages in Threads, Attach Files, Read Message History, Add Reactions.
4. To find user and channel IDs, turn on Discord **Settings → Advanced → Developer Mode**, then right-click →
   **Copy ID**.

## 2. Provide the bot token

The token is never stored in code, config or logs. The bridge reads it from the environment variable
`DISCORD_BOT_TOKEN` (the name is configurable with `token.env`) if set. This works on any OS; on anything other
than macOS it is the only option, and the bridge exits with `Discord token not found: set DISCORD_BOT_TOKEN` if it
is missing.

### macOS: store the token in the Keychain

On macOS, if the environment variable is unset, the bridge reads the token from the Keychain with:

```sh
security find-generic-password -a <keychainAccount> -s <keychainService> -w
```

Add it once (you will be prompted for the token, so it does not land in your shell history):

```sh
security add-generic-password -a alice -s alice-discord-bot-token -T /usr/bin/security -U -w
```

`-T /usr/bin/security` lets the bridge read it without a Keychain prompt each time. The account and service names
are configurable (`token.keychainAccount`, `token.keychainService`).

## 3. Install and configure

```sh
git clone https://github.com/nawawan/orca-discord-bridge.git
cd orca-discord-bridge
npm ci
npm run build
cp config.example.json config.json   # config.json is git-ignored
```

Edit `config.json`. The `allowedUserIds` entry in the example (`123456789012345678`) is a placeholder: replace it with your own Discord user ID.

| Key | Default | Meaning |
| --- | --- | --- |
| `orca.bot` | `"alice"` | Orca bot name to deliver to (`orca bot list`). |
| `orca.chat` | `null` | Default chat: an id from `orca bot chats --bot <name>`; `null` = the bot's current open Home Chat, looked up for every message (Home Chats rotate). Used for channels routed to the default, and when creating a channel's chat fails. |
| `orca.channelChats` | `{}` | Fixed routes: `{ "<channel, thread or DM channel id>": "chat:<id>" }`. The key `"dm"` matches every DM. |
| `orca.unmappedChannels` | `"new-chat"` | A channel with no fixed or remembered route: `new-chat` = start a chat for it on its first message and remember it; `default` = use `orca.chat`. |
| `orca.method` | `"agent"` | `agent` = `orca agent send` (works from a background service). `orchestration` = `orca orchestration send --to bot:<bot>` (needs an Orca terminal or `orca.from`). |
| `orca.from` | `null` | Sender handle passed as `--from`, for the `orchestration` method only. |
| `orca.messageType` | `"handoff"` | For `orchestration` only: `handoff` or `question`. |
| `orca.bin` | `/Applications/Orca.app/Contents/Resources/bin/orca` | Absolute path to the `orca` CLI (a service manager usually does not have the Orca `PATH`). The default is the macOS app path; set it on other OSes. |
| `orca.timeoutSeconds` | `60` | How long to wait for the `orca` CLI. |
| `allowedUserIds` | — (required) | Discord user IDs whose messages are forwarded. |
| `listen.mentions` | `true` | Forward messages that @mention the bot. |
| `listen.dms` | `true` | Forward DMs to the bot. |
| `listen.replies` | `true` | Forward a Discord reply to one of the bot's own messages, even with the reply ping turned off. |
| `listen.conversationMinutes` | `10` | Conversation window: after the bot posts in a channel or thread (or a message there is forwarded), forward allowed users' messages there without a mention for this many minutes. Each new post or forwarded message extends it. `0` disables it. |
| `listen.channels` | `[]` | Channel IDs where every allowed message is forwarded, mention or not. |
| `typing.enabled` | `true` | Show the typing indicator while waiting. |
| `typing.timeoutSeconds` | `180` | Give up on the typing indicator after this long. |
| `token.env` | `"DISCORD_BOT_TOKEN"` | Env var checked first. |
| `token.keychainAccount` / `token.keychainService` | `alice` / `alice-discord-bot-token` | macOS only: Keychain item used when the env var is unset. |
| `reactOnFailure` | `true` | React ⚠️ when delivery to Orca fails. |
| `notifyOnTurnFailure` | `true` | Reply with a short notice when Orca took the message but could not finish answering it. See [When a turn fails](#when-a-turn-fails). |
| `stateFile` | `~/Library/Application Support/orca-discord-bridge/channel-chats.json` | Where the bridge remembers the chats it created per channel. Set it in `config.json` to wherever you like; a relative path is relative to the config file. The default (the same on every OS) is a macOS-style location. |
| `log.file` | `null` | Log file of the `run` command, rotated by size. `null` = log to stdout and stderr. A relative path is relative to the config file. |
| `log.maxMegabytes` | `5` | Rotate the log file at this size. |
| `log.keep` | `3` | How many old log files to keep (`<file>.1` is the newest). |

### Sending to a dedicated chat

By default every message goes to the bot's current Home Chat. To keep Discord traffic in its own chat, list the
bot's chats and put the chat's id in `orca.chat`; the Home Chat is then never used:

```sh
orca bot chats --bot alice          # each row starts with chat:<id>
```

```json
"orca": { "bot": "alice", "chat": "chat:<id>" }
```

(`chat:<id>`, `orca_session_id:<id>` and a bare id are all accepted.) If that chat is later closed, delivery fails
and the message gets a ⚠️ reaction; update `orca.chat` and restart the bridge. Set `orca.unmappedChannels` to
`"default"` if every channel should share this chat; otherwise each channel gets its own (next section).

### Routing channels to chats

The bridge picks a chat for each message in this order:

1. `orca.channelChats[<thread id>]`, then `orca.channelChats[<channel id>]` (a thread's parent), then
   `orca.channelChats["dm"]` for a DM;
2. the chat it created earlier for that channel, from the state file;
3. `orca.unmappedChannels`: with `new-chat` (the default) it starts a new chat on the bot, titled
   `Discord #<channel name>` (`Discord DM <name>` for a DM channel), saves `channel id → chat id` in the state file,
   and delivers the message there; with `default` it uses `orca.chat`.

For example, to keep one room and all DMs in an existing chat and give every other channel its own:

```json
"orca": {
  "bot": "alice",
  "chat": "chat:<existing chat id>",
  "channelChats": { "<room channel id>": "chat:<existing chat id>", "dm": "chat:<existing chat id>" },
  "unmappedChannels": "new-chat"
}
```

How a chat is created: `orca orchestration send --chat new` needs an Orca sender terminal, which a background
service (launchd or similar) does not have, so the bridge uses a one-off bot automation instead: `orca automations create --bot <bot> --runs-in new
--disabled …`, `orca automations run`, reads the run's chat id from `orca automations runs`, renames the chat with
`orca chat rename`, and removes the automation again. The new chat's first turn is a short note saying which
channel it serves and that replies go through the reply helper; the Discord message follows right after.

- **Races.** Messages are queued per channel, and chat creation is single-flight per channel, so two messages
  arriving before the new chat exists still create only one chat; the second goes to the same chat.
- **Failure.** If creating the chat fails (or no chat appears within `orca.timeoutSeconds`), the message goes to
  the default chat instead and the error is logged; the next message from that channel tries again.
- **State file.** It only maps Discord channel IDs to the Orca chat IDs the bridge created for them (with the chat
  title and creation time); it holds no message text or history. JSON, mode 0600, written atomically:
  `{"version":1,"channelChats":{"<id>":{"chat","title","createdAt"}}}`. Delete an entry (and restart) to give a channel a fresh chat; move one into
  `orca.channelChats` to pin it. A closed chat is not detected automatically: delivery fails with ⚠️ until you
  remove its entry.
- **Logs** say which route each delivery used: `(config)`, `(state)`, `(created)`, `(default)` or `(fallback)`.

Check it (prints the effective settings, never the token):

```sh
node dist/cli/main.js check-config --config config.json
```

Run it in the foreground:

```sh
node dist/cli/main.js run --config config.json
```

## Replying from the Orca bot

Each forwarded message tells the bot how to answer. If the bot has its own Discord posting tool it can use that;
otherwise it can use the reply helper, which posts as a Discord reply with the same bot token (via the REST API,
so it works while the bridge is running):

```sh
node /path/to/orca-discord-bridge/dist/cli/main.js reply --config /path/to/config.json <channel_id> <message_id> reply.txt
echo "hello from alice" | node dist/cli/main.js reply --config config.json <channel_id> <message_id> -
```

To attach files or images, add `--file <path>` once per file, before or after the other arguments. With at least one
`--file`, the text may be left out:

```sh
node dist/cli/main.js reply --config config.json --file chart.png --file data.csv <channel_id> <message_id> reply.txt
node dist/cli/main.js reply --config config.json --file chart.png <channel_id> <message_id>
```

- All files go on the **first** message, the one that is the Discord reply. If the text is split, the rest of it follows
  in further messages without files. So if Discord refuses the files, no text has been posted either.
- Limits: 10 files, 20 MiB per file, and 25 MiB for the whole message. These are
  [Discord's](https://docs.discord.com/developers/reference#uploading-files) defaults; the higher per-file limit of
  boosted servers is not used.
- The files are checked before anything is posted. If one is missing, unreadable, not a regular file or too large, the
  command prints which one and why, posts nothing and exits with status 1.
- The bot needs the **Attach Files** permission in the channel.

Long replies are split into several messages of at most 2000 characters. `@everyone`, role and user mentions in
the reply text are not turned into pings (only the author of the replied-to message is notified).

## Reconnecting and missed messages

When the connection drops, the bridge reconnects with exponential backoff: about 1 second before the first attempt,
doubling up to about 60 seconds, with random jitter. It starts over after a successful connection. The log shows the
start of an outage, a summary every 10 minutes and the recovery, not every attempt. If Discord cannot be reached when the
bridge *starts*, it exits with an error and leaves the restart to your service manager.

Discord replays missed messages only if it can resume the old session, which a longer outage prevents. So when a new
session starts, the bridge reads the recent history over the REST API and delivers what it would have forwarded:

- It looks in every server channel and active thread the bot can see, in the configured and remembered channels, and
  in the DMs of the users in `allowedUserIds`. Channels without new messages cost no request.
- The same rules apply as for live messages (allowlist, mentions, replies, DMs, conversation window).
- Messages are handed over in the order they were sent, marked as delayed and with the original send time.
- It goes back at most 24 hours, delivers at most the newest 50 messages per channel, and checks at most the newest
  500 or so per channel. The log says what was checked, delivered and left out.
- A message whose delivery failed (⚠️) is not sent again automatically; its author has to send it again. The exception:
  if the bridge restarts before a catch-up has finished, it can send such a message once more.
- Gaps of less than 5 seconds are ignored.
- Mentions in a thread that was archived again before the bridge came back are found only if that thread is itself in
  `orca.channelChats` or `listen.channels`.

The time of the last working connection and the ids of the last 1000 delivered messages (so that nothing is delivered
twice) are kept in `gateway-state.json`, next to `stateFile`. It holds no message text. On the very first start there
is no such time, so nothing is caught up on.

## Keeping it running

The bridge is a long-running process. To keep it running in the background, start it at login or restart it after
a crash, use your OS service manager or a process manager of your choice to run
`node /path/to/orca-discord-bridge/dist/cli/main.js run --config /path/to/config.json`, with `DISCORD_BOT_TOKEN` in its
environment if you do not use the macOS Keychain. The project does not ship auto-start scripts.

By default the bridge logs to stdout and stderr, which suits a service manager that handles logs itself (systemd, for
example). launchd does not: it appends to `StandardOutPath` forever, and because it holds that file open, the
bridge cannot rotate it. With launchd, let the bridge write and rotate its own log file:

```json
"log": { "file": "~/Library/Logs/orca-discord-bridge.log" }
```

and point `StandardOutPath` and `StandardErrorPath` in your plist at a **different** file, such as
`~/Library/Logs/orca-discord-bridge.crash.log` (launchd needs the full path, without `~`). That file then only gets
what Node.js prints itself, such as an uncaught error or a config file that cannot be read.

## Security notes

- **Token handling.** The token is read from `$DISCORD_BOT_TOKEN` or, on macOS, the Keychain at startup and held only in
  memory. It is never written to config or logs; the config loader refuses unknown `token.*` keys so a
  token cannot be pasted there by mistake; log lines are passed through a redactor that strips the token and
  anything token-shaped. The `orca` child process does not receive the token in its environment.
- **Allowlist.** Only the Discord user IDs in `allowedUserIds` reach the Orca bot. The Orca bot can act on your
  machine, so keep this list short. Bots, webhooks and system messages are always ignored.
- **Prompt injection.** Message text is passed between explicit markers, and text that imitates the end marker is
  neutralised, but the Orca bot still reads what the allowed user wrote. Treat the allowlist as the trust boundary.
- **No inbound network.** The bridge only makes outbound connections to Discord.
- **Process list.** `orca agent send` takes the message text as a command-line argument, so for the second or so the
  CLI runs, another local user could see it with `ps`. On a single-user machine this is usually fine; the
  `orchestration` method passes the body on stdin instead.
- **Logs** contain message, channel and user IDs, not message text. Every message the bridge sees but does not
  forward is logged at INFO with its id and the reason (`self`, `bot`, `system`, `not-allowed`, `not-addressed`, `already delivered`).
- **Orca identity.** Orca session variables (`ORCA_TERMINAL_HANDLE`, `ORCA_AGENT_SESSION_ID`, …) are removed from
  the `orca` child's environment, so a bridge started from inside an Orca agent terminal does not send as that agent.

## Development

```sh
npm ci
npm run typecheck   # src and test
npm run lint        # ESLint; enforces the rules in AGENTS.md, warnings fail too
npm test        # vitest: filtering, formatting, routing, catch-up, reconnect backoff, log rotation, orca commands, config, redaction, splitting, attachments, CLI arguments
npm run build
```

The source is split into layers, with dependencies going one way:

```
cli → server → discord / orca / platform → domain
```

| Directory | Holds |
| --- | --- |
| `src/domain` | Message types, the forwarding rules, conversation windows, routing, the choice of missed messages, the backoff schedule, the text given to the bot, and the attachment limits. Imports nothing else. |
| `src/discord` | The Gateway connection and its reconnect backoff, reading message history, conversion from discord.js types, the typing indicator, and posting replies. |
| `src/orca` | Running the `orca` CLI, creating chats, and sending messages to them. |
| `src/platform` | The config file, the token, the state files, reading files to attach, and logs with rotation. |
| `src/server` | The long-running bridge that connects the parts above, and the catch-up after a reconnect. |
| `src/cli` | Argument parsing and the `run`, `reply` and `check-config` commands. |

Coding rules are in [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
