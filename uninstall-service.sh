#!/usr/bin/env bash
# Rimuove l'avvio automatico di DeskDeck.
systemctl --user disable --now deskdeck.service 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/deskdeck.service" "$HOME/.config/autostart/deskdeck.desktop" \
      "$HOME/.local/share/applications/deskdeck-qr.desktop"
systemctl --user daemon-reload
echo "Avvio automatico rimosso."
