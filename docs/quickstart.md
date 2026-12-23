# Quickstart

Clone the repo and run a pack of one wolf on your Mac. Aim: under 10 minutes, most of it the install.

## Prerequisites

- macOS.
- Node 22.18 or newer. Get it from [nodejs.org](https://nodejs.org).
- pnpm, through corepack. It ships with Node: run `corepack enable`. `./install.sh` does this for you.
- git. On a clean Mac, `xcode-select --install` installs git and the compiler tools some dependencies need.
- One Anthropic API key. Create it at [console.anthropic.com](https://console.anthropic.com) under API keys.

## Steps

```sh
git clone https://github.com/1uk4/wolfpack
cd wolfpack
./install.sh
wolfpack doctor
wolfpack up
```

1. `./install.sh` installs dependencies, builds, links the `wolfpack` command and creates the pack `.env`. If it says `wolfpack` is not on your PATH, open a new terminal (or add the pnpm bin directory to `PATH`) before `wolfpack doctor`.
2. `wolfpack doctor` checks every prerequisite. Each failure prints a fix. Run it until it shows no `✗`.
3. `wolfpack up` starts wolfd (port 3141) and the console (port 3300) in the foreground. There is no hub. It creates a wolf called `scout` in `~/.wolfpack/wolves/scout`. Each start rewrites that wolf's `models.json` to match the transport (API key or `--subscription`), so edits to it do not survive.
4. Open the console and paste your API key there. The console checks it with Anthropic and saves it on this computer (mode 600); there is no env file to edit. Change it later in Settings → Connections.
5. Open <http://127.0.0.1:3300> and say hello to scout.
6. Press Ctrl-C in the terminal to stop both.

Ports busy? `wolfpack up --wolfd-port <n> --console-port <n>`.

## Optional: use your Claude subscription

An API key is the default. To use a Claude subscription instead, log in with Claude Code (run `claude`, then `/login`), then start with the flag:

```sh
wolfpack up --subscription
```

## Not needed

Docker, a server, Tailscale, a hub. This runs on one Mac.

## Not a developer?

Use the Mac app instead: see [Mac app in the README](../README.md#mac-app).

## Next steps

- [README.md](README.md): the docs index.
- [architecture.md](architecture.md): the five-minute overview.
- [development.md](development.md): repo layout and commands.
- [troubleshooting.md](troubleshooting.md): first-run errors and fixes.
