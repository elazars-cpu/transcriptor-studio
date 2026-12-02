from __future__ import annotations

import logging
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import music21
from music21 import chord, clef, harmony, instrument, key, layout, metadata, meter, note, pitch, stream, tempo

from .models import STEM_CATALOG, ChordEvent, NoteEvent

logger = logging.getLogger(__name__)

_GRID_TO_QL = {
    "1/4": 1.0,
    "1/8": 0.5,
    "1/16": 0.25,
    "1/32": 0.125,
}

# Chord templates (pitch-class sets relative to root 0)
_CHORD_TEMPLATES: List[Tuple[str, set]] = [
    ("", {0, 4, 7}),        # Major
    ("m", {0, 3, 7}),       # Minor
    ("7", {0, 4, 7, 10}),   # Dominant 7
    ("maj7", {0, 4, 7, 11}),
    ("m7", {0, 3, 7, 10}),
    ("dim", {0, 3, 6}),
    ("sus4", {0, 5, 7}),
]

_PC_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
_PC_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

# Keys that prefer flats in spelling
_FLAT_KEY_TONICS = {"F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb", "D-", "E-", "A-", "B-", "G-"}


def _parse_time_sig(ts_str: str) -> Tuple[int, int]:
    try:
        num, den = ts_str.strip().split("/")
        return max(1, int(num)), max(1, int(den))
    except Exception:
        return 4, 4


def _normalize_m21_tonic(tonic: str) -> str:
    """Convert standard 'Bb'/'Eb' notation to music21 'B-'/'E-' notation."""
    if len(tonic) >= 2 and tonic[1] == "b":
        return tonic[0] + "-" + tonic[2:]
    return tonic


def _format_display_tonic(m21_tonic: str) -> str:
    return m21_tonic.replace("-", "b")


def get_transposed_key(tonic: str, mode: str, semitones: int) -> Tuple[key.Key, str, bool]:
    """Return music21 Key object, display name, and whether flats should be preferred."""
    base_key = key.Key(_normalize_m21_tonic(tonic), mode)
    if semitones != 0:
        transposed_key = base_key.transpose(semitones)
        # Simplify crazy double-flat/sharp keys (e.g. C# major -> Db major if >6 sharps)
        if abs(transposed_key.sharps) > 6:
            enharmonic_tonic = transposed_key.tonic.getEnharmonic()
            transposed_key = key.Key(enharmonic_tonic, mode)
    else:
        transposed_key = base_key

    prefer_flats = transposed_key.sharps < 0
    display = f"{_format_display_tonic(transposed_key.tonic.name)} {transposed_key.mode}"
    return transposed_key, display, prefer_flats


def _spell_pitch(midi_num: int, prefer_flats: bool) -> pitch.Pitch:
    p = pitch.Pitch(midi=int(max(21, min(108, midi_num))))
    if p.accidental is not None:
        if prefer_flats and p.accidental.name == "sharp":
            p = p.getEnharmonic()
        elif (not prefer_flats) and p.accidental.name == "flat":
            p = p.getEnharmonic()
    return p


def detect_chords_from_notes(
    notes_by_stem: Dict[str, List[NoteEvent]],
    bpm: float,
    time_signature: str = "4/4",
    transpose_semitones: int = 0,
    prefer_flats: bool = False,
) -> List[ChordEvent]:
    """Estimate readable chord symbols per bar from combined harmonic stems."""
    num, den = _parse_time_sig(time_signature)
    bar_beats = num * (4.0 / den)
    beat_sec = 60.0 / float(bpm)
    bar_sec = bar_beats * beat_sec

    harmonic_notes: List[NoteEvent] = []
    for s_name in ("piano", "guitar", "bass", "other"):
        harmonic_notes.extend(notes_by_stem.get(s_name, []))

    if not harmonic_notes:
        return []

    max_time = max(n.end for n in harmonic_notes)
    num_bars = max(1, int(max_time / bar_sec) + 1)
    pc_names = _PC_FLAT if prefer_flats else _PC_SHARP

    chords_out: List[ChordEvent] = []
    last_symbol = ""

    for bar_idx in range(num_bars):
        bar_start = bar_idx * bar_sec
        bar_end = (bar_idx + 1) * bar_sec
        weights = [0.0] * 12

        for n in harmonic_notes:
            overlap = min(n.end, bar_end) - max(n.start, bar_start)
            if overlap > 0.02:
                shifted_pc = (n.pitch + transpose_semitones) % 12
                # Give bass notes slightly higher root weight
                w = overlap * (n.velocity / 100.0) * (1.45 if n.stem == "bass" else 1.0)
                weights[shifted_pc] += w

        total_w = sum(weights)
        if total_w < 0.05:
            continue

        best_score = -1.0
        best_label = ""
        for root in range(12):
            for suffix, intervals in _CHORD_TEMPLATES:
                chord_pcs = {(root + iv) % 12 for iv in intervals}
                in_weight = sum(weights[pc] for pc in chord_pcs)
                out_weight = total_w - in_weight
                # Prefer triads slightly over 7ths unless the 7th is clearly present
                complexity_pen = 0.04 * (len(intervals) - 3)
                score = (in_weight - 0.55 * out_weight) / total_w - complexity_pen
                if weights[root] > 0:
                    score += 0.08 * (weights[root] / total_w)
                if score > best_score:
                    best_score = score
                    best_label = f"{pc_names[root]}{suffix}"

        if best_score > 0.32 and best_label and best_label != last_symbol:
            chords_out.append(
                ChordEvent(
                    time=round(bar_start, 3),
                    measure=bar_idx + 1,
                    symbol=best_label,
                )
            )
            last_symbol = best_label

    return chords_out


