import hashlib
import json
import os
import queue
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Dict, List

from fastapi import Body, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from db import (
    delete_saved_mix,
    init_db,
    insert_saved_mix,
    list_saved_mixes,
    upsert_song,
)
from piano_melody import (
    VALID_LEAD_INSTRUMENTS,
    detect_song_sections,
    generate_lead_from_vocals,
    recommend_lead_instrument,
)

BASE_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = BASE_DIR / "uploads"
STEMS_DIR = BASE_DIR / "stems"
VENV_DEMUCS = BASE_DIR / ".venv" / "bin" / "demucs"

UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
STEMS_DIR.mkdir(parents=True, exist_ok=True)
init_db()

app = FastAPI(title="Elroi Music AI Stem Separator")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

JOBS: Dict[str, dict] = {}
QUEUE_ORDER: List[str] = []
JOBS_LOCK = threading.Lock()
JOB_QUEUE: "queue.Queue[tuple[str, Path]]" = queue.Queue()
INSTRUMENT_STEMS = ("piano", "guitar", "other", "bass", "drums")
SERVABLE_STEMS = (
    "piano",
    "guitar",
    "other",
    "bass",
    "drums",
    "melody_violin",
    "melody_flute",
    "melody_saxophone",
    "melody_cello",
    "melody_piano",
)


def stem_dir_for(job_id: str) -> Path:
    return STEMS_DIR / job_id / "htdemucs_6s" / "input"


def meta_path_for(job_id: str) -> Path:
    return STEMS_DIR / job_id / "meta.json"


def save_job_meta(job_id: str, filename: str) -> None:
    try:
        mpath = meta_path_for(job_id)
        mpath.parent.mkdir(parents=True, exist_ok=True)
        mpath.write_text(json.dumps({"job_id": job_id, "filename": filename}))
        upsert_song(job_id, filename)
    except Exception:
        pass


def check_cached_stems(job_id: str) -> bool:
    sdir = stem_dir_for(job_id)
    return all((sdir / f"{s}.mp3").exists() for s in INSTRUMENT_STEMS)


def process_demucs_job(job_id: str, input_path: Path) -> None:
    out_root = STEMS_DIR / job_id
    out_root.mkdir(parents=True, exist_ok=True)

    cmd = [
        str(VENV_DEMUCS),
        "-n",
        "htdemucs_6s",
        "--mp3",
        "--mp3-bitrate",
        "192",
        "-j",
        "2",
        "-o",
        str(out_root),
        str(input_path),
    ]

    env = os.environ.copy()
    env["OMP_NUM_THREADS"] = "2"
    env["MKL_NUM_THREADS"] = "2"
    env["PYTHONUNBUFFERED"] = "1"

    started_at = time.time()
    with JOBS_LOCK:
        if job_id in JOBS:
            JOBS[job_id]["status"] = "processing"
            JOBS[job_id]["progress"] = 5
            JOBS[job_id]["started_at"] = started_at

    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=0,
            env=env,
        )
        pct_re = re.compile(r"(\d{1,3})%\|")
        buf = ""
        if proc.stdout:
            while True:
                chunk = proc.stdout.read(64)
                if not chunk:
                    break
                buf += chunk
                matches = pct_re.findall(buf)
                if matches:
                    pct = min(98, max(5, int(matches[-1])))
                    elapsed = max(1.0, time.time() - started_at)
                    with JOBS_LOCK:
                        if job_id in JOBS:
                            JOBS[job_id]["progress"] = max(
                                JOBS[job_id]["progress"], pct
                            )
                            JOBS[job_id]["elapsed_sec"] = int(elapsed)
                            if pct >= 8 and elapsed >= 3:
                                est_total = int((elapsed / pct) * 100)
                                JOBS[job_id]["estimated_total_sec"] = est_total
                                JOBS[job_id]["eta_sec"] = max(
                                    1, est_total - int(elapsed)
                                )
                if len(buf) > 512:
                    buf = buf[-128:]
        code = proc.wait()
        if code == 0 and check_cached_stems(job_id):
            with JOBS_LOCK:
                if job_id in JOBS:
                    JOBS[job_id]["status"] = "done"
                    JOBS[job_id]["progress"] = 100
                    JOBS[job_id]["eta_sec"] = 0
        else:
            with JOBS_LOCK:
                if job_id in JOBS:
                    JOBS[job_id]["status"] = "error"
                    JOBS[job_id]["error"] = f"Demucs exited with code {code}"
    except Exception as exc:
        with JOBS_LOCK:
            if job_id in JOBS:
                JOBS[job_id]["status"] = "error"
                JOBS[job_id]["error"] = str(exc)


