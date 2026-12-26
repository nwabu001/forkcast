#!/usr/bin/env bash
# Run once inside the "forkcast" Sprite (fly sprites console -s forkcast), from the repository folder.
# It installs Forkcast, builds the dashboard and registers two services:
#   http  → :8080, the private dashboard (org-only URL)
#   share → :8081, the public read-only share pages
# No API key is needed here: Anthropic, GitHub and the Sprites API are reached through Sprites connectors.
set -euo pipefail
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"

need_node() { command -v node >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 && +process.versions.node.split(".")[1] >= 18 || +process.versions.node.split(".")[0] > 22 ? 0 : 1)'; }
if ! need_node; then
  echo "Forkcast needs Node.js 22.18 or newer. Installing with mise…"
  command -v mise >/dev/null || curl -fsSL https://mise.run | sh
  export PATH="$HOME/.local/bin:$PATH"
  mise use -g node@22
  eval "$(mise activate bash)"
fi
node -v

npm ci --no-audit --no-fund
npm run build

PUBLIC_URL="${FORKCAST_PUBLIC_URL:-}"
if [ -z "$PUBLIC_URL" ]; then
  echo
  echo "Tip: set FORKCAST_PUBLIC_URL to the share service's public URL (https://share--forkcast--default--<org>.sprites.app)"
  echo "     so pull requests and issue comments link to the replay. You can re-run this script later."
fi

sprite-env service register http --port 8080 --protocol http --restart always --cwd "$APP_DIR" \
  --env FORKCAST_DRIVER=sprites --env FORKCAST_MODEL=anthropic --env FORKCAST_DATA="$APP_DIR/.data" \
  --env FORKCAST_ROLE=engine --env PORT=8080 --env FORKCAST_PUBLIC_URL="$PUBLIC_URL" \
  --description "Forkcast dashboard and engine" -- node server/index.ts

# The public share pages run as their own read-only process on :8081, with their own URL.
sprite-env service register share --port 8081 --protocol http --restart always --cwd "$APP_DIR" \
  --env FORKCAST_ROLE=share --env FORKCAST_DRIVER=sprites --env FORKCAST_MODEL=anthropic --env FORKCAST_DATA="$APP_DIR/.data" \
  --env SHARE_PORT=8081 --env FORKCAST_PUBLIC_URL="$PUBLIC_URL" --description "Forkcast public share pages" -- node server/index.ts

echo
echo "Forkcast is running. Check it with: curl -s localhost:8080/healthz"
echo "Make only the share pages public:   fly sprites config update -o <org> forkcast --public-service share"
