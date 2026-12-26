# 0023. Memory prompt templates

Status: accepted (work-wolfpack-rns7RSy, feature F9a; design 08-memory.md section 6).

## Context

The consolidation prompts were code: `CONSOLIDATE_SYSTEM` (engine), `SESSION_CONSOLIDATION_USER_PROMPT` (memory) and, for the legacy
pool-to-den path, a literal inside `consolidatePool`. A wolf could not read them as a template, edit them or reset them. Per-wolf
overrides already exist for Markdown prompts (`<wolf-home>/agent/prompts/<id>.md`, `@wolfpack/agents`).

## Decision

- **Three editable prompts**, ids `memory.consolidate-system`, `memory.consolidate-user` and `memory.consolidate-legacy-user`, group
  `memory`, store `prompts`, scope wolf. The legacy literal moved into the constant `LEGACY_CONSOLIDATION_USER_PROMPT` with its two slots
  written `{{obsLines}}` and `{{existingSection}}`; the text around them did not change by one character. The sentence the legacy path
  appends to the system prompt (the `sources` rule) and the domain rule stay in code: they are the output contract.
- **Defaults stay in code.** `@wolfpack/agents` gets `registerPromptDef` (idempotent) and `PromptDef.defaultText`, so a prompt whose default
  is a constant resolves like a file prompt: override if the file exists, else the shipped text. `harness/src/memory/prompt-templates.ts`
  registers the three (and `wolfd/prompt-catalog.ts` imports it, so wolfd's `/prompts` lists them). Reset deletes the override file after
  a backup, so the shipped default is never removed.
- **Placeholder check** lives in `writePromptOverride`, the single write path, for defs flagged `checkPlaceholders` (the memory prompts): the
  text must hold exactly the default's `{{placeholders}}`. A missing or unknown one throws `PromptWriteError` with code `placeholder` and
  `placeholders: {missing, unknown}`; the message names them. wolfd answers 400 `invalid_request` with
  `details: {kind: "placeholder", missing: [], unknown: []}`. Other prompts are not checked (their registry lists already existed).
- **Consolidation reads the template per wolf.** `consolidatePool` takes `wolfHome` (the memory extension passes `resolveWolfHome`);
  `buildConsolidationPrompt` (ADR 0021) takes the same `wolfHome`, so the plan's token count includes an edit. No home: the defaults.

## Consequences

- An edit takes effect at the wolf's next consolidation, no restart (the files are read per run).
- The read-only catalog no longer lists `pipeline.consolidate*` (removed in F9a-7); the editable `memory.*` ids are the only entries.
- A hand-edited file on disk skips the write-path check. It is used as is.
- Writing and resetting a single prompt go over v1: F5 has `GET /v1/wolves/:name/prompts` and `PUT /:id`; F9a adds `DELETE /v1/wolves/:name/prompts/:id`
  (response `PromptViewSchema`, `If-Match` is the prompt's etag), SDK `wolves.resetPrompt`. The shim maps both to wolfd's legacy routes, which have the same
  paths. A text whose placeholders do not match is 400 `invalid_request` with `details: {kind: "placeholder", missing, unknown}`, and the SDK keeps the details.
