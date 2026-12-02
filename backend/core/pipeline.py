from __future__ import annotations

import json
import logging
import shutil
import threading
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

import soundfile as sf

from .audio_utils import analyze_musical_globals, compute_rms_db, compute_waveform_peaks, convert_to_wav
from .autosampler import build_auto_sampler
from .demo_song import generate_studio_demo_song
from .dsp import process_audio_dsp
from .engraver import build_musicxml
from .models import (
    STEM_CATALOG,
    ChordEvent,
    NoteEvent,
    ProjectDetail,
    ProjectMetadata,
    StemInfo,
)
from .pdf_exporter import render_musicxml_to_pdf
from .separator import separate_stems
from .transcriber import build_midi_file, clean_transcribed_notes, transcribe_stem

logger = logging.getLogger(__name__)

STORAGE_ROOT = Path(__file__).resolve().parent.parent / "storage"
PROJECTS_DIR = STORAGE_ROOT / "projects"
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)


class ProjectManager:
    """Thread-safe manager orchestrating audio ingestion, AI separation, MIDI, Auto-Sampling, engraving & exports."""

    def __init__(self, base_dir: Path = PROJECTS_DIR) -> None:
        self.base_dir = base_dir
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self._executor = ThreadPoolExecutor(max_workers=2)
        self._lock = threading.RLock()
        self._projects: Dict[str, ProjectDetail] = {}
        self._load_existing_projects()

    def _project_dir(self, project_id: str) -> Path:
        return self.base_dir / project_id

    def _meta_file(self, project_id: str) -> Path:
        return self._project_dir(project_id) / "project.json"

    def _save_project(self, project: ProjectDetail) -> None:
        with self._lock:
            self._projects[project.id] = project
            p_dir = self._project_dir(project.id)
            p_dir.mkdir(parents=True, exist_ok=True)
            self._meta_file(project.id).write_text(
                project.model_dump_json(indent=2), encoding="utf-8"
            )

    def _load_existing_projects(self) -> None:
        for child in self.base_dir.iterdir():
            if not child.is_dir():
                continue
            mf = child / "project.json"
            if mf.exists():
                try:
                    data = json.loads(mf.read_text(encoding="utf-8"))
                    proj = ProjectDetail.model_validate(data)
                    if proj.status == "processing":
                        proj.status = "error"
                        proj.error = "Interrupted while processing"
                    self._projects[proj.id] = proj
                except Exception as exc:
                    logger.warning("Skipping corrupt project %s: %s", child.name, exc)

    def list_projects(self) -> List[ProjectMetadata]:
        with self._lock:
            items = [
                ProjectMetadata(**p.model_dump(exclude={"notes"}))
                for p in self._projects.values()
            ]
            items.sort(key=lambda x: x.created_at, reverse=True)
            return items

    def get_project(self, project_id: str) -> Optional[ProjectDetail]:
        with self._lock:
            return self._projects.get(project_id)

    def delete_project(self, project_id: str) -> bool:
        with self._lock:
            existed = self._projects.pop(project_id, None) is not None
        p_dir = self._project_dir(project_id)
        if p_dir.exists():
            shutil.rmtree(p_dir, ignore_errors=True)
        return existed

    def _update_progress(self, project_id: str, progress: float, stage: str) -> None:
        with self._lock:
            proj = self._projects.get(project_id)
            if not proj:
                return
            proj.progress = round(min(100.0, max(0.0, progress)), 1)
            proj.stage = stage
            self._save_project(proj)

    def create_from_upload(
        self,
        original_filename: str,
        file_bytes: bytes,
        title: Optional[str] = None,
        use_demucs: bool = True,
        solo_instrument: Optional[str] = None,
        demucs_model: str = "htdemucs_6s",
    ) -> ProjectMetadata:
        project_id = uuid.uuid4().hex[:10]
        p_dir = self._project_dir(project_id)
        p_dir.mkdir(parents=True, exist_ok=True)

        safe_suffix = Path(original_filename).suffix.lower() or ".wav"
        raw_path = p_dir / f"upload{safe_suffix}"
        raw_path.write_bytes(file_bytes)

        clean_title = (title or Path(original_filename).stem).strip() or "Untitled Track"
        proj = ProjectDetail(
            id=project_id,
            title=clean_title,
            filename=original_filename,
            created_at=datetime.now(timezone.utc).isoformat(),
            status="processing",
            progress=2.0,
            stage="Audio uploaded, preparing studio pipeline...",
        )
        self._save_project(proj)

        self._executor.submit(
            self._run_upload_pipeline, project_id, raw_path, use_demucs, solo_instrument, demucs_model
        )
        return ProjectMetadata(**proj.model_dump(exclude={"notes"}))

    def create_demo_project(self, synchronous: bool = False) -> ProjectDetail:
        project_id = f"demo-{uuid.uuid4().hex[:6]}"
        proj = ProjectDetail(
            id=project_id,
            title="Midnight Studio Session (Demo)",
            filename="midnight_studio_demo.wav",
            created_at=datetime.now(timezone.utc).isoformat(),
            status="processing",
            progress=5.0,
            stage="Synthesizing multi-instrument studio stems...",
            separation_engine="studio-multitrack-demo",
        )
        self._save_project(proj)

        if synchronous:
            self._run_demo_pipeline(project_id)
            return self.get_project(project_id) or proj

        self._executor.submit(self._run_demo_pipeline, project_id)
        return proj

    def _run_upload_pipeline(
        self,
        project_id: str,
        raw_path: Path,
        use_demucs: bool = True,
        solo_instrument: Optional[str] = None,
        demucs_model: str = "htdemucs_6s",
    ) -> None:
        p_dir = self._project_dir(project_id)
        try:
            self._update_progress(project_id, 6.0, "Decoding and normalizing audio (44.1 kHz stereo)...")
            source_wav = p_dir / "source.wav"
            audio, sr = convert_to_wav(raw_path, source_wav)
            duration = round(len(audio) / float(sr), 3)

            self._update_progress(project_id, 14.0, "Analyzing tempo (BPM), key signature, and groove...")
            bpm, tonic, mode, time_sig = analyze_musical_globals(audio, sr)

            stems_dir = p_dir / "stems"
            stems_dir.mkdir(parents=True, exist_ok=True)

            if solo_instrument and solo_instrument in STEM_CATALOG:
                self._update_progress(
                    project_id,
                    52.0,
                    f"Solo {STEM_CATALOG[solo_instrument]['label']} mode — preserving 100% pure studio audio...",
                )
                target_stem = stems_dir / f"{solo_instrument}.wav"
                shutil.copy2(source_wav, target_stem)
                stem_paths = {solo_instrument: target_stem}
                sep_engine = f"solo-{solo_instrument}"
            else:
                def sep_cb(frac: float, msg: str) -> None:
                    self._update_progress(project_id, 18.0 + frac * 42.0, msg)

                stem_paths, sep_engine = separate_stems(
                    source_wav,
                    stems_dir,
                    progress_cb=sep_cb,
                    use_demucs=use_demucs,
                    model_name=demucs_model,
                )

            self._finish_stem_processing(
                project_id=project_id,
                p_dir=p_dir,
                stem_paths=stem_paths,
                duration=duration,
                bpm=bpm,
                tonic=tonic,
                mode=mode,
                time_sig=time_sig,
                sep_engine=sep_engine,
            )
        except Exception as exc:
            logger.exception("Pipeline failed for %s", project_id)
            with self._lock:
                proj = self._projects.get(project_id)
                if proj:
                    proj.status = "error"
                    proj.error = str(exc)
                    proj.stage = f"Processing failed: {exc}"
                    self._save_project(proj)

    def _run_demo_pipeline(self, project_id: str) -> None:
        p_dir = self._project_dir(project_id)
        try:
            self._update_progress(project_id, 15.0, "Generating 6-stem acoustic studio arrangement...")
            stems_dir = p_dir / "stems"
            mix_path, stem_paths, bpm = generate_studio_demo_song(stems_dir)
            shutil.copy2(mix_path, p_dir / "source.wav")
            audio, sr = sf.read(str(p_dir / "source.wav"), dtype="float32", always_2d=True)
            duration = round(len(audio) / float(sr), 3)

            self._finish_stem_processing(
                project_id=project_id,
                p_dir=p_dir,
                stem_paths=stem_paths,
                duration=duration,
                bpm=bpm,
                tonic="C",
                mode="major",
                time_sig="4/4",
                sep_engine="studio-multitrack-demo",
            )
        except Exception as exc:
            logger.exception("Demo pipeline failed for %s", project_id)
            with self._lock:
                proj = self._projects.get(project_id)
                if proj:
                    proj.status = "error"
                    proj.error = str(exc)
                    proj.stage = f"Demo failed: {exc}"
                    self._save_project(proj)

    def _finish_stem_processing(
        self,
        project_id: str,
        p_dir: Path,
        stem_paths: Dict[str, Path],
        duration: float,
        bpm: float,
        tonic: str,
        mode: str,
        time_sig: str,
        sep_engine: str,
    ) -> None:
        samples_dir = p_dir / "samples"
        notes_by_stem: Dict[str, List[NoteEvent]] = {}
        stems_info: List[StemInfo] = []

        ordered_names = ["vocals", "piano", "guitar", "bass", "drums", "other"]
        total_stems = len(ordered_names)

        # First pass: measure energy & relative dominance across all stems in parallel
        def _measure_stem(s_name: str):
            wav_p = stem_paths.get(s_name)
            if wav_p and wav_p.exists():
                s_audio, _ = sf.read(str(wav_p), dtype="float32", always_2d=True)
                rms_db = compute_rms_db(s_audio)
                energy = float((s_audio.astype("float64") ** 2).mean())
                peaks = compute_waveform_peaks(s_audio, num_bins=260)
                return s_name, (wav_p, rms_db, energy, peaks)
            return s_name, (None, -90.0, 0.0, [0.0] * 260)

        stem_metrics: Dict[str, tuple] = {}
        total_energy = 1e-12
        max_rms_db = -90.0
        with ThreadPoolExecutor(max_workers=total_stems) as pool:
            for s_name, metrics in pool.map(_measure_stem, ordered_names):
                stem_metrics[s_name] = metrics
                total_energy += metrics[2]
                if metrics[1] > max_rms_db:
                    max_rms_db = metrics[1]

        # Classify active stems upfront so we can transcribe & auto-sample all active stems in parallel!
        active_flags: Dict[str, bool] = {}
        for s_name in ordered_names:
            wav_p, rms_db, energy, _ = stem_metrics[s_name]
            energy_share = energy / total_energy
            is_solo_target = sep_engine == f"solo-{s_name}"
            active_flags[s_name] = bool(
                wav_p is not None
                and (
                    is_solo_target
                    or (rms_db > -45.0 and (max_rms_db - rms_db) <= 15.0 and energy_share >= 0.035)
                )
            )

        active_names = [s for s in ordered_names if active_flags[s]]
        if active_names:
            labels_str = ", ".join(STEM_CATALOG[s]["label"] for s in active_names)
            self._update_progress(
                project_id,
                64.0,
                f"Transcribing {labels_str} in parallel & extracting original timbres...",
            )

        # Warm-load Basic Pitch ONNX once before parallel fan-out (zero thread-lock contention)
        if any(not STEM_CATALOG[s]["is_drum"] for s in active_names):
            try:
                from .transcriber import _get_basic_pitch_model

                _get_basic_pitch_model()
            except Exception:
                pass

        done_count = 0
        progress_lock = threading.Lock()

        def _transcribe_and_sample(s_name: str):
            nonlocal done_count
            wav_p = stem_metrics[s_name][0]
            if not active_flags[s_name] or wav_p is None:
                return s_name, [], [], None
            s_notes = transcribe_stem(wav_p, s_name)
            s_map, s_sfz = (
                build_auto_sampler(project_id, s_name, wav_p, s_notes, samples_dir)
                if s_notes
                else ([], None)
            )
            with progress_lock:
                done_count += 1
                frac = done_count / max(1, len(active_names))
                self._update_progress(
                    project_id,
                    66.0 + frac * 22.0,
                    f"Transcribed {STEM_CATALOG[s_name]['label']} ({done_count}/{len(active_names)} active stems)...",
                )
            return s_name, s_notes, s_map, s_sfz

        results_by_stem: Dict[str, tuple] = {}
        max_workers = max(1, min(4, len(active_names)))
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            for s_name, s_notes, s_map, s_sfz in pool.map(_transcribe_and_sample, ordered_names):
                results_by_stem[s_name] = (s_notes, s_map, s_sfz)

        for s_name in ordered_names:
            wav_p, rms_db, _, peaks = stem_metrics[s_name]
            cfg = STEM_CATALOG[s_name]
            has_signal = active_flags[s_name]
            stem_notes, sampler_map, sfz_path = results_by_stem[s_name]

            notes_by_stem[s_name] = stem_notes
            stems_info.append(
                StemInfo(
                    name=s_name,
                    label=cfg["label"],
                    color=cfg["color"],
                    midi_program=cfg["midi_program"],
                    is_drum=bool(cfg["is_drum"]),
                    has_audio=has_signal,
                    rms_db=rms_db,
                    note_count=len(stem_notes),
                    audio_url=f"/api/projects/{project_id}/audio/{s_name}" if has_signal else None,
                    waveform_peaks=peaks if has_signal else [0.0] * 260,
                    sampler_map=sampler_map,
                    sfz_url=(
                        f"/api/projects/{project_id}/samples/{s_name}/{sfz_path.name}"
                        if sfz_path
                        else None
                    ),
                )
            )

        self._update_progress(project_id, 91.0, "Engraving publication-grade MusicXML & chord symbols...")
        proj = self.get_project(project_id)
        title = proj.title if proj else "Untitled"

        xml_path = p_dir / "score.musicxml"
        _, chords, _ = build_musicxml(
            notes_by_stem=notes_by_stem,
            title=title,
            bpm=bpm,
            tonic=tonic,
            mode=mode,
            time_signature=time_sig,
            quantize_grid="1/16",
            transpose_semitones=0,
            include_chords=True,
            output_path=xml_path,
        )

        # Write master MIDI files (both expressive raw & quantized)
        build_midi_file(notes_by_stem, bpm=bpm, output_path=p_dir / "master_raw.mid")
        build_midi_file(
            notes_by_stem, bpm=bpm, quantize_step_beats=0.25, output_path=p_dir / "master_quantized.mid"
        )

        with self._lock:
            proj = self._projects[project_id]
            proj.duration = duration
            proj.bpm = bpm
            proj.key = tonic
            proj.mode = mode
            proj.time_signature = time_sig
            proj.separation_engine = sep_engine
            proj.stems = stems_info
            proj.chords = chords
            proj.notes = notes_by_stem
            proj.progress = 100.0
            proj.stage = "Studio ready"
            proj.status = "ready"
            self._save_project(proj)

    def clean_project_overtones(self, project_id: str) -> ProjectDetail:
        """Apply spectral overtone suppression & de-glitching to all existing stems of a project in <1s."""
        with self._lock:
            proj = self._projects.get(project_id)
            if not proj:
                raise KeyError("Project not found")
            p_dir = self._project_dir(project_id)
            for s in proj.stems:
                stem_notes = proj.notes.get(s.name, [])
                if not stem_notes or s.is_drum:
                    continue
                mono, sr = None, 44100
                stem_wav = p_dir / "stems" / f"{s.name}.wav"
                if stem_wav.exists():
                    audio, sr = sf.read(str(stem_wav), dtype="float32", always_2d=True)
                    mono = audio.mean(axis=1)
                cleaned = clean_transcribed_notes(stem_notes, stem_name=s.name, mono=mono, sr=sr)
                proj.notes[s.name] = cleaned
                s.note_count = len(cleaned)

            xml_path = p_dir / "score.musicxml"
            _, chords, _ = build_musicxml(
                notes_by_stem=proj.notes,
                title=proj.title,
                bpm=proj.bpm,
                tonic=proj.key,
                mode=proj.mode,
                time_signature=proj.time_signature,
                quantize_grid=proj.quantize_grid,
                transpose_semitones=proj.transpose_semitones,
                include_chords=proj.include_chords,
                output_path=xml_path,
            )
            proj.chords = chords
            self._save_project(proj)
            return proj

    def update_stem_notes(self, project_id: str, stem_name: str, notes: List[NoteEvent]) -> ProjectDetail:
        with self._lock:
            proj = self._projects.get(project_id)
            if not proj:
                raise KeyError("Project not found")
            proj.notes[stem_name] = sorted(notes, key=lambda n: (n.start, n.pitch))
            for s in proj.stems:
                if s.name == stem_name:
                    s.note_count = len(notes)
            xml_path = self._project_dir(project_id) / "score.musicxml"
            _, chords, _ = build_musicxml(
                notes_by_stem=proj.notes,
                title=proj.title,
                bpm=proj.bpm,
                tonic=proj.key,
                mode=proj.mode,
                time_signature=proj.time_signature,
                quantize_grid=proj.quantize_grid,
                transpose_semitones=proj.transpose_semitones,
                include_chords=proj.include_chords,
                output_path=xml_path,
            )
            proj.chords = chords
            self._save_project(proj)
            return proj

    def update_settings(
        self,
        project_id: str,
        title: Optional[str] = None,
        bpm: Optional[float] = None,
        time_signature: Optional[str] = None,
        quantize_grid: Optional[str] = None,
        transpose_semitones: Optional[int] = None,
        include_chords: Optional[bool] = None,
    ) -> ProjectDetail:
        with self._lock:
            proj = self._projects.get(project_id)
            if not proj:
                raise KeyError("Project not found")
            if title is not None:
                proj.title = title
            if bpm is not None:
                proj.bpm = bpm
            if time_signature is not None:
                proj.time_signature = time_signature
            if quantize_grid is not None:
                proj.quantize_grid = quantize_grid  # type: ignore[assignment]
            if transpose_semitones is not None:
                proj.transpose_semitones = transpose_semitones
            if include_chords is not None:
                proj.include_chords = include_chords

            xml_path = self._project_dir(project_id) / "score.musicxml"
            _, chords, _ = build_musicxml(
                notes_by_stem=proj.notes,
                title=proj.title,
                bpm=proj.bpm,
                tonic=proj.key,
                mode=proj.mode,
                time_signature=proj.time_signature,
                quantize_grid=proj.quantize_grid,
                transpose_semitones=proj.transpose_semitones,
                include_chords=proj.include_chords,
                output_path=xml_path,
            )
            proj.chords = chords
            self._save_project(proj)
            return proj

    def get_musicxml(
        self,
        project_id: str,
        selected_stems: Optional[List[str]] = None,
        transpose_semitones: Optional[int] = None,
        quantize_grid: Optional[str] = None,
        include_chords: Optional[bool] = None,
        title_override: Optional[str] = None,
    ) -> str:
        proj = self.get_project(project_id)
        if not proj:
            raise KeyError("Project not found")

        t_shift = proj.transpose_semitones if transpose_semitones is None else transpose_semitones
        q_grid = proj.quantize_grid if quantize_grid is None else quantize_grid
        chords_flag = proj.include_chords if include_chords is None else include_chords
        final_title = (title_override or "").strip() or proj.title

        xml_str, _, _ = build_musicxml(
            notes_by_stem=proj.notes,
            title=final_title,
            bpm=proj.bpm,
            tonic=proj.key,
            mode=proj.mode,
            time_signature=proj.time_signature,
            quantize_grid=q_grid,
            transpose_semitones=t_shift,
            include_chords=chords_flag,
            selected_stems=selected_stems,
        )
        return xml_str

    def export_pdf(
        self,
        project_id: str,
        selected_stems: Optional[List[str]] = None,
        transpose_semitones: Optional[int] = None,
        quantize_grid: Optional[str] = None,
        include_chords: Optional[bool] = None,
        title_override: Optional[str] = None,
    ) -> Path:
        xml_str = self.get_musicxml(
            project_id,
            selected_stems=selected_stems,
            transpose_semitones=transpose_semitones,
            quantize_grid=quantize_grid,
            include_chords=include_chords,
            title_override=title_override,
        )
        exports_dir = self._project_dir(project_id) / "exports"
        exports_dir.mkdir(parents=True, exist_ok=True)
        tag = f"{'-'.join(selected_stems) if selected_stems else 'full'}_t{transpose_semitones or 0}_{quantize_grid or 'default'}".replace("/", "-")
        tmp_xml = exports_dir / f"score_{tag}.musicxml"
        out_pdf = exports_dir / f"score_{tag}.pdf"
        tmp_xml.write_text(xml_str, encoding="utf-8")
        return render_musicxml_to_pdf(tmp_xml, out_pdf)

    def export_midi(
        self,
        project_id: str,
        selected_stems: Optional[List[str]] = None,
        transpose_semitones: Optional[int] = None,
        quantized: bool = False,
    ) -> Path:
        proj = self.get_project(project_id)
        if not proj:
            raise KeyError("Project not found")
        t_shift = proj.transpose_semitones if transpose_semitones is None else transpose_semitones
        q_map = {"1/4": 1.0, "1/8": 0.5, "1/16": 0.25, "1/32": 0.125}
        q_step = q_map.get(proj.quantize_grid, 0.25) if quantized else None

        exports_dir = self._project_dir(project_id) / "exports"
        exports_dir.mkdir(parents=True, exist_ok=True)
        tag = f"{'-'.join(selected_stems) if selected_stems else 'full'}_t{t_shift}_{'q' if quantized else 'raw'}"
        out_mid = exports_dir / f"{proj.id}_{tag}.mid"
        build_midi_file(
            proj.notes,
            bpm=proj.bpm,
            transpose_semitones=t_shift,
            quantize_step_beats=q_step,
            selected_stems=selected_stems,
            output_path=out_mid,
        )
        return out_mid

    def export_processed_audio(
        self,
        project_id: str,
        stem: str = "mix",
        tempo_ratio: float = 1.0,
        transpose_semitones: int = 0,
    ) -> Path:
        p_dir = self._project_dir(project_id)
        src = p_dir / "source.wav" if stem == "mix" else p_dir / "stems" / f"{stem}.wav"
        if not src.exists():
            raise FileNotFoundError(f"Audio stem '{stem}' not found")
        exports_dir = p_dir / "exports"
        exports_dir.mkdir(parents=True, exist_ok=True)
        out = exports_dir / f"{stem}_spd{int(round(tempo_ratio * 100))}_t{transpose_semitones}.wav"
        return process_audio_dsp(src, out, tempo_ratio=tempo_ratio, transpose_semitones=transpose_semitones)

    def export_daw_bundle(
        self,
        project_id: str,
        tempo_ratio: float = 1.0,
        transpose_semitones: int = 0,
    ) -> Path:
        """Build a complete studio ZIP: Vector PDF + MusicXML + MIDI + Stems + Auto-Sampler SFZ pack."""
        proj = self.get_project(project_id)
        if not proj:
            raise KeyError("Project not found")
        p_dir = self._project_dir(project_id)
        exports_dir = p_dir / "exports"
        exports_dir.mkdir(parents=True, exist_ok=True)

        pdf_path = self.export_pdf(project_id, transpose_semitones=transpose_semitones)
        mid_raw = self.export_midi(project_id, transpose_semitones=transpose_semitones, quantized=False)
        mid_q = self.export_midi(project_id, transpose_semitones=transpose_semitones, quantized=True)
        xml_str = self.get_musicxml(project_id, transpose_semitones=transpose_semitones)

        zip_path = exports_dir / f"{proj.id}_studio_bundle.zip"
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.write(pdf_path, arcname=f"sheet_music/{proj.title}.pdf")
            zf.writestr(f"sheet_music/{proj.title}.musicxml", xml_str.encode("utf-8"))
            zf.write(mid_raw, arcname=f"midi/{proj.title}_expressive.mid")
            zf.write(mid_q, arcname=f"midi/{proj.title}_quantized.mid")

            # Add per-stem MIDI + processed audio + original-timbre SFZ sampler
            for s in proj.stems:
                if s.note_count > 0:
                    s_mid = self.export_midi(
                        project_id, selected_stems=[s.name], transpose_semitones=transpose_semitones
                    )
                    zf.write(s_mid, arcname=f"midi/stems/{s.name}.mid")
                if s.has_audio:
                    stem_wav = p_dir / "stems" / f"{s.name}.wav"
                    if stem_wav.exists():
                        if abs(tempo_ratio - 1.0) > 1e-2 or (transpose_semitones != 0 and not s.is_drum):
                            proc_wav = self.export_processed_audio(
                                project_id,
                                stem=s.name,
                                tempo_ratio=tempo_ratio,
                                transpose_semitones=0 if s.is_drum else transpose_semitones,
                            )
                            zf.write(proc_wav, arcname=f"stems/{s.name}.wav")
                        else:
                            zf.write(stem_wav, arcname=f"stems/{s.name}.wav")

                # Include Auto-Sampler SFZ + note WAVs
                s_samp_dir = p_dir / "samples" / s.name
                if s_samp_dir.exists():
                    for f in s_samp_dir.iterdir():
                        if f.is_file():
                            zf.write(f, arcname=f"auto_sampler/{s.name}/{f.name}")

        return zip_path


manager = ProjectManager()
