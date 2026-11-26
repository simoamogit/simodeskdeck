"""Mostra di nuovo il QR code di abbinamento: python -m deskdeck.qr"""
import argparse
import json
import sys
import time
import urllib.request

from . import notify
from .config import CONFIG_FILE


def default_port():
    try:
        return int(json.loads(CONFIG_FILE.read_text(encoding="utf-8")).get("port", 8000))
    except (OSError, ValueError):
        return 8000


def main():
    ap = argparse.ArgumentParser(prog="deskdeck.qr")
    ap.add_argument("--port", type=int, default=default_port())
    ap.add_argument("--light", action="store_true", help="QR per terminale con sfondo chiaro")
    args = ap.parse_args()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{args.port}/api/local/pairing", timeout=4) as r:
            data = json.load(r)
    except Exception as exc:
        msg = f"DeskDeck non risponde sulla porta {args.port}: {exc}"
        print(msg)
        notify.notify("DeskDeck non è in esecuzione", "Avvialo con ./run.sh oppure riavvia il servizio.", retries=2)
        time.sleep(1)
        return 1
    notify.write_qr_png(data["url"])
    if sys.stdout.isatty():
        notify.print_qr_terminal(data["url"], args.light)
        print(f"\n  Indirizzo: http://{data['ip']}:{data['port']}\n  PIN:       {data['pin']}\n")
    body = (f"Sul telefono apri http://{data['ip']}:{data['port']}\nPIN: {data['pin']}\n"
            f"Oppure inquadra il QR code.")
    notify.notify("Collega un telefono a DeskDeck", body, image=str(notify.QR_PATH),
                  actions={"show": "Mostra QR grande", "default": "Mostra QR grande"},
                  on_action=lambda _c: notify.open_image(notify.QR_PATH))
    time.sleep(0.5)
    if not sys.stdout.isatty():
        time.sleep(35)      # lascia vivo il processo finché la notifica può essere cliccata
    return 0


if __name__ == "__main__":
    sys.exit(main())
