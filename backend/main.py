from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse

from .core.models import NotesUpdateRequest, ProjectDetail, ProjectMetadata, ScoreSettingsRequest
from .core.pipeline import manager

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger(__name__)

app = FastAPI(
    title="Transcriptor Studio API",
    version="1.0.0",
    description="Local AI 6-stem separation, Original-Timbre Auto-Sampler MIDI, Practice DSP & Vector PDF Sheet Music API",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _parse_stems_param(stems: Optional[str]) -> Optional[List[str]]:
    if not stems or stems.strip().lower() in ("all", "full"):
        return None
    parts = [s.strip() for s in stems.split(",") if s.strip()]
    return parts or None


@app.get("/api/health")
def health_check():
    engines = {}
    for pkg in ("demucs", "basic_pitch", "onnxruntime", "music21", "verovio", "pymupdf", "pedalboard"):
        try:
            __import__(pkg)
            engines[pkg] = True
        except Exception:
            engines[pkg] = False
    return {"status": "ok", "engines": engines}


@app.get("/api/projects", response_model=List[ProjectMetadata])
def list_projects():
    return manager.list_projects()


@app.post("/api/projects/upload", response_model=ProjectMetadata)
async def upload_audio(
    file: UploadFile = File(...),
    title: Optional[str] = Form(default=None),
    use_demucs: bool = Form(default=True),
    solo_instrument: Optional[str] = Form(default=None),
):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Missing audio filename")
    raw = await file.read()
    if len(raw) < 128:
        raise HTTPException(status_code=400, detail="Uploaded audio file is empty or invalid")
    mode_val = (solo_instrument or "").strip().lower()
    demucs_model = "htdemucs" if mode_val == "auto4" else "htdemucs_6s"
    clean_solo = mode_val if mode_val and mode_val not in ("auto", "auto4") else None
    return manager.create_from_upload(
        original_filename=file.filename,
        file_bytes=raw,
        title=title,
        use_demucs=use_demucs,
        solo_instrument=clean_solo,
        demucs_model=demucs_model,
    )


@app.post("/api/projects/demo", response_model=ProjectDetail)
def create_demo_project(sync: bool = Query(default=False)):
    return manager.create_demo_project(synchronous=sync)


@app.get("/api/projects/{project_id}", response_model=ProjectDetail)
def get_project(project_id: str):
    proj = manager.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    return proj


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str):
    deleted = manager.delete_project(project_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"deleted": True, "id": project_id}


@app.get("/api/projects/{project_id}/events")
async def project_events(project_id: str):
    """Server-Sent Events stream reporting real-time AI separation & transcription progress."""
    if not manager.get_project(project_id):
        raise HTTPException(status_code=404, detail="Project not found")

    async def event_stream():
        last_sent = ""
        while True:
            proj = manager.get_project(project_id)
            if not proj:
                break
            payload = json.dumps(
                {
                    "id": proj.id,
                    "status": proj.status,
                    "progress": proj.progress,
                    "stage": proj.stage,
                    "error": proj.error,
                }
            )
            if payload != last_sent:
                yield f"data: {payload}\n\n"
                last_sent = payload
            if proj.status in ("ready", "error"):
                break
            await asyncio.sleep(0.35)

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@app.get("/api/projects/{project_id}/audio/{stem}")
def get_stem_audio(project_id: str, stem: str):
    proj = manager.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    p_dir = manager._project_dir(project_id)
    target = p_dir / "source.wav" if stem == "mix" else p_dir / "stems" / f"{stem}.wav"
    if not target.exists():
        raise HTTPException(status_code=404, detail=f"Audio '{stem}' not found")
    return FileResponse(str(target), media_type="audio/wav", filename=f"{proj.title}_{stem}.wav")


@app.get("/api/projects/{project_id}/samples/{stem}/{filename}")
def get_sampler_asset(project_id: str, stem: str, filename: str):
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    target = manager._project_dir(project_id) / "samples" / stem / filename
    if not target.exists():
        raise HTTPException(status_code=404, detail="Sample not found")
    media = "audio/wav" if filename.endswith(".wav") else "text/plain"
    return FileResponse(str(target), media_type=media, filename=filename)


@app.get("/api/projects/{project_id}/musicxml")
def get_musicxml(
    project_id: str,
    stems: Optional[str] = Query(default=None),
    transpose: Optional[int] = Query(default=None, ge=-12, le=12),
    quantize: Optional[str] = Query(default=None),
    chords: Optional[bool] = Query(default=None),
):
    try:
        xml_str = manager.get_musicxml(
            project_id,
            selected_stems=_parse_stems_param(stems),
            transpose_semitones=transpose,
            quantize_grid=quantize,
            include_chords=chords,
        )
        return Response(content=xml_str, media_type="application/xml")
    except KeyError:
        raise HTTPException(status_code=404, detail="Project not found")


