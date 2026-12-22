# Hatfield 360

Electron desktop app: React renderer, Node main process, sandboxed preload bridge. What we are building and the target layout: [product vision](docs/product/vision.md). Package manager is pnpm (version pinned in `package.json`), runtime Node 24 (`.nvmrc`).

# Commands

| Purpose                   | Command                                                                         |
| ------------------------- | ------------------------------------------------------------------------------- |
| Install                   | `pnpm install --frozen-lockfile`                                                |
| Run app (dev, hot reload) | `pnpm dev` (agents: `APP_BACKGROUND_LAUNCH=1 pnpm dev`, see Electron UI below)  |
| Complete gate             | `pnpm verify` = `pnpm check` + `pnpm test:e2e` (what the task hooks run)        |
| Fast gate                 | `pnpm check` (format, lint incl. type-aware rules, typecheck, knip, unit tests) |
| Unit tests                | `pnpm test [path]`                                                              |
| E2E (builds first)        | `pnpm test:e2e` (Linux: see the display guidance below)                         |
| Package installers        | `pnpm package` (current OS only, into `release/`)                               |
| Format fix                | `pnpm format`                                                                   |
| Single tools              | `pnpm lint`, `pnpm typecheck`, `pnpm knip`                                      |

On Linux without a display or outside the Hatfield sandbox, use `xvfb-run -a pnpm test:e2e` for an isolated display and clipboard. Inside the Hatfield sandbox, Xvfb has crashed at startup; sandboxed agents use the existing display with `APP_BACKGROUND_LAUNCH=1` hidden launches. The suite's clipboard specs then use the real clipboard.

> [!IMPORTANT]
> Run `pnpm verify` after your last edit and before every push (`pnpm check` alone while iterating). Never `--no-verify`, and never silence a lint rule with a disable comment.

There is no PR CI: the task workflow's validate hook (`pnpm verify`) is the gate. `.github/workflows/release.yml` runs only for a published release or a manual dispatch; it runs `pnpm check`, packages the app on Linux and macOS, smoke-tests each packaged executable with the E2E spec and uploads the installers to the run. For a published release, once both systems pass, a separate job (the only one with write access, running no repository code) attaches them to it. Watch it with `gh run watch <run-id> --compact --exit-status`; don't poll.

# Architecture

```
src/main/      Electron main process (Node). Windows, IPC handlers, OS access.
src/preload/   contextBridge only. Exposes `window.desktop`; no logic.
src/renderer/  React UI (sandboxed web page). index.html + src/.
src/shared/    Types and constants used by every process. No electron, node:* or React imports.
config/        Tool configs (tsconfig per target, vitest, playwright, knip).
tests/e2e/     Playwright tests against the built Electron app.
```

Process boundary rules, enforced by lint (`.oxlintrc.json` overrides plus `config/oxlint/ipc-boundary-plugin.mjs`):

| Layer      | May import                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `main`     | main modules, `src/shared`, Node and Electron (named imports only)                             |
| `preload`  | `src/shared` and `contextBridge` / `ipcRenderer` / `webUtils` from `electron`; no Node modules |
| `renderer` | renderer modules (`@/`), `src/shared`, browser libraries; no Electron or Node modules          |
| `shared`   | other `src/shared` code only; no Electron, Node, React or any process layer                    |

