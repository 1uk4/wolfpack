# 0132: Needs you is its own page

Status: accepted (work-wolfpack-lXvaZu4). Supersedes 0118, and the parts of 0115 about the pinned Needs you section and the `#/needs-you` redirect.

## Decision

- `#/needs-you` is a system of its own, with an entry in the sidebar and the phone tab bar. Its count is the hub's `counts.total`; there is no second count or section elsewhere.
- One list of every kind, in the hub's order. Requests, messages, tool calls, conflicts and loops are answered in the row; cards link to their thread.
- An answered row keeps its place and says what happened. It leaves after a pause, shorter when the pointer is off the list.
- The Work Approvals tab is removed. `#/work?tab=approvals` redirects to the page, or to the named item in Work.
