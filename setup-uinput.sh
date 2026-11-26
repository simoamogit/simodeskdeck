#!/usr/bin/env bash
set -euo pipefail

TARGET_USER="${SUDO_USER:-$USER}"

echo "=== DeskDeck — Configurazione /dev/uinput per $TARGET_USER ==="

echo 'uinput' | sudo tee /etc/modules-load.d/deskdeck-uinput.conf >/dev/null
sudo modprobe uinput

echo 'KERNEL=="uinput", MODE="0660", GROUP="input", OPTIONS+="static_node=uinput"' \
  | sudo tee /etc/udev/rules.d/99-deskdeck-uinput.rules >/dev/null

sudo udevadm control --reload-rules
sudo udevadm trigger /dev/uinput || true

if ! id -nG "$TARGET_USER" | grep -qw input; then
  sudo usermod -aG input "$TARGET_USER"
  echo "[!] Utente '$TARGET_USER' aggiunto al gruppo 'input'."
  echo "    Fai logout e login (oppure riavvia) per applicare il permesso."
else
  echo "[OK] Utente '$TARGET_USER' già nel gruppo 'input'."
fi

ls -l /dev/uinput || true