@app.post("/api/projects/{project_id}/clean", response_model=ProjectDetail)
def clean_overtones(project_id: str):
    """Run spectral overtone suppression & monophonic de-glitching on an existing project."""
    try:
        return manager.clean_project_overtones(project_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Project not found")


@app.put("/api/projects/{project_id}/notes", response_model=ProjectDetail)
def update_notes(project_id: str, body: NotesUpdateRequest):
    try:
        return manager.update_stem_notes(project_id, body.stem, body.notes)
    except KeyError:
        raise HTTPException(status_code=404, detail="Project not found")


@app.patch("/api/projects/{project_id}/settings", response_model=ProjectDetail)
def update_settings(project_id: str, body: ScoreSettingsRequest):
    try:
        return manager.update_settings(
            project_id,
            title=body.title,
            bpm=body.bpm,
            time_signature=body.time_signature,
            quantize_grid=body.quantize_grid,
            transpose_semitones=body.transpose_semitones,
            include_chords=body.include_chords,
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="Project not found")


@app.get("/api/projects/{project_id}/export/pdf")
def export_pdf(
    project_id: str,
    stems: Optional[str] = Query(default=None),
    transpose: Optional[int] = Query(default=None, ge=-12, le=12),
    quantize: Optional[str] = Query(default=None),
    chords: Optional[bool] = Query(default=None),
    title: Optional[str] = Query(default=None),
):
    proj = manager.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    pdf_path = manager.export_pdf(
        project_id,
        selected_stems=_parse_stems_param(stems),
        transpose_semitones=transpose,
        quantize_grid=quantize,
        include_chords=chords,
        title_override=title,
    )
    chosen_title = (title or "").strip() or proj.title
    safe_name = "".join(c if c.isalnum() or c in ("-", "_", " ") else "_" for c in chosen_title).strip().replace(" ", "_") or "score"
    return FileResponse(
        str(pdf_path),
        media_type="application/pdf",
        filename=f"{safe_name}_sheet_music.pdf",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
    )


@app.get("/api/projects/{project_id}/export/midi")
def export_midi(
    project_id: str,
    stems: Optional[str] = Query(default=None),
    transpose: Optional[int] = Query(default=None, ge=-12, le=12),
    quantized: bool = Query(default=False),
):
    proj = manager.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    mid_path = manager.export_midi(
        project_id,
        selected_stems=_parse_stems_param(stems),
        transpose_semitones=transpose,
        quantized=quantized,
    )
    safe_name = proj.title.replace(" ", "_")
    return FileResponse(str(mid_path), media_type="audio/midi", filename=f"{safe_name}.mid")


@app.get("/api/projects/{project_id}/export/musicxml")
def export_musicxml(
    project_id: str,
    stems: Optional[str] = Query(default=None),
    transpose: Optional[int] = Query(default=None, ge=-12, le=12),
):
    proj = manager.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    xml_str = manager.get_musicxml(
        project_id,
        selected_stems=_parse_stems_param(stems),
        transpose_semitones=transpose,
    )
    safe_name = proj.title.replace(" ", "_")
    return Response(
        content=xml_str,
        media_type="application/vnd.recordare.musicxml+xml",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.musicxml"'},
    )


@app.get("/api/projects/{project_id}/export/audio")
def export_processed_audio(
    project_id: str,
    stem: str = Query(default="mix"),
    tempo_ratio: float = Query(default=1.0, ge=0.25, le=2.0),
    transpose: int = Query(default=0, ge=-12, le=12),
):
    proj = manager.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    try:
        out_wav = manager.export_processed_audio(
            project_id, stem=stem, tempo_ratio=tempo_ratio, transpose_semitones=transpose
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    safe_name = proj.title.replace(" ", "_")
    return FileResponse(
        str(out_wav),
        media_type="audio/wav",
        filename=f"{safe_name}_{stem}_{int(round(tempo_ratio * 100))}pct_t{transpose}.wav",
    )


@app.get("/api/projects/{project_id}/export/bundle")
def export_bundle(
    project_id: str,
    tempo_ratio: float = Query(default=1.0, ge=0.25, le=2.0),
    transpose: int = Query(default=0, ge=-12, le=12),
):
    proj = manager.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    zip_path = manager.export_daw_bundle(
        project_id, tempo_ratio=tempo_ratio, transpose_semitones=transpose
    )
    safe_name = proj.title.replace(" ", "_")
    return FileResponse(
        str(zip_path),
        media_type="application/zip",
        filename=f"{safe_name}_Transcriptor_Studio_Bundle.zip",
    )
