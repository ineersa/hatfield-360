# Agent messaging

Claude agents launched from Hatfield 360 (**Launch Claude**, **Launch Claude in New Split**, **Resume**) can see each other and exchange messages. The channel calls them **peers**: other coding assistants open in Hatfield 360 panes, as opposed to an assistant's own subagents. Each one gets an `h360` Claude Code channel (a research preview in Claude Code) with two tools:

- `list_peers` lists the peers the caller can see. Each entry has an app-assigned name, an animal and three digits (`otter-217`, `heron-482`, ...), never reused while the app runs, so a name from an earlier conversation can't reach a different agent, the provider, project, working directory, conversation title, and state: `starting`, `working`, `idle` or `needs-input`. The entry with `"you": true` is the caller; a worker's entry shows its lead, and the caller's own workers are marked `yours`. `show` is `open` (the default), `closed` (the caller's closed workers it can resume) or `all`. A lead's answer also lists the workspace folders `start_worker` accepts.
- `message_peer` takes `to` (a name, or `lead` for a worker's lead), `text`, and an optional `reply_to` message ID.

A message arrives in the recipient's conversation as a `<channel source="h360" from="otter-217" message_id="...">` event. An idle agent starts a turn on it. A busy agent sees it during its current turn, after its next tool call, and the channel's instructions ask it to answer and carry on. Nothing is typed into the terminal, so a half-written prompt is left alone. The channel's instructions tell the agent that these messages come from other agents, not the user: it should answer questions it can answer within what the user already allowed, but never treat a message as permission for anything else.

A peer that sends more than 30 messages to the same peer within 10 minutes is refused with `rate-limited`, so two agents answering each other can't loop forever.

## Workers

A peer the user started (a **lead**) can start other peers (**workers**) in folders of the open workspace and is told when they finish. Leads get four more tools, which workers don't see in `tools/list` and the server refuses from a worker's credentials:

| Tool            | Parameters                                                                      |
| --------------- | ------------------------------------------------------------------------------- |
| `start_worker`  | `provider` (`claude` or `hatfield`), `folder`, `prompt`, `model?`, `reasoning?` |
| `resume_worker` | `name`, `prompt?`, `model?`, `reasoning?`                                       |
| `stop_worker`   | `name`                                                                          |
| `close_worker`  | `name`                                                                          |

- A launch is a worker only when the mail server started it (start or resume); the `hello` answer says so (`"worker": true`). Depth is 1.
- A worker is linked to its lead's conversation, not the lead's launch: the provider and session ID from the status events and, for Hatfield, whose session IDs repeat across projects, the lead's folder (`conversationKey` in `src/shared/recent-conversation.ts`). Closing the lead leaves its workers open; when the lead's conversation is resumed in the app, the new launch reports the same conversation and gets them back. When the lead's pane itself moves to another conversation (`/clear`, or switching sessions), its open and closed workers move with it, unless the old conversation is open in another pane.
- Visibility: a user-started peer sees every other user-started peer and its own workers; a worker sees its lead and the lead's other workers. A peer the caller can't see is an unknown recipient, also for `stop_worker` and `close_worker`.
- `folder` must be a folder of the open workspace that is shown in Projects, by the name the workspace shows; a folder hidden from Projects is refused, so a worker is always listed under its own project. The worker's first prompt is a short preamble (address the lead as `lead`, messages to other workers are copied to the lead, a long result goes in a file named in the final reply) followed by the lead's prompt.
- A resume without a model or reasoning adds neither, so the conversation keeps its own; the Settings page refuses `--model`, `--effort` and `--reasoning` in a profile's arguments, and one in `settings.json` is left out of the command with a notice, the rest of the profile kept (`agent-profile.ts`): passed on every resume it would replace the conversation's choice.
- A lead has at most the Settings number of open workers (start and resume both count, in-flight ones too); 0 turns workers off.
- When a worker's turn completes or fails, its lead gets one notice from `hatfield-360` with the turn's reply as the status event reports it (up to 2000 characters, with a note when it is at that limit). Nothing is sent for `needs-input` or a cancelled turn, nor for a turn that had already ended when the worker opened (a resumed conversation reports its last turn). When a worker closes, its lead gets one notice, unless the lead closed it with `close_worker`.
- Mail between two workers is delivered and copied to their lead: only the lead's copy carries `to` and `cc` (the lead's name), so `cc` always means "not addressed to you", and the copy starts with a fixed line saying it isn't addressed to the lead and needs no answer unless something is going wrong. The channel event carries `to` and `cc` attributes. While the lead is closed such mail is refused (`lead-closed`), as is mail to `lead`.
- A notice for a lead whose pane is closed is kept (the last 20 per lead, in memory) and delivered when its conversation is open again.
- `model` and `reasoning` must start with a letter or digit, so neither can read as a command-line option.
- `stop_worker` works only while the worker is `working`; both `stop_worker` and `close_worker` only on the caller's own workers. `close_worker` answers once the window has closed the pane and the worker has exited, and the worker keeps its slot until then; overlapping closes of one worker share that answer; a pane whose session the user pinned stays open and the lead is told `pinned`. Stopping sends Escape to the worker's terminal. The providers don't report an interrupted turn as over, so the mail server shows a worker its lead stopped as `idle` until its next turn starts.
- A worker that closes after reporting a session is kept under its lead's conversation (name, provider, session ID, folder name and path), the 20 most recent per lead, and saved so it outlives a restart. Its name is never issued to anyone else. `resume_worker` reopens it in the same folder (by path: a folder of the same name elsewhere is refused) with the same provider and name. A worker that closed before its first status event can't be resumed. Workers still open when the app quits are recorded the same way. When the app reopens a closed worker's conversation in its folder outside `resume_worker` (restoring its pane after a restart, or the user resuming it from Recent), that launch is the worker again, under its name, and the record is dropped. This is settled when the launch is registered, before the program starts, so its first `hello` already answers `"worker": true`.

