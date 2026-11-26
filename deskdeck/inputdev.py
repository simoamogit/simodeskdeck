"""Mouse e tastiera virtuali tramite uinput (funzionano sia su Wayland sia su X11)."""
import asyncio
import shutil
import subprocess

from . import keymap

try:
    from evdev import UInput, ecodes as e
except ImportError:  # evdev non installato
    UInput = None
    e = None

MAX_REL = 2000
BUTTONS = {"left": "BTN_LEFT", "right": "BTN_RIGHT", "middle": "BTN_MIDDLE"}


def _i(v):
    try:
        return max(-MAX_REL, min(MAX_REL, int(v)))
    except (TypeError, ValueError):
        return 0


def _mods(v):
    return [m for m in v if m in keymap.MODS] if isinstance(v, list) else []


class Inputs:
    def __init__(self):
        self.mouse = None
        self.kbd = None
        self.error = None
        self.clip_set = None   # async callable(text), impostata dal server
        self.layout_name, self.layout = keymap.detect_layout()
        self._acc = {"v": 0, "h": 0}
        self._keys_down = set()
        self._btn_down = set()
        self._open()
        if self.ready:
            print(f"[input] mouse e tastiera virtuali attivi (layout tastiera: {self.layout_name})", flush=True)
        else:
            print(f"[input] NON disponibile: {self.error}", flush=True)

    @property
    def ready(self):
        return self.mouse is not None and self.kbd is not None

    def _open(self):
        if UInput is None:
            self.error = "modulo Python 'evdev' non installato"
            return
        rel = [e.REL_X, e.REL_Y, e.REL_WHEEL, e.REL_HWHEEL]
        rel += [getattr(e, n) for n in ("REL_WHEEL_HI_RES", "REL_HWHEEL_HI_RES") if hasattr(e, n)]
        try:
            self.mouse = UInput({e.EV_KEY: [e.BTN_LEFT, e.BTN_RIGHT, e.BTN_MIDDLE], e.EV_REL: rel},
                                name="DeskDeck Mouse")
            self.kbd = UInput({e.EV_KEY: list(range(1, 249))}, name="DeskDeck Keyboard")
        except PermissionError:
            self.error = "permesso negato su /dev/uinput (esegui ./setup-uinput.sh)"
        except OSError as ex:
            self.error = f"impossibile aprire /dev/uinput: {ex} (esegui ./setup-uinput.sh)"
        if not self.ready:
            for dev in (self.mouse, self.kbd):
                if dev:
                    dev.close()
            self.mouse = self.kbd = None

    # ---- mouse ----
    def move(self, dx, dy):
        if dx:
            self.mouse.write(e.EV_REL, e.REL_X, dx)
        if dy:
            self.mouse.write(e.EV_REL, e.REL_Y, dy)
        if dx or dy:
            self.mouse.syn()

    def _scroll_axis(self, amount, lo, hi, axis):
        """amount in unità hi-res (120 = una tacca della rotella)."""
        if not amount:
            return
        hi_code = getattr(e, hi, None)
        if hi_code is not None:
            self.mouse.write(e.EV_REL, hi_code, amount)
        acc = self._acc[axis] + amount
        notches = int(acc / 120)
        if notches:
            self.mouse.write(e.EV_REL, getattr(e, lo), notches)
            acc -= notches * 120
        self._acc[axis] = acc

    def scroll(self, dx, dy):
        self._scroll_axis(dy, "REL_WHEEL", "REL_WHEEL_HI_RES", "v")
        self._scroll_axis(dx, "REL_HWHEEL", "REL_HWHEEL_HI_RES", "h")
        if dx or dy:
            self.mouse.syn()

    def button(self, name, down):
        code = BUTTONS.get(name)
        if not code:
            return
        self.mouse.write(e.EV_KEY, getattr(e, code), 1 if down else 0)
        self.mouse.syn()
        (self._btn_down.add if down else self._btn_down.discard)(name)

    def click(self, name, n=1):
        for _ in range(n):
            self.button(name, True)
            self.button(name, False)

    # ---- tastiera ----
    def _k(self, name, down):
        self.kbd.write(e.EV_KEY, getattr(e, name), 1 if down else 0)
        self.kbd.syn()
        (self._keys_down.add if down else self._keys_down.discard)(name)

    def press(self, name, mods=()):
        held = [keymap.MODS[m] for m in keymap.MOD_ORDER if m in mods]
        for m in held:
            self._k(m, True)
        self._k(name, True)
        self._k(name, False)
        for m in reversed(held):
            self._k(m, False)

    def key(self, k, mods):
        name = keymap.key_name(k)
        if name:
            self.press(name, _mods(mods))

    async def _paste(self, text):
        """Per i caratteri che il layout non sa digitare: appunti + Ctrl+V."""
        try:
            if self.clip_set:
                await self.clip_set(text)
            elif shutil.which("wl-copy"):
                await asyncio.to_thread(lambda: subprocess.run(
                    ["wl-copy"], input=text.encode(), stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL, timeout=3))
            else:
                print("[input] nessun metodo per scrivere negli appunti: carattere speciale ignorato", flush=True)
                return
        except Exception as exc:
            print(f"[input] scrittura negli appunti non riuscita: {exc}", flush=True)
            return
        await asyncio.sleep(0.08)
        self.press("KEY_V", ("ctrl",))
        await asyncio.sleep(0.05)

    async def type_text(self, text, mods=()):
        mods = set(_mods(list(mods)))
        pending = ""
        for ch in text:
            hit = keymap.lookup(self.layout, ch)
            if hit is None:
                if not mods:
                    pending += ch
                continue
            if pending:
                await self._paste(pending)
                pending = ""
            name, need = hit
            self.press(name, mods | set(need))
        if pending:
            await self._paste(pending)

    # ---- sicurezza ----
    def release_all(self):
        """Rilascia tasti e pulsanti rimasti premuti (es. se la connessione cade)."""
        if not self.ready:
            return
        for k in list(self._keys_down):
            self._k(k, False)
        for b in list(self._btn_down):
            self.button(b, False)

    async def handle(self, m):
        if not self.ready or not isinstance(m, dict):
            return
        t = m.get("t")
        if t == "move":
            self.move(_i(m.get("dx")), _i(m.get("dy")))
        elif t == "scroll":
            self.scroll(_i(m.get("dx")), _i(m.get("dy")))
        elif t == "btn":
            self.button(m.get("b"), bool(m.get("down")))
        elif t == "click":
            self.click(m.get("b"), max(1, min(3, _i(m.get("n")) or 1)))
        elif t == "key":
            self.key(m.get("k"), m.get("mods"))
        elif t == "text":
            await self.type_text(str(m.get("s", ""))[:2000], m.get("mods") or [])
