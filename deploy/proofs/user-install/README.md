# User-install update proof

`proof.sh` proves a Linux user install (installer + `wolfpack join`, systemd --user) updates through the one bundle updater (work-wolfpack-7jeDQ9o).
It runs real systemd with a user manager and linger in a throw-away privileged docker container, serving bundles and manifests on loopback through
`WOLFPACK_UPDATE_MANIFEST_URL` (accepted only for loopback or https://github.com). Needs docker and built packages. Prints `USER-INSTALL PROOF OK`.

Steps it checks: (1) a plain old install converts to `versions/<v>` + symlink at the first workerd start; (2) a fresh installer run lays out the
layout before anything starts, and the join unit runs through `<root>/wolfpack/`; (3) A to B: state `healthy`, `previous` is A, service active;
(4) a broken bundle C: `rolledBack`, B current, service active. The update is triggered by auto mode (the first scheduler tick, 60 s after
start); the proof's pairing is a loopback stand-in that answers 200, so no hub is involved.
