"""Scansione dei file .desktop, risoluzione icone e avvio delle app."""
import configparser
import os
import re
import shlex
import shutil
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

LANG = os.environ.get("DECKDECK_LANG", "it")
DESKTOPS = set(filter(None, os.environ.get("XDG_CURRENT_DESKTOP", "KDE").split(":")))
ICON_EXTS = {".png", ".svg", ".jpg", ".jpeg", ".webp"}
SIZE_RE = re.compile(r"^(\d+)(?:x\d+)?(?:@\d+x?)?$")


@dataclass
class App:
    id: str
    name: str
    path: Path
    exec: str
    workdir: Optional[str] = None
    icon: str = ""
    icon_path: Optional[Path] = None


def _data_dirs():
    home = Path.home()
    dirs = [Path(os.environ.get("XDG_DATA_HOME", home / ".local/share"))]
    for d in os.environ.get("XDG_DATA_DIRS", "/usr/local/share:/usr/share").split(":"):
        if d:
            dirs.append(Path(d))
    dirs += [
        home / ".local/share/flatpak/exports/share",
        Path("/var/lib/flatpak/exports/share"),
        Path("/var/lib/snapd/desktop"),
    ]
    out, seen = [], set()
    for d in dirs:
        if d not in seen:
            seen.add(d)
            out.append(d)
    return out


def _parse(path: Path):
    cp = configparser.RawConfigParser(strict=False, delimiters=("=",))
    cp.optionxform = str  # le chiavi dei .desktop sono case-sensitive
    try:
        cp.read(path, encoding="utf-8")
    except (configparser.Error, UnicodeDecodeError, OSError):
        return None
    return dict(cp["Desktop Entry"]) if cp.has_section("Desktop Entry") else None


def _truthy(v):
    return (v or "").strip().lower() == "true"


def _split(v):
    return {x for x in (v or "").split(";") if x}


def _visible(e):
    if e.get("Type") != "Application" or not e.get("Exec"):
        return False
    if _truthy(e.get("NoDisplay")) or _truthy(e.get("Hidden")):
        return False
    only, never = _split(e.get("OnlyShowIn")), _split(e.get("NotShowIn"))
    if only and not (only & DESKTOPS):
        return False
    if never & DESKTOPS:
        return False
    try_exec = e.get("TryExec")
    return not (try_exec and not shutil.which(try_exec))


def _current_theme():
    forced = os.environ.get("DECKDECK_ICON_THEME")
    if forced:
        return forced
    try:
        cp = configparser.RawConfigParser(strict=False)
        cp.optionxform = str
        cp.read(Path.home() / ".config/kdeglobals", encoding="utf-8")
        return cp.get("Icons", "Theme", fallback="breeze")
    except Exception:
        return "breeze"


def _score(parts, ext, theme):
    t = parts[0].lower() if len(parts) > 1 else ""
    s = 3000 if t == theme.lower() else 2000 if t == "hicolor" else 1000 if t == "" else 0
    size = 0
    for p in parts[:-1]:
        if p == "scalable":
            size = -1
            break
        m = SIZE_RE.match(p)
        if m:
            size = int(m.group(1))
    if "apps" in parts[:-1]:
        s += 100
    if ext == ".svg" or size == -1:
        return s
    return s - abs(size - 128) // 2


def _find_icons(names):
    """Cerca le icone richieste e restituisce {nome: percorso}."""
    theme, best, visited = _current_theme(), {}, set()
    roots = [Path.home() / ".icons"] + [d / "icons" for d in _data_dirs()] + [Path("/usr/share/pixmaps")]
    for root in roots:
        if not root.is_dir():
            continue
        for dirpath, dirnames, files in os.walk(root, followlinks=True):
            real = os.path.realpath(dirpath)
            if real in visited:
                dirnames.clear()
                continue
            visited.add(real)
            for f in files:
                stem, ext = os.path.splitext(f)
                if stem not in names or ext not in ICON_EXTS or "symbolic" in stem:
                    continue
                p = Path(dirpath) / f
                s = _score(p.relative_to(root).parts, ext, theme)
                if stem not in best or s > best[stem][0]:
                    best[stem] = (s, p)
    return {k: v[1] for k, v in best.items()}


class Catalog:
    def __init__(self):
        self.apps = {}
        self.lock = threading.Lock()

    def scan(self):
        found, seen = {}, set()
        for base in _data_dirs():
            root = base / "applications"
            if not root.is_dir():
                continue
            for p in sorted(root.rglob("*.desktop")):
                app_id = p.relative_to(root).as_posix().replace("/", "-")
                if app_id in seen:  # vince la directory a priorità più alta
                    continue
                seen.add(app_id)
                e = _parse(p)
                if not e or not _visible(e):
                    continue
                name = e.get(f"Name[{LANG}]") or e.get("Name")
                if name:
                    found[app_id] = App(app_id, name.strip(), p, e["Exec"], e.get("Path"), e.get("Icon", "").strip())
        need = set()
        for a in found.values():
            if a.icon.startswith("/"):
                ip = Path(a.icon)
                if ip.is_file() and ip.suffix.lower() in ICON_EXTS:
                    a.icon_path = ip
            elif a.icon:
                need.add(os.path.splitext(a.icon)[0] if os.path.splitext(a.icon)[1] in ICON_EXTS else a.icon)
        index = _find_icons(need)
        for a in found.values():
            if not a.icon_path and a.icon:
                key = os.path.splitext(a.icon)[0] if os.path.splitext(a.icon)[1] in ICON_EXTS else a.icon
                a.icon_path = index.get(key)
        with self.lock:
            self.apps = found
        return len(found)

    def get(self, app_id):
        with self.lock:
            return self.apps.get(app_id)

    def listing(self):
        with self.lock:
            return sorted(self.apps.values(), key=lambda a: a.name.casefold())


def _manual_cmd(exec_line):
    exec_line = exec_line.replace("%%", "\0")
    exec_line = re.sub(r"%[fFuUdDnNickvm]", "", exec_line)
    return [x.replace("\0", "%") for x in shlex.split(exec_line)]


def launch(app: App):
    """Avvia l'app in una sessione separata. Solleva RuntimeError se fallisce."""
    gio = shutil.which("gio")
    if gio:
        cmd, cwd = [gio, "launch", str(app.path)], None
    else:
        cmd, cwd = _manual_cmd(app.exec), app.workdir
    try:
        p = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    except OSError as e:
        raise RuntimeError(f"Impossibile avviare {app.name}: {e}")
    try:
        rc = p.wait(timeout=1.5)
    except subprocess.TimeoutExpired:
        threading.Thread(target=p.wait, daemon=True).start()  # evita processi zombie
        return
    if rc != 0:
        raise RuntimeError(f"{app.name} non si è avviata (codice {rc})")
