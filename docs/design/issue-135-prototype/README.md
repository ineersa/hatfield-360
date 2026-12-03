# Issue #135: approved mailbox design

The user chose **B, the conversation layout** (`approved-conversation.png`) over A, a log list with a reading pane (`rejected-log.png`), and C, reply threads (`rejected-threads.png`).

- Correspondents on the left: All mail, each peer with a message count, and App notices.
- The conversation on the right, with a text filter above it: sent mail on the right, received mail on the left. A copy between two workers has a dashed outline and is labelled `copy · from → to`; app notices are centered lines.
- Each message's header shows the peer, the time and a Queued or Returned badge. A reply quotes the first line of the message it answers, and selecting the quote goes to that message.
- The same dialog shell as Search memory, theme roles only; peers use the Agents list's peer-group colours.

`MailboxPrototype.tsx.txt` is the archived prototype source with all three variants over sample mail. It isn't part of the app build.
