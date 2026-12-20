# @wolfpack/cli

The `wolfpack` command line: wolf and pack management, hub and workspace commands, usage and KB views, extension and model setup, plus the `wolfpack run` entry to repo commands.

## Place in the layers

Above the daemons in `PACKAGE_LAYERS` (`scripts/check-imports.mjs`); only `devtools` is above it. It imports `client`, `engine`, `usage`, `hubd`, `memory`, `protocol` and `workspaces`. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

Binary `wolfpack` (`src/bin/wolfpack.ts`). Library exports: `.`, `./config`, `./paths`, `./extensions`, `./bundle`.

## Topic folders

- `src/bin/`: process entry.
- `src/cli/`: argument parsing, help, output, tables, profiles, errors.
- `src/commands/`: one file per command group (`auth`, `hub`, `kb`, `usage`, `run`, `workspace-*`, `machine-update`...).
- `src/core/`: config, paths, extensions, models, hub requests and service, release helpers.
- `src/bundle.ts`: the extension and browser bundle build.

## Tests

`wolfpack run test -- run packages/cli/src/<file>.test.ts`. `*.integration.test.ts` files build bundles or resolve the SDK for real. Design: [docs/architecture/cli.md](../../docs/architecture/cli.md), [docs/architecture/cli-commands.md](../../docs/architecture/cli-commands.md).
