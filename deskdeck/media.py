"""Musica in riproduzione sul PC: lettura e controllo dei lettori MPRIS (D-Bus) e del volume di sistema."""
import asyncio
import hashlib
import ipaddress
import json
import re
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request
from collections import OrderedDict
from urllib.parse import unquote, urlparse

from .clipboard import _busctl

PREFIX = "org.mpris.MediaPlayer2."
PATH = "/org/mpris/MediaPlayer2"
IFACE = "org.mpris.MediaPlayer2.Player"
IFACE_ROOT = "org.mpris.MediaPlayer2"
PROPS = "org.freedesktop.DBus.Properties"
MAX_ART = 5_000_000
LOOPS = ("None", "Track", "Playlist")


# ---------- D-Bus ----------

def _unwrap(v):
    """busctl --json descrive ogni valore come {"type": ..., "data": ...}: lo riduce al valore semplice."""
    if isinstance(v, dict):
        if set(v) == {"type", "data"}:
            return _unwrap(v["data"])
        return {k: _unwrap(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_unwrap(x) for x in v]
    return v


def _get_all(bus, iface):
    out = _busctl("--json=short", "call", bus, PATH, PROPS, "GetAll", "s", iface)
    data = json.loads(out)["data"]
    return _unwrap(data[0] if isinstance(data, list) and data else data)


def list_players():
    try:
        names = [e.get("name", "") for e in json.loads(_busctl("--json=short", "list")) if isinstance(e, dict)]
    except (ValueError, RuntimeError):
        names = [ln.split()[0] for ln in _busctl("--no-legend", "list").splitlines() if ln.strip()]
    return sorted(n for n in names if n.startswith(PREFIX))


def _call(bus, method, *args):
    _busctl("call", bus, PATH, IFACE, method, *args)


def _set_prop(bus, prop, sig, value):
    _busctl("set-property", bus, PATH, IFACE, prop, sig, value)


# ---------- volume di sistema ----------

def _run(cmd, timeout=2.5):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout).strip() or f"{cmd[0]}: codice {r.returncode}")
    return r.stdout


def volume_tool():
    return "wpctl" if shutil.which("wpctl") else "pactl" if shutil.which("pactl") else None


def sys_volume():
    """(percentuale, muto) del dispositivo audio predefinito, oppure None."""
    tool = volume_tool()
    try:
        if tool == "wpctl":
            out = _run(["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"])
            m = re.search(r"Volume:\s*([\d.]+)", out)
            return (round(float(m.group(1)) * 100), "[MUTED]" in out) if m else None
        if tool == "pactl":
            vol = re.search(r"(\d+)%", _run(["pactl", "get-sink-volume", "@DEFAULT_SINK@"]))
            mute = "yes" in _run(["pactl", "get-sink-mute", "@DEFAULT_SINK@"]).lower()
            return (int(vol.group(1)), mute) if vol else None
    except (RuntimeError, ValueError, subprocess.SubprocessError, OSError):
        return None
    return None