def queue_worker() -> None:
    while True:
        job_id, input_path = JOB_QUEUE.get()
        try:
            if not check_cached_stems(job_id):
                process_demucs_job(job_id, input_path)
            else:
                with JOBS_LOCK:
                    if job_id in JOBS:
                        JOBS[job_id]["status"] = "done"
                        JOBS[job_id]["progress"] = 100
                        JOBS[job_id]["eta_sec"] = 0
        finally:
            JOB_QUEUE.task_done()


threading.Thread(target=queue_worker, daemon=True).start()


@app.get("/saved-mixes")
def api_list_saved_mixes():
    return {"items": list_saved_mixes()}


@app.post("/saved-mixes")
def api_save_mix(payload: dict = Body(...)):
    if not payload.get("id") or not payload.get("jobId"):
        raise HTTPException(status_code=400, detail="Missing id or jobId")
    saved = insert_saved_mix(payload)
    return {"ok": True, "item": saved}


@app.delete("/saved-mixes/{mix_id}")
def api_delete_saved_mix(mix_id: str):
    deleted = delete_saved_mix(mix_id)
    return {"ok": True, "deleted": deleted}


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/separate")
async def separate_audio(file: UploadFile = File(...)):
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty audio file")

    job_id = hashlib.sha256(data).hexdigest()[:16]
    filename = file.filename or "song.mp3"
    save_job_meta(job_id, filename)

    if check_cached_stems(job_id):
        with JOBS_LOCK:
            JOBS[job_id] = {
                "job_id": job_id,
                "status": "done",
                "progress": 100,
                "elapsed_sec": 0,
                "estimated_total_sec": 0,
                "eta_sec": 0,
                "filename": filename,
            }
            if job_id not in QUEUE_ORDER:
                QUEUE_ORDER.insert(0, job_id)
        return JOBS[job_id]

    job_upload_dir = UPLOAD_DIR / job_id
    job_upload_dir.mkdir(parents=True, exist_ok=True)
    ext = Path(filename).suffix or ".mp3"
    input_path = job_upload_dir / f"input{ext}"
    input_path.write_bytes(data)

    with JOBS_LOCK:
        existing = JOBS.get(job_id)
        if existing and existing.get("status") in ("queued", "processing"):
            return existing
        size_mb = max(0.5, len(data) / (1024 * 1024))
        est_total_sec = max(30, int(size_mb * 32))
        JOBS[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "progress": 0,
            "elapsed_sec": 0,
            "estimated_total_sec": est_total_sec,
            "eta_sec": est_total_sec,
            "filename": filename,
        }
        if job_id not in QUEUE_ORDER:
            QUEUE_ORDER.insert(0, job_id)

    JOB_QUEUE.put((job_id, input_path))
    return JOBS[job_id]


@app.get("/queue")
def get_queue():
    with JOBS_LOCK:
        # Include any cached stems from disk not yet in JOBS
        for d in sorted(
            STEMS_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True
        ):
            if not d.is_dir():
                continue
            jid = d.name
            if jid not in JOBS and check_cached_stems(jid):
                name = jid
                mpath = meta_path_for(jid)
                if mpath.exists():
                    try:
                        name = json.loads(mpath.read_text()).get("filename", jid)
                    except Exception:
                        pass
                JOBS[jid] = {
                    "job_id": jid,
                    "status": "done",
                    "progress": 100,
                    "elapsed_sec": 0,
                    "estimated_total_sec": 0,
                    "eta_sec": 0,
                    "filename": name,
                }
                QUEUE_ORDER.append(jid)

        items = []
        for jid in QUEUE_ORDER:
            if jid in JOBS:
                item = dict(JOBS[jid])
                if item.get("status") == "processing" and item.get("started_at"):
                    item["elapsed_sec"] = int(time.time() - item["started_at"])
                items.append(item)
        return {"items": items}

