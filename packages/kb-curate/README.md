# @wolfpack/kb-curate

The curate side of the KB: the librarian pipeline (`librarian/`: intake, sweep, tree, reorg, rebuild, produce, state) and the `wolfpack-kb` cli (`src/cli.ts`).
Top of the kb stack: kb-core ← kb-store ← kb-read ← kb-curate. Storage is reached only through `@wolfpack/kb-store/store`.
`@wolfpack/kb` re-exports `./librarian` and `./librarian/intake` for older importers.
