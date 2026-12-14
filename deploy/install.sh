#!/usr/bin/env bash
#
# Email verifier: install or update on the shared Ubuntu box. Safe to re-run; re-running is how
# you redeploy. Run as root from the synced checkout (deploy/deploy.sh does both steps):
#
#   sudo bash /var/www/HoneyTrap/EmailVerifier/deploy/install.sh --domain verify.example.com --email you@example.com
#
# It installs no system packages and touches no other app: it writes its own user, data dir,
# env file, unit and nginx site, reloads (never restarts) nginx, and refuses a busy port.
#   --domain <fqdn>   public hostname (remembered in the env file after the first run)
#   --email <addr>    Let's Encrypt contact (only needed the first time a cert is issued)
#   --no-ssl          skip certbot (DNS not pointed here yet)
#   --yes             never prompt

set -euo pipefail

SERVICE=email-verifier; APP_USER=verifier
APP_DIR=/var/www/HoneyTrap/EmailVerifier; DATA_DIR=/var/lib/email-verifier; ENV_FILE=/etc/email-verifier.env
PORT=4110; NGINX_SITE=email-verifier
DOMAIN=""; LE_EMAIL=""; DO_SSL=1

step() { printf '\n==> %s\n' "$*"; }
ok()   { printf '    ok: %s\n' "$*"; }
die()  { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:?}"; shift 2 ;;
    --email) LE_EMAIL="${2:?}"; shift 2 ;;
    --no-ssl) DO_SSL=0; shift ;;
    --yes|-y) shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown flag: $1" ;;
  esac
done

step "Preflight"
[[ $EUID -eq 0 ]] || die "run as root"
[[ -f $APP_DIR/server.js ]] || die "no checkout at $APP_DIR (run deploy/deploy.sh from a workstation)"
node_ver=$(node -v 2>/dev/null || echo v0)
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=5)?0:1)' \
  || die "node $node_ver is too old; node:sqlite needs 22.5+"
ok "node $node_ver"
if [[ -f $ENV_FILE ]]; then
  existing=$(sed -n 's/^BASE_URL=https\?:\/\///p' "$ENV_FILE" | head -1)
  [[ -n $DOMAIN ]] || DOMAIN="$existing"
fi
[[ -n $DOMAIN ]] || die "--domain is required on the first run"
if ss -lntp 2>/dev/null | grep -q "127.0.0.1:$PORT " && ! systemctl is-active --quiet "$SERVICE"; then
  die "port $PORT is held by something that is not $SERVICE"
fi
ok "deploying $DOMAIN on port $PORT"

step "User and directories"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR"
chown -R root:root "$APP_DIR"; chmod -R a+rX "$APP_DIR"
ok "$APP_USER, $DATA_DIR"

step "Environment ($ENV_FILE)"
scheme=https; [[ $DO_SSL -eq 1 ]] || scheme=http
if [[ ! -f $ENV_FILE ]]; then
  ip4=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="src") print $(i+1)}')
  helo=$(dig +short -x "$ip4" 2>/dev/null | sed 's/\.$//' | head -1)
  cat > "$ENV_FILE" <<EOF
# Email verifier. Read by systemd; restart the service after editing.
PORT=$PORT
HOST=127.0.0.1
BASE_URL=$scheme://$DOMAIN
DB_PATH=$DATA_DIR/verifier.db
TRUST_PROXY=1
BRAND_NAME="Email Verifier"
CONTACT_EMAIL=
# The SMTP probe introduces itself with HELO; use the name this IP's PTR record gives.
PROBE_HELO=${helo:-$DOMAIN}
PROBE_MAIL_FROM=verify@${helo:-$DOMAIN}
STARTING_CREDIT_MICRO=100000
# Card top-ups; leave empty to keep them off. Sessions are tagged metadata.app=email_verifier.
STRIPE_SECRET_KEY=
# Filled in by: npm run webhook -- $ENV_FILE
STRIPE_WEBHOOK_SECRET=
SSA_UID=
EOF
  ok "wrote a new env file (HELO ${helo:-$DOMAIN})"
else
  sed -i "s#^BASE_URL=.*#BASE_URL=$scheme://$DOMAIN#" "$ENV_FILE"
  ok "kept the existing env file"
fi
chown root:"$APP_USER" "$ENV_FILE"; chmod 640 "$ENV_FILE"

step "systemd"
install -m 644 "$APP_DIR/deploy/email-verifier.service" "/etc/systemd/system/$SERVICE.service"
systemctl daemon-reload
systemctl enable --quiet "$SERVICE"
systemctl restart "$SERVICE"
for _ in $(seq 1 20); do curl -fs "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 0.5; done
curl -fs "http://127.0.0.1:$PORT/health" >/dev/null || { journalctl -u "$SERVICE" -n 30 --no-pager; die "service did not come up"; }
ok "$SERVICE is up on 127.0.0.1:$PORT"

step "nginx"
site=/etc/nginx/sites-available/$NGINX_SITE
if [[ ! -f $site ]] || ! grep -q "server_name $DOMAIN;" "$site"; then
  sed -e "s/__DOMAIN__/$DOMAIN/g" -e "s/__PORT__/$PORT/g" "$APP_DIR/deploy/nginx-site.conf" > "$site"
  ok "wrote $site"
else
  ok "kept $site (certbot may have edited it)"
fi
ln -sf "$site" "/etc/nginx/sites-enabled/$NGINX_SITE"
nginx -t 2>&1 | tail -1
systemctl reload nginx
ok "nginx reloaded"

if [[ $DO_SSL -eq 1 ]]; then
  step "TLS"
  if [[ -d /etc/letsencrypt/live/$DOMAIN ]]; then
    ok "certificate already issued"
  else
    command -v certbot >/dev/null || die "certbot is not installed"
    # The box's existing Let's Encrypt account is reused; --email only matters on a fresh box.
    certbot --nginx -d "$DOMAIN" --non-interactive --redirect ${LE_EMAIL:+--agree-tos -m "$LE_EMAIL"}
    sed -i "s#^BASE_URL=http://#BASE_URL=https://#" "$ENV_FILE" && systemctl restart "$SERVICE"
    ok "certificate issued"
  fi
fi

step "Done"
echo "    https://$DOMAIN/  ·  journalctl -u $SERVICE -f"