@app.get("/jobs/{job_id}")
def get_job(job_id: str):
    if check_cached_stems(job_id):
        return {
            "job_id": job_id,
            "status": "done",
            "progress": 100,
            "eta_sec": 0,
            "stems": {s: f"/music/api/stems/{job_id}/{s}.mp3" for s in INSTRUMENT_STEMS},
        }
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        out = dict(job)
        if out.get("status") == "processing" and out.get("started_at"):
            out["elapsed_sec"] = int(time.time() - out["started_at"])
        return out


@app.get("/sections/{job_id}")
def get_song_sections(job_id: str):
    if not check_cached_stems(job_id):
        raise HTTPException(status_code=404, detail="Separated stems not ready")
    sec_path = STEMS_DIR / job_id / "sections.json"
    if sec_path.exists():
        try:
            return {"sections": json.loads(sec_path.read_text())}
        except Exception:
            pass
    sdir = stem_dir_for(job_id)
    vox = sdir / "vocals.mp3"
    band = sdir / "other.mp3"
    if not vox.exists() or not band.exists():
        raise HTTPException(status_code=404, detail="Stems not found")
    sections = detect_song_sections(vox, band)
    try:
        sec_path.write_text(json.dumps(sections))
    except Exception:
        pass
    return {"sections": sections}


@app.get("/recommend-lead/{job_id}")
def get_lead_recommendation(job_id: str):
    if not check_cached_stems(job_id):
        raise HTTPException(status_code=404, detail="Separated stems not ready")
    rec_path = STEMS_DIR / job_id / "lead_rec.json"
    if rec_path.exists():
        try:
            return json.loads(rec_path.read_text())
        except Exception:
            pass
    vox = stem_dir_for(job_id) / "vocals.mp3"
    if not vox.exists():
        raise HTTPException(status_code=404, detail="Vocals stem not found")
    result = recommend_lead_instrument(vox)
    try:
        rec_path.write_text(json.dumps(result))
    except Exception:
        pass
    return result


@app.post("/lead-melody/{job_id}")
def build_lead_melody(
    job_id: str,
    instrument: str = Query("violin"),
):
    if instrument not in VALID_LEAD_INSTRUMENTS:
        raise HTTPException(status_code=400, detail="Unsupported lead instrument")
    if not check_cached_stems(job_id):
        raise HTTPException(status_code=404, detail="Separated stems not ready")
    sdir = stem_dir_for(job_id)
    vox = sdir / "vocals.mp3"
    out_mp3 = sdir / f"melody_{instrument}.mp3"
    if not vox.exists():
        raise HTTPException(status_code=404, detail="Vocals stem not found")
    if not out_mp3.exists():
        generate_lead_from_vocals(vox, out_mp3, instrument)  # type: ignore[arg-type]
    return {
        "ok": True,
        "job_id": job_id,
        "instrument": instrument,
        "url": f"/music/api/stems/{job_id}/melody_{instrument}.mp3",
    }


@app.post("/violin-melody/{job_id}")
def build_violin_melody(job_id: str):
    return build_lead_melody(job_id, instrument="violin")


@app.get("/stems/{job_id}/{stem_name}.mp3")
def get_stem(job_id: str, stem_name: str):
    if stem_name not in SERVABLE_STEMS:
        raise HTTPException(status_code=404, detail="Unknown stem")
    path = stem_dir_for(job_id) / f"{stem_name}.mp3"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Stem not ready")
    return FileResponse(path, media_type="audio/mpeg")


