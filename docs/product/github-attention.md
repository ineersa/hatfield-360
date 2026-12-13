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

## Brief me

**Brief me** (in the Attention header) asks the workspace chat's agent for a short brief of what Needs you shows. It is optional: the queue, its order and triage never depend on it, nothing starts it but the button, and a brief changes nothing on GitHub or in the queue.

1. **Preview, nothing sent.** Main first checks that the chat agent can run a brief (below); if not, the card says why and GitHub isn't read. Main takes the Needs you items the queue shows for the scope and search, after triage (not Waiting, Quiet or set-aside items, nor a collapsed Needs you), from the queue it read for the accounts `gh` confirms now; the renderer only names the scope and search. At most 20 items, the most pressing first; how many more there are is said, and they are not sent. The card lists every item exactly as it would be sent, and the agent, model and effort, before anything leaves the machine.
2. **Send.** The preview is kept for that window only, and is used once. The window voids it as soon as anything it was taken from changes: the accounts, scope, search, whether Needs you is open, the items it lists or what is known of them, or the chat agent's settings (provider, model, effort, Claude launch profile). Send checks the same at the moment it is pressed, and main checks again and refuses (nothing sent) a preview that was replaced, cancelled, already used, or whose account, items or agent settings, launch profile included, have changed. Leaving the GitHub view, closing the window or quitting cancels it. Nothing is substituted: Brief again shows the new preview.
3. **The answer.** At most 6 points of plain text, each citing items by the reference it was given (`S1`, ...), which the app turns back into the item's key; a reference it wasn't given is dropped, and so is a point left without one. The answer's text is cleaned like GitHub's (below) and nothing is rendered as Markdown. Each source button shows its item in the queue, expanded. The brief says which agent wrote it and when the queue was read, and says it may be out of date once the queue is read again or an item it covers changes or is set aside. Another account or scope, or leaving the view, closes it; an answer for it that arrives later is dropped.

### What is sent

Per item: a reference, pull request or issue, repository and number, why it is listed, the day of its latest activity, its title (at most 200 characters) and the reply the row quotes, with its author's login (at most 500 characters). Before they are cut, texts lose links with or without a scheme (`https://...`, `www.`, `host.example/path`, `host:port`, IP addresses, `localhost`; a Markdown link keeps its words), paths (`/abs`, `~/`, `./`, `../`, `$HOME/`, `C:\`, `\\share`, and relative paths with folders, such as `src/main/x.ts`) shown as `[path]`, credentials written as settings, variables or headers (`password: x`, `GH_TOKEN=x`, `Authorization: Basic x`), token-shaped strings (`githubText`) and long runs of letters and digits, shown as `[redacted]`, HTML tags, and control, zero-width and direction-changing characters (after Unicode compatibility normalization, so full-width look-alikes are caught too). A slash command such as `/approve` reads as a path and is withheld too. Never sent: links or URLs, check names, marks, the item's key, any other item, local paths, workspace files or instructions, and the GitHub sign-in. Items from private repositories are sent like any other, which the confirmation says.

### How the agent runs

- **Claude Code only.** The chat's provider must be Claude Code: Hatfield's ACP mode only appends to its system prompt, so every Hatfield session also carries the user's global `~/.hatfield/AGENTS.md` / `APPEND_SYSTEM.md` and project instruction files, and a brief can't be kept to the items shown. With Hatfield as the chat agent, Brief me says so and nothing is read or sent; it never falls back to another provider.
- **Launch profile without arguments.** Claude Code runs from its launch profile in Settings, which must be the executable alone: arguments could add folders (`--add-dir`), MCP servers, plugins, settings, system prompt text, a resumed session or debug logs, so a profile with arguments is refused and nothing is read or sent. The executable (a wrapper script works) is started directly, not through the shell's startup files; the profile's environment applies.
- **Model and effort** are the workspace chat's (`chat.model`, `chat.effort`). The brief refuses, before its prompt, a model or effort the agent doesn't offer for that model (also when the model offers no effort setting at all), and one the session doesn't report running once set: no other model or effort is used.
- One unpersisted turn in a new empty temporary folder, removed afterwards; no tools, no MCP servers (strict MCP configuration), no extra folders, no setting sources (so no user, project or local settings, `CLAUDE.md`, hooks, plugins or memory) and the brief's own system prompt in place of Claude Code's. `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and `GITHUB_ENTERPRISE_TOKEN` are removed from its environment. Claude Code still applies an administrator's managed policy settings, which no app can turn off.
- Every permission request is refused, and a tool call of any kind stops the turn and drops its answer. The agent's errors are not shown: the brief says what failed in fixed words.
