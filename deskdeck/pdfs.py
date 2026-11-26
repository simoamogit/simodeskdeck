"""PDF: albero delle cartelle con i soli PDF, anteprima delle pagine e inserimento delle firme (PyMuPDF)."""
import hashlib
import os
import shutil
import stat
import subprocess
import threading
import time
from pathlib import Path

try:
    import pymupdf as fitz
except ImportError:
    try:
        import fitz
    except ImportError:
        fitz = None

from .signatures import png_size

MAX_DEPTH = 30
MAX_DIRS = 150_000
MAX_FILES = 20_000
SKIP_DIRS = {"node_modules", "site-packages", "__pycache__", "snap", "venv"}


def _need_fitz():
    if fitz is None:
        raise RuntimeError("PyMuPDF non installato: esegui .venv/bin/pip install pymupdf")


def _pretty(p):
    s, home = str(p), str(Path.home())
    return "~" + s[len(home):] if s == home or s.startswith(home + "/") else s


# ---------- albero delle cartelle (solo PDF) ----------

def _compact(node, label=None, collapse=True):
    """Nodo in formato JSON compatto; le catene di cartelle senza file si fondono (a / b / c)."""
    name = label or node["name"]
    while collapse and not node["files"] and len(node["dirs"]) == 1:
        node = node["dirs"][0]
        name += " / " + node["name"]
    return {"n": name, "p": _pretty(node["path"]), "c": node["count"],
            "d": [_compact(d) for d in node["dirs"]], "f": node["files"]}


class PdfTree:
    def __init__(self):
        self.lock = threading.RLock()
        self.files = {}          # id -> Path
        self.data = None
        self.built_at = 0.0

    @staticmethod
    def file_id(path):
        return hashlib.sha1(str(path).encode()).hexdigest()[:12]

    @staticmethod
    def roots():
        env = os.environ.get("DECKDECK_PDF_ROOTS")
        if env:
            cands = [(Path(p).expanduser(), None) for p in env.split(":") if p]
        else:
            user = os.environ.get("USER") or Path.home().name
            cands = [(Path.home(), "Home")] + [(Path(p), None) for p in
                     (f"/run/media/{user}", f"/media/{user}", "/media", "/mnt")]
        out, seen = [], set()
        for p, label in cands:
            if p.is_dir() and str(p) not in seen:
                seen.add(str(p))
                out.append((p, label or _pretty(p)))
        return out

    def _scan(self, path, depth, budget, files):
        budget["dirs"] += 1
        try:
            with os.scandir(path) as it:
                entries = sorted(it, key=lambda e: e.name.casefold())
        except OSError:
            return None
        dirs, pdfs = [], []
        for e in entries:
            name = e.name
            if name.startswith("."):
                continue
            try:
                if e.is_dir(follow_symlinks=False):
                    if name in SKIP_DIRS or depth >= MAX_DEPTH or budget["dirs"] >= MAX_DIRS:
                        continue
                    sub = self._scan(e.path, depth + 1, budget, files)
                    if sub:
                        dirs.append(sub)
                elif name.lower().endswith(".pdf") and budget["files"] < MAX_FILES:
                    st = e.stat()
                    if not stat.S_ISREG(st.st_mode):
                        continue
                    pid = self.file_id(e.path)
                    files[pid] = Path(e.path)
                    budget["files"] += 1
                    pdfs.append({"id": pid, "name": name, "mtime": int(st.st_mtime), "size": st.st_size})
            except OSError:
                continue
        if not dirs and not pdfs:
            return None
        return {"name": os.path.basename(path), "path": path, "dirs": dirs, "files": pdfs,
                "count": len(pdfs) + sum(d["count"] for d in dirs)}

    def build(self):
        with self.lock:
            files, budget, roots = {}, {"dirs": 0, "files": 0}, []
            for path, label in self.roots():
                node = self._scan(str(path), 0, budget, files)
                if node:
                    roots.append(_compact(node, label, collapse=False))
            self.files = files
            self.built_at = time.time()
            self.data = {"roots": roots, "total": budget["files"], "built": int(self.built_at)}
            return self.data

    def ensure(self, max_age=300):
        with self.lock:
            if self.data is None or time.time() - self.built_at > max_age:
                return self.build()
            return self.data

    def get(self, pid):
        with self.lock:
            return self.files.get(pid)

    def describe(self, path):
        """Registra un file creato ora (es. il PDF firmato) e segna l'albero come da aggiornare."""
        pid = self.file_id(path)
        st = path.stat()
        with self.lock:
            self.files[pid] = path
            self.built_at = 0.0
        return {"id": pid, "name": path.name, "dir": _pretty(path.parent), "mtime": int(st.st_mtime), "size": st.st_size}


