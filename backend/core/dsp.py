from __future__ import annotations

import logging
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf

logger = logging.getLogger(__name__)


def process_audio_dsp(
    input_wav: Path,
    output_wav: Path,
    tempo_ratio: float = 1.0,
    transpose_semitones: int = 0,
) -> Path:
    """
    Studio-grade pitch-preserving time stretching (Slow Down / Speed Up) and
    tempo-preserving pitch shifting (Transpose) using Spotify Pedalboard (Rubber Band R3),
    with seamless librosa phase-vocoder fallback.
    """
    if output_wav.exists() and output_wav.stat().st_size > 1000:
        return output_wav

    audio, sr = sf.read(str(input_wav), dtype="float32", always_2d=True)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)

    tempo_ratio = float(np.clip(tempo_ratio, 0.25, 2.0))
    transpose_semitones = int(np.clip(transpose_semitones, -12, 12))

    if abs(tempo_ratio - 1.0) < 1e-3 and transpose_semitones == 0:
        output_wav.parent.mkdir(parents=True, exist_ok=True)
        sf.write(str(output_wav), audio, sr, subtype="PCM_16")
        return output_wav

    processed: np.ndarray | None = None
    try:
        import pedalboard

        # pedalboard expects (channels, samples) float32
        ch_first = np.ascontiguousarray(audio.T, dtype=np.float32)
        stretched = pedalboard.time_stretch(
            ch_first,
            samplerate=float(sr),
            stretch_factor=tempo_ratio,
            pitch_shift_in_semitones=float(transpose_semitones),
            high_quality=True,
            preserve_formants=True,
        )
        processed = np.clip(stretched.T, -1.0, 1.0).astype(np.float32)
    except Exception as exc:
        logger.warning("Pedalboard Rubber Band DSP unavailable (%s); using librosa fallback.", exc)

    if processed is None:
        channels = []
        for ch_idx in range(audio.shape[1]):
            y = audio[:, ch_idx]
            if abs(tempo_ratio - 1.0) >= 1e-3:
                y = librosa.effects.time_stretch(y, rate=tempo_ratio)
            if transpose_semitones != 0:
                y = librosa.effects.pitch_shift(y, sr=sr, n_steps=float(transpose_semitones))
            channels.append(y)
        min_len = min(len(c) for c in channels)
        processed = np.stack([c[:min_len] for c in channels], axis=1)
        processed = np.clip(processed, -1.0, 1.0).astype(np.float32)

    output_wav.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(output_wav), processed, sr, subtype="PCM_16")
    return output_wav
