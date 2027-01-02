# The locked helper: guide (Linux)

Not offered to users yet. The download in section 4 works only once a stable release contains the helper.

Wolfpack runs AI agents ("wolves") on a computer. A **hub** keeps their settings, and you control them in the **console**, a web page. An agent can use an outside service, such as PostHog, with a key you give it. The services are reached over MCP, a common way for services to offer tools to AI. Normally the agent keeps that key itself, and everything it runs can read it.

The **locked helper** is a small service that runs under its own Linux user on the agents' computer. It can keep the keys instead.

## 1. What it does and doesn't do

It does this:

- It keeps the service keys where the agents' accounts cannot read them, and makes the calls to the service for them.
- It checks every call against your tool rules (Off, Allow or Ask first). It takes new keys and rules only when the hub has signed them.
- With **Ask first**, it waits for your OK before each call.
- A change that gives more access also waits until an administrator confirms it on this computer.

**No wider access to connections in the helper without confirmation on the computer.**

**This only protects when the wolf's account has no administrator rights.**

**Wolves on one computer are not separated from each other; use Ask first for anything that matters.** Agents that run as the same Linux user share the same connections.

**The agent's account must not be able to reach an SSH key or password of an administrator, or a cloud account that controls this computer. The installer does not ask or check.**

### Why connections read "Not protected"

The console shows a connection in the helper as **Not protected**: the key is kept outside the wolf's account, but Wolfpack has not checked whether this computer really keeps the wolf away from it. That is for you to make sure of.

### The administrator warning

The installer, its `status` command and the confirmation screen warn when an agent's account is in one of the groups `root`, `sudo`, `wheel`, `admin`, `docker` or `lxd`, or has user number 0. They say so when they cannot check. They warn only; they refuse nothing.

The warning does **not** see sudo rules for single accounts, polkit rules or other ways to get administrator rights. No warning is not proof.

### Not covered

- **The helper's sockets.** Each agent user has a socket to the helper, and anything running in the agent's shell can use it directly. It gets no key from it and cannot run a tool that is switched off. It does get past the limits of the agent's service tools: loop runs and sub-agents can use the connection too.
- **Your owner sign-in.** Keep your owner sign-in, and the browser you use for it, away from the agent's account. Whoever has it can approve Ask first calls, though not give wider access without the confirmation on the computer.
- **A hub nobody looks after.** Keep the hub's computer updated and under your control: the hub signs your changes and your approvals of Ask first calls. Whoever takes over the hub can approve Ask first calls. A hub or console on this computer that does not run as the `hubd` service is not covered. Do not run one here.
- **The service.** What a call sends goes to the service. The helper cannot guarantee that a service never sends the key back to the agent.

**Gmail and Google Calendar do not work through the helper.** It refuses Google connections. They, and services you sign in to in the browser, stay with the agent.

## 2. Requirements

- Linux with systemd 247 or newer, and root.
- An x64 or arm64 processor.
- Not tested on Ubuntu.
- A hub this computer reaches over `https://`. Plain `http://` works only for a hub on the same computer, written as `http://127.0.0.1` or `http://[::1]` (not `localhost`).
- The agents' Linux users already exist.

Everything below is typed as root, in a root shell. Type `umask 022` there first. If any command fails, stop there.

For every command in this guide, get that root shell from an administrator's own login: log in as that administrator, then become root. Never start it from a plain `su` out of a wolf's session, or in any terminal a wolf opened.

## 3. The hub's key and fingerprint

The installer needs the hub's public key file and its fingerprint (a long code that identifies the key). Choose a name for this computer now; the hub and the installer must get the same one. Use letters, digits, `.`, `_` and `-`, start with a letter or digit, and use at most 128 characters. In the commands, put it in place of `<name for this computer>`, including the angle brackets.

These commands are for a hub installed with `deploy/hubd/setup.sh`. Run them in a root shell **on the hub's computer**. They run as the hub's user `hubd`, with its data folder `/var/lib/hubd`. If Node is in `/usr/local/bin` there, write `/usr/local/bin/node` instead of `/usr/bin/node`; `systemctl cat hubd` shows which one the hub uses. If the hub answers that it does not know `public-key`, update the hub first.

