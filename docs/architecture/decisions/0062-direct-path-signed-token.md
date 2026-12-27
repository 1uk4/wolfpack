# 0062. Console direct path: the hub-signed token replaces the 24-hour bearer window

Status: accepted (work-wolfpack-vvWjnM5, feature F16 task 8). Builds on 0034. Not a duplicate of [0034](0034-direct-path-signed-tokens.md): that record is the workerd verifier and scopes, this one is the console and SDK holding the token. Neither supersedes the other (see 0108).

## Decision

1. The console no longer decides who may use the direct path from a 24-hour "the hub accepted this bearer recently" window (the session witness, `WOLFPACK_DIRECT_SESSION_TTL_H`). That window is removed. workerd verifies a hub-signed `wpt1.` token itself (0034), so the lifetime in the token is the only time limit.
2. Offline access therefore needs the hub-signed token. The hub returns it as `signedToken` from `POST /v1/pair`, next to the ordinary `token`. The console keeps it:
   - **New console (SDK browser entry):** the token store keeps it next to the hub token (`getSigned`/`setSigned`; `clear()` drops both). `createBrowserClient({ mode })` sends the signed token when the detected mode is `direct`, to `<workerd origin>/direct`; pairing always goes to the hub. A 401 clears both tokens and signals re-pair.
   - **Old console (until F18):** `/api/pair` keeps `signedToken` in an httpOnly cookie (`wolfpack_hub_signed`, `__Host-` prefixed and Secure on https; Path=/, SameSite=Lax, 30 days, the attributes of the existing token mirror cookie) and strips it from the body, so page scripts never hold it. The direct fallback still requires the request's Authorization bearer (the cookie alone never authenticates; a cross-site request carries no header) and forwards the cookie's signed token to workerd as the bearer.
3. **Existing pairings must re-pair once.** A browser paired before this change has no signed token. On the old console's direct path it gets a 401 saying "re-pair to use offline", and workerd is not contacted. Online use is unaffected.
4. `getKbEntry` and `getKbGraph` join the old console's direct-path allowlist (workerd serves the KB mirror, 0034 §6).
5. Revocation lag offline is the token lifetime (0034 §3). The console adds no window of its own.

## Not done here

The local direct token (`X-Wolfpack-Direct-Token`) is still read by the pack-health probe; the console no longer sends it for calls. The old console's direct-path code goes away with `src/server` in F17/F18.
