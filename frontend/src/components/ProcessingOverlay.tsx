import React from 'react';
import { AudioWaveform, CheckCircle2, Loader2 } from 'lucide-react';

interface ProcessingOverlayProps {
  title: string;
  progress: number;
  stage: string;
}

const MILESTONES = [
  { threshold: 10, label: 'Decode & Normalize' },
  { threshold: 25, label: '6-Stem AI Separation' },
  { threshold: 65, label: 'Expressive MIDI + Auto-Sampler' },
  { threshold: 90, label: 'Engraving Sheet Music & Chords' },
];

export const ProcessingOverlay: React.FC<ProcessingOverlayProps> = ({ title, progress, stage }) => {
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-12">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-[#0F121C]/95 p-8 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
            <AudioWaveform className="h-6 w-6 animate-pulse" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-bold text-slate-100">{title}</h2>
            <p className="text-xs text-slate-400">AI Studio Engine Processing Locally</p>
          </div>
          <span className="font-mono-num text-lg font-bold text-indigo-300">
            {Math.round(progress)}%
          </span>
        </div>

        {/* Sleek animated progress bar */}
        <div className="mt-6 h-2 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-violet-500 to-cyan-400 transition-all duration-300"
            style={{ width: `${Math.max(4, Math.min(100, progress))}%` }}
          />
        </div>

        <div className="mt-3 flex items-center gap-2 text-xs text-slate-300">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
          <span className="truncate">{stage}</span>
        </div>

        <div className="mt-6 space-y-2.5 border-t border-slate-800/90 pt-5">
          {MILESTONES.map((m) => {
            const done = progress >= m.threshold + 12;
            const active = progress >= m.threshold && !done;
            return (
              <div key={m.label} className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5">
                  {done ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : active ? (
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                  ) : (
                    <span className="h-4 w-4 rounded-full border border-slate-700" />
                  )}
                  <span
                    className={
                      done
                        ? 'text-slate-300'
                        : active
                          ? 'font-medium text-white'
                          : 'text-slate-500'
                    }
                  >
                    {m.label}
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">
                  {done ? 'Done' : active ? 'Running' : 'Pending'}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
