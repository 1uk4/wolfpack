# Licensing for contributors

This is a plain-language summary, not legal advice. The `LICENSE` and `NOTICE` files are the source of truth.

## The three parts

| Part | Licence |
|---|---|
| Core (everything in this repo unless noted) | [GNU AGPL v3](../LICENSE) (`AGPL-3.0-only`) |
| Plugin exception | Lets a plugin that talks to Wolfpack through the plugin interface use another licence |
| Plugin SDK (`packages/plugin-sdk`, **planned, not in the repo yet**) | MIT |

## Core: AGPL-3.0

You can use, change and share the core. If you change it and let others use it over a network, you must offer them your source under the same licence. When you send a change to this repo, you agree it is released under the AGPL-3.0 like the rest of the core.

## Plugin exception

Plugins that use only the public plugin interface can be licensed on their own terms, including closed source, without the AGPL applying to them.

TODO (owner): the exact wording of the exception is not decided. Add it here and to `LICENSE` or `NOTICE` when it is. Until then, do not rely on this section.

## Plugin SDK: MIT

The plugin SDK is meant to be MIT so that plugin authors can depend on it freely. If you contribute to it, your contribution is MIT.

TODO (owner): create `packages/plugin-sdk` with its own MIT licence file, and confirm whether contributions need a sign-off (DCO) or a CLA.

## Third-party code

Some files come from other projects (learnharness, shadcn/ui, Vercel AI Elements, pi-telegram). They keep their own licences. See [NOTICE](../NOTICE), [licenses/](../licenses) and [provenance/learnharness.md](provenance/learnharness.md). Do not copy code into the repo unless its licence allows it, and add it to `NOTICE`.