# ---------- lettura e firma ----------

def _open(path):
    _need_fitz()
    doc = fitz.open(str(path))
    if doc.needs_pass:
        doc.close()
        raise RuntimeError("Il PDF è protetto da password")
    return doc


def info(path):
    doc = _open(path)
    try:
        return {"pages": doc.page_count}
    finally:
        doc.close()


def render_page(path, n, width=1000):
    doc = _open(path)
    try:
        if not 0 <= n < doc.page_count:
            raise IndexError("pagina inesistente")
        page = doc[n]
        zoom = max(0.3, min(4.0, width / page.rect.width))
        return page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False).tobytes("png")
    finally:
        doc.close()


def _free_name(src):
    dest = src.with_name(f"{src.stem}-firmato.pdf")
    i = 2
    while dest.exists():
        dest = src.with_name(f"{src.stem}-firmato-{i}.pdf")
        i += 1
    return dest


def sign_pdf(src, placements, get_png):
    """Inserisce le firme e salva una copia accanto all'originale (che non viene toccato).
    placements: [{page, x, y, w, sig}] con x, y, w frazioni della pagina visibile.
    get_png(sig_id) -> bytes del PNG (KeyError se la firma non esiste)."""
    _need_fitz()
    pngs = {}
    for p in placements:
        if p["sig"] not in pngs:
            pngs[p["sig"]] = get_png(p["sig"])
    dest = _free_name(src)
    doc = _open(src)
    try:
        for p in placements:
            if not 0 <= p["page"] < doc.page_count:
                raise IndexError("pagina inesistente")
            png = pngs[p["sig"]]
            sw, sh = png_size(png)
            page = doc[p["page"]]
            rotated = bool(page.rotation)
            if rotated:
                try:
                    page.remove_rotation()      # stesso aspetto, rotazione 0: le coordinate visibili tornano valide
                    rotated = False
                except Exception:
                    pass
            r = page.rect
            w = max(0.02, min(1.0, float(p["w"]))) * r.width
            h = w * sh / sw
            if h > r.height:
                h, w = r.height, r.height * sw / sh
            x = min(max(float(p["x"]) * r.width, 0), r.width - w)
            y = min(max(float(p["y"]) * r.height, 0), r.height - h)
            rect = fitz.Rect(x, y, x + w, y + h)
            if rotated:
                rect = rect * page.derotation_matrix
            page.insert_image(rect, stream=png, overlay=True, keep_proportion=True)
        try:
            doc.save(str(dest), garbage=3, deflate=True)
        except OSError as exc:
            raise RuntimeError(f"Non riesco a salvare nella cartella del PDF: {exc}")
    finally:
        doc.close()
    return dest


def open_on_pc(path, app_desktop=None):
    """Apre il file sul PC: prima con l'app indicata (file .desktop), poi con quella predefinita.
    Solleva RuntimeError se nessun metodo riesce."""
    log = Path.home() / ".cache" / "deskdeck" / "apps.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    cmds = []
    if app_desktop:
        cmds.append(["gio", "launch", str(app_desktop), str(path)])
    cmds += [["gio", "open", str(path)], ["xdg-open", str(path)]]
    errors = []
    for cmd in cmds:
        if not shutil.which(cmd[0]):
            continue
        with open(log, "ab+") as f:
            f.write(f"\n=== {' '.join(cmd)} ===\n".encode())
            f.flush()
            start = f.tell()
            p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=f, stderr=f, start_new_session=True)
            try:
                rc = p.wait(timeout=4)
            except subprocess.TimeoutExpired:
                threading.Thread(target=p.wait, daemon=True).start()
                return
            f.seek(start)
            out = f.read().decode(errors="replace").strip()
        shown = {k: os.environ.get(k) for k in ("WAYLAND_DISPLAY", "DISPLAY")}
        print(f"[apri] {' '.join(cmd)} -> codice={rc} display={shown} {out[-300:]!r}", flush=True)
        if rc == 0 and not out:
            return
        errors.append(out[-300:] or f"{cmd[0]}: codice {rc}")
    raise RuntimeError("; ".join(errors) or "né gio né xdg-open sono disponibili")
