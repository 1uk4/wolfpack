# Writing eval

Runs saved inputs through the shipped prompts, and later through rewritten ones, to see whether a rewrite loses a name,
number, path or doubt, or grows the text. It makes paid model calls: run it by hand, never from a test or CI.

`build.js` writes the private cases from a wolf home through the production code paths; `run.js` runs, checks and
compares them. Both refuse to write inside the repo or the wolf's den. Every reported loss is a candidate for a person to look at.

## How the inputs differ from production

- The domain block has domain names only (no registry descriptions or section titles).
- distill and graduation get no EXISTING ENTRIES and no PREVIOUS CONTRIBUTIONS; graduation has no KB mirror or record archive.
- A produce merge pairs a contribution with a related entry of another topic, not the entry routing would pick.
- consolidate folds into three sample session topics.
- Rules situations get only the "# Orchestrator rules" block and the shipped roster. Missing: header, identity,
  workspace instructions and rules, AGENTS.md, CLAUDE.md, KB access, memory, task context and the real tool list; the
  model answers with one action name instead of calling a tool.
