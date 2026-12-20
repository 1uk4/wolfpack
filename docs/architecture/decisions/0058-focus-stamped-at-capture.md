# 0058: the focus is stamped at capture, in the memory extension

Status: accepted (work-wolfpack-4Yi8V9O, F9c)

## Context

Filing needs the focus a message carried when it was written. F13 provides no per-message stamp, and the thread's focus at observe time may differ from it (the user may have switched since).

## Decision

- The memory extension stamps messages itself (`packages/memory/src/den/focus-stamps.ts`): a journal `<den>/.memory/stamps/<thread>.jsonl`, first write per entry wins, so a replay never overwrites. An `Observation` carries `focus` from its source messages, and observer chunks are split per focus.
- The stamp is taken at the start of the next response hook and before a focus move (wolfd calls it through the `MemoryActions` registry in `packages/harness/src/memory/actions.ts`).
- While a switch card is pending the stamps are held: Yes files later messages under the new focus, Stay or Dismiss under the old.
- While held, observation stops before the first unstamped message and the watermark stays there; the answer releases it and the notes are observed with the settled focus. A card nobody answers releases the hold after 30 minutes (stamps then use the current focus). Closing the thread files held notes to its focus item.
- Legacy dens also get stamps, `focus` on pool lines and per-focus observer chunks. This is intentional: the stamps exist when a den is migrated later, and nothing here depends on the layout.
- `thread.closed` flushes: it stamps and observes what is left. A repeat is a no-op because of the observation watermark.

## Alternatives rejected

- **Use the thread's focus when the observer runs.** Wrong after a switch.
- **Wait for F13 to stamp messages.** Blocks F9c on a feature that does not plan it.

## Consequences

Known limit: the hold is in memory, so a wolfd restart while a card is pending loses it and later messages stamp with the current focus. Messages between the last stamp and a crash are stamped by the next hook with the focus then.
