#!/usr/bin/env bash
# Manual end-to-end run of the CI/PR digest loop on a LOCAL throwaway stack (hubd + workerd + one wolf). Not CI, not a *.live test.
#   GH_TOKEN=<read-only fine-grained token> scripts/loops-e2e.sh [--cron] [--retention]
# Without GH_TOKEN the run still proves the chain; the wolf must report that it could not reach GitHub.
# Everything lives under /tmp/loop-e2e (private HOME, no inherited WOLF_*/WOLFPACK_* env). Never touches ~/.wolfpack, ~/wolves, the
# machine's gh login (GH_CONFIG_DIR is an empty dir) or the live ports 7141, 3210, 3230-3234. Only GH_TOKEN is passed through, from your env.
# Plug-in transport (same as bear: plugins [subscription-bridge], claude-subscription tiers), from YOUR env, no API key:
#   E2E_PLUGINS_DIR=<dir containing subscription-bridge/>   becomes the sandbox workerd's WOLFPACK_PLUGINS_DIR (read only)
#   E2E_PLUGIN_ENV=<env file>   only its CLAUDE_CODE_OAUTH_TOKEN line is read, exported to the sandbox workerd, never printed
# Needs: built wolfd/workerd/hubd (`node scripts/turbo.mjs run build --filter=@wolfpack/wolfd --filter=@wolfpack/workerd --filter=@wolfpack/hubd`),
# the `gh` CLI on PATH, a Claude login (CLAUDE_CONFIG_DIR, default ~/.claude) and node.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT=/tmp/loop-e2e
HUB_PORT="${LOOP_E2E_HUB_PORT:-7161}"
WORKERD_PORT="${LOOP_E2E_WORKERD_PORT:-7162}"
WAIT_SECONDS="${LOOP_E2E_WAIT_SECONDS:-600}"
WOLF=looper
DOMAIN=wolfpack
CRON=0
RETENTION=0
for a in "$@"; do
  case "$a" in
    --cron) CRON=1 ;;
    --retention) RETENTION=1 ;;
    *) echo "usage: loops-e2e.sh [--cron] [--retention]" >&2; exit 2 ;;
  esac
done
case "$HUB_PORT $WORKERD_PORT" in *7141* | *3210* | *3230* | *323[1-4]*) echo "refusing a live port" >&2; exit 2 ;; esac

if [ -z "${E2E_PLUGINS_DIR:-}" ] || [ ! -d "${E2E_PLUGINS_DIR}/subscription-bridge" ]; then echo "set E2E_PLUGINS_DIR to a dir containing subscription-bridge/" >&2; exit 2; fi
if [ -z "${E2E_PLUGIN_ENV:-}" ] || [ ! -r "${E2E_PLUGIN_ENV}" ]; then echo "set E2E_PLUGIN_ENV to the plug-in env file (only CLAUDE_CODE_OAUTH_TOKEN is read)" >&2; exit 2; fi
set +x
OAUTH="$(sed -n 's/^\(export \)\{0,1\}CLAUDE_CODE_OAUTH_TOKEN=//p' "$E2E_PLUGIN_ENV" | head -1 | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//')"
[ -n "$OAUTH" ] || { echo "no CLAUDE_CODE_OAUTH_TOKEN line in E2E_PLUGIN_ENV" >&2; exit 2; }
export OAUTH
REAL_HOME="$HOME"
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$REAL_HOME/.claude}"
GH_BIN="$(command -v gh || true)"
[ -n "$GH_BIN" ] || echo "note: gh is not on PATH; the wolf will report it as failed context" >&2
PIDS=()
cleanup() { for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done; sleep 1; for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -9 "$p" 2>/dev/null || true; done; pkill -f -- "--data-dir $ROOT/hub" 2>/dev/null || true; pkill -f -- "--wolves $ROOT/wolves" 2>/dev/null || true; sleep 1; pkill -9 -f -- "--data-dir $ROOT/hub" 2>/dev/null || true; pkill -9 -f -- "--wolves $ROOT/wolves" 2>/dev/null || true; }
trap cleanup EXIT

