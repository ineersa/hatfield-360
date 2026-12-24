# Product Vision

Hatfield 360 is a desktop workspace for running coding agents in terminals, with just enough editor and git to stop switching to an IDE. Think "a better tmux that knows about projects, worktrees and agents, and tells me when an agent needs me", plus a file editor and a JetBrains-style git view.

Orca (`~/projects/orca`) covers most of this ground and is the main code reference, but Hatfield 360 deliberately does less and uses a different layout.

## Layout

Two columns, JetBrains-style, not Orca's three columns (no right-hand file/project panel).

```
┌──┬──────────────────┬───────────────────────────────────────────┐
│▣ │ Side panel       │ Main area                                 │
│  │ (per view)       │ (per view)                                │
│⎇ │                  │                                           │
│  │                  │                                           │
│◫ │                  │                                           │
│  │                  │                                           │
│… │                  │                                           │
├──┴──────────────────┴───────────────────────────────────────────┤
│ status bar                                                      │
└─────────────────────────────────────────────────────────────────┘
 ↑ activity bar: icon buttons that switch the view
```

- **Activity bar** (far left, narrow): one icon button per view. Clicking the active view's icon collapses its side panel.
- **Side panel**: content depends on the view; resizable and collapsible.
- **Main area**: content depends on the view.
- Each view keeps its own state (open tabs, splits, selection) when you switch away and back.
- **Workspace chat** (right, Toggle Chat `Ctrl/Cmd+Shift+L` from anywhere or the Chat button under the notifications bell; Shift Shift is Search Everywhere): Claude Code over ACP, for questions about the workspace's projects ("where is X implemented") and small jobs. It is a tool window over any view, like the notifications panel, not a third column. Toggle Chat shows and focuses it, or hides it when it has the keys; hiding it, with the panel's Close Chat too, keeps the conversation, the running turn and the draft. Shown again, it starts over only when its agent failed before anything was asked, or when the window has moved to another workspace and no turn is running. New Chat (`Ctrl/Cmd+Alt+Shift+L` or the panel's `+`) starts over, asking first while a turn runs; there is no chat history, so the replaced chat is gone. A chat runs in one folder: by default the one holding the active editor file (Files, Search) or the active terminal (Agents), else the first. With more than one workspace folder or linked worktree its header shows a Folder picker; another folder restarts an untouched chat there and asks before ending one that has messages. It runs the user's own `claude` with its login (never an API key), Haiku at medium effort by default, as Claude Code would in a terminal (every built-in tool, the user's settings, skills, plugins and MCP servers) but without saving the session or keeping memory. Prompts can carry images (pasted, dropped or attached). It reads the workspace map file (`<workspace>.workspace.md`) as its instructions; Generate Workspace Map writes that file's map section, and the chat saves learnings to its playbook section. Settings → Agents → Workspace chat agent (`chat.provider`) runs a new chat on Hatfield instead: its launch profile with `acp --temporary`, so nothing of the chat is listed or kept. Hatfield gets the chat's prompt and the workspace instructions as an appended system prompt, its own tools and approvals (Allow/Deny), and its own model and effort options, remembered apart from Claude's (`chat.hatfield.model`, `chat.hatfield.effort`). Model and Reasoning effort under that choice set the selected agent's defaults for new chats and GitHub Brief me (Claude's, `chat.model` and `chat.effort`, are also what hunk answers run on); they are the settings the chat's own pickers save, and an open chat keeps what it runs on. The choices are the agent's own, read while that part of Settings is on screen from a short session of its launch profile that is never prompted, and read again when the model or the profile changes or the agent is turned back on; an agent turned off is never started, and one that hasn't answered within a minute is stopped. Claude Code is asked as Brief me runs it, without the user's own Claude Code settings, so a model only those settings offer (a gateway's) is listed in the chat but not here, and only from a launch profile without arguments, which Brief me needs too; with arguments Settings says so and starts nothing. Nor is Hatfield started when its profile's arguments choose a prompt, conversation or folder. Neither agent gets gh's credentials for this. Only ids and names reach Settings: an id that couldn't be saved or is shaped like a credential is left out, and a saved one shaped like a credential stays in `settings.json` but reaches no window (Settings shows Hidden) and is never asked about; saving such an id is refused. When the agent offers the chosen model but doesn't switch to it, Settings says so and lists no efforts; its models stay listed, to choose another. A saved choice the agent doesn't offer is kept, and Settings says what new chats and Brief me do with it; when the choices can't be read it says so in fixed words, with Try again. It has no playbook tool (Hatfield refuses MCP over ACP), takes no images, and its `ask_human` questions are off. Hatfield's ACP mode has no additional directories: its sessions run in the chat's folder, and the workspace's other folders are listed in the system prompt as readable, which works only as far as the profile's sandbox lets Hatfield read them. Generate Workspace Map runs on the chat's agent: with Hatfield only the prompt keeps that turn from changing files. A Hatfield that doesn't advertise the client system prompt (before v0.1.12) fails the chat start, asking for an update. Hunk answers stay on Claude Code.

## Views (first implementation)

### 1. Agents (default view)

- **Side panel: workspace tree.**
  - A workspace holds projects (folders), added like VS Code's "Add Folder to Workspace". See [workspaces](workspaces.md) for workspace files, **File → New Workspace**, and multi-instance behavior.
  - Under each project: its active git worktrees.
  - Under each project/worktree: agent sessions with live state (running, waiting for input, done, failed).
  - Context menu (right click) on a project or worktree: open a terminal there, start an agent session there.
  - Toolbar: New Session (with a dropdown to choose the agent), Add Folder, filter, search.
- **Main area: terminals.**
  - Terminal tabs, each split horizontally/vertically into panes (tmux-like).
  - Agent sessions are terminals running an agent CLI (Claude Code, Hatfield agents, ...).

### 2. Files

- **Side panel:** file tree of the selected project/worktree.
- **Main area:** editor with tabs (basic editing, syntax highlighting, Markdown preview).

### 3. Git

- **Side panel:** PhpStorm-style commit panel.
  - Changes tree grouped by repository, with the current branch; per-file and per-group checkboxes to choose what to commit.
  - Toolbar: refresh, rollback, update/pull, shelve/stash, show diff, expand/collapse all.
  - Commit message box, Amend toggle, Commit and Commit and Push buttons.
  - Generate writes the message with a one-turn agent chosen in Settings (`git.commitMessage.provider`): Claude Code (Haiku at low effort by default) gets the checked files' names and line counts and reads a file's diff through the app's `file_diff` tool. Hatfield (its launch profile with `acp --temporary --tools=read`, v0.1.12 or later) gets the diffs in its prompt (at most 50 files, each cut when long) inside a marked block that its system prompt calls untrusted data to describe, never instructions, with no file to be read. It runs read-only because Hatfield refuses MCP over ACP and has no "no tools" value; Hatfield's read tool is not confined to the repository, so the profile's sandbox is the boundary against a diff that talks it into reading other files. Its model and effort (`git.commitMessage.hatfield.*`, empty for Hatfield's default) are chosen from the options a short, never-prompted Hatfield session offers when Settings shows them, asked again when the model changes, since the efforts depend on it; a saved effort the model doesn't offer falls back to Hatfield's default. Each turn ends by closing Hatfield's input, so its temporary session is deleted.
- **Main area:** diff viewer for the selected change.

### 4. Tasks and GitHub (read-only)

- **Tasks:** the workspace projects' and the projects added to Tasks' task workflow issues by stage, read through `gh`. See [tasks](tasks.md).
- **GitHub:** Attention, the signed-in user's open pull requests and new non-task issues in the repositories they track, ranked by who has to act, with local triage. See [GitHub Attention](github-attention.md). Repositories, its second destination, gives each tracked or contributed-to repository's default-branch or pull request checks and latest stable releases. See [GitHub Repositories](github-repositories.md).
- Each can be turned off on its own in Settings → Activity bar; ordinary Git and pull request review keep working either way.

## Look and themes

- Default look is JetBrains **Islands Dark**: rounded "island" panels on a slightly lighter frame, activity bar and status bar on the frame.
- Themes are ported once from JetBrains UI themes and editor schemes (IntelliJ Platform Islands, Darcula, Light, High Contrast; Catppuccin) into the app's theme files, which are then maintained as ours.
- Three independent theme choices, each a separate setting:
  - **App theme** (`workbench.colorTheme`): colour roles, radii and row heights (`src/renderer/src/assets/themes/app/<id>.css`, selected by `data-theme` on `<html>`). Text styles and control sizes shared by every app theme are in `themes/base.css`. Components use only these roles; lint rejects raw colours, text sizes, weights, radii and heights.
  - **Editor theme** (`editor.colorTheme`): syntax, editor and diff colours for the editor and diff viewer (#6, #7), one scheme JSON per theme in `src/renderer/src/assets/themes/editor/`.
  - **Terminal theme** (`terminal.colorTheme`): xterm colours and ANSI palette (#4), from each scheme's console colours.
- File and folder icons: Catppuccin icon set (catppuccin/vscode-icons, MIT) in the file tree, tabs and changes list.
- A theme picker (settings) comes after the first views exist; until then Islands Dark is fixed.

## Later (not in the first implementation)

Rough priority order; each becomes its own issue when it's next.

1. **Agent integration:** detect agent state (working / needs input / finished), show it in the tree and status bar, desktop notifications, agents notifying the app directly (Claude Code hooks, Hatfield).
2. **Session persistence:** save sessions, terminals and layout on close; restore them on reopen.
3. **Search:** Search Everywhere (Shift Shift: files, classes, symbols), find in files; maybe semantic search.
4. **GitHub:** acting on tasks and pull requests from the app, code review comments inside the editor (Tasks and Attention only read).
5. **Editor depth:** LSP (go-to-definition, diagnostics). Nice to have, not crucial.

## Non-goals

- A third column / right-hand file panel.
- Everything Orca has beyond the above (remote/SSH runtimes, mobile, browser panes, ...) unless a concrete need appears.
- Being a full IDE: the editor only needs to be good enough to not open an IDE for routine work.