def _quantize_ql(val: float, grid_ql: float) -> float:
    return round(val / grid_ql) * grid_ql


def _clean_duration_ql(dur: float, grid_ql: float) -> float:
    """Snap duration to clean standard musical note values (avoid weird 11/16 ties)."""
    clean_values = [0.125, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0]
    allowed = [v for v in clean_values if v >= grid_ql - 1e-6]
    if not allowed:
        allowed = [0.25, 0.5, 1.0, 2.0, 4.0]
    clamped = max(allowed[0], min(4.0, dur))
    return min(allowed, key=lambda v: abs(v - clamped))


def _populate_voice_part(
    target_part: stream.Part,
    events: List[NoteEvent],
    bpm: float,
    grid_ql: float,
    bar_beats: float,
    transpose_semitones: int,
    prefer_flats: bool,
    is_drum: bool = False,
    monophonic: bool = False,
) -> None:
    """
    Quantize NoteEvents into clean, non-overlapping chords/notes inside a music21 Part.
    Strictly respects measure barlines so every measure is EXACTLY `bar_beats` long
    (preventing cumulative measure-overstuffing drift between audio playback and sheet music).
    """
    beat_sec = 60.0 / float(bpm)
    buckets: Dict[float, List[Tuple[int, float, int]]] = defaultdict(list)

    for n in events:
        start_ql = max(0.0, _quantize_ql(n.start / beat_sec, grid_ql))
        dur_ql = _clean_duration_ql(max(grid_ql, (n.end - n.start) / beat_sec), grid_ql)
        shifted_pitch = n.pitch if is_drum else int(max(21, min(108, n.pitch + transpose_semitones)))
        buckets[start_ql].append((shifted_pitch, dur_ql, n.velocity))

    sorted_offsets = sorted(buckets.keys())
    for idx, off in enumerate(sorted_offsets):
        group = buckets[off]
        # Never overlap the next onset AND never cross a measure barline (prevents overstuffed measures!)
        next_off = sorted_offsets[idx + 1] if idx + 1 < len(sorted_offsets) else off + bar_beats
        bar_idx = int((off + 1e-6) // bar_beats)
        bar_end = (bar_idx + 1) * bar_beats
        remaining_in_bar = max(grid_ql, bar_end - off)
        max_slot = max(grid_ql, min(next_off - off, remaining_in_bar))

        # Deduplicate pitches at same onset
        if monophonic and len(group) > 1:
            # Keep the single strongest/longest fundamental note so quantization never creates fake dyads
            best_item = max(group, key=lambda item: (item[1] * 0.5 + (item[2] / 127.0) * 0.5, -item[0]))
            group = [best_item]
        unique_pitches = sorted({p for p, _, _ in group})
        median_dur = sorted(d for _, d, _ in group)[len(group) // 2]
        raw_dur = min(median_dur, max_slot)
        # Snap to clean duration that strictly does NOT exceed max_slot / bar_end
        clean_values = [v for v in (0.125, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0) if v <= max_slot + 1e-6]
        final_dur = clean_values[-1] if clean_values else min(raw_dur, remaining_in_bar)
        # Prefer closest clean value <= max_slot to median_dur
        if clean_values:
            final_dur = min(clean_values, key=lambda v: abs(v - raw_dur))
        avg_vel = int(sum(v for _, _, v in group) / len(group))

        if is_drum:
            # Map GM drum pitches to clean readable percussion staff positions
            drum_display = {36: "F4", 38: "C5", 42: "G5", 46: "G5", 49: "A5", 45: "D5"}
            drum_pitches = sorted({drum_display.get(p, "C5") for p in unique_pitches})
            if len(drum_pitches) == 1:
                el: note.NotRest = note.Note(drum_pitches[0], quarterLength=final_dur)
            else:
                el = chord.Chord(drum_pitches, quarterLength=final_dur)
        else:
            spelled = [_spell_pitch(p, prefer_flats) for p in unique_pitches[:5]]
            if len(spelled) == 1:
                el = note.Note(spelled[0], quarterLength=final_dur)
            else:
                el = chord.Chord(spelled, quarterLength=final_dur)

        el.volume.velocity = max(25, min(127, avg_vel))
        target_part.insert(off, el)


def _make_m21_instrument(stem_name: str) -> instrument.Instrument:
    mapping = {
        "piano": instrument.Piano,
        "guitar": instrument.AcousticGuitar,
        "bass": instrument.ElectricBass,
        "vocals": instrument.Vocalist,
        "drums": instrument.Percussion,
        "other": instrument.StringInstrument,
    }
    cls = mapping.get(stem_name, instrument.Piano)
    inst = cls()
    inst.partName = STEM_CATALOG.get(stem_name, {}).get("label", stem_name.title())
    return inst


def build_musicxml(
    notes_by_stem: Dict[str, List[NoteEvent]],
    title: str = "Untitled Transcription",
    bpm: float = 120.0,
    tonic: str = "C",
    mode: str = "major",
    time_signature: str = "4/4",
    quantize_grid: str = "1/16",
    transpose_semitones: int = 0,
    include_chords: bool = True,
    selected_stems: Optional[List[str]] = None,
    output_path: Optional[Path] = None,
) -> Tuple[str, List[ChordEvent], str]:
    """
    Engrave clean, publication-grade MusicXML from transcribed notes with:
    - Smart quantization & enharmonic spelling
    - Synchronized key & note transposition
    - Grand-staff piano split (Treble + Bass)
    - Automatic chord symbols above top staff
    Returns: (musicxml_string, detected_chords, transposed_key_display)
    """
    grid_ql = _GRID_TO_QL.get(quantize_grid, 0.25)
    m21_key, key_display, prefer_flats = get_transposed_key(tonic, mode, transpose_semitones)
    num, den = _parse_time_sig(time_signature)
    ts_str = f"{num}/{den}"
    bar_beats = num * (4.0 / den)

    score = stream.Score()
    score.metadata = metadata.Metadata()
    score.metadata.title = title
    score.metadata.movementName = title
    subtitle_parts = [f"Key: {key_display}", f"{int(round(bpm))} BPM"]
    if transpose_semitones != 0:
        sign = "+" if transpose_semitones > 0 else ""
        subtitle_parts.append(f"Transposed {sign}{transpose_semitones} st")
    score.metadata.composer = "Transcriptor Studio  •  " + "  |  ".join(subtitle_parts)

    chords = (
        detect_chords_from_notes(
            notes_by_stem,
            bpm=bpm,
            time_signature=ts_str,
            transpose_semitones=transpose_semitones,
            prefer_flats=prefer_flats,
        )
        if include_chords
        else []
    )

    preferred_order = ["vocals", "piano", "guitar", "other", "bass", "drums"]
    stems_to_render = [
        s for s in preferred_order if (selected_stems is None or s in selected_stems) and notes_by_stem.get(s)
    ]

    # Ensure at least one empty measure if there are no notes at all
    if not stems_to_render:
        p = stream.Part(id="empty-part")
        p.insert(0.0, instrument.Piano())
        p.insert(0.0, clef.TrebleClef())
        p.insert(0.0, m21_key)
        p.insert(0.0, meter.TimeSignature(ts_str))
        p.insert(0.0, tempo.MetronomeMark(number=round(bpm)))
        p.insert(0.0, note.Rest(quarterLength=bar_beats))
        p.makeMeasures(inPlace=True)
        score.insert(0.0, p)
    else:
        first_part_inserted = False
        for stem_name in stems_to_render:
            stem_notes = notes_by_stem[stem_name]
            cfg = STEM_CATALOG.get(stem_name, STEM_CATALOG["other"])

            if stem_name == "piano":
                rh_notes = [n for n in stem_notes if (n.pitch + transpose_semitones) >= 60]
                lh_notes = [n for n in stem_notes if (n.pitch + transpose_semitones) < 60]

                if rh_notes and lh_notes:
                    rh_part = stream.Part(id="piano-rh")
                    lh_part = stream.Part(id="piano-lh")
                    inst_rh = instrument.Piano()
                    inst_rh.partName = "Piano (RH)"
                    inst_rh.partAbbreviation = "Pno."
                    inst_lh = instrument.Piano()
                    inst_lh.partName = "Piano (LH)"
                    inst_lh.partAbbreviation = "Pno."
                    rh_part.partName = "Piano (RH)"
                    lh_part.partName = "Piano (LH)"
                    rh_part.insert(0.0, inst_rh)
                    lh_part.insert(0.0, inst_lh)
                    rh_part.insert(0.0, clef.TrebleClef())
                    lh_part.insert(0.0, clef.BassClef())
                    rh_part.insert(0.0, key.Key(m21_key.tonic, m21_key.mode))
                    lh_part.insert(0.0, key.Key(m21_key.tonic, m21_key.mode))
                    rh_part.insert(0.0, meter.TimeSignature(ts_str))
                    lh_part.insert(0.0, meter.TimeSignature(ts_str))
                    if not first_part_inserted:
                        rh_part.insert(0.0, tempo.MetronomeMark(number=round(bpm, 2)))
                        if chords:
                            for ch in chords:
                                off_ql = (ch.measure - 1) * bar_beats
                                try:
                                    rh_part.insert(off_ql, harmony.ChordSymbol(ch.symbol))
                                except Exception:
                                    pass
                        first_part_inserted = True

                    _populate_voice_part(rh_part, rh_notes, bpm, grid_ql, bar_beats, transpose_semitones, prefer_flats)
                    _populate_voice_part(lh_part, lh_notes, bpm, grid_ql, bar_beats, transpose_semitones, prefer_flats)
                    rh_part.makeMeasures(inPlace=True)
                    lh_part.makeMeasures(inPlace=True)
                    rh_part.makeRests(fillGaps=True, inPlace=True)
                    lh_part.makeRests(fillGaps=True, inPlace=True)
                    score.insert(0.0, rh_part)
                    score.insert(0.0, lh_part)
                    score.insert(0.0, layout.StaffGroup([rh_part, lh_part], name="Piano", symbol="brace"))
                    continue

            part = stream.Part(id=f"part-{stem_name}")
            inst_obj = _make_m21_instrument(stem_name)
            part.partName = cfg["label"]
            part.insert(0.0, inst_obj)

            if cfg["is_drum"]:
                part.insert(0.0, clef.PercussionClef())
            elif cfg["clef"] == "bass":
                part.insert(0.0, clef.BassClef())
            else:
                part.insert(0.0, clef.TrebleClef())

            if not cfg["is_drum"]:
                part.insert(0.0, key.Key(m21_key.tonic, m21_key.mode))
            part.insert(0.0, meter.TimeSignature(ts_str))

            if not first_part_inserted:
                part.insert(0.0, tempo.MetronomeMark(number=round(bpm, 2)))
                if chords and not cfg["is_drum"]:
                    for ch in chords:
                        off_ql = (ch.measure - 1) * bar_beats
                        try:
                            part.insert(off_ql, harmony.ChordSymbol(ch.symbol))
                        except Exception:
                            pass
                first_part_inserted = True

            _populate_voice_part(
                part,
                stem_notes,
                bpm=bpm,
                grid_ql=grid_ql,
                bar_beats=bar_beats,
                transpose_semitones=transpose_semitones,
                prefer_flats=prefer_flats,
                is_drum=bool(cfg["is_drum"]),
                monophonic=stem_name in ("bass", "vocals"),
            )
            part.makeMeasures(inPlace=True)
            part.makeRests(fillGaps=True, inPlace=True)
            score.insert(0.0, part)

    # Export to MusicXML string via music21's exporter
    exporter = music21.musicxml.m21ToXml.GeneralObjectExporter(score)
    xml_bytes = exporter.parse()
    xml_str = xml_bytes.decode("utf-8")

    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(xml_str, encoding="utf-8")

    return xml_str, chords, key_display
