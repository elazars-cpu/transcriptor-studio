from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Callable, Dict, Optional, Tuple

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfiltfilt

logger = logging.getLogger(__name__)

_MODEL_LOCK = threading.Lock()
_DEMUCS_MODEL = None
_DEMUCS_MODEL_NAME = "htdemucs_6s"

ProgressCallback = Optional[Callable[[float, str], None]]


def _get_demucs_model():
    global _DEMUCS_MODEL
    with _MODEL_LOCK:
        if _DEMUCS_MODEL is None:
            import torch
            from demucs.pretrained import get_model

            logger.info("Loading Demucs model: %s", _DEMUCS_MODEL_NAME)
            model = get_model(_DEMUCS_MODEL_NAME)
            model.cpu()
            model.eval()
            _DEMUCS_MODEL = model
        return _DEMUCS_MODEL


def _bandpass(audio: np.ndarray, sr: int, low: Optional[float], high: Optional[float]) -> np.ndarray:
    nyq = 0.5 * sr
    if low and high:
        sos = butter(4, [max(low / nyq, 0.001), min(high / nyq, 0.99)], btype="band", output="sos")
    elif low:
        sos = butter(4, max(low / nyq, 0.001), btype="high", output="sos")
    else:
        sos = butter(4, min(high / nyq, 0.99), btype="low", output="sos")
    return sosfiltfilt(sos, audio, axis=0).astype(np.float32)


def _fallback_spectral_separate(
    audio: np.ndarray, sr: int, output_dir: Path, progress_cb: ProgressCallback = None
) -> Tuple[Dict[str, Path], str]:
    """Lightweight HPSS + frequency band separation fallback if Demucs weights cannot load."""
    import librosa

    if progress_cb:
        progress_cb(0.25, "Separating stems (HPSS spectral engine)...")

    mono_l = audio[:, 0]
    mono_r = audio[:, 1] if audio.shape[1] > 1 else audio[:, 0]
    harm_l, perc_l = librosa.effects.hpss(mono_l)
    harm_r, perc_r = librosa.effects.hpss(mono_r)
    harmonic = np.stack([harm_l, harm_r], axis=1)
    percussive = np.stack([perc_l, perc_r], axis=1)

    stems_audio = {
        "drums": percussive,
        "bass": _bandpass(harmonic, sr, None, 220.0),
        "piano": _bandpass(harmonic, sr, 200.0, 2200.0) * 0.7,
        "guitar": _bandpass(harmonic, sr, 350.0, 3800.0) * 0.5,
        "vocals": _bandpass(harmonic, sr, 250.0, 3400.0) * 0.5,
        "other": _bandpass(harmonic, sr, 2000.0, None),
    }

    paths: Dict[str, Path] = {}
    for name, data in stems_audio.items():
        p = output_dir / f"{name}.wav"
        sf.write(str(p), np.clip(data, -1.0, 1.0), sr, subtype="PCM_16")
        paths[name] = p

    if progress_cb:
        progress_cb(1.0, "Stems separated (spectral fallback)")
    return paths, "spectral-hpss-fallback"


def separate_stems(
    wav_path: Path,
    output_dir: Path,
    progress_cb: ProgressCallback = None,
    use_demucs: bool = True,
) -> Tuple[Dict[str, Path], str]:
    """
    Separate stereo WAV into 6 isolated stems using Meta Demucs htdemucs_6s:
    vocals, drums, bass, piano, guitar, other.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    audio, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    elif audio.shape[1] > 2:
        audio = audio[:, :2]

    if not use_demucs:
        return _fallback_spectral_separate(audio, sr, output_dir, progress_cb)

    try:
        import torch
        from demucs.apply import apply_model

        if progress_cb:
            progress_cb(0.08, "Loading Demucs htdemucs_6s neural model...")

        model = _get_demucs_model()
        target_sr = model.samplerate

        if sr != target_sr:
            import librosa

            ch0 = librosa.resample(audio[:, 0], orig_sr=sr, target_sr=target_sr)
            ch1 = librosa.resample(audio[:, 1], orig_sr=sr, target_sr=target_sr)
            audio_proc = np.stack([ch0, ch1], axis=1).astype(np.float32)
        else:
            audio_proc = audio

        # Shape: (batch=1, channels=2, samples)
        wav_tensor = torch.from_numpy(audio_proc.T).unsqueeze(0)
        ref = wav_tensor.mean(dim=1)
        mean = ref.mean()
        std = ref.std() + 1e-8
        wav_norm = (wav_tensor - mean) / std

        if progress_cb:
            progress_cb(0.22, "Running 6-stem AI separation (Demucs htdemucs_6s)...")

        with torch.no_grad():
            sources = apply_model(
                model,
                wav_norm,
                device="cpu",
                shifts=0,
                split=True,
                overlap=0.25,
                progress=False,
                num_workers=0,
            )[0]

        sources = sources * std + mean

        if progress_cb:
            progress_cb(0.85, "Writing isolated WAV stems...")

        stem_paths: Dict[str, Path] = {}
        for idx, source_name in enumerate(model.sources):
            stem_np = sources[idx].cpu().numpy().T  # (samples, 2)
            stem_np = np.clip(stem_np, -1.0, 1.0).astype(np.float32)
            out_file = output_dir / f"{source_name}.wav"
            sf.write(str(out_file), stem_np, target_sr, subtype="PCM_16")
            stem_paths[source_name] = out_file

        if progress_cb:
            progress_cb(1.0, "6 stems isolated cleanly")

        return stem_paths, f"demucs-{_DEMUCS_MODEL_NAME}"

    except Exception as exc:
        logger.warning("Demucs separation failed (%s); falling back to spectral HPSS.", exc)
        return _fallback_spectral_separate(audio, sr, output_dir, progress_cb)