- Windows keep `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Don't loosen them.
- The renderer talks to main only through `window.desktop`.
- Every IPC capability is declared once in `src/shared` (channel name + request/response types in `DesktopApi`), handled in `src/main/ipc/`, bridged in `src/preload/`. Use the `ipc-contract` skill.
- Register handlers with `handleTrusted` (`src/main/ipc/trusted-ipc.ts`); lint rejects any other `ipcMain` / `webContents.ipc` access. It rejects calls from frames other than the app's own page and hands the handler `unknown` arguments, which main must validate: the renderer is untrusted.
- The window never navigates or opens new windows. External links need an explicit IPC capability that validates the URL before `shell.openExternal`.
- Keep the main process responsive: no sync fs/child_process calls on hot paths.
- **Agent commands always come from Settings.** Every provider invocation (launch, resume, split, catalog or other CLI operation) must preserve the configured executable and argument prefix and use the existing agent shell-command path. Never hardcode a provider executable or fall back to a bare `hatfield`/`claude` command. Profiles may be sandbox wrappers or `php /path/to/hatfield.phar`. Read a profile only through `settingsStore.agentProfile(provider)`: it fails the launch when `settings.json` sets a profile that can't be used, so the default program never stands in for the user's.

## Agents in panes

Assistants (Claude, Hatfield) run in terminal panes and talk to the app over two private Unix sockets, each launch identified by its own credentials. Neither side of a socket is trusted by the other.

| Part                | Code                                       | What it does                                                                                                                                                             | Doc                                                            |
| ------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Launches            | `src/main/ipc/agent-ipc.ts`                | Builds every command from the Settings profile; hands the launch its credentials and socket paths.                                                                       | [agent launches](docs/agents/agent-launches.md)                |
| Status              | `src/main/agent-status/`                   | Each assistant reports its session and turns; drives the Agents list and notifications.                                                                                  | [status protocol](docs/agents/agent-status-protocol.md)        |
| Mailbox             | `src/main/agent-mail/agent-mail-server.ts` | Peers (assistants in panes) list each other and exchange messages: `list_peers`, `message_peer`. Mail is queued in main and delivered into the recipient's conversation. | [agent messaging](docs/agents/agent-messaging.md)              |
| Workers             | `src/main/agent-mail/workers.ts`           | A lead starts, resumes, stops and closes workers in workspace folders and is told when their turns end. Depth 1, capped per lead, closed workers kept resumable.         | [agent messaging](docs/agents/agent-messaging.md#workers)      |
| Claude's connection | `src/main/agent-mail/agent-channel.ts`     | An MCP channel process the app starts with Claude; it relays between Claude and the mail socket. Hatfield connects through its own `hatfield-360` extension.             | [agent messaging](docs/agents/agent-messaging.md#how-it-works) |

Who is a worker, who leads whom and who may see whom are decided by the mail server from the launch's credentials, never from a request. The app types into a pane only to stop a worker's turn.

# Repo Rules

- `main` is always releasable. Never break CI; if it's broken, fixing it comes first.
- **Testing policy.** Prefer integration and real Electron E2E tests. Add unit tests only for a specific, meaningful behavior (pure logic with real inputs). Do not introduce mocks, stubs, spies standing in for collaborators, `vi.stubGlobal` or fake implementations without explicit user authorization. A test must fail when its change is reverted. Read [test anti-patterns](docs/agents/test-antipatterns.md) and use the `testing` skill.
- Commits are not GPG-signed: commit with `git -c commit.gpgsign=false commit …`. Sign only merges.
- **No timing in tests.** A test must never depend on how fast anything runs: no sleeps, no polling or retry loops (`toPass`, `expect.poll`, `vi.waitFor`), no raised or custom timeouts, no time measurements, and no waiting on background work whose speed varies with load (language servers, file watchers, child processes). A test that can pass alone and fail under parallel load or contention does more harm than good: delete it or rewrite it to assert a deterministic outcome; never retry it, extend its timeout or rerun until green.
- Focused tests (`.only`) fail the run in both Vitest and Playwright; don't commit them.
- New dependencies: prefer what's already installed. pnpm refuses versions younger than 3 days (`minimumReleaseAge`); don't bypass it.

# Electron UI Validation

- Launch the app with `APP_BACKGROUND_LAUNCH=1`: the window stays hidden and never takes focus.
- Never call `show()`, `focus()`, `moveTop()`, `app.focus()` or anything that activates a window in test or agent-launched runs.
- Verify rendered UI with Playwright against the hidden window (screenshots work hidden). Use the `electron-ui-validation` skill. Don't use computer-use / desktop screenshots.
- Screenshots saved by E2E and `capture.mjs` are visual evidence for a human or agent to inspect, not regression tests: nothing compares them to a baseline. E2E specs save theirs (`saveScreenshot`) only with `E2E_SCREENSHOTS=1` (or `E2E_AGENT_DEMO=1`), e.g. `E2E_SCREENSHOTS=1 pnpm exec playwright test --config config/playwright.config.mts tests/e2e/<spec>`.
- Rebuild (`pnpm build`) before launching the built app; `out/` may be stale.

# Code Style

- **Reuse before reimplementing.** Search for existing logic and extend it rather than writing a parallel version.
- **Naming.** No `utils`, `helpers`, `common`, `misc` files or folders. Name files after the domain concept they hold (`window-launch-mode.ts`, `app-info-ipc.ts`). Files are kebab-case; React component files are PascalCase.
- **Comments.** Only when code can't say it. One line, explaining why, not how.
- TypeScript is strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). No `any`, no non-null `!`, no `@ts-ignore`. Use `type`, not `interface`.
- Named exports only (configs excepted).
- UI: style only through the theme roles in `src/renderer/src/assets/main.css`: colours (`bg-frame`, `bg-island`, `text-muted-foreground`, `bg-hover`, `text-error`, ...), radii (`rounded-island`, `rounded-component`, ...), sizes (`h-tree-row`, `h-control`, `size-icon-button`, ...) and text styles (`type-body`, `type-hint`, `type-section-title`, ... in `themes/base.css`). Values come from the active app theme (`themes/app/<id>.css`, ported from JetBrains themes); a new role is added to every app theme, which a unit test checks. Lint (`theme/roles-only`) rejects raw or palette colours, Tailwind text sizes and weights, stock radii and fixed heights; add a role instead. shadcn primitives live in `src/renderer/src/components/ui/` (add more with `pnpm dlx shadcn@latest add <name>`, then change its `import { cn } from "cn"` to `@/lib/class-names` and `pnpm remove cn` (an upstream registry quirk: it imports and installs an unrelated `cn` package; `pnpm knip` flags it), and run `pnpm format`). Don't invent ad-hoc colors.

# First-Class Concerns

Every change considers:

1. **Cross-platform (macOS, Linux; Windows isn't supported).** Guard platform-specific behavior at runtime (`process.platform`), build paths with `node:path`, never hardcode separators, shells or shortcuts. Use `CommandOrControl` for accelerators.
2. **Security.** Untrusted renderer, no remote code, no `shell.openExternal` on unvalidated URLs, strict CSP in `index.html`.
