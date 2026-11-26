"""Server FastAPI: abbinamento con PIN, elenco app, avvio, icone."""
import asyncio
import hashlib
import hmac
import json
import os
import secrets
import socket
import time
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.requests import HTTPConnection

from .apps import Catalog, launch
from . import pdfs
from .signatures import SignatureStore, decode_data_url
from .clipboard import ClipboardService
from .config import Config
from .inputdev import Inputs
from .media import MediaService

COOKIE = "deskdeck_token"
MAX_PIN_FAILS = 5
STATIC = Path(__file__).parent / "static"

cfg = Config()
catalog = Catalog()
inputs = Inputs()
clip = ClipboardService()
pdf_tree = pdfs.PdfTree()
signatures = SignatureStore()
advertise = {"ip": "127.0.0.1", "port": 8000}
clip_subs = set()
media = MediaService()
media_subs = set()
media.has_subscribers = lambda: bool(media_subs)
clip.has_subscribers = lambda: bool(clip_subs)
inputs.clip_set = clip.set_text


class Pairing:
    """PIN a 6 cifre. Dopo 5 tentativi errati o un abbinamento riuscito viene rigenerato."""

    def __init__(self):
        self.pin = ""
        self.fails = 0
        self.on_new_pin = lambda pin: None
        self.on_paired = lambda ua: None

    def rotate(self):
        self.pin = f"{secrets.randbelow(10**6):06d}"
        self.fails = 0
        self.on_new_pin(self.pin)


pairing = Pairing()


@asynccontextmanager
async def lifespan(_app):
    await clip.start()
    await media.start()
    yield
    await media.stop()
    await clip.stop()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def no_cache_static(request: Request, call_next):
    resp = await call_next(request)
    if request.url.path.startswith("/static") or request.url.path == "/":
        resp.headers["Cache-Control"] = "no-cache"
    return resp


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def is_authed(conn: HTTPConnection) -> bool:
    token = conn.cookies.get(COOKIE)
    if not token:
        return False
    h = _hash(token)
    return any(hmac.compare_digest(h, t["hash"]) for t in cfg.data["tokens"])


def require_auth(conn: HTTPConnection) -> None:
    if not is_authed(conn):
        raise HTTPException(401, "Telefono non abbinato")


# ---------- pagine e abbinamento ----------

@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/api/status")
def status(request: Request):
    ok = is_authed(request)
    return {"paired": ok, "host": socket.gethostname() if ok else None}


class PairBody(BaseModel):
    pin: str


@app.post("/api/pair")
def pair(body: PairBody, request: Request, response: Response):
    if not hmac.compare_digest(body.pin.strip().encode(), pairing.pin.encode()):
        pairing.fails += 1
        if pairing.fails >= MAX_PIN_FAILS:
            pairing.rotate()
            raise HTTPException(403, "Troppi tentativi: guarda il nuovo PIN nel terminale del PC")
        raise HTTPException(403, "PIN errato")
    token = secrets.token_urlsafe(32)
    cfg.data["tokens"].append({
        "hash": _hash(token),
        "created": int(time.time()),
        "ua": request.headers.get("user-agent", "")[:120],
    })
    cfg.save()
    pairing.on_paired(request.headers.get("user-agent", ""))
    response.set_cookie(COOKIE, token, max_age=60 * 60 * 24 * 365, httponly=True, samesite="lax", path="/")
    pairing.rotate()
    return {"ok": True}


@app.post("/api/logout")
def logout(request: Request, response: Response, _=Depends(require_auth)):
    h = _hash(request.cookies[COOKIE])
    cfg.data["tokens"] = [t for t in cfg.data["tokens"] if t["hash"] != h]
    cfg.save()
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


# ---------- app ----------

@app.get("/api/apps")
def pinned_apps(_=Depends(require_auth)):
    out = []
    for app_id in cfg.data["pinned"]:
        a = catalog.get(app_id)
        if a:
            out.append({"id": a.id, "name": a.name})
    return out


@app.get("/api/apps/all")
def all_apps(refresh: int = 0, _=Depends(require_auth)):
    if refresh:
        catalog.scan()
    return [{"id": a.id, "name": a.name} for a in catalog.listing()]


class PinnedBody(BaseModel):
    ids: list[str]


@app.put("/api/apps/pinned")
def set_pinned(body: PinnedBody, _=Depends(require_auth)):
    ids, seen = [], set()
    for i in body.ids:
        if i not in seen and catalog.get(i):
            seen.add(i)
            ids.append(i)
    cfg.data["pinned"] = ids
    cfg.save()
    return {"ok": True}


class LaunchBody(BaseModel):
    id: str


