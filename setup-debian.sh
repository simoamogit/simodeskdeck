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
  python3-dbus python3-gi python3-pyqt6 \
  wl-clipboard \
  poppler-utils \
  playerctl \
  brightnessctl \
  ddcutil \
  power-profiles-daemon \
  qt6-tools-dev-tools \
  libnotify-bin \
  wmctrl \
  cups-client \
  openssl \
  ffmpeg

echo "[*] Pacchetto opzionale per webcam virtuale dal telefono (v4l2loopback):"
sudo apt install -y v4l2loopback-dkms || echo "[!] v4l2loopback-dkms non installato (opzionale, serve solo per webcam virtuale)."

echo "[2/3] Installazione dipendenze Node.js e compilazione TypeScript..."
npm install
npm run build

echo "[3/3] Permessi eseguibili agli script..."
chmod +x run.sh setup-debian.sh setup-uinput.sh install-service.sh uninstall-service.sh \
  scripts/uinput_worker.py scripts/plasma_bridge.py scripts/overlay_worker.py

echo ""
echo "Setup base completato!"
echo "Prossimi passi:"
echo "  1. Abilita mouse e tastiera virtuali (una volta sola):"
echo "       ./setup-uinput.sh"
echo "     (se aggiunto al gruppo 'input', riavvia o fai logout/login)"
echo "  2. Avvia DeskDeck (HTTP o HTTPS per Webcam/Microfono/Air Mouse su Android):"
echo "       ./run.sh"
echo "       oppure: ./run.sh --https"
echo "  3. (Opzionale) Avvio automatico all'accesso su Debian:"
echo "       ./install-service.sh"