rm -rf "$ROOT"
mkdir -p "$ROOT"/{home,hub/pack,wolves/local/$WOLF/{den,agent,workspace,logs},ghcfg,wcfg}
chmod 700 "$ROOT"

# Clean child env: no inherited WOLF_*/WOLFPACK_*, a private HOME and gh config, GH_TOKEN only when the caller has one.
cenv() {
  exec env -i PATH="$PATH" HOME="$ROOT/home" CLAUDE_CONFIG_DIR="$CLAUDE_DIR" GH_CONFIG_DIR="$ROOT/ghcfg" GIT_TERMINAL_PROMPT=0 \
    WORKERD_CONFIG_DIR="$ROOT/wcfg" WORKERD_KEY_FILE="$ROOT/wcfg/keys.env" \
    ${GH_TOKEN:+GH_TOKEN="$GH_TOKEN"} "$@"
}
# workerd only: the plug-in dir and the OAuth token ride in this one process's environment (never argv, never a log)
cenv_plugin() {
  exec env -i PATH="$PATH" HOME="$ROOT/home" CLAUDE_CONFIG_DIR="$CLAUDE_DIR" GH_CONFIG_DIR="$ROOT/ghcfg" GIT_TERMINAL_PROMPT=0 \
    WORKERD_CONFIG_DIR="$ROOT/wcfg" WORKERD_KEY_FILE="$ROOT/wcfg/keys.env" WOLFPACK_HUB_KB=1 \
    WOLFPACK_PLUGINS_DIR="$WOLFPACK_PLUGINS_DIR" CLAUDE_CODE_OAUTH_TOKEN="$CLAUDE_CODE_OAUTH_TOKEN" \
    ${GH_TOKEN:+GH_TOKEN="$GH_TOKEN"} "$@"
}
HUBD="$REPO/packages/hubd/dist/cli/cli.js"
WORKERD="$REPO/packages/workerd/dist/bin/workerd.js"
[ -f "$HUBD" ] && [ -f "$WORKERD" ] || { echo "build hubd and workerd first (see the header)" >&2; exit 2; }

# pack.yaml: timezone is the owner's zone for the cron
cat >"$ROOT/hub/pack/pack.yaml" <<EOF
version: 1
revision: 0
pack:
  id: loop-e2e
  name: loop-e2e
  owner: owner
timezone: Europe/London
EOF

cat >"$ROOT/wolves/local/$WOLF/wolf.yaml" <<EOF
id: lpr001
name: $WOLF
workspaces: [$DOMAIN]
identity: $ROOT/wolves/local/$WOLF/agent/AGENTS.md
cwd: $ROOT/wolves/local/$WOLF/workspace
extensions: []
transport: plugin
plugins: [subscription-bridge]
models:
  main: { provider: claude-subscription, model: claude-haiku-5-5 }
  smart: { provider: claude-subscription, model: claude-haiku-5-5 }
  fast: { provider: claude-subscription, model: claude-haiku-5-5 }
EOF
printf '# looper\n\nA throwaway test wolf for the loops end-to-end run. Be brief.\n' >"$ROOT/wolves/local/$WOLF/agent/AGENTS.md"

cenv node "$HUBD" serve --data-dir "$ROOT/hub" --port "$HUB_PORT" >"$ROOT/hub.log" 2>&1 </dev/null &
PIDS+=($!)
HUB="http://127.0.0.1:$HUB_PORT"
for _ in $(seq 1 30); do curl -sf "$HUB/healthz" >/dev/null && break; sleep 1; done
curl -sf "$HUB/healthz" >/dev/null || { echo "hub did not start: see $ROOT/hub.log" >&2; exit 1; }

