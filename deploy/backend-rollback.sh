#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="${PROJECT_ROOT:-/home/ubuntu/zayan-classic-project}"
BACKEND_DIR="${BACKEND_DIR:-$PROJECT_ROOT/backend}"
LOCK_FILE="${LOCK_FILE:-$PROJECT_ROOT/.backend-deploy.lock}"
PM2_APP="${PM2_APP:-zayan-backend}"
BACKEND_PORT="${BACKEND_PORT:-5000}"
HEALTH_RETRIES="${HEALTH_RETRIES:-10}"
HEALTH_DELAY="${HEALTH_DELAY:-1}"
BACKUP_TAR="${BACKUP_TAR:-}"
ROLLBACK_COMMIT="${ROLLBACK_COMMIT:-}"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "ERROR: Another backend deployment or rollback is already in progress ($LOCK_FILE)" >&2
  exit 1
fi

if [ -z "$BACKUP_TAR" ] && [ -z "$ROLLBACK_COMMIT" ]; then
  echo "ERROR: Provide BACKUP_TAR=/path/to/backend-backup.tar.gz or ROLLBACK_COMMIT=<git-sha>" >&2
  exit 1
fi

cd "$BACKEND_DIR"

# Preserve live .env and uploads/
TMP_PRESERVE="$(mktemp -d)"
trap 'rm -rf "$TMP_PRESERVE"' EXIT
if [ -f "$BACKEND_DIR/.env" ]; then
  cp -a "$BACKEND_DIR/.env" "$TMP_PRESERVE/.env"
fi
if [ -d "$BACKEND_DIR/uploads" ]; then
  cp -a "$BACKEND_DIR/uploads" "$TMP_PRESERVE/uploads"
fi

if [ -n "$BACKUP_TAR" ]; then
  if [ ! -f "$BACKUP_TAR" ]; then
    echo "ERROR: Backup archive not found: $BACKUP_TAR" >&2
    exit 1
  fi
  echo "Restoring backend from archive $BACKUP_TAR (preserving live uploads/)..."
  tar -xzf "$BACKUP_TAR" --exclude='backend/uploads' --exclude='backend/uploads/*' -C "$PROJECT_ROOT"
else
  echo "Restoring backend to git commit $ROLLBACK_COMMIT..."
  git -C "$PROJECT_ROOT" checkout "$ROLLBACK_COMMIT" -- backend/
fi

if [ -f "$TMP_PRESERVE/.env" ]; then
  cp -a "$TMP_PRESERVE/.env" "$BACKEND_DIR/.env"
fi
if [ -d "$TMP_PRESERVE/uploads" ]; then
  mkdir -p "$BACKEND_DIR/uploads"
  cp -rn "$TMP_PRESERVE/uploads/." "$BACKEND_DIR/uploads/" 2>/dev/null || true
fi

cd "$BACKEND_DIR"
npm ci --omit=dev

if pm2 describe "$PM2_APP" >/dev/null 2>&1; then
  pm2 reload "$PM2_APP" --update-env
else
  pm2 start "$BACKEND_DIR/index.js" --name "$PM2_APP" --cwd "$BACKEND_DIR" --update-env
fi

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
  echo "ERROR: Backend rollback health check failed on http://127.0.0.1:$BACKEND_PORT/api/categories" >&2
  exit 1
fi

pm2 save
pm2 list
echo "Backend rollback complete."
