import React from 'react';
import { X, FileText, Music, FileCode2, Archive, AudioLines, Download } from 'lucide-react';
import { api } from '../api/client';
import { getTransposedKeyLabel, ProjectDetail } from '../types';

interface ExportModalProps {
  project: ProjectDetail;
  selectedStems: string[];
  transpose: number;
  speed: number;
  quantizeGrid: '1/4' | '1/8' | '1/16' | '1/32';
  includeChords: boolean;
  onRenameTitle: (newTitle: string) => void;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  project,
  selectedStems,
  transpose,
  speed,
  quantizeGrid,
  includeChords,
  onRenameTitle,
  onClose,
}) => {
  const [quantizedMidi, setQuantizedMidi] = React.useState(false);
  const [audioStem, setAudioStem] = React.useState('mix');
  const [pdfTitle, setPdfTitle] = React.useState(project.title);
  const keyLabel = getTransposedKeyLabel(project.key, project.mode, transpose);

  const pdfUrl = api.exportPdfUrl(project.id, {
    stems: selectedStems,
    transpose,
    quantize: quantizeGrid,
    chords: includeChords,
    title: pdfTitle,
  });

  const midiUrl = api.exportMidiUrl(project.id, {
    stems: selectedStems,
    transpose,
    quantized: quantizedMidi,
  });

  const xmlUrl = api.exportMusicXmlUrl(project.id, {
    stems: selectedStems,
    transpose,
  });

  const audioUrl = api.exportAudioUrl(project.id, {
    stem: audioStem,
    tempoRatio: speed,
    transpose,
  });

  const bundleUrl = api.exportBundleUrl(project.id, {
    tempoRatio: speed,
    transpose,
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-slate-700/80 bg-[#0F1320] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-lg font-bold text-white">Export Studio Assets</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {project.title} • Key: <span className="text-indigo-300">{keyLabel}</span> • Speed:{' '}
              <span className="font-mono-num text-cyan-300">{Math.round(speed * 100)}%</span>
            </p>
          </div>
          <button
            type="button"
            aria-label="Close export modal"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-3">
          {/* Custom Title Printed on Sheet Music PDF */}
          <div className="rounded-xl border border-slate-800 bg-[#0B0E17] p-3">
            <label
              htmlFor="export-pdf-title"
              className="mb-1 block text-[11px] font-medium text-slate-400"
            >
              Title Printed on Sheet Music PDF
            </label>
            <div className="flex items-center gap-2">
              <input
                id="export-pdf-title"
                type="text"
                dir="auto"
                value={pdfTitle}
                onChange={(e) => setPdfTitle(e.target.value)}
                onBlur={() => {
                  if (pdfTitle.trim() && pdfTitle.trim() !== project.title) {
                    onRenameTitle(pdfTitle.trim());
                  }
                }}
                placeholder="Enter custom title for the PDF header..."
                className="flex-1 rounded-lg border border-slate-700 bg-[#080A10] px-3 py-1.5 text-sm text-white outline-none focus:border-indigo-500"
              />
              {pdfTitle.trim() && pdfTitle.trim() !== project.title && (
                <button
                  type="button"
                  onClick={() => onRenameTitle(pdfTitle.trim())}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                >
                  Save
                </button>
              )}
            </div>
          </div>

          {/* Vector PDF Sheet Music */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-indigo-500/35 bg-indigo-500/10 p-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
                <FileText className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">Vector Sheet Music (PDF)</div>
                <div className="text-xs text-slate-400">
                  Publication-grade A4 engraving ({selectedStems.length ? selectedStems.join(', ') : 'Full Score'}) in {keyLabel}
                </div>
              </div>
            </div>
            <a
              href={pdfUrl}
              download
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500"
            >
              <Download className="h-3.5 w-3.5" />
              PDF
            </a>
          </div>

          {/* Expressive / Quantized MIDI */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B0E17] p-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300">
                <Music className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">Multi-Track MIDI (.mid)</div>
                <label className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={quantizedMidi}
                    onChange={(e) => setQuantizedMidi(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  Quantize to {quantizeGrid} grid (uncheck to keep natural human timing)
                </label>
              </div>
            </div>
            <a
              href={midiUrl}
              download
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              MIDI
            </a>
          </div>

          {/* MusicXML */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B0E17] p-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300">
                <FileCode2 className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">MusicXML (.musicxml)</div>
                <div className="text-xs text-slate-400">
                  Editable score for MuseScore, Dorico, Sibelius &amp; Finale
                </div>
              </div>
            </div>
            <a
              href={xmlUrl}
              download
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              XML
            </a>
          </div>

          {/* Studio DSP Slowed/Transposed Audio */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B0E17] p-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-300">
                <AudioLines className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">Practice Audio (Rubber Band DSP)</div>
                <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                  <span>Track:</span>
                  <select
                    value={audioStem}
                    onChange={(e) => setAudioStem(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-200 outline-none"
                  >
                    <option value="mix">Full Mix</option>
                    {project.stems
                      .filter((s) => s.has_audio)
                      .map((s) => (
                        <option key={s.name} value={s.name}>
                          {s.label} Stem
                        </option>
                      ))}
                  </select>
                </div>
              </div>
            </div>
            <a
              href={audioUrl}
              download
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              WAV
            </a>
          </div>

          {/* Complete DAW Bundle ZIP (Includes SFZ Original-Timbre Auto-Sampler!) */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-violet-500/35 bg-gradient-to-r from-violet-500/10 to-indigo-500/10 p-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-violet-500/20 text-violet-300">
                <Archive className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">Complete DAW Studio Bundle (.zip)</div>
                <div className="text-xs text-slate-400">
                  PDF + MusicXML + MIDI + All Stems + Original-Timbre .SFZ Auto-Sampler Pack
                </div>
              </div>
            </div>
            <a
              href={bundleUrl}
              download
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-3.5 py-2 text-xs font-semibold text-white shadow transition hover:brightness-110"
            >
              <Download className="h-3.5 w-3.5" />
              ZIP
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