@app.get("/mix/{job_id}.mp3")
def download_mixed_instrumental(
    job_id: str,
    piano: float = Query(1.0, ge=0.0, le=1.5),
    guitar: float = Query(1.0, ge=0.0, le=1.5),
    other: float = Query(1.0, ge=0.0, le=1.5),
    bass: float = Query(1.0, ge=0.0, le=1.5),
    drums: float = Query(1.0, ge=0.0, le=1.5),
    melody_violin: float = Query(0.0, ge=0.0, le=1.5),
    lead_instrument: str = Query("violin"),
    lead_volume: float = Query(0.0, ge=0.0, le=1.5),
):
    if not check_cached_stems(job_id):
        raise HTTPException(status_code=404, detail="Separated stems not found")

    weights = {
        "piano": piano,
        "guitar": guitar,
        "other": other,
        "bass": bass,
        "drums": drums,
    }
    sdir = stem_dir_for(job_id)
    if lead_volume > 0.01 and lead_instrument in VALID_LEAD_INSTRUMENTS:
        stem_key = f"melody_{lead_instrument}"
        if (sdir / f"{stem_key}.mp3").exists():
            weights[stem_key] = lead_volume
    elif melody_violin > 0.01 and (sdir / "melody_violin.mp3").exists():
        weights["melody_violin"] = melody_violin

    active = [(s, w) for s, w in weights.items() if w > 0.01]
    if not active:
        raise HTTPException(status_code=400, detail="Enable at least one instrument")

    out_file = STEMS_DIR / job_id / "mixed_instrumental.mp3"

    inputs = []
    filters = []
    mix_labels = []
    for idx, (stem, weight) in enumerate(active):
        inputs.extend(["-i", str(sdir / f"{stem}.mp3")])
        filters.append(f"[{idx}:a]volume={weight:.2f}[a{idx}]")
        mix_labels.append(f"[a{idx}]")

    if len(active) == 1:
        filter_complex = f"{filters[0].replace('[a0]', '[out]')}"
    else:
        filter_complex = (
            ";".join(filters)
            + f";{''.join(mix_labels)}amix=inputs={len(active)}:normalize=0[out]"
        )

    cmd = [
        "ffmpeg",
        "-y",
        *inputs,
        "-filter_complex",
        filter_complex,
        "-map",
        "[out]",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        str(out_file),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not out_file.exists():
        raise HTTPException(status_code=500, detail="Failed to render instrumental mix")

    base_name = "instrumental"
    if meta_path_for(job_id).exists():
        try:
            fn = json.loads(meta_path_for(job_id).read_text()).get("filename", "")
            if fn:
                base_name = Path(fn).stem
        except Exception:
            pass

    return FileResponse(
        out_file,
        media_type="audio/mpeg",
        filename=f"{base_name}-instrumental.mp3",
    )


@app.get("/library")
def list_separated_library():
    items = []
    for d in sorted(STEMS_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if not d.is_dir():
            continue
        jid = d.name
        if not check_cached_stems(jid):
            continue
        name = jid
        mpath = meta_path_for(jid)
        if mpath.exists():
            try:
                name = json.loads(mpath.read_text()).get("filename", jid)
            except Exception:
                pass
        items.append({"job_id": jid, "filename": name})
    return {"items": items}


VIDEO_THEMES = {
    "sanctuary-gold": ("#0b1020", "#1f294d", "#452707", "#f59e0b"),
    "heavenly-blue": ("#060d1f", "#0f2a54", "#164e63", "#38bdf8"),
    "night-worship": ("#070712", "#1e1b4b", "#311042", "#c084fc"),
    "warm-sunrise": ("#1a0b0e", "#4c1d24", "#7c2d12", "#fb923c"),
}


def sanitize_drawtext(text: str) -> str:
    return (
        text.replace("\\", "")
        .replace(":", " ")
        .replace("'", "")
        .replace('"', "")
        .strip()[:80]
    )


@app.post("/export-mp4")
async def export_mp4(
    title: str = Form("Elroi Music"),
    subtitle: str = Form("Live Instrumental Worship"),
    theme: str = Form("sanctuary-gold"),
    job_id: str = Form(""),
    piano: float = Form(1.0),
    guitar: float = Form(1.0),
    other: float = Form(1.0),
    bass: float = Form(1.0),
    drums: float = Form(1.0),
    melody_violin: float = Form(0.0),
    lead_instrument: str = Form("violin"),
    lead_volume: float = Form(0.0),
    file: UploadFile | None = File(None),
):
    export_id = hashlib.sha256(
        f"{time.time()}-{title}-{job_id}".encode()
    ).hexdigest()[:12]
    work_dir = UPLOAD_DIR / f"mp4_{export_id}"
    work_dir.mkdir(parents=True, exist_ok=True)
    audio_path = work_dir / "audio.mp3"
    mp4_path = work_dir / "worship-video.mp4"

    if file is not None:
        data = await file.read()
        if not data:
            raise HTTPException(status_code=400, detail="Empty audio file")
        ext = Path(file.filename or "audio.webm").suffix or ".webm"
        raw_path = work_dir / f"raw{ext}"
        raw_path.write_bytes(data)
        conv = subprocess.run(
            ["ffmpeg", "-y", "-i", str(raw_path), "-c:a", "libmp3lame", "-b:a", "192k", str(audio_path)],
            capture_output=True,
            text=True,
        )
        if conv.returncode != 0 or not audio_path.exists():
            raise HTTPException(status_code=500, detail="Failed to decode uploaded audio")
    elif job_id and check_cached_stems(job_id):
        weights = {"piano": piano, "guitar": guitar, "other": other, "bass": bass, "drums": drums}
        sdir = stem_dir_for(job_id)
        if lead_volume > 0.01 and lead_instrument in VALID_LEAD_INSTRUMENTS:
            stem_key = f"melody_{lead_instrument}"
            if (sdir / f"{stem_key}.mp3").exists():
                weights[stem_key] = lead_volume
        elif melody_violin > 0.01 and (sdir / "melody_violin.mp3").exists():
            weights["melody_violin"] = melody_violin
        active = [(s, w) for s, w in weights.items() if w > 0.01]
        if not active:
            raise HTTPException(status_code=400, detail="Enable at least one instrument")
        inputs, filters, mix_labels = [], [], []
        for idx, (stem, weight) in enumerate(active):
            inputs.extend(["-i", str(sdir / f"{stem}.mp3")])
            filters.append(f"[{idx}:a]volume={weight:.2f}[a{idx}]")
            mix_labels.append(f"[a{idx}]")
        fc = (
            filters[0].replace("[a0]", "[out]")
            if len(active) == 1
            else ";".join(filters) + f";{''.join(mix_labels)}amix=inputs={len(active)}:normalize=0[out]"
        )
        mix_res = subprocess.run(
            ["ffmpeg", "-y", *inputs, "-filter_complex", fc, "-map", "[out]", "-c:a", "libmp3lame", "-b:a", "192k", str(audio_path)],
            capture_output=True,
            text=True,
        )
        if mix_res.returncode != 0 or not audio_path.exists():
            raise HTTPException(status_code=500, detail="Failed to mix instrumental stems")
    else:
        raise HTTPException(status_code=400, detail="Provide an audio file or a completed job_id")

    c0, c1, c2, wave_col = VIDEO_THEMES.get(theme, VIDEO_THEMES["sanctuary-gold"])
    safe_title = sanitize_drawtext(title) or "Elroi Music"
    safe_sub = sanitize_drawtext(subtitle) or "Live Instrumental Worship"

    filter_complex = (
        f"gradients=s=1280x720:r=24:c0={c0}:c1={c1}:c2={c2}:speed=0.05[bg];"
        f"[0:a]showwaves=s=1280x160:mode=cline:rate=24:colors={wave_col}@0.85[waves];"
        f"[bg][waves]overlay=0:H-180[bgw];"
        f"[bgw]drawtext=text='{safe_title}':fontcolor=white:fontsize=54:x=(w-text_w)/2:y=(h-text_h)/2-40,"
        f"drawtext=text='{safe_sub}':fontcolor=white@0.78:fontsize=26:x=(w-text_w)/2:y=(h-text_h)/2+30[vout]"
    )

    vid_res = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(audio_path),
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-map",
            "0:a",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "24",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-shortest",
            str(mp4_path),
        ],
        capture_output=True,
        text=True,
    )
    if vid_res.returncode != 0 or not mp4_path.exists():
        raise HTTPException(status_code=500, detail=f"MP4 render failed: {vid_res.stderr[-300:]}")

    safe_filename = re.sub(r"[^a-zA-Z0-9_-]+", "-", safe_title).strip("-") or "worship-video"
    return FileResponse(
        mp4_path,
        media_type="video/mp4",
        filename=f"{safe_filename}.mp4",
    )
