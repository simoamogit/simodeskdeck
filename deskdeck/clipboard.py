"""Appunti del PC: cronologia e scrittura.
Fonte preferita: Klipper (KDE) via D-Bus, che funziona con tutte le versioni di Plasma.
Alternativa: `wl-paste --watch` (richiede un compositor con il protocollo data-control)."""
import asyncio
import hashlib
import json
import shutil
import subprocess

KLIPPER = ("org.kde.klipper", "/klipper")
MAX_ITEMS = 25
MAX_LEN = 100_000


def _busctl(*args, timeout=3.0):
    r = subprocess.run(["busctl", "--user", *args], capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout).strip() or f"busctl: codice {r.returncode}")
    return r.stdout


def klipper_iface():
    """Nome dell'interfaccia D-Bus di Klipper, oppure None se non espone la cronologia."""
    out = _busctl("introspect", *KLIPPER)
    iface = None
    for line in out.splitlines():
        cols = line.split()
        if len(cols) >= 2 and cols[1] == "interface":
            iface = cols[0]
        elif cols and cols[0] == ".getClipboardHistoryMenu" and iface:
            return iface
    return None


class _Klipper:
    def __init__(self, iface):
        self.iface = iface

    def history(self):
        out = _busctl("--json=short", "call", *KLIPPER, self.iface, "getClipboardHistoryMenu")
        return json.loads(out)["data"][0]

    def set(self, text):
        _busctl("call", *KLIPPER, self.iface, "setClipboardContents", "s", text)

    def clear(self):
        for method in ("clearClipboardHistory", "clearClipboardContents"):
            try:
                _busctl("call", *KLIPPER, self.iface, method)
            except RuntimeError:
                pass


class _WlWatch:
    """Esegue `wl-paste --watch` e legge i testi separati da NUL."""

    def __init__(self, on_text):
        self.on_text = on_text
        self.proc = None
        self.tasks = []

    async def start(self):
        self.proc = await asyncio.create_subprocess_exec(
            "wl-paste", "--type", "text", "--watch", "sh", "-c", 'cat; printf "\\0"',
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        await asyncio.sleep(0.6)
        if self.proc.returncode is not None:
            err = (await self.proc.stderr.read()).decode(errors="replace").strip()
            raise RuntimeError(err or "wl-paste è terminato subito")
        self.tasks = [asyncio.create_task(self._read()), asyncio.create_task(self._drain())]

    async def _drain(self):
        while await self.proc.stderr.read(4096):
            pass

    async def _read(self):
        buf = b""
        while True:
            chunk = await self.proc.stdout.read(65536)
            if not chunk:
                return
            buf += chunk
            while b"\0" in buf:
                part, buf = buf.split(b"\0", 1)
                await self.on_text(part.decode("utf-8", errors="replace"))

    async def stop(self):
        for t in self.tasks:
            t.cancel()
        if self.proc and self.proc.returncode is None:
            self.proc.terminate()
            try:
                await asyncio.wait_for(self.proc.wait(), 2)
            except asyncio.TimeoutError:
                self.proc.kill()


def _item(text):
    return {"id": hashlib.sha1(text.encode()).hexdigest()[:12], "text": text}


class ClipboardService:
    def __init__(self):
        self.backend = None
        self.error = None
        self.items = []            # più recente per primo: [{"id", "text"}]
        self.on_change = None      # async callable
        self.has_subscribers = lambda: False
        self._k = None
        self._wl = None
        self._task = None

    # ---- avvio / arresto ----
    async def start(self):
        reasons = {}
        try:
            iface = await asyncio.to_thread(klipper_iface)
            if iface:
                self._k = _Klipper(iface)
                self.backend = "Klipper"
                self._task = asyncio.create_task(self._poll())
                print("[appunti] fonte: Klipper (D-Bus)", flush=True)
                return
            reasons["Klipper"] = "interfaccia della cronologia non trovata"
        except Exception as exc:
            reasons["Klipper"] = str(exc)
        if shutil.which("wl-paste"):
            try:
                self._wl = _WlWatch(self._on_watch_text)
                await self._wl.start()
                self.backend = "wl-paste"
                print("[appunti] fonte: wl-paste --watch", flush=True)
                return
            except Exception as exc:
                reasons["wl-paste"] = str(exc)
        else:
            reasons["wl-paste"] = "wl-clipboard non installato"
        self.error = "Appunti non disponibili. " + "; ".join(f"{k}: {v}" for k, v in reasons.items())
        print(f"[appunti] NON disponibili: {self.error}", flush=True)

    async def stop(self):
        if self._task:
            self._task.cancel()
        if self._wl:
            await self._wl.stop()

    # ---- cronologia ----
    async def _notify(self):
        if self.on_change:
            await self.on_change()

    async def _set_items(self, texts):
        items, seen = [], set()
        for t in texts:
            if not isinstance(t, str) or not t.strip():
                continue
            t = t[:MAX_LEN]
            if t in seen:
                continue
            seen.add(t)
            items.append(_item(t))
            if len(items) >= MAX_ITEMS:
                break
        if items != self.items:
            self.items = items
            await self._notify()

    async def _on_watch_text(self, text):
        await self._set_items([text] + [i["text"] for i in self.items])

    async def refresh(self):
        if self._k:
            try:
                await self._set_items(await asyncio.to_thread(self._k.history))
            except Exception as exc:
                print(f"[appunti] lettura Klipper non riuscita: {exc}", flush=True)

    async def _poll(self):
        while True:
            if self.has_subscribers():
                await self.refresh()
                await asyncio.sleep(0.8)
            else:
                await asyncio.sleep(1.0)

    def get(self, item_id):
        for i in self.items:
            if i["id"] == item_id:
                return i["text"]
        return None

    # ---- scrittura ----
    async def set_text(self, text):
        if self._k:
            await asyncio.to_thread(self._k.set, text)
            await self.refresh()
        elif shutil.which("wl-copy"):
            await asyncio.to_thread(lambda: subprocess.run(
                ["wl-copy"], input=text.encode(), stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, timeout=3))
        else:
            raise RuntimeError("nessun metodo disponibile per scrivere negli appunti")

    async def clear(self):
        if self._k:
            await asyncio.to_thread(self._k.clear)
            await self.refresh()
        else:
            self.items = []
            if shutil.which("wl-copy"):
                await asyncio.to_thread(lambda: subprocess.run(
                    ["wl-copy", "--clear"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3))
            await self._notify()
