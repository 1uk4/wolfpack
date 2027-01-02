# Connect a wolf to an outside service

You can let a wolf use an online service, such as PostHog, by giving it a key for that service or by signing in to the service in your browser. You choose which of the service's tools (the single things it can do, like "list dashboards") the wolf may use.

How it works inside: [architecture/connections.md](architecture/connections.md).

This page is about keys and sign-ins that the wolf keeps itself. On Linux, a key can instead be kept in the **locked helper**, a separate service you install by hand: see [its guide](../packages/helper/install.md). It is not offered to users yet. Gmail and Google Calendar do not work through it: the helper refuses Google connections, and they stay with the wolf.

## Before you start

- To use a key, make a **read-only or limited key** at the service. The service's help pages say how. A limited key is the best protection you have: the wolf can never do more than the key can.
- The wolf should be online, and must have been online at least once since it was updated.

## Add a service

Open the wolf's page in the console, choose **Connections**, then **Add service**.

- **PostHog:** choose PostHog, paste the key, choose **Connect**.
- **Gmail and Google Calendar:** you sign in with a Google project of your own. Follow [google-setup.md](google-setup.md).
- **Anything else:** choose **Other service**, enter its web address, choose **With a key**, paste the key, choose **Connect**. The service must speak MCP (a common way for services to offer tools to AI) over the web. The key is sent as `Authorization: Bearer <key>`. If the service wants another header, set its name under **Advanced**.

The wolf checks the key by asking the service for its list of tools. **Everything starts off.**

The first time you open a wolf's **Connections** in a browser, that browser remembers the wolf's fingerprint (a short code for the key it seals to), even if you save no key. If the fingerprint changes, the console stops and asks you. Accept it only if you know why, for example because you reinstalled the wolf.

### With a sign-in

Some services let you sign in on their own page instead of giving you a key. Have the wolf online.

1. Choose **Other service**, enter its web address, then choose **With a sign-in**. The wolf asks the service where to sign in.
2. Check the names next to **Sign in**: the sign-in page, who runs it, and where the access comes from. The service chose them. **Go on only if you know them.**
3. Choose **Sign in**. The page opens in a new tab. Sign in there, and allow only what you want the wolf to have.
4. Your browser ends on a page that says it cannot connect. That is expected. Copy the whole address at the top of that page.
5. Back in the console, paste it under **Address of that page** and choose **Finish**.

You have about ten minutes, and each address works once. If the console says the address or its code can no longer be used, choose **Sign in again** and paste the new address. If a sign-in fails for another reason, the console says why and what to do. Never paste that address anywhere else: until it is used, it can give access.

Each wolf signs in separately. The wolf renews its access by itself. When the service no longer accepts that, the service shows **Needs sign-in**: open it and sign in again. Your tool choices are kept.

This works only with services that follow the MCP sign-in rules and let wolfpack register itself. If one does not, use a key.

## Allow tools

Open the service and switch each tool from **Off** to **Allow** or **Ask first**, separately for each wolf. **Allow** lets the wolf call it on its own. **Ask first** makes it wait for your OK every time.

For **Other service**, tools are listed one by one, grouped by what the service says about them. That is the service's own claim, not proof. Read the name and description before you switch one on.

For **PostHog**, tools come in rows. **Exact tool names** shows what is in each. A PostHog tool that is in no row cannot be switched on here.

| Row | What the wolf can read |
|---|---|
| Read dashboards | Names, descriptions and tags of your dashboards, and the templates available to you. May include teammates' names. |
| Read insights | Names, descriptions, tags, dashboards and alerts of your saved insights, without their results. May include teammates' names. |
| Read feature flags | Which flags exist, whether they are on, when they were last used and how widely they are rolled out. May include teammates' names. |
| Read project names | Your organisations, your role in them, and the current organisation's projects. |
| Read the weekly traffic digest | A summary of recent website traffic, with top pages, sources and goals. |
| Ask for charts and totals (can look up one person) | Trends, funnels, retention, returning use, and website traffic and speed. |

Take care with the last row: **a wolf can narrow these charts to a single person, and the results can include emails.**

### "Changed, review"

If the service changes a tool after you switched it on, the tool is turned off and marked **Changed, review**. Read it again, then set it again if you still want it: **Review and allow** or **Review and ask first**. The wolf checks for changes with a tool list up to five minutes old, so a change can go unnoticed for that long.

## Ask first

The wolf does not make the call. It files a request, carries on, and is told the result in its thread. You find the request:

- in the thread that asked (the home thread if that one is closed);
- on the **Approvals** page;
- in **Needs you**.

The card shows the wolf, the service and its address, the connection, the tool, a summary and the exact arguments. For [Google](google-setup.md), inviting people and deleting events are always Ask first or Off, and changing an event with guests asks even when the tool is allowed. If two connections of a wolf have the same name, the card adds their ids. In a thread, long arguments are behind **Review**. A device that is not yours sees the connection's id instead of its name, does not see the summary or the arguments, and cannot decide.

