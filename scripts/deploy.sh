#!/usr/bin/env bash
# Deploy ttsbrowser to VPS
# Usage: ./scripts/deploy.sh [user@host]
set -euo pipefail

HOST="${1:-}"
if [[ -z "$HOST" ]]; then
  # Read from ~/ali.sh if available
  if [[ -f ~/ali.sh ]]; then
    source ~/ali.sh
    HOST="${VPS_HOST:-}"
  fi
fi
if [[ -z "$HOST" ]]; then
  echo "Usage: $0 user@host" >&2
  exit 1
fi

REMOTE_DIR="/var/www/ttsbrowser"
MODEL_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kitten-nano-en-v0_1-fp16.tar.bz2"

echo "==> Syncing files to $HOST:$REMOTE_DIR …"
rsync -az --exclude node_modules --exclude models --exclude .git \
  ./ "${HOST}:${REMOTE_DIR}/"

echo "==> Installing dependencies …"
ssh "$HOST" bash -s << EOF
  set -e
  cd "$REMOTE_DIR"
  npm install --omit=dev

  # Download model if missing
  if [[ ! -d "models/kitten-nano-en-v0_1-fp16" ]]; then
    echo "Downloading TTS model (~25MB)…"
    which bzip2 &>/dev/null || apt-get install -y bzip2 -q
    mkdir -p models
    wget -q "$MODEL_URL" -O /tmp/kitten.tar.bz2
    tar xjf /tmp/kitten.tar.bz2 -C models/
    rm /tmp/kitten.tar.bz2
    echo "Model downloaded."
  fi

  # Start/restart with PM2 (port 3002 — 3000 is used by other apps on this VPS)
  if pm2 describe ttsbrowser &>/dev/null; then
    pm2 restart ttsbrowser --update-env
  else
    PORT=3002 pm2 start server.js --name ttsbrowser
    pm2 save
  fi

  pm2 status ttsbrowser
EOF

echo ""
echo "==> Deploy complete."
echo "    Check logs: ssh $HOST 'pm2 logs ttsbrowser'"
echo "    Test:       curl -s https://ttsbrowser.alirezaiyan.com/api/tts -X POST -H 'Content-Type: application/json' -d '{\"text\":\"hello world\"}' --output /tmp/test.wav && echo OK"
