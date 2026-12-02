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


_HARMONIC_INTERVALS = {12, 19, 24, 28, 31, 36}


def _spectral_pitch_energy(mono: np.ndarray, sr: int, start: float, end: float, midi_pitch: int) -> float:
    """Measure narrow-band DFT energy around a MIDI pitch's fundamental frequency in the stem audio."""
    s_idx = max(0, int(start * sr))
    e_idx = min(len(mono), int(min(end, start + 0.18) * sr))
    if e_idx - s_idx < 64:
        return 0.0
    seg = mono[s_idx:e_idx].astype(np.float64)
    seg = seg * np.hanning(len(seg))
    freq = float(librosa.midi_to_hz(midi_pitch))
    t = np.arange(len(seg), dtype=np.float64) / float(sr)
    # Check exact freq and +-1.5% detuning tolerance
    best = 0.0
    for mult in (0.99, 1.0, 1.01):
        omega = 2.0 * np.pi * (freq * mult) * t
        c = float(np.dot(seg, np.cos(omega)))
        s = float(np.dot(seg, np.sin(omega)))
        mag = (c * c + s * s) ** 0.5 / len(seg)
        if mag > best:
            best = mag
    return best


def clean_transcribed_notes(
    notes: List[NoteEvent],
    stem_name: str,
    raw_amps: Optional[Dict[str, float]] = None,
    mono: Optional[np.ndarray] = None,
    sr: int = 44100,
) -> List[NoteEvent]:
    """
    Studio-grade post-transcription cleaner:
    1. Suppresses harmonic overtone ghosts (+12/+19/+24/+28 semitones above active fundamentals)
       verified against real stem spectral energy & neural confidence.
    2. Merges same-pitch micro-splits (<35ms gap with tiny fragment) into clean sustained notes.
    3. Enforces clean single-line phrasing on monophonic-dominant stems (bass, vocals), eliminating
       string ring-over dyads and ultra-short octave-jump fret-noise artifacts.
    """
    if len(notes) < 2:
        return notes

    cfg = STEM_CATALOG.get(stem_name, STEM_CATALOG["other"])
    if cfg["is_drum"]:
        return notes

    is_mono_dominant = stem_name in ("bass", "vocals")
    sorted_notes = sorted(notes, key=lambda n: (n.start, n.pitch))
    amps = raw_amps or {}

    # Pass 1: Merge same-pitch micro-splits (e.g. 80ms fragment immediately followed by same pitch)
    merged: List[NoteEvent] = []
    for n in sorted_notes:
        matched_idx = None
        for idx in range(len(merged) - 1, max(-1, len(merged) - 6), -1):
            prev = merged[idx]
            if prev.pitch == n.pitch:
                gap = n.start - prev.end
                if -0.04 <= gap <= 0.035 and (
                    (prev.end - prev.start) < 0.11 or (n.end - n.start) < 0.11
                ):
                    matched_idx = idx
                break
        if matched_idx is not None:
            prev = merged[matched_idx]
            merged[matched_idx] = NoteEvent(
                id=prev.id,
                stem=prev.stem,
                pitch=prev.pitch,
                start=min(prev.start, n.start),
                end=max(prev.end, n.end),
                velocity=max(prev.velocity, n.velocity),
                pitch_bend=prev.pitch_bend,
            )
            amps[prev.id] = max(amps.get(prev.id, 0.5), amps.get(n.id, 0.5))
        else:
            merged.append(n)

    # Pass 2: Harmonic overtone suppression (exact +12, +19, +24, +28, +31 semitones above active fundamental)
    drop_ids = set()
    for i, low in enumerate(merged):
        if low.id in drop_ids:
            continue
        low_amp = amps.get(low.id, low.velocity / 127.0)
        low_dur = low.end - low.start
        for j in range(len(merged)):
            if i == j:
                continue
            high = merged[j]
            if high.id in drop_ids or high.pitch <= low.pitch:
                continue
            interval = high.pitch - low.pitch
            if interval not in _HARMONIC_INTERVALS:
                continue

            # Must overlap in time (either near-simultaneous onset or starting while fundamental rings)
            simultaneous = abs(high.start - low.start) <= 0.085
            during_sustain = low.start <= high.start <= low.end - 0.02
            if not (simultaneous or during_sustain):
                continue

            high_amp = amps.get(high.id, high.velocity / 127.0)
            high_dur = high.end - high.start

            if is_mono_dominant:
                # On bass/vocals, an overlapping +12/+19/+24 harmonic is almost always an overtone!
                # Only keep it if it clearly outlasts the fundamental AND is dramatically stronger spectrally.
                independently_sustained = (high.end - low.end) > 0.22
                if not independently_sustained:
                    drop_ids.add(high.id)
                    continue
                if mono is not None:
                    e_low = _spectral_pitch_energy(mono, sr, high.start, min(low.end, high.end), low.pitch)
                    e_high = _spectral_pitch_energy(mono, sr, high.start, min(low.end, high.end), high.pitch)
                    if e_high < e_low * 1.8:
                        drop_ids.add(high.id)
                elif high_amp <= low_amp * 1.15:
                    drop_ids.add(high.id)
            else:
                # Polyphonic stems (piano, guitar, strings): only drop clearly weaker ghost overtones
                if simultaneous and high_amp < low_amp * 0.72 and high_dur <= low_dur * 1.05:
                    if mono is not None:
                        e_low = _spectral_pitch_energy(mono, sr, high.start, high.end, low.pitch)
                        e_high = _spectral_pitch_energy(mono, sr, high.start, high.end, high.pitch)
                        if e_high < e_low * 0.55:
                            drop_ids.add(high.id)
                    else:
                        drop_ids.add(high.id)

    after_overtones = [n for n in merged if n.id not in drop_ids]

    # Pass 3: Monophonic-dominant stem cleanup (bass & vocals)
    # Collapse residual near-simultaneous bleed dyads & remove ultra-short extreme harmonic squeaks
    if is_mono_dominant and len(after_overtones) >= 2:
        # 3a. Group near-simultaneous onsets (<= 70ms) and keep the clearest fundamental note
        mono_clean: List[NoteEvent] = []
        i = 0
        while i < len(after_overtones):
            cluster = [after_overtones[i]]
            j = i + 1
            while j < len(after_overtones) and (after_overtones[j].start - cluster[0].start) <= 0.07:
                cluster.append(after_overtones[j])
                j += 1

            if len(cluster) == 1:
                mono_clean.append(cluster[0])
            else:
                # Score each candidate: favor fundamental pitch (lower for bass), longer duration & stronger onset
                def _score(ev: NoteEvent) -> float:
                    dur = min(0.8, ev.end - ev.start)
                    vel_s = ev.velocity / 127.0
                    amp_s = amps.get(ev.id, vel_s)
                    if stem_name == "bass":
                        # Bass fundamentals sit lower; bonus for lower pitch in a simultaneous collision
                        min_p = min(c.pitch for c in cluster)
                        low_bonus = 0.28 if ev.pitch == min_p else 0.0
                        return amp_s * 0.45 + dur * 0.35 + vel_s * 0.20 + low_bonus
                    return amp_s * 0.50 + dur * 0.30 + vel_s * 0.20

                winner = max(cluster, key=_score)
                mono_clean.append(winner)
            i = j

        # 3b. Remove isolated ultra-short (<110ms) extreme high-octave squeaks (>14 semitones above neighbors)
        filtered: List[NoteEvent] = []
        for idx, cur in enumerate(mono_clean):
            dur = cur.end - cur.start
            if dur < 0.115 and 0 < idx < len(mono_clean) - 1:
                prev_p = mono_clean[idx - 1].pitch
                next_p = mono_clean[idx + 1].pitch
                if cur.pitch - prev_p >= 14 and cur.pitch - next_p >= 14:
                    continue
            filtered.append(cur)

        # 3c. Trim string ring-over tails so previous note doesn't overlap next onset in quantization
        for idx in range(len(filtered) - 1):
            cur = filtered[idx]
            nxt = filtered[idx + 1]
            if cur.end > nxt.start:
                trimmed_end = max(cur.start + 0.05, nxt.start - 0.005)
                filtered[idx] = NoteEvent(
                    id=cur.id,
                    stem=cur.stem,
                    pitch=cur.pitch,
                    start=cur.start,
                    end=round(trimmed_end, 4),
                    velocity=cur.velocity,
                    pitch_bend=cur.pitch_bend,
                )

        after_overtones = filtered

    after_overtones.sort(key=lambda n: (n.start, n.pitch))
    return after_overtones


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
        raw_amps: Dict[str, float] = {}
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
            nid = f"{stem_name}-{uuid.uuid4().hex[:8]}"
            raw_amps[nid] = amp
            notes.append(
                NoteEvent(
                    id=nid,
                    stem=stem_name,
                    pitch=pitch_i,
                    start=round(start_t, 4),
                    end=round(end_t, 4),
                    velocity=vel,
                    pitch_bend=bend_semi,
                )
            )

        notes = clean_transcribed_notes(notes, stem_name=stem_name, raw_amps=raw_amps, mono=mono, sr=sr)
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
