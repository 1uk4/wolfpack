# 0064. The hub serves the console's static export at `/`

Status: accepted (work-wolfpack-IvDfbB6, feature F16 task 9). Design: 13-console.md §2.

## Decision

1. **Off unless configured.** hubd env `HUBD_STATIC_DIR` (option `staticDir`) names the export directory. Unset: nothing is hosted and `/` stays a 401 as before. A directory with no `index.html` refuses to start.
2. **Public exemption (scope-policy.ts `isStaticPublicPath`).** A GET or HEAD that no protocol route owns and that is not `/v1` or under `/v1/` is served with no token. Every protocol route (including `/healthz`, `/pair`, `/v1/install`), every `/v1` path (known or unknown) and the work proxy keep their own rules. The relay handles only `/v1/wolves/...` paths, so it is not shadowed. The static host runs after the route match and before authentication.
3. **Serving rules.** Files by path with a content-type table (unknown extension: `application/octet-stream`); a directory serves its `index.html`, never a listing; an extension-less path with no file falls back to the root `index.html` only when the request is a navigation (`Accept` includes `text/html`); any other miss (scripts, `fetch`, `/direct/...`, `/healthz2`) is 404 (hash routes need no server routing; the fallback keeps reloads and deep links working); a missing path with an extension is 404. A request that does not send `Accept: text/html` (a bare `curl`, `Accept: */*`) for an unknown extension-less path gets 404 by design: only a browser navigation is a deep link, and answering other clients with the shell would hide missing files. A decoded `..`, backslash, NUL, bad percent-encoding or a symlink resolving outside the root is 404.
4. **Headers** on every static response: `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`. They replace the Next config's headers, which go away with the console server (F17). `.html` files, `/sw.js`, `/sw-rules.js` and `/manifest.webmanifest` (matched on the resolved file path relative to the root, so `//sw.js` and `/./sw.js` count) are `no-cache` (a service worker update must not lag); other files `public, max-age=300`.
5. Linux: only `node:path` joins and `path.sep` checks; no platform APIs.

## Not done

No `script-src`: Next's static export uses inline scripts, so a source list without hashes would break it. Residual risk: the console keeps the hub token and the signed wpt1 token in localStorage (`packages/client/src/browser.ts`), so an XSS could read them. Mitigations now: same-origin static files only, no third-party scripts, `nosniff`, framing blocked, and `object-src`/`base-uri`/`form-action` locked. Follow-up for F17: `script-src` with build-time hashes. Compression and range requests are not offered.