@app.post("/api/launch")
def launch_app(body: LaunchBody, _=Depends(require_auth)):
    a = catalog.get(body.id)
    if not a:
        raise HTTPException(404, "App non trovata")
    try:
        launch(a)
    except RuntimeError as e:
        raise HTTPException(500, str(e))
    return {"ok": True}


@app.get("/api/icon/{app_id}")
def icon(app_id: str, _=Depends(require_auth)):
    a = catalog.get(app_id)
    if not a or not a.icon_path:
        raise HTTPException(404)
    return FileResponse(a.icon_path, headers={"Cache-Control": "private, max-age=86400"})



# ---------- firme e PDF ----------

def _pdf(pid: str):
    path = pdf_tree.get(pid)
    if not path or not path.is_file():
        raise HTTPException(404, "File non trovato: aggiorna l'elenco")
    return path


@app.get("/api/signatures")
def signatures_list(_=Depends(require_auth)):
    return signatures.list()


@app.get("/api/signatures/{sid}/image")
def signature_image(sid: str, _=Depends(require_auth)):
    path = signatures.path(sid)
    if not path or not path.exists():
        raise HTTPException(404, "Firma non trovata")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})


class SignatureNew(BaseModel):
    name: str = ""
    png: str


@app.post("/api/signatures")
def signature_create(body: SignatureNew, _=Depends(require_auth)):
    try:
        return signatures.add(body.name, decode_data_url(body.png))
    except ValueError as exc:
        raise HTTPException(400, str(exc))


class SignatureRename(BaseModel):
    name: str


@app.patch("/api/signatures/{sid}")
def signature_rename(sid: str, body: SignatureRename, _=Depends(require_auth)):
    item = signatures.rename(sid, body.name)
    if not item:
        raise HTTPException(404, "Firma non trovata")
    return item


@app.delete("/api/signatures/{sid}")
def signature_delete(sid: str, _=Depends(require_auth)):
    if not signatures.delete(sid):
        raise HTTPException(404, "Firma non trovata")
    return {"ok": True}


@app.get("/api/pdftree")
def pdf_tree_get(_=Depends(require_auth)):
    return pdf_tree.ensure()


@app.post("/api/pdftree/refresh")
def pdf_tree_refresh(_=Depends(require_auth)):
    return pdf_tree.build()


@app.get("/api/pdf/{pid}/info")
def pdf_info(pid: str, _=Depends(require_auth)):
    path = _pdf(pid)
    try:
        return {"name": path.name, **pdfs.info(path)}
    except RuntimeError as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:
        raise HTTPException(400, f"PDF non leggibile: {exc}")


@app.get("/api/pdf/{pid}/page/{n}")
def pdf_page(pid: str, n: int, w: int = 1000, _=Depends(require_auth)):
    path = _pdf(pid)
    try:
        png = pdfs.render_page(path, n, max(300, min(w, 2000)))
    except IndexError:
        raise HTTPException(404, "Pagina inesistente")
    except RuntimeError as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:
        raise HTTPException(400, f"Pagina non leggibile: {exc}")
    return Response(png, media_type="image/png", headers={"Cache-Control": "private, max-age=60"})


class Placement(BaseModel):
    page: int
    x: float
    y: float
    w: float
    sig: str


class SignBody(BaseModel):
    placements: list[Placement]


@app.post("/api/pdf/{pid}/sign")
def pdf_sign(pid: str, body: SignBody, _=Depends(require_auth)):
    src = _pdf(pid)
    if not 1 <= len(body.placements) <= 50:
        raise HTTPException(400, "Nessuna firma da inserire")
    try:
        dest = pdfs.sign_pdf(src, [p.model_dump() for p in body.placements], signatures.png)
    except KeyError:
        raise HTTPException(400, "Una delle firme scelte non esiste più")
    except (RuntimeError, IndexError) as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:
        raise HTTPException(500, f"Firma non riuscita: {exc}")
    return pdf_tree.describe(dest)


@app.get("/api/pdf/{pid}/download")
def pdf_download(pid: str, _=Depends(require_auth)):
    path = _pdf(pid)
    return FileResponse(path, media_type="application/pdf", filename=path.name)


def _pdf_app_desktop():
    """File .desktop dell'app preferita per i PDF (DECKDECK_PDF_APP, predefinito: pdfcraft)."""
    want = os.environ.get("DECKDECK_PDF_APP", "pdfcraft").strip().lower()
    if not want or want == "default":
        return None
    for a in catalog.listing():
        if want in a.name.lower() or want in a.id.lower():
            return a.path
    return None


