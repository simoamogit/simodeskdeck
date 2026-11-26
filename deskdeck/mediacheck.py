"""Diagnostica della musica: python -m deskdeck.mediacheck"""
import json

from . import media


def main():
    print("== Lettori multimediali (MPRIS) ==")
    try:
        buses = media.list_players()
    except Exception as exc:
        print("D-Bus non raggiungibile:", exc)
        return
    if not buses:
        print("nessun lettore in esecuzione: avvia della musica (Spotify, Firefox, VLC, Elisa...) e riprova")
    for bus in buses:
        print("\n", bus)
        try:
            p = media._get_all(bus, media.IFACE)
        except Exception as exc:
            print("   lettura non riuscita:", exc)
            continue
        md = p.get("Metadata") or {}
        print("   stato:", p.get("PlaybackStatus"), "| posizione:", p.get("Position"), "| volume:", p.get("Volume"))
        for k in ("xesam:title", "xesam:artist", "xesam:album", "mpris:length", "mpris:artUrl", "mpris:trackid"):
            print(f"   {k}: {json.dumps(md.get(k), ensure_ascii=False)}")
        print("   comandi:", {k: p.get(k) for k in ("CanPlay", "CanPause", "CanGoNext", "CanGoPrevious", "CanSeek")})
    print("\n== Volume di sistema ==")
    print("strumento:", media.volume_tool(), "| valore:", media.sys_volume())


if __name__ == "__main__":
    main()
