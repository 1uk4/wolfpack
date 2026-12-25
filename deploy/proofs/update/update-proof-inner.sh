#!/usr/bin/env bash
# Runs INSIDE the container (see update-proof.sh).
set -uo pipefail
ok() { echo "ok: $*"; }
bad() { echo "FAIL: $*"; journalctl -u 'wolfpack-update@*' --no-pager | tail -25; exit 1; }
U=/opt/deploy/update
ST=/opt/wolfpack/update/status.json
jq_() { node -e 'try{const s=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(s[process.argv[2]]??"")}catch{console.log("none")}' $ST "$1"; }
wait_state() { for _ in $(seq 1 ${2:-300}); do [ "$(jq_ state)" = "$1" ] && return 0; sleep 1; done; return 1; }
ver() { basename "$(readlink /opt/wolfpack/wolfpack)"; }
as_wd() { su -s /bin/sh workerd-wolves -c "$1"; }
all_active() { for s in hubd wolfd@alpha workerd-wolves; do systemctl is-active --quiet $s || return 1; done; }
REQ='printf "{\"channel\":\"main\",\"force\":true,\"clearFailed\":true}\n" > /var/lib/workerd-wolves/update-request.json && systemctl --no-ask-password --no-block start wolfpack-update@run.service'
start_run() { as_wd "$REQ" || bad "polkit start run"; sleep 2; }
# a small release server; the manifest file is swapped between steps
mkdir -p /srv/www
cp /srv/proof/* /srv/www/
manifest() { sha=$(sha256sum /srv/www/$1.tar.gz | cut -d' ' -f1); echo "{\"bundle\":{\"version\":\"$1\",\"url\":\"http://127.0.0.1:8099/$1.tar.gz\",\"sha256\":\"$sha\"}}" > /srv/www/manifest.json; }
( cd /srv/www && node -e 'const h=require("http"),fs=require("fs");h.createServer((q,r)=>{try{r.end(fs.readFileSync("/srv/www"+q.url))}catch{r.statusCode=404;r.end()}}).listen(8099,"127.0.0.1")' >/dev/null 2>&1 </dev/null & )
sleep 1
# a host like the production server: users, env files, one wolf, hub.json, and the OLD units
useradd -r -s /usr/sbin/nologin hubd
useradd -r -s /usr/sbin/nologin workerd-wolves
useradd -m wolf-alpha
usermod -aG wolf-alpha workerd-wolves
mkdir -p /etc/wolfpack/wolves/alpha /var/lib/workerd-wolves
chown workerd-wolves /var/lib/workerd-wolves
echo '{}' > /var/lib/workerd-wolves/hub.json
printf 'HUBD_HOST=127.0.0.1\nHUBD_PORT=3150\nHUBD_DATA_DIR=/var/lib/hubd\n' > /etc/wolfpack/hubd.env
printf 'WORKERD_PORT=7143\n' > /etc/wolfpack/workerd-wolves.env
chmod 600 /etc/wolfpack/hubd.env /etc/wolfpack/workerd-wolves.env
echo "name: alpha" > /etc/wolfpack/wolves/alpha/wolf.yaml
printf "name: alpha\nextensions: [memory]\n" > /home/wolf-alpha/wolf.yaml
chown wolf-alpha: /home/wolf-alpha/wolf.yaml
: > /home/wolf-alpha/.env
chmod 600 /home/wolf-alpha/.env
chown wolf-alpha: /home/wolf-alpha/.env
ln -sf /usr/local/bin/node /usr/bin/node
sed 's#@NODE@#/usr/bin/node#' /opt/deploy/hubd/hubd.service > /etc/systemd/system/hubd.service
cp /opt/deploy/proofs/wolves/wolfd@.service /opt/deploy/proofs/wolves/workerd-wolves.service /etc/systemd/system/
echo 'WOLFPACK_UPDATE_MANIFEST_URL=http://127.0.0.1:8099/manifest.json' > /etc/wolfpack/update.env
chmod 600 /etc/wolfpack/update.env

echo "--- install: verified bundle, seeded first version, a bad sha refused"
bash $U/setup.sh install --bundle-file /srv/www/1.0.0.tar.gz --sha256 "$(printf '0%.0s' $(seq 64))" >/dev/null 2>&1 && bad "install accepted a wrong sha256"
[ ! -e /opt/wolfpack/update/core.mjs ] || bad "core.mjs written after a refused bundle"
bash $U/setup.sh install --bundle-file /srv/www/1.0.0.tar.gz --sha256 "$(sha256sum /srv/www/1.0.0.tar.gz | cut -d' ' -f1)" > /tmp/inst.log 2>&1 || { cat /tmp/inst.log; bad "setup.sh install"; }
case "$(stat -c "%U:%G %a" /var/lib/wolfpack-subscription)" in "root:root 775"|"root:workerd-wolves 775") ;; *) bad "install left the subscription dir wrong" ;; esac
[ "$(ver)" = 1.0.0 ] && [ -f /opt/wolfpack/versions/1.0.0/.verified ] && ok "installed; 1.0.0 seeded and verified; a wrong sha256 refused with nothing written"
for u in hubd wolfd workerd; do bash $U/setup.sh unit $u >/dev/null || bad "unit $u"; done
[ -f /opt/wolfpack/update/cutover-complete ] || bad "no cutover-complete marker"
systemctl daemon-reload
systemctl start hubd wolfd@alpha workerd-wolves
sleep 5
all_active || bad "units did not start on the bundle path"
ok "all three units run the bundle path, cutover-complete written, services active"

echo "--- polkit: workerd-wolves may start run and rollback only"
as_wd 'systemctl --no-ask-password --no-block start wolfpack-update@evil.service' > /dev/null 2>&1 && bad "polkit allowed wolfpack-update@evil"
as_wd 'systemctl --no-ask-password stop wolfpack-update@run.service' > /dev/null 2>&1 && bad "polkit allowed stop"
ok "polkit refuses other instances and stop"

echo "--- dry run: unpacked, not switched, nothing restarted (the machine follows main: a plain run must take main, not the stable default)"
echo '{"channel":"main","mode":"button"}' > /var/lib/wolfpack-subscription/subscription.json
manifest 2.0.0
iid=$(systemctl show -p InvocationID --value hubd)
bash $U/setup.sh dry-run-update > /tmp/dry.log 2>&1 || { cat /tmp/dry.log; bad "dry run"; }
grep -q "channel main (subscription file)" /tmp/dry.log || { cat /tmp/dry.log; bad "dry run did not take the machine's main channel"; }
{ [ "$(ver)" = 1.0.0 ] && [ -d /opt/wolfpack/versions/2.0.0 ] && [ "$(systemctl show -p InvocationID --value hubd)" = "$iid" ]; } && ok "dry run unpacked 2.0.0, link still 1.0.0, hubd not restarted" || bad "dry run changed something"

echo "--- update to the second bundle"
start_run
wait_state healthy || bad "2.0.0 not healthy: $(jq_ state)"
[ "$(ver)" = 2.0.0 ] || bad "link is $(ver)"
all_active || bad "a unit is inactive"
D=/home/wolf-alpha/den/extensions
grep -q "memory 2.0.0" $D/wolfpack-memory/index.js && [ "$(cat $D/.release-stamp)" = "2.0.0 h200" ] || bad "launch.sh did not refresh the den extension to 2.0.0 (stamp: $(cat $D/.release-stamp 2>&1))"
ok "wolfd's launch.sh refreshed the den memory extension and .release-stamp from the 2.0.0 bundle"
[ ! -e /var/lib/workerd-wolves/update-request.json ] || bad "the request file was not consumed"
ok "2.0.0 healthy, all units active, the request file consumed"

echo "--- forced rollback: 3.0.0 has a hubd that exits at start"
manifest 3.0.0
start_run
wait_state rolled-back || bad "expected rolled-back, got $(jq_ state)"
[ "$(ver)" = 2.0.0 ] || bad "link is $(ver)"
all_active || bad "a unit is inactive after the rollback"
ok "rolled back to 2.0.0, every service healthy (errorCode $(jq_ errorCode))"

echo "--- rollback-unhealthy: the previous version is broken too"
cp /opt/wolfpack/versions/2.0.0/hubd/hubd.mjs /tmp/hubd-2.0.0.mjs
echo 'process.exit(1)' > /opt/wolfpack/versions/2.0.0/hubd/hubd.mjs
start_run
wait_state failed 400 || bad "expected failed, got $(jq_ state)"
[ "$(jq_ errorCode)" = rollback-unhealthy ] && ok "failed with rollback-unhealthy" || bad "errorCode $(jq_ errorCode)"
cp /tmp/hubd-2.0.0.mjs /opt/wolfpack/versions/2.0.0/hubd/hubd.mjs
systemctl reset-failed 'hubd' 2>/dev/null; systemctl restart hubd wolfd@alpha workerd-wolves; sleep 6
all_active && ok "recovery (restore the file, restart hubd, wolfd@*, workerd-wolves) brings every service back" || bad "recovery failed"

echo "--- a second start while one runs is refused (lock)"
manifest 2.0.0
exec 9>/opt/wolfpack/update/oneshot.lock
flock -n 9 || bad "could not take the lock"
as_wd "$REQ"; sleep 3
[ "$(systemctl show -p Result --value wolfpack-update@run.service)" != success ] && ok "the oneshot refused while the lock was held (exit $(systemctl show -p ExecMainStatus --value wolfpack-update@run.service))" || bad "the oneshot ran while the lock was held"
exec 9>&-
echo "UPDATE PROOF OK"