The first command makes the hub's signing key if it has none, and keeps an existing one. It also prints a one-time code. You do not need that code yet, but it works for 10 minutes: show it to nobody and do not paste this output anywhere.

```sh
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs helper code --host-id <name for this computer> --data-dir /var/lib/hubd
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs helper public-key --data-dir /var/lib/hubd > /root/hub-helper-key.pem
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs helper fingerprint --data-dir /var/lib/hubd
```

If the hub is another computer, copy `/root/hub-helper-key.pem` to `/root` on this one. The key file is public, so any way of copying it will do. Do not put it in `/root/helper`.

Write down the fingerprint as the hub shows it. Do not work it out from the copied file: a changed file would then pass the check.

## 4. Download, check and install

Nothing run here may come from a folder another account can write, so everything happens in two new folders under `/root`. `/root/helper` holds only the files on the checksum list; the installer refuses a folder with anything else in it. The commands are for x64. On arm64, write `linux-arm64` in the file names instead of `linux-x64`, and in each `grep -v linux-arm64` write `grep -v linux-x64`.

To start this section again after a stop, or after an earlier uninstall, first remove the two folders: `rm -rf /root/helper /root/helper-tools`.

1. Make the folders, download `wolfpack-bundle.tar.gz` and `wolfpack-bundle.tar.gz.sha256` straight into `/root/helper-tools` from the `install-bundle-stable` release of Wolfpack, check the bundle and unpack the named files from it:

```sh
mkdir -m 700 /root/helper /root/helper-tools && cd /root/helper-tools &&
curl -fLO https://github.com/1uk4/wolfpack/releases/download/install-bundle-stable/wolfpack-bundle.tar.gz &&
curl -fLO https://github.com/1uk4/wolfpack/releases/download/install-bundle-stable/wolfpack-bundle.tar.gz.sha256 &&
sha256sum -c --strict wolfpack-bundle.tar.gz.sha256 &&
tar -xzf wolfpack-bundle.tar.gz --no-same-owner --no-same-permissions --strip-components=2 -C /root/helper \
  wolfpack/helper/SHA256SUMS wolfpack/helper/helper.mjs wolfpack/helper/install.mjs \
  wolfpack/helper/confirm.mjs wolfpack/helper/wolfpack-helper.service wolfpack/helper/wolfpack-helper-confirm.socket
```

The check shows that the bundle matches the file published beside it. It does not show who made it.

Then download Node into `/root/helper`, under this name:

```sh
cd /root/helper &&
curl -fLO https://nodejs.org/dist/v22.21.1/node-v22.21.1-linux-x64.tar.gz
```

2. Check the files **before running any of them**. Every line of the second command's result must say `OK`. If not, stop. The first command prints 64 characters: note them, the installer asks for them. No separate checksum is published for this file, so typing them shows only that the file has not changed since you looked, not who made it.

```sh
cd /root/helper &&
sha256sum SHA256SUMS &&
grep -v linux-arm64 SHA256SUMS | sha256sum -c --strict
```

Then keep a copy of the bundle, under the name of its version. You need it to uninstall if the installed program is gone. The update commands later in this guide leave `/root/wolfpack-bundles` alone:

```sh
V=$(sha256sum /root/helper/SHA256SUMS | cut -c1-16) &&
mkdir -p -m 700 /root/wolfpack-bundles/$V &&
cp /root/helper-tools/wolfpack-bundle.tar.gz /root/helper-tools/wolfpack-bundle.tar.gz.sha256 /root/wolfpack-bundles/$V/
```

3. Unpack Node outside the folder and start:

```sh
cd /root/helper &&
grep -v linux-arm64 SHA256SUMS | sha256sum -c --strict --quiet &&
tar -xzf node-v22.21.1-linux-x64.tar.gz --no-same-owner --no-same-permissions --strip-components=2 -C /root/helper-tools node-v22.21.1-linux-x64/bin/node &&
/root/helper-tools/node install.mjs install
```

The installer asks, in this order:

- the checksum: the 64 characters the first command of step 2 printed
- the kind of install: `server` or `user`. In a `server` install the agent users are named `wolf-<name>` and their agents run as `wolfd@<name>.service`. In a `user` install, the agents run as services of an ordinary user account.
- the name for this computer, as used on the hub above
- the Linux users your agents run as, and the agent names on each
- the path of the hub's public key file: `/root/hub-helper-key.pem`
- the hub's fingerprint, as `helper fingerprint` showed it on the hub. This is what the question means by "whoever made the key pair".
- an address the helper may connect to as a test, as `host:port`, for example a service you will use. It is tested again at every update, so pick one that stays reachable. The address for the connection test can't be changed later, only by `uninstall --keep-state` and a new install.

It then names what will be restarted, and changes nothing before you type `yes`. **Your agents stop what they are doing.** In a `user` install, everything those users are running stops.

## 5. Enrol: connect the helper to the hub

Enrolled, the helper calls the hub by itself. Nothing on this computer listens for the hub.

You need the hub's address, the fingerprint of the hub's key and a one-time code. The address must start with `https://` (see Requirements). A hub installed with `deploy/hubd/setup.sh` has no HTTPS of its own: `docs/self-hosting.md`, "HTTPS with Tailscale", says how to add it. Give the address with its path, for example `https://my-hub.example.ts.net/hub`. This command on the hub makes a code and also prints the fingerprint (again, put the computer's name in place of `<name for this computer>`). The code works once, for 10 minutes:

```sh
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs helper code --host-id <name for this computer> --data-dir /var/lib/hubd
```

Then run on this computer:

```sh
H=/usr/local/lib/wolfpack-helper
$H/node $H/install.mjs enrol
```

The command asks for the three values, then stops the helper, enrols it and starts it again. For a hub with another key than the one the helper has now, `enrol` first names the connections that hub will see and lets you stop. After `uninstall --keep-state` and a new install, `install` names the connections that stay, before you type `yes`.

The helper keeps the hub's key only if it has the fingerprint you typed. Keys and blocks stored here stay. Changes waiting for confirmation are dropped. At the end it prints the **helper's key fingerprint**.

If `enrol` stops with an error that names a `rollback --to <version>` command, run that command exactly as shown. If it fails without naming a command, fix what it says, make a new code on the hub and run `enrol` again.

## 6. Connect a service

In the console, open the agent's page, choose **Connections**, then **Add service**, pick the service, and under **Where the key is kept** choose **In the locked helper**. Use a read-only or limited key.

1. The first time in a browser, compare the fingerprint and Linux user it shows with this computer, before you type a key:

```sh
/usr/local/lib/wolfpack-helper/node /usr/local/lib/wolfpack-helper/install.mjs status
```

If both match, tick **It matches the computer**.

2. Type the key and choose **Connect**. The console shows a key code.
3. Confirm on this computer (see "Confirming" below), after comparing the key codes.
4. In the console, set the tools you want to **Allow** or **Ask first**. Everything starts off. Giving a tool more access has to be confirmed on the computer again.

In the list of connections, check what it says. **Key with** followed by the agent's name means the agent keeps that key, not the helper.

### Move a connection into the helper

Open a connection that has its key with the agent and choose **Move to the locked helper**. Type the key again, and confirm it on the computer. The agent must be running, because it deletes its key file first. The moved connection starts with its tools off.

A key that the agent had may have been read, so it is marked. **It still works at the service until you make it invalid there.** Best make a new key, type that one in the move, and delete the old one at the service. It is still marked, because the helper cannot know it is new. To remove the mark, follow "Keys a wolf could read".

Services you sign in to, and Google, cannot be moved.

## 7. Daily use

### Confirming

A change that gives an agent more access waits on this computer until an administrator confirms it here: a new or replaced key, a new tool, a looser rule, a tool whose definition changed, a block removed or narrowed. A waiting change gives no access, and lapses at the latest 24 hours after it was signed.

Taking access away needs no confirmation. But what you switch off or disconnect in the console is not off at once: the helper takes the change over when it next asks the hub, normally within about 30 seconds, and until then the agent can still use it. If the computer cannot reach the hub, this takes until it can, and then up to 5 minutes more. Only this command, run as root on the helper's computer, takes a service away at once:

```sh
/usr/local/lib/wolfpack-helper/confirm disconnect <linux user> <service>
```

`<service>` is the connection's ID, which starts with `cn-`. To find it, open the connection in the console, in a browser tab: it is in the address bar, after `connections=`. Note it when you connect a service, so that you have it when the hub is down. The helper's log on the computer also names it with each call: `journalctl -u wolfpack-helper`.

Run the program from an administrator's own login: log in as that administrator, then become root. Never start it from a plain `su` out of a wolf's session, or in any terminal a wolf opened. A wolf could show you a false screen there.

Never type an admin password in a session, terminal or dialog of the agent's account. The agent could read it there and become an administrator.

```sh
C=/usr/local/lib/wolfpack-helper/confirm
$C list                              # what is waiting, with each change ID
$C approve <change id>               # shows the whole change and ends by asking for a code
$C reject <change id>                # throws a waiting change away
$C disconnect <linux user> <service> # takes a service away at once, also without the hub
$C replaced <linux user> <service>   # removes the mark after the key was replaced
```

`approve` shows one change. Read all of it. To confirm, type the code that the last question asks for. `reject`, `disconnect` and `replaced` ask you to type `yes`. Every command except `list` needs a real terminal.

For a new key, the screen shows a `Key code:`. Compare it with the key code the console shows for that connection, in the browser you typed the key in. Confirm only if they match. Otherwise reject it. If the console says the key was typed on another device, confirm only if you typed it on another device yourself, and compare the codes there. If you typed it in this browser, someone may have replaced it: reject it. Someone with your owner login could send their own key, and allowed tools would then send data to their account.

### Keys a wolf could read

A key that was ever in a wolf's files stays known to whoever read it. The helper marks such a connection `Not protected (this key was readable by the wolf)`. `list` shows the marked connections.

A key moved from a wolf arrives marked. For any other new key `approve` asks whether it was ever in the wolf's files; `unknown` counts as yes. If you answered `no` and that was wrong, enter the key again and answer `yes`.

The mark belongs to the key. The helper remembers the keys of marked connections, so the mark returns when the same key is entered again, for any agent or connection, also after a disconnect. A marked connection stays marked under a new key.

To remove a mark: make a new key at the service, enter it in the console, confirm it here, revoke the old key at the service, then run `replaced`. It removes the mark from every connection that uses the key now stored, and `replaced` lists them first. Earlier keys stay remembered. The helper cannot check any of this. It changes no access. Uninstalling without `--keep-state` forgets the remembered keys.

### Ask first

The agent does not make the call. It files a request, and you choose **Allow once** or **Don't allow** in the console, on the **Approvals** page or in **Needs you**. You approve there, not on this computer.

- A request waits 23 hours, then expires.
- At most 10 can be open for one Linux user.
- An approved call also runs if the agent has stopped.
- If the answer to a call is lost, it reads as unknown and is not sent again. Check the service before doing anything else.

### Disconnect

Choose **Disconnect** in the console. The helper removes the key when it next asks the hub, normally within about 30 seconds; until then the agent can still use the service. To take a service away at once, also without the hub, use `confirm disconnect` on the computer, see [Confirming](#confirming).

**A disconnected key still works at the service until you make it invalid there.** Do that too.

### Add an agent or change agent names

The helper does not call the hub until you have run both commands. Make a new code on the hub first.

```sh
H=/usr/local/lib/wolfpack-helper
$H/node $H/install.mjs update --change-wolves
$H/node $H/install.mjs enrol
```

The first command asks for all agent users and names again. It deletes the stored services of every Linux user whose agents changed, and names those users before it does. Connect their services again afterwards.

### Update and roll back

**Update the hub before the helper.** With versions that do not match, the hub may refuse the helper's report. The console then gives "The helper has not reported lately" as a reason, and does not learn of disconnects made on the computer.

Give `update` a new folder: do steps 1 and 2 of section 4 with the new bundle, writing `/root/helper-next` for `/root/helper` and `/root/helper-next-tools` for `/root/helper-tools` in every command, including `cd`. Step 3 is not needed. Keep the new bundle as step 2 says, and keep the one of the version before it, for after a rollback. Then run, and type the 64 characters from step 2 when asked:

```sh
H=/usr/local/lib/wolfpack-helper
$H/node $H/install.mjs update --from /root/helper-next
```

After a successful update, let the new folders take the old ones' place:

```sh
test -d /root/helper-next && test -d /root/helper-next-tools &&
rm -rf /root/helper /root/helper-tools &&
mv /root/helper-next /root/helper &&
mv /root/helper-next-tools /root/helper-tools
```

If you stopped or the update failed, and you want to prepare the folders again, first run `rm -rf /root/helper-next /root/helper-next-tools`.

To see the installed version, or to go back:

```sh
H=/usr/local/lib/wolfpack-helper
$H/node $H/install.mjs status
$H/node $H/install.mjs rollback             # shows the running and the kept version; changes nothing
$H/node $H/install.mjs rollback --to <version>
```

`rollback` alone prints the exact command for the kept version. `rollback --to` goes to the version you name, and does nothing if that one is running already. A change that does not work is put back. A change of the agents' users or names, or of the hub's key, drops all waiting changes.

### Before you take Wolfpack back to 0.2.1

This is about the hub, not the helper's own `rollback`. 0.2.1 does not know the helper. Do this in the console first, for **every** wolf that has a service in the helper:

1. Decline each Ask first call that still waits for you.
2. Disconnect each service that the helper keeps. Services whose key the wolf keeps can stay.
3. Wait until they are gone from the wolf's list of connections. The helper's computer has to be on and reach the hub for that.

   Only if it never will again: revoke each key at its service and, if you can still get to that computer, remove the services there with `confirm disconnect`. Then run `helper revoke <id>` on the hub (see below). This cuts off the helper for every wolf on that computer. The console now offers **I removed it there: take it off this list** for each disconnected service. If the service is still listed afterwards, choose it once more.
4. Only then go back.

**If you forget this, all services of that wolf stop working**, also those whose key the wolf keeps, until the hub is updated again. Waiting Ask first calls may have expired by then. Other wolves are not affected. Do not delete the hub's files to get around it: update the hub instead.

A key or sign-in of that wolf that was still on its way may be lost. **If you had just replaced a key, the old one then stays in use**: enter the new key again after the update. If someone else may know the old key, do not wait for that: revoke it at the service right away.

While the hub runs 0.2.1, `status` on the helper's computer says `The hub refuses this helper. Run enrol with a new code.` That is expected, and 0.2.1 cannot make a code. Leave the helper as it is: after the hub's next update it connects again by itself, normally within about 5 minutes.

After that update, connect the services you disconnected in step 2 to the helper again by typing their keys.

### The hub's commands and backup

Run these on the hub's computer as above, after `runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs`, with `--data-dir /var/lib/hubd` at the end:

| Command | What it does |
|---|---|
| `helper code --host-id <name>` | makes a one-time code for that computer |
| `helper public-key`, `helper fingerprint` | shows the hub's public key or its fingerprint |
| `helper list` | lists the enrolled helpers |
| `helper revoke <id>` | refuses that helper from its next request; its computer keeps the keys until you remove them there |
| `helper new-key` | replaces a lost or damaged signing key; every helper then has to be enrolled again |

**Back up the hub's signing key.** It is in the hub's data folder. Run all four of these lines as root on the hub's computer; `hubd` is started again also if the copy fails:

```sh
systemctl stop hubd
( umask 077; tar --one-file-system --exclude=hubd/connections-sealed --exclude=hubd/google-client --exclude=hubd/send-keys -C /var/lib -cpf /root/hubd-state.tar hubd ); rc=$?
systemctl start hubd
[ "$rc" -eq 0 ] && echo "backup ok" || echo "BACKUP FAILED (tar rc=$rc); hubd restarted" >&2
```

Keep the copy as secret as the hub itself. What it leaves out, and how to restore it: `deploy/hubd/RUNBOOK.md`, section 6. `hubd export` is not enough: it leaves out the key, the helpers' records and the connection settings. If the key is lost, run `helper new-key`, then `enrol` on every helper with a new code and the new fingerprint.

A hub restored from an older copy may show an old connection as connected, or forget a later change. The computer does not always notice. Open each service in the console, switch off what you had switched off since the copy, and disconnect again what you had disconnected (`confirm disconnect` works on the computer). Also run `helper list` on the hub, and revoke again every helper you had revoked since the copy.

### Failures

`status` on the computer is the first thing to look at. The helper's log is in `journalctl -u wolfpack-helper`.

- **The hub refuses the helper.** If the hub was taken back to 0.2.1, do nothing here, see [Before you take Wolfpack back to 0.2.1](#before-you-take-wolfpack-back-to-021). Otherwise run `enrol` with a new code. Until then the helper tries again every 5 minutes. Keys are still stored here; to take a service away, use `confirm disconnect` and revoke the key at the service.
- **The hub may have been behind this computer**, as after a restore from an older copy or after an answer was lost. `status` lists the connections whose keys are stored here. Check that the console lists them all. The message stays until you enrol again.
- **An enrolment says that a record on the hub cannot be read.** Run `helper revoke <id>` on the hub; the hub's log names the ID. Revoking that record cannot name the keys that helper's computer still holds: `status` there lists them.
- **The helper's state is damaged or missing.** `status` says `Not working: the helper does not answer` and that the key fingerprint could not be read. The log has a line that starts `helper refuses everything:`. The stored keys are lost. Note in the console what is connected, and revoke each of those keys at its service. Then uninstall **without** `--keep-state` (section 8), run `helper revoke <id>` on the hub, install again (section 4) and enrol (section 5).
- **The helper could not save**, or has no room to save. Free some disk space, run `systemctl restart wolfpack-helper`, and then run `confirm disconnect` again for every service you had disconnected. `That service is not connected.` means it is still gone. Do the same for a service you are in doubt about, and check in the console the tools you had switched off.
- **The tool list cannot be read.** The helper takes at most 1 MiB and 1000 tools from one service.
- **A command was cut off.** Run it again; `enrol` needs a new code. An unfinished update is undone by the next `install`, `update`, `rollback --to` or `enrol`. Services that `--change-wolves` deleted are not brought back.

## 8. Uninstall

First note in the console what is connected. Then run **one** of these two. To delete the stored keys:

```sh
H=/usr/local/lib/wolfpack-helper
$H/node $H/install.mjs uninstall
```

To keep them for a later install:

```sh
H=/usr/local/lib/wolfpack-helper
$H/node $H/install.mjs uninstall --keep-state
```

To delete keys you kept with `--keep-state`, run the uninstall again later **without** `--keep-state`. The installed program is gone by then, so run it from a folder, as described below.

**Deleting a key here does not make it invalid.** Delete or revoke every key at its service. Then run `helper revoke <id>` on the hub; `helper list` there shows the id.

A full uninstall leaves two things on purpose: the `wfh-` groups, empty, and the installer's small record of their names, `/var/lib/wolfpack-helper-install/install.json`. You may delete the groups with `groupdel`, but only after a restart of the computer: a program of a removed wolf that is still running could otherwise reach another wolf's connections. Once all of them are deleted, you may also delete the record with `rm /var/lib/wolfpack-helper-install/install.json`. Not before: without the record, a later install refuses a group that still exists. After `uninstall --keep-state`, leave the record where it is. Your agents keep running.

If the installed program is already gone, after a cut-off uninstall or after `--keep-state`, run the uninstall with the installer from the folder of the installed version. Keep the bundle of that version in `/root/wolfpack-bundles` until its stored keys are deleted.

- The installed version: while `status` still works, it prints it. Otherwise look at `version` under `done` in `/var/lib/wolfpack-helper-install/install.json`. After `--keep-state` that file names no version: take the newest folder in `/root/wolfpack-bundles`.
- The version of a folder: the first 16 characters of `sha256sum /root/helper/SHA256SUMS`.

If `/root/helper` holds another version or is gone, run `rm -rf /root/helper /root/helper-tools` and do steps 1 and 2 of section 4 again with the kept bundle: in step 1, write `cp /root/wolfpack-bundles/<version>/* . &&` for the two `curl` lines that download the bundle, and still download Node. In every case, unpack Node if `/root/helper-tools/node` is missing (it is after an update):

```sh
cd /root/helper &&
mkdir -p -m 700 /root/helper-tools &&
grep -v linux-arm64 SHA256SUMS | sha256sum -c --strict --quiet &&
tar -xzf node-v22.21.1-linux-x64.tar.gz --no-same-owner --no-same-permissions --strip-components=2 -C /root/helper-tools node-v22.21.1-linux-x64/bin/node
```

Then run this. Add `--keep-state` if you are finishing an uninstall that had it and you still want to keep the keys:

```sh
/root/helper-tools/node /root/helper/install.mjs uninstall
```
