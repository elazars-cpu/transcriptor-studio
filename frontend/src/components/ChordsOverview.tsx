import React from 'react';
import { Sparkles } from 'lucide-react';
import { ChordEvent, getTransposedKeyLabel } from '../types';

interface ChordsOverviewProps {
  chords: ChordEvent[];
  currentTime: number;
  duration: number;
  baseKey: string;
  baseMode: string;
  transpose: number;
  bpm: number;
  onSeek: (timeSec: number) => void;
}

export const ChordsOverview: React.FC<ChordsOverviewProps> = ({
  chords,
  currentTime,
  duration,
  baseKey,
  baseMode,
  transpose,
  bpm,
  onSeek,
}) => {
  const activeKey = getTransposedKeyLabel(baseKey, baseMode, transpose);

  return (
    <div className="rounded-2xl border border-slate-800/90 bg-[#0E121D]/90 p-6 shadow-xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-indigo-300">
            <Sparkles className="h-3.5 w-3.5" />
            Synchronized Lead Sheet &amp; Chord Chart
          </div>
          <h3 className="mt-1 text-lg font-bold text-white">
            Key of {activeKey} <span className="text-slate-500">•</span>{' '}
            <span className="font-mono-num text-cyan-300">{Math.round(bpm)} BPM</span>
          </h3>
        </div>
        <p className="text-xs text-slate-400">Click any chord card to jump immediately to that measure</p>
      </div>

      {chords.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-400">
          No harmonic chords detected yet for this track.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6">
          {chords.map((ch, idx) => {
            const nextTime = idx + 1 < chords.length ? chords[idx + 1].time : duration;
            const isActive = currentTime >= ch.time && currentTime < nextTime;
            return (
              <button
                key={`${ch.measure}-${ch.symbol}-${idx}`}
                type="button"
                onClick={() => onSeek(ch.time)}
                className={`group flex flex-col items-start rounded-xl border p-4 text-left transition-all cursor-pointer ${
                  isActive
                    ? 'scale-[1.02] border-cyan-400/70 bg-gradient-to-br from-indigo-500/25 to-cyan-500/15 shadow-[0_0_28px_rgba(34,211,238,0.22)]'
                    : 'border-slate-800 bg-[#090B12] hover:border-slate-600 hover:bg-[#111524]'
                }`}
              >
                <span className="font-mono-num text-[10px] uppercase tracking-wider text-slate-500">
                  Bar {ch.measure}
                </span>
                <span
                  className={`mt-1 text-2xl font-extrabold tracking-tight ${
                    isActive ? 'text-white' : 'text-slate-200 group-hover:text-white'
                  }`}
                >
                  {ch.symbol}
                </span>
                <span className="mt-2 font-mono-num text-[10px] text-slate-500">
                  {ch.time.toFixed(1)}s
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
