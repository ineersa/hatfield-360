# Workspaces

A Hatfield 360 workspace stores its folders (projects and plain folders), saved terminal layout, workspace map instructions reference, and workspace language server options in a `.hatfield-workspace` file.

## Default workspace and reopening

- **Default Workspace** is app-owned and stored at `<userData>/workspaces/default.hatfield-workspace`.
- On a normal launch, Hatfield 360 reopens the last open workspace recorded in `<userData>/state.json`, or opens Default Workspace when none was open.
- Only one running instance may hold Default Workspace at a time (enforced by an OS-level exclusive file lock on `<userData>/workspaces/default.lock`). When the holding instance switches to another workspace, exits, or crashes, the kernel releases the lock immediately so the next launch can open Default Workspace again.
- Every other workspace file is held the same way, by a lock under `<userData>/workspaces/locks/` named after the file's resolved path (so a symlinked path finds the same lock; nothing is written beside the workspace file). **Open Workspace from File…**, **Open Recent** or **Save Workspace As…** onto a workspace another instance holds is refused with "<name> is already open in another Hatfield 360 window."; saving over the workspace the instance holds itself is allowed. A launch whose last workspace is held elsewhere opens a newly generated workspace instead, without changing `current` in `state.json`. The lock is released on switching away, Save As to another file, and exit.

## Opening a new workspace

### From the File menu or CLI

- **File → New Workspace** (next to **Open Workspace from File…**) launches a separate Hatfield 360 instance with `--new-workspace`, keeping the current window and workspace open.
- Passing `--new-workspace` directly on the command line starts Hatfield 360 with a freshly generated workspace even when Default Workspace is free or another workspace was open last.

### Automatically when Default Workspace is already open

- When Hatfield 360 launches and would open Default Workspace (either because no named workspace was open last, or because the last workspace file could not be opened), and another running instance already holds Default Workspace, the new instance automatically creates and opens a newly generated workspace instead of sharing Default Workspace.
- If a second instance tries to switch to Default Workspace (via **Close Workspace** or **Open Recent → Default Workspace**) while another instance holds it, the switch is refused with a notification so two instances never write to Default Workspace at once.

## Generated workspace files

- Generated workspaces are normal `.hatfield-workspace` files created inside Hatfield 360's workspaces folder (`<userData>/workspaces/`), with readable `<adjective>-<animal>` names (for example `calm-otter`, adding a numeric suffix such as `-2` only if every pair is already taken). File creation is atomic (`wx`) so an existing workspace file is never overwritten.
- They appear in **Open Recent** and the workspaces folder, and **Save Workspace As…**, **Duplicate Workspace…**, and **Close Workspace** work on them like any other workspace file.
- During the session that generated it, **Save Workspace As…** renames the generated workspace to the chosen path (removing the generated `.hatfield-workspace` file, its Recent entry, and moving its default `.workspace.md` map file if present), while **Duplicate Workspace…** keeps the generated workspace and creates a separate copy.
- Opening a generated workspace on launch does not overwrite `current` in `state.json`, so once an instance holding Default Workspace exits, a fresh normal launch opens Default Workspace again.
- If a generated workspace is closed, switched away from, or exited while still empty (no folders, saved terminals, instructions file, or custom options), Hatfield 360 removes the unused file and its Recent entry so abandoned workspaces do not clutter **Open Recent** or `<userData>/workspaces/`. Once anything is added to it (or it is saved with **Save Workspace As…**), it is kept.
