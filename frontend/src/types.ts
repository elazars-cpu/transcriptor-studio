export type StemSoundMode = 'original' | 'autosample' | 'studio' | 'blend';

export interface NoteEvent {
  id: string;
  stem: string;
  pitch: number;
  start: number;
  end: number;
  velocity: number;
  pitch_bend: number;
}

export interface ChordEvent {
  time: number;
  measure: number;
  symbol: string;
}

export interface SampleMapping {
  midi_note: number;
  note_name: string;
  url: string;
  rms: number;
}

export interface StemInfo {
  name: string;
  label: string;
  color: string;
  midi_program: number;
  is_drum: boolean;
  has_audio: boolean;
  rms_db: number;
  note_count: number;
  audio_url: string | null;
  waveform_peaks: number[];
  sampler_map: SampleMapping[];
  sfz_url: string | null;
}

export interface ProjectMetadata {
  id: string;
  title: string;
  filename: string;
  created_at: string;
  status: 'queued' | 'processing' | 'ready' | 'error';
  progress: number;
  stage: string;
  error: string | null;
  duration: number;
  bpm: number;
  key: string;
  mode: string;
  time_signature: string;
  quantize_grid: '1/4' | '1/8' | '1/16' | '1/32';
  transpose_semitones: number;
  include_chords: boolean;
  separation_engine: string;
  stems: StemInfo[];
  chords: ChordEvent[];
}

export interface ProjectDetail extends ProjectMetadata {
  notes: Record<string, NoteEvent[]>;
}

export interface TrackMixerState {
  volume: number; // 0..1.2
  muted: boolean;
  solo: boolean;
  mode: StemSoundMode;
  blend: number; // 0 = 100% original stem, 1 = 100% auto-sampler/MIDI
}

export type WorkspaceTab = 'sheet' | 'pianoroll' | 'chords';

export interface LoopRegion {
  enabled: boolean;
  start: number;
  end: number;
}

export const KEY_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

export function getTransposedKeyLabel(key: string, mode: string, semitones: number): string {
  const flatToSharp: Record<string, string> = {
    Db: 'C#',
    'D-': 'C#',
    'E-': 'Eb',
    Gb: 'F#',
    'G-': 'F#',
    'A-': 'Ab',
    'B-': 'Bb',
  };
  const norm = flatToSharp[key] || key;
  const idx = KEY_NAMES.indexOf(norm as (typeof KEY_NAMES)[number]);
  if (idx === -1) return `${key} ${mode}`;
  const shifted = KEY_NAMES[((idx + semitones) % 12 + 12) % 12];
  return `${shifted} ${mode === 'minor' ? 'Minor' : 'Major'}`;
}

export function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const totalTenths = Math.floor(clamped * 10 + 1e-6);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function midiToPitchName(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const oct = Math.floor(midi / 12) - 1;
  return `${names[((midi % 12) + 12) % 12]}${oct}`;
}
