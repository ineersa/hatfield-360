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

## What is read

When the view opens, the app asks GitHub through the user's own `gh` for:

- the repository's issue fields, matched to `workflow_field` by exact name;
- for each stage, the most recently updated issues whose field value is that stage (40 per stage).

Each repository takes two GraphQL requests. A task's stage comes from the field alone, not from whether the issue is open or closed, so a closed issue still in review shows in Code review. CANCELLED and other field values aren't shown. Values that aren't stages are named in a notice. A stage with more issues than were read says so in its count (`40 of 308`).

Only `github.com` and `<tenant>.ghe.com` repositories are read, because `gh` signs its requests with the user's credentials. `gh` keeps the token: the app never reads it, and `gh`'s own output isn't shown. Problems are reported in the app's own words: no `gh`, signed out, no access, missing or ambiguous field, unsupported field.

The board is read again when it is opened after five minutes, when the workspace changes and on Refresh. If a read fails, the earlier tasks stay visible and are marked stale. They are dropped when the failure could mean another account (signed out, no access) or the workspace changed.

## Using the board

- **Scope**: the side panel picks the whole workspace or one project.
- **Find a task**: filters by title, number (`12` or `#12`) or project.
- **Hide done** gives the other stages Done's room.
- **Group by project** lays each project out as a row across the stages.
- Click a card, or focus it and press Enter, to read the issue as written. Images aren't loaded and HTML isn't rendered. Previous and next follow the visible cards. Escape returns to the card the details were opened from. _Open on GitHub_ and pull request links open in the browser.
