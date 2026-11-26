"""Firme salvate: più firme con nome, conservate in ~/.config/deskdeck/signatures/."""
import base64
import json
import os
import secrets
import struct
import threading
import time

from .config import CONFIG_DIR

SIG_DIR = CONFIG_DIR / "signatures"
META = CONFIG_DIR / "signatures.json"
LEGACY = CONFIG_DIR / "signature.png"      # firma singola delle versioni precedenti
MAX_BYTES = 3_000_000

try:
    import pymupdf as fitz
except ImportError:
    try:
        import fitz
    except ImportError:
        fitz = None


def png_size(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise ValueError("L'immagine non è un PNG valido")
    return struct.unpack(">II", data[16:24])


def decode_data_url(data_url):
    try:
        raw = base64.b64decode(data_url.split(",", 1)[-1], validate=False)
    except Exception:
        raise ValueError("Dati della firma non validi")
    if len(raw) > MAX_BYTES:
        raise ValueError("Firma troppo grande")
    w, h = png_size(raw)
    if not (0 < w <= 4000 and 0 < h <= 4000):
        raise ValueError("Dimensioni della firma non valide")
    if fitz is not None:
        try:
            fitz.Pixmap(raw)
        except Exception:
            raise ValueError("L'immagine della firma non è leggibile")
    return raw


def _clean(name, fallback):
    name = " ".join(str(name or "").split())[:40]
    return name or fallback


def _write_private(path, data, mode="wb"):
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, mode) as f:
        f.write(data)
    os.replace(tmp, path)


class SignatureStore:
    def __init__(self):
        self.lock = threading.RLock()
        self.items = []
        try:
            self.items = json.loads(META.read_text(encoding="utf-8"))["items"]
        except (OSError, ValueError, KeyError):
            self.items = []
        self._migrate_legacy()

    def _save(self):
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        _write_private(META, json.dumps({"items": self.items}, indent=2), "w")

    def _migrate_legacy(self):
        if self.items or not LEGACY.exists():
            return
        try:
            self.add("La mia firma", LEGACY.read_bytes())
            os.replace(LEGACY, LEGACY.with_name("signature.png.migrata"))
        except (OSError, ValueError):
            pass

    def list(self):
        with self.lock:
            return [dict(i) for i in self.items]

    def get(self, sid):
        with self.lock:
            for i in self.items:
                if i["id"] == sid:
                    return dict(i)
        return None

    def add(self, name, raw):
        w, h = png_size(raw)
        with self.lock:
            sid = secrets.token_hex(4)
            SIG_DIR.mkdir(parents=True, exist_ok=True)
            os.chmod(SIG_DIR, 0o700)
            _write_private(SIG_DIR / f"{sid}.png", raw)
            item = {"id": sid, "name": _clean(name, f"Firma {len(self.items) + 1}"),
                    "created": int(time.time()), "w": w, "h": h}
            self.items.append(item)
            self._save()
            return dict(item)

    def rename(self, sid, name):
        with self.lock:
            for i in self.items:
                if i["id"] == sid:
                    i["name"] = _clean(name, i["name"])
                    self._save()
                    return dict(i)
        return None

    def delete(self, sid):
        with self.lock:
            kept = [i for i in self.items if i["id"] != sid]
            if len(kept) == len(self.items):
                return False
            (SIG_DIR / f"{sid}.png").unlink(missing_ok=True)
            self.items = kept
            self._save()
            return True

    def png(self, sid):
        """Bytes del PNG; solleva KeyError se l'id non esiste."""
        if not self.get(sid):
            raise KeyError(sid)
        return (SIG_DIR / f"{sid}.png").read_bytes()

    def path(self, sid):
        return SIG_DIR / f"{sid}.png" if self.get(sid) else None
