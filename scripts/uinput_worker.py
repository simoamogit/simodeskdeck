#!/usr/bin/env python3
"""Micro-worker persistente per mouse e tastiera virtuali su /dev/uinput (evdev)."""
import json
import os
import select
import shutil
import subprocess
import sys
import time

try:
    import evdev
    from evdev import UInput, ecodes as e
except ImportError as exc:
    sys.stdout.write(json.dumps({"ready": False, "error": f"python3-evdev non installato: {exc}"}) + "\n")
    sys.stdout.flush()
    sys.exit(1)

MODS = {
    "ctrl": e.KEY_LEFTCTRL,
    "alt": e.KEY_LEFTALT,
    "shift": e.KEY_LEFTSHIFT,
    "super": e.KEY_LEFTMETA,
    "altgr": e.KEY_RIGHTALT,
}

SPECIAL_KEYS = {
    "esc": e.KEY_ESC,
    "tab": e.KEY_TAB,
    "enter": e.KEY_ENTER,
    "space": e.KEY_SPACE,
    "backspace": e.KEY_BACKSPACE,
    "delete": e.KEY_DELETE,
    "home": e.KEY_HOME,
    "end": e.KEY_END,
    "pageup": e.KEY_PAGEUP,
    "pagedown": e.KEY_PAGEDOWN,
    "up": e.KEY_UP,
    "down": e.KEY_DOWN,
    "left": e.KEY_LEFT,
    "right": e.KEY_RIGHT,
    "super": e.KEY_LEFTMETA,
    "ctrl": e.KEY_LEFTCTRL,
    "alt": e.KEY_LEFTALT,
    "shift": e.KEY_LEFTSHIFT,
    "volumeup": e.KEY_VOLUMEUP,
    "volumedown": e.KEY_VOLUMEDOWN,
    "mute": e.KEY_MUTE,
    "playpause": e.KEY_PLAYPAUSE,
    "next": e.KEY_NEXTSONG,
    "prev": e.KEY_PREVIOUSSONG,
    "f1": e.KEY_F1,
    "f2": e.KEY_F2,
    "f3": e.KEY_F3,
    "f4": e.KEY_F4,
    "f5": e.KEY_F5,
    "f6": e.KEY_F6,
    "f7": e.KEY_F7,
    "f8": e.KEY_F8,
    "f9": e.KEY_F9,
    "f10": e.KEY_F10,
    "f11": e.KEY_F11,
    "f12": e.KEY_F12,
    "plus": e.KEY_KPPLUS,
    "equal": e.KEY_KPPLUS,
    "minus": e.KEY_KPMINUS,
}

ALPHA_KEYS = {chr(ord("a") + i): getattr(e, f"KEY_{chr(ord('A') + i)}") for i in range(26)}
DIGIT_KEYS = {
    "1": e.KEY_1, "2": e.KEY_2, "3": e.KEY_3, "4": e.KEY_4, "5": e.KEY_5,
    "6": e.KEY_6, "7": e.KEY_7, "8": e.KEY_8, "9": e.KEY_9, "0": e.KEY_0,
}

