import React from 'react';
import { Plus, Trash2, Save, ArrowUp, ArrowDown, Sparkles } from 'lucide-react';
import { midiToPitchName, NoteEvent, StemInfo } from '../types';

interface PianoRollEditorProps {
  stems: StemInfo[];
  activeStem: string;
  notes: NoteEvent[];
  duration: number;
  bpm: number;
  currentTime: number;
  transpose: number;
  isSaving: boolean;
  onSelectStem: (stem: string) => void;
  onChangeNotes: (stem: string, notes: NoteEvent[]) => void;
  onSaveNotes: (stem: string, notes: NoteEvent[]) => void;
  onPreviewNote: (stem: string, pitch: number, velocity?: number) => void;
  onSeek: (timeSec: number) => void;
}

const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);
const ROW_H = 18;
const PX_PER_SEC = 95;
const MIN_PITCH = 36; // C2
const MAX_PITCH = 88; // E6

export const PianoRollEditor: React.FC<PianoRollEditorProps> = ({
  stems,
  activeStem,
  notes,
  duration,
  bpm,
  currentTime,
  transpose,
  isSaving,
  onSelectStem,
  onChangeNotes,
  onSaveNotes,
  onPreviewNote,
  onSeek,
}) => {
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [dirty, setDirty] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);

  // Auto-scroll vertically to the active stem's median pitch so Bass opens centered on bass notes!
  React.useEffect(() => {
    if (!scrollRef.current || notes.length === 0) return;
    const avgPitch = notes.reduce((acc, n) => acc + n.pitch, 0) / notes.length;
    const centerY = (MAX_PITCH - avgPitch) * ROW_H;
    scrollRef.current.scrollTop = Math.max(0, centerY - 220);
  }, [activeStem]);

  const stemInfo = stems.find((s) => s.name === activeStem) || stems[0];
  const color = stemInfo?.color || '#6366F1';
  const pitches = React.useMemo(() => {
    const arr: number[] = [];
    for (let p = MAX_PITCH; p >= MIN_PITCH; p--) arr.push(p);
    return arr;
  }, []);

  const totalWidth = Math.max(760, Math.ceil((duration + 1) * PX_PER_SEC));
  const totalHeight = pitches.length * ROW_H;
  const beatSec = 60 / Math.max(30, bpm);
  const totalBeats = Math.ceil(duration / beatSec) + 2;

  const selectedNote = notes.find((n) => n.id === selectedId) || null;

  const updateSelected = (patch: Partial<NoteEvent>) => {
    if (!selectedId) return;
    const next = notes.map((n) => (n.id === selectedId ? { ...n, ...patch } : n));
    onChangeNotes(activeStem, next);
    setDirty(true);
    if (patch.pitch !== undefined) {
      onPreviewNote(activeStem, patch.pitch, selectedNote?.velocity || 95);
    }
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    const next = notes.filter((n) => n.id !== selectedId);
    onChangeNotes(activeStem, next);
    setSelectedId(null);
    setDirty(true);
  };

  const handleGridDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const timeSec = Math.max(0, x / PX_PER_SEC);
    // Snap to 1/8th beat
    const gridSec = beatSec / 2;
    const snappedStart = Math.round(timeSec / gridSec) * gridSec;
    const rowIdx = Math.floor(y / ROW_H);
    const pitch = MAX_PITCH - rowIdx;
    if (pitch < MIN_PITCH || pitch > MAX_PITCH) return;

    const newNote: NoteEvent = {
      id: `${activeStem}-${Math.random().toString(36).slice(2, 9)}`,
      stem: activeStem,
      pitch,
      start: +snappedStart.toFixed(4),
      end: +(snappedStart + beatSec * 0.5).toFixed(4),
      velocity: 92,
      pitch_bend: 0,
    };
    const next = [...notes, newNote].sort((a, b) => a.start - b.start);
    onChangeNotes(activeStem, next);
    setSelectedId(newNote.id);
    setDirty(true);
    onPreviewNote(activeStem, pitch, 92);
  };

  const handleSave = () => {
    onSaveNotes(activeStem, notes);
    setDirty(false);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Editor Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#0E121D]/90 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {stems.map((s) => (
            <button
              key={s.name}
              type="button"
              onClick={() => {
                onSelectStem(s.name);
                setSelectedId(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                activeStem === s.name
                  ? 'bg-slate-700 text-white ring-1 ring-slate-500'
                  : 'bg-slate-800/60 text-slate-400 hover:text-white'
              }`}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
              {s.label}
              <span className="font-mono-num text-[10px] opacity-70">{s.note_count}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {selectedNote && (
            <div className="flex items-center gap-1 rounded-lg border border-slate-700/80 bg-[#080A10] px-2 py-1 text-xs">
              <span className="font-mono-num font-semibold text-indigo-300">
                {midiToPitchName(selectedNote.pitch)}
              </span>
              <button
                type="button"
                title="Pitch up 1 semitone"
                onClick={() => updateSelected({ pitch: Math.min(MAX_PITCH, selectedNote.pitch + 1) })}
                className="rounded p-1 text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                <ArrowUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="Pitch down 1 semitone"
                onClick={() => updateSelected({ pitch: Math.max(MIN_PITCH, selectedNote.pitch - 1) })}
                className="rounded p-1 text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                <ArrowDown className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="Delete note"
                onClick={deleteSelected}
                className="rounded p-1 text-rose-400 hover:bg-rose-500/20 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          )}

          <span className="hidden items-center gap-1 text-[11px] text-slate-400 xl:inline-flex">
            <Plus className="h-3 w-3 text-indigo-400" />
            Double-click grid to add note
          </span>

          <button
            type="button"
            disabled={!dirty || isSaving}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-3 py-1.5 text-xs font-semibold text-white shadow transition hover:brightness-110 disabled:opacity-40 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving ? 'Updating Score...' : 'Save & Re-Engrave'}
          </button>
        </div>
      </div>

      {/* Interactive Piano Roll Canvas */}
      <div className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0B0E17] shadow-2xl">
        {transpose !== 0 && !stemInfo?.is_drum && (
          <div className="flex items-center gap-1.5 border-b border-indigo-500/20 bg-indigo-500/10 px-3 py-1 text-[11px] text-indigo-200">
            <Sparkles className="h-3 w-3" />
            Live playback &amp; exports are transposed by {transpose > 0 ? `+${transpose}` : transpose} semitones
          </div>
        )}

        <div ref={scrollRef} className="flex max-h-[540px] overflow-auto">
          {/* Left Piano Keyboard */}
          <div className="sticky left-0 z-20 w-14 shrink-0 border-r border-slate-800 bg-[#0D101B]">
            {pitches.map((p) => {
              const isBlack = BLACK_KEYS.has(p % 12);
              const isC = p % 12 === 0;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => onPreviewNote(activeStem, p, 95)}
                  style={{ height: ROW_H }}
                  className={`flex w-full items-center justify-end border-b border-slate-800/60 pr-1.5 font-mono-num text-[9px] transition cursor-pointer ${
                    isBlack
                      ? 'bg-slate-900 text-slate-500 hover:bg-indigo-950'
                      : 'bg-slate-200/90 text-slate-800 hover:bg-indigo-200'
                  }`}
                >
                  {isC ? midiToPitchName(p) : ''}
                </button>
              );
            })}
          </div>

          {/* Note Grid */}
          <div
            onDoubleClick={handleGridDoubleClick}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                const rect = e.currentTarget.getBoundingClientRect();
                onSeek((e.clientX - rect.left) / PX_PER_SEC);
                setSelectedId(null);
              }
            }}
            style={{ width: totalWidth, height: totalHeight }}
            className="relative shrink-0 select-none"
          >
            {/* Horizontal Pitch Lanes */}
            {pitches.map((p, idx) => (
              <div
                key={p}
                style={{ top: idx * ROW_H, height: ROW_H }}
                className={`pointer-events-none absolute inset-x-0 border-b border-slate-800/40 ${
                  BLACK_KEYS.has(p % 12) ? 'bg-[#090B12]' : 'bg-[#0E121E]/75'
                }`}
              />
            ))}

            {/* Vertical Beat & Bar Lines */}
            {Array.from({ length: totalBeats }, (_, b) => {
              const x = b * beatSec * PX_PER_SEC;
              const isBar = b % 4 === 0;
              return (
                <div
                  key={b}
                  style={{ left: x }}
                  className={`pointer-events-none absolute top-0 bottom-0 border-l ${
                    isBar ? 'border-slate-700/80' : 'border-slate-800/40'
                  }`}
                >
                  {isBar && (
                    <span className="ml-1 font-mono-num text-[9px] text-slate-500">
                      {b / 4 + 1}
                    </span>
                  )}
                </div>
              );
            })}

            {/* Transcribed MIDI Note Rectangles */}
            {notes.map((n) => {
              if (n.pitch < MIN_PITCH || n.pitch > MAX_PITCH) return null;
              const top = (MAX_PITCH - n.pitch) * ROW_H + 1;
              const left = n.start * PX_PER_SEC;
              const width = Math.max(8, (n.end - n.start) * PX_PER_SEC);
              const isSel = n.id === selectedId;
              const velOpacity = 0.55 + (n.velocity / 127) * 0.45;
              return (
                <div
                  key={n.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId(n.id);
                    onPreviewNote(activeStem, n.pitch, n.velocity);
                  }}
                  title={`${midiToPitchName(n.pitch)} | vel ${n.velocity} | ${n.start.toFixed(2)}s`}
                  style={{
                    top,
                    left,
                    width,
                    height: ROW_H - 2,
                    backgroundColor: color,
                    opacity: velOpacity,
                  }}
                  className={`absolute flex cursor-pointer items-center overflow-hidden rounded-[4px] px-1 text-[9px] font-semibold text-white transition-transform ${
                    isSel
                      ? 'z-10 ring-2 ring-white shadow-[0_0_12px_rgba(255,255,255,0.65)]'
                      : 'hover:brightness-115'
                  }`}
                >
                  {width > 24 && <span className="truncate">{midiToPitchName(n.pitch)}</span>}
                </div>
              );
            })}

            {/* Live Cyan Playhead */}
            <div
              style={{ left: currentTime * PX_PER_SEC }}
              className="pointer-events-none absolute top-0 bottom-0 z-10 w-[2px] bg-cyan-300 shadow-[0_0_12px_rgba(34,211,238,0.9)]"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
