<p align="center">
  <img src="apps/desktop/build/icon.png" width="128" alt="Wolfpack">
</p>

<h1 align="center">Wolfpack</h1>

<p align="center">A pack of AI agents that live on your Mac, remember what you tell them, and share what they learn.</p>

## What it is

Wolfpack gives you a **pack**: one or more long-lived AI agents called **wolves**. A wolf is not a chat window you close and forget. It keeps working between conversations, has its own memory, and can send smaller agents off to do the legwork while it talks to you.

- **Wolves** – each one has a name, a job and its own workspace. You start with one, the alpha, and add more when you need them.
- **Memory** – a wolf watches what you talk about, writes down what matters, and folds it into topics it reads again next time. You see every note and can tidy them yourself.
- **Shared knowledge base** – what a wolf learns is curated into a knowledge base the whole pack reads, organised by domain (your projects, your life, your company). Memory and the knowledge base stay on your machine; model calls go to your provider (Anthropic by default). Another machine sees them only if you add it to the pack.
- **Work items** – wolves work from a board of features, tasks and issues, so you can see what each one is doing and where it got stuck.
- **Console** – one app for all of it: chat with any wolf, read its memory, browse the knowledge base, check the pack's health.

Everything runs locally. The Mac app is a complete pack of one machine: the hub, the wolf runtime and the console all live inside it.

## Quickstart from source

You need Node 22, pnpm (through corepack) and one Anthropic API key. No Docker, VPS or Tailscale.

```sh
git clone https://github.com/1uk4/wolfpack.git && cd wolfpack
./install.sh
wolfpack doctor   # checks prerequisites and tells you how to fix each one
wolfpack up       # starts a local pack
```

Run `wolfpack up`, open the console and paste your API key there. An Anthropic API key is all you need. Other providers are plug-ins (see [packages/engine/src/providers/README.md](packages/engine/src/providers/README.md)). Full steps: [docs/quickstart.md](docs/quickstart.md). If something fails: [docs/troubleshooting.md](docs/troubleshooting.md).

## Mac app

Prefer an app? Download the signed `.dmg` (Apple silicon) from the [releases page](https://github.com/1uk4/wolfpack/releases). It updates itself and is a complete pack of one machine.

## Repo map

Apps:
- `apps/console`: the web console (chat, memory, knowledge base, pack health).
- `apps/desktop`: the Electron Mac app that wraps the console and a local hub.

Core:
- `packages/protocol`, `packages/client`: wire schemas and the typed SDK for `/v1`.
- `packages/gateway`: standalone MCP service access with a key: tool rules, a guarded fetch and the client.
- `packages/connections`: a wolf's connections to outside services: key and sign-in store, hub sync and the owner's OK for calls.
- `packages/work`, `packages/usage`, `packages/agents`: work-item types and rules, usage accounting, agent profiles and standards.
- `packages/engine`, `packages/prompts`: the turn engine and the prompt catalog.

Daemons:
- `packages/hubd`: the pack hub (work, knowledge base, presence).
- `packages/workerd`: the per-machine daemon.
- `packages/wolfd`: the wolf daemon.

Knowledge and memory:
- `packages/kb-core`, `kb-store`, `kb-read`, `kb-curate`: the knowledge base stack.
- `packages/memory`, `packages/memory-extension`: the memory pipeline and its wolf extension.
- `packages/workspaces`: git workspaces for wolves.

Tools and extensions:
- `packages/cli`: the `wolfpack` command.
- `packages/devtools`: repo tooling (tests, PRs, releases).
- `packages/browser-extension`: optional wolf extension.

Other: `deploy/` (host config for self-hosting), `docs/`, `scripts/` (repo checks).

## Docs

Start at [docs/README.md](docs/README.md). The five-minute overview is [docs/architecture.md](docs/architecture.md).

## Status, releases and licence

Wolfpack is early. The Mac app is the first thing meant for other people; it is a pack of one machine, and most of the rough edges are in what happens after your first week with it. Issues and ideas are welcome.

Releases go out on two channels. **stable** is what the Mac app installs from. **main** is the pack's own daily build. Each app release publishes a signed `.dmg` under [releases](https://github.com/1uk4/wolfpack/releases).

Licensed under the [GNU AGPL v3](LICENSE). See `NOTICE` for third-party material.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/development.md](docs/development.md). `pnpm install && pnpm verify` builds and tests everything. To run the server side on a Linux host (optional): [docs/self-hosting.md](docs/self-hosting.md).

What Wolfpack stores and sends, and what leaves your machine: [docs/privacy.md](docs/privacy.md).
