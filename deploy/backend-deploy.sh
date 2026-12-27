#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="${PROJECT_ROOT:-/home/ubuntu/zayan-classic-project}"
BACKEND_DIR="${BACKEND_DIR:-$PROJECT_ROOT/backend}"
BACKUP_ROOT="${BACKUP_ROOT:-/home/ubuntu/backups}"
LOCK_FILE="${LOCK_FILE:-$PROJECT_ROOT/.backend-deploy.lock}"
ROLLBACK_SCRIPT="${ROLLBACK_SCRIPT:-$PROJECT_ROOT/deploy/backend-rollback.sh}"
PM2_APP="${PM2_APP:-zayan-backend}"
BACKEND_PORT="${BACKEND_PORT:-5000}"
HEALTH_RETRIES="${HEALTH_RETRIES:-30}"
HEALTH_DELAY="${HEALTH_DELAY:-1}"
TARGET_BRANCH="${TARGET_BRANCH:-main}"
KEEP_BACKUPS="${KEEP_BACKUPS:-5}"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "ERROR: Another backend deployment or rollback is already in progress ($LOCK_FILE)" >&2
  exit 1
fi

TS="$(date +%F-%H%M%S)"
BACKUP_DIR="$BACKUP_ROOT/$TS"
BACKUP_TAR="$BACKUP_DIR/backend-backup.tar.gz"
DEPLOY_STARTED=0

rollback_on_failure() {
  local exit_code=$?
  if [ "$exit_code" -eq 0 ]; then
    return 0
  fi
  if [ "$DEPLOY_STARTED" -eq 1 ] && [ -f "$BACKUP_TAR" ] && [ -f "$ROLLBACK_SCRIPT" ]; then
    echo "ERROR: Backend deployment failed; invoking automatic rollback from $BACKUP_TAR..." >&2
    flock -u 9 || true
    exec 9>&- || true
    BACKUP_TAR="$BACKUP_TAR" bash "$ROLLBACK_SCRIPT" || echo "CRITICAL: Automatic backend rollback failed!" >&2
  else
    echo "ERROR: Pre-deployment backup or pull aborted before service modification." >&2
  fi
  exit "$exit_code"
}
trap rollback_on_failure EXIT

echo "[1/5] Backing up backend and preserving EC2 lockfile..."
mkdir -p "$BACKUP_DIR"
tar -czf "$BACKUP_TAR" -C "$PROJECT_ROOT" backend
tar -tzf "$BACKUP_TAR" >/dev/null

if [ -f "$PROJECT_ROOT/frontend/package-lock.json" ]; then
  git -C "$PROJECT_ROOT" diff frontend/package-lock.json > "$BACKUP_DIR/ec2-package-lock.patch" || true
  cp -a "$PROJECT_ROOT/frontend/package-lock.json" "$BACKUP_DIR/ec2-frontend-package-lock.json.bak"
  git -C "$PROJECT_ROOT" checkout -- frontend/package-lock.json
fi

echo "[2/5] Pulling latest code ($TARGET_BRANCH)..."
DEPLOY_STARTED=1
git -C "$PROJECT_ROOT" pull --ff-only origin "$TARGET_BRANCH"

echo "[3/5] Installing backend production dependencies..."
mkdir -p "$BACKEND_DIR/uploads"
cd "$BACKEND_DIR"
npm ci --omit=dev

echo "[4/5] Reloading $PM2_APP..."
if pm2 describe "$PM2_APP" >/dev/null 2>&1; then
  pm2 reload "$PM2_APP" --update-env
else
  pm2 start "$BACKEND_DIR/index.js" --name "$PM2_APP" --cwd "$BACKEND_DIR" --update-env
fi

echo "[5/5] Verifying backend health..."
attempt=1
healthy=0
while [ "$attempt" -le "$HEALTH_RETRIES" ]; do
  if curl -sf --max-time 3 "http://127.0.0.1:$BACKEND_PORT/api/categories" >/dev/null; then
    healthy=1
    break
  fi
  sleep "$HEALTH_DELAY"
  attempt=$((attempt + 1))
done

if [ "$healthy" -ne 1 ]; then
  echo "ERROR: Backend health check failed on http://127.0.0.1:$BACKEND_PORT/api/categories" >&2
  exit 1
fi

pm2 save
pm2 list

# Prune old backend backups beyond KEEP_BACKUPS to prevent unbounded disk growth
if [ -d "$BACKUP_ROOT" ]; then
  idx=0
  while IFS= read -r old_backup; do
    [ -n "$old_backup" ] || continue
    idx=$((idx + 1))
    if [ "$idx" -le "$KEEP_BACKUPS" ]; then
      continue
    fi
    rm -rf "$old_backup"
  done < <(ls -1dt "$BACKUP_ROOT"/20* 2>/dev/null || true)
fi

echo "Backend deployed successfully (backup: $BACKUP_TAR)"
