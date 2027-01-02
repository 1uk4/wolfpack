# 0118: Needs you is one count row that opens Work

Status: superseded by [0132](0132-needs-you-page.md) (was accepted, work-wolfpack-mMeFVv2). Supersedes the part of 0115 that put the item rows in the sidebar.

## Decision

- The sidebar's Needs you section is a single row: the label and a count badge. It has no item rows and no buttons.
- The row links to `#/work?tab=approvals`. That Work tab lists every pending request with Approve and Reject, and every waiting card as a row linking to its thread.
- Notifications stay mounted once in the shell.