# Mappa caratteri comuni per layout IT (XKB Italian standard)
IT_CHARMAP = {
    " ": (e.KEY_SPACE, []),
    "\n": (e.KEY_ENTER, []),
    "\t": (e.KEY_TAB, []),
    "!": (e.KEY_1, [e.KEY_LEFTSHIFT]),
    '"': (e.KEY_2, [e.KEY_LEFTSHIFT]),
    "£": (e.KEY_3, [e.KEY_LEFTSHIFT]),
    "$": (e.KEY_4, [e.KEY_LEFTSHIFT]),
    "%": (e.KEY_5, [e.KEY_LEFTSHIFT]),
    "&": (e.KEY_6, [e.KEY_LEFTSHIFT]),
    "/": (e.KEY_7, [e.KEY_LEFTSHIFT]),
    "(": (e.KEY_8, [e.KEY_LEFTSHIFT]),
    ")": (e.KEY_9, [e.KEY_LEFTSHIFT]),
    "=": (e.KEY_0, [e.KEY_LEFTSHIFT]),
    "'": (e.KEY_MINUS, []),
    "?": (e.KEY_MINUS, [e.KEY_LEFTSHIFT]),
    "ì": (e.KEY_EQUAL, []),
    "^": (e.KEY_EQUAL, [e.KEY_LEFTSHIFT]),
    "è": (e.KEY_LEFTBRACE, []),
    "é": (e.KEY_LEFTBRACE, [e.KEY_LEFTSHIFT]),
    "[": (e.KEY_LEFTBRACE, [e.KEY_RIGHTALT]),
    "{": (e.KEY_LEFTBRACE, [e.KEY_RIGHTALT, e.KEY_LEFTSHIFT]),
    "+": (e.KEY_RIGHTBRACE, []),
    "*": (e.KEY_RIGHTBRACE, [e.KEY_LEFTSHIFT]),
    "]": (e.KEY_RIGHTBRACE, [e.KEY_RIGHTALT]),
    "}": (e.KEY_RIGHTBRACE, [e.KEY_RIGHTALT, e.KEY_LEFTSHIFT]),
    "ò": (e.KEY_SEMICOLON, []),
    "ç": (e.KEY_SEMICOLON, [e.KEY_LEFTSHIFT]),
    "@": (e.KEY_SEMICOLON, [e.KEY_RIGHTALT]),
    "à": (e.KEY_APOSTROPHE, []),
    "°": (e.KEY_APOSTROPHE, [e.KEY_LEFTSHIFT]),
    "#": (e.KEY_APOSTROPHE, [e.KEY_RIGHTALT]),
    "\\": (e.KEY_GRAVE, []),
    "|": (e.KEY_GRAVE, [e.KEY_LEFTSHIFT]),
    "ù": (e.KEY_BACKSLASH, []),
    "§": (e.KEY_BACKSLASH, [e.KEY_LEFTSHIFT]),
    "<": (e.KEY_102ND, []),
    ">": (e.KEY_102ND, [e.KEY_LEFTSHIFT]),
    ",": (e.KEY_COMMA, []),
    ";": (e.KEY_COMMA, [e.KEY_LEFTSHIFT]),
    ".": (e.KEY_DOT, []),
    ":": (e.KEY_DOT, [e.KEY_LEFTSHIFT]),
    "-": (e.KEY_SLASH, []),
    "_": (e.KEY_SLASH, [e.KEY_LEFTSHIFT]),
    "€": (e.KEY_E, [e.KEY_RIGHTALT]),
}

US_CHARMAP = {
    " ": (e.KEY_SPACE, []), "\n": (e.KEY_ENTER, []), "\t": (e.KEY_TAB, []),
    "!": (e.KEY_1, [e.KEY_LEFTSHIFT]), "@": (e.KEY_2, [e.KEY_LEFTSHIFT]),
    "#": (e.KEY_3, [e.KEY_LEFTSHIFT]), "$": (e.KEY_4, [e.KEY_LEFTSHIFT]),
    "%": (e.KEY_5, [e.KEY_LEFTSHIFT]), "^": (e.KEY_6, [e.KEY_LEFTSHIFT]),
    "&": (e.KEY_7, [e.KEY_LEFTSHIFT]), "*": (e.KEY_8, [e.KEY_LEFTSHIFT]),
    "(": (e.KEY_9, [e.KEY_LEFTSHIFT]), ")": (e.KEY_0, [e.KEY_LEFTSHIFT]),
    "-": (e.KEY_MINUS, []), "_": (e.KEY_MINUS, [e.KEY_LEFTSHIFT]),
    "=": (e.KEY_EQUAL, []), "+": (e.KEY_EQUAL, [e.KEY_LEFTSHIFT]),
    "[": (e.KEY_LEFTBRACE, []), "{": (e.KEY_LEFTBRACE, [e.KEY_LEFTSHIFT]),
    "]": (e.KEY_RIGHTBRACE, []), "}": (e.KEY_RIGHTBRACE, [e.KEY_LEFTSHIFT]),
    "\\": (e.KEY_BACKSLASH, []), "|": (e.KEY_BACKSLASH, [e.KEY_LEFTSHIFT]),
    ";": (e.KEY_SEMICOLON, []), ":": (e.KEY_SEMICOLON, [e.KEY_LEFTSHIFT]),
    "'": (e.KEY_APOSTROPHE, []), '"': (e.KEY_APOSTROPHE, [e.KEY_LEFTSHIFT]),
    "`": (e.KEY_GRAVE, []), "~": (e.KEY_GRAVE, [e.KEY_LEFTSHIFT]),
    ",": (e.KEY_COMMA, []), "<": (e.KEY_COMMA, [e.KEY_LEFTSHIFT]),
    ".": (e.KEY_DOT, []), ">": (e.KEY_DOT, [e.KEY_LEFTSHIFT]),
    "/": (e.KEY_SLASH, []), "?": (e.KEY_SLASH, [e.KEY_LEFTSHIFT]),
}

