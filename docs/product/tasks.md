# Tasks

The Tasks view (activity bar, below Git) shows the workflow tasks of the open workspace's projects by stage: To do, In progress, Code review and Done. It is read-only. Nothing in it changes an issue or moves a task; the task workflow does that.

## Which projects show

A project shows when its `.hatfield/settings.yaml` configures the task workflow, as the Hatfield task-workflow extension reads it:

```yaml
extensions:
  settings:
    task_workflow:
      repository: owner/repo # or tenant.ghe.com/owner/repo
      workflow_field: Hatfield Status # the issue field holding the stage; default Workflow
```

`~/.hatfield/settings.yaml` is read beneath the project's file, with the same layering Hatfield uses. Both files are read as data only. No hook, command or agent runs. A project's `.hatfield` folder or settings file that is a link, a file over 256 KiB, invalid YAML or a repeated key is refused, and the side panel says why. Projects without a workflow are listed under _Without a task workflow_. Linked worktrees and their repository show once.

A repository pinned in the GitHub view's _Manage sources_ with a workflow field shows too, under _Pinned_, read with that field, and shown only as read by the account it was pinned for, which gh must still confirm once the whole board is read: under another account, after a switch midway, or when a failure came before the account was known, it isn't shown at all, not even its name; a pinned repository the workspace names is read with the workspace's settings. **All tracked** shows the workspace's and the pinned repositories together, and is all there is with no workspace folders (with nothing pinned either, the welcome screen shows).

## What is read

When the view opens, the app asks GitHub through the user's own `gh` for:

- the repository's issue fields, matched to `workflow_field` by exact name;
- for each stage, the most recently updated issues whose field value is that stage (40 per stage).

Each repository takes two GraphQL requests. A task's stage comes from the field alone, not from whether the issue is open or closed, so a closed issue still in review shows in Code review. CANCELLED and other field values aren't shown. Values that aren't stages are named in a notice. A stage with more issues than were read says so in its count (`40 of 308`), and a notice names the repository and stage, in every layout and while searching: search and counts cover only the tasks shown. Issues read but left out (moved to another stage meanwhile, or not in a form to show) are counted in the same notice. An issue with more field values than were read is kept in the stage the filter chose it by.

Only `github.com` and `<tenant>.ghe.com` repositories are read, because `gh` signs its requests with the user's credentials. `gh` keeps the token: the app never reads it, and `gh`'s own output isn't shown. Problems are reported in the app's own words: no `gh`, signed out, no access, unreachable, missing or ambiguous field, unsupported field. Titles, descriptions, branch names and other text from GitHub are shown with token-shaped strings, URL credentials and signing parameters replaced by `[redacted]`.

The board is read each time the view opens, when the workspace's projects change (projects added or removed, a folder marked multi-repo; not branch switches) and on Refresh. Tasks show only once a read since opening has confirmed the signed-in `gh` account; each read names the account, and tasks read under another account are refused. If a read fails for a passing reason (timeout, rate limit, network) and reached the same account, the earlier tasks stay visible and are marked stale with their own time. Any other failure, an unconfirmed or changed account, or a changed workspace drops them. "Updated" is the time of the last successful read.

## Using the board

- **Scope**: the side panel picks the whole workspace, All tracked (with pins) or one project.
- **Find a task**: filters by title, number (`12` or `#12`) or project.
- **Hide done** gives the other stages Done's room.
- **Group by project** lays each project out as a row across the stages.
- Click a card, or focus it and press Enter, to read the issue as written. Images aren't loaded and HTML isn't rendered. Previous and next follow the visible cards. Escape returns to the card the details were opened from. _Open on GitHub_ and pull request links open in the browser.

## Tasks and terminals

A task can be linked to the terminals working on it, so either one leads to the other. Links are made only by the user. The app never guesses them from terminal output, agent replies, branch names or issue numbers.

- **Start agent** (in a task's details, under _Terminals_) lists the agents turned on in Settings for each workspace folder whose own `.hatfield/settings.yaml` names the task's repository: the project's folder, its repositories and their working trees, with their branches, each checkout once however many paths reach it. Same-named folders show the parent folders that tell them apart. The repository must be named in the folder's own settings: one named only in `~/.hatfield/settings.yaml` would apply to every folder, so it offers none. These come from local settings only. Nothing is asked of GitHub. A repository only pinned in the GitHub view has no folder, so nothing can start. Several folders are listed for the user to choose from; none is picked for them. The choice is checked again when it is made. The agent then starts in a new tab exactly as the other launch menus start it, with the Settings profile and nothing added: no prompt, no issue text, no extra arguments. Its terminal is linked once the agent's process has started. A launch that fails, or a tab closed first, links nothing.
- **Link terminal** lists this window's open terminals, each pane of a split on its own, by agent (or _Shell_), tab and pane. Tabs in same-named folders, or in the same folder, are told apart as the tab strip tells them apart, and by their order. Linking needs the task's current read to confirm it, not a stale or failed one. A terminal linked to another task is offered under _Move link here_ without naming that task, and moves only when chosen.
- A task's details list its linked terminals: open one, or unlink it. A card with links shows a jump to its terminal beside the button that opens the task (a choice of terminals when there are several). The state shown is the agent's own report, as in the Agents list. A shell, or an agent that hasn't reported, shows no state.
- A terminal's menu (right-click on the pane, or its row in the Agents list) offers **Open Linked Task** and **Unlink Task**. Neither names the task. Open Linked Task shows the Tasks view and waits for a read completed after the request, never an earlier or cached one. It opens the task only if that read confirms it for the account it was linked under, showing its repository, clearing the filter and showing Done when needed. If the read can't confirm it (a passing failure), the link is kept and the app says so. If the task isn't among the tasks read (beyond a stage's limit), the link is also kept and the app says so. If the repository has left the board, is read by another account or can no longer be read, the task's links are removed. Leaving the Tasks view first, a read that fails, or the link ending (its terminal exits, closes or restarts, or it is unlinked or moved) cancels the request.

### What a link is

A link joins a task (repository with its host, the GitHub account that read it, issue number) to one terminal process (PTY) in this window's current workspace. A task can have several terminals, such as panes of a split or a lead and its workers. A terminal has one task. Links are kept in the window's memory only. They aren't saved with the workspace, sent to the main process, put on a command line or given to an agent, and nothing is written to GitHub.

A link ends with its terminal's program, even when the pane stays open to show an error. Restarting the pane starts a new terminal without the link. Closing the pane or tab, switching workspace or reloading the window also end it. A confirmed board read removes links whose repository left the board, is read by another account, or can't be read for a lasting reason (signed out, no access, workflow field gone). Links don't grant anything: opening a task or terminal checks again at the time.

### Later: links proposed by an agent

An agent that already runs, such as one started from a terminal by hand, could propose its task itself. The Hatfield `hatfield-360` extension would report a repository and issue number for its session over the status socket. It would send them only after a negotiated capability, as `snapshot.context` is negotiated today ([status protocol](../agents/agent-status-protocol.md)). Main would accept a proposal only from a launch it verified, and pass it to that launch's window. The window would offer "Link to this task?" only for a task its current confirmed board shows under the same account, and would link only when the user agrees. Nothing would be linked automatically, and an unanswered proposal would be dropped. None of this exists yet: no protocol or extension change is part of the explicit links above.
