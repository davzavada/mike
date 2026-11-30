#!/usr/bin/env bash
# Save this deployment's Google OAuth client and Google Picker key and restart
# the backend, so the Google Drive connector can be added and files picked
# from Drive (docs/google-workspace.md). The secret and the key are read
# without being shown and are written only to the compose-root .env.
#
# Usage: deploy/proxmox/set-google-oauth.sh
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
if [ ! -f .env ]; then
  echo "no .env here: run deploy/proxmox/init-env.sh first" >&2
  exit 1
fi

read -r -p "Google OAuth client ID: " client_id
read -r -s -p "Google OAuth client secret (not shown): " client_secret
echo
read -r -s -p "Google Picker API key (not shown): " picker_key
echo
read -r -p "Google Cloud project number: " project_number

case "$client_id" in
  *.apps.googleusercontent.com) ;;
  *)
    echo "that does not look like a client ID (…apps.googleusercontent.com)" >&2
    exit 1
    ;;
esac
if [ -z "$client_secret" ] || [ -z "$picker_key" ] \
  || printf '%s' "$client_id$client_secret$picker_key" | grep -q '[[:space:]]'; then
  echo "the client ID, secret and API key must be non-empty and contain no spaces" >&2
  exit 1
fi
case "$project_number" in
  ''|*[!0-9]*)
    echo "the project number is digits only (Cloud Console → project settings)" >&2
    exit 1
    ;;
esac

umask 077
tmp="$(mktemp .env.XXXXXX)"
grep -vE '^GOOGLE_(MCP_OAUTH_CLIENT_(ID|SECRET)|DRIVE_PICKER_(API_KEY|APP_ID))=' .env > "$tmp" || true
{
  echo "GOOGLE_MCP_OAUTH_CLIENT_ID=$client_id"
  echo "GOOGLE_MCP_OAUTH_CLIENT_SECRET=$client_secret"
  echo "GOOGLE_DRIVE_PICKER_API_KEY=$picker_key"
  echo "GOOGLE_DRIVE_PICKER_APP_ID=$project_number"
} >> "$tmp"
chmod 600 "$tmp"
mv "$tmp" .env

docker compose up -d --no-deps --force-recreate backend
echo "saved; the backend restarted with the Google client"
