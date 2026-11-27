"""
Bol-Register API server.

- POST /api/transcribe : Hindi speech -> text with an on-premise Whisper model
                         (faster-whisper, CPU). No API key, no cloud.
- /api/visits          : sync store for visits captured offline on the phone.
- GET /api/visits.csv  : export in register / portal column order.
- Serves the web app from ../web.
"""
import csv
import io
import json
import logging
import os
import sqlite3
import threading
import time
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

log = logging.getLogger("bolreg")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = Path(os.getenv("WEB_DIR", ROOT / "web"))
DATA_DIR = Path(os.getenv("DATA_DIR", ROOT / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "bolreg.db"

STT_ENGINE = os.getenv("STT_ENGINE", "whisper").lower()   # whisper | off
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "small")        # tiny | base | small | medium
WHISPER_THREADS = int(os.getenv("WHISPER_THREADS", "4"))

# Biases Whisper toward Devanagari output and health vocabulary.
INITIAL_PROMPT = (
    "आशा कार्यकर्ता की घर विज़िट रिपोर्ट। सुनीता देवी के घर गई, सात महीने की गर्भवती है, "
    "वजन 52 किलो, बीपी 120/80, हीमोग्लोबिन 9.5, आयरन की गोली दी, पेंटा टीका, अगली विज़िट 15 दिन बाद।"
)
# Short replies during confirmation ("haan" / "nahi" / a one-field correction).
CONFIRM_PROMPT = "हाँ। हाँ जी, सही है। नहीं, गलत है। वजन 60 किलो। बीपी 130/90। हीमोग्लोबिन 10।"

app = FastAPI(title="Bol-Register", version="1.0.0")

# ---------------------------------------------------------------- database
_db_lock = threading.Lock()


def db():
    con = sqlite3.connect(DB_PATH, check_same_thread=False)
    con.row_factory = sqlite3.Row
    return con


with db() as _c:
    _c.execute(
        """CREATE TABLE IF NOT EXISTS visits (
            id TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            synced_at TEXT NOT NULL,
            data TEXT NOT NULL
        )"""
    )

# ---------------------------------------------------------------- speech model
_stt = {"state": "off" if STT_ENGINE == "off" else "loading", "error": None, "model": None}


def _load_model():
    try:
        from faster_whisper import WhisperModel

        t = time.time()
        log.info("Loading Whisper model '%s' (first run downloads it once)...", WHISPER_MODEL)
        _stt["model"] = WhisperModel(
            WHISPER_MODEL,
            device="cpu",
            compute_type="int8",
            cpu_threads=WHISPER_THREADS,
            download_root=str(DATA_DIR / "models"),
        )
        _stt["state"] = "ready"
        log.info("Whisper ready in %.1fs", time.time() - t)
    except Exception as e:  # noqa: BLE001 - surface any load error to the UI
        _stt["state"] = "error"
        _stt["error"] = str(e)
        log.exception("Whisper failed to load")


if STT_ENGINE == "whisper":
    threading.Thread(target=_load_model, daemon=True).start()


def _decode(raw: bytes):
    """Decode any browser audio (webm/ogg/wav/mp4) to 16 kHz mono float32."""
    import av
    import numpy as np

    container = av.open(io.BytesIO(raw))
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    chunks = []
    for frame in container.decode(audio=0):
        for f in resampler.resample(frame):
            chunks.append(f.to_ndarray().reshape(-1))
    for f in resampler.resample(None) or []:
        chunks.append(f.to_ndarray().reshape(-1))
    container.close()
    if not chunks:
        return np.zeros(0, dtype="float32")
    return np.concatenate(chunks).astype("float32") / 32768.0


_stt_lock = threading.Lock()


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "stt": {"engine": STT_ENGINE, "state": _stt["state"], "model": WHISPER_MODEL, "error": _stt["error"]},
    }


@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...), kind: str = Form("report")):
    if _stt["state"] != "ready":
        raise HTTPException(503, f"speech model {_stt['state']}")
    raw = await audio.read()
    if len(raw) > 15 * 1024 * 1024:
        raise HTTPException(413, "audio too long")
    t = time.time()
    try:
        samples = _decode(raw)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"could not decode audio: {e}") from e
    if samples.size < 16000 * 0.3:
        return {"text": "", "ms": 0, "seconds": 0}
    with _stt_lock:
        segs, _info = _stt["model"].transcribe(
            samples,
            language="hi",
            beam_size=1,
            vad_filter=True,
            initial_prompt=CONFIRM_PROMPT if kind == "confirm" else INITIAL_PROMPT,
            condition_on_previous_text=False,
        )
        text = "".join(s.text for s in segs).strip()
    ms = int((time.time() - t) * 1000)
    log.info("STT %s %.1fs audio in %d ms: %s", kind, samples.size / 16000, ms, text.encode("unicode_escape").decode())
    return {"text": text, "ms": ms, "seconds": round(samples.size / 16000, 1)}


# ---------------------------------------------------------------- visits
class SyncBody(BaseModel):
    visits: list[dict]


@app.post("/api/visits/sync")
def sync(body: SyncBody):
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    ids = []
    with _db_lock, db() as con:
        for v in body.visits[:500]:
            vid = str(v.get("id") or "")[:64]
            if not vid:
                continue
            con.execute(
                "INSERT INTO visits(id, created_at, synced_at, data) VALUES (?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET data=excluded.data, synced_at=excluded.synced_at",
                (vid, str(v.get("createdAt", now))[:32], now, json.dumps(v, ensure_ascii=False)),
            )
            ids.append(vid)
    return {"synced": ids, "at": now}


@app.get("/api/visits")
def list_visits():
    with db() as con:
        rows = con.execute("SELECT data FROM visits ORDER BY created_at DESC LIMIT 500").fetchall()
    return [json.loads(r["data"]) for r in rows]


@app.delete("/api/visits")
def clear_visits():
    with _db_lock, db() as con:
        con.execute("DELETE FROM visits")
    return {"ok": True}


CSV_COLS = [
    ("createdAt", "Visit date"), ("name", "Beneficiary"), ("husband", "Husband"), ("age", "Age"),
    ("visitType", "Visit type"), ("pregnancyMonth", "Pregnancy month"), ("childAgeMonths", "Child age (months)"),
    ("weightKg", "Weight (kg)"), ("bp", "BP"), ("hb", "Hb (g/dL)"), ("ifa", "IFA given"), ("ifaCount", "IFA count"),
    ("calcium", "Calcium"), ("vaccines", "Vaccines"), ("dangerSigns", "Danger signs"), ("referred", "Referred"),
    ("risk", "Risk"), ("nextVisit", "Next visit"), ("transcript", "Spoken report"),
]


@app.get("/api/visits.csv")
def export_csv():
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow([c[1] for c in CSV_COLS])
    for v in list_visits():
        row = []
        for key, _ in CSV_COLS:
            x = v.get(key, "")
            if key == "bp" and isinstance(x, dict):
                x = f"{x.get('sys')}/{x.get('dia')}"
            elif isinstance(x, list):
                x = "; ".join(map(str, x))
            elif isinstance(x, bool):
                x = "Yes" if x else "No"
            row.append(x)
        w.writerow(row)
    return Response(
        "﻿" + out.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=bol-register-visits.csv"},
    )


# ---------------------------------------------------------------- web app
@app.get("/")
def index():
    return FileResponse(WEB_DIR / "index.html")


@app.exception_handler(404)
async def not_found(_req, _exc):
    return JSONResponse({"error": "not found"}, status_code=404)


app.mount("/", StaticFiles(directory=WEB_DIR), name="web")
