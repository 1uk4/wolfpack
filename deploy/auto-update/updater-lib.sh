# Shared by setup.sh (first install, from a repo copy) and install-updater.sh (every hubd/workerd deploy, from the release bundle).
# Source it; it defines functions only.

# The units workerd starts for the console's Update now / Retry (packages/workerd/src/router/commands.ts runUpdate; polkit: 50-workerd-wolves.rules).
UPDATE_UNITS=(wolfpack-auto-update-now.service wolfpack-auto-update-now@.service wolfpack-auto-update-retry.service wolfpack-auto-update-retry@.service)

# install_update_units <src-dir> <unit-dir> <node>: writes each unit with @NODE@ replaced, only when its content differs (atomic rename).
# Prints one line per unit written; returns 0 when something changed (the caller runs daemon-reload), 1 when nothing did, 2 on a write error.
install_update_units() {
  local src=$1 dir=$2 node=$3 u changed=1 tmp
  for u in "${UPDATE_UNITS[@]}"; do
    tmp="$dir/.$u.tmp"
    sed "s|@NODE@|$node|" "$src/$u" >"$tmp" 2>/dev/null || { rm -f "$tmp"; return 2; }
    if cmp -s "$tmp" "$dir/$u"; then rm -f "$tmp"; continue; fi
    chmod 0644 "$tmp" && mv -f "$tmp" "$dir/$u" || { rm -f "$tmp"; return 2; }
    echo "  $dir/$u"
    changed=0
  done
  return $changed
}

# prepare_subscription_dir <dir>: the release channel/mode file (subscription.json) is read by the updater (root) and by workerd and hubd.
# Directory root:workerd-wolves 0775, file 0664: workerd-wolves may write it, everyone may read it (no secrets in it). Falls back to group
# root when the workerd-wolves group does not exist. Fixes an older console:console owner. Root only; silent when already right.
prepare_subscription_dir() {
  local d=$1 grp=root f
  [ "$(id -u)" = 0 ] || return 0
  getent group workerd-wolves >/dev/null 2>&1 && grp=workerd-wolves
  f="$d/subscription.json"
  if [ "$(stat -c '%U:%G %a' "$d" 2>/dev/null)" != "root:$grp 775" ]; then
    install -d -m 0775 -o root -g "$grp" "$d" && chown "root:$grp" "$d" && chmod 0775 "$d" && echo "  $d -> root:$grp 0775"
  fi
  if [ -f "$f" ] && [ "$(stat -c '%U:%G %a' "$f" 2>/dev/null)" != "root:$grp 664" ]; then
    chown "root:$grp" "$f" && chmod 0664 "$f" && echo "  $f -> root:$grp 0664"
  fi
  return 0
}
