# GitHub Attention

The GitHub view (activity bar, after Git) opens on **Attention**: the signed-in user's open pull requests in every repository, their own and upstream ones, cloned or not, and new issues others opened in the repositories they track, grouped by who has to act. It is not a notification inbox: nothing is marked read on GitHub, and nothing is ever written there. **All**, **Pull requests** and **Issues** pick which kinds show.

## Where the data comes from

- Accounts are those `gh auth status --json hosts` reports as active and confirmed (`state: success`), on github.com or a `<tenant>.ghe.com` host. Each account is a separate queue, kept and triaged by host and login. A cached queue shows only for an account `gh` confirms now: offline, or with a revoked sign-in, nothing cached shows, as nothing says it is still the user's. A page answered for another login is thrown away. Opening the view drops what it showed before until the account is confirmed again, and answers for an earlier opening or another account are dropped.
- Pull requests are read with one `gh api graphql --hostname <host>` search (`is:pr is:open author:@me archived:false`), 50 a page, at most 2 pages. With more, the queue says how many it shows of how many.
- Per pull request: review decision, mergeability, the head commit's check rollup and up to 50 of its checks, the latest opinionated review per reviewer, the last 10 comments and reviews, and the last 3 comments of the last 20 review threads. Older responses are flagged as being on GitHub.
- Reads happen when the view opens with nothing read or a queue over 5 minutes old, and on Refresh. A refresh already running for an account is joined, not repeated, and a read of the cache waits for it, so an older answer never replaces a newer one. Nothing is read from other views, and there are no desktop notifications.
- While the view is open, ages, Quiet, snoozes and counts are judged again every minute without reading GitHub.

## Incoming issues

Ordinary issues (not workflow tasks) that someone other than the signed-in user opened, in the repositories tracked for that account.

**Tracked repositories** are the account's own (forks included when they have issues on) and those pinned under **Manage sources…** in the side panel. Archived repositories and those with issues off are never read for issues, pinned or not: a pinned one is listed as such, with Unpin; others under _left out_. Pins are per account (host and login), on this machine only, at most 50, named `owner/repo` with an optional exact workflow field name. Repository names and fields shaped like a credential are refused wherever they come from (a pin, discovery, the cache, a workspace remote): they are never kept, shown or asked about. Workspace repositories and those of the user's open pull requests aren't read unless owned or pinned; Manage sources lists them, with Pin. A repository that is both owned and pinned is read once. Unpinning takes a repository that isn't the account's own off at once, even if no read follows, and a read under way doesn't bring it back; a read started before a pin change reads again.

