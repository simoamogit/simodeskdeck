#!/usr/bin/env bash
# Permette al tuo utente di creare mouse/tastiera virtuali (/dev/uinput).
set -euo pipefail
echo uinput | sudo tee /etc/modules-load.d/deskdeck-uinput.conf >/dev/null
sudo modprobe uinput
echo 'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"' \
  | sudo tee /etc/udev/rules.d/70-deskdeck-uinput.rules >/dev/null
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=misc --action=add
sleep 1
ls -l /dev/uinput
if [ -w /dev/uinput ]; then
  echo "OK: /dev/uinput è scrivibile dal tuo utente."
else
  echo "ATTENZIONE: /dev/uinput non è ancora scrivibile. Prova a uscire e rientrare dalla sessione."
fi
