# 0067: Drop `boundBy`, `log` and the Inbox container; the `.md` is derived from the ledger

Status: accepted (work-wolfpack-4aSTge7, F7-4)

## Context

The work item still carried three fields from the old model: `boundBy` (a holder set by `work.bound`/`work.unbound`), `log` (the lines of `work.noted`, also rendered as a `## Log` section) and `container` (the per-domain Inbox, created by `ensureInbox`). The design (02 section 3) replaces them: no holder, a note is a Record line, and the Inbox is the items with no parent. The `.md` frontmatter was also read back as input by two loaders.

## Decision

- **The fold ignores old lines.** `work.bound`, `work.unbound` and `work.noted` are skipped by `foldWork`. `boundBy` and `log` are gone from the item shape. `claimItem` stays until F7-5 (it stages the item; it no longer holds anything). `unclaimItem` and `releaseWolfClaims` are gone; the hub unclaim route is a read, retire reports `released: []`, and a wolf is no longer refused deletion for "claims".
- **The Inbox container is dropped in the fold.** A `work.created` with the legacy `container` flag yields no item, and its children read as top-level (`partOf` null). A legacy Inbox `.md` file is not an item either (`isLegacyInboxFile`); hubd reads treat its children the same way. `ensureInbox`, `INBOX_TITLE`, the container guards in create/move/stage and `placementError`'s "needs a parent" rule are removed. A unit may now be parentless (`placementError(…, null)` is null): the Inbox is the null-parent, non-container items. The only `container: true` left is the console's synthetic Ideas folder, which is never stored.
- **A note is a Record line.** The `note` op (single and batch) appends one `hub·note` line to the item's Record; nothing is written to the ledger. It is refused with `record_closed` on an archived item, like any Record write. `noteWork` and the automatic notes on ship and reopen are removed (the `work.staged` line is the trail). A note can still be mixed with ledger ops in one batch: it commits in the same render as the other items' `.md`, and a render failure after the append loses the note line only.
- **Compaction.** `hubd work-compact --data-dir <dir> [--dry-run]` (hub stopped, ledger backed up first) rewrites every old `work.noted` as a Record line (`src: hub`, kind `note`, id `noted:<hash of item, time, text>`) and drops the `work.noted`, `work.bound` and `work.unbound` lines. The `.md` files are written first, the ledger last; a line whose id is already in the Record is skipped, so a rerun after a crash adds nothing twice. A note the Record cannot take stays in the ledger and is reported.
- **The `.md` is derived.** The renderer emits no `container` and no `## Log`. `kb`'s ledger-only loader (`loadWorkState`) never reads frontmatter; the revision counter is the one value kept only in the `.md`.

## Deviations from the spec

- **`assertNotMixed` stays.** Body, section and Record lines exist only in the `.md` (the Record caps and Record-in-ledger belong to F7-5), so there is still no single write that commits both a content op and a ledger op. Dropping it needs the content in the ledger first. Revisit at F7-5.
- **hubd reads still merge `.md`-only items.** `loadMergedWorkState` adds items that exist only in the KB copy (not yet in the ledger: seeds and legacy files) from their frontmatter. For any item the ledger knows, the ledger wins field by field. Making that input ledger-only means importing those items first; it is left to the migration (F7-9).
- **Wire fields stay optional.** `log` and `container` remain optional on the protocol's record and list shapes (always absent now) so older consoles still parse; removing them is a console change.

## Consequences

- F7-5 owns the Record caps (the 6000/4000 constants vs the setting), the `/hold` route that replaces `claimItem`, the owner assignee, and moving content into the ledger (which lets `assertNotMixed` go).
- The old import tool (`work-import`, removed in #200) still copies `work.noted` and `work.bound` lines; they are inert, and `work-compact` cleans them. Its report no longer counts bound items.
