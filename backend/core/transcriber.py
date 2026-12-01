from __future__ import annotations

import logging
import threading
import uuid
from pathlib import Path
from typing import Dict, List, Optional

import librosa
import numpy as np
import pretty_midi
import soundfile as sf
from scipy.signal import butter, sosfiltfilt

from .models import STEM_CATALOG, NoteEvent

logger = logging.getLogger(__name__)

_BP_LOCK = threading.Lock()
_BP_MODEL = None


def _get_basic_pitch_model():
    """Load Spotify Basic Pitch ONNX model once and cache it."""
    global _BP_MODEL
    with _BP_LOCK:
        if _BP_MODEL is None:
            from basic_pitch import FilenameSuffix, build_icassp_2022_model_path
            from basic_pitch.inference import Model

            onnx_path = build_icassp_2022_model_path(FilenameSuffix.onnx)
            logger.info("Loading Basic Pitch ONNX model from %s", onnx_path)
            _BP_MODEL = Model(onnx_path)
        return _BP_MODEL


def _calibrate_velocity_from_audio(
    mono: np.ndarray, sr: int, start: float, end: float, base_amp: float
) -> int:
    """Estimate expressive MIDI velocity (28..124) from the real stem's onset RMS energy."""
    s_idx = max(0, int(start * sr))
    e_idx = min(len(mono), int(min(end, start + 0.12) * sr))
    if e_idx <= s_idx + 16:
        return int(np.clip(round(base_amp * 115), 32, 120))
    segment = mono[s_idx:e_idx]
    rms = float(np.sqrt(np.mean(np.square(segment))))
    global_peak = float(np.percentile(np.abs(mono), 99.5)) + 1e-6
    rel = np.clip(rms / (global_peak * 0.65), 0.0, 1.0)
    blended = 0.65 * rel + 0.35 * np.clip(base_amp, 0.0, 1.0)
    vel = int(round(30 + blended * 94))
    return int(np.clip(vel, 28, 124))


def _bandpass_mono(y: np.ndarray, sr: int, low: Optional[float], high: Optional[float]) -> np.ndarray:
    nyq = 0.5 * sr
    if low and high:
        sos = butter(4, [max(low / nyq, 0.001), min(high / nyq, 0.99)], btype="band", output="sos")
    elif low:
        sos = butter(4, max(low / nyq, 0.001), btype="high", output="sos")
    else:
        sos = butter(4, min(high / nyq, 0.99), btype="low", output="sos")
    return sosfiltfilt(sos, y).astype(np.float32)


def transcribe_drums(wav_path: Path, stem_name: str = "drums") -> List[NoteEvent]:
    """
    Transcribe isolated drum stem into General MIDI Percussion (Channel 10):
    36=Kick, 38=Snare, 42=Closed Hi-Hat, 46=Open Hi-Hat, 49=Crash, 45=Tom.
    """
    audio, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    mono = np.mean(audio, axis=1)
    if float(np.sqrt(np.mean(mono**2))) < 0.003:
        return []

    if sr != 22050:
        mono = librosa.resample(mono, orig_sr=sr, target_sr=22050)
        sr = 22050

    global_rms = float(np.sqrt(np.mean(mono**2))) + 1e-6
    bands = [
        (36, None, 135.0, 0.09, 0.16),      # Kick
        (38, 180.0, 2400.0, 0.08, 0.14),    # Snare
        (42, 5500.0, 10500.0, 0.05, 0.07),  # Closed Hi-Hat
        (49, 2600.0, 5400.0, 0.15, 0.35),   # Crash / Ride
    ]

    events: List[NoteEvent] = []
    for midi_pitch, lo, hi, min_gap, dur in bands:
        band_y = _bandpass_mono(mono, sr, lo, hi)
        band_rms = float(np.sqrt(np.mean(band_y**2)))
        if band_rms < global_rms * 0.12:
            continue

        onset_env = librosa.onset.onset_strength(y=band_y, sr=sr, hop_length=256)
        raw_peaks = librosa.onset.onset_detect(
            onset_envelope=onset_env,
            sr=sr,
            hop_length=256,
            backtrack=False,
            delta=0.14,
            wait=max(2, int(min_gap * sr / 256)),
        )
        if len(raw_peaks) == 0:
            continue
        backtracked = librosa.onset.onset_backtrack(raw_peaks, onset_env)
        times = librosa.frames_to_time(backtracked, sr=sr, hop_length=256)
        peak_env = float(np.max(onset_env)) + 1e-6

        for peak_idx, t in zip(raw_peaks, times):
            strength = float(onset_env[min(peak_idx, len(onset_env) - 1)]) / peak_env
            if strength < 0.18:
                continue
            vel = int(np.clip(round(45 + strength * 78), 40, 125))
            events.append(
                NoteEvent(
                    id=f"{stem_name}-{uuid.uuid4().hex[:8]}",
                    stem=stem_name,
                    pitch=midi_pitch,
                    start=round(float(t), 4),
                    end=round(float(t + dur), 4),
                    velocity=vel,
                    pitch_bend=0.0,
                )
            )

    events.sort(key=lambda n: (n.start, n.pitch))
    return events


