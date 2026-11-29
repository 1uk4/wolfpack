# Golden fixtures — synthetic data, read through production paths

**The data here is SYNTHETIC.** It keeps the exact on-disk shape that the
application writes (record structure, marker kinds, tool names, ids, usage
blocks, job kinds and statuses), but all prose is invented filler about
fictional topics (sourdough, gardening, a made-up recipe app). Paths use
`/Users/example`. It contains no real conversations, names, projects or
clients. (The files were first captured from the real app in 2026-10 and
rewritten as synthetic for the public release.)

**The law:** any intentional on-disk format change updates these fixtures IN
THE SAME COMMIT; an unintentional change fails
`tests/core/graph/golden-fixtures.test.ts`. When you add a record, keep it
synthetic: never copy real user data in.

`tests/core/graph/golden-fixtures.test.ts` copies this dir to a temp dir, points
the production stores at it via the `WOLFPACK_DATA_DIR` seam, and reads
EVERYTHING through the real read paths — chat records (contract folds + the LLM
wire flattening), graph render settings, jobs, settings.

## What's inside

- `chats/chat_mv27rrra_feff23b6.json` — the teach-side master: probe-handoff,
  plan-block, compaction, subagent-steer, subagent-abort, and every teach tool
  (quiz, ask_user_question, plan_init, probe, probe_done, recall, explain,
  research, demo, visual, pdf, find, grep, ls, read, list_sessions,
  list_propositions). Plan tree + 25 turn records + a per-chat model override.
- `chats/chat_mv293wv5_10656952.json` — the practice lifecycle: graph-context
  (the bracketed preamble), problem ×2, practice-thinking ×2, conclude ×2,
  practice-next, problem-dismissed — the full marker cycle of a practice session.
- `graph/` — render-settings (the pre-KB-graph shape; newer fields default in).
- `jobs/` — five records covering kind × status: research done + aborted by
  learner, demo done, visual done, pdf error.
- `settings.json` — the stamped settings record (version 1, model slots).

## Regenerating / extending

Hand-write or generate a record in the same shape with invented content. Do not
paste real chats or paths.

## Stamps

These files are deliberately the UNSTAMPED legacy shape (schema-stamp wave,
2026-10-10): lazy v1 means absence reads as current-valid, so this set pins
the pre-stamp read path forever. Stamped writes (chat `version: 1`) are pinned by
`tests/schema-stamps.test.ts`.
