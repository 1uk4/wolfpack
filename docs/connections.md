# Connect a wolf to an outside service

You can let a wolf use an online service, such as PostHog, by giving it a key for that service. You choose which of the service's tools (the single things it can do, like "list dashboards") the wolf may use.

How it works inside: [architecture/connections.md](architecture/connections.md).

## Before you start

- Make a **read-only or limited key** at the service. The service's help pages say how. A limited key is the best protection you have: the wolf can never do more than the key can.
- The wolf should be online, and must have been online at least once since it was updated.

## Add a service

Open the wolf's page in the console, choose **Connections**, then **Add service**.

- **PostHog:** choose PostHog, paste the key, choose **Connect**.
- **Anything else:** choose **Other service**, enter its web address, choose **With a key**, paste the key, choose **Connect**. The service must speak MCP (a common way for services to offer tools to AI) over the web. The key is sent as `Authorization: Bearer <key>`. If the service wants another header, set its name under **Advanced**.

The wolf checks the key by asking the service for its list of tools. **Everything starts off.**

The first time you open a wolf's **Connections** in a browser, that browser remembers the wolf's fingerprint (a short code for the key it seals to), even if you save no key. If the fingerprint changes, the console stops and asks you. Accept it only if you know why, for example because you reinstalled the wolf.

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

The card shows the wolf, the service and its address, the tool, a short summary and the exact arguments. In a thread, long arguments are behind **Review**. A device that is not yours sees neither the summary nor the arguments, and cannot decide.

Choose **Allow once** or **Don't allow**. An OK is good for that exact call, once. The wolf sends it when it is online. A request that is not decided and sent within 24 hours expires. After you decline, the same call is refused for an hour. A wolf can have 10 calls waiting.

A waiting request is cancelled if you replace the key (even if the new one fails), disconnect the service, or switch the tool off or between **Allow** and **Ask first**; if the tool changes or is blocked for the pack; or if the wolf is retired or gets a new fingerprint. You cannot allow a call while the service is not connected.

If a card says **It may or may not have gone out**, check the service before doing anything else. Wolfpack never retries it.

**Ask first is a guardrail, not protection.** A wolf that runs commands can read the key and call the service itself, without asking.

## Block a tool for every wolf

A pack block wins over any Allow or Ask first. There is no screen for it. Add `serviceBlocks` to `pack.yaml`, which is in the `pack` folder of the hub's data folder:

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

## Disconnect

Choose **Disconnect**. The service is turned off at once. The wolf deletes its copy of the key now, or when it next comes online; until then the screen shows the disconnect as pending.

**The sure way to stop a key is to revoke it at the service.** Do that too.

Disconnect a wolf's services before you retire it. Retiring removes the settings from the hub, but not the key file on the wolf's computer.

## Services on your own network

If a service is on your private network, the first try stops and asks: "This service is on your own network. This wolf will be able to send requests to it." To allow it, choose **Yes, allow it** and enter the key again.

A plain `http` address works only for such an approved private service, and then **the key travels unencrypted**.

A service running on the same computer as the wolf cannot be used.

## Limits, in plain words

- **The key is not protected from the wolf.** The wolf's shell (the commands it can run) can read the key. So can other wolves on that computer that run as the same user, and the computer's administrator.
- **Data leaves your computer.** What the wolf writes in a call goes to the service. What the service answers goes to the AI model the wolf uses.
- **Descriptions are not proof.** What a service says about its tools, for example that one only reads, may be wrong.
- **No loops.** Loops, and anything started from them, cannot use services, even after you reply in a loop's thread. Services work in the wolf's home thread and feature threads, and their helpers. A loop can still leave notes that you, or the wolf, act on later in one of those threads.
- **A wolf stopped at the wrong moment** can use up your OK: the card says not sent, or that it may or may not have gone out.
- **Not built:** signing in through the browser, and tool servers that run as a local command.
- **Hub down, no services.** The wolf asks the hub for your rules before every call.
- **Switching off** does not stop a call that is already running.
- **Sandbox wolves** cannot use services.
- **Not tested** on macOS, and the finished feature has not been tried against the real PostHog.
