# Workspace chat cassettes

Recorded ACP sessions between the app's chat client (`src/main/chat/chat-agent.ts`), or its commit
message agent (`src/main/chat/one-turn-agent.ts`), and the real
Claude Code adapter (`@agentclientprotocol/claude-agent-acp`). Tests replay them in place of the
adapter, so they need no network, no login and no `claude` binary.

| File                                    | What it is                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `repo/`                                 | The project every cassette was recorded in (copied to a temp folder first).                                                                                                                                                                                                                                                    |
| `<name>.jsonl`                          | One session: a header line `{cassette, adapter, claude}`, then `{from: "client" \| "agent", message}` per JSON-RPC message, in order.                                                                                                                                                                                          |
| `red-square.png`                        | The image the `image` cassette sends with its prompt, and `tests/e2e/chat.spec.ts` attaches.                                                                                                                                                                                                                                   |
| `acp-replayer.mjs`                      | Stands in for the adapter. Each client message must match the recording; one that doesn't makes it exit with a diff on stderr, which the chat shows. Agent messages are sent as soon as the client messages before them have arrived: nothing in a replay waits.                                                               |
| `acp-tee.mjs`                           | Used while recording: runs the agent's command and copies both directions to a log.                                                                                                                                                                                                                                            |
| `chat-options.jsonl`                    | Claude Code's model and effort as Settings reads them for the workspace chat: a never-prompted session switched to Haiku. Made by hand from `commit-message.jsonl` until it is next recorded. `tests/e2e/chat-agent-settings.spec.ts` replays it.                                                                              |
| `map-stopped.jsonl`                     | Hand-made from `map.jsonl`: it ends once the map turn's `session/new` is answered, for a map turn stopped before its session exists. `src/main/chat/chat-agent.test.ts` replays it.                                                                                                                                            |
| `hatfield/chat.jsonl`                   | The Hatfield chat (`hatfield acp --temporary`): answer, effort change, a SafeGuard approval denied then allowed, cancel. Its header's `adapter` is Hatfield's version. `tests/e2e/chat.spec.ts` replays it through the Hatfield launch profile.                                                                                |
| `hatfield/old.jsonl`                    | Hand-made from `hatfield/chat.jsonl`: its `initialize` answer without `sessionCapabilities.systemPrompt`, as an older Hatfield answers.                                                                                                                                                                                        |
| `hatfield/commit-message.jsonl`         | Hatfield's commit message (`acp --temporary --tools=read`) on `zai/glm-5.3-flash` at low effort, the diffs in the prompt. `src/main/chat/one-turn-agent.test.ts` and `tests/e2e/git-commit-message.spec.ts` replay it.                                                                                                         |
| `hatfield/commit-message-options.jsonl` | The Settings probe: a never-prompted session switched to `zai/glm-5.3-flash`, whose efforts are only low, high and max. `src/main/chat/one-turn-agent.test.ts` replays it.                                                                                                                                                     |
| `hatfield/commands.jsonl`               | A chat that only opens, in a project with two prompt templates (`review` with an `argument-hint`, `explain` without): Hatfield advertises them in an `available_commands_update`, which this recording keeps (others drop it). Recorded from an agent-core `main` build. `tests/e2e/chat.spec.ts` replays it for the `/` menu. |
| `cassette.mjs`                          | Normalizing (paths, ids, times, the account's email) and matching, shared by both.                                                                                                                                                                                                                                             |
| `commit-message-repo.mjs`               | Makes the repository the `commit-message` cassette was recorded in (the Commit panel's Generate), for the recorder and `tests/e2e/git-commit-message.spec.ts`.                                                                                                                                                                 |

The app runs the replayer when `HATFIELD_CHAT_AGENT_SCRIPT` points at it, reading the cassette named by
`HATFIELD_CHAT_CASSETTE` (see `tests/e2e/chat.spec.ts` and `src/main/chat/chat-agent.test.ts`).

## Recording

```sh
pnpm record:chat-cassettes            # every cassette
pnpm record:chat-cassettes answer     # just one
```

`pnpm record:chat-cassettes hatfield` records every Hatfield cassette (`hatfield/<name>` one of
them) from `hatfield` on your shell's PATH: the chat on your default model, the commit-message
ones on `zai/glm-5.3-flash`. The recorder writes project settings into its temp project so
SafeGuard asks before `rm` whatever your own settings say; nothing in `~/.hatfield` is changed.
`HATFIELD_EXECUTABLE` runs another Hatfield, such as a launcher for an agent-core checkout that
sets its own `HOME`, `HATFIELD_CACHE_DIR` and `HATFIELD_LOG_DIR` (how `hatfield/commands` was
recorded).

This runs real Claude Code on Haiku and costs a few cents. It needs:

- `claude` on your shell's PATH, logged in (the chat never uses `ANTHROPIC_API_KEY`).

The scripts in `scripts/record-chat-cassettes.ts` say what each session does. Re-record after
upgrading the adapter: a unit test fails while a cassette's `adapter` differs from the installed
one. Check the diff before committing: the normalizer replaces your home folder, the project
folder, generated ids, timestamps and email addresses, and drops the account status and usage
messages the app ignores.

A reply may name the project folder (an absolute path): the normalizer joins the streamed pieces a
path is split across before replacing it with `<cwd>`, which the replayer fills with the test's
folder. Recording fails if the temp folder or your home folder is still in the cassette.
