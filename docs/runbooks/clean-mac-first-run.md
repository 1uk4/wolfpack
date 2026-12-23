# Clean Mac first run

Internal. Not part of the public export. The owner's test that the quickstart works on a machine with nothing installed (work-wolfpack-oi44X7Z, work-wolfpack-9ESLTHz).

## Set up a clean account

1. Create the user. `-password -` prompts for the password:
   `sudo sysadminctl -addUser wptest -fullName "WP Test" -password -`
2. Log in with fast user switching (menu bar, or login window).
3. Install only Node: the pkg from nodejs.org (22.18+), then `corepack enable`. Nothing else.
4. Have one Anthropic API key ready.

## Run and time it

Start the clock at `git clone`. Follow [docs/quickstart.md](../quickstart.md) exactly. Stop the clock at scout's first reply. Target: under 10 minutes. Note every error and whether doctor named it.

## Doctor negative cases

Run `wolfpack doctor` after each and check the message and fix:

- Unset key: no `ANTHROPIC_API_KEY` in env or `~/.wolfpack/.env`. Expect `credential` fail.
- Busy port: `nc -l 3300 &`, expect `port-console` fail. Kill it after. (After the doctor change, 3141 too.)
- Old Node: `nvm install 20 && nvm use 20`, expect `node` fail.
- Optional: rename `packages/cli/dist` to see `built`.

## Results

| Date | macOS version | Minutes (clone to first reply) | Errors hit |
|---|---|---|---|
|  |  |  |  |

## Cleanup

Log out, then from your own account: `sudo sysadminctl -deleteUser wptest`.
