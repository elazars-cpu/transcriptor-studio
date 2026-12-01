import React from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Repeat,
  Minus,
  Plus,
  TrendingUp,
  Bell,
} from 'lucide-react';
import { formatTimecode, getTransposedKeyLabel, LoopRegion } from '../types';

interface TransportDockProps {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  bpm: number;
  baseKey: string;
  baseMode: string;
  speed: number;
  transpose: number;
  metronome: boolean;
  loop: LoopRegion;
  speedTrainer: boolean;
  onTogglePlay: () => void;
  onRewind: () => void;
  onChangeSpeed: (speed: number) => void;
  onChangeTranspose: (semitones: number) => void;
  onToggleMetronome: () => void;
  onToggleLoop: () => void;
  onToggleSpeedTrainer: () => void;
}

const SPEED_PRESETS = [0.5, 0.75, 1.0];

export const TransportDock: React.FC<TransportDockProps> = ({
  isPlaying,
  currentTime,
  duration,
  bpm,
  baseKey,
  baseMode,
  speed,
  transpose,
  metronome,
  loop,
  speedTrainer,
  onTogglePlay,
  onRewind,
  onChangeSpeed,
  onChangeTranspose,
  onToggleMetronome,
  onToggleLoop,
  onToggleSpeedTrainer,
}) => {
  const effectiveBpm = Math.round(bpm * speed);
  const targetKey = getTransposedKeyLabel(baseKey, baseMode, transpose);
  const capoFret = transpose > 0 ? transpose : transpose < 0 ? 12 + transpose : 0;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-30 flex justify-center px-4 lg:right-[310px]">
      <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl border border-slate-700/70 bg-[#101420]/92 px-4 py-2.5 shadow-[0_20px_50px_rgba(0,0,0,0.75)] backdrop-blur-xl sm:gap-4">
        {/* Primary Play / Rewind + Timecode */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label="Rewind to start"
            onClick={onRewind}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-700/70 bg-slate-800/70 text-slate-300 transition hover:bg-slate-700 hover:text-white cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          <button
            type="button"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-[0_0_24px_rgba(99,102,241,0.55)] transition hover:scale-105 cursor-pointer"
          >
            {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
          </button>

          <div className="min-w-[82px]">
            <div className="font-mono-num text-sm font-semibold text-white">
              {formatTimecode(currentTime)}
            </div>
            <div className="font-mono-num text-[10px] text-slate-400">
              / {formatTimecode(duration)}
            </div>
          </div>
        </div>

        <div className="hidden h-8 w-px bg-slate-800 sm:block" />

        {/* Practice Toggles: Metronome, A-B Loop, Speed Trainer */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleMetronome}
            title="Beat-Synced Metronome Click"
            className={`flex flex-col items-center rounded-xl px-2.5 py-1.5 text-[10px] font-medium transition cursor-pointer ${
              metronome
                ? 'border border-cyan-400/50 bg-cyan-500/15 text-cyan-300'
                : 'border border-transparent text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
            }`}
          >
            <Bell className="mb-0.5 h-3.5 w-3.5" />
            Metronome
          </button>

          <button
            type="button"
            onClick={onToggleLoop}
            title="Toggle A-B Practice Loop"
            className={`flex flex-col items-center rounded-xl px-2.5 py-1.5 text-[10px] font-medium transition cursor-pointer ${
              loop.enabled
                ? 'border border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                : 'border border-transparent text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
            }`}
          >
            <Repeat className="mb-0.5 h-3.5 w-3.5" />
            A–B Loop
          </button>

          <button
            type="button"
            onClick={onToggleSpeedTrainer}
            title="Speed Trainer: +5% tempo on every A-B loop repeat up to 100%"
            className={`flex flex-col items-center rounded-xl px-2.5 py-1.5 text-[10px] font-medium transition cursor-pointer ${
              speedTrainer
                ? 'border border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                : 'border border-transparent text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
            }`}
          >
            <TrendingUp className="mb-0.5 h-3.5 w-3.5" />
            Trainer
          </button>
        </div>

        <div className="hidden h-8 w-px bg-slate-800 sm:block" />

        {/* Slow-Down / Speed Control (25% - 150%) */}
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-3 text-[11px]">
            <span className="font-medium text-slate-300">
              Speed{' '}
              <span className="font-mono-num font-bold text-cyan-300">
                {Math.round(speed * 100)}%
              </span>
            </span>
            <span className="font-mono-num text-[10px] text-slate-400">{effectiveBpm} BPM</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="range"
              aria-label="Playback speed"
              min={0.25}
              max={1.5}
              step={0.05}
              value={speed}
              onChange={(e) => onChangeSpeed(parseFloat(e.target.value))}
              className="studio-slider w-28 sm:w-32"
            />
            <div className="flex items-center gap-1">
              {SPEED_PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onChangeSpeed(p)}
                  className={`rounded-md px-1.5 py-0.5 font-mono-num text-[10px] font-medium transition cursor-pointer ${
                    Math.abs(speed - p) < 0.01
                      ? 'border border-indigo-400/60 bg-indigo-500/25 text-indigo-200'
                      : 'bg-slate-800/80 text-slate-400 hover:text-white'
                  }`}
                >
                  {Math.round(p * 100)}%
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="hidden h-8 w-px bg-slate-800 sm:block" />

        {/* Key Transpose (-12..+12) + Live Target Key */}
        <div className="flex items-center gap-2">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Key Transpose</div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <span className="font-mono-num text-indigo-300">
                {transpose > 0 ? `+${transpose}` : transpose} st
              </span>
              <span className="text-slate-500">→</span>
              <span>{targetKey}</span>
              {capoFret > 0 && capoFret <= 7 && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                  Capo {capoFret}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Transpose down 1 semitone"
              disabled={transpose <= -12}
              onClick={() => onChangeTranspose(transpose - 1)}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-200 transition hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Transpose up 1 semitone"
              disabled={transpose >= 12}
              onClick={() => onChangeTranspose(transpose + 1)}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-200 transition hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
