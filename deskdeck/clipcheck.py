"""Diagnostica degli appunti: python -m deskdeck.clipcheck"""
import json
import shutil
import subprocess

from .clipboard import KLIPPER, _busctl, klipper_iface


def main():
    print("== Klipper (D-Bus) ==")
    try:
        iface = klipper_iface()
        print("interfaccia:", iface)
        if iface:
            items = json.loads(_busctl("--json=short", "call", *KLIPPER, iface, "getClipboardHistoryMenu"))["data"][0]
            print(f"{len(items)} elementi nella cronologia")
            for i in items[:3]:
                print("  -", repr(i[:60]))
    except Exception as exc:
        print("non disponibile:", exc)
    print("\n== wl-paste --watch ==")
    if not shutil.which("wl-paste"):
        print("wl-clipboard non installato")
    else:
        p = subprocess.run(["timeout", "1.5", "wl-paste", "--watch", "true"], capture_output=True, text=True)
        print(p.stderr.strip() or "ok (nessun errore)")


if __name__ == "__main__":
    main()
