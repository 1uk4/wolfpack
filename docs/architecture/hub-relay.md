# Hub thread relay

Status: stub. F15 (`work-wolfpack-RXFEwGT`) is building this; the page will describe the relay as built when F15 ships.

The hub reaches a machine's thread routes over the `/v1/link` WebSocket. For threads the relay is frame-aware: it resolves a thread id to its machine, keeps a ring of recent frames per live thread keyed by the `<boot>:<seq>` cursor, pings idle client streams, sends `resync` when a cursor falls outside the ring, and streams attachments through with a size limit.

The design lives in the restructure docs, which are frozen:

- [13. Console, section 5](../design/restructure/13-console.md#5-the-thread-move): the frame-aware relay, the 200-frame ring per live thread, 25-second pings, resync past the ring, stalled clients, and attachments streamed with the size limit.
- [04. Thread, section 8](../design/restructure/04-thread.md#8-remote-client): thread ids resolve through the hub to one machine, transcripts stream over the link with paging and resume by cursor, offline machines show their threads as offline.
- [06. Contract, section 5](../design/restructure/06-contract.md#5-distributed-and-all-local): the hub reaches machine routes over `/v1/link`; no paths on the wire.

Related as-built pages: [reliability.md](reliability.md) (the `<boot>:<seq>` event cursor and `resync`), [thread.md](thread.md) (the wolfd thread routes), [sdk.md](sdk.md) (the client thread watch).

Plan: [14. Plan](../design/restructure/14-plan.md), F15.

Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md` (F15 uses 0045-0049).
