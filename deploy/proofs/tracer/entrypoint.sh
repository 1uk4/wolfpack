#!/usr/bin/env bash
# Runs INSIDE the container (as root): hubd (user hubd) + non-link-only workerd supervising wolfd (user wolf-hal2, wolf `hal2`),
# pairs them, runs the relay client, records RSS. Data lives under /data (tmpfs/volume), nothing else is written.
set -euo pipefail
APP=/opt/wolfpack; T=/opt/tracer
HUB_PORT=3150; HUB="http://127.0.0.1:$HUB_PORT"; HOST_ID=docker-01
D=/data; HUBD_DATA=$D/hubd; WHOME=/home/wolf-hal2; WOLVES=$WHOME/wolves/docker
mkdir -p "$HUBD_DATA" "$WOLVES/hal2/work" "$WHOME/.wolfpack/workerd" "$D/log"
chown -R hubd:hubd "$HUBD_DATA"; chown -R wolf-hal2:wolf-hal2 "$WHOME" ; chmod 755 "$D/log"; chown wolf-hal2 "$D/log"
MODE="${TRACER_MODE:-stub}"   # stub (default, no secrets)
KB="${TRACER_KB:-}"   # kb mode: memory + KB through the hub (see kb-proof.sh)
cat > "$WOLVES/hal2/wolf.yaml" <<YAML
name: hal2
cwd: $WOLVES/hal2/work
YAML
[ -z "$KB" ] || printf "workspaces: [tracerkb]\nextensions: [memory]\nmemory:\n  live: true\n" >> "$WOLVES/hal2/wolf.yaml"   # memory is inert on a non-sandbox wolf unless memory.live
chown -R wolf-hal2:wolf-hal2 "$WOLVES"
as() { runuser -u "$1" -- env "${@:2}"; }
rss() { awk '/VmRSS/{r=$2} /VmHWM/{h=$2} END{printf "%d %d", r/1024, h/1024}' "/proc/$1/status"; }  # MiB: current peak
pidof_cmd() { pgrep -u "$1" -f "$2" | head -1; }  # -u: skip the root-owned runuser wrapper
wait_for() { for _ in $(seq 1 60); do eval "$1" >/dev/null 2>&1 && return 0; sleep 1; done; echo "timeout waiting: $1" >&2; return 1; }
cleanup() { pkill -TERM -f "bin/workerd.js" 2>/dev/null || true; pkill -TERM -f "hubd/dist/cli/cli.js" 2>/dev/null || true; }
trap cleanup EXIT

# A container restart reuses low PIDs, so the pid recorded in a kill -9 survivor's lock can name a live unrelated process; on a real host a reboot gives
# fresh PIDs and the lock dir is stale-checked the same way. Clear it like a reboot would. (Finding for H5: lock liveness is by pid only.)
[ -z "${TRACER_DURABLE:-}" ] || find "$D" /home/wolf-hal2 -name '*.lock' -path '*run*' -delete 2>/dev/null || true
echo "== start hubd (user hubd)"
as hubd HOME=/home/hubd node $APP/packages/hubd/dist/cli/cli.js serve --data-dir "$HUBD_DATA" --port $HUB_PORT --host 127.0.0.1 >"$D/log/hubd.log" 2>&1 &
wait_for "grep -q 'hubd listening' $D/log/hubd.log" || { cat $D/log/hubd.log >&2; exit 1; }

