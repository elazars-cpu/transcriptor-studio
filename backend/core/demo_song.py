from __future__ import annotations

from pathlib import Path
from typing import Dict, Tuple

import numpy as np
import soundfile as sf

SR = 44100


def _midi_to_hz(midi: int) -> float:
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def _synth_piano_note(freq: float, dur: float, vel: float = 0.8) -> np.ndarray:
    """Rich multi-harmonic acoustic grand piano synthesis with hammer transient and natural decay."""
    n = int((dur + 0.45) * SR)
    t = np.linspace(0.0, n / SR, n, endpoint=False, dtype=np.float32)

    # Slight inharmonicity & rich harmonic partials like real piano strings
    partials = [
        (1.000, 1.00, 2.2),
        (2.001, 0.52, 3.4),
        (3.004, 0.28, 4.8),
        (4.009, 0.14, 6.2),
        (5.016, 0.07, 8.0),
    ]
    sig = np.zeros(n, dtype=np.float32)
    for ratio, amp, decay in partials:
        sig += amp * np.sin(2.0 * np.pi * freq * ratio * t) * np.exp(-decay * t)

    # Soft felt hammer attack
    attack_n = min(n, int(0.008 * SR))
    if attack_n > 1:
        sig[:attack_n] *= np.linspace(0.0, 1.0, attack_n, dtype=np.float32)

    # Smooth release after key lift
    rel_start = min(n - 1, int(dur * SR))
    rel_len = n - rel_start
    if rel_len > 1:
        sig[rel_start:] *= np.exp(-np.linspace(0.0, 6.0, rel_len, dtype=np.float32))

    return (sig * 0.28 * vel).astype(np.float32)


def _synth_bass_note(freq: float, dur: float, vel: float = 0.85) -> np.ndarray:
    """Warm fingered electric bass with punchy low-mid body."""
    n = int((dur + 0.15) * SR)
    t = np.linspace(0.0, n / SR, n, endpoint=False, dtype=np.float32)
    sig = (
        1.0 * np.sin(2.0 * np.pi * freq * t) * np.exp(-1.5 * t)
        + 0.45 * np.sin(2.0 * np.pi * freq * 2.0 * t) * np.exp(-3.5 * t)
        + 0.18 * np.sin(2.0 * np.pi * freq * 3.0 * t) * np.exp(-6.0 * t)
    )
    attack_n = min(n, int(0.006 * SR))
    if attack_n > 1:
        sig[:attack_n] *= np.linspace(0.0, 1.0, attack_n, dtype=np.float32)
    rel_start = min(n - 1, int(dur * SR))
    if n - rel_start > 1:
        sig[rel_start:] *= np.exp(-np.linspace(0.0, 7.0, n - rel_start, dtype=np.float32))
    return (sig * 0.32 * vel).astype(np.float32)


def _synth_guitar_pluck(freq: float, dur: float, vel: float = 0.78) -> np.ndarray:
    """Crisp Karplus-Strong style plucked acoustic guitar tone."""
    n = int((dur + 0.35) * SR)
    t = np.linspace(0.0, n / SR, n, endpoint=False, dtype=np.float32)
    sig = (
        1.0 * np.sin(2.0 * np.pi * freq * t) * np.exp(-2.8 * t)
        + 0.65 * np.sin(2.0 * np.pi * freq * 2.0 * t) * np.exp(-4.2 * t)
        + 0.38 * np.sin(2.0 * np.pi * freq * 3.0 * t) * np.exp(-6.5 * t)
        + 0.22 * np.sin(2.0 * np.pi * freq * 4.0 * t) * np.exp(-9.0 * t)
    )
    attack_n = min(n, int(0.004 * SR))
    if attack_n > 1:
        sig[:attack_n] *= np.linspace(0.0, 1.0, attack_n, dtype=np.float32)
    return (sig * 0.22 * vel).astype(np.float32)


