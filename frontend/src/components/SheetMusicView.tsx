import React from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import {
  Loader2,
  ZoomIn,
  ZoomOut,
  Music,
  Sparkles,
  Crosshair,
  Unlock,
  Wand2,
} from 'lucide-react';
import type { StemInfo } from '../types';

interface CursorAnchor {
  measureIdx: number;
  timeSec: number;
  x: number;
  top: number;
  height: number;
}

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
  isCleaning?: boolean;
  getPlaybackTime: () => number;
  onSeek: (timeSec: number) => void;
  onCleanOvertones?: () => void;
  onChangeSelectedStems: (stems: string[]) => void;
  onChangeQuantize: (grid: '1/4' | '1/8' | '1/16' | '1/32') => void;
  onToggleChords: () => void;
}

function interpolatePlayhead(anchors: CursorAnchor[], timeSec: number): CursorAnchor | null {
  if (anchors.length === 0) return null;
  if (timeSec <= anchors[0].timeSec) return anchors[0];
  const last = anchors[anchors.length - 1];
  if (timeSec >= last.timeSec) return last;

  // Binary search for largest index with anchors[lo].timeSec <= timeSec
  let lo = 0;
  let hi = anchors.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid].timeSec <= timeSec) lo = mid;
    else hi = mid;
  }

  const a = anchors[lo];
  const b = anchors[hi];
  const dt = b.timeSec - a.timeSec;
  if (dt <= 0.0005) return a;

  // Within the same measure, smoothly interpolate X across every single note, rest, and barline!
  if (a.measureIdx === b.measureIdx) {
    const frac = Math.max(0, Math.min(1, (timeSec - a.timeSec) / dt));
    return {
      measureIdx: a.measureIdx,
      timeSec,
      x: a.x + (b.x - a.x) * frac,
      top: a.top,
      height: a.height,
    };
  }

  // Exact barline transition into the next measure
  return timeSec >= b.timeSec - 0.005 ? b : a;
}