code() { as hubd HOME=/home/hubd node $APP/packages/hubd/dist/cli/cli.js pair --data-dir "$HUBD_DATA" "$@" | sed -n 's/^pairing code: //p'; }
CCODE=$(code --kind console --owner)
CTOKEN=$(curl -fsS -H 'Content-Type: application/json' -d "{\"code\":\"$CCODE\",\"label\":\"tracer-console\"}" $HUB/v1/pair | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
auth=(-H "Authorization: Bearer $CTOKEN" -H 'Content-Type: application/json')
# Pack writes send the pack ETag as If-Match; a hub with no pack yet has none, and its first machine create needs none.
ifm() { local t; t=$(curl -sS -D - -o /dev/null -H "Authorization: Bearer $CTOKEN" $HUB/v1/pack | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p'); [ -z "$t" ] || printf '%s\n' -H "If-Match: $t"; }
echo "== add machine $HOST_ID and wolf hal2 (by NAME) to the pack"
mapfile -t IM < <(ifm); curl -fsS "${auth[@]}" "${IM[@]}" -d "{\"name\":\"$HOST_ID\"}" $HUB/v1/machines || [ -n "${TRACER_DURABLE:-}" ]; echo
mapfile -t IM < <(ifm); curl -fsS "${auth[@]}" "${IM[@]}" -d "{\"name\":\"hal2\",\"machine\":\"$HOST_ID\"}" $HUB/v1/wolves || [ -n "${TRACER_DURABLE:-}" ]; echo   # durable restart: already in the pack (persisted hubd data)

if [ -n "$KB" ]; then
  echo "== kb mode: workspace tracerkb, hal2 a contributor on it; hubd KB seeded; Work API; wolf-scoped worker token in the wolf's .env"
  curl -fsS "${auth[@]}" -d '{"name":"tracerkb"}' $HUB/v1/workspaces >/dev/null; echo
  mapfile -t IM < <(ifm); curl -fsS -X PATCH "${auth[@]}" "${IM[@]}" -d '{"roles":{"tracerkb":"contributor"}}' $HUB/v1/wolves/hal2 >/dev/null
  SEED=$HUBD_DATA/kb/base/domains/tracerkb/entries; mkdir -p "$SEED"
  printf -- '---\nid: kb-tracerkb-aaaaaaa\ntitle: "Tracer seed"\ndomain: tracerkb\n---\n\n# Tracer seed\n\nTRACER-SEED-ENTRY served by the hub KB mirror.\n' > "$SEED/kb-tracerkb-aaaaaaa.md"
  chown -R hubd:hubd "$HUBD_DATA/kb"; touch -d '1 hour ago' "$SEED/kb-tracerkb-aaaaaaa.md"
  # The wolf's OWN hub token (a second worker token of the same host; workerd's hub.json is unreadable to the wolf on the VPS). It is also the Work API
  # key: hubd proxies /v1/workapi/work (scoped to this host's wolves), so there is no separate work server.
  KCODE=$(code --kind worker --host-id $HOST_ID)
  KTOKEN=$(curl -fsS -H 'Content-Type: application/json' -d "{\"code\":\"$KCODE\",\"label\":\"hal2-wolf\"}" $HUB/v1/pair | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
  w() { curl -fsS -H "X-API-Key: $KTOKEN" -H 'Content-Type: application/json' "${@:2}" "$HUB/v1/workapi/work$1"; }
  FEAT=$(w "" -d '{"kind":"feature","domain":"tracerkb","title":"Session caching","assignee":"hal2","body":"# Session caching\n\n## Plan\n\nCache it.\n"}' | sed 's/.*"id":"\([^"]*\)".*/\1/')
  TASK=$(w "" -d "{\"kind\":\"task\",\"domain\":\"tracerkb\",\"title\":\"Task 0\",\"assignee\":\"hal2\",\"partOf\":\"$FEAT\",\"successCriteria\":\"it works\"}" | sed 's/.*"id":"\([^"]*\)".*/\1/')
  w /$TASK -X PATCH -d '{"stage":"shipped"}' >/dev/null
  echo "work items (created through the hub proxy with the wolf's token): feature=$FEAT task=$TASK"
  if [ -n "${TRACER_RO_WORK:-}" ]; then
    # H6b: mirror sfo-01 (ProtectSystem=strict): a REAL read-only mount over each domains/*/work, so a write fails with EROFS (chmod would give
    # EACCES, which maps to a different error). Needs CAP_SYS_ADMIN (run-tracer.sh --ro-work adds it for this container only). The ledger stays writable.
    for d in "$HUBD_DATA"/kb/base/domains/*/work; do
      [ -d "$d" ] || continue
      mount --bind "$d" "$d" && mount -o remount,ro,bind "$d" || { echo "FATAL: cannot make $d read-only (needs --cap-add SYS_ADMIN)" >&2; exit 78; }
      findmnt -no TARGET,OPTIONS "$d" | grep -qw ro || { echo "FATAL: $d is not mounted ro" >&2; exit 78; }
      if su -s /bin/sh hubd -c "touch '$d/.erofs-check'" 2>/tmp/erofs.err; then echo "FATAL: $d is still writable" >&2; exit 78; fi
      grep -q 'Read-only file system' /tmp/erofs.err || { echo "FATAL: write to $d did not fail with EROFS: $(cat /tmp/erofs.err)" >&2; exit 78; }
      echo "== ro-work: $d is a read-only mount; a hubd write fails with: $(cat /tmp/erofs.err)"
    done
    find "$HUBD_DATA"/kb/base/domains/*/work -printf '%p %s %T@ %m\n' | sort > /tmp/ro-work.before
    sha256sum "$HUBD_DATA/ledger/work-events.jsonl" > /tmp/ro-ledger.before
    echo "== ro-work: domains/*/work is now read-only for hubd ($(wc -l < /tmp/ro-work.before) entries snapshotted)"
  fi
  ( umask 077; printf "TRACER_KB=1\nWOLF_HOME=%s\nWOLFPACK_HUB_KB=1\nWOLFPACK_HUB_URL=%s\nWOLFPACK_HUB_TOKEN=%s\nWORK_ENDPOINT=%s/v1/workapi\nWORK_TOKEN=%s\nWOLFPACK_KB_FEED_MS=1000\nWOLFPACK_KB_POLL_MS=2000\n" "$WHOME" "$HUB" "$KTOKEN" "$HUB" "$KTOKEN" > "$WHOME/.env" ); chown wolf-hal2:wolf-hal2 "$WHOME/.env"
  # scope check from the host side: another host's token must not see the item
  OCODE=$(code --kind worker --host-id other-host); OTOKEN=$(curl -fsS -H 'Content-Type: application/json' -d "{\"code\":\"$OCODE\",\"label\":\"other\"}" $HUB/v1/pair | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
  c=$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $OTOKEN" $HUB/v1/workapi/work/$FEAT); echo "scope: a worker token of another host reads the item -> HTTP $c"; [ "$c" = 404 ] || [ "$c" = 403 ] || { echo "FAIL: scope leak ($c)" >&2; exit 1; }
  unset KTOKEN OTOKEN
fi

echo "== pair workerd (worker token for host $HOST_ID)"
WCODE=$(code --kind worker --host-id $HOST_ID)
WENV=(HOME=$WHOME WORKERD_CONFIG_DIR=$WHOME/.wolfpack/workerd KB_OPS=$WHOME/ops)
as wolf-hal2 "${WENV[@]}" node $APP/packages/workerd/dist/bin/workerd.js pair $HUB "$WCODE"

if [ -n "$KB" ]; then WOLFD_CMD="$T/wolfd-kb.sh"; WOLFD_PAT="^node /opt/tracer/stub-wolfd.mjs"; echo "== start workerd (NOT link-only) -> supervises the scripted-model wolfd with the REAL memory/tasks extensions + hub KB (user wolf-hal2)"
else WOLFD_CMD="node $T/stub-wolfd.mjs"; WOLFD_PAT="^node /opt/tracer/stub-wolfd.mjs"; echo "== start workerd (NOT link-only) -> supervises wolfd via the scripted-model stub (user wolf-hal2)"; fi
as wolf-hal2 "${WENV[@]}" WORKERD_FEED=0 node $APP/packages/workerd/dist/bin/workerd.js --wolves $WOLVES --port 7142 --host 127.0.0.1 --wolfd "$WOLFD_CMD" >"$D/log/workerd.log" 2>&1 &
wait_for "grep -q 'serving' $D/log/workerd.log" || { tail -n 30 $D/log/workerd.log >&2; exit 1; }
for _ in $(seq 1 30); do curl -sf "${auth[@]}" $HUB/v1/wolves | grep -q hal2 && break; sleep 1; done

if [ -n "$KB" ]; then
  set +e; TRACER_REPLY=tracer-pong $T/kb-proof.sh $HUB "$CTOKEN" hal2 "$FEAT" "$HUBD_DATA" "$WHOME"; RC=$?; set -e
  [ $RC -eq 0 ] || { echo "--- logs"; tail -n 30 $D/log/*.log; }
  exit $RC
fi
if [ -n "${TRACER_DURABLE:-}" ]; then
  # Durability seam (see durability.sh). up: submit a slow two-step turn and idle, the host kill -9s wolfd mid-turn and restarts the container.
  # check: same persistent volumes, fresh processes: the turn must finish on its own (no resubmit) and the thread must be consistent.
  TH="hal2%2Fhome"; get() { curl -fsS "${auth[@]}" "$HUB/v1/threads/$TH"; }
  if [ "$TRACER_DURABLE" = up ]; then
    for _ in $(seq 1 40); do   # 502 until wolfd is up behind the relay
      c=$(curl -sS -o /dev/null -w '%{http_code}' "${auth[@]}" -d '{"input":"ping","whenBusy":"reject"}' $HUB/v1/threads/$TH/submit); [ "$c" = 200 ] && break; sleep 1
    done
    echo "durable: turn submitted (HTTP $c)"; [ "$c" = 200 ] || exit 1
    touch $D/log/submitted; sleep infinity & wait
  fi
  echo "durable: restarted; wolfd pid $(pidof_cmd wolf-hal2 "$WOLFD_PAT") (a new process); waiting for the interrupted turn to finish WITHOUT resubmitting"
  RC=1
  for i in $(seq 1 120); do
    j=$(get || true)
    if echo "$j" | grep -q "$TRACER_REPLY"; then RC=0; break; fi; sleep 1
  done
  echo "durable: after ${i}s thread detail: $(echo "$j" | head -c 1500)"
  if [ $RC -eq 0 ]; then
    users=$(echo "$j" | grep -o '"role":"user"' | wc -l); finals=$(echo "$j" | grep -o "$TRACER_REPLY" | wc -l)
    echo "durable: user messages=$users, final replies=$finals"
    [ "$users" = 1 ] && [ "$finals" -ge 1 ] || RC=2
  fi
  [ $RC -eq 0 ] && echo "DURABILITY PASS: the interrupted turn completed after kill -9 + container restart" || { echo "DURABILITY FAIL rc=$RC"; tail -n 20 $D/log/workerd.log; }
  exit $RC
fi
HUBD_PID=$(pidof_cmd hubd "hubd/dist/cli/cli.js serve"); WORKERD_PID=$(pidof_cmd wolf-hal2 "bin/workerd.js --wolves"); WOLFD_PID=$(pidof_cmd wolf-hal2 "$WOLFD_PAT")
echo "pids: hubd=$HUBD_PID workerd=$WORKERD_PID wolfd=$WOLFD_PID"
echo "wolfd runs as: $(ps -o user= -p "$WOLFD_PID")  workerd runs as: $(ps -o user= -p "$WORKERD_PID")"
sleep 3
read -r HUBD_IDLE _ <<<"$(rss $HUBD_PID)"; read -r WORKERD_IDLE _ <<<"$(rss $WORKERD_PID)"; read -r WOLFD_IDLE _ <<<"$(rss $WOLFD_PID)"

set +e
TRACER_REPLY="${TRACER_REPLY:-tracer-pong}" $T/relay-client.sh $HUB "$CTOKEN" hal2 ping 2>&1 | tee $D/log/client.out
RC=${PIPESTATUS[0]}
set -e
read -r HUBD_NOW HUBD_PEAK <<<"$(rss $HUBD_PID)"; read -r WORKERD_NOW WORKERD_PEAK <<<"$(rss $WORKERD_PID)"; read -r WOLFD_NOW WOLFD_PEAK <<<"$(rss $WOLFD_PID)"
echo
echo "RSS (MiB)   idle   after-turn   peak(VmHWM, includes the turn)"
printf "hubd        %-6s %-12s %s\n" $HUBD_IDLE $HUBD_NOW $HUBD_PEAK
printf "workerd     %-6s %-12s %s\n" $WORKERD_IDLE $WORKERD_NOW $WORKERD_PEAK
printf "wolfd       %-6s %-12s %s\n" $WOLFD_IDLE $WOLFD_NOW $WOLFD_PEAK
if [ $RC -ne 0 ]; then echo "--- logs"; tail -n 30 $D/log/*.log; fi
exit $RC
