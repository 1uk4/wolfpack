# CLI architecture (stub)

Status: stub, written in F3-1 (`work-wolfpack-3MbaO2l`, feature `work-wolfpack-ttXm1c6`). Completed as-built in F3-14.

The CLI is a thin client of the `/v1` API through the SDK ([sdk.md](sdk.md)). Until F3-14 the design is the source of truth:

- [07-cli.md](../design/restructure/07-cli.md): grammar, global flags, exit codes, command tree, local-command verdicts, workspace commands, tokens, plugins, migration. Frozen.
- [03-pack.md](../design/restructure/03-pack.md) section 4: pack, machine channel and the per-host agent kept behind SDK methods until F12.
- [verify/07.md](../design/restructure/verify/07.md): what the code does today, against each claim in 07.

## Decision records

- [0003](decisions/0003-hub-maintenance-routes.md): names of the folded `hubd` verbs, the hub maintenance routes and the workspace doctor route.
- [0004](decisions/0004-token-order.md): token lookup order (a deviation from 07 section 6).
- [0005](decisions/0005-local-hub-port.md): the implicit `local` profile is loopback port 3142, not 7420.
- [0006](decisions/0006-devtools-package.md): build tooling lives in the private devtools package; the F3-11 run-trust gate has no hub card yet.

Numbering: 0001 is the SDK shim; 0002 is reserved by an open F4 PR.
