# 0092: speech-to-text tokens are minted by the hub, and the browser never holds the key

Status: accepted (work-wolfpack-hFF3UeH, F17b task 11)

## Context

Dictation streams microphone audio to Deepgram from the browser. The static console has no server of its own, so the vendor key can't sit behind a console route as before. Putting the key in the browser is not acceptable.

## Decision

- **A hub route mints the token.** `POST /v1/stt/token` asks Deepgram for a short-lived access token and returns `{ token }`.
- **Key source:**
  - the key comes from the machine key file (the Pack's Keys, `WOLFPACK_KEY_FILE`) or the hub's environment;
  - the read is async and briefly cached, and only a found key is cached;
  - the vendor call has a timeout;
  - concurrent calls share one mint, so nothing heavy runs on hubd's event loop.
- **Refusals:** with no key the route refuses with the typed `not_configured`, and the console hides the mic. A vendor failure is `engine_error`, and the console shows it in plain words.
- **The console engine** opens Deepgram's streaming socket (nova-3, 16 kHz linear16) with the token as a bearer subprotocol. It warms a token ahead of need so dictation starts quickly.

## Consequences

- The Deepgram key stays on the hub's machine. A leaked token expires quickly.
- Dictation needs a reachable hub and a configured key. Without them the mic is simply absent.
- A live microphone can't be tested in CI. It is a manual check on desktop and phone.
