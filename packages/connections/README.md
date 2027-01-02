# @wolfpack/connections

A wolf's connections to outside services: the key and sign-in store, sync with the hub, the calls to a service and the owner's OK for them. The host passes the hub, the rules, the sealing functions and the network in; the package keeps its files in the folder the host names, and the host keeps that folder on the computer. See [connections](../../docs/architecture/connections.md).

## Entry points

`.` (`src/index.ts`) only:

- `createConnections(options)`: applies the hub's changes, keeps rules and statuses, and gives access to a connected service. `ConnectionsOptions`, `ServiceAccess`, `ConnectionGone`, `blocksFor`.
- `systemServices`: the options that use the real network.
- `createToolAsks(…)`: files a call that needs the owner's OK and runs it once after a yes. `ToolAskContext`, `ToolAskPort`, `ToolAskRefused`.
- `ConnectionsFolder`, `RuleSource`, `ConnectionsHub`, `ToolAsksHub`, `SealPort`, `OAuthPort`: what a host implements. `readRules` refuses missing or corrupt rules.
- `createSignInStore`, `createToolAskLedger`: where sign-ins and waiting calls are kept; a host passes its own or these. `createToolAsks` also takes `authorize`, without which no call runs.
- `StoreError`, `writeAtomic`: for a host's `ConnectionsFolder`.
- `createDenStore`, `googleService`: used by the host's tests.
- `outside`, `oneLine`: quoting a service's text.

## Imports

`@wolfpack/gateway`, `@wolfpack/protocol` and `@wolfpack/client`. Not a daemon, the engine or the console (lint rule `connections-standalone`).

## Tests

`wolfpack run test -- run packages/connections/src/<file>.test.ts`. Most behaviour is tested through the host, in `packages/wolfd/src/wolfd/connections/`.

wolfd's tests load this package from its build: after a change here, build it first, then run wolfd's connection tests by name (`related` may not pick them up).
