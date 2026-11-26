import argparse
import re
import socket
import sys
import threading
import time

import uvicorn

from . import IMPORTED_ENV, notify, server


def local_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # nessun pacchetto viene inviato
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def device_name(user_agent: str) -> str:
    m = re.search(r"Android [\d.]+; ([^)]+)\)", user_agent)
    if m:
        return m.group(1).strip()
    return "iPhone" if "iPhone" in user_agent else "un dispositivo"


def main():
    ap = argparse.ArgumentParser(prog="deskdeck")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--light", action="store_true", help="QR per terminale con sfondo chiaro")
    ap.add_argument("--no-notify", action="store_true", help="non inviare notifiche desktop")
    args = ap.parse_args()
    ip = local_ip()
    server.advertise.update(ip=ip, port=args.port)
    server.cfg.data["port"] = args.port
    server.cfg.save()
    tty = sys.stdout.isatty()

    def url_for(pin):
        return f"http://{ip}:{args.port}/?pin={pin}"

    def show(pin: str):
        notify.write_qr_png(url_for(pin))
        if tty:
            print("\nPer abbinare un telefono inquadra il QR code (stessa rete Wi-Fi):\n")
            notify.print_qr_terminal(url_for(pin), args.light)
            print(f"\n  Indirizzo: http://{ip}:{args.port}")
            print(f"  PIN:       {pin}\n")
        else:
            print("[abbinamento] PIN rinnovato (usa 'python -m deskdeck.qr' per vederlo)", flush=True)

    def on_paired(user_agent: str):
        name = device_name(user_agent)
        print(f"[abbinamento] collegato: {name}", flush=True)
        if not args.no_notify:
            notify.notify("Telefono collegato", f"{name} ora può controllare questo PC.", timeout_ms=8000)

    def on_started():
        pin = server.pairing.pin
        paired = len(server.cfg.data["tokens"])
        body = (f"Sul telefono apri http://{ip}:{args.port}\nPIN: {pin}\nOppure inquadra il QR code.\n"
                f"Telefoni già collegati: {paired}")
        notify.notify("DeskDeck è attivo", body, image=str(notify.QR_PATH),
                      actions={"show": "Mostra QR grande", "default": "Mostra QR grande"},
                      on_action=lambda _choice: notify.open_image(notify.QR_PATH))

    server.pairing.on_new_pin = show
    server.pairing.on_paired = on_paired
    n = server.catalog.scan()
    print(f"DeskDeck: {n} app trovate. Dispositivi già abbinati: {len(server.cfg.data['tokens'])}", flush=True)
    print(f"Variabili di sessione importate: {IMPORTED_ENV or 'nessuna'}", flush=True)
    server.pairing.rotate()

    srv = uvicorn.Server(uvicorn.Config(server.app, host=args.host, port=args.port, log_level="warning"))

    def watch_start():
        for _ in range(300):
            if srv.started:
                print(f"[avvio] DeskDeck in ascolto su http://{ip}:{args.port}", flush=True)
                if not args.no_notify:
                    on_started()
                return
            time.sleep(0.1)

    threading.Thread(target=watch_start, daemon=True).start()
    try:
        srv.run()
    except SystemExit:
        pass
    if not srv.started and not args.no_notify:
        notify.notify("DeskDeck non è partito",
                      f"Controlla che la porta {args.port} sia libera (un'altra copia in esecuzione?).",
                      timeout_ms=15000, retries=3)
        time.sleep(3)
        sys.exit(1)


if __name__ == "__main__":
    main()