def _synth_drum_hit(kind: str, vel: float = 0.85) -> np.ndarray:
    rng = np.random.default_rng(42)
    if kind == "kick":
        n = int(0.24 * SR)
        t = np.linspace(0.0, 0.24, n, endpoint=False, dtype=np.float32)
        freq_env = 52.0 + 110.0 * np.exp(-38.0 * t)
        phase = 2.0 * np.pi * np.cumsum(freq_env) / SR
        sig = np.sin(phase) * np.exp(-14.0 * t)
        return (sig * 0.55 * vel).astype(np.float32)
    if kind == "snare":
        n = int(0.20 * SR)
        t = np.linspace(0.0, 0.20, n, endpoint=False, dtype=np.float32)
        body = np.sin(2.0 * np.pi * 195.0 * t) * np.exp(-18.0 * t)
        noise = rng.standard_normal(n).astype(np.float32) * np.exp(-22.0 * t)
        return ((0.45 * body + 0.55 * noise) * 0.42 * vel).astype(np.float32)
    # hi-hat
    n = int(0.075 * SR)
    t = np.linspace(0.0, 0.075, n, endpoint=False, dtype=np.float32)
    noise = rng.standard_normal(n).astype(np.float32)
    # simple high-pass via first difference
    hp = np.diff(noise, prepend=0.0)
    return (hp * np.exp(-55.0 * t) * 0.18 * vel).astype(np.float32)


def _place(buf: np.ndarray, sig: np.ndarray, start_sec: float, pan: float = 0.0) -> None:
    s = int(start_sec * SR)
    e = min(len(buf), s + len(sig))
    if s >= len(buf) or e <= s:
        return
    chunk = sig[: e - s]
    l_gain = float(np.cos((pan + 1.0) * np.pi * 0.25))
    r_gain = float(np.sin((pan + 1.0) * np.pi * 0.25))
    buf[s:e, 0] += chunk * l_gain
    buf[s:e, 1] += chunk * r_gain


