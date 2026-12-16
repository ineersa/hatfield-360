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
- Each stage has its own glyph and colour (To do warm, In progress blue, Code review mauve, Done green), and each repository a first-letter mark in a theme colour that stays the same for that repository, beside its name.
- Click a card, or focus it and press Enter, to read the issue as written, in a reader as large as the Mailbox with the task's workflow stage, project, assignees, pull requests and branches beside it. Images aren't loaded and HTML isn't rendered. Previous and next follow the visible cards. Escape returns to the card the details were opened from. _Open on GitHub_ and pull request links open in the browser.
