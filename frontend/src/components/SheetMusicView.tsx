import React from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { Loader2, ZoomIn, ZoomOut, Music, Sparkles } from 'lucide-react';
import type { StemInfo } from '../types';

interface SheetMusicViewProps {
  musicXml: string | null;
  isLoading: boolean;
  stems: StemInfo[];
  selectedStems: string[]; // empty = Full Score
  quantizeGrid: '1/4' | '1/8' | '1/16' | '1/32';
  includeChords: boolean;
  bpm: number;
  currentTime: number;
  isPlaying: boolean;
  onChangeSelectedStems: (stems: string[]) => void;
  onChangeQuantize: (grid: '1/4' | '1/8' | '1/16' | '1/32') => void;
  onToggleChords: () => void;
}

export const SheetMusicView: React.FC<SheetMusicViewProps> = React.memo(({
  musicXml,
  isLoading,
  stems,
  selectedStems,
  quantizeGrid,
  includeChords,
  bpm,
  currentTime,
  isPlaying,
  onChangeSelectedStems,
  onChangeQuantize,
  onToggleChords,
}) => {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const osmdRef = React.useRef<OpenSheetMusicDisplay | null>(null);
  const renderQueueRef = React.useRef<Promise<void>>(Promise.resolve());
  const lastStepRef = React.useRef<number>(-1);
  const [zoom, setZoom] = React.useState(0.95);
  const [renderError, setRenderError] = React.useState<string | null>(null);

  const activeStemsWithNotes = React.useMemo(
    () => stems.filter((s) => s.note_count > 0),
    [stems]
  );

  // Render MusicXML with OpenSheetMusicDisplay (serialized queue prevents concurrent load/render races)
  React.useEffect(() => {
    if (!containerRef.current || !musicXml) return;
    let cancelled = false;
    setRenderError(null);

    renderQueueRef.current = renderQueueRef.current.then(async () => {
      if (cancelled || !containerRef.current) return;
      try {
        if (!osmdRef.current) {
          osmdRef.current = new OpenSheetMusicDisplay(containerRef.current, {
            autoResize: true,
            backend: 'svg',
            drawTitle: true,
            drawComposer: true,
            drawCredits: false,
            drawPartNames: true,
            drawMeasureNumbers: true,
            drawTimeSignatures: true,
            followCursor: true,
            cursorsOptions: [
              {
                type: 0,
                color: '#06B6D4',
                alpha: 0.42,
                follow: true,
              },
            ],
          });
        }
        const osmd = osmdRef.current;
        if (!osmd) return;
        await osmd.load(musicXml);
        if (cancelled) return;
        osmd.Zoom = zoom;
        osmd.render();
        lastStepRef.current = -1;
        if (osmd.cursor) {
          osmd.cursor.show();
          osmd.cursor.reset();
        }
      } catch (err) {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : 'Unable to render MusicXML');
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [musicXml, zoom]);

  // Synchronize OSMD cursor smoothly with audio currentTime (only on 16th-note step crossings!)
  React.useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !osmd.cursor || !osmd.Sheet) return;
    const cursor = osmd.cursor;
    if (!cursor.iterator) return;

    const beatSec = 60 / Math.max(30, bpm);
    const step16 = Math.floor(currentTime / (beatSec * 0.25));
    if (step16 === lastStepRef.current && currentTime > 0.05) return;
    lastStepRef.current = step16;

    // OSMD RealValue is in whole notes (1 whole note = 4 quarter beats)
    const targetWholeNotes = currentTime / (beatSec * 4);

    try {
      const curVal = cursor.iterator.currentTimeStamp?.RealValue ?? 0;
      if (targetWholeNotes < curVal - 0.02 || currentTime <= 0.05) {
        cursor.reset();
      }
      let guard = 0;
      while (
        !cursor.iterator.EndReached &&
        (cursor.iterator.currentTimeStamp?.RealValue ?? 0) < targetWholeNotes - 0.01 &&
        guard < 120
      ) {
        cursor.next();
        guard++;
      }
      if (isPlaying) {
        cursor.show();
      }
    } catch {
      // ignore cursor boundary edge cases
    }
  }, [currentTime, bpm, isPlaying]);

  return (
    <div className="flex flex-col gap-3">
      {/* Compact Score Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#0E121D]/85 px-3 py-2">
        {/* Part filter pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onChangeSelectedStems([])}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
              selectedStems.length === 0
                ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/50'
                : 'bg-slate-800/70 text-slate-400 hover:text-white'
            }`}
          >
            Full Score
          </button>
          {activeStemsWithNotes.map((s) => {
            const active = selectedStems.length === 1 && selectedStems[0] === s.name;
            return (
              <button
                key={s.name}
                type="button"
                onClick={() => onChangeSelectedStems(active ? [] : [s.name])}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'bg-slate-700 text-white ring-1 ring-slate-500'
                    : 'bg-slate-800/60 text-slate-400 hover:text-slate-100'
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
                {s.label}
              </button>
            );
          })}
        </div>

        {/* Engraving Controls: Quantize, Chords, Zoom */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-[#080A10] px-2 py-1 text-[11px] text-slate-400">
            <span>Grid</span>
            <select
              aria-label="Quantization grid"
              value={quantizeGrid}
              onChange={(e) =>
                onChangeQuantize(e.target.value as '1/4' | '1/8' | '1/16' | '1/32')
              }
              className="bg-transparent font-mono-num font-semibold text-slate-200 outline-none cursor-pointer"
            >
              <option value="1/4" className="bg-slate-900">1/4</option>
              <option value="1/8" className="bg-slate-900">1/8</option>
              <option value="1/16" className="bg-slate-900">1/16</option>
              <option value="1/32" className="bg-slate-900">1/32</option>
            </select>
          </div>

          <button
            type="button"
            onClick={onToggleChords}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
              includeChords
                ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/40'
                : 'bg-slate-800/70 text-slate-400 hover:text-white'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            Chords
          </button>

          <div className="flex items-center gap-1 rounded-lg bg-[#080A10] p-0.5">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.1).toFixed(2)))}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="w-10 text-center font-mono-num text-[11px] text-slate-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => setZoom((z) => Math.min(1.4, +(z + 0.1).toFixed(2)))}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Publication-Grade Floating Warm-White Sheet Music Paper */}
      <div className="score-paper relative min-h-[520px] rounded-2xl p-6 sm:p-8">
        {isLoading && (
          <div className="absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-[#FAFAF8]/80 backdrop-blur-xs">
            <div className="flex items-center gap-2.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-lg">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              Engraving crisp sheet music...
            </div>
          </div>
        )}

        {renderError ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center text-center text-slate-600">
            <Music className="h-10 w-10 text-slate-400" />
            <p className="mt-3 text-sm font-semibold">Sheet Music Engraving Issue</p>
            <p className="mt-1 text-xs text-slate-500">{renderError}</p>
          </div>
        ) : (
          <div ref={containerRef} className="w-full overflow-x-auto" />
        )}
      </div>
    </div>
  );
});