def generate_studio_demo_song(output_dir: Path) -> Tuple[Path, Dict[str, Path], float]:
    """
    Generate a musical 8-bar pop/jazz-ballad studio demo (104 BPM, C Major: C - G - Am - F)
    with full mix WAV + clean isolated stems (piano, guitar, bass, drums, vocals, other).
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    bpm = 104.0
    beat = 60.0 / bpm
    total_bars = 8
    total_sec = total_bars * 4 * beat + 1.2
    n_samples = int(total_sec * SR)

    stems: Dict[str, np.ndarray] = {
        k: np.zeros((n_samples, 2), dtype=np.float32)
        for k in ("vocals", "piano", "guitar", "bass", "drums", "other")
    }

    # Progression: | C | G | Am | F | x2
    progression = [
        ("C", [48, 55, 60, 64, 67], 36, [64, 67, 72, 67]),
        ("G", [43, 50, 59, 62, 67], 43, [62, 67, 71, 67]),
        ("Am", [45, 52, 60, 64, 69], 45, [64, 69, 72, 69]),
        ("F", [41, 48, 57, 60, 65], 41, [60, 65, 69, 65]),
    ] * 2

    # Expressive melody in Vocals/Lead register
    melody = [
        # Bar 1 (C)
        (0.0, 72, 1.5, 0.85), (1.5, 74, 0.5, 0.78), (2.0, 76, 1.5, 0.90), (3.5, 74, 0.5, 0.76),
        # Bar 2 (G)
        (4.0, 71, 2.0, 0.86), (6.0, 74, 1.0, 0.80), (7.0, 71, 1.0, 0.78),
        # Bar 3 (Am)
        (8.0, 72, 1.5, 0.88), (9.5, 76, 0.5, 0.82), (10.0, 79, 1.5, 0.92), (11.5, 76, 0.5, 0.80),
        # Bar 4 (F)
        (12.0, 77, 1.5, 0.90), (13.5, 76, 0.5, 0.82), (14.0, 72, 2.0, 0.84),
        # Bar 5 (C)
        (16.0, 76, 1.0, 0.90), (17.0, 79, 1.0, 0.94), (18.0, 81, 1.5, 0.92), (19.5, 79, 0.5, 0.84),
        # Bar 6 (G)
        (20.0, 74, 2.0, 0.88), (22.0, 76, 1.0, 0.82), (23.0, 74, 1.0, 0.80),
        # Bar 7 (Am)
        (24.0, 72, 1.5, 0.88), (25.5, 71, 0.5, 0.78), (26.0, 69, 2.0, 0.84),
        # Bar 8 (F -> C resolve)
        (28.0, 72, 1.5, 0.86), (29.5, 74, 0.5, 0.80), (30.0, 72, 2.0, 0.90),
    ]

    for bar_idx, (_, chord_notes, bass_root, arp_notes) in enumerate(progression):
        bar_t = bar_idx * 4 * beat

        # Piano: lush left+right hand comping on beats 1 and 3
        for beat_off, vel in [(0.0, 0.86), (2.0, 0.72), (3.5, 0.62)]:
            for idx_n, p in enumerate(chord_notes):
                sig = _synth_piano_note(_midi_to_hz(p), beat * 1.6, vel=vel)
                _place(stems["piano"], sig, bar_t + beat_off * beat + idx_n * 0.012, pan=-0.18 + idx_n * 0.08)

        # Guitar: clean arpeggiated picking on 8th notes
        for step in range(8):
            p = arp_notes[step % len(arp_notes)]
            sig = _synth_guitar_pluck(_midi_to_hz(p), beat * 0.55, vel=0.72 if step % 2 == 0 else 0.56)
            _place(stems["guitar"], sig, bar_t + step * 0.5 * beat, pan=0.32)

        # Bass: solid root-fifth groove
        for beat_off, p, dur_b, vel in [
            (0.0, bass_root, 1.4, 0.90),
            (1.5, bass_root, 0.45, 0.72),
            (2.0, bass_root + 7, 1.0, 0.82),
            (3.0, bass_root + 5, 0.9, 0.76),
        ]:
            sig = _synth_bass_note(_midi_to_hz(p), dur_b * beat, vel=vel)
            _place(stems["bass"], sig, bar_t + beat_off * beat, pan=0.0)

        # Drums: clean pop/rock kit groove
        for step in range(8):
            t_pos = bar_t + step * 0.5 * beat
            _place(stems["drums"], _synth_drum_hit("hihat", 0.75 if step % 2 == 0 else 0.45), t_pos, pan=0.15)
            if step in (0, 5):
                _place(stems["drums"], _synth_drum_hit("kick", 0.92), t_pos, pan=0.0)
            if step in (2, 6):
                _place(stems["drums"], _synth_drum_hit("snare", 0.88), t_pos, pan=-0.05)

    # Lead melody on vocals stem (warm bell/vocal synth timbre)
    for beat_pos, pitch_m, dur_b, vel in melody:
        t_pos = beat_pos * beat
        freq = _midi_to_hz(pitch_m)
        dur = dur_b * beat
        n = int((dur + 0.12) * SR)
        t = np.linspace(0.0, n / SR, n, endpoint=False, dtype=np.float32)
        vib = 1.0 + 0.003 * np.sin(2.0 * np.pi * 5.2 * t)
        phase = 2.0 * np.pi * np.cumsum(freq * vib) / SR
        sig = (
            0.85 * np.sin(phase)
            + 0.30 * np.sin(2.0 * phase)
            + 0.12 * np.sin(3.0 * phase)
        ) * np.exp(-0.9 * t)
        att = min(n, int(0.025 * SR))
        if att > 1:
            sig[:att] *= np.linspace(0.0, 1.0, att, dtype=np.float32)
        rel_s = min(n - 1, int(dur * SR))
        if n - rel_s > 1:
            sig[rel_s:] *= np.linspace(1.0, 0.0, n - rel_s, dtype=np.float32)
        _place(stems["vocals"], (sig * 0.28 * vel).astype(np.float32), t_pos, pan=0.0)

    # Save isolated stems & full master mix
    stem_paths: Dict[str, Path] = {}
    mix = np.zeros((n_samples, 2), dtype=np.float32)
    for name, data in stems.items():
        mix += data
        p = output_dir / f"{name}.wav"
        sf.write(str(p), np.clip(data, -1.0, 1.0), SR, subtype="PCM_16")
        stem_paths[name] = p

    peak = float(np.max(np.abs(mix))) or 1.0
    if peak > 0.92:
        mix *= 0.90 / peak

    mix_path = output_dir / "source.wav"
    sf.write(str(mix_path), mix, SR, subtype="PCM_16")
    return mix_path, stem_paths, bpm
