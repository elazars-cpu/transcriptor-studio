import React from 'react';
import type { ChordEvent, LoopRegion } from '../types';

interface ChordScrubberProps {
  chords: ChordEvent[];
  waveformPeaks: number[];
  duration: number;
  currentTime: number;
  loop: LoopRegion;
  onSeek: (timeSec: number) => void;
  onChangeLoop: (loop: LoopRegion) => void;
}

export const ChordScrubber: React.FC<ChordScrubberProps> = ({
  chords,
  waveformPeaks,
  duration,
  currentTime,
  loop,
  onSeek,
  onChangeLoop,
}) => {
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const [draggingHandle, setDraggingHandle] = React.useState<'A' | 'B' | null>(null);

  const safeDur = Math.max(duration, 0.1);
  const playPct = Math.max(0, Math.min(100, (currentTime / safeDur) * 100));
  const loopStartPct = (loop.start / safeDur) * 100;
  const loopEndPct = (loop.end / safeDur) * 100;

  const clientXToTime = React.useCallback(
    (clientX: number) => {
      if (!trackRef.current) return 0;
      const rect = trackRef.current.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return frac * safeDur;
    },
    [safeDur]
  );

  React.useEffect(() => {
    if (!draggingHandle) return;
    const onMove = (e: MouseEvent) => {
      const t = clientXToTime(e.clientX);
      if (draggingHandle === 'A') {
        onChangeLoop({ ...loop, enabled: true, start: Math.min(t, loop.end - 0.5) });
      } else {
        onChangeLoop({ ...loop, enabled: true, end: Math.max(t, loop.start + 0.5) });
      }
    };
    const onUp = () => setDraggingHandle(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingHandle, clientXToTime, loop, onChangeLoop]);

  // Downsample peaks to ~130 crisp studio bars
  const barCount = 130;
  const peaks = waveformPeaks.length > 0 ? waveformPeaks : Array(barCount).fill(0.15);
  const stride = Math.max(1, Math.floor(peaks.length / barCount));
  const bars = Array.from({ length: barCount }, (_, i) => peaks[Math.min(peaks.length - 1, i * stride)] || 0.08);

  // Active chord index for clean sliding chord ribbon on long songs (>16 chords)
  const activeChordIdx = React.useMemo(() => {
    let found = 0;
    for (let i = 0; i < chords.length; i++) {
      if (currentTime >= chords[i].time) found = i;
      else break;
    }
    return found;
  }, [chords, currentTime]);

  const useSlidingRibbon = chords.length > 16;
  const visibleChords = React.useMemo(() => {
    if (!useSlidingRibbon) return chords;
    const start = Math.max(0, Math.min(chords.length - 8, activeChordIdx - 1));
    return chords.slice(start, start + 8);
  }, [chords, useSlidingRibbon, activeChordIdx]);

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0E121D]/90 p-2.5 shadow-inner">
      {/* Chord Progression Strip — proportional for short tracks, clean 8-chord sliding window for long tracks */}
      {chords.length > 0 && (
        useSlidingRibbon ? (
          <div className="mb-2 grid h-7 w-full grid-cols-8 gap-1 overflow-hidden rounded-lg bg-[#080A10] p-0.5">
            {visibleChords.map((ch, idx) => {
              const globalIdx = chords.indexOf(ch);
              const isActive = globalIdx === activeChordIdx;
              return (
                <button
                  key={`${ch.measure}-${ch.symbol}-${idx}`}
                  type="button"
                  onClick={() => onSeek(ch.time)}
                  className={`flex items-center justify-between rounded-md px-2 text-xs font-semibold transition cursor-pointer ${
                    isActive
                      ? 'bg-indigo-500/30 text-cyan-300 ring-1 ring-cyan-400/40'
                      : 'bg-slate-900/70 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <span className="truncate">{ch.symbol}</span>
                  <span className="hidden font-mono-num text-[9px] text-slate-500 sm:inline">
                    m.{ch.measure}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="relative mb-2 flex h-7 w-full overflow-hidden rounded-lg bg-[#080A10]">
            {chords.map((ch, idx) => {
              const nextTime = idx + 1 < chords.length ? chords[idx + 1].time : safeDur;
              const leftPct = (ch.time / safeDur) * 100;
              const widthPct = Math.max(3, ((nextTime - ch.time) / safeDur) * 100);
              const isActive = currentTime >= ch.time && currentTime < nextTime;
              return (
                <button
                  key={`${ch.measure}-${ch.symbol}-${idx}`}
                  type="button"
                  onClick={() => onSeek(ch.time)}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className={`absolute top-0 bottom-0 flex items-center border-r border-slate-800/80 px-2 text-xs font-semibold transition cursor-pointer ${
                    isActive
                      ? 'bg-indigo-500/25 text-cyan-300'
                      : 'bg-slate-900/60 text-slate-300 hover:bg-slate-800/80'
                  }`}
                >
                  <span className="truncate">{ch.symbol}</span>
                </button>
              );
            })}
          </div>
        )
      )}

      {/* Waveform Scrubber + A-B Loop Handles */}
      <div
        ref={trackRef}
        onClick={(e) => {
          if (draggingHandle) return;
          onSeek(clientXToTime(e.clientX));
        }}
        className="relative flex h-11 w-full cursor-pointer items-center gap-[2px] overflow-hidden rounded-lg bg-[#080A10] px-1.5 select-none"
      >
        {bars.map((amp, i) => {
          const pct = (i / barCount) * 100;
          const played = pct <= playPct;
          return (
            <div
              key={i}
              className="flex-1 rounded-full transition-colors"
              style={{
                height: `${Math.max(14, Math.round(amp * 92))}%`,
                backgroundColor: played ? '#6366F1' : '#334155',
                opacity: played ? 0.92 : 0.65,
              }}
            />
          );
        })}

        {/* A-B Loop Region Overlay */}
        {loop.enabled && (
          <div
            className="pointer-events-none absolute top-0 bottom-0 border-x-2 border-indigo-400 bg-indigo-500/18"
            style={{
              left: `${loopStartPct}%`,
              width: `${Math.max(1, loopEndPct - loopStartPct)}%`,
            }}
          >
            <button
              type="button"
              aria-label="Drag loop start A"
              onMouseDown={(e) => {
                e.stopPropagation();
                setDraggingHandle('A');
              }}
              className="pointer-events-auto absolute top-1/2 -left-2.5 flex h-5 w-5 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full bg-indigo-500 text-[10px] font-bold text-white shadow"
            >
              A
            </button>
            <button
              type="button"
              aria-label="Drag loop end B"
              onMouseDown={(e) => {
                e.stopPropagation();
                setDraggingHandle('B');
              }}
              className="pointer-events-auto absolute top-1/2 -right-2.5 flex h-5 w-5 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full bg-indigo-500 text-[10px] font-bold text-white shadow"
            >
              B
            </button>
          </div>
        )}

        {/* Glowing Cyan Playhead */}
        <div
          className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-cyan-300 shadow-[0_0_12px_rgba(34,211,238,0.95)]"
          style={{ left: `${playPct}%` }}
        />
      </div>
    </div>
  );
};
