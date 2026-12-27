#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="${PROJECT_ROOT:-/home/ubuntu/zayan-classic-project}"
FRONTEND_SRC="${FRONTEND_SRC:-$PROJECT_ROOT/frontend}"
RELEASES_DIR="${RELEASES_DIR:-$PROJECT_ROOT/releases}"
CURRENT_LINK="${CURRENT_LINK:-$PROJECT_ROOT/current-frontend}"
PREV_LINK="${PREV_LINK:-$PROJECT_ROOT/prev-frontend}"
LOCK_FILE="${LOCK_FILE:-$PROJECT_ROOT/.frontend-deploy.lock}"
PM2_APP="${PM2_APP:-zayan-frontend}"
PORT="${PORT:-3000}"
BACKEND_API_URL="${BACKEND_API_URL:-http://127.0.0.1:5000/api}"
HEALTH_RETRIES="${HEALTH_RETRIES:-10}"
HEALTH_DELAY="${HEALTH_DELAY:-1}"
KEEP_RELEASES="${KEEP_RELEASES:-3}"
KEEP_STATIC_RELEASES="${KEEP_STATIC_RELEASES:-3}"

mkdir -p "$PROJECT_ROOT" "$RELEASES_DIR"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "ERROR: Another frontend deployment or rollback is already in progress ($LOCK_FILE)" >&2
  exit 1
fi

TS="$(date +%F-%H%M%S)-$$"
RELEASE_DIR="$RELEASES_DIR/frontend-$TS"
SWITCHED=0
PREV_TARGET=""
PREV_PM2_SCRIPT=""

