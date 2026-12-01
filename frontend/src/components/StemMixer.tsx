import React from 'react';
import { Sparkles, Volume2 } from 'lucide-react';
import type { StemInfo, StemSoundMode, TrackMixerState } from '../types';

interface StemMixerProps {
  stems: StemInfo[];
  mixer: Record<string, TrackMixerState>;
  activeEditStem: string;
  onSelectStem: (stemName: string) => void;
  onChangeTrack: (stemName: string, patch: Partial<TrackMixerState>) => void;
}

const MODE_OPTIONS: { value: StemSoundMode; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 'autosample', label: 'Sampler' },
  { value: 'studio', label: 'Studio' },
  { value: 'blend', label: 'Blend' },
];

export const StemMixer: React.FC<StemMixerProps> = React.memo(({
  stems,
  mixer,
  activeEditStem,
  onSelectStem,
  onChangeTrack,
}) => {
  const [showSilent, setShowSilent] = React.useState(false);
  const activeStems = React.useMemo(
    () => stems.filter((s) => s.has_audio || s.note_count > 0),
    [stems]
  );
  const silentCount = stems.length - activeStems.length;
  const visibleStems = showSilent || activeStems.length === 0 ? stems : activeStems;

  return (
    <aside
      aria-label="Stem Mixer"
      className="flex w-full shrink-0 flex-col border-t border-slate-800/80 bg-[#0B0E17]/95 lg:w-[310px] lg:border-t-0 lg:border-l"
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Stem Mixer &amp; Timbre ({activeStems.length} active)
          </h2>
          <p className="text-[11px] text-slate-500">Original Stem ↔ Auto-Sampler MIDI</p>
        </div>
        <Volume2 className="h-4 w-4 text-slate-500" />
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {visibleStems.map((stem) => {
          const state = mixer[stem.name] || {
            volume: 0.9,
            muted: false,
            solo: false,
            mode: 'original' as StemSoundMode,
            blend: 0.5,
          };
          const isSelected = activeEditStem === stem.name;
          const peaks = stem.waveform_peaks.length > 0 ? stem.waveform_peaks : Array(48).fill(0.05);
          // Sample ~52 bars for a crisp studio waveform thumbnail
          const barCount = 52;
          const step = Math.max(1, Math.floor(peaks.length / barCount));
          const bars: number[] = [];
          for (let i = 0; i < barCount; i++) {
            bars.push(peaks[Math.min(peaks.length - 1, i * step)] || 0.04);
          }

          return (
            <div
              key={stem.name}
              onClick={() => onSelectStem(stem.name)}
              className={`cursor-pointer rounded-xl border p-3 transition-all duration-150 ${
                isSelected
                  ? 'border-indigo-500/60 bg-[#131828] shadow-[0_0_24px_rgba(99,102,241,0.12)]'
                  : 'border-slate-800/90 bg-[#0F1320]/90 hover:border-slate-700'
              } ${state.muted ? 'opacity-55' : ''}`}
              style={{
                boxShadow: isSelected ? `inset 3px 0 0 ${stem.color}` : `inset 2px 0 0 ${stem.color}70`,
              }}
            >
              {/* Header row: dot, title, note badge, M / S */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: stem.color, boxShadow: `0 0 8px ${stem.color}99` }}
                  />
                  <span className="truncate text-sm font-semibold text-slate-100">{stem.label}</span>
                  <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono-num text-[10px] text-slate-400">
                    {stem.note_count} notes
                  </span>
                </div>

                <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    aria-label={`Mute ${stem.label}`}
                    onClick={() => onChangeTrack(stem.name, { muted: !state.muted })}
                    className={`h-6 w-6 rounded-md text-[11px] font-bold transition cursor-pointer ${
                      state.muted
                        ? 'bg-rose-500/90 text-white shadow-[0_0_10px_rgba(244,63,94,0.45)]'
                        : 'bg-slate-800/90 text-slate-400 hover:bg-slate-700 hover:text-slate-100'
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    aria-label={`Solo ${stem.label}`}
                    onClick={() => onChangeTrack(stem.name, { solo: !state.solo })}
                    className={`h-6 w-6 rounded-md text-[11px] font-bold transition cursor-pointer ${
                      state.solo
                        ? 'bg-amber-400 text-slate-950 shadow-[0_0_10px_rgba(251,191,36,0.5)]'
                        : 'bg-slate-800/90 text-slate-400 hover:bg-slate-700 hover:text-slate-100'
                    }`}
                  >
                    S
                  </button>
                </div>
              </div>

              {/* Crisp Mini Waveform */}
              <div className="mt-2.5 flex h-8 items-center gap-[2px] rounded-lg bg-[#080A10]/80 px-2 py-1">
                {bars.map((v, idx) => (
                  <div
                    key={idx}
                    className="flex-1 rounded-full transition-all"
                    style={{
                      height: `${Math.max(12, Math.round(v * 100))}%`,
                      backgroundColor: state.muted ? '#334155' : stem.color,
                      opacity: state.muted ? 0.35 : 0.78,
                    }}
                  />
                ))}
              </div>

              {/* Volume Fader */}
              <div className="mt-2.5 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                <input
                  type="range"
                  aria-label={`${stem.label} volume`}
                  min={0}
                  max={1.2}
                  step={0.02}
                  value={state.volume}
                  onChange={(e) => onChangeTrack(stem.name, { volume: parseFloat(e.target.value) })}
                  className="studio-slider flex-1"
                />
                <span className="w-9 text-right font-mono-num text-[10px] text-slate-400">
                  {Math.round(state.volume * 100)}%
                </span>
              </div>

              {/* Mode Selector Pill: Original | Auto-Sample | Studio | Blend */}
              <div
                className="mt-2.5 grid grid-cols-4 gap-0.5 rounded-lg bg-[#080A10] p-0.5"
                onClick={(e) => e.stopPropagation()}
              >
                {MODE_OPTIONS.map((opt) => {
                  const active = state.mode === opt.value;
                  const hasSampler = stem.sampler_map.length > 0;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      title={
                        opt.value === 'autosample'
                          ? hasSampler
                            ? `MIDI played using ${stem.sampler_map.length} real note samples extracted from the original recording`
                            : 'Uses studio synth fallback (no isolated notes sampled)'
                          : opt.label
                      }
                      onClick={() => onChangeTrack(stem.name, { mode: opt.value })}
                      className={`rounded-md py-1 text-[10px] font-medium transition cursor-pointer ${
                        active
                          ? 'bg-slate-700/90 text-white shadow-sm'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {/* Blend Slider when in Blend mode */}
              {state.mode === 'blend' && (
                <div className="mt-2 flex items-center gap-2 text-[10px] text-slate-400" onClick={(e) => e.stopPropagation()}>
                  <span>Stem</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={state.blend}
                    onChange={(e) => onChangeTrack(stem.name, { blend: parseFloat(e.target.value) })}
                    className="studio-slider flex-1"
                  />
                  <span>MIDI</span>
                </div>
              )}

              {/* Original-Timbre Auto-Sampler badge */}
              {stem.sampler_map.length > 0 && (
                <div className="mt-2 flex items-center justify-between text-[10px] text-indigo-300/80">
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="h-2.5 w-2.5" />
                    {stem.sampler_map.length} original timbre samples
                  </span>
                  {stem.sfz_url && <span className="font-mono-num text-slate-500">.sfz ready</span>}
                </div>
              )}
            </div>
          );
        })}

        {silentCount > 0 && (
          <button
            type="button"
            onClick={() => setShowSilent((v) => !v)}
            className="w-full rounded-lg border border-slate-800/80 py-1.5 text-[11px] text-slate-500 transition hover:border-slate-700 hover:text-slate-300 cursor-pointer"
          >
            {showSilent
              ? 'Hide silent stems'
              : `Show ${silentCount} silent / unused stem${silentCount > 1 ? 's' : ''}`}
          </button>
        )}
      </div>
    </aside>
  );
});
