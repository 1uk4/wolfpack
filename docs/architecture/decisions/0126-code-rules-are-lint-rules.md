# 0126: Rules about how code is written are lint rules, not tests

Date: 2026-12-28. Status: Accepted (work-wolfpack-r3weqXE).

## Context

Rules about how code is written were spread over tests that read source files, scripts and lint config. Such a test sees only the folder and the import forms its author thought of, and nothing lists the rules in one place.

## Decision

1. A rule about how code is written is a lint rule or a repo check. Where each kind of rule goes: `packages/agents/standards/code-layout.md`. Tests of what code does stay.
2. The rules live in one package, `packages/lint-rules`, which also indexes the checks that are not lint rules. Import bans are entries in one table where its matchers can express them; `wp/no-cross-system-import` is a rule of its own.
3. Import bans do not use `no-restricted-imports`: overlapping overrides replace each other, so a ban can switch off silently.
4. No disable comments for `wp/` rules. An exception is an `allow` entry with a reason, so it is listed and reviewed.
5. A coverage canary in `pnpm check:rules` fails when a rule does not report on a tracked file in its scope.
6. A source-scanning test is deleted only after its violations were planted and the lint rule or repo check that replaces it reported them; any case given up is named. What neither can catch stays a test.

## Consequences

- Oxlint's JS plugins are alpha, so `oxlint` is pinned to an exact version. If they stop working, the fallback is a repo script that reads the same table.
- Source-scanning tests not yet converted keep running until they are.
- How to add a rule: `packages/lint-rules/README.md`.
