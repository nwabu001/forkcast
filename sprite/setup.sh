#!/usr/bin/env bash
# Run once inside the "forkcast" Sprite (fly sprites console -s forkcast), from the repository folder.
# It installs Forkcast, builds the dashboard and registers one service:
#   http  → :8080, the private dashboard (org-only URL)
# With FORKCAST_SHARE_SERVICE=1 it also registers:
#   share → :8081, public read-only share pages. Every visit wakes the Sprite and uses credit, so on a free plan
#           publish a static replay instead: npm run forkcast -- export <id> --out replay
# Model: FORKCAST_MODEL=openrouter (default) or gemini, and optionally FORKCAST_MODEL_ID.
# The model and GitHub are reached through Sprites connectors, so their keys aren't here. Save the limited Sprites token first,
# with sprite/set-token.ps1 on your own computer.
set -euo pipefail
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
TOKEN_FILE="${SPRITES_TOKEN_FILE:-$HOME/.forkcast/sprites-token}"
[ -r "$TOKEN_FILE" ] || { echo "No Sprites token at $TOKEN_FILE. Run sprite/set-token.ps1 on your computer first."; exit 1; }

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

MODEL="${FORKCAST_MODEL:-openrouter}"
MODEL_ENV=(--env FORKCAST_MODEL="$MODEL" --env FORKCAST_MAX_SPRITES="${FORKCAST_MAX_SPRITES:-3}")
[ -n "${FORKCAST_MODEL_ID:-}" ] && MODEL_ENV+=(--env FORKCAST_MODEL_ID="$FORKCAST_MODEL_ID")
PUBLIC_URL="${FORKCAST_PUBLIC_URL:-}"
if [ -z "$PUBLIC_URL" ]; then
  echo
  echo "Tip: set FORKCAST_PUBLIC_URL to the address the replay will have (such as https://<project>.pages.dev)"
  echo "     so pull requests and issue comments link to the replay. You can re-run this script later."
fi

sprite-env service register http --port 8080 --protocol http --restart always --cwd "$APP_DIR" \
  --env FORKCAST_DRIVER=sprites "${MODEL_ENV[@]}" --env FORKCAST_DATA="$APP_DIR/.data" \
  --env SPRITES_TOKEN_FILE="$TOKEN_FILE" --env FORKCAST_ROLE=engine --env PORT=8080 --env FORKCAST_PUBLIC_URL="$PUBLIC_URL" \
  --description "Forkcast dashboard and engine" -- node server/index.ts

if [ "${FORKCAST_SHARE_SERVICE:-0}" = 1 ]; then
# The public share pages run as their own read-only process on :8081, with their own URL.
sprite-env service register share --port 8081 --protocol http --restart always --cwd "$APP_DIR" \
  --env FORKCAST_ROLE=share --env FORKCAST_DRIVER=sprites "${MODEL_ENV[@]}" --env FORKCAST_DATA="$APP_DIR/.data" \
  --env SHARE_PORT=8081 --env FORKCAST_PUBLIC_URL="$PUBLIC_URL" --description "Forkcast public share pages" -- node server/index.ts
echo "Make only the share pages public:   fly sprites config update -o <org> forkcast --public-service share"
fi

echo
echo "Forkcast is running. Check it with: curl -s localhost:8080/healthz"
echo "Keep the dashboard private: anyone who can open it can use your model allowance."
