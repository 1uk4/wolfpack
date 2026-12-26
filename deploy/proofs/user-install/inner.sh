#!/usr/bin/env bash
# Runs as root inside the proof container (see proof.sh). Everything wolfpack runs as the user `proof` under its systemd user manager.
set -euo pipefail
useradd -m proof; UIDN=$(id -u proof); loginctl enable-linger proof; systemctl start user@$UIDN.service
for i in $(seq 1 30); do [ -S /run/user/$UIDN/bus ] && break; sleep 1; done
[ -e /var/lib/systemd/linger/proof ] && [ -S /run/user/$UIDN/bus ] || { echo "FAIL linger"; exit 1; }
nohup node /srv/work/server.mjs >/tmp/server.log 2>&1 &
U() { runuser -u proof -- env HOME=/home/proof XDG_RUNTIME_DIR=/run/user/$UIDN DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$UIDN/bus "$@"; }
H=/home/proof; R=$H/.local/share/wolfpack; D=$H/.wolfpack; CFG=$D/workerd; STATUS=$R/update/status.json; UD=$H/.config/systemd/user
ok() { echo "PASS $*"; }
bad() { echo "FAIL $*"; U journalctl --user -u wolfpack-workerd --no-pager | grep -iE "updater|update|listening|error|start-limit|start request" | tail -25; cat $D/release-channel.json; U systemctl --user show -p Environment wolfpack-workerd.service | cut -c1-400; ls -la $R $R/versions; cat $STATUS 2>/dev/null || true; exit 1; }
field() { node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(String(s[process.argv[2]]))' $STATUS "$1"; }
waitfor() { d=$1; shift; for i in $(seq 1 150); do "$@" >/dev/null 2>&1 && return 0; sleep 2; done; bad "$d"; }
prepare() { # a clean user root, a drop-in env for the unit, a pre-made pairing so join keeps it (the loopback server answers 200 to /healthz and /v1/link)
  U systemctl --user disable --now wolfpack-workerd.service >/dev/null 2>&1 || true; rm -rf $R $D
  U mkdir -p $CFG $UD/wolfpack-workerd.service.d
  echo '{"hubUrl":"http://127.0.0.1:8099","token":"t","hostId":"proofhost"}' | U tee $CFG/hub.json >/dev/null
  echo '{"channel":"stable","mode":"auto"}' | U tee $D/release-channel.json >/dev/null
  printf '[Service]\nEnvironment=WOLFPACK_UPDATE_MANIFEST_URL=http://127.0.0.1:8099/stable.json\nEnvironment=WOLFPACK_SUBSCRIPTION_FILE=%s/release-channel.json\n' "$D" | U tee $UD/wolfpack-workerd.service.d/proof.conf >/dev/null
  cp /srv/work/srv/manifest-0.9.1.json /srv/work/srv/stable.json; }
status_state() { field state; }

echo "== 1. an old plain install converts at the first workerd start"
prepare; U mkdir -p $R; U tar -xzf /srv/work/srv/bundle-0.9.1.tar.gz -C $R   # a plain $R/wolfpack directory, as older installers left it
[ -d $R/wolfpack ] && [ ! -L $R/wolfpack ] || bad "setup: not plain"
U $R/wolfpack/bin/wolfpack join http://127.0.0.1:8099 --code x --port 7777
waitfor "plain install converted" test -L $R/wolfpack
[ "$(readlink $R/wolfpack)" = versions/0.9.1 ] && [ -f $R/versions/0.9.1/.verified ] && ok "plain dir -> versions/0.9.1 + symlink + .verified" || bad "conversion"
grep -q "$R/wolfpack/workerd.mjs" $UD/wolfpack-workerd.service && ok "unit runs through the symlink" || bad "unit path"

echo "== 2. a fresh installer run lays out the contract before anything starts"
prepare
U sh /srv/work/install.sh --no-join --bundle-file /srv/work/srv/bundle-0.9.1.tar.gz --bundle-sha256 "$(cut -d' ' -f1 /srv/work/srv/bundle-0.9.1.tar.gz.sha256)" >/dev/null
[ "$(readlink $R/wolfpack)" = versions/0.9.1 ] && [ -f $R/versions/0.9.1/.verified ] && ok "installer: versions/0.9.1 + symlink + .verified" || bad "installer layout"
U $H/.local/bin/wolfpack join http://127.0.0.1:8099 --code x --port 7777
waitfor "workerd active" U systemctl --user is-active wolfpack-workerd.service; ok "workerd active on A"

echo "== 3. update A -> B (the auto tick runs update.run 60 s after start)"
cp /srv/work/srv/manifest-0.9.2.json /srv/work/srv/stable.json
U systemctl --user restart wolfpack-workerd.service
waitfor "update to B (link switched)" bash -c "[ \"\$(readlink $R/wolfpack)\" = versions/0.9.2 ]"
waitfor "update to B settled, not rolled back" bash -c "node -e 'const s=JSON.parse(require(\"fs\").readFileSync(\"$STATUS\",\"utf8\"));process.exit(!s.rolledBack&&!s.error&&[\"healthy\",\"idle\"].includes(s.state)?0:1)'"
[ "$(readlink $R/wolfpack)" = versions/0.9.2 ] && [ "$(readlink $R/previous)" = versions/0.9.1 ] && ok "B current, previous=A, state healthy (or idle after healthy), not rolled back" || bad "B layout"
waitfor "service active on B" U systemctl --user is-active wolfpack-workerd.service; ok "service active on B"

echo "== 4. a broken bundle C rolls back to B"
cp /srv/work/srv/manifest-0.9.3.json /srv/work/srv/stable.json
U systemctl --user restart wolfpack-workerd.service
waitfor "rolled back" bash -c "node -e 'process.exit(JSON.parse(require(\"fs\").readFileSync(\"$STATUS\",\"utf8\")).rolledBack===true?0:1)'"
[ "$(readlink $R/wolfpack)" = versions/0.9.2 ] && ok "rolledBack=true, B current again" || bad "rollback layout"
waitfor "service active after rollback" U systemctl --user is-active wolfpack-workerd.service; ok "service active"
echo "== 5. rerunning the installer over the existing layout keeps the service up"
pid=$(U systemctl --user show -p MainPID --value wolfpack-workerd.service)
cur=$(readlink $R/wolfpack)
cp /srv/work/srv/manifest-0.9.2.json /srv/work/srv/stable.json
U sh /srv/work/install.sh --no-join --bundle-file /srv/work/srv/bundle-0.9.2.tar.gz --bundle-sha256 "$(cut -d' ' -f1 /srv/work/srv/bundle-0.9.2.tar.gz.sha256)" >/dev/null
[ "$(readlink $R/wolfpack)" = "$cur" ] && [ "$(U systemctl --user show -p MainPID --value wolfpack-workerd.service)" = "$pid" ] && U systemctl --user is-active wolfpack-workerd.service >/dev/null && ok "same-version rerun: link and service untouched" || bad "rerun"
echo "USER-INSTALL PROOF OK"