atomic_link() {
  local target="$1"
  local link_path="$2"
  local tmp_link="${link_path}.tmp.$$"
  rm -f "$tmp_link"
  ln -s "$target" "$tmp_link"
  mv -Tf "$tmp_link" "$link_path"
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

configure_pm2_for_current() {
  local expected_script="$CURRENT_LINK/.next/standalone/server.js"
  local current_script
  current_script="$(get_pm2_script)"

  if [ "$current_script" = "$expected_script" ]; then
    pm2 reload "$PM2_APP" --update-env
  else
    pm2 delete "$PM2_APP" >/dev/null 2>&1 || true
    PORT="$PORT" pm2 start "$expected_script" --name "$PM2_APP" --cwd "$CURRENT_LINK" --update-env
  fi
}

cleanup_on_error() {
  local exit_code=$?
  if [ "$exit_code" -eq 0 ]; then
    return 0
  fi

  if [ "$SWITCHED" -eq 1 ] && [ -n "$PREV_TARGET" ] && [ -d "$PREV_TARGET" ]; then
    echo "ERROR: Deployment failed after switch; automatically rolling back to $PREV_TARGET..." >&2
    atomic_link "$PREV_TARGET" "$CURRENT_LINK" || true
    if [ -n "$PREV_PM2_SCRIPT" ] && [ "$PREV_PM2_SCRIPT" != "$CURRENT_LINK/.next/standalone/server.js" ] && [ -f "$PREV_PM2_SCRIPT" ]; then
      pm2 delete "$PM2_APP" >/dev/null 2>&1 || true
      PORT="$PORT" pm2 start "$PREV_PM2_SCRIPT" --name "$PM2_APP" --cwd "$(dirname "$(dirname "$(dirname "$PREV_PM2_SCRIPT")")")" --update-env || true
    elif pm2 describe "$PM2_APP" >/dev/null 2>&1; then
      pm2 reload "$PM2_APP" --update-env || true
    else
      configure_pm2_for_current || true
    fi
    check_health || echo "WARNING: Rollback health check did not pass" >&2
  else
    echo "ERROR: Build failed before switch; removing incomplete release $RELEASE_DIR (live site untouched)." >&2
    rm -rf "$RELEASE_DIR"
  fi
  exit "$exit_code"
}
trap cleanup_on_error EXIT

echo "[0/6] Verifying backend availability at $BACKEND_API_URL/categories (required for ISR build)..."
if ! curl -sf --max-time 3 "$BACKEND_API_URL/categories" >/dev/null; then
  echo "ERROR: Backend is unavailable at $BACKEND_API_URL/categories; aborting frontend build to prevent dynamic fallback." >&2
  exit 1
fi

echo "[1/6] Staging new frontend release in $RELEASE_DIR (live site untouched, excluding node_modules/.next)..."
mkdir -p "$RELEASE_DIR"
tar --exclude='node_modules' --exclude='.next' -cf - -C "$FRONTEND_SRC" . | tar -xf - -C "$RELEASE_DIR"

echo "[2/6] Installing dependencies and building release..."
cd "$RELEASE_DIR"
npm ci
npx next build --webpack
node copy-static.js

if [ ! -f "$RELEASE_DIR/.next/standalone/server.js" ]; then
  echo "ERROR: Missing standalone server.js in $RELEASE_DIR" >&2
  exit 1
fi
if [ ! -d "$RELEASE_DIR/.next/standalone/.next/static" ] || [ ! -d "$RELEASE_DIR/.next/standalone/public" ]; then
  echo "ERROR: Missing standalone static or public assets in $RELEASE_DIR" >&2
  exit 1
fi

if [ "$KEEP_STATIC_RELEASES" -gt 0 ]; then
  echo "[2b/6] Retaining hashed static assets from up to $KEEP_STATIC_RELEASES previous releases (chunks/css/media only, no-clobber)..."
  retained_count=0
  while IFS= read -r prev_rel; do
    [ -n "$prev_rel" ] || continue
    [ "$prev_rel" != "$RELEASE_DIR" ] || continue
    [ -d "$prev_rel/.next/static" ] || continue
    retained_count=$((retained_count + 1))
    if [ "$retained_count" -gt "$KEEP_STATIC_RELEASES" ]; then
      break
    fi
    while IFS= read -r target_static_dir; do
      [ -n "$target_static_dir" ] || continue
      for subdir in chunks css media; do
        if [ -d "$prev_rel/.next/static/$subdir" ]; then
          mkdir -p "$target_static_dir/$subdir"
          cp -rn "$prev_rel/.next/static/$subdir/." "$target_static_dir/$subdir/" 2>/dev/null || true
        fi
      done
    done < <(find "$RELEASE_DIR/.next/standalone" -maxdepth 3 -type d -path '*/.next/static')
  done < <(ls -1dt "$RELEASES_DIR"/frontend-* 2>/dev/null || true)
fi

echo "[3/6] Capturing previous release target and atomically switching current-frontend..."
if [ -L "$CURRENT_LINK" ]; then
  PREV_TARGET="$(readlink -f "$CURRENT_LINK" || true)"
fi
PREV_PM2_SCRIPT="$(get_pm2_script)"

atomic_link "$RELEASE_DIR" "$CURRENT_LINK"
SWITCHED=1

echo "[4/6] Configuring/reloading PM2 ($PM2_APP -> $CURRENT_LINK/.next/standalone/server.js)..."
configure_pm2_for_current

echo "[5/6] Running bounded health checks (retries=$HEALTH_RETRIES, delay=${HEALTH_DELAY}s)..."
if ! check_health; then
  echo "ERROR: Health check failed on http://127.0.0.1:$PORT/" >&2
  exit 1
fi

if [ -n "$PREV_TARGET" ] && [ -d "$PREV_TARGET" ]; then
  atomic_link "$PREV_TARGET" "$PREV_LINK"
fi

pm2 save

echo "[6/6] Pruning old releases (keeping latest $KEEP_RELEASES + active/previous)..."
CURRENT_REAL="$(readlink -f "$CURRENT_LINK" || true)"
PREV_REAL="$(readlink -f "$PREV_LINK" 2>/dev/null || true)"
idx=0
while IFS= read -r rel_path; do
  [ -n "$rel_path" ] || continue
  idx=$((idx + 1))
  if [ "$idx" -le "$KEEP_RELEASES" ]; then
    continue
  fi
  rel_real="$(readlink -f "$rel_path" || echo "$rel_path")"
  if [ "$rel_real" = "$CURRENT_REAL" ] || [ "$rel_real" = "$PREV_REAL" ]; then
    continue
  fi
  rm -rf "$rel_path"
done < <(ls -1dt "$RELEASES_DIR"/frontend-* 2>/dev/null || true)

pm2 list
echo "Release deployed successfully: $RELEASE_DIR"
