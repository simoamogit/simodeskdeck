#!/usr/bin/env bash
# Installa le dipendenze di sistema e crea l'ambiente virtuale Python.
set -euo pipefail
cd "$(dirname "$0")"
sudo apt install -y python3-venv libglib2.0-bin build-essential python3-dev wl-clipboard libnotify-bin
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt
echo
echo "Fatto. Avvia DeskDeck con: ./run.sh"
