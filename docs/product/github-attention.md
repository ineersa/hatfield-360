# GitHub Attention

The GitHub view (activity bar, after Git) opens on **Attention**: the signed-in user's open pull requests in every repository, their own and upstream ones, cloned or not, grouped by who has to act. It is not a notification inbox: nothing is marked read on GitHub, and nothing is ever written there.

## Where the data comes from

- Accounts are those `gh auth status --json hosts` reports as active and confirmed (`state: success`), on github.com or a `<tenant>.ghe.com` host. Each account is a separate queue, kept and triaged by host and login. A cached queue shows only for an account `gh` confirms now: offline, or with a revoked sign-in, nothing cached shows, as nothing says it is still the user's. A page answered for another login is thrown away. Opening the view drops what it showed before until the account is confirmed again, and answers for an earlier opening or another account are dropped.
- Pull requests are read with one `gh api graphql --hostname <host>` search (`is:pr is:open author:@me archived:false`), 50 a page, at most 2 pages. With more, the queue says how many it shows of how many.
- Per pull request: review decision, mergeability, the head commit's check rollup and up to 50 of its checks, the latest opinionated review per reviewer, the last 10 comments and reviews, and the last 3 comments of the last 20 review threads. Older responses are flagged as being on GitHub.
- Reads happen when the view opens with nothing read or a queue over 5 minutes old, and on Refresh. A refresh already running for an account is joined, not repeated, and a read of the cache waits for it, so an older answer never replaces a newer one. Nothing is read from other views, and there are no desktop notifications.
- While the view is open, ages, Quiet, snoozes and counts are judged again every minute without reading GitHub.

## Secrets

Authentication stays inside `gh`: the app reads no tokens, and passes no `gh` output or error text on; the queue, the IPC errors and the logs say what failed in fixed words. `gh` is asked only about github.com and `<tenant>.ghe.com`, and a pull request's link must be its page on that host. Of each answer only the fields the query asks for are kept; its texts (titles, comment and review bodies, check and status names) lose links' query strings and fragments (where signed URLs carry tokens), then go through the shared `githubText` sanitizer (credentials in links, token-shaped strings), then are cut at 4,000 characters. Markdown renders without raw HTML or images, and links open in the browser. The cache, `userData/github-attention.json`, is created readable by the user only.

## Ranking

A person is anyone other than the signed-in user and bots (`Bot` accounts and `[bot]` logins; a bot account typed as a user counts as a person).

**Needs you**, in this order:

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

All contributions (the default), Current workspace (repositories whose `origin` is on GitHub, compared ignoring case, once git has listed every project; it follows projects added or removed, not commits or branch switches) or one repository. Counts in the side panel are of items that need the user. Search matches title, repository and `#number`, and opens collapsed groups while it runs.
