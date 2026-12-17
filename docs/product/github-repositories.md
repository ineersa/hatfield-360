# GitHub Repositories

**Repositories** is the GitHub view's second destination, beside [Attention](github-attention.md), picked at the top of its side panel; there is no separate activity icon. Attention is the queue of what needs the user; Repositories is a stable overview of every repository they track or contribute to, healthy ones included, with the latest stable releases. Nothing here is added to Attention, and nothing is written to GitHub.

## Rows

Per account `gh` confirms now (host and login), one row per repository. Repositories shows only accounts this opening's read of the default branches confirms and whose pull requests were read: until that read answers, no row, repository name, scope label, count, account line or source shows, in the view or the side panel. When that read finds `gh` signed out, a host gone or another account signed in, the GitHub view drops what was the earlier account's (its queue, scope, selection and details) at once, Attention included, and reads its view again; the new account's pull requests are read next. A scope of a repository not shown says only that it isn't listed.

- **Owned**: every repository discovery listed for the account in its last issues read ([incoming issues](github-attention.md#incoming-issues)), forks included, those with issues off too (shown as _issues off_, not as zero issues). Archived ones show as **Archived** after every active row, with no verdict.
- **Tracked**: the repositories tracked besides the account's own under [Manage repositories](github-attention.md#manage-repositories). An archived one shows as Archived too.
- **Contribution**: a repository the user has an open pull request in that isn't tracked, including one whose tracking was stopped.

A repository whose tracking was stopped has no row of its own, owned or not. One the account owns that discovery, stopping short, didn't list this time but was read before stays Owned (whether a fork isn't known, so not marked).

A repository that is tracked and holds the user's pull requests is one row, judged on its default branch; the pull requests and their own checks are listed in its details, labelled as theirs, never as the default branch's.

## What a row is judged on

- **Tracked: the default branch's HEAD.** GitHub's check rollup for the HEAD commit as it is now (`statusCheckRollup`), and up to 50 of its checks. Runs on earlier commits never count, so a superseded failure doesn't alert.
- **Contributions: the user's own pull requests.** Each pull request's head commit, from the same read as Attention. With several pull requests the most pressing verdict leads. The row says _Your PR #n_ or _N PRs of yours_, never the default branch.
- Both are judged by the same rules (`src/main/github/check-evidence.ts`), on the rollup and the checks read:
  - **Failing**: a check read failed (failure, timeout, startup failure, or a status in failure or error).
  - **Cancelled**: the rollup fails, every check was read, and each that didn't pass was cancelled; one skipped beside them makes it Not confirmed.
  - **Running**: the rollup is pending or a check read is still running.
  - **Passing**: the rollup succeeds, every check was read, one passed, and none was cancelled or in a state this app doesn't know.
  - **Only skipped**: the rollup succeeds and every check, all read, was skipped, neutral or stale.
  - **No checks**: no checks are reported. This isn't a pass, and doesn't say whether Actions is off.
  - **Not confirmed**: anything else: a failure no check read names, checks past those read, a check that waits on someone (action required), or checks that contradict the rollup.
  - A repository with no default branch says so.
- Attention's own reasons and failing checks are unchanged: the verdict is an extra field of the same read.
- The details tell an **Actions run** (a check run of a GitHub Actions workflow run), another app's **check**, and a commit **status** apart, and link each only to the Actions run's page or the HEAD commit's page on the account's host, built from ids GitHub gave; a check provider's own link is never used.

## Security

A **Security** column shows each tracked repository's open [Dependabot alerts](github-attention.md#dependabot-alerts), from the same read as Attention's: the count of packages at its most severe level and how many packages have alerts, or why there's nothing to count (_No open alerts_, _Partly read_, _Not enabled_, _No access_, _Unavailable_, _Not read yet_, or _Reading…_ while a read for it runs). Contributions say _Not tracked_; archived repositories aren't read. The count opens Attention under Security, scoped to that repository with Security's own search empty (Attention's search is kept for later), with its alerts expanded. It never changes the checks verdict, and isn't counted in the side panel.