def _fallback_cqt_transcribe(wav_path: Path, stem_name: str) -> List[NoteEvent]:
    """Fallback polyphonic pitch tracker using librosa pyin/CQT if Basic Pitch is unavailable."""
    cfg = STEM_CATALOG.get(stem_name, STEM_CATALOG["other"])
    audio, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    mono = np.mean(audio, axis=1)
    if float(np.sqrt(np.mean(mono**2))) < 0.0025:
        return []
    if sr != 22050:
        mono = librosa.resample(mono, orig_sr=sr, target_sr=22050)
        sr = 22050

    fmin = librosa.midi_to_hz(cfg["pitch_min"])
    fmax = librosa.midi_to_hz(min(cfg["pitch_max"], 96))
    f0, voiced_flag, voiced_probs = librosa.pyin(mono, fmin=fmin, fmax=fmax, sr=sr, frame_length=2048)
    times = librosa.times_like(f0, sr=sr)

    notes: List[NoteEvent] = []
    cur_pitch: Optional[int] = None
    cur_start: float = 0.0

    for t, freq, voiced in zip(times, f0, voiced_flag):
        if voiced and not np.isnan(freq):
            midi_p = int(round(librosa.hz_to_midi(freq)))
            if cur_pitch is None:
                cur_pitch = midi_p
                cur_start = float(t)
            elif abs(midi_p - cur_pitch) >= 1:
                if t - cur_start >= 0.07:
                    vel = _calibrate_velocity_from_audio(mono, sr, cur_start, float(t), 0.75)
                    notes.append(
                        NoteEvent(
                            id=f"{stem_name}-{uuid.uuid4().hex[:8]}",
                            stem=stem_name,
                            pitch=int(np.clip(cur_pitch, cfg["pitch_min"], cfg["pitch_max"])),
                            start=round(cur_start, 4),
                            end=round(float(t), 4),
                            velocity=vel,
                        )
                    )
                cur_pitch = midi_p
                cur_start = float(t)
        else:
            if cur_pitch is not None and t - cur_start >= 0.07:
                vel = _calibrate_velocity_from_audio(mono, sr, cur_start, float(t), 0.75)
                notes.append(
                    NoteEvent(
                        id=f"{stem_name}-{uuid.uuid4().hex[:8]}",
                        stem=stem_name,
                        pitch=int(np.clip(cur_pitch, cfg["pitch_min"], cfg["pitch_max"])),
                        start=round(cur_start, 4),
                        end=round(float(t), 4),
                        velocity=vel,
                    )
                )
            cur_pitch = None

    return notes