Choose **Allow once** or **Don't allow**. With a mouse or touch, the press counts only once the button has stayed in place for a second, so a card that just moved asks you to check it and press again. An OK is good for that exact call, once. The wolf sends it when it is online. A request that is not decided and sent within 24 hours expires. After you decline, the same call is refused for an hour. A wolf can have 10 calls waiting.

A waiting request is cancelled if you replace the key or choose **Finish** on a new sign-in (even if the new key or sign-in then fails), sign out, disconnect the service, or switch the tool off or between **Allow** and **Ask first**; if the tool changes or is blocked for the pack; or if the wolf is retired or gets a new fingerprint. You cannot allow a call while the service is not connected.

If a card says **It may or may not have gone out**, check the service before doing anything else. Wolfpack never retries it.

**Ask first is a guardrail, not protection.** A wolf that runs commands can read the key or the sign-in and call the service itself, without asking.

## Block a tool for every wolf

A pack block wins over any Allow or Ask first. For Google, a block on `https://gmail.googleapis.com` blocks only the Gmail tools, and one on `https://www.googleapis.com` blocks the whole connection. There is no screen for it. Add `serviceBlocks` to `pack.yaml`, which is in the `pack` folder of the hub's data folder:

```yaml
serviceBlocks:
  - service: posthog                    # all of PostHog
  - service: https://tools.example.com  # one tool of another service
    tool: delete_item
```

For a service other than PostHog, `service` is the start of its address: `https://`, the host and any port, with nothing after it. Leave `tool` out to block the whole service. **Stop the hub, edit the file, then start the hub again**, or the hub may write over your change. If the file is invalid, wolves cannot use any service until it is fixed.

## Replace a key

Open the service and choose **Replace key**. Have the wolf online. The key travels sealed (encrypted so only that wolf can open it), and a sealed key expires after five minutes. If the wolf did not collect it in time, or the clocks of your device and the wolf's computer are more than five minutes apart, the key is refused: check the clocks and enter it again. If the new key fails its check, the old one stays in use. Tools you already switched on stay switched on with the new key.

To change the address or the header, disconnect and add the service again.

## Sign in again, or sign out

**Sign in again** makes a new sign-in for the same service. The old one stays in use until the new one works.

**Sign out** turns the service off, removes its tools and your choices, and deletes the wolf's copy of the sign-in now, or when it next comes online. The wolf also asks the service to end the access. If the service does not confirm, the screen says so: end the access on the service's own page.

Signing in again replaces the wolf's copy, but the earlier access can stay open at the service. End it there if you want it gone.

If several wolves are signed in to a service with the same account, signing one out or disconnecting it can end the access of the others too. That depends on the service. Those wolves then show **Needs sign-in**.

## Disconnect

Choose **Disconnect**. The service is turned off at once. The wolf deletes its copy of the key or sign-in now, or when it next comes online; until then the screen shows the disconnect as pending. For a sign-in, the wolf also asks the service to end the access, if the service has a way to, but the screen does not say whether it did. To be sure, end the access on the service's own page.

**The sure way to stop a key or a sign-in is to end it at the service.** Do that too.

Disconnect a wolf's services before you retire it. Retiring removes the settings from the hub, but not the key or sign-in on the wolf's computer.

## Services on your own network

If a service is on your private network, the first try stops and asks: "This service is on your own network. This wolf will be able to send requests to it." To allow it, choose **Yes, allow it** and enter the key, or start the sign-in, again.

A plain `http` address works only for such an approved private service, and then **the key or sign-in travels unencrypted**.

A service running on the same computer as the wolf cannot be used.

## Limits, in plain words

- **The key or sign-in is not protected from the wolf.** The wolf's shell (the commands it can run) can read it. So can other wolves on that computer that run as the same user, and the computer's administrator.
- **Data leaves your computer.** What the wolf writes in a call goes to the service. What the service answers goes to the AI model the wolf uses.
- **Descriptions are not proof.** What a service says about its tools, for example that one only reads, may be wrong.
- **No loops.** Loops, and anything started from them, cannot use services, even after you reply in a loop's thread. Services work in the wolf's home thread and feature threads, and their helpers. A loop can still leave notes that you, or the wolf, act on later in one of those threads.
- **A wolf stopped at the wrong moment** can use up your OK: the card says not sent, or that it may or may not have gone out.
- **Not built:** tool servers that run as a local command.
- **Hub down, no services.** The wolf asks the hub for your rules before every call.
- **Switching off** does not stop a call that is already running.
- **Sandbox wolves** cannot use services.
- **Not tested** on macOS, and the finished feature has not been tried against the real PostHog.
