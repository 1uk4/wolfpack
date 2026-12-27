# 0089: graduation with knowledge off reuses the existing `knowledge.enabled` setting and `knowledge_disabled` code

Status: accepted (work-wolfpack-HB90nJp, F9d; owner ruling 2026-12-03)

## Context

Ruling 3 asked for a refusal before any model call, with a typed code, and expected no `knowledge.enabled` setting to exist. It does: the hub's KB settings (`<dataDir>/kb-settings.json`, `PATCH /v1/kb/settings`) carry `knowledge: { enabled }`, default on, and the hub already refuses contributions and the graduation routes with `409 knowledge_disabled` (protocol error codes, design 09 §11).

## Decision

- No new setting and no new code. The name is `knowledge.enabled` in the hub KB settings; absent or unset means on. The refusal code is `knowledge_disabled` (HTTP 409).
- The preview start route (`POST /v1/work/:id/graduation/preview`) and the confirm route check it before the job is created, so the tidy and the distill never run and nothing is stored. A test pins that no model step is recorded.
- Not covered: the legacy wolf-side `previewGraduation` runs on the machine and does not read hub settings; it keeps working as before.
