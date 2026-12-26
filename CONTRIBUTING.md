# Contributing to Wolfpack

Thanks for helping. This page tells you how to run Wolfpack from source, how we test, and how to send a change. It is short on purpose. The details live in the docs it links to.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Your contributions are licensed as described in [docs/licensing.md](docs/licensing.md).

## The one rule that shapes everything

**Every feature must work for a user with only a Mac.** Docker, a VPS, SSH, Redis and cloud services are optional extras. A change that needs one of them to function is not accepted, unless it is clearly an opt-in add-on.

## Set up from source

You need Node.js and pnpm. The repo pins the pnpm version in `package.json`; `corepack enable` gets you the right one.

```sh
git clone https://github.com/1uk4/wolfpack.git
cd wolfpack
corepack enable
pnpm install
pnpm verify
```

`pnpm verify` builds, typechecks, lints and tests every workspace. Run it before you commit.

Other commands you will use (all from the repo root):

| Command | What it does |
|---|---|
| `pnpm dev` | Console dev server on http://localhost:3000, backed by a mock. No Electron. |
| `pnpm --filter @wolfpack/desktop dev` | Console plus the Electron app. Run it in your own terminal. |
| `pnpm build` | Build with `tsc --build`. |
| `pnpm exec vitest run` | Run the package tests directly. |

[docs/development.md](docs/development.md) has the full list, including how to run the console against a real wolf, and the lockfile rule: `pnpm-lock.yaml` is the only lockfile. If you change any `package.json`, run `pnpm install --lockfile-only`.

## Where things are

- `apps/console`: the web console.
- `apps/desktop`: the Mac app.
- `packages/*`: hub, worker, wolf runtime, memory, knowledge base, CLI.
- `docs/`: start with [architecture](docs/architecture.md) and [development](docs/development.md).

## Tests

Read the [testing standard](packages/agents/standards/testing.md) and [docs/testing.md](docs/testing.md). The short version:

- Test behaviour at a public boundary (an exported function, a route, a CLI command). Do not test private helpers.
- Write one test, watch it fail for the right reason, then write the code.
- One test per behaviour. No copies of an existing test.
- Never edit, skip or delete a test just to get green.
- No tests for config, wiring, docs or styling.
- Live tests (`*.live.test.*`) and eval tests (`*.eval.test.*`) are not in the default run.

## UI changes

If you change something users can see in `apps/console`, load it in a browser before you open the PR. See the [UI check standard](packages/agents/standards/verify-ui.md). The rules:

- Icons come from `lucide-react` only.
- An icon-only control has a tooltip and an `aria-label`.
- Click and tap targets are at least 44px.
- It looks right in light and dark mode, at desktop width and at 390px.

## Commits

Follow the [git standard](packages/agents/standards/git.md).

- One commit is one behaviour change plus its tests. A typical PR is one or two commits.
- Fold fixes into the commit they belong to. No "fix typo" or "address review" commits.
- Use a conventional prefix: `fix(scope): ...`, `feat(scope): ...`, `docs: ...`.
- If you edit or delete a test, add a `test-change: <why>` line to the commit message.

## Pull requests

1. Open an issue first for anything bigger than a small fix, so we can agree on the shape.
2. Branch from the default branch and keep the PR focused.
3. Run `pnpm verify`.
4. Fill in the PR template. The **How was this checked** section is required: say what you ran and what you saw. "Tests pass" with no commands is not enough.
5. A maintainer reviews and merges. PRs land as merge commits, not squashes, so your commits are kept.

## How pull requests land

Open your PR against the default branch. CI from an outside fork runs after a maintainer approves the run. A maintainer lands an accepted PR through the project's working branch, with you kept as the commit author and a `Public-PR` trailer naming your PR, and it reaches the default branch with the next release.

There is no DCO or CLA. Your contribution is licensed under the repo's [LICENSE](LICENSE), inbound = outbound.

## Report a bug

Open a [bug report](https://github.com/1uk4/wolfpack/issues/new?template=bug.yml). Say what you did, what you expected and what happened. Include your version and macOS version. Remove API keys and personal data from logs.

Security problems do not go in public issues. See [SECURITY.md](SECURITY.md).

## Propose a feature

Open a [feature request](https://github.com/1uk4/wolfpack/issues/new?template=feature.yml). Describe the problem first, then your idea. Say how it would work on a Mac with nothing else installed.