pair_code() { cenv node "$HUBD" pair "$@" --data-dir "$ROOT/hub" | sed -n 's/^pairing code: //p'; }
js() { node -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8'));const v=($1);process.stdout.write(v===undefined?'':typeof v==='string'?v:JSON.stringify(v))"; }

# the owner token (kept in a 0600 file, never printed)
OWNER_TOKEN="$(curl -sf -XPOST "$HUB/v1/pair" -H 'content-type: application/json' \
  -d "{\"code\":\"$(pair_code --kind console --owner)\",\"label\":\"loops-e2e\"}" | js 'j.token')"
printf '%s' "$OWNER_TOKEN" >"$ROOT/owner.token"; chmod 600 "$ROOT/owner.token"; unset OWNER_TOKEN
api() { # method path [json]
  local m="$1" p="$2" d="${3:-}"
  curl -sS -X "$m" "$HUB$p" -H "authorization: Bearer $(cat "$ROOT/owner.token")" -H 'content-type: application/json' ${d:+-d "$d"}
}
etag() { curl -sS -D- -o /dev/null "$HUB/v1/pack" -H "authorization: Bearer $(cat "$ROOT/owner.token")" | tr -d '\r' | sed -n 's/^[Ee][Tt]ag: //p'; }
packw() { curl -sS -X "$1" "$HUB$2" -H "authorization: Bearer $(cat "$ROOT/owner.token")" -H 'content-type: application/json' -H "If-Match: $(etag)" -d "$3"; }
must() { local out; out="$(cat)"; case "$out" in *'"error"'*) echo "FAILED $1: $out" >&2; exit 1 ;; esac; printf '%s' "$out"; }

api POST /v1/workspaces "{\"name\":\"$DOMAIN\"}" | must workspace >/dev/null
packw POST /v1/machines '{"name":"m1"}' | must machine >/dev/null
packw POST /v1/wolves "{\"name\":\"$WOLF\",\"machine\":\"m1\",\"roles\":{\"$DOMAIN\":\"contributor\"}}" | must wolf >/dev/null

(cenv node "$WORKERD" pair "$HUB" "$(pair_code --kind worker --host-id m1)") >/dev/null
WOLFPACK_PLUGINS_DIR="$E2E_PLUGINS_DIR" CLAUDE_CODE_OAUTH_TOKEN="$OAUTH" cenv_plugin node "$WORKERD" --wolves "$ROOT/wolves/local" --port "$WORKERD_PORT" >"$ROOT/workerd.log" 2>&1 </dev/null &
PIDS+=($!)
echo "stack up: hub $HUB, workerd :$WORKERD_PORT (logs in $ROOT)"
sleep 8

# --- the loop item: create, then body + cap, then the loop block (a create cannot carry a body, and an enabled loop needs one)
EXAMPLE="$REPO/docs/loops/examples/ci-pr-digest.md"
PROMPT_JSON="$(node -e "const t=require('fs').readFileSync(process.argv[1],'utf8');const m=/^## Prompt\n([\s\S]*?)(?=^## |\$(?![\s\S]))/m.exec(t);process.stdout.write(JSON.stringify('## Prompt\n'+m[1].trim()+'\n'))" "$EXAMPLE")"
ID="$(api POST /v1/work "{\"kind\":\"task\",\"domain\":\"$DOMAIN\",\"title\":\"CI and PR digest (e2e)\",\"assignee\":\"$WOLF\"}" | must create | js 'j.id||j.item.id')"
echo "loop item: $ID"
api PATCH "/v1/work/$ID" "{\"body\":$PROMPT_JSON}" | must body >/dev/null
api PATCH "/v1/work/$ID" "{\"schedule\":{\"at\":\"2099-01-01T04:00:00Z\",\"minutes\":20}}" | must schedule >/dev/null
api PATCH "/v1/work/$ID" '{"loop":{"repeat":"0 4 * * *","whenBusy":"wait","ifOffline":"retry","enabled":true,"lastRun":null}}' | must loop >/dev/null

home_state() { # the home thread's summary as the hub sees the wolf's threads (non-loop kinds only); empty when unavailable
  curl -sS "http://127.0.0.1:$WORKERD_PORT/v1/threads?wolf=$WOLF" -H "authorization: Bearer $(cat "$ROOT/owner.token")" 2>/dev/null |
    node -e "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{try{const j=JSON.parse(t);const a=j.items||j.data||j;process.stdout.write(JSON.stringify((Array.isArray(a)?a:[]).filter(x=>x.kind!=='loop')))}catch{}})"
}
HOME_BEFORE="$(home_state)"
# --- run now, then ONE bounded wait for the run to finish
api POST "/v1/work/$ID/loop/run" | must run-now >"$ROOT/run-now.json"
echo "run now: $(cat "$ROOT/run-now.json" | head -c 300)"
deadline=$((SECONDS + WAIT_SECONDS))
while [ $SECONDS -lt $deadline ]; do
  st="$(api GET "/v1/work/$ID" | js '(j.item||j).loop.lastRun&&(j.item||j).loop.lastRun.status')"
  case "$st" in ok | failed | skipped) break ;; esac
  sleep 5
