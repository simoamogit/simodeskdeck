"""Tabelle tasti: da carattere a (tasto Linux, modificatori) per i layout supportati."""
import configparser
import os
import re
from pathlib import Path

MODS = {
    "ctrl": "KEY_LEFTCTRL", "alt": "KEY_LEFTALT", "shift": "KEY_LEFTSHIFT",
    "super": "KEY_LEFTMETA", "altgr": "KEY_RIGHTALT",
}
MOD_ORDER = ("ctrl", "alt", "altgr", "shift", "super")

NAMED = {
    "enter": "KEY_ENTER", "backspace": "KEY_BACKSPACE", "tab": "KEY_TAB", "esc": "KEY_ESC",
    "delete": "KEY_DELETE", "insert": "KEY_INSERT", "space": "KEY_SPACE",
    "up": "KEY_UP", "down": "KEY_DOWN", "left": "KEY_LEFT", "right": "KEY_RIGHT",
    "home": "KEY_HOME", "end": "KEY_END", "pageup": "KEY_PAGEUP", "pagedown": "KEY_PAGEDOWN",
    "super": "KEY_LEFTMETA", "menu": "KEY_COMPOSE", "printscreen": "KEY_SYSRQ", "capslock": "KEY_CAPSLOCK",
    "volumeup": "KEY_VOLUMEUP", "volumedown": "KEY_VOLUMEDOWN", "mute": "KEY_MUTE",
    "playpause": "KEY_PLAYPAUSE", "next": "KEY_NEXTSONG", "prev": "KEY_PREVIOUSSONG",
}


def key_name(k):
    """Nome 'amichevole' -> nome evdev (KEY_...), oppure None se non ammesso."""
    if not isinstance(k, str):
        return None
    k = k.lower()
    if k in NAMED:
        return NAMED[k]
    if len(k) == 1 and k.isascii() and k.isalnum():
        return "KEY_" + k.upper()
    if re.fullmatch(r"f([1-9]|1[0-2])", k):
        return "KEY_" + k.upper()
    return None


def _base():
    d = {}
    for c in "abcdefghijklmnopqrstuvwxyz":
        d[c] = ("KEY_" + c.upper(), ())
        d[c.upper()] = ("KEY_" + c.upper(), ("shift",))
    for c in "1234567890":
        d[c] = ("KEY_" + c, ())
    d.update({" ": ("KEY_SPACE", ()), "\n": ("KEY_ENTER", ()), "\t": ("KEY_TAB", ())})
    return d


def _pairs(d, key, plain, shifted=None, altgr=None, shift_altgr=None):
    if plain:
        d[plain] = (key, ())
    if shifted:
        d[shifted] = (key, ("shift",))
    if altgr:
        d[altgr] = (key, ("altgr",))
    if shift_altgr:
        d[shift_altgr] = (key, ("shift", "altgr"))


def _us():
    d = _base()
    for n, c in zip("1234567890", "!@#$%^&*()"):
        d[c] = ("KEY_" + n, ("shift",))
    _pairs(d, "KEY_GRAVE", "`", "~")
    _pairs(d, "KEY_MINUS", "-", "_")
    _pairs(d, "KEY_EQUAL", "=", "+")
    _pairs(d, "KEY_LEFTBRACE", "[", "{")
    _pairs(d, "KEY_RIGHTBRACE", "]", "}")
    _pairs(d, "KEY_BACKSLASH", "\\", "|")
    _pairs(d, "KEY_SEMICOLON", ";", ":")
    _pairs(d, "KEY_APOSTROPHE", "'", '"')
    _pairs(d, "KEY_COMMA", ",", "<")
    _pairs(d, "KEY_DOT", ".", ">")
    _pairs(d, "KEY_SLASH", "/", "?")
    return d


def _it():
    d = _base()
    for n, c in zip("1234567890", '!"£$%&/()='):
        d[c] = ("KEY_" + n, ("shift",))
    _pairs(d, "KEY_GRAVE", "\\", "|")
    _pairs(d, "KEY_MINUS", "'", "?", altgr="`")
    _pairs(d, "KEY_EQUAL", "ì", "^", altgr="~")
    _pairs(d, "KEY_LEFTBRACE", "è", "é", altgr="[", shift_altgr="{")
    _pairs(d, "KEY_RIGHTBRACE", "+", "*", altgr="]", shift_altgr="}")
    _pairs(d, "KEY_SEMICOLON", "ò", "ç", altgr="@")
    _pairs(d, "KEY_APOSTROPHE", "à", "°", altgr="#")
    _pairs(d, "KEY_BACKSLASH", "ù", "§")
    _pairs(d, "KEY_102ND", "<", ">")
    _pairs(d, "KEY_COMMA", ",", ";")
    _pairs(d, "KEY_DOT", ".", ":")
    _pairs(d, "KEY_SLASH", "-", "_")
    d["€"] = ("KEY_E", ("altgr",))
    return d


LAYOUTS = {"us": _us(), "it": _it()}


def lookup(layout, ch):
    return layout.get(ch)


def _layout_from_system():
    try:
        cp = configparser.RawConfigParser(strict=False)
        cp.optionxform = str
        cp.read(Path.home() / ".config/kxkbrc", encoding="utf-8")
        if cp.get("Layout", "Use", fallback="false").lower() == "true":
            first = cp.get("Layout", "LayoutList", fallback="").split(",")[0].strip().lower()
            if first:
                return first
    except Exception:
        pass
    try:
        m = re.search(r'^XKBLAYOUT="?([^",\n]+)', Path("/etc/default/keyboard").read_text(), re.M)
        if m:
            return m.group(1).strip().lower()
    except OSError:
        pass
    return ""


def detect_layout():
    """Restituisce (nome, tabella). DECKDECK_LAYOUT=it|us forza la scelta."""
    name = os.environ.get("DECKDECK_LAYOUT", "").strip().lower() or _layout_from_system()
    if name not in LAYOUTS:
        print(f"[input] layout tastiera '{name or 'sconosciuto'}' non supportato, uso 'us' "
              f"(forzalo con DECKDECK_LAYOUT=it)", flush=True)
        name = "us"
    return name, LAYOUTS[name]
