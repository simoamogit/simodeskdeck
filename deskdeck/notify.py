"""QR code (PNG senza dipendenze) e notifiche desktop."""
import shutil
import struct
import subprocess
import threading
import time
import zlib
from pathlib import Path

import qrcode

CACHE = Path.home() / ".cache" / "deskdeck"
QR_PATH = CACHE / "pairing-qr.png"


def qr_matrix(text):
    qr = qrcode.QRCode(border=0, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(text)
    qr.make(fit=True)
    return qr.get_matrix()


def _chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_qr_png(text, path=QR_PATH, scale=10, border=4):
    """Scrive il QR come PNG in scala di grigi (nero su bianco)."""
    m = qr_matrix(text)
    n = len(m)
    size = (n + 2 * border) * scale
    white = b"\xff" * size
    raw = bytearray()
    for _ in range(border * scale):
        raw += b"\x00" + white
    for row in m:
        line = bytearray(b"\xff" * (border * scale))
        for dark in row:
            line += (b"\x00" if dark else b"\xff") * scale
        line += b"\xff" * (border * scale)
        raw += (b"\x00" + bytes(line)) * scale
    for _ in range(border * scale):
        raw += b"\x00" + white
    png = (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 0, 0, 0, 0))
           + _chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + _chunk(b"IEND", b""))
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)
    return path


def print_qr_terminal(text, light=False):
    qr = qrcode.QRCode(border=1)
    qr.add_data(text)
    qr.make()
    qr.print_ascii(invert=not light)


def open_image(path):
    for cmd in (["gio", "open", str(path)], ["xdg-open", str(path)]):
        if shutil.which(cmd[0]):
            p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, start_new_session=True)
            threading.Thread(target=p.wait, daemon=True).start()
            return


def _send_once(title, body, image, actions, timeout_ms):
    """Una prova di invio. Restituisce il nome dell'azione scelta ('' se nessuna). Solleva se fallisce."""
    if shutil.which("notify-send"):
        cmd = ["notify-send", "-a", "DeskDeck", "-u", "normal", "-t", str(timeout_ms)]
        if image:
            cmd += ["-h", f"string:image-path:{image}"]
        for key, label in (actions or {}).items():
            cmd += ["-A", f"{key}={label}"]
        if actions:
            cmd.append("--wait")
        cmd += [title, body]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_ms / 1000 + 15)
        if r.returncode != 0:
            raise RuntimeError(r.stderr.strip() or f"notify-send: codice {r.returncode}")
        return r.stdout.strip()
    args = ["busctl", "--user", "call", "org.freedesktop.Notifications", "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications", "Notify", "susssasa{sv}i",
            "DeskDeck", "0", "", title, body, "0"]
    args += ["1", "image-path", "s", str(image)] if image else ["0"]
    args.append(str(timeout_ms))
    r = subprocess.run(args, capture_output=True, text=True, timeout=10)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip() or f"busctl: codice {r.returncode}")
    return ""


def notify(title, body, image=None, actions=None, on_action=None, timeout_ms=30000, retries=10):
    """Invia una notifica senza bloccare. Riprova per qualche secondo se il servizio notifiche
    non è ancora pronto (accade subito dopo il login)."""
    def worker():
        for _ in range(retries):
            try:
                choice = _send_once(title, body, image, actions, timeout_ms)
                if choice and on_action:
                    on_action(choice)
                return
            except Exception as exc:
                last = exc
                time.sleep(2)
        print(f"[notifica] non inviata: {last}", flush=True)
    threading.Thread(target=worker, daemon=True).start()
