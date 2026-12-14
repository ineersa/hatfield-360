# GitHub Repositories

**Repositories** is the GitHub view's second destination, beside [Attention](github-attention.md), picked at the top of its side panel; there is no separate activity icon. Attention is the queue of what needs the user; Repositories is a stable overview of every repository they own, pin or contribute to, healthy ones included, with the latest stable releases. Nothing here is added to Attention, and nothing is written to GitHub.

## Rows

Per account `gh` confirms now (host and login), one row per repository:

- **Owned**: every repository discovery listed for the account in its last issues read ([incoming issues](github-attention.md#incoming-issues)), forks included, those with issues off too (shown as _issues off_, not as zero issues). Archived ones show as **Archived** after every active row, with no verdict.
- **Pinned**: the repositories pinned under Manage sources. An archived pin shows as Archived too.
- **Contribution**: a repository the user has an open pull request in that is neither owned nor pinned.

A repository that is owned or pinned and holds the user's pull requests is one row, judged on its default branch; the pull requests and their own checks are listed in its details, labelled as theirs, never as the default branch's.

## What a row is judged on

- **Owned and pinned: the default branch's HEAD.** GitHub's check rollup for the HEAD commit as it is now (`statusCheckRollup`), and up to 50 of its checks. Runs on earlier commits never count, so a superseded failure doesn't alert. The verdict:
  - **Failing**: a check read failed (failure, timeout, startup failure, action required, or a status in error).
  - **Not confirmed**: the rollup reports a failure no check read explains, or success with no passing check among those read and more checks than were read.
  - **Cancelled**: the rollup fails, every check read that didn't pass was cancelled, and every check was read.
  - **Running**: the rollup is pending or a check read is still running.
  - **No checks**: no checks are reported on HEAD. This isn't a pass, and doesn't say whether Actions is off.
  - **Only skipped**: every check read was skipped, neutral or stale.
  - **Passing**: the rollup succeeds and a check read passed.
  - A repository with no default branch says so.
- **Contributions: the user's own pull requests.** Each pull request's head commit checks, from the same read as Attention: failing only with a named failing check, cancelled only when every check read that didn't pass was cancelled and all were read, passing only with a check that passed. With several pull requests the most pressing verdict leads. The row says _Your PR #n_ or _N PRs of yours_, never the default branch.
- The details tell an **Actions run** (a check run of a GitHub Actions workflow run), another app's **check**, and a commit **status** apart, and link each only to the Actions run's page or the HEAD commit's page on the account's host, built from ids GitHub gave; a check provider's own link is never used.

## Freshness and confirmed counts

- Default branches and pull requests are read apart, each with its own sync time shown. A verdict is **confirmed** only when its read is the latest, finished without a problem and under 5 minutes old; otherwise it shows _(not confirmed)_ and isn't counted. The side panel counts confirmed failing rows only, and only while Repositories has read this opening; a row never read says _Not read yet_.
- A failed refresh keeps the earlier read of each repository, unconfirmed, and says why.

## Reads

- Nothing is read for Repositories at startup or while only Attention shows. Opening Repositories reads the default branches when they were never read or are over 5 minutes old; Refresh reads the pull requests (Attention's read), then the default branches.
- Default branches are read with `gh api graphql --hostname <host>`, 10 repositories a request (aliases, names passed as `-f` variables), one request after another, pinned repositories first, then owned ones most recently updated first, at most 100 a refresh; past that, the view says how many aren't read. Per repository: archived and issues flags, open pull request and issue counts, HEAD's oid, commit time, rollup state and up to 50 checks (name, status, conclusion, Actions run id), and the latest release. No run history, logs, check suites or per-repository commands.
- A repository GitHub doesn't answer for (no access, renamed, deleted) keeps its earlier read, unconfirmed, with why; an answer for another login, or a failed request, stops the refresh and keeps the rest likewise.
- The reads are kept in `userData/github-repositories.json` (readable by the user only): only the fields asked for, texts made safe like Attention's, by host and login. Only repositories owned or pinned now are shown, and only for an account `gh` confirms now.

## Releases

**Recent releases** lists, for owned and pinned repositories in scope, GitHub's latest release (`latestRelease`: published, not a draft, not a prerelease) when published in the last 30 days, newest first. It is the latest stable release of each repository, not a release feed: earlier releases aren't listed. A release whose tag isn't a plain version-like name is left out; its link shows only when it is the release's own page on the account's host.

## Scope and navigation

The side panel's scope is shared with Attention: **All tracked**, **Current workspace** (repositories whose origin is a workspace repository), or one repository. On Repositories the panel lists every row's repository under _Your repositories_ and _Contributing to_, also those Attention has nothing from. Attention's Show filter, search and selection are its own and stay as they were when switching back. A row expands to show its checks that didn't pass, the user's pull requests with links to them and their checks, and its latest release.