export const SheetMusicView: React.FC<SheetMusicViewProps> = React.memo(
  ({
    musicXml,
    isLoading,
    stems,
    selectedStems,
    quantizeGrid,
    includeChords,
    bpm,
    currentTime,
    isPlaying,
    isCleaning,
    getPlaybackTime,
    onSeek,
    onCleanOvertones,
    onChangeSelectedStems,
    onChangeQuantize,
    onToggleChords,
  }) => {
    const paperRef = React.useRef<HTMLDivElement | null>(null);
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const playheadRef = React.useRef<HTMLDivElement | null>(null);
    const osmdRef = React.useRef<OpenSheetMusicDisplay | null>(null);
    const renderQueueRef = React.useRef<Promise<void>>(Promise.resolve());
    const anchorsRef = React.useRef<CursorAnchor[]>([]);
    const lastFollowedRowTopRef = React.useRef<number>(-9999);
    const userScrollPausedUntilRef = React.useRef<number>(0);
    const getPlaybackTimeRef = React.useRef(getPlaybackTime);
    getPlaybackTimeRef.current = getPlaybackTime;
    const bpmRef = React.useRef(bpm);
    bpmRef.current = bpm;
    const autoFollowRef = React.useRef(true);

    const [zoom, setZoom] = React.useState(0.95);
    const [autoFollow, setAutoFollow] = React.useState(true); // Smooth line-by-line follow ON by default, yields immediately to manual scroll!
    autoFollowRef.current = autoFollow;
    const [renderError, setRenderError] = React.useState<string | null>(null);
    const [hasAnchors, setHasAnchors] = React.useState(false);

    const activeStemsWithNotes = React.useMemo(
      () => stems.filter((s) => s.note_count > 0),
      [stems]
    );

    // Detect manual user scroll on the parent scroll container so Auto-Follow NEVER fights the user!
    React.useEffect(() => {
      const pauseAutoFollowBriefly = () => {
        userScrollPausedUntilRef.current = performance.now() + 4500;
      };
      window.addEventListener('wheel', pauseAutoFollowBriefly, { passive: true });
      window.addEventListener('touchmove', pauseAutoFollowBriefly, { passive: true });
      return () => {
        window.removeEventListener('wheel', pauseAutoFollowBriefly);
        window.removeEventListener('touchmove', pauseAutoFollowBriefly);
      };
    }, []);

    // Build exact note-by-note & measure-by-measure pixel timeline directly from OSMD GraphicSheet
    // (Uses OSMD's exact internal pixel scale `10 * pos * zoom`, zero dependence on cursor <img>!)
    const buildCursorAnchors = React.useCallback(
      (osmd: OpenSheetMusicDisplay) => {
        const measureList = osmd.GraphicSheet?.MeasureList;
        if (!measureList || measureList.length === 0) {
          anchorsRef.current = [];
          setHasAnchors(false);
          return;
        }

        const unitPx = 10 * (osmd.Zoom || 1);
        const beatSec = 60 / Math.max(30, bpmRef.current);
        const anchors: CursorAnchor[] = [];
        let cumBeats = 0;

        for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
          const rowMeasures = (measureList[mIdx] || []).filter(Boolean);
          if (rowMeasures.length === 0) continue;

          const firstStaff = rowMeasures[0];
          const sys = firstStaff.ParentMusicSystem;
          if (!sys || !sys.StaffLines || sys.StaffLines.length === 0) continue;

          // Exact vertical span across all staves in this system (matches OSMD's Cursor.update math)
          const sysY = sys.PositionAndShape.AbsolutePosition.y;
          const firstLine = sys.StaffLines[0];
          const lastLine = sys.StaffLines[sys.StaffLines.length - 1];
          const top = (sysY + firstLine.PositionAndShape.RelativePosition.y) * unitPx;
          const bottom =
            (sysY + lastLine.PositionAndShape.RelativePosition.y + lastLine.StaffHeight) * unitPx;
          const height = Math.max(44, bottom - top);

          const mPos = firstStaff.PositionAndShape;
          const instrWidth = (firstStaff as unknown as { beginInstructionsWidth?: number }).beginInstructionsWidth || 0;
          const mLeft = (mPos.AbsolutePosition.x + instrWidth) * unitPx;
          const mRight = (mPos.AbsolutePosition.x + mPos.Size.width) * unitPx;

          const sourceDurReal = firstStaff.parentSourceMeasure?.Duration?.RealValue;
          const measureBeats = sourceDurReal && sourceDurReal > 0 ? sourceDurReal * 4 : 4.0;
          const mStartSec = cumBeats * beatSec;
          const mEndSec = (cumBeats + measureBeats) * beatSec;

          // Gather every single note/rest entry across all staves in this measure
          const entryByBeat = new Map<number, number>();
          for (const gm of rowMeasures) {
            const entries = gm.staffEntries || [];
            for (const se of entries) {
              const relReal = se.relInMeasureTimestamp?.RealValue;
              if (relReal === undefined || relReal === null) continue;
              const relBeat = Math.round(relReal * 4 * 1000) / 1000;
              const rawX = (se.PositionAndShape?.AbsolutePosition?.x ?? 0) * unitPx;
              if (rawX > 0) {
                const clampedX = Math.max(mLeft, Math.min(mRight, rawX));
                const existing = entryByBeat.get(relBeat);
                if (existing === undefined || clampedX < existing) {
                  entryByBeat.set(relBeat, clampedX);
                }
              }
            }
          }

          const sortedEntries = Array.from(entryByBeat.entries()).sort((a, b) => a[0] - b[0]);

          // Ensure anchor at exact measure start (beat 0)
          const startX =
            sortedEntries.length > 0 && sortedEntries[0][0] <= 0.02 ? sortedEntries[0][1] : mLeft;
          let lastX = startX;
          anchors.push({
            measureIdx: mIdx,
            timeSec: mStartSec,
            x: startX,
            top,
            height,
          });

          // Add every interior note/rest anchor in strictly increasing X & time
          for (const [relBeat, rawNoteX] of sortedEntries) {
            if (relBeat <= 0.02 || relBeat >= measureBeats - 0.01) continue;
            const noteX = Math.max(lastX, rawNoteX);
            lastX = noteX;
            anchors.push({
              measureIdx: mIdx,
              timeSec: mStartSec + relBeat * beatSec,
              x: noteX,
              top,
              height,
            });
          }

          // Anchor right up to the end barline of this measure for continuous smooth glide!
          anchors.push({
            measureIdx: mIdx,
            timeSec: Math.max(mStartSec + 0.01, mEndSec - 0.001),
            x: Math.max(lastX, mRight),
            top,
            height,
          });

          cumBeats += measureBeats;
        }

        // Keep OSMD's built-in cursor hidden permanently
        try {
          osmd.cursor?.hide();
        } catch {
          // ignore
        }

        anchorsRef.current = anchors;
        setHasAnchors(anchors.length > 0);
        lastFollowedRowTopRef.current = -9999;

        // Immediately position the glowing Playhead Liner at the current playback time
        if (anchors.length > 0 && playheadRef.current) {
          const pos = interpolatePlayhead(anchors, getPlaybackTimeRef.current());
          if (pos) {
            playheadRef.current.style.opacity = '1';
            playheadRef.current.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.top.toFixed(1)}px, 0)`;
            playheadRef.current.style.height = `${pos.height.toFixed(1)}px`;
          }
        }
      },
      []
    );

    // Render MusicXML with OSMD (followCursor is strictly FALSE so OSMD never jumps the page!)
    React.useEffect(() => {
      if (!containerRef.current || !musicXml) return;
      let cancelled = false;
      setRenderError(null);

      renderQueueRef.current = renderQueueRef.current.then(async () => {
        if (cancelled || !containerRef.current) return;
        try {
          if (!osmdRef.current) {
            osmdRef.current = new OpenSheetMusicDisplay(containerRef.current, {
              autoResize: false,
              backend: 'svg',
              drawTitle: true,
              drawComposer: true,
              drawCredits: false,
              drawPartNames: true,
              drawMeasureNumbers: true,
              drawTimeSignatures: true,
              followCursor: false,
              cursorsOptions: [
                {
                  type: 0,
                  color: '#06B6D4',
                  alpha: 0.4,
                  follow: false,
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
          // Let SVG layout flush cleanly before measuring exact note coordinates
          requestAnimationFrame(() => {
            if (!cancelled) buildCursorAnchors(osmd);
          });
        } catch (err) {
          if (!cancelled) {
            setRenderError(err instanceof Error ? err.message : 'Unable to render MusicXML');
          }
        }
      });

      return () => {
        cancelled = true;
      };
    }, [musicXml, zoom, buildCursorAnchors]);

    // Smoothly scroll either the desktop <main> pane OR window (for split-screen / narrow viewports)
    const smoothScrollToRow = React.useCallback((posTop: number, force = false) => {
      const container = containerRef.current;
      if (!container) return;
      const scrollParent = paperRef.current?.closest('main') as HTMLElement | null;
      const isMainScrollable =
        scrollParent !== null && scrollParent.scrollHeight > scrollParent.clientHeight + 24;

      if (isMainScrollable && scrollParent) {
        const parentRect = scrollParent.getBoundingClientRect();
        const contRect = container.getBoundingClientRect();
        const lineViewportY = contRect.top + posTop - parentRect.top;
        if (force || lineViewportY < 70 || lineViewportY > parentRect.height - 210) {
          const target = scrollParent.scrollTop + lineViewportY - Math.round(parentRect.height * 0.28);
          scrollParent.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
        }
      } else {
        const contRect = container.getBoundingClientRect();
        const lineViewportY = contRect.top + posTop;
        const vh = window.innerHeight;
        if (force || lineViewportY < 90 || lineViewportY > vh - 210) {
          const target = window.scrollY + lineViewportY - Math.round(vh * 0.28);
          window.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
        }
      }
    }, []);

    // Position the smooth glowing vertical Playhead Liner directly via GPU transform (60fps, 0 React re-renders!)
    const positionPlayhead = React.useCallback(
      (timeSec: number, allowGentleFollow: boolean) => {
        const el = playheadRef.current;
        const anchors = anchorsRef.current;
        if (!el || anchors.length === 0) return;

        const pos = interpolatePlayhead(anchors, timeSec);
        if (!pos) return;

        el.style.opacity = '1';
        el.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.top.toFixed(1)}px, 0)`;
        el.style.height = `${pos.height.toFixed(1)}px`;

        // Smooth line-change follow (only ONCE when crossing onto a new staff system line, and pauses whenever user scrolls manually!)
        if (
          allowGentleFollow &&
          autoFollowRef.current &&
          performance.now() > userScrollPausedUntilRef.current &&
          Math.abs(pos.top - lastFollowedRowTopRef.current) > 25
        ) {
          lastFollowedRowTopRef.current = pos.top;
          smoothScrollToRow(pos.top, false);
        }
      },
      [smoothScrollToRow]
    );

    // Uninterrupted 60fps playhead animation loop while playing (never restarts on currentTime ticks!)
    React.useEffect(() => {
      if (!isPlaying) return;
      let raf = 0;
      const loop = () => {
        positionPlayhead(getPlaybackTimeRef.current(), true);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
      return () => cancelAnimationFrame(raf);
    }, [isPlaying, hasAnchors, positionPlayhead]);

    // Update playhead position when seeking/scrubbing while paused
    React.useEffect(() => {
      if (!isPlaying) {
        positionPlayhead(currentTime, false);
      }
    }, [isPlaying, currentTime, hasAnchors, positionPlayhead]);

    // Click anywhere on the sheet music to jump the audio & playhead to that exact note/beat!
    const handlePaperClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      const anchors = anchorsRef.current;
      if (!container || anchors.length === 0) return;

      const rect = container.getBoundingClientRect();
      const clickX = e.clientX - rect.left;
      const clickY = e.clientY - rect.top;

      // Find nearest anchor prioritizing the staff system row the user clicked on
      let best: CursorAnchor | null = null;
      let bestDist = Infinity;
      for (const a of anchors) {
        const withinRow = clickY >= a.top - 24 && clickY <= a.top + a.height + 24;
        const dy = withinRow ? 0 : Math.abs(clickY - (a.top + a.height * 0.5)) * 6;
        const dx = Math.abs(clickX - a.x);
        const dist = dx + dy;
        if (dist < bestDist) {
          bestDist = dist;
          best = a;
        }
      }

      if (best && bestDist < 260) {
        onSeek(best.timeSec);
        positionPlayhead(best.timeSec, false);
      }
    };

    // One-click jump to center the active playhead line
    const handleCenterOnPlayhead = () => {
      const pos = interpolatePlayhead(anchorsRef.current, getPlaybackTimeRef.current());
      if (!pos) return;
      userScrollPausedUntilRef.current = 0;
      smoothScrollToRow(pos.top, true);
    };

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

          {/* Engraving & Scroll Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Free Scroll vs Gentle Auto-Follow Toggle */}
            <button
              type="button"
              onClick={() => {
                setAutoFollow((v) => {
                  const next = !v;
                  if (next) {
                    userScrollPausedUntilRef.current = 0;
                    lastFollowedRowTopRef.current = -9999;
                  }
                  return next;
                });
              }}
              title={
                autoFollow
                  ? 'Auto-Follow ON (gently follows line changes, pauses when you scroll manually)'
                  : 'Free Scroll Mode (100% unrestricted scrolling — page never jumps)'
              }
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                autoFollow
                  ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/50'
                  : 'bg-slate-800/70 text-slate-300 hover:text-white'
              }`}
            >
              {autoFollow ? <Crosshair className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
              {autoFollow ? 'Auto-Follow' : 'Free Scroll'}
            </button>

            <button
              type="button"
              onClick={handleCenterOnPlayhead}
              title="Scroll to current audio position in the score"
              className="rounded-lg bg-slate-800/70 px-2 py-1 text-[11px] font-medium text-cyan-300 transition hover:bg-slate-700 cursor-pointer"
            >
              Find Playhead
            </button>

            {onCleanOvertones && (
              <button
                type="button"
                disabled={isCleaning}
                onClick={onCleanOvertones}
                title="Remove harmonic overtone ghosts (+12/+19 st), micro-splits & ring-over dyads"
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer"
              >
                <Wand2 className="h-3 w-3" />
                {isCleaning ? 'Cleaning...' : 'Clean Overtones'}
              </button>
            )}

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
        <div
          ref={paperRef}
          className="score-paper relative min-h-[520px] rounded-2xl p-6 sm:p-8"
        >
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
            <div
              onClick={handlePaperClick}
              title="Click any measure or note to jump playback directly there"
              className="relative w-full cursor-pointer overflow-x-auto"
            >
              {/* OSMD Engraved Vector Score */}
              <div ref={containerRef} className="w-full" />

              {/* Smooth 60fps Glowing Vertical Playhead Liner */}
              <div
                ref={playheadRef}
                aria-hidden="true"
                style={{ opacity: 0, willChange: 'transform' }}
                className="pointer-events-none absolute top-0 left-0 z-10 w-[3px] -ml-[1.5px] rounded-full bg-gradient-to-b from-cyan-400 via-indigo-500 to-cyan-400 shadow-[0_0_14px_rgba(6,182,212,0.85)]"
              >
                {/* Top playhead cap diamond */}
                <span className="absolute -top-2 -left-[4.5px] h-3 w-3 rotate-45 rounded-[2px] border border-white bg-cyan-400 shadow-[0_0_10px_rgba(6,182,212,0.9)]" />
                {/* Soft trailing highlight aura behind the liner */}
                <span className="absolute inset-y-0 -left-2 w-5 rounded bg-cyan-400/12" />
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }
);
