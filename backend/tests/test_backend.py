from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pretty_midi
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from backend.core.pipeline import ProjectManager
from backend.main import app


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    """Use an isolated temporary storage dir so tests never pollute user projects."""
    import backend.core.pipeline as pipeline_mod
    import backend.main as main_mod

    tmp_dir = tmp_path_factory.mktemp("transcriptor_test_storage")
    test_manager = ProjectManager(base_dir=tmp_dir)
    pipeline_mod.manager = test_manager
    main_mod.manager = test_manager
    with TestClient(app) as c:
        yield c


def test_health_and_ai_engines(client: TestClient):
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    engines = body["engines"]
    for req in ("demucs", "basic_pitch", "onnxruntime", "music21", "verovio", "pymupdf", "pedalboard"):
        assert engines[req] is True, f"Expected engine '{req}' to be installed"


def test_full_demo_pipeline_and_exports(client: TestClient):
    # 1. Generate and process studio demo song synchronously
    res = client.post("/api/projects/demo?sync=true")
    assert res.status_code == 200
    project = res.json()
    pid = project["id"]
    assert project["status"] == "ready"
    assert project["duration"] > 10.0
    assert project["bpm"] == pytest.approx(104.0, abs=1.0)
    assert len(project["stems"]) == 6

    # Verify non-silent stems got transcribed and auto-sampled
    by_name = {s["name"]: s for s in project["stems"]}
    assert by_name["piano"]["note_count"] > 5
    assert by_name["vocals"]["note_count"] > 5
    assert by_name["bass"]["note_count"] > 3
    assert by_name["drums"]["note_count"] > 8
    assert len(by_name["piano"]["sampler_map"]) > 0
    assert by_name["piano"]["sfz_url"] is not None

    # Verify Auto-Sampler SFZ and WAV sample endpoints work
    sfz_res = client.get(by_name["piano"]["sfz_url"])
    assert sfz_res.status_code == 200
    assert "<region>" in sfz_res.text
    first_sample_url = by_name["piano"]["sampler_map"][0]["url"]
    samp_res = client.get(first_sample_url)
    assert samp_res.status_code == 200
    assert len(samp_res.content) > 1000

    # 2. Verify MusicXML generation & smart transposition
    xml_orig = client.get(f"/api/projects/{pid}/musicxml?transpose=0")
    assert xml_orig.status_code == 200
    assert "<score-partwise" in xml_orig.text

    xml_transposed = client.get(f"/api/projects/{pid}/musicxml?transpose=3&stems=piano,vocals")
    assert xml_transposed.status_code == 200
    assert "Transposed +3 st" in xml_transposed.text

    # 3. Verify Vector PDF export (Verovio + PyMuPDF)
    pdf_res = client.get(f"/api/projects/{pid}/export/pdf?transpose=2")
    assert pdf_res.status_code == 200
    assert pdf_res.headers["content-type"] == "application/pdf"
    assert pdf_res.content.startswith(b"%PDF")
    assert len(pdf_res.content) > 5000

    # 4. Verify MIDI export (raw + quantized + transposed)
    mid_raw_res = client.get(f"/api/projects/{pid}/export/midi?transpose=0&quantized=false")
    assert mid_raw_res.status_code == 200
    pm_raw = pretty_midi.PrettyMIDI(io.BytesIO(mid_raw_res.content))
    assert len(pm_raw.instruments) >= 4

    mid_shift_res = client.get(f"/api/projects/{pid}/export/midi?transpose=5&quantized=true&stems=vocals")
    assert mid_shift_res.status_code == 200
    pm_shift = pretty_midi.PrettyMIDI(io.BytesIO(mid_shift_res.content))
    assert len(pm_shift.instruments) == 1
    orig_vocals = [n["pitch"] for n in project["notes"]["vocals"]]
    shifted_vocals = [n.pitch for n in pm_shift.instruments[0].notes]
    assert shifted_vocals[0] == orig_vocals[0] + 5

    # 5. Verify Studio DSP Slow-Down (75%) + Pitch-Shift (+2 st) Audio Export
    orig_wav_res = client.get(f"/api/projects/{pid}/audio/piano")
    assert orig_wav_res.status_code == 200
    orig_audio, orig_sr = sf.read(io.BytesIO(orig_wav_res.content))

    dsp_res = client.get(f"/api/projects/{pid}/export/audio?stem=piano&tempo_ratio=0.75&transpose=2")
    assert dsp_res.status_code == 200
    dsp_audio, dsp_sr = sf.read(io.BytesIO(dsp_res.content))
    assert dsp_sr == orig_sr
    # Slowing down to 0.75x tempo should stretch duration by ~1.33x
    assert len(dsp_audio) > len(orig_audio) * 1.2

    # 6. Verify Piano Roll note editing & settings update
    edited_notes = project["notes"]["vocals"][:3]
    edited_notes[0]["pitch"] = 75
    put_res = client.put(
        f"/api/projects/{pid}/notes",
        json={"stem": "vocals", "notes": edited_notes},
    )
    assert put_res.status_code == 200
    assert len(put_res.json()["notes"]["vocals"]) == 3
    assert put_res.json()["notes"]["vocals"][0]["pitch"] == 75

    patch_res = client.patch(
        f"/api/projects/{pid}/settings",
        json={"transpose_semitones": -2, "quantize_grid": "1/8", "bpm": 96.0},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["transpose_semitones"] == -2
    assert patch_res.json()["bpm"] == 96.0

    # 7. Verify Full DAW Bundle ZIP export
    zip_res = client.get(f"/api/projects/{pid}/export/bundle?tempo_ratio=1.0&transpose=0")
    assert zip_res.status_code == 200
    with zipfile.ZipFile(io.BytesIO(zip_res.content), "r") as zf:
        names = zf.namelist()
        assert any(n.endswith(".pdf") for n in names)
        assert any(n.endswith(".musicxml") for n in names)
        assert any(n.endswith("_expressive.mid") for n in names)
        assert any(n.endswith(".sfz") for n in names)
        assert any(n.startswith("stems/") and n.endswith(".wav") for n in names)


def test_upload_audio_endpoint(client: TestClient, tmp_path: Path):
    # Synthesize a tiny 2-second test WAV and upload it with fast spectral mode
    import numpy as np

    sr = 44100
    t = np.linspace(0, 2.0, sr * 2, endpoint=False, dtype=np.float32)
    wave = 0.4 * np.sin(2 * np.pi * 440.0 * t)
    stereo = np.stack([wave, wave], axis=1)
    wav_file = tmp_path / "a440.wav"
    sf.write(str(wav_file), stereo, sr, subtype="PCM_16")

    with wav_file.open("rb") as f:
        res = client.post(
            "/api/projects/upload",
            files={"file": ("a440.wav", f, "audio/wav")},
            data={"title": "A440 Test Tone", "use_demucs": "false"},
        )
    assert res.status_code == 200
    meta = res.json()
    assert meta["title"] == "A440 Test Tone"
    assert meta["id"]