@app.post("/api/pdf/{pid}/open")
def pdf_open(pid: str, _=Depends(require_auth)):
    try:
        pdfs.open_on_pc(_pdf(pid), _pdf_app_desktop())
    except (OSError, RuntimeError) as exc:
        raise HTTPException(500, f"Impossibile aprire il file sul PC: {exc}")
    return {"ok": True}


# ---------- dati di abbinamento (solo dal PC stesso) ----------

@app.get("/api/local/pairing")
def local_pairing(request: Request):
    host = request.headers.get("host", "").rsplit(":", 1)[0].strip("[]")
    if not request.client or request.client.host not in ("127.0.0.1", "::1") or host not in ("127.0.0.1", "localhost", "::1"):
        raise HTTPException(403, "Disponibile solo dal PC")
    ip, port = advertise["ip"], advertise["port"]
    return {"ip": ip, "port": port, "pin": pairing.pin, "url": f"http://{ip}:{port}/?pin={pairing.pin}",
            "paired": len(cfg.data["tokens"])}


# ---------- musica ----------

async def broadcast_media(state):
    for w in list(media_subs):
        try:
            await w.send_json({"t": "media", **state})
        except Exception:
            media_subs.discard(w)


media.on_change = broadcast_media


async def handle_media(ws: WebSocket, m: dict):
    t = m["t"]
    if t == "media_sub":
        media_subs.add(ws)
        state = await media.refresh(force=True)
        await ws.send_json({"t": "media", **state})
    elif t == "media_unsub":
        media_subs.discard(ws)
    elif t == "media_cmd":
        try:
            await media.command(m)
        except Exception as exc:
            await ws.send_json({"t": "toast", "msg": f"Musica: {exc}", "bad": True})


@app.get("/api/media/art/{aid}")
def media_art(aid: str, _=Depends(require_auth)):
    res = media.art(aid)
    if not res:
        raise HTTPException(404, "Copertina non disponibile")
    return Response(res[0], media_type=res[1], headers={"Cache-Control": "private, max-age=3600"})


# ---------- appunti ----------

def _clip_payload():
    return {"t": "clip", "backend": clip.backend, "error": clip.error,
            "items": [{"id": i["id"], "preview": i["text"][:400], "len": len(i["text"])} for i in clip.items]}


async def broadcast_clip():
    payload = _clip_payload()
    for w in list(clip_subs):
        try:
            await w.send_json(payload)
        except Exception:
            clip_subs.discard(w)


clip.on_change = broadcast_clip


async def handle_clip(ws: WebSocket, m: dict):
    t = m["t"]
    if t == "clip_sub":
        clip_subs.add(ws)
        await clip.refresh()
        await ws.send_json(_clip_payload())
    elif t == "clip_unsub":
        clip_subs.discard(ws)
    elif t == "clip_clear":
        await clip.clear()
    elif t == "clip_paste":
        text = clip.get(str(m.get("id", "")))
        if text is None:
            await ws.send_json({"t": "toast", "msg": "Elemento non più disponibile"})
            return
        mode = m.get("mode", "paste")
        try:
            await clip.set_text(text)
        except Exception as exc:
            await ws.send_json({"t": "toast", "msg": f"Appunti non scrivibili: {exc}", "bad": True})
            return
        if mode == "copy":
            await ws.send_json({"t": "toast", "msg": "Copiato negli appunti del PC"})
            return
        if not inputs.ready:
            await ws.send_json({"t": "toast", "msg": "Copiato, ma la tastiera virtuale non è disponibile", "bad": True})
            return
        await asyncio.sleep(0.1)
        inputs.press("KEY_V", ("ctrl", "shift") if mode == "terminal" else ("ctrl",))
        await ws.send_json({"t": "toast", "msg": "Incollato"})


# ---------- touchpad e tastiera (WebSocket) ----------

@app.websocket("/ws")
async def ws_input(ws: WebSocket):
    origin = ws.headers.get("origin")
    if not is_authed(ws) or (origin and urlparse(origin).netloc != ws.headers.get("host")):
        await ws.close(code=4401)
        return
    await ws.accept()
    await ws.send_json({"t": "hello", "input": inputs.ready, "error": inputs.error,
                        "layout": inputs.layout_name})
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
                kind = str(msg.get("t", "")) if isinstance(msg, dict) else ""
                if kind.startswith("clip_"):
                    await handle_clip(ws, msg)
                elif kind.startswith("media_"):
                    await handle_media(ws, msg)
                else:
                    await inputs.handle(msg)
            except Exception as exc:  # un messaggio errato non deve chiudere la connessione
                print(f"[input] errore: {exc!r}", flush=True)
    except WebSocketDisconnect:
        pass
    finally:
        clip_subs.discard(ws)
        media_subs.discard(ws)
        inputs.release_all()


app.mount("/static", StaticFiles(directory=STATIC), name="static")