def set_sys_volume(pct):
    pct = max(0, min(100, int(pct)))
    if volume_tool() == "wpctl":
        _run(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{pct}%"])
    else:
        _run(["pactl", "set-sink-volume", "@DEFAULT_SINK@", f"{pct}%"])


def toggle_sys_mute():
    if volume_tool() == "wpctl":
        _run(["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"])
    else:
        _run(["pactl", "set-sink-mute", "@DEFAULT_SINK@", "toggle"])


# ---------- copertine ----------

def _sniff(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"GIF8":
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _public_host(host):
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return False
    return bool(infos)


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        u = urlparse(newurl)
        if u.scheme not in ("http", "https") or not _public_host(u.hostname or ""):
            raise urllib.error.URLError("reindirizzamento non consentito")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_art(url):
    """Scarica o legge la copertina indicata dal lettore. Restituisce (bytes, mime) o None.
    Si accettano solo immagini vere (controllo sui primi byte) e dimensioni contenute."""
    u = urlparse(url)
    try:
        if u.scheme == "file":
            with open(unquote(u.path), "rb") as f:
                data = f.read(MAX_ART + 1)
        elif u.scheme in ("http", "https") and u.hostname and _public_host(u.hostname):
            opener = urllib.request.build_opener(_SafeRedirect)
            with opener.open(urllib.request.Request(url, headers={"User-Agent": "DeskDeck"}), timeout=5) as r:
                data = r.read(MAX_ART + 1)
        else:
            return None
    except (OSError, urllib.error.URLError, ValueError):
        return None
    mime = _sniff(data)
    return (data, mime) if mime and len(data) <= MAX_ART else None


# ---------- servizio ----------

def _text(v):
    if isinstance(v, list):
        return ", ".join(str(x) for x in v if x)
    return str(v) if v else ""


def _seconds(us):
    try:
        return max(0.0, float(us) / 1e6)
    except (TypeError, ValueError):
        return 0.0


class MediaService:
    def __init__(self):
        self.state = {"players": [], "active": None, "status": "Stopped", "error": None}
        self.on_change = None                    # async callable(state)
        self.has_subscribers = lambda: False
        self.selected = None
        self.active = None
        self._ident = {}
        self._art_urls = OrderedDict()           # id -> url
        self._art_cache = OrderedDict()          # url -> (bytes, mime)
        self._task = None
        self._sent = None                        # (chiave, posizione, istante) dell'ultimo invio
        self._sys = None
        self._sys_at = 0.0

    async def start(self):
        self._task = asyncio.create_task(self._poll())

    async def stop(self):
        if self._task:
            self._task.cancel()

    # ---- lettura ----
    def _identity(self, bus):
        if bus not in self._ident:
            try:
                self._ident[bus] = _get_all(bus, IFACE_ROOT).get("Identity") or ""
            except Exception:
                self._ident[bus] = ""
            if not self._ident[bus]:
                self._ident[bus] = bus[len(PREFIX):].split(".")[0].capitalize()
        return self._ident[bus]

    def _art_id(self, url):
        aid = hashlib.sha1(url.encode()).hexdigest()[:12]
        self._art_urls[aid] = url
        self._art_urls.move_to_end(aid)
        while len(self._art_urls) > 50:
            self._art_urls.popitem(last=False)
        return aid

    def _collect(self):
        st = {"players": [], "active": None, "status": "Stopped", "title": "", "artist": "", "album": "",
              "art": None, "length": 0.0, "position": 0.0, "can": {}, "shuffle": None, "loop": None,
              "volume": None, "muted": None, "vol_source": None, "error": None}
        try:
            buses = list_players()
        except Exception as exc:
            st["error"] = f"D-Bus non raggiungibile: {exc}"
            return st
        infos = {}
        for bus in buses[:6]:
            try:
                infos[bus] = _get_all(bus, IFACE)
            except Exception:
                continue
        if self.selected and self.selected not in infos:
            self.selected = None
        playing = [b for b, p in infos.items() if p.get("PlaybackStatus") == "Playing"]
        if self.selected:
            active = self.selected
        elif self.active in playing:
            active = self.active
        elif playing:
            active = playing[0]
        elif self.active in infos:
            active = self.active
        else:
            active = next(iter(infos), None)
        self.active = active
        st["players"] = [{"id": b, "name": self._identity(b), "status": p.get("PlaybackStatus", "Stopped")}
                         for b, p in infos.items()]
        st["active"] = active
        if active:
            p = infos[active]
            md = p.get("Metadata") or {}
            st.update(status=p.get("PlaybackStatus", "Stopped"), title=_text(md.get("xesam:title")),
                      artist=_text(md.get("xesam:artist")), album=_text(md.get("xesam:album")),
                      length=_seconds(md.get("mpris:length")), position=_seconds(p.get("Position")),
                      shuffle=p.get("Shuffle") if isinstance(p.get("Shuffle"), bool) else None,
                      loop=p.get("LoopStatus") if p.get("LoopStatus") in LOOPS else None,
                      can={"play": bool(p.get("CanPlay", True)), "pause": bool(p.get("CanPause", True)),
                           "next": bool(p.get("CanGoNext", True)), "prev": bool(p.get("CanGoPrevious", True)),
                           "seek": bool(p.get("CanSeek", False))})
            art = md.get("mpris:artUrl")
            if isinstance(art, str) and art:
                st["art"] = self._art_id(art)
            vol = self._system_volume()
            if vol:
                st.update(volume=vol[0], muted=vol[1], vol_source="system")
            elif isinstance(p.get("Volume"), (int, float)):
                st.update(volume=round(float(p["Volume"]) * 100), vol_source="player")
        return st

    def _system_volume(self, force=False):
        if force or time.time() - self._sys_at > 2:
            self._sys = sys_volume()
            self._sys_at = time.time()
        return self._sys

    async def refresh(self, force=False):
        state = await asyncio.to_thread(self._collect)
        await self._publish(state, force)
        return self.state

    async def _publish(self, st, force):
        key = json.dumps({k: v for k, v in st.items() if k != "position"}, sort_keys=True)
        now = time.time()
        send = force or self._sent is None or self._sent[0] != key
        if not send:
            _, pos, at = self._sent
            expected = pos + (now - at if st["status"] == "Playing" else 0)
            send = abs(st["position"] - expected) > 1.5 or now - at > 10     # salto nel brano o risincronizzazione
        self.state = st
        if send:
            self._sent = (key, st["position"], now)
            if self.on_change:
                await self.on_change(st)

    async def _poll(self):
        while True:
            if self.has_subscribers():
                try:
                    await self.refresh()
                except Exception as exc:
                    print(f"[musica] lettura non riuscita: {exc}", flush=True)
                await asyncio.sleep(1.0)
            else:
                await asyncio.sleep(1.5)

    # ---- comandi ----
    def _seek_to(self, bus, seconds):
        props = _get_all(bus, IFACE)
        target = int(seconds * 1e6)
        tid = (props.get("Metadata") or {}).get("mpris:trackid")
        if isinstance(tid, str) and tid.startswith("/") and not tid.endswith("NoTrack"):
            try:
                _busctl("call", bus, PATH, IFACE, "SetPosition", "ox", tid, str(target))
                return
            except RuntimeError:
                pass
        _call(bus, "Seek", "x", str(target - int(props.get("Position") or 0)))

    def _command(self, m):
        cmd = m.get("cmd")
        if cmd == "select":
            if m.get("player") in {p["id"] for p in self.state.get("players", [])}:
                self.selected = m["player"]
            return
        bus = self.active
        if not bus:
            raise RuntimeError("Nessun lettore attivo")
        if cmd in ("playpause", "play", "pause", "next", "previous", "stop"):
            _call(bus, {"playpause": "PlayPause", "play": "Play", "pause": "Pause", "next": "Next",
                        "previous": "Previous", "stop": "Stop"}[cmd])
        elif cmd == "seek_to":
            self._seek_to(bus, max(0.0, float(m.get("seconds", 0))))
        elif cmd == "seek_by":
            _call(bus, "Seek", "x", str(int(float(m.get("seconds", 0)) * 1e6)))
        elif cmd == "shuffle":
            _set_prop(bus, "Shuffle", "b", "true" if m.get("on") else "false")
        elif cmd == "loop":
            if m.get("mode") in LOOPS:
                _set_prop(bus, "LoopStatus", "s", m["mode"])
        elif cmd == "volume":
            pct = max(0, min(100, int(m.get("value", 0))))
            if volume_tool():
                set_sys_volume(pct)
            else:
                _set_prop(bus, "Volume", "d", str(pct / 100))
        elif cmd == "mute":
            if not volume_tool():
                raise RuntimeError("Né wpctl né pactl sono installati")
            toggle_sys_mute()
        else:
            raise RuntimeError("Comando non valido")

    async def command(self, m):
        await asyncio.to_thread(self._command, m)
        self._sys_at = 0
        await asyncio.sleep(0.15)
        await self.refresh(force=True)

    # ---- copertine ----
    def art(self, aid):
        url = self._art_urls.get(aid)
        if not url:
            return None
        if url not in self._art_cache:
            res = fetch_art(url)
            if not res:
                return None
            self._art_cache[url] = res
            while len(self._art_cache) > 24:
                self._art_cache.popitem(last=False)
        return self._art_cache[url]
