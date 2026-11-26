#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
NODE_BIN="$(command -v node)"
SERVICE_DIR="$HOME/.config/systemd/user"
SERVICE_FILE="$SERVICE_DIR/deskdeck.service"

if [ ! -f "$APP_DIR/dist/server.js" ]; then
  echo "[DeskDeck] Compilazione dist/server.js..."
  (cd "$APP_DIR" && npm run build)
fi

mkdir -p "$SERVICE_DIR"

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=DeskDeck — Telecomando e strumenti PC via rete locale
After=graphical-session.target network-online.target
PartOf=graphical-session.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$NODE_BIN $APP_DIR/dist/server.js
Restart=on-failure
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=graphical-session.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now deskdeck.service

echo ""
echo "[OK] Servizio utente 'deskdeck.service' installato e avviato."
echo "Comandi utili:"
echo "  Stato e QR : journalctl --user -u deskdeck -n 45 --no-pager"
echo "  Riavvio    : systemctl --user restart deskdeck"
echo "  Rimozione  : ./uninstall-service.sh"
