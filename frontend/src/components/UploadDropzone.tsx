import React from 'react';
import {
  FileAudio,
  Sparkles,
  Upload,
  Music2,
  Sliders,
  FileDown,
  Wand2,
  Gauge,
} from 'lucide-react';

interface UploadDropzoneProps {
  onUpload: (file: File, useDemucs: boolean, soloInstrument: string, customTitle?: string) => void;
  onStartDemo: () => void;
  isBusy: boolean;
}

const INSTRUMENT_MODES = [
  { id: 'auto', label: 'Full Band (6-Stem AI)', hint: 'Vocals, Piano, Guitar, Bass, Drums & Strings' },
  { id: 'auto4', label: 'Fast Band (4-Stem)', hint: '25% faster: Vocals, Bass, Drums & Other' },
  { id: 'bass', label: 'Solo Bass', hint: '10x faster — pure bass, zero bleed' },
  { id: 'piano', label: 'Solo Piano', hint: '10x faster — grand staff RH + LH' },
  { id: 'guitar', label: 'Solo Guitar', hint: '10x faster — clean guitar transcription' },
  { id: 'vocals', label: 'Solo Vocals', hint: '10x faster — lead melody line' },
  { id: 'drums', label: 'Solo Drums', hint: '10x faster — percussion kit groove' },
] as const;

export const UploadDropzone: React.FC<UploadDropzoneProps> = ({
  onUpload,
  onStartDemo,
  isBusy,
}) => {
  const [dragging, setDragging] = React.useState(false);
  const [instrumentMode, setInstrumentMode] = React.useState<string>('auto');
  const [customTitle, setCustomTitle] = React.useState<string>('');
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0 || isBusy) return;
    const trimmed = customTitle.trim();
    onUpload(files[0], true, instrumentMode, trimmed || undefined);
  };

  return (
    <div className="relative flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-6">
      {/* Subtle studio radial ambient glow */}
      <div
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          background:
            'radial-gradient(circle at 50% 24%, rgba(99, 102, 241, 0.14), transparent 52%), radial-gradient(circle at 75% 75%, rgba(6, 182, 212, 0.08), transparent 45%)',
        }}
      />

      <div className="relative z-10 w-full max-w-3xl text-center">
        <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-1 text-xs font-medium tracking-wide text-indigo-300">
          <Sparkles className="h-3.5 w-3.5" />
          100% Local Neural Engine • Demucs 6-Stem + Basic Pitch + Original-Timbre Auto-Sampler
        </div>

        <h1 className="bg-gradient-to-b from-white via-slate-100 to-slate-400 bg-clip-text text-4xl font-extrabold tracking-tight text-transparent sm:text-5xl">
          Turn Any Recording Into Studio Stems,
          <br />
          Authentic MIDI &amp; Printable Sheet Music
        </h1>

        <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-slate-400 sm:text-base">
          Isolate 6 instruments, extract the recording&apos;s real timbre into a playable Auto-Sampler,
          practice with artifact-free slow-down &amp; transposition, and export crisp vector PDF scores.
        </p>

        {/* Primary Dropzone Card */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
          onClick={() => !isBusy && inputRef.current?.click()}
          className={`group mt-8 cursor-pointer rounded-2xl border-2 border-dashed p-10 transition-all duration-200 ${
            dragging
              ? 'border-indigo-400 bg-indigo-500/10 shadow-[0_0_40px_rgba(99,102,241,0.22)]'
              : 'border-slate-700/80 bg-[#10131D]/85 hover:border-indigo-500/60 hover:bg-[#131726]/95'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.flac,.m4a,.ogg,.aac,.webm"
            className="hidden"
            onChange={(e) => handleFiles(e.target.files)}
          />

          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-500/20 to-cyan-500/15 text-indigo-300 shadow-inner transition-transform duration-200 group-hover:scale-105">
            <Upload className="h-6 w-6" />
          </div>

          <p className="mt-4 text-base font-semibold text-slate-100">
            Drop your audio file here, or <span className="text-indigo-400">browse files</span>
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Supports MP3, WAV, FLAC, M4A, OGG • Processed 100% locally on your machine
          </p>

          {/* Optional Pre-Upload Custom Score Title */}
          <div
            className="mx-auto mt-5 w-full max-w-md"
            onClick={(e) => e.stopPropagation()}
          >
            <label
              htmlFor="custom-score-title"
              className="mb-1 block text-left text-[11px] font-medium text-slate-400"
            >
              Score &amp; PDF Title (optional — defaults to filename)
            </label>
            <input
              id="custom-score-title"
              type="text"
              dir="auto"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="e.g. Autumn Leaves — Bass Line"
              className="w-full rounded-xl border border-slate-700/80 bg-[#0A0D15] px-3.5 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25"
            />
          </div>

          {/* Klangio-Style Recording / Instrument Mode Selector */}
          <div
            className="mt-5 flex flex-col items-center gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-[11px] font-medium text-slate-400">
              Recording Type (choose Solo for single-instrument files for 10x speed &amp; zero phantom staves):
            </span>
            <div className="flex flex-wrap justify-center gap-1.5">
              {INSTRUMENT_MODES.map((m) => {
                const active = instrumentMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    title={m.hint}
                    onClick={() => setInstrumentMode(m.id)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                      active
                        ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/60'
                        : 'border border-slate-800 bg-[#0B0D14] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Instant 1-Click Studio Demo */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            disabled={isBusy}
            onClick={onStartDemo}
            className="inline-flex items-center gap-2 rounded-xl border border-indigo-400/30 bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-[0_8px_28px_rgba(99,102,241,0.35)] transition hover:brightness-110 disabled:opacity-50 cursor-pointer"
          >
            <Wand2 className="h-4 w-4" />
            Launch Studio Demo Song (6 Stems Ready)
          </button>
        </div>

        {/* Value Props Grid */}
        <div className="mt-10 grid grid-cols-2 gap-3 text-left sm:grid-cols-4">
          {[
            {
              icon: Sliders,
              title: '6-Stem Isolation',
              desc: 'Vocals, Piano, Guitar, Bass, Drums & Strings',
            },
            {
              icon: Music2,
              title: 'Original-Timbre MIDI',
              desc: 'Auto-Sampler extracts real notes + SFZ pack',
            },
            {
              icon: Gauge,
              title: 'Slow-Down & Transpose',
              desc: '25–150% DSP + live key shift on audio & score',
            },
            {
              icon: FileDown,
              title: 'Vector PDF & DAW Zip',
              desc: 'Print-grade scores, MusicXML, MIDI & Stems',
            },
          ].map(({ icon: Icon, title, desc }) => (
            <div
              key={title}
              className="rounded-xl border border-slate-800/90 bg-[#0E111A]/80 p-3.5 transition hover:border-slate-700"
            >
              <Icon className="h-4 w-4 text-indigo-400" />
              <div className="mt-2 text-xs font-semibold text-slate-200">{title}</div>
              <div className="mt-0.5 text-[11px] leading-snug text-slate-400">{desc}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