**Reading**: one `gh api graphql` request lists the account's repositories (100 a page, at most 2 pages; with more, Manage sources says how many were read), then one request per 10 tracked repositories reads each one's issue fields and its 20 newest open issues (title, a short excerpt of the body, author, creation time, field values and the last 3 comments' authors and times). A repository of the account's that discovery counts no open issues in, pinned or not, isn't asked again: that is its confirmed read. There is never a request per issue on a refresh. Issue and pull request reads are judged, timed and fail apart: one never clears the other, the view reads again when either is unread or over 5 minutes old (a cache from before issues were read counts as unread), and the side panel gives each its own sync time.

**Telling tasks apart**, from the native issue fields only, never from labels or Projects:

- The workflow field names are the pin's field and the one the workspace's `.hatfield/settings.yaml` names for that repository; when both are given, both must resolve and a value in either makes the issue a task. A task is left out, and an issue that becomes one (converted) leaves the queue.
- An issue with a value in another single-select field that holds the workflow's stages (TODO, IN-PROGRESS, CODE-REVIEW, DONE), not named as the workflow field (e.g. `Hatfield Status` on a repository outside the workspace), **may be a task**: it shows under _May be tasks_, never in counts, with Manage sources offering to name that field.
- A repository whose fields the account can't see, that doesn't say whether it may, whose fields come back missing or in a form the app doesn't know, that has more than 100 fields, or whose named field doesn't resolve, makes all its issues _may be tasks_. So does an issue whose field values are missing, malformed or not all read, or whose named field holds an option that isn't a stage (CANCELLED is a task).
- A repository with a named field and another field holding the stages: issues with a value in the other may be tasks. Manage sources names the other field for it when nothing is pinned with a field; a pin names one field, so replacing it is left to the pin form, which says so.
- No such field and no named one: its issues are ordinary.

**New and recent**: a repository's first successful read is its baseline. Issues opened in the 7 days before it show as **Recent issue**; those opened since as **New issue**. Both stay until triaged (Reviewed, Snooze), closed or converted to a task; a newer comment from a person brings a reviewed one back. A baseline is kept for a repository with no open issues too, so the first report after it is new. Items are keyed `host/owner/repo#number`.

**Partial and failed reads**: an issue the latest read didn't confirm is shown as **Unconfirmed issue** (never New), marked _Not confirmed by the latest read_, and left out of every count, the section headings' included (which say how many unconfirmed besides). That is the case for issues of an earlier read beyond the 20 newest when those don't reach back past the window; for a repository that couldn't be read (no access, renamed, deleted); for an owned repository a discovery stopping short didn't reach (pinned ones are read regardless); and for everything when the read failed as a whole. A failed read's problem is kept with the cache, so it still shows after a restart. Only a complete read, or a confirmed zero, retires issues. Triage of items that left the queue is dropped only when both pull requests and issues were read in full.

**Details**: expanding an issue reads its whole body and last 20 comments for that issue alone, for the account it is listed under; until then, or if that fails, the excerpt shows and says so. Details belong to that account and that view: each refresh, account change or unpin drops them, an answer to a read started before is thrown away, and an issue still open reads them again.

## Secrets

Authentication stays inside `gh`: the app reads no tokens, and passes no `gh` output or error text on; the queue, the IPC errors and the logs say what failed in fixed words. `gh` is asked only about github.com and `<tenant>.ghe.com`, and a pull request's link must be its page on that host. Of each answer only the fields the query asks for are kept, and issue bodies are kept only as their excerpt; its texts (titles, comment and review bodies, check and status names) lose links' query strings and fragments (where signed URLs carry tokens), then go through the shared `githubText` sanitizer (credentials in links, token-shaped strings), then are cut at 4,000 characters (an issue's body read for its details is cut only at GitHub's own 65,536). Markdown renders without raw HTML or images, and links open in the browser. The cache, `userData/github-attention.json`, is created readable by the user only.

## Ranking

A person is anyone other than the signed-in user and bots (`Bot` accounts and `[bot]` logins; a bot account typed as a user counts as a person).

**Needs you**, in this order (New issue after New reply, Recent issue last):

1. **Changes requested**: a reviewer's latest review requests changes, or GitHub's review decision does when that reviewer is past the 100 latest reviews read (the details then say not every review was read). The author's own reply or push doesn't clear it; only a new review from that reviewer does.
2. **New reply**: a comment, review or inline comment from a person, newer than the author's latest comment, review or head commit. Approvals don't count as replies, nor does a request for changes its reviewer has since approved.
3. **Checks failing**: the head commit's check rollup is failing.
4. **Merge conflicts**: GitHub reports the pull request conflicting.

**Waiting on others**: drafts, checks running, approved, awaiting review. Mergeability GitHub hasn't worked out yet, and commits without checks, are shown as such, never as a problem or a pass.

**Quiet for 14+ days**: waiting items with no activity from a person and no commit for 14 days. Something that needs the user never goes quiet.

Within a group: the reason's order above, then the latest activity, then host, repository and number (as a number). Rows name their reason in words, not by colour alone, and keep the repository and number when narrow.

## Triage

Reviewed and Snooze (until 9:00 tomorrow, or a week) set an item aside on this machine, with Undo; set-aside items are listed under **Reviewed and snoozed**. Only the account `gh` confirms now can set its items aside, and only as they were shown: when what was read has news the row didn't show yet, nothing is set aside and the row shows the news. Focus moves to the next row, else the one before, else the list; Undo focuses the row that came back. An item comes back when a snooze ends, or with something new: a newer reply, another request for changes, a check run failing that wasn't failing when it was set aside (a re-run of the same check is a new run), or a new conflict. Checks turning green don't bring it back. Opening or reading an item changes nothing.

## Filters

All tracked (the default), Current workspace (repositories whose `origin` is on GitHub, compared ignoring case, once git has listed every project; it follows projects added or removed, not commits or branch switches) or one repository. Counts in the side panel are of items that need the user; _May be tasks_ never counts. Search matches title, repository and `#number`, and opens collapsed groups while it runs.
