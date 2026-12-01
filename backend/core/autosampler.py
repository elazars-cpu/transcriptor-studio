from __future__ import annotations

import logging
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import soundfile as sf

from .models import STEM_CATALOG, NoteEvent, SampleMapping

logger = logging.getLogger(__name__)

_NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def midi_to_tone_name(midi_note: int) -> str:
    """Convert MIDI pitch (e.g. 60) to Tone.js note name ('C4')."""
    octave = (midi_note // 12) - 1
    name = _NOTE_NAMES_SHARP[midi_note % 12]
    return f"{name}{octave}"


def _extract_clean_slice(
    audio: np.ndarray,
    sr: int,
    start_sec: float,
    end_sec: float,
    max_duration: float = 1.6,
    is_drum: bool = False,
) -> Tuple[np.ndarray, float]:
    """Slice a clean, click-free, peak-normalized audio sample from the isolated stem."""
    pre_roll = 0.004 if is_drum else 0.008
    s_idx = max(0, int((start_sec - pre_roll) * sr))
    raw_dur = min(max_duration, max(0.18 if is_drum else 0.35, (end_sec - start_sec) + (0.12 if is_drum else 0.25)))
    e_idx = min(len(audio), s_idx + int(raw_dur * sr))

    if e_idx - s_idx < int(0.06 * sr):
        return np.zeros((0, 2), dtype=np.float32), 0.0

    chunk = audio[s_idx:e_idx].copy().astype(np.float32)

    # Remove DC offset
    chunk -= np.mean(chunk, axis=0, keepdims=True)

    rms = float(np.sqrt(np.mean(chunk**2)))
    peak = float(np.max(np.abs(chunk)))
    if peak < 1e-4 or rms < 1e-4:
        return np.zeros((0, 2), dtype=np.float32), 0.0

    # Normalize gently to -3 dBFS (~0.71) so Tone.Sampler velocity scaling works predictably
    chunk *= 0.71 / peak

    # Micro fade-in (2ms) and smooth release fade-out (last 22%)
    fade_in_n = min(len(chunk) // 8, max(8, int(0.002 * sr)))
    if fade_in_n > 1:
        ramp_in = np.linspace(0.0, 1.0, fade_in_n, dtype=np.float32)[:, None]
        chunk[:fade_in_n] *= ramp_in

    fade_out_n = min(len(chunk) // 2, max(64, int(len(chunk) * (0.35 if is_drum else 0.28))))
    if fade_out_n > 1:
        # Smooth cosine-squared release tail
        t = np.linspace(0.0, np.pi * 0.5, fade_out_n, dtype=np.float32)
        ramp_out = (np.cos(t) ** 2)[:, None]
        chunk[-fade_out_n:] *= ramp_out

    return chunk, rms


def build_auto_sampler(
    project_id: str,
    stem_name: str,
    wav_path: Path,
    notes: List[NoteEvent],
    samples_dir: Path,
    max_zones: int = 14,
) -> Tuple[List[SampleMapping], Path | None]:
    """
    Original-Timbre Auto-Sampler:
    Inspects the isolated stem + its transcribed MIDI notes, picks the cleanest isolated
    note recordings across pitch registers, exports WAV samples + a standards-compliant .sfz
    instrument file so MIDI playback & DAW export preserve the real recording's timbre.
    """
    if not wav_path.exists() or not notes:
        return [], None

    audio, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)

    cfg = STEM_CATALOG.get(stem_name, STEM_CATALOG["other"])
    is_drum = bool(cfg["is_drum"])

    # Score every note by isolation (minimal overlap), duration, and velocity
    candidates_by_pitch: Dict[int, List[Tuple[float, NoteEvent]]] = {}
    for i, note in enumerate(notes):
        dur = note.end - note.start
        if dur < (0.04 if is_drum else 0.10):
            continue

        # Count overlapping notes within the attack window
        overlaps = 0
        attack_end = note.start + 0.16
        for j, other in enumerate(notes):
            if i == j:
                continue
            if other.start < attack_end and other.end > note.start + 0.01:
                overlaps += 1

        isolation_score = 1.0 / (1.0 + overlaps * 1.6)
        dur_score = min(dur, 1.0) / 1.0
        vel_score = note.velocity / 127.0
        total_score = isolation_score * 0.55 + vel_score * 0.30 + dur_score * 0.15
        candidates_by_pitch.setdefault(note.pitch, []).append((total_score, note))

    if not candidates_by_pitch:
        return [], None

    # Pick the best candidate for each unique pitch, then thin across pitch space if > max_zones
    best_per_pitch: List[Tuple[int, float, NoteEvent]] = []
    for pitch, cand_list in candidates_by_pitch.items():
        cand_list.sort(key=lambda item: item[0], reverse=True)
        best_score, best_note = cand_list[0]
        best_per_pitch.append((pitch, best_score, best_note))

    best_per_pitch.sort(key=lambda x: x[0])

    if not is_drum and len(best_per_pitch) > max_zones:
        # Spread evenly across pitch range while preferring higher-scoring candidates
        indices = np.linspace(0, len(best_per_pitch) - 1, max_zones).round().astype(int)
        selected = [best_per_pitch[idx] for idx in sorted(set(indices.tolist()))]
    else:
        selected = best_per_pitch

    stem_samples_dir = samples_dir / stem_name
    stem_samples_dir.mkdir(parents=True, exist_ok=True)

    mappings: List[SampleMapping] = []
    saved_zones: List[Tuple[int, str]] = []

    for pitch, _, note in selected:
        chunk, rms = _extract_clean_slice(audio, sr, note.start, note.end, is_drum=is_drum)
        if chunk.size == 0:
            continue
        wav_name = f"{pitch}.wav"
        out_wav = stem_samples_dir / wav_name
        sf.write(str(out_wav), np.clip(chunk, -1.0, 1.0), sr, subtype="PCM_16")
        tone_name = midi_to_tone_name(pitch)
        mappings.append(
            SampleMapping(
                midi_note=pitch,
                note_name=tone_name,
                url=f"/api/projects/{project_id}/samples/{stem_name}/{wav_name}",
                rms=round(rms, 4),
            )
        )
        saved_zones.append((pitch, wav_name))

    if not saved_zones:
        return [], None

    # Build a clean SFZ instrument definition for DAW usage
    saved_zones.sort(key=lambda z: z[0])
    sfz_lines = [
        f"// Transcriptor Studio — Original-Timbre Auto-Sampler ({cfg['label']})",
        f"// Extracted automatically from isolated '{stem_name}' stem",
        "<global>",
        "ampeg_attack=0.004",
        f"ampeg_release={'0.18' if is_drum else '0.35'}",
        "amp_veltrack=85",
        "",
        "<group>",
    ]

    for idx, (pitch, wav_name) in enumerate(saved_zones):
        if is_drum:
            lokey = hikey = pitch
        else:
            prev_p = saved_zones[idx - 1][0] if idx > 0 else max(0, pitch - 12)
            next_p = saved_zones[idx + 1][0] if idx < len(saved_zones) - 1 else min(127, pitch + 12)
            lokey = 0 if idx == 0 else (prev_p + pitch) // 2 + 1
            hikey = 127 if idx == len(saved_zones) - 1 else (pitch + next_p) // 2
        sfz_lines.append(
            f"<region> sample={wav_name} pitch_keycenter={pitch} lokey={lokey} hikey={hikey}"
        )

    sfz_path = stem_samples_dir / f"{stem_name}.sfz"
    sfz_path.write_text("\n".join(sfz_lines) + "\n", encoding="utf-8")
    return mappings, sfz_path
