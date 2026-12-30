# What Wolfpack stores and sends

Wolfpack runs on your machine. It has no telemetry, analytics or crash reporting: no code in the repo sends usage data, error reports or crash dumps to the project or to a third party. This page lists what does leave your machine, what stays in local files, and what the hub holds.

## Sent by default

These are plain requests to GitHub. They carry no user content and no keys.

- **Update manifests.** The pack checks `stable.json` or `main.json` (release assets of the project's GitHub repository) to see whether a newer version exists. The repository is the `RELEASE_REPO` constant in `packages/client/src/runtime/updates.ts`; `WOLFPACK_UPDATE_REPO` overrides it.
- **Release notes.** The hub fetches the body of a release from the GitHub API when the console asks for it (`packages/hubd/src/services/updates/release-notes.ts`). It sends only the tag. Results are cached in memory. There is no setting to turn this off; it only runs when the console asks for the notes.
- **Desktop app updates.** The Mac app uses electron-updater against GitHub release feeds (`apps/desktop/electron-builder.yml`, `apps/desktop/electron/update-channel.cjs`) and downloads updates automatically.

## Sent only when you configure it

- **Model providers.** Prompts, the conversation, tool results and files a wolf reads are sent to the provider you add a key for (for example Anthropic). Without a key, nothing is sent.
- **Outside services.** What a wolf writes in a call, and the key, go to a service you connect ([connections.md](connections.md)). Its answers go to the model provider. If you sign in instead of using a key, the wolf also registers at the service's sign-in server and exchanges the sign-in code and tokens with it. For a tool set to Ask first, the hub also stores the call's arguments.
- **Telegram.** The knowledge base curator sends its alerts through Telegram if you set `TELEGRAM_BOT_TOKEN` and a chat id for it. Otherwise nothing is sent.

## Stored on your machine

| File | Holds | User content? | Keys |
| --- | --- | --- | --- |
| Usage ledger | Token counts, model and cost per turn | No message text | Not stored |
| Wolfd child ledgers (`<den>/wolfd/ledgers/*.jsonl`) | Each subagent's run record | Yes: prompts and results | **Not scanned** |
| Subagent store | Subagent records and the text of their deliveries | Yes | **Not scanned** |
| Memory observations (`.memory/pool/observations.jsonl`) | Notes a wolf writes about your conversations | Yes, by design | Scanned and redacted before saving |
| KB revisions (`changes.jsonl`) | History of knowledge base edits | Yes: entry text | Scanned on entry (see below) |
| Worker supervisor child logs | Output of wolf processes | Possibly (errors, stack traces) | Not scanned |
| Desktop `main.log` | App start-up, update and config messages | Config file names and error messages | Not scanned; the app does not log keys on purpose |
| wolfd and hubd logs | Start-up, request and error lines | Error messages | Not scanned |

Redaction in the places that have it:

- Memory events carry only one short line of text, passed through the shared secret scan (`packages/wolfd/src/memory/events.ts`).
- Knowledge base text is scanned for private keys, API keys, bot tokens, bearer tokens and `user:password@` URLs before it is stored; matches become `[REDACTED:<kind>]` (`packages/kb-core/src/secrets.ts`).
- Curator errors shown in the console are cut to one line, absolute paths are shortened and secrets are redacted (`packages/hubd/src/services/kb/kb-activity.ts`).
- Rebuild jobs redact the keys they were given from their own output.
- Provider diagnostics when a turn limit is hit list block types and tool names, not message text (`packages/engine/src/providers/max-turns.ts`).

API keys you enter are kept in the pack's key store, not in the ledgers. Do not paste a key into a chat: what you type is user content and lands in the files marked "Not scanned" above.

## What the hub stores, and who can read it

The hub holds the pack's shared state: work items and their logs, the knowledge base and its history, wolf and machine records, and the activity feed. On the Mac app it is a local process on your machine. On a self-hosted host it is stored on that host.

Access needs a hub token. A paired browser or machine gets its own scoped token, and a wolf only reaches the domains it is allowed. Anyone with the host account or a full-scope token can read everything the hub holds. Nothing in the hub is sent to the project.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
