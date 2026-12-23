# Troubleshooting

The ten most common first-run errors. Run `wolfpack doctor` first: it names the check that catches each one.

## 1. Node too old

- Symptom: `Node 20.x.y is too old (need >= 22.18)` or `Node.js 22.18+ required`.
- Cause: Node older than 22.18.
- Fix: install Node 22.18+ from [nodejs.org](https://nodejs.org), or `nvm install 22 && nvm alias default 22`. Open a new terminal.
- Doctor check: `node`.

## 2. pnpm not found

- Symptom: `pnpm not found on PATH` or `pnpm not available through corepack`.
- Cause: corepack is not enabled.
- Fix: `corepack enable`; if that fails, `sudo corepack enable` or `npm i -g pnpm`. Then run `./install.sh` again.
- Doctor check: `pnpm`.

## 3. `pnpm link --global` fails

- Symptom: `pnpm link --global failed`, or a message about `PNPM_HOME`.
- Cause: pnpm has no global bin directory yet.
- Fix: `pnpm setup`, open a new terminal, run `./install.sh` again.
- Doctor check: none. `wolfpack: command not found` (next) shows it afterwards.

## 4. `wolfpack: command not found`

- Symptom: `wolfpack: command not found`, or the installer says `wolfpack not in PATH`.
- Cause: the pnpm global bin directory is not on `PATH`.
- Fix: add `export PATH="$HOME/Library/pnpm:$PATH"` to `~/.zshrc`, then open a new terminal. Check with `pnpm bin --global`.
- Doctor check: none (doctor is itself the `wolfpack` command). Run `node packages/cli/dist/bin/wolfpack.js doctor` from the repo.

## 5. Xcode Command Line Tools missing

- Symptom: `Xcode Command Line Tools missing`, `git not found on PATH`, or a native build error (`gyp ERR!`, `xcrun: error`) during install.
- Cause: no compiler tools on a clean Mac.
- Fix: `xcode-select --install`, wait for it to finish, run `./install.sh` again.
- Doctor check: `xcode-clt`, `git`.

## 6. Missing or invalid API key

- Symptom: `no ANTHROPIC_API_KEY`; or scout answers with an error and the log shows 401.
- Cause: no key set, or a wrong or revoked key.
- Fix: put `ANTHROPIC_API_KEY=sk-ant-...` in `~/.wolfpack/.env` (or export it). Check the key at console.anthropic.com. Restart `wolfpack up`.
- Doctor check: `credential` (catches a missing key, not a wrong one).

## 7. Port busy

- Symptom: `port 3300 (console) is busy: pick another with --console-port <n>` (or 3141, wolfd).
- Cause: another program, or an older `wolfpack up`, uses the port.
- Fix: `lsof -nP -iTCP:3300 -sTCP:LISTEN`, stop that process, or pass `--console-port` and `--wolfd-port`.
- Doctor check: `port-*`.

## 8. Not built

- Symptom: `this checkout is not built: run ./install.sh (or pnpm install && pnpm build) first`.
- Cause: `dist/` is missing, or the build failed.
- Fix: `pnpm install && pnpm build`.
- Doctor check: `built`.

## 9. Git dependency fetch fails

- Symptom: `pnpm install` errors fetching `pi-claude-bridge-stateless` from `github.com/1uk4/pi-claude-bridge`.
- Cause: no network to GitHub, a proxy or VPN, or git not working.
- Fix: check `git ls-remote https://github.com/1uk4/pi-claude-bridge.git`. Fix the network or proxy, then run `./install.sh` again.
- Doctor check: `network` (a warning, and it tests api.anthropic.com).

## 10. Subscription mode without a login

- Symptom: `wolfpack up --subscription` starts but scout fails to answer with an auth error.
- Cause: no Claude Code login on this Mac.
- Fix: run `claude` (Claude Code), then `/login`, and start `wolfpack up --subscription` again. Or drop the flag and use an API key.
- Doctor check: none for this case. With no API key and no login, doctor fails `credential`; with a login but no key it only warns.

## Still stuck

Run `wolfpack doctor --json` and open an issue at <https://github.com/1uk4/wolfpack/issues> with the output.
