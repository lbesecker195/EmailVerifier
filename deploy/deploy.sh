#!/usr/bin/env bash
#
# From a workstation: copy this checkout to the box and run the installer there.
#
#   deploy/deploy.sh --domain verify.example.com --email you@example.com   # first time
#   deploy/deploy.sh                                                         # every time after
#
# HOST defaults to the ssh alias actuallyHostThemAll. Flags pass through to install.sh.

set -euo pipefail
HOST=${HOST:-actuallyHostThemAll}
APP_DIR=/var/www/HoneyTrap/EmailVerifier
cd "$(dirname "$0")/.."

ssh "$HOST" "mkdir -p $APP_DIR"
rsync -az --delete \
  --exclude .git --exclude data --exclude node_modules --exclude .claude --exclude '*.db*' \
  ./ "$HOST:$APP_DIR/"
ssh "$HOST" "bash $APP_DIR/deploy/install.sh $*"
