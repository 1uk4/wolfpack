# Code comments

One definition of a good comment, for whoever writes code, whoever reviews it, and the comment limit in `pnpm check:rules`.

## The test

What mistake would someone make without this comment? If you can't name one, leave it out. Being long, or explaining "why", doesn't save it.

## Categories

| Category | Meaning | Action |
|---|---|---|
| Tautology | Says what the name, type or code shows, or repeats a public contract's field meaning on an internal copy | Delete |
| Stale | Makes a false claim. A file summary with any false claim is stale as a whole | Delete |
| Excuse | Justifies weak code | Fix the code if that is small and in scope, else file a task. Then delete |
| Decision | A design choice with alternatives | One decision record; at most one pointer line per place |
| Constraint | A non-obvious warning the code can't show | See below |
| Allowed | A licence header, a tool directive, or a public contract's doc comment that adds something its type doesn't | Keep |

## Constraints

- **A test already protects it:** delete, but only once breaking the code on purpose has made a test fail. Reading the test is not proof. Run the module's whole test file: the test that protects it may not be the one you expect. Unproven: keep it.
- **Nothing protects it:** first see whether a type, name, test or lint rule can carry it cheaply. If not, keep it as one short line.

## Summaries

- **Files:** one line at most, and only for something the file name and code don't show.
- **Test files:** no notes at the top ("Seam", "Misses").

## The limit

In the Wolfpack repo, `pnpm check:rules` counts comment lines per package, one-line comments included. A change may not raise a package's total.

- A new warning is fine when the same change removes a comment line elsewhere in that package. Remove one that fails the test above, never a warning that is still needed.
- Nothing to remove: raise the number by hand with a reason, which the reviewer checks. How: `packages/lint-rules/README.md`, "Counted limits".
- A new package starts at 0.
- Exempt: licence headers, tool directives and doc comments in the public protocol.

The limit can't judge meaning. That is the job of the author and the reviewer.
