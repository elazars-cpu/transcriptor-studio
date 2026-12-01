from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field


StemName = Literal["vocals", "piano", "guitar", "bass", "drums", "other"]


STEM_CATALOG: Dict[str, dict] = {
    "vocals": {
        "label": "Vocals",
        "color": "#F43F5E",
        "midi_program": 52,  # Choir Aahs / Voice
        "is_drum": False,
        "pitch_min": 45,
        "pitch_max": 88,
        "clef": "treble",
    },
    "piano": {
        "label": "Piano",
        "color": "#6366F1",
        "midi_program": 0,  # Acoustic Grand Piano
        "is_drum": False,
        "pitch_min": 21,
        "pitch_max": 108,
        "clef": "grand",
    },
    "guitar": {
        "label": "Guitar",
        "color": "#F59E0B",
        "midi_program": 25,  # Acoustic Guitar (steel)
        "is_drum": False,
        "pitch_min": 40,
        "pitch_max": 86,
        "clef": "treble",
    },
    "bass": {
        "label": "Bass",
        "color": "#10B981",
        "midi_program": 33,  # Electric Bass (finger)
        "is_drum": False,
        "pitch_min": 28,
        "pitch_max": 62,
        "clef": "bass",
    },
    "drums": {
        "label": "Drums",
        "color": "#06B6D4",
        "midi_program": 0,
        "is_drum": True,
        "pitch_min": 35,
        "pitch_max": 81,
        "clef": "percussion",
    },
    "other": {
        "label": "Strings / Other",
        "color": "#A855F7",
        "midi_program": 48,  # String Ensemble 1
        "is_drum": False,
        "pitch_min": 36,
        "pitch_max": 96,
        "clef": "treble",
    },
}


class NoteEvent(BaseModel):
    id: str
    stem: str
    pitch: int = Field(..., ge=0, le=127)
    start: float = Field(..., ge=0.0)
    end: float = Field(..., gt=0.0)
    velocity: int = Field(default=90, ge=1, le=127)
    pitch_bend: float = 0.0  # semitones offset estimate


class ChordEvent(BaseModel):
    time: float
    measure: int
    symbol: str


class SampleMapping(BaseModel):
    midi_note: int
    note_name: str
    url: str
    rms: float


class StemInfo(BaseModel):
    name: str
    label: str
    color: str
    midi_program: int
    is_drum: bool = False
    has_audio: bool = True
    rms_db: float = -60.0
    note_count: int = 0
    audio_url: Optional[str] = None
    waveform_peaks: List[float] = Field(default_factory=list)
    sampler_map: List[SampleMapping] = Field(default_factory=list)
    sfz_url: Optional[str] = None


class ProjectMetadata(BaseModel):
    id: str
    title: str
    filename: str
    created_at: str
    status: Literal["queued", "processing", "ready", "error"] = "queued"
    progress: float = 0.0
    stage: str = "Initializing..."
    error: Optional[str] = None
    duration: float = 0.0
    bpm: float = 120.0
    key: str = "C"
    mode: str = "major"
    time_signature: str = "4/4"
    quantize_grid: Literal["1/4", "1/8", "1/16", "1/32"] = "1/16"
    transpose_semitones: int = 0
    include_chords: bool = True
    separation_engine: str = "demucs-htdemucs_6s"
    stems: List[StemInfo] = Field(default_factory=list)
    chords: List[ChordEvent] = Field(default_factory=list)


class ProjectDetail(ProjectMetadata):
    notes: Dict[str, List[NoteEvent]] = Field(default_factory=dict)


class NotesUpdateRequest(BaseModel):
    stem: str
    notes: List[NoteEvent]


class ScoreSettingsRequest(BaseModel):
    title: Optional[str] = None
    bpm: Optional[float] = Field(default=None, ge=30.0, le=260.0)
    time_signature: Optional[str] = None
    quantize_grid: Optional[Literal["1/4", "1/8", "1/16", "1/32"]] = None
    transpose_semitones: Optional[int] = Field(default=None, ge=-12, le=12)
    include_chords: Optional[bool] = None


class ProcessAudioRequest(BaseModel):
    stem: str = "mix"
    tempo_ratio: float = Field(default=1.0, ge=0.25, le=2.0)
    transpose_semitones: int = Field(default=0, ge=-12, le=12)
