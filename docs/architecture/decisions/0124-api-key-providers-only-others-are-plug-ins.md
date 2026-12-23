# 0124. API-key providers only; any other provider is a plug-in

Date: 2026-12-23. Status: Accepted (work-wolfpack-hvrOY4K, feature work-wolfpack-zslEAaA).

Supersedes [0122](0122-upstream-first-dependencies.md) where it names a subscription bridge as the first application, and [0123](0123-durable-bridge-spike-findings.md) as the basis for a built-in subscription transport. Everything else in both stands.

## Context

Wolfpack grew built-in providers that sign in with a user's own login instead of an API key. Each one pulls an extra SDK, a binary in the release, a transport mode in the model tables, a CLI flag and doctor check, and docs. The launch is API keys only, and a plug-in hook for providers now exists in `packages/engine/src/plugins/`.

## Decision

1. Wolfpack ships API-key providers only. The quickstart, `wolfpack up`, `wolfpack doctor` and the Keys grid assume an API key.
2. Any other provider is an external plug-in, installed through the provider plug-in hook and kept outside this repository. The plug-in guide is `packages/engine/src/providers/README.md`.
3. The built-in login-based provider code is removed in a follow-up, once the hosts that still run it have moved to plug-ins.

## Consequences

- Until the follow-up, the built-in login-based provider code is unchanged and hosts behave as before. `wolfpack up --subscription` and the doctor login check are gone now; the parser rejects the flag and points to the plug-in guide. `up` rewrites `models.json` on every start, so a local wolf that was on `--subscription` switches to the API transport on its next `up` and needs an API key. The Keys grid shows "via plug-in" for a machine whose wolves use a plug-in provider.
- The follow-up removes the remaining built-in adapters, the SDK dependency and binary, the desktop stubs, the legacy provider mapping (the old name-to-provider table that routes a model to a built-in login-based provider) and the transport defaults.
- This record makes no claim about any provider's terms of use.
