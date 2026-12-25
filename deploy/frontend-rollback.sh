#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="${PROJECT_ROOT:-/home/ubuntu/zayan-classic-project}"
CURRENT_LINK="${CURRENT_LINK:-$PROJECT_ROOT/current-frontend}"
PREV_LINK="${PREV_LINK:-$PROJECT_ROOT/prev-frontend}"
LOCK_FILE="${LOCK_FILE:-$PROJECT_ROOT/.frontend-deploy.lock}"
PM2_APP="${PM2_APP:-zayan-frontend}"
PORT="${PORT:-3000}"
HEALTH_RETRIES="${HEALTH_RETRIES:-10}"
HEALTH_DELAY="${HEALTH_DELAY:-1}"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "ERROR: Another frontend deployment or rollback is already in progress ($LOCK_FILE)" >&2
  exit 1
fi

if [ ! -L "$PREV_LINK" ]; then
  echo "ERROR: No previous release symlink found at $PREV_LINK" >&2
  exit 1
fi

PREV_TARGET="$(readlink -f "$PREV_LINK" || true)"
if [ -z "$PREV_TARGET" ] || [ ! -f "$PREV_TARGET/.next/standalone/server.js" ]; then
  echo "ERROR: Previous release standalone server.js missing at $PREV_TARGET" >&2
  exit 1
fi

atomic_link() {
  local target="$1"
  local link_path="$2"
  local tmp_link="${link_path}.tmp.$$"
  rm -f "$tmp_link"
  ln -s "$target" "$tmp_link"
  mv -Tf "$tmp_link" "$link_path"
}

check_health() {
  local attempt=1
  while [ "$attempt" -le "$HEALTH_RETRIES" ]; do
    if curl -sf --max-time 3 "http://127.0.0.1:$PORT/" >/dev/null; then
      return 0
    fi
    sleep "$HEALTH_DELAY"
    attempt=$((attempt + 1))
  done
  return 1
}

get_pm2_script() {
  pm2 jlist 2>/dev/null | node -e "
    const raw = require('fs').readFileSync(0, 'utf8').trim();
    if (!raw) process.exit(0);
    const list = JSON.parse(raw);
    const app = list.find((x) => x.name === process.argv[1]);
    if (app && app.pm2_env && app.pm2_env.pm_exec_path) {
      console.log(app.pm2_env.pm_exec_path);
    }
  " "$PM2_APP" || true
}

echo "Rolling back $CURRENT_LINK -> $PREV_TARGET..."
atomic_link "$PREV_TARGET" "$CURRENT_LINK"

EXPECTED_SCRIPT="$CURRENT_LINK/.next/standalone/server.js"
CURRENT_SCRIPT="$(get_pm2_script)"
if [ "$CURRENT_SCRIPT" = "$EXPECTED_SCRIPT" ]; then
  pm2 reload "$PM2_APP" --update-env
else
  pm2 delete "$PM2_APP" >/dev/null 2>&1 || true
  PORT="$PORT" pm2 start "$EXPECTED_SCRIPT" --name "$PM2_APP" --cwd "$CURRENT_LINK" --update-env
fi

if ! check_health; then
  echo "ERROR: Rollback health check failed on http://127.0.0.1:$PORT/" >&2
  exit 1
fi

pm2 save
pm2 list
echo "Rollback complete: $PREV_TARGET"
