#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f dist/server.js ]; then
  echo "[DeskDeck] Compilazione in corso..."
  npm run build
fi

exec node dist/server.js "$@"
