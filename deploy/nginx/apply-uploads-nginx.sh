#!/usr/bin/env bash
set -Eeuo pipefail

UPLOADS_DIR="${UPLOADS_DIR:-/home/ubuntu/zayan-classic-project/backend/uploads}"
DOMAIN="${DOMAIN:-zayanclassic.com}"

ACTIVE_CONF=""
while IFS= read -r candidate; do
  [ -n "$candidate" ] || continue
  if sudo grep -q "$DOMAIN" "$candidate" 2>/dev/null && sudo grep -q "listen 443" "$candidate" 2>/dev/null; then
    ACTIVE_CONF="$(readlink -f "$candidate" 2>/dev/null || echo "$candidate")"
    break
  fi
done < <(find -L /etc/nginx/sites-enabled /etc/nginx/conf.d -maxdepth 2 -type f 2>/dev/null || true)

if [ -z "$ACTIVE_CONF" ] || [ ! -f "$ACTIVE_CONF" ]; then
  echo "ERROR: Could not locate active 443 SSL Nginx config for $DOMAIN under /etc/nginx/sites-enabled or /etc/nginx/conf.d" >&2
  exit 1
fi

echo "Active SSL Nginx config: $ACTIVE_CONF"

if [ ! -d "$UPLOADS_DIR" ]; then
  echo "ERROR: Uploads directory does not exist: $UPLOADS_DIR" >&2
  exit 1
fi

# Verify www-data traversal & read permissions
sudo -u www-data test -x "$UPLOADS_DIR" || { echo "ERROR: www-data lacks +x traversal on $UPLOADS_DIR" >&2; exit 1; }
SAMPLE_IMG="$(find "$UPLOADS_DIR" -type f | head -n 1 || true)"
if [ -n "$SAMPLE_IMG" ]; then
  sudo -u www-data test -r "$SAMPLE_IMG" || { echo "ERROR: www-data cannot read $SAMPLE_IMG" >&2; exit 1; }
fi

BACKUP_CONF="${ACTIVE_CONF}.bak.$(date +%F-%H%M%S)"
sudo cp "$ACTIVE_CONF" "$BACKUP_CONF"
echo "Backed up Nginx config to $BACKUP_CONF"

MODIFIED=0
rollback_nginx() {
  local exit_code=$?
  if [ "$exit_code" -eq 0 ] || [ "$MODIFIED" -eq 0 ]; then
    return 0
  fi
  echo "ERROR: Rolling back Nginx config to $BACKUP_CONF..." >&2
  sudo cp "$BACKUP_CONF" "$ACTIVE_CONF" || true
  sudo nginx -t && sudo systemctl reload nginx || true
  exit "$exit_code"
}
trap rollback_nginx EXIT

MODIFIED=1

sudo node -e '
const fs = require("fs");
const confPath = process.argv[1];
const uploadsDir = process.argv[2];
let conf = fs.readFileSync(confPath, "utf8");
const replacement = `    location ^~ /uploads/ {
        alias ${uploadsDir}/;
        autoindex off;
        access_log off;
        add_header Cache-Control "public, max-age=31536000, immutable";
        add_header X-Content-Type-Options "nosniff" always;
        limit_except GET HEAD { deny all; }
    }`;

const headerRegex = /^[ \t]*location\s+(?:\^~\s+)?\/uploads\/?\s*\{/gm;
const ranges = [];
let match;
while ((match = headerRegex.exec(conf)) !== null) {
  let depth = 1;
  let i = match.index + match[0].length;
  while (i < conf.length && depth > 0) {
    if (conf[i] === "{") depth++;
    else if (conf[i] === "}") depth--;
    i++;
  }
  if (depth !== 0) {
    throw new Error("Unbalanced braces while parsing location /uploads block");
  }
  ranges.push([match.index, i]);
  headerRegex.lastIndex = i;
}

if (ranges.length === 0) {
  throw new Error("Could not find existing location /uploads block to patch");
}

for (let idx = ranges.length - 1; idx >= 0; idx--) {
  const [start, end] = ranges[idx];
  conf = conf.slice(0, start) + replacement + conf.slice(end);
}
fs.writeFileSync(confPath, conf, "utf8");
' "$ACTIVE_CONF" "$UPLOADS_DIR"

sudo nginx -t
sudo systemctl reload nginx

# 1. Verify sample image returns 200 with immutable Cache-Control
if [ -n "$SAMPLE_IMG" ]; then
  REL_SAMPLE="${SAMPLE_IMG#$UPLOADS_DIR}"
  SAMPLE_HDRS="$(curl -sI --max-time 5 "https://$DOMAIN/uploads$REL_SAMPLE")"
  echo "$SAMPLE_HDRS" | grep -qiE "^HTTP/[0-9.]+ 200" || {
    echo "ERROR: Sample image did not return 200: https://$DOMAIN/uploads$REL_SAMPLE" >&2
    exit 1
  }
  echo "$SAMPLE_HDRS" | grep -qiE "^cache-control:.*immutable" || {
    echo "ERROR: Sample image missing immutable Cache-Control" >&2
    exit 1
  }
fi

# 2. Verify missing image returns 404 without immutable caching
MISSING_HDRS="$(curl -sI --max-time 5 "https://$DOMAIN/uploads/nonexistent-check-404.jpg")"
echo "$MISSING_HDRS" | grep -qiE "^HTTP/[0-9.]+ 404" || {
  echo "ERROR: Missing image did not return 404" >&2
  exit 1
}
if echo "$MISSING_HDRS" | grep -qi "immutable"; then
  echo "ERROR: 404 response unexpectedly received immutable Cache-Control" >&2
  exit 1
fi

# 3. Verify path traversal using curl --path-as-is is denied (403/404)
TRAVERSAL_HDRS="$(curl --path-as-is -sI --max-time 5 "https://$DOMAIN/uploads/../.env")"
echo "$TRAVERSAL_HDRS" | grep -qiE "^HTTP/[0-9.]+ (403|404)" || {
  echo "ERROR: Path traversal check did not return 403 or 404" >&2
  exit 1
}

echo "Nginx /uploads/ patch applied and verified successfully."
