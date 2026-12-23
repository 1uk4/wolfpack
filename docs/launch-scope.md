# Launch scope: Wolfpack 0.2.0 (DRAFT for owner review)

Launch: Mon 28 Dec 2026 (work-wolfpack-fwGDPTw).

## IN (shipped and supported at 0.2.0)
- hubd, workerd, wolfd, console at 0.2.0; desktop app on its own 0.4.x line.
- Mac app as a pack of one machine; self-hosting on Linux ([self-hosting.md](self-hosting.md)).
- Wolves, memory, shared knowledge base and curator, work items, console views, Pack > Machines and Keys, pack health.
- Anthropic API-key provider.
- Browser and Telegram extensions (off unless configured).
- Stable and main release channels, opt-in auto-update.
- Public CI for fork PRs.

## OUT (not in this launch)
- Plugin system and `@wolfpack/plugin-sdk` ([plugins-design.md](plugins-design.md) is a draft).
- GitHub plug-in.
- Claude-subscription bridge plug-in (not in the public repo).
- OpenAI / model-agnostic proof (unless finished before launch).
- `@wolfpack/core` restructure.
- Telegram on grammY.
- Roadmap phases 2 to 4 (KB service in containers, containerised wolves, Pi Durable daemon wolves).

## Freeze
- From TODO(owner: freeze date) until launch, only fixes land on `wolf/1uk4`.
- After launch: 0.2.x patches only, until 4 Jan 2027.
