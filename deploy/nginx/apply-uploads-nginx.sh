#!/usr/bin/env bash
set -Eeuo pipefail

UPLOADS_DIR="${UPLOADS_DIR:-/home/ubuntu/zayan-classic-project/backend/uploads}"
DOMAIN="${DOMAIN:-zayanclassic.com}"

ACTIVE_CONF="$(sudo grep -rl "$DOMAIN" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ 2>/dev/null | xargs -r sudo grep -l "listen 443" | head -n 1)"
if [ -z "$ACTIVE_CONF" ] || [ ! -f "$ACTIVE_CONF" ]; then
  echo "ERROR: Could not locate active 443 SSL Nginx config for $DOMAIN" >&2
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

rollback_nginx() {
  echo "ERROR: Rolling back Nginx config to $BACKUP_CONF..." >&2
  sudo cp "$BACKUP_CONF" "$ACTIVE_CONF"
  sudo nginx -t && sudo systemctl reload nginx || true
  exit 1
}
trap rollback_nginx ERR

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

# Verify missing image NEVER gets immutable caching
MISSING_HDRS="$(curl -sI --max-time 5 "https://$DOMAIN/uploads/nonexistent-check-404.jpg")"
echo "$MISSING_HDRS" | grep -qi "404"
if echo "$MISSING_HDRS" | grep -qi "immutable"; then
  echo "ERROR: 404 response unexpectedly received immutable Cache-Control" >&2
  exit 1
fi

echo "Nginx /uploads/ patch applied and verified successfully."