def transcribe_stem(wav_path: Path, stem_name: str, use_basic_pitch: bool = True) -> List[NoteEvent]:
    """Transcribe a single isolated stem into expressive NoteEvent list."""
    cfg = STEM_CATALOG.get(stem_name, STEM_CATALOG["other"])
    if cfg["is_drum"]:
        return transcribe_drums(wav_path, stem_name)

    audio, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    mono = np.mean(audio, axis=1)
    rms = float(np.sqrt(np.mean(mono**2))) if mono.size else 0.0
    if rms < 0.0025:
        logger.info("Stem '%s' is nearly silent (rms=%.5f); skipping transcription.", stem_name, rms)
        return []

    if not use_basic_pitch:
        return _fallback_cqt_transcribe(wav_path, stem_name)

    try:
        from basic_pitch.inference import predict

        model = _get_basic_pitch_model()
        min_freq = float(librosa.midi_to_hz(cfg["pitch_min"]))
        max_freq = float(librosa.midi_to_hz(cfg["pitch_max"]))

        # Slightly cleaner thresholds per stem type for readable sheet music
        onset_thresh = 0.52 if stem_name in ("piano", "guitar") else 0.55
        frame_thresh = 0.34 if stem_name in ("piano", "guitar") else 0.38
        min_note_len = 75.0 if stem_name == "bass" else 65.0

        _, _, note_events = predict(
            str(wav_path),
            model_or_model_path=model,
            onset_threshold=onset_thresh,
            frame_threshold=frame_thresh,
            minimum_note_length=min_note_len,
            minimum_frequency=min_freq,
            maximum_frequency=max_freq,
            melodia_trick=True,
        )

        notes: List[NoteEvent] = []
        for item in note_events:
            start_t, end_t, pitch_i, amp = float(item[0]), float(item[1]), int(item[2]), float(item[3])
            pitch_bends = item[4] if len(item) > 4 else None
            if end_t - start_t < 0.055:
                continue
            if not (cfg["pitch_min"] <= pitch_i <= cfg["pitch_max"]):
                continue

            bend_semi = 0.0
            if pitch_bends is not None and len(pitch_bends) > 0:
                # Basic Pitch bend bins are 1/3 semitone per bin
                bend_semi = round(float(np.median(pitch_bends)) / 3.0, 3)

            vel = _calibrate_velocity_from_audio(mono, sr, start_t, end_t, amp)
            notes.append(
                NoteEvent(
                    id=f"{stem_name}-{uuid.uuid4().hex[:8]}",
                    stem=stem_name,
                    pitch=pitch_i,
                    start=round(start_t, 4),
                    end=round(end_t, 4),
                    velocity=vel,
                    pitch_bend=bend_semi,
                )
            )

        notes.sort(key=lambda n: (n.start, n.pitch))
        return notes

    except Exception as exc:
        logger.warning("Basic Pitch failed for %s (%s); using CQT fallback.", stem_name, exc)
        return _fallback_cqt_transcribe(wav_path, stem_name)


def build_midi_file(
    notes_by_stem: Dict[str, List[NoteEvent]],
    bpm: float = 120.0,
    transpose_semitones: int = 0,
    quantize_step_beats: Optional[float] = None,
    selected_stems: Optional[List[str]] = None,
    output_path: Optional[Path] = None,
) -> pretty_midi.PrettyMIDI:
    """
    Build a rich multi-track PrettyMIDI object (with velocity, pitch bend, GM instruments,
    optional quantization and transposition).
    """
    pm = pretty_midi.PrettyMIDI(initial_tempo=float(bpm))
    beat_sec = 60.0 / float(bpm)

    for stem_name, stem_notes in notes_by_stem.items():
        if selected_stems is not None and stem_name not in selected_stems:
            continue
        if not stem_notes:
            continue

        cfg = STEM_CATALOG.get(stem_name, STEM_CATALOG["other"])
        is_drum = bool(cfg["is_drum"])
        inst = pretty_midi.Instrument(
            program=int(cfg["midi_program"]),
            is_drum=is_drum,
            name=cfg["label"],
        )

        shift = 0 if is_drum else int(transpose_semitones)
        for n in stem_notes:
            start = n.start
            end = n.end
            if quantize_step_beats and quantize_step_beats > 0:
                grid_sec = quantize_step_beats * beat_sec
                start = round(start / grid_sec) * grid_sec
                dur = max(grid_sec, round((end - n.start) / grid_sec) * grid_sec)
                end = start + dur

            pitch = int(np.clip(n.pitch + shift, 0, 127))
            inst.notes.append(
                pretty_midi.Note(
                    velocity=int(np.clip(n.velocity, 1, 127)),
                    pitch=pitch,
                    start=max(0.0, float(start)),
                    end=max(start + 0.03, float(end)),
                )
            )
            if not is_drum and abs(n.pitch_bend) > 0.05:
                # Standard MIDI pitch wheel: +/-2 semitones -> +/-8192
                pb_val = int(np.clip((n.pitch_bend / 2.0) * 8191, -8192, 8191))
                inst.pitch_bends.append(pretty_midi.PitchBend(pitch=pb_val, time=max(0.0, float(start))))
                inst.pitch_bends.append(pretty_midi.PitchBend(pitch=0, time=max(start + 0.02, float(end))))

        pm.instruments.append(inst)

    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        pm.write(str(output_path))

    return pm
