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

- the repository's issue fields, matched to `workflow_field` by exact name, with the signed-in account and the repository's own name;
- for the active stages (To do, In progress, Code review), the 40 most recently updated issues whose field value is that stage, in one request;
- for Done, only once **Show done** is on: the 20 most recently updated, in a request of its own. Hidden, Done costs nothing.

Lists carry each issue's title, number, state, update time, author, assignees, closing pull requests and linked branches, but not its body. GitHub has no field holding a bounded part of a body (`body`, `bodyText` and `bodyHTML` are all whole), so cards show no summary rather than fetch every body: a task's body is read only when its details open, one request, and the summary under the title comes from that read.

A task's stage comes from the field alone, not from whether the issue is open or closed, so a closed issue still in review shows in Code review. CANCELLED and other field values aren't shown. Values that aren't stages are named in a notice. A stage with more issues than were read says so at its foot (`Showing 40 of 92`; `Searched 40 of 92` while a search filters it), as search and counts cover only the tasks read; that isn't an error and raises no notice. Issues read but left out (moved to another stage meanwhile, or not in a form to show) are named in a notice. An issue with more field values than were read is kept in the stage the filter chose it by. The toolbar counts active tasks, with recent Done ones apart (`5 active · 20 recent done`); the side panel counts active tasks only.

Only `github.com` and `<tenant>.ghe.com` repositories are read, because `gh` signs its requests with the user's credentials. `gh` keeps the token: the app never reads it, and `gh`'s own output isn't shown. Problems are reported in the app's own words: no `gh`, signed out, no access, unreachable, missing or ambiguous field, unsupported field, a repository that answers under another name (renamed or moved: update the configured repository). Titles, bodies, excerpts and other text from GitHub are shown with token-shaped strings, URL credentials, signing parameters and credentials written as settings, variables or headers (`GH_TOKEN=…`, `password: …`, `Authorization: Basic …`) replaced by `[redacted]`, value and all: a quoted value to its closing quote (an escaped quote doesn't close it), a backtick-delimited one to the same run of backticks, an unclosed one to the end of the line, and in every case on to the next space, so nothing joined to the value survives. Markdown is otherwise kept as written. A branch name, login or pull request link with such a value isn't shown at all, and the settings' repository and field names are refused.

## Reads and reuse

Every board read first confirms each repository again: its settings (or its pin, for the account that pinned it), the signed-in account, access to the repository under its configured name, and the workflow field and its options. Only then are its lists shown. A list read within the last 3 minutes under exactly that confirmation (same folder, repository, field, pin, account and field options) is reused, so returning to the view costs one light request per repository instead of reading every list again. Lists are kept in memory only, in the main process, and go when the app quits.

A reused list older than 3 minutes is shown with its age while it is read again in the background, once; a reuse never makes a list look newer, and "Updated" is the time of the oldest list shown. **Refresh** reads every list again. A failed confirmation, a changed account, field, pin or settings, an answer from another account or repository or one in an unknown form drops the repository's lists, as does a repository no folder or pin names any more. A read begun before that, or before a newer read of the same list, neither keeps its answer nor answers a later read. Each board read confirms every repository itself; only the same list read asked twice at once is made once. When the folders, settings or pins changed while the board was read, a repository they no longer name is left out entirely, with its lists.

The active stages and recent Done are separate lists and can be read at different times, so an issue moved between them could be in both. It is shown once, in the stage its latest version puts it (for the same version, the list read last), and the stage it left counts one fewer.

Tasks show only once a read since the view opened has confirmed the account: closing the view puts them, and any read details, back behind the next confirmation. If a read fails for a passing reason (timeout, rate limit, network) after reaching exactly the confirmation the earlier tasks were read under (same folder, settings, pin, account and field), they stay visible and are marked stale with their own time. Any other failure, an unconfirmed or changed account, or a changed workspace drops them. The search goes with the tasks it was typed for: it is cleared when the view closes, the workspace changes, or a read lists a repository under another account, field or settings, or not at all; Show done and Group by project stay. An open task's details close for good once its repository is no longer listed under the confirmation they were opened under, so they never follow the task into a read for another account. The board is read again when the workspace's projects change (projects added or removed, a folder marked multi-repo; not branch switches).

A task's details are read only for a task the board's latest read listed, in that stage at that version (update time), under the confirmation, account and field it was listed with, and only while its folder or pin still names it. The main process keeps what each board read listed and checks all of that before asking GitHub and again once GitHub has answered; GitHub must answer for the same account, repository, issue and version, with the issue's own field value naming the stage. Anything else is refused with a request to refresh. Read details are kept while the board lists the task unchanged, and dropped with it. A body is read once when its details open; after a failure it is read again only with **Try again**.

## Using the board

- **Scope**: the side panel picks the whole workspace, All tracked (with pins) or one project.
- **Find a task**: filters by title, number (`12` or `#12`) or project.
- The board opens on the active stages, grouped by project. **Show done** adds the recent Done column; **Group by project** off lays the stages out across all projects. Both choices stay while the app runs.
- Click a card, or focus it and press Enter, to read the issue as written; its body is read then. Images aren't loaded and HTML isn't rendered. Previous and next follow the visible cards. Escape returns to the card the details were opened from. _Open on GitHub_ and pull request links open in the browser.
