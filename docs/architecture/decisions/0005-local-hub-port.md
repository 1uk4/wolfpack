# 0005. The `local` profile uses loopback port 3142

Status: accepted (F3-5, `work-wolfpack-EXIxuBq`; owner decision 2026-12-02). Deviates from 07-cli.md section 2, which names port 7420. 07 is frozen; this record wins.

## Context

07 section 2 gives the implicit `local` profile a hub on `127.0.0.1:7420`. The hub (`hubd`) already listens on 3142 by default (its `--port` default), and every local script and doc says 3142. Nothing runs on 7420.

## Decision

- The implicit `local` profile is `http://127.0.0.1:3142`. A `local` entry in `~/.wolfpack/cli.yaml` overrides it.
- Profile resolution: `--hub`, then `--profile`, then `default` in `cli.yaml`, then `local`.
- `cli.yaml` starts fresh. The old `~/.wolfpack/config.yaml` is not read or migrated by the profile code.

## Consequences

- No hub or doc has to move to a new port.
- Anything quoting 7420 from the frozen design is wrong.