## Freshness and confirmed counts

- Default branches and pull requests are read apart, each with its own sync time shown. A verdict shows _(not confirmed)_, and isn't counted, unless it rests on a recent read that worked:
  - a default branch: its own read (each repository keeps when it was read), under 5 minutes old, without a problem. One kept after a failed refresh, past the limit, or read long before is not confirmed, whatever the account's latest refresh did.
  - a contribution: the account's pull requests read under 5 minutes ago without a problem, and all of them read; when GitHub counted more than were read, only a failure read is confirmed, and the view says how many were read.
- The side panel counts confirmed failing rows in the scope picked, only on Repositories, from this opening's read. A row never read says _Not read yet_.
- A failed refresh keeps the earlier read of each repository, unconfirmed, and says why. A failed listing of owned repositories, or one that stopped short, says so too.

## Reads

- Nothing is read for Repositories at startup or while only Attention shows. While Repositories shows, what isn't current is read once an opening: first the pull requests, when an account's are over 5 minutes old or weren't read; then the default branches, when one of those a refresh reads was never read (one newly tracked or listed) or is over 5 minutes old. A repository that still can't be read isn't asked for again until Refresh, so a failure never loops; leaving Repositories stops it. Refresh reads the pull requests (Attention's read), then the default branches.
- Default branches are read with `gh api graphql --hostname <host>`, 10 repositories a request (aliases, names passed as `-f` variables), one request after another, those tracked besides the account's own first, then owned ones most recently updated first, at most 100 a refresh; past that, the view says how many aren't read. Per repository: archived and issues flags, open pull request and issue counts, HEAD's oid, commit time, rollup state and up to 50 checks (name, status, conclusion, Actions run id), and the latest release. No run history, logs, check suites or per-repository commands.
- A repository GitHub doesn't answer for (no access, renamed, deleted) keeps its earlier read, unconfirmed, with why; an answer for another login, or a failed request, stops the refresh and keeps the rest likewise.
- The reads are kept in `userData/github-repositories.json` (readable by the user only), by host and login (a login read back must be one `gh` confirms, managed users' underscore included, and nothing shaped like a credential): each answer rebuilt from what was validated of it, never GitHub's own. A release dropped as unsafe isn't kept, a release link only when it is the expected one, check states in their known forms, problems only in the app's own words. The file is checked the same way when read back, and written again when that leaves anything out. Only repositories tracked now are shown, and only for an account `gh` confirms now. Stopping a repository forgets what was read of it at once, so restoring it shows it unread until it is read again; a read under way when it was stopped or restored keeps nothing of it.

## Releases

**Recent releases** lists, for tracked repositories in scope, GitHub's latest release (`latestRelease`: published, not a draft, not a prerelease) when published in the last 30 days, newest first. It is the latest stable release of each repository, not a release feed: earlier releases aren't listed. One from a read that isn't confirmed is marked so, and with none, the view says whether repositories not read lately may still have one. A release whose tag isn't a plain version-like name (no `..`, nothing shaped like a credential) is left out; its link shows only when it is the release's own page on the account's host.

## Scope and navigation

The side panel's scope is shared with Attention: **All tracked**, **Current workspace** (repositories whose origin is a workspace repository), or one repository. Its badges count what the destination does: on Repositories, failing repositories, each once by the same confirmed verdicts as the rows (stale, unread or unconfirmed ones aren't counted); on Attention, items that need the user. The panel lists the repositories with something counted, and the one picked under _Selected_ when it has nothing counted; **Browse all** lists every one, on Repositories under _Your repositories_ and _Contributing to_, also those Attention has nothing from. A repository picked is kept between the two destinations but not when the GitHub view is closed and opened again, so nothing a new read hasn't confirmed is named. Attention's Show filter, search and selection are its own and stay as they were when switching back. A row expands to show its checks that didn't pass, the user's pull requests with links to them and their checks, and its latest release. Up and Down move between rows, Enter or Space expands one, and Escape closes it from anywhere inside, focusing its row.