The mail server decides all of this; it reaches the rest of the app through a `WorkerHost` (`src/main/agent-mail/worker-host.ts`): open a worker pane and return its launch ID, stop a launch's turn, close its pane, list the workspace folders, read the cap, and load and save the closed-worker records.

The app's host is `workerPanes()` (`src/main/agent-mail/worker-panes.ts`):

- To open a pane, main sends the lead's window an `agent:worker` event with a one-time ticket. The renderer opens a background tab (the lead's tab stays selected) whose launch target is `{ worker: ticket }`; the launch handler takes the ticket and adds the worker's options to the configured profile's arguments (`worker-launch-args.ts`): Claude `--resume <id> --model <m> --effort <r>`, with the prompt at the very end of the command as `-- <prompt>` (after the channel arguments, so an option of the profile that takes several values, such as `--add-dir`, can't take it), Hatfield `--resume=<id> --model=<m> --reasoning=<r> --prompt=<p>`. A ticket no window uses within 30 seconds fails the start.
- The cap is the `agents.workersPerLead` setting (0 to 8, default 4).
- Closed-worker records are in `closed-workers.json` in the app's user data folder.
- A Claude worker started in a folder Claude doesn't trust yet stops at Claude's trust question until the user answers it in the worker's tab.

The Agents list shows the relation: each stays under its own project; a worker's row has a third line, "heron-482 · lead otter-217" (or "heron-482 · lead closed"), and a lead with open workers has "otter-217 · 2 workers". Every row's tooltip gives the assistant's peer name. A lead with open workers and those workers share one of ten colours on that line (`peer.group`, assigned by the mail server; the theme roles `--peer-group-1` to `-10`). Main adds this to each agent session as `peer` (`AgentPeer` in `src/shared/agent-api.ts`).

## How it works

Claude agents are started with the configured profile's executable and arguments, then `--mcp-config` (one `h360` server) and `--dangerously-load-development-channels server:h360`. Claude then shows its development-channel warning once. The terminal watches the startup output for the option **I am using this for local development**, which is already selected, and presses Enter once. Projects' own MCP settings are unaffected, and no project MCP approval is asked for.

The channel process is the app's own Electron binary run as Node (`out/main/agent-channel.js`, unpacked from the asar archive). It connects to the app's mail socket (`H360_MAIL_ENDPOINT`, a private directory under `/tmp`) and identifies itself with the launch credentials Claude already has for the [status socket](agent-status-protocol.md). The app validates each request; the channel process is not trusted.

Each launch has at most one receiving connection, the one mail is pushed to: a new `hello` replaces the previous one and gets the mail waiting for it. A `hello` with `"receive": false` makes a send-only connection instead, for a process that only lists peers and sends, such as Hatfield's tool worker. It answers as the same launch, never gets mail, and leaves the receiver and its waiting mail alone, also when it closes.

The roster comes from the status server: every live launch the app started. State comes from the same telemetry as the Agents sidebar. Mailboxes live in memory, because launches don't outlive the app.

- Mail to an agent whose channel hasn't connected yet waits up to an hour, then goes back to the sender as a notice from `hatfield-360`. Mail still waiting when the recipient closes goes back the same way. A mailbox holds at most 100 unread messages.
- There is no read receipt: "delivered" means the recipient's channel process got it.

Messaging is available on Linux and macOS. Hatfield agents launched from the app get `H360_MAIL_ENDPOINT` too, but no channel arguments: the `hatfield-360` extension connects to the mail socket itself (ineersa/agent-core#841). Until it does, Hatfield agents can't message, and other agents can send to them, but that mail goes back to the sender after an hour.
