# User-install update proof (NOT RUN in CI; needs docker or a real Linux box with a systemd user manager)

Proves a Linux user install (curl installer + `wolfpack join`, systemd --user) updates through the one bundle updater (work-wolfpack-7jeDQ9o).

Steps, as a normal user inside a systemd container (or on a real box):

1. Build two bundles (`node scripts/install/build-install-bundle.mjs`) with versions A < B, and a broken third bundle C (workerd.mjs that exits 1) with a version above B. Serve them with their manifest from a loopback HTTP server.
2. Install A from the local file: `sh install.sh --hub <hub> --code <code> --bundle-file A.tar.gz --bundle-sha256 <sha>`.
   Check: `readlink ~/.local/share/wolfpack/wolfpack` is `versions/A`, `versions/A/.verified` exists, the unit's ExecStart uses `~/.local/share/wolfpack/wolfpack/workerd.mjs`, `loginctl show-user $USER -p Linger` is `yes`.
3. Send `update.run` (console Update now, or `wolfpack machine update`) with the manifest pointing at B. Check: the symlink is `versions/B`, `previous` is `versions/A`, `<root>/update/status.json` state is `healthy`, `systemctl --user is-active wolfpack-workerd` is active, workerd reports version B.
4. Point the manifest at C and run `update.run`. Check: status.json shows `rolledBack: true`, the symlink is back at B, the service is active.

Gap: the updater has no manifest/bundle URL override for tests yet (it reads the hub's channel manifest), so steps 3-4 need either a hub on loopback serving the test manifest or that override added first. This is why no automated script is checked in.
