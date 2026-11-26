"""Importa le variabili della sessione grafica se la shell che avvia il server non le ha."""
import os
import subprocess
from pathlib import Path

_VARS = ("WAYLAND_DISPLAY", "DISPLAY", "XAUTHORITY", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP",
         "XDG_SESSION_DESKTOP", "DBUS_SESSION_BUS_ADDRESS", "XDG_DATA_DIRS")
_SESSION_PROCS = ("plasmashell", "kwin_wayland", "kwin_x11", "gnome-shell", "sway")


def _systemd_env():
    try:
        out = subprocess.run(["systemctl", "--user", "show-environment"],
                             capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    return dict(line.partition("=")[::2] for line in out.splitlines() if "=" in line)


def _env_of_pid(pid):
    try:
        raw = Path(f"/proc/{pid}/environ").read_bytes()
    except OSError:
        return {}
    return dict(item.split("=", 1) for item in raw.decode(errors="replace").split("\0") if "=" in item)


def _session_process_env():
    """Ambiente del processo di sessione (es. plasmashell): contiene sempre il display."""
    for name in _SESSION_PROCS:
        try:
            pids = subprocess.run(["pgrep", "-u", str(os.getuid()), "-x", name],
                                  capture_output=True, text=True, timeout=3).stdout.split()
        except (OSError, subprocess.SubprocessError):
            continue
        for pid in pids:
            env = _env_of_pid(pid)
            if env.get("WAYLAND_DISPLAY") or env.get("DISPLAY"):
                return env
    return {}


def _import_session_env():
    imported = []
    sources = [_systemd_env]
    for source in sources + [_session_process_env]:
        if all(os.environ.get(k) for k in ("WAYLAND_DISPLAY", "DISPLAY", "XDG_SESSION_TYPE")):
            break
        env = source()
        for key in _VARS:
            val = env.get(key)
            if val and not os.environ.get(key):
                os.environ[key] = val
                imported.append(key)
    if not os.environ.get("WAYLAND_DISPLAY") and os.environ.get("XDG_RUNTIME_DIR"):
        socks = [s for s in sorted(Path(os.environ["XDG_RUNTIME_DIR"]).glob("wayland-[0-9]*"))
                 if not s.name.endswith(".lock")]
        if socks:
            os.environ["WAYLAND_DISPLAY"] = socks[0].name
            imported.append("WAYLAND_DISPLAY")
    return imported


IMPORTED_ENV = _import_session_env()
