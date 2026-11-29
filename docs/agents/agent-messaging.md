# Agent messaging

Claude agents launched from Hatfield 360 (**Launch Claude**, **Launch Claude in New Split**, **Resume**) can see each other and exchange messages. Each one gets an `h360` Claude Code channel (a research preview in Claude Code) with two tools:

- `list_agents` lists the agents open in the app. Each entry has an app-assigned name, an animal and three digits (`otter-217`, `heron-482`, ...), never reused while the app runs, so a name from an earlier conversation can't reach a different agent, the provider, project, working directory, conversation title, and state: `starting`, `working`, `idle` or `needs-input`. The entry with `"you": true` is the caller.
- `send_message` takes `to` (a name), `text`, and an optional `reply_to` message ID.

A message arrives in the recipient's conversation as a `<channel source="h360" from="otter-217" message_id="...">` event. An idle agent starts a turn on it. A busy agent sees it during its current turn, after its next tool call, and the channel's instructions ask it to answer and carry on. Nothing is typed into the terminal, so a half-written prompt is left alone. The channel's instructions tell the agent that these messages come from other agents, not the user: it should answer questions it can answer within what the user already allowed, but never treat a message as permission for anything else.

## How it works

Claude agents are started with the configured profile's executable and arguments, then `--mcp-config` (one `h360` server) and `--dangerously-load-development-channels server:h360`. Claude then shows its development-channel warning once. The terminal watches the startup output for the option **I am using this for local development**, which is already selected, and presses Enter once. Projects' own MCP settings are unaffected, and no project MCP approval is asked for.

The channel process is the app's own Electron binary run as Node (`out/main/agent-channel.js`, unpacked from the asar archive). It connects to the app's mail socket (`H360_MAIL_ENDPOINT`, a private directory under `/tmp`) and identifies itself with the launch credentials Claude already has for the [status socket](agent-status-protocol.md). The app validates each request; the channel process is not trusted.

Each launch has at most one receiving connection, the one mail is pushed to: a new `hello` replaces the previous one and gets the mail waiting for it. A `hello` with `"receive": false` makes a send-only connection instead, for a process that only lists agents and sends, such as Hatfield's tool worker. It answers as the same launch, never gets mail, and leaves the receiver and its waiting mail alone, also when it closes.

The roster comes from the status server: every live launch the app started. State comes from the same telemetry as the Agents sidebar. Mailboxes live in memory, because launches don't outlive the app.

- Mail to an agent whose channel hasn't connected yet waits up to an hour, then goes back to the sender as a notice from `hatfield-360`. Mail still waiting when the recipient closes goes back the same way. A mailbox holds at most 100 unread messages.
- There is no read receipt: "delivered" means the recipient's channel process got it.

Messaging is available on Linux and macOS. Hatfield agents launched from the app get `H360_MAIL_ENDPOINT` too, but no channel arguments: the `hatfield-360` extension connects to the mail socket itself (ineersa/agent-core#841). Until it does, Hatfield agents can't message, and other agents can send to them, but that mail goes back to the sender after an hour.