## Search, filters and order

The list has two parts, **Health** (the table) and **Releases** (recent releases). Once this opening's read lists repositories, Health offers:

- **Find a repository**: owner/repo or any fragment of it, ignoring case. A host counts only when typed first and followed by a slash (`github.com/acme/` is acme's repositories on github.com; `hub` alone matches no host). It searches only the rows of the scope picked, read for the accounts `gh` confirms now. It is private input: it isn't Attention's or Security's search, is never sent to GitHub, a brief or a cache, and is emptied, with the expanded row and any page open, on leaving Repositories, closing the GitHub view, or when the accounts read change or stop being confirmed (signed out, a failed read), whatever order they come in. Escape empties it, on Health or Releases. It narrows Releases too.
- **Status**: Failing, Running, Passing and No checks show only verdicts a recent, complete read confirms (Failing is what the side panel counts, a contribution's failing pull request included when not every pull request was read). Not confirmed shows the rest: a verdict the checks don't settle, a repository not read yet, or a read that isn't recent, complete or that failed, whatever it found before (archived ones aren't judged). An earlier pass kept after an old or failed read is never Passing; No checks and Not read yet are never Passing. With no filter, every row shows, unconfirmed ones marked.
- **Repository type**: Owned, Other tracked (tracked though not owned, until tracking replaces pins in #246), Contributions or Forks; **Hide "No checks"** (only confirmed No checks: a read that isn't current may have found checks; picking Status No checks turns it off and the other way round); **Clear** (shown only when something narrows the table) resets all of them.
- **Sort**: Failures first (the default, the order above), Recently updated (the latest commit on the default branch, or the latest activity of the user's pull requests for a contribution; repositories with neither last), or Name. Ties fall back to owner/repo, then host.

None of these read GitHub or change what is tracked. The line above the table says how many of the scope's repositories show, and when not every repository was listed or read (as the notes above it say). The notes name each gap in the app's own words: an account not read yet, a listing of owned repositories not made yet, failed or cut short, pull requests not read yet, failed or partly read, default branches failed or not read, and repositories whose own latest read failed. With nothing in scope it says _No repositories in this scope_, or, with a gap, that none were read and some may be missing; when the search and filters hide everything, _No repositories match the search and filters_ with **Clear filters**.

## Repository actions and page

Each row has an actions button (also its right-click or context-menu-key menu, in place of the text menu): **Open repository**, **Show in Attention** (Attention's queue scoped to it, its own filter and search as they were, never Security, whose search is emptied; focus goes to the queue), **Show alerts in Attention** when it has open or snoozed alerts (Security scoped to it; its alerts focused, or Security's list when they're all snoozed; nothing is unsnoozed), and **Open on GitHub** (its page on the account's host, only when host and owner/repo are plain names). Closing the right-click menu without an action that moves focus (Escape, Open on GitHub) puts focus back on the row, unless it is already elsewhere. Tracking and ignoring repositories (#246, #248) aren't offered yet.

**Open repository** shows it in the main pane, with **Back** and three parts: **Overview** (its verdict and every detail the row expands to, with the same links), **Releases** (the latest stable release read with its default branch, labelled as such: no history or notes are read), and **Security** (its alerts as the Security column shows them, opening Attention's Security). The page shows the same notes and sync times as the list. Under Releases, a repository whose latest read failed says so (with its earlier release, if any, marked not confirmed), and a missing release from a read that isn't current isn't called a current result. The Releases list likewise says when none of the repositories match the search, and keeps the note that repositories not read lately may have a release for the repositories the search matches. Actions run history (#251) and release history (#252) are to join as parts of this page. Back, or Escape, returns to the list with its tab, search, filters, order, expanded row and scroll as they were, focusing the row opened. The page closes by itself when its repository leaves the scope or the rows read (another scope picked, another account, `gh` signed out, GitHub off).
