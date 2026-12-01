# Transcriptor Studio

An international-grade local AI Music Transcription, 6-Stem Separation, Original-Timbre Auto-Sampler MIDI, Practice Studio (Slow-Down & Transpose), and Vector PDF Sheet Music Studio.

## Key Features
- **6-Stem Neural Separation**: Powered by Meta Demucs (`htdemucs_6s`) — isolates **Vocals, Piano, Guitar, Bass, Drums, and Strings/Other** 100% locally with zero API costs.
- **Expressive Audio-to-MIDI**: Spotify **Basic Pitch (ONNX)** with audio-calibrated velocity & pitch bend + a dedicated multi-band **Drum Kit Classifier** (Kick, Snare, Hi-Hat, Crash -> GM Channel 10).
- **Original-Timbre Auto-Sampler (Zero Artificial MIDI Sound)**: Automatically slices the cleanest isolated notes from each separated stem, builds a live multi-zone `Tone.Sampler` for browser playback, and exports a standards-compliant **`.sfz` + `.wav` instrument pack** for DAWs.
- **Synchronized Practice Studio**:
  - **Slow-Down / Speed-Up (25%–150%)** with pitch-preserving DSP + **Speed Trainer** (+5% per A–B loop repeat).
  - **Real-Time Key Transposition (-12 to +12 semitones + Capo readout)** that simultaneously transposes audio stems, MIDI, chord symbols, on-screen sheet music key signatures, and exported PDFs.
  - **Beat-Synced Metronome** and draggable **A–B Practice Loop**.
- **Interactive Score & Piano Roll**:
  - Live engraved MusicXML via **OpenSheetMusicDisplay (OSMD)** with glowing playback cursor, Grand-Staff Piano split, automatic chord symbols, and configurable quantization (`1/4`, `1/8`, `1/16`, `1/32`).
  - Interactive **Piano Roll Editor** (click/audition with Auto-Sampler, add/shift/delete notes, Save & Re-Engrave).
- **Publication-Grade Exports**:
  - Crisp **Vector A4 PDF** (Verovio SMuFL SVG -> PyMuPDF vector PDF, or MuseScore CLI when installed).
  - **MIDI** (expressive human-feel or quantized, full score or individual stems).
  - **MusicXML** (ready for MuseScore, Dorico, Sibelius, Finale).
  - **Rubber Band R3 DSP Audio WAV** (slowed down and/or transposed).
  - **Complete DAW Studio Bundle (`.zip`)** containing PDF, MusicXML, MIDI, Stems, and Auto-Sampler `.sfz` packs.

## Quick Start (Windows)

```powershell
# 1. Start both Backend (port 8000) & Frontend (port 5173)
.\start-studio.ps1
```

Or run manually:
```powershell
# Backend
.\backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000

# Frontend
cd frontend && npm.cmd run dev
```

## Running the Test Suites

```powershell
# Backend integration tests (AI engines, Auto-Sampler, MusicXML, Vector PDF, DSP, DAW ZIP)
.\backend\.venv\Scripts\python.exe -m pytest backend\tests\test_backend.py -v

# Frontend unit & UI component tests
cd frontend && npm.cmd run test
```