done

ITEM="$(api GET "/v1/work/$ID")"
echo "$ITEM" >"$ROOT/item.json"
RUN_ID="$(printf '%s' "$(cat "$ROOT/run-now.json")" | js 'j.runId')"
SUMMARY="$(printf '%s' "$ITEM" | js '(j.item||j).loop.lastRun&&(j.item||j).loop.lastRun.summary')"
LASTSTATUS="$(printf '%s' "$ITEM" | js '(j.item||j).loop.lastRun&&(j.item||j).loop.lastRun.status')"
echo "run id: $RUN_ID  status: $LASTSTATUS"
echo "summary: $SUMMARY"
fail=0
check() { if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; fail=1; fi; }
check "lastRun status is ok" '[ "$LASTSTATUS" = ok ]'
check "summary is 1..140 chars" '[ ${#SUMMARY} -ge 1 ] && [ ${#SUMMARY} -le 140 ]'
THREAD_ID="$(printf '%s' "$(cat "$ROOT/run-now.json")" | js 'j.threadId')"
check "exactly one Record line links the run thread" '[ -n "$THREAD_ID" ] && [ "$(printf "%s" "$ITEM" | grep -o -F "$THREAD_ID" | wc -l)" -eq 1 ]'
NEEDS_LIST="$(api GET /v1/needs-you)"
if printf '%s' "$SUMMARY" | grep -q 'NEEDS-YOU' || printf '%s' "$ITEM" | grep -q 'NEEDS-YOU'; then WANT=1; else WANT=0; fi
HAS="$(printf '%s' "$NEEDS_LIST" | grep -c -F "$ID" || true)"
check "Needs-you loop item only when the reply had NEEDS-YOU" '[ "$HAS" -ge 1 ] && [ "$WANT" = 1 ] || { [ "$HAS" = 0 ] && [ "$WANT" = 0 ]; }'
HOME_AFTER="$(home_state)"
check "home thread got no new turn" '[ "$HOME_BEFORE" = "$HOME_AFTER" ]'
if [ "$RETENTION" = 1 ]; then echo "SKIP  retention: the keep-last-50 limit is not configurable yet"; fi
if [ "$CRON" = 1 ]; then
  api PATCH "/v1/work/$ID" '{"loop":{"repeat":"* * * * *","whenBusy":"wait","ifOffline":"retry","enabled":true,"lastRun":null}}' | must cron >/dev/null
  before_at="$(printf '%s' "$ITEM" | js '(j.item||j).loop.lastRun.at')"
  d2=$((SECONDS + 240)); fired=""
  while [ $SECONDS -lt $d2 ]; do
    at="$(api GET "/v1/work/$ID" | js '(j.item||j).loop.lastRun&&(j.item||j).loop.lastRun.at')"
    [ -n "$at" ] && [ "$at" != "$before_at" ] && { fired="$at"; break; }
    sleep 5
  done
  api PATCH "/v1/work/$ID" '{"loop":{"repeat":"* * * * *","whenBusy":"wait","ifOffline":"retry","enabled":false,"lastRun":null}}' | must disable >/dev/null
  check "every-minute cron fired one run" '[ -n "$fired" ]'
  sleep 150
  last="$(api GET "/v1/work/$ID" | js '(j.item||j).loop.lastRun&&(j.item||j).loop.lastRun.at')"
  check "no further run after disabling" '[ "$last" = "$fired" ] || [ "$last" = "" ]'
fi
echo
if [ "$fail" = 0 ]; then echo "RESULT: PASS (GH_TOKEN ${GH_TOKEN:+set}${GH_TOKEN:-not set})"; else echo "RESULT: FAIL"; fi
exit "$fail"