BTN_MAP = {
    "left": e.BTN_LEFT,
    "right": e.BTN_RIGHT,
    "middle": e.BTN_MIDDLE,
}

ALL_KEYS = list(set(
    list(SPECIAL_KEYS.values())
    + list(ALPHA_KEYS.values())
    + list(DIGIT_KEYS.values())
    + [
        e.KEY_MINUS, e.KEY_EQUAL, e.KEY_LEFTBRACE, e.KEY_RIGHTBRACE,
        e.KEY_SEMICOLON, e.KEY_APOSTROPHE, e.KEY_GRAVE, e.KEY_BACKSLASH,
        e.KEY_102ND, e.KEY_COMMA, e.KEY_DOT, e.KEY_SLASH, e.KEY_RIGHTALT,
        e.KEY_KPPLUS, e.KEY_KPMINUS,
    ]
))

try:
    mouse = UInput(
        {
            e.EV_REL: [e.REL_X, e.REL_Y, e.REL_WHEEL, e.REL_HWHEEL],
            e.EV_KEY: [e.BTN_LEFT, e.BTN_RIGHT, e.BTN_MIDDLE],
        },
        name="DeskDeck Virtual Mouse",
    )
    kbd = UInput(
        {e.EV_KEY: ALL_KEYS},
        name="DeskDeck Virtual Keyboard",
    )
except Exception as exc:
    sys.stdout.write(json.dumps({"ready": False, "error": f"Impossibile aprire /dev/uinput: {exc}. Esegui ./setup-uinput.sh"}) + "\n")
    sys.stdout.flush()
    sys.exit(1)

layout = os.environ.get("DESKDECK_LAYOUT", "it").lower()
held_buttons = set()
scroll_rem_x = 0.0
scroll_rem_y = 0.0
sys.stdout.write(json.dumps({"ready": True, "layout": layout}) + "\n")
sys.stdout.flush()


def tap_key(code, mods=None):
    mods = mods or []
    for m in mods:
        kbd.write(e.EV_KEY, m, 1)
    kbd.write(e.EV_KEY, code, 1)
    kbd.syn()
    time.sleep(0.008)
    kbd.write(e.EV_KEY, code, 0)
    for m in reversed(mods):
        kbd.write(e.EV_KEY, m, 0)
    kbd.syn()


