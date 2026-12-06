# 0116: Console design system, written rules, tokens and shared parts

Status: accepted (work-wolfpack-4Jwom1R, work-wolfpack-qKPWKHT)

## Context

Agents kept repeating the same UX mistakes: stretched or cramped widths, tiny tap targets, mixed row styles, swallowed load errors, static "working" labels, hard-coded colours. The old console (git ref `wolf/1uk4`) had the look the owner wants, but its values were scattered and not written down.

## Decision

- **Port, don't redesign.** Copy the old console's values and parts where provenance allows (class (c), unlisted, and shadcn MIT sources); rewrite class (a) and (b) learnharness-derived files fresh.
- **Written rules** live in `packages/agents/standards/design.md`, linked from `AGENTS.md` and `verify-ui.md`. Every new owner UI correction is added there.
- **Tokens** in `src/shared/theme/tokens.css`: spacing, type scale, row and control sizes, the 44px hit target, z layers mirroring `z-layers.ts`, motion durations and easings. Colours are unchanged.
- **Page loader:** draw-on (the logo traces itself, then fills).
- **Working indicator:** shimmer, a light band over the logo and the "working…" text. The graph has no shimmer and keeps its current cue.
- **Progress ring** on threads, matching the graph's `drawProgressRing`.
- **Logo in a circle:** centred, 60% of the diameter, in the wolf's colour.
- **Motion setting** in Settings > General, default on (full motion), overrides OS prefers-reduced-motion.
- **Guard:** a lint rule that warns only.
- **Catalogue** of the shared parts is dev/preview only.
- Approved mockup: `frames/anim-usage.html`.

## Consequences

- New screens are built from `shared/ui` parts and tokens; hard-coded colours, sizes and z-index become lint warnings, not errors.
- Tailwind's default type scale is replaced by the old console's, so text sizes follow the old look.
- Motion code must read the Motion setting, not just the OS flag.
- The port map in the guide's appendix is the checklist for the remaining parts; the copy/rewrite split depends on `docs/provenance/learnharness.md`.
