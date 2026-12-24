#!/usr/bin/env bash
# Runs INSIDE the container (see update-proof.sh).
set -uo pipefail
ok() { echo "ok: $*"; }
bad() { echo "FAIL: $*"; journalctl -u 'wolfpack-update@*' --no-pager | tail -15; exit 1; }
U=/opt/deploy/update
ST=/opt/wolfpack/update/status.json
state() { node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).state)}catch{console.log("none")}' $ST; }
wait_state() { for _ in $(seq 1 90); do [ "$(state)" = "$1" ] && return 0; sleep 1; done; return 1; }
ver() { basename "$(readlink /opt/wolfpack/wolfpack)"; }
as_wd() { su -s /bin/sh workerd-wolves -c "$1"; }
REQ='printf "{\"channel\":\"stable\",\"force\":true,\"clearFailed\":false}\n" > /var/lib/workerd-wolves/update-request.json && systemctl --no-ask-password --no-block start wolfpack-update@run.service'
# a small release server; the manifest file is swapped between steps
mkdir -p /srv/www
cp /srv/proof/* /srv/www/
manifest() { sha=$(sha256sum /srv/www/$1.tar.gz | cut -d' ' -f1); echo "{\"bundle\":{\"version\":\"$1\",\"url\":\"http://127.0.0.1:8099/$1.tar.gz\",\"sha256\":\"$sha\"}}" > /srv/www/manifest.json; }
( cd /srv/www && node -e 'const h=require("http"),fs=require("fs");h.createServer((q,r)=>{try{r.end(fs.readFileSync("/srv/www"+q.url))}catch{r.statusCode=404;r.end()}}).listen(8099,"127.0.0.1")' >/dev/null 2>&1 </dev/null & )
sleep 1
# a host like the production server: users, env files, one wolf, hub.json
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
: > /home/wolf-alpha/.env
chmod 600 /home/wolf-alpha/.env
chown wolf-alpha: /home/wolf-alpha/.env
ln -sf /usr/local/bin/node /usr/bin/node
cp $U/units/hubd.service $U/units/wolfd@.service $U/units/workerd-wolves.service /etc/systemd/system/
mkdir -p /tmp/b1
tar -xzf /srv/www/1.0.0.tar.gz -C /tmp/b1
bash $U/setup.sh install --bundle /tmp/b1 > /dev/null || bad "setup.sh install"
echo 'WOLFPACK_UPDATE_MANIFEST_URL=http://127.0.0.1:8099/manifest.json' > /etc/wolfpack/update.env
chmod 600 /etc/wolfpack/update.env
systemctl daemon-reload
ok "installed (no service touched)"

echo "--- polkit: workerd-wolves may start run and rollback only"
as_wd 'systemctl --no-ask-password --no-block start wolfpack-update@evil.service' > /dev/null 2>&1 && bad "polkit allowed wolfpack-update@evil"
as_wd 'systemctl --no-ask-password stop wolfpack-update@run.service' > /dev/null 2>&1 && bad "polkit allowed stop"
ok "polkit refuses other instances and stop"

echo "--- first install of 1.0.0 through the oneshot (a request from workerd-wolves, started through polkit)"
manifest 1.0.0
as_wd "$REQ" || bad "polkit start run"
wait_state healthy || bad "1.0.0 not healthy: $(state)"
[ "$(ver)" = 1.0.0 ] && ok "1.0.0 healthy (hubd, wolfd@alpha, workerd-wolves restarted in order)" || bad "link"

echo "--- dry run: unpacked, not switched, nothing restarted"
manifest 2.0.0
iid=$(systemctl show -p InvocationID --value hubd)
bash $U/setup.sh dry-run-update > /tmp/dry.log 2>&1 || { cat /tmp/dry.log; bad "dry run"; }
{ [ "$(ver)" = 1.0.0 ] && [ -d /opt/wolfpack/versions/2.0.0 ] && [ "$(systemctl show -p InvocationID --value hubd)" = "$iid" ]; } && ok "dry run unpacked 2.0.0, link still 1.0.0, hubd not restarted" || bad "dry run changed something"

echo "--- update to the second bundle"
as_wd "$REQ" || bad "polkit start run 2"
sleep 3
wait_state healthy || bad "2.0.0 not healthy: $(state)"
[ "$(ver)" = 2.0.0 ] || bad "link is $(ver)"
for s in hubd wolfd@alpha workerd-wolves; do systemctl is-active --quiet $s || bad "$s inactive"; done
ok "2.0.0 healthy, all units active"

echo "--- forced rollback: 3.0.0 has a hubd that exits at start"
manifest 3.0.0
as_wd "$REQ" || bad "polkit start run 3"
sleep 3
wait_state rolled-back || bad "expected rolled-back, got $(state)"
[ "$(ver)" = 2.0.0 ] || bad "link is $(ver)"
for s in hubd wolfd@alpha workerd-wolves; do systemctl is-active --quiet $s || bad "$s inactive after rollback"; done
ok "rolled back to 2.0.0, every service healthy"
echo "UPDATE PROOF OK"