def paste_fallback(text):
    wl = shutil.which("wl-copy")
    if wl:
        p = subprocess.Popen([wl], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        if p.stdin:
            p.stdin.write(text.encode("utf-8"))
            p.stdin.close()
        time.sleep(0.04)
        tap_key(e.KEY_V, [e.KEY_LEFTCTRL])


def type_text(text):
    cmap = US_CHARMAP if layout == "us" else IT_CHARMAP
    for ch in text:
        low = ch.lower()
        if low in ALPHA_KEYS:
            mods = [e.KEY_LEFTSHIFT] if ch != low else []
            tap_key(ALPHA_KEYS[low], mods)
        elif ch in DIGIT_KEYS:
            tap_key(DIGIT_KEYS[ch], [])
        elif ch in cmap:
            code, mods = cmap[ch]
            tap_key(code, mods)
        else:
            paste_fallback(ch)
            time.sleep(0.03)


def resolve_key(name):
    k = name.strip().lower()
    if k in SPECIAL_KEYS:
        return SPECIAL_KEYS[k]
    if k in ALPHA_KEYS:
        return ALPHA_KEYS[k]
    if k in DIGIT_KEYS:
        return DIGIT_KEYS[k]
    return None


pending_lines = []


def next_msg():
    if pending_lines:
        return pending_lines.pop(0)
    line = sys.stdin.readline()
    if not line:
        return None
    line = line.strip()
    if not line:
        return {}
    try:
        return json.loads(line)
    except Exception:
        return {}


while True:
    msg = next_msg()
    if msg is None:
        break
    if not msg:
        continue

    t = msg.get("t")
    if t == "layout":
        layout = str(msg.get("layout", "it")).lower()
    elif t == "move":
        dx = float(msg.get("dx", 0))
        dy = float(msg.get("dy", 0))
        # Coalesce any immediately buffered consecutive move frames so lag never accumulates
        while select.select([sys.stdin], [], [], 0)[0]:
            nxt = sys.stdin.readline()
            if not nxt:
                break
            nxt = nxt.strip()
            if not nxt:
                continue
            try:
                nxt_msg = json.loads(nxt)
            except Exception:
                continue
            if nxt_msg.get("t") == "move":
                dx += float(nxt_msg.get("dx", 0))
                dy += float(nxt_msg.get("dy", 0))
            else:
                pending_lines.append(nxt_msg)
                break
        ix = int(round(dx))
        iy = int(round(dy))
        if ix:
            mouse.write(e.EV_REL, e.REL_X, ix)
        if iy:
            mouse.write(e.EV_REL, e.REL_Y, iy)
        if ix or iy:
            mouse.syn()
    elif t == "scroll":
        scroll_rem_x += float(msg.get("dx", 0)) / 14.0
        scroll_rem_y += float(msg.get("dy", 0)) / 14.0
        ix = int(scroll_rem_x)
        iy = int(scroll_rem_y)
        scroll_rem_x -= ix
        scroll_rem_y -= iy
        if iy:
            mouse.write(e.EV_REL, e.REL_WHEEL, max(-6, min(6, iy)))
        if ix:
            mouse.write(e.EV_REL, e.REL_HWHEEL, max(-6, min(6, ix)))
        if ix or iy:
            mouse.syn()
    elif t == "btn":
        b = BTN_MAP.get(msg.get("b"))
        if b:
            d = 1 if msg.get("d") else 0
            mouse.write(e.EV_KEY, b, d)
            mouse.syn()
            if d:
                held_buttons.add(b)
            else:
                held_buttons.discard(b)
    elif t == "click":
        b = BTN_MAP.get(msg.get("b"), e.BTN_LEFT)
        mouse.write(e.EV_KEY, b, 1)
        mouse.syn()
        time.sleep(0.01)
        mouse.write(e.EV_KEY, b, 0)
        mouse.syn()
    elif t == "key":
        code = resolve_key(str(msg.get("k", "")))
        mods = [MODS[m] for m in (msg.get("mods") or []) if m in MODS]
        if code:
            tap_key(code, mods)
    elif t == "combo":
        parts = [p.strip().lower() for p in str(msg.get("c", "")).split("+") if p.strip()]
        if parts:
            mods = [MODS[p] for p in parts[:-1] if p in MODS]
            code = resolve_key(parts[-1])
            if code:
                tap_key(code, mods)
    elif t == "text":
        s = str(msg.get("s", ""))
        if s:
            type_text(s)
    elif t == "release_all":
        for b in list(held_buttons):
            mouse.write(e.EV_KEY, b, 0)
        held_buttons.clear()
        mouse.syn()
    elif t == "pinch":
        direction = msg.get("dir")
        code = e.KEY_KPPLUS if direction == "in" else e.KEY_KPMINUS
        tap_key(code, [e.KEY_LEFTCTRL])
    elif t == "warp_hint":
        # Sposta relativamente verso l'area target (usato se serve centrare)
        pass
