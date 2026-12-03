# 0088: an approval while the machine is away leaves a pending-promote marker, delivered on reconnect and handled once

Status: accepted (work-wolfpack-HB90nJp, F9d; owner ruling 2026-12-03)

## Context

On approval the hub graduates and archives; the wolf learns of it from the `work.graduated` event and runs the promote pass (decision 0069). A machine that is offline then, and whose event has aged out of the stream buffer, never promotes. The hub kept no per-machine state (08 §13, decision 5: approval works offline).

## Decision

- **Marker.** When an item graduates (direct confirm, wolf-filed request approved, or direct graduation) the hub records `{itemId, wolf, host, domain?, graduatedAt}` for each holder machine (`graduationHolders`, decision 0086) in `<dataDir>/pending-promotes.json` (`{v:1, items}`, written atomically through one promise chain; one small entry per graduation not yet taken). The approval never waits for it and a failure to record it is logged, not thrown.
- **Delivery seam.** The existing machine command channel. A new command `graduation.promote {workId, wolf}` goes to the machine at once if it is up, and whenever the link's presence turns `online` (and on each later `report` frame as a retry). workerd forwards it to the wolf's wolfd route `POST /v1/wolves/:name/work/graduation/promote`.
- **Ack.** An answer from the wolf (`started` or `already`) clears the marker. The wolf answers an error (409 `memory_unavailable`, so the command fails `internal`) while it has no den or memory hook yet, or cannot save its claim: the promote has not run, so the hub keeps the marker. An offline machine, one that does not advertise the command, a timeout or a wolfd that is down also keeps it. After any refusal the hub waits 15 s before asking that machine again, except when the machine has just come online.
- **Expiry.** A marker older than 30 days, or whose wolf is no longer registered on that machine, is dropped and logged.
- **Same set.** The live event and the command promote the same archived descendants: the wolf derives them from the Work API itself, whichever route claims the item first.
- **Once.** The wolf keeps a persisted handled set, `<den>/wolfd/graduation-promoted.json`, claimed before the promote starts. The live `work.graduated` path and the command both claim through it, so the item is promoted once however many times it is delivered, and an online approval (event and command both arrive) does not promote twice. This replaces the earlier in-memory 10-minute window for the live path. F9b's submit is not relied on to be idempotent per contribution.
- **Failure.** A promote that throws or cannot start never undoes the graduation: the wolf logs it (the promote runs in the background after the ack), the item stays handled, the marker is cleared. The daily promote pass still files the topics. `work:`-tagged topics remain refused at promote (08 §8); the command runs the same promote pass.
- **Hub weight.** In-memory marker updates; the file write and the command run off the request path.

## Consequences

- Only the assignee machine is covered (decision 0086).
- A wolfd restart between claim and promote start skips that promote (never doubles it).

## Amendment: design docs changed

This record closes the open F9d question in [08. Memory](../../design/restructure/08-memory.md) section 12 (how the hub finds the machines holding topics for an item, and how the promote after an offline approval is deferred). It also adds hub state the doc rules out: 08 section 13 decision 5 and this record's Context say the hub keeps no per-machine state, but the hub now keeps `<dataDir>/pending-promotes.json`, a marker per graduation not yet delivered. The machine command `graduation.promote` and a persisted wolf-side handled set (`graduation-promoted.json`) carry it.
