#!/usr/bin/env bash
# Avvia DeskDeck automaticamente ad ogni accesso a KDE, senza terminale.
#   ./install-service.sh              servizio systemd utente (consigliato)
#   ./install-service.sh --autostart  alternativa: avvio automatico di KDE
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
[ -x "$DIR/.venv/bin/python" ] || { echo "Prima esegui ./setup.sh"; exit 1; }
UNIT_DIR="$HOME/.config/systemd/user"
AUTO="$HOME/.config/autostart/deskdeck.desktop"
APPS="$HOME/.local/share/applications"
mkdir -p "$UNIT_DIR" "$APPS"

# voce di menu per rivedere il QR code in qualsiasi momento
cat > "$APPS/deskdeck-qr.desktop" <<EOT
[Desktop Entry]
Type=Application
Name=DeskDeck: collega un telefono
Comment=Mostra il QR code e il PIN per abbinare un telefono
Exec="$DIR/.venv/bin/python" -m deskdeck.qr
Path=$DIR
Icon=smartphone
Terminal=false
Categories=Utility;
EOT

systemctl --user disable --now deskdeck.service 2>/dev/null || true
rm -f "$AUTO"

if [ "${1:-}" = "--autostart" ]; then
  mkdir -p "$(dirname "$AUTO")"
  cat > "$AUTO" <<EOT
[Desktop Entry]
Type=Application
Name=DeskDeck
Exec="$DIR/.venv/bin/python" -m deskdeck
Path=$DIR
Terminal=false
X-KDE-autostart-after=panel
EOT
  echo "Avvio automatico di KDE configurato: DeskDeck partirà al prossimo accesso."
  echo "Per avviarlo subito: nohup \"$DIR/run.sh\" >/dev/null 2>&1 &"
  exit 0
fi

cat > "$UNIT_DIR/deskdeck.service" <<EOT
[Unit]
Description=DeskDeck - controllo del PC dal telefono
After=graphical-session.target
PartOf=graphical-session.target
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=$DIR
ExecStart="$DIR/.venv/bin/python" -m deskdeck
Restart=on-failure
RestartSec=10
Environment=PYTHONUNBUFFERED=1

[Install]
WantedBy=graphical-session.target
EOT
systemctl --user daemon-reload
systemctl --user enable --now deskdeck.service
sleep 3
systemctl --user --no-pager status deskdeck.service | head -12 || true
echo
echo "Fatto. DeskDeck si avvierà da solo ad ogni accesso."
echo "  Stato:      systemctl --user status deskdeck"
echo "  Log:        journalctl --user -u deskdeck -f"
echo "  Riavvio:    systemctl --user restart deskdeck"
echo "  Fermarlo:   systemctl --user stop deskdeck   (prima di usare ./run.sh a mano)"
