#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "=== DeskDeck — Setup Debian / KDE Plasma Wayland ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[!] Node.js non trovato. Installa Node.js >= 20:"
  echo "    sudo apt update && sudo apt install -y nodejs npm"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "[!] Node.js $NODE_MAJOR rilevato, consigliato >= 20."
fi

echo "[1/3] Installazione dipendenze di sistema Debian..."
sudo apt update
sudo apt install -y \
  python3 python3-evdev \
  wl-clipboard \
  poppler-utils \
  playerctl \
  brightnessctl \
  power-profiles-daemon \
  qt6-tools-dev-tools \
  libnotify-bin \
  wmctrl \
  cups-client

echo "[2/3] Installazione dipendenze Node.js e compilazione TypeScript..."
npm install
npm run build

echo "[3/3] Permessi eseguibili agli script..."
chmod +x run.sh setup-debian.sh setup-uinput.sh install-service.sh uninstall-service.sh scripts/uinput_worker.py

echo ""
echo "Setup base completato!"
echo "Prossimi passi:"
echo "  1. Abilita mouse e tastiera virtuali (una volta sola):"
echo "       ./setup-uinput.sh"
echo "     (se aggiunto al gruppo 'input', riavvia o fai logout/login)"
echo "  2. Avvia DeskDeck e inquadra il QR code dal telefono:"
echo "       ./run.sh"
echo "  3. (Opzionale) Avvio automatico all'accesso su Debian:"
echo "       ./install-service.sh"
