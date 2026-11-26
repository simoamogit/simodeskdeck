#!/usr/bin/env bash
set -euo pipefail

SERVICE_FILE="$HOME/.config/systemd/user/deskdeck.service"

systemctl --user disable --now deskdeck.service 2>/dev/null || true
rm -f "$SERVICE_FILE"
systemctl --user daemon-reload

echo "[OK] Servizio 'deskdeck.service' rimosso."
