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

## Check the reply from the terminal

With `wolfpack up` running (console port 3300 by default; use your `--console-port`). The thread id `scout/home` has a slash, so encode it as `scout%2Fhome`:

```sh
C=http://127.0.0.1:3300; ID=scout%2Fhome
curl -s -X POST $C/v1/threads -H 'content-type: application/json' -d '{"wolf":"scout","kind":"home"}' >/dev/null
curl -s -X POST $C/v1/threads/$ID/submit -H 'content-type: application/json' \
  -d '{"input":"Say hello in five words","whenBusy":"followUp"}'
# poll until idle, then print the last messages
until curl -s $C/v1/threads/$ID | grep -q '"status":"idle"'; do sleep 1; done
curl -s $C/v1/threads/$ID | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>JSON.parse(s).messages.slice(-2).forEach(m=>console.log(m.role,m.text)))'
```

A reply from `assistant` means the model path works. Verified with `wolfpack up --subscription` (no API key): "Wolfpack is up" after about 10 s, first reply about 2 s after submit. A 401 in the `[wolfd]` log means the API key is invalid.

## Results

| Date | macOS version | Minutes (clone to first reply) | Errors hit |
|---|---|---|---|
|  |  |  |  |

## Cleanup

Log out, then from your own account: `sudo sysadminctl -deleteUser wptest`.
