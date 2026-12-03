# 0064. The hub serves the console's static export at `/`

Status: accepted (work-wolfpack-IvDfbB6, feature F16 task 9). Design: 13-console.md §2.

## Decision

1. **Off unless configured.** hubd env `HUBD_STATIC_DIR` (option `staticDir`) names the export directory. Unset: nothing is hosted and `/` stays a 401 as before. A directory with no `index.html` refuses to start.
2. **Public exemption (scope-policy.ts `isStaticPublicPath`).** A GET or HEAD that no protocol route owns and that is not `/v1` or under `/v1/` is served with no token. Every protocol route (including `/healthz`, `/pair`, `/v1/install`), every `/v1` path (known or unknown) and the work proxy keep their own rules. The relay handles only `/v1/wolves/...` paths, so it is not shadowed. The static host runs after the route match and before authentication.
3. **Serving rules.** Files by path with a content-type table (unknown extension: `application/octet-stream`); a directory serves its `index.html`, never a listing; any extension-less path with no file falls back to the root `index.html` (hash routes need no server routing; the fallback keeps reloads and deep links working); a missing path with an extension is 404. A decoded `..`, backslash, NUL, bad percent-encoding or a symlink resolving outside the root is 404.
4. **Headers** on every static response: `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`. They replace the Next config's headers, which go away with the console server (F17). `index.html` is `no-cache`; other files `public, max-age=300`.
5. Linux: only `node:path` joins and `path.sep` checks; no platform APIs.

## Not done

CSP beyond framing (script and style sources) is not set: the export's inline needs are unknown until task 6 lands. Compression and range requests are not offered.
