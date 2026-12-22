# hatfield-360

Electron desktop app (React + TypeScript, built with electron-vite).

## Getting started

Requirements: Node 24 (`.nvmrc`) and Corepack (`corepack enable` provides the pinned pnpm). Linux E2E runs without a display also need `xvfb`.

```bash
pnpm install
pnpm dev          # run the app with hot reload
pnpm check        # format, lint, typecheck, dead code, unit tests
pnpm test:e2e     # build and drive the real app with Playwright (hidden window)
pnpm verify       # check + test:e2e: the complete gate the task hooks run
pnpm package      # build installers for the current OS into release/
```

Contributor and agent rules live in [AGENTS.md](AGENTS.md). Agent skills are in `.agents/skills/` (linked into `.claude/skills/`).

## Agents working together

Assistants launched from the app (Claude Code, Hatfield) run in terminal panes and report their state to the app, which shows them in the Agents list. They can also work together without the user relaying anything:

- **Mailbox.** Assistants in panes are each other's peers: they list one another and exchange messages (`list_peers`, `message_peer`), delivered into the recipient's conversation.
- **Workers.** An assistant can start other assistants in the workspace's folders, choose their model and reasoning level, open a saved conversation as a worker, receive state-change notices, and read its status, reply or transcript (`start_worker`, `resume_worker`, `read_worker`, `stop_worker`, `close_worker`). Every worker is an ordinary visible pane; workers can't start workers, and each lead has a capped number of them (Settings).
- Every assistant is started with the launch command from Settings, never a built-in one.

How it works: [agent messaging and workers](docs/agents/agent-messaging.md), [launches](docs/agents/agent-launches.md), [status protocol](docs/agents/agent-status-protocol.md).

## Development workflow

- Tasks are GitHub issues tracked through the **Hatfield Status** issue field (task-workflow plugin / Hatfield extension). Config: `.hatfield/settings.yaml`; hooks: `.hatfield/task-hooks/` (setup installs deps, validate runs `pnpm verify`, under xvfb on headless Linux).
- Observational memory is served by the local Librarian (`http://127.0.0.1:8093/_mcp`), configured in `~/.hatfield/settings.yaml`.
- There is no PR CI; the validate hook is the gate. Releases: publish a GitHub release (or dispatch `.github/workflows/release.yml` with a ref) to check, package and smoke-test the app on Linux and macOS and upload the installers to the run. A published release gets them attached once both systems pass. macOS builds are unsigned for now.
- `.github/workflows/dependency-audit.yml` runs `pnpm audit` on the whole lockfile every Monday, read-only and without installing anything. Its run summary lists every advisory with its dependency path; the run fails for high or critical advisories or an audit that didn't complete. To triage, check whether the path is shipped and reachable in the app, then prefer a compatible update of the parent, then a narrow `overrides` entry in `pnpm-workspace.yaml` within the major the parent supports, with the condition for removing it; record anything left open in an issue. Don't use `pnpm audit --fix`, ignore an advisory or bypass `minimumReleaseAge`.
