import React from 'react';
import {
  AudioWaveform,
  Download,
  FolderOpen,
  Plus,
  Trash2,
  X,
  Music2,
  AlertCircle,
  Pencil,
  Check,
} from 'lucide-react';
import { api } from './api/client';
import { StudioAudioEngine } from './audio/AudioEngine';
import { ChordScrubber } from './components/ChordScrubber';
import { ChordsOverview } from './components/ChordsOverview';
import { ExportModal } from './components/ExportModal';
import { PianoRollEditor } from './components/PianoRollEditor';
import { ProcessingOverlay } from './components/ProcessingOverlay';
import { SheetMusicView } from './components/SheetMusicView';
import { StemMixer } from './components/StemMixer';
import { TransportDock } from './components/TransportDock';
import { UploadDropzone } from './components/UploadDropzone';
import {
  getTransposedKeyLabel,
  LoopRegion,
  NoteEvent,
  ProjectDetail,
  ProjectMetadata,
  TrackMixerState,
  WorkspaceTab,
} from './types';

function buildDefaultMixer(project: ProjectDetail): Record<string, TrackMixerState> {
  const m: Record<string, TrackMixerState> = {};
  for (const s of project.stems) {
    m[s.name] = {
      volume: 0.9,
      muted: false,
      solo: false,
      mode: 'original',
      blend: 0.5,
    };
  }
  return m;
}

export function App() {
  const [projects, setProjects] = React.useState<ProjectMetadata[]>([]);
  const [activeProject, setActiveProject] = React.useState<ProjectDetail | null>(null);
  const [libraryOpen, setLibraryOpen] = React.useState(false);
  const [exportOpen, setExportOpen] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState<WorkspaceTab>('sheet');
  const [isBusy, setIsBusy] = React.useState(false);
  const [errorBanner, setErrorBanner] = React.useState<string | null>(null);

  // Score & Practice state
  const [selectedStems, setSelectedStems] = React.useState<string[]>([]);
  const [activeEditStem, setActiveEditStem] = React.useState<string>('piano');
  const [quantizeGrid, setQuantizeGrid] = React.useState<'1/4' | '1/8' | '1/16' | '1/32'>('1/16');
  const [includeChords, setIncludeChords] = React.useState(true);
  const [transpose, setTranspose] = React.useState(0);
  const [speed, setSpeed] = React.useState(1.0);
  const [metronome, setMetronome] = React.useState(false);
  const [speedTrainer, setSpeedTrainer] = React.useState(false);
  const [loop, setLoop] = React.useState<LoopRegion>({ enabled: false, start: 0, end: 8 });

  // Playback & Mixer state
  const [mixer, setMixer] = React.useState<Record<string, TrackMixerState>>({});
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [currentTime, setCurrentTime] = React.useState(0);

  // MusicXML state
  const [musicXml, setMusicXml] = React.useState<string | null>(null);
  const [xmlLoading, setXmlLoading] = React.useState(false);
  const [savingNotes, setSavingNotes] = React.useState(false);
  const [cleaningOvertones, setCleaningOvertones] = React.useState(false);
  const [editingTitle, setEditingTitle] = React.useState(false);
  const [titleDraft, setTitleDraft] = React.useState('');

  const engineRef = React.useRef<StudioAudioEngine | null>(null);
  const sseRef = React.useRef<EventSource | null>(null);
  const pollRef = React.useRef<number | null>(null);

  const stopProgressWatchers = React.useCallback(() => {
    sseRef.current?.close();
    sseRef.current = null;
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  // Initialize AudioEngine once
  React.useEffect(() => {
    const engine = new StudioAudioEngine({
      onTimeUpdate: (t) => setCurrentTime(t),
      onPlayStateChange: (playing) => setIsPlaying(playing),
      onSpeedTrainerStep: (newSpd) => setSpeed(newSpd),
    });
    engineRef.current = engine;
    return () => {
      stopProgressWatchers();
      engine.dispose();
    };
  }, [stopProgressWatchers]);

  const refreshProjectList = React.useCallback(async () => {
    try {
      const list = await api.listProjects();
      setProjects(list);
    } catch {
      // backend may still be starting
    }
  }, []);

  React.useEffect(() => {
    refreshProjectList();
  }, [refreshProjectList]);

  const hydrateReadyProject = React.useCallback(async (proj: ProjectDetail) => {
    setActiveProject(proj);
    setQuantizeGrid(proj.quantize_grid);
    setIncludeChords(proj.include_chords);
    setTranspose(proj.transpose_semitones);
    setSpeed(1.0);
    setCurrentTime(0);
    setLoop({ enabled: false, start: 0, end: Math.min(proj.duration, 8) });

    const firstWithNotes = proj.stems.find((s) => s.note_count > 0)?.name || 'piano';
    setActiveEditStem(firstWithNotes);
    setSelectedStems([]);

    const defaultMix = buildDefaultMixer(proj);
    setMixer(defaultMix);

    if (engineRef.current) {
      await engineRef.current.loadProject(proj, defaultMix);
      engineRef.current.setSpeed(1.0);
      engineRef.current.setTranspose(proj.transpose_semitones);
    }
  }, []);

  const openProjectById = React.useCallback(
    async (id: string) => {
      setErrorBanner(null);
      stopProgressWatchers();
      let finalizing = false;

      const finalizeReady = async () => {
        if (finalizing) return;
        finalizing = true;
        stopProgressWatchers();
        try {
          const full = await api.getProject(id);
          await hydrateReadyProject(full);
          refreshProjectList();
        } catch (err) {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to load finished project');
        }
      };

      try {
        const proj = await api.getProject(id);
        if (proj.status === 'ready') {
          await hydrateReadyProject(proj);
        } else {
          setActiveProject(proj);
          if (proj.status === 'processing' || proj.status === 'queued') {
            sseRef.current = api.subscribeEvents(id, (ev) => {
              if (ev.status === 'ready') {
                // Keep ProcessingOverlay visible until full project payload (stems + notes) is hydrated!
                setActiveProject((prev) =>
                  prev && prev.id === id
                    ? { ...prev, progress: 99, stage: 'Loading stems & engraving sheet music...' }
                    : prev
                );
                void finalizeReady();
              } else if (ev.status === 'error') {
                stopProgressWatchers();
                setActiveProject((prev) =>
                  prev && prev.id === id
                    ? { ...prev, status: 'error', error: ev.error ?? 'Processing failed' }
                    : prev
                );
                setErrorBanner(ev.error || 'Processing failed');
                refreshProjectList();
              } else {
                setActiveProject((prev) =>
                  prev && prev.id === id
                    ? {
                        ...prev,
                        status: ev.status as ProjectDetail['status'],
                        progress: ev.progress,
                        stage: ev.stage,
                      }
                    : prev
                );
              }
            });

            // Rock-solid polling safety net in case SSE drops on long 4-5 minute Demucs runs
            pollRef.current = window.setInterval(async () => {
              try {
                const latest = await api.getProject(id);
                if (latest.status === 'ready') {
                  void finalizeReady();
                } else if (latest.status === 'error') {
                  stopProgressWatchers();
                  setActiveProject(latest);
                  setErrorBanner(latest.error || 'Processing failed');
                  refreshProjectList();
                } else {
                  setActiveProject((prev) =>
                    prev && prev.id === id
                      ? { ...prev, progress: latest.progress, stage: latest.stage }
                      : prev
                  );
                }
              } catch {
                // retry on next tick
              }
            }, 2500);
          }
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Failed to load project');
      }
    },
    [hydrateReadyProject, refreshProjectList, stopProgressWatchers]
  );

  // Fetch engraved MusicXML whenever active project / title / stems / transpose / quantize / chords change
  React.useEffect(() => {
    if (!activeProject || activeProject.status !== 'ready') {
      setMusicXml(null);
      return;
    }
    let cancelled = false;
    setXmlLoading(true);
    api
      .getMusicXML(activeProject.id, {
        stems: selectedStems,
        transpose,
        quantize: quantizeGrid,
        chords: includeChords,
      })
      .then((xml) => {
        if (!cancelled) setMusicXml(xml);
      })
      .catch((err) => {
        if (!cancelled) setErrorBanner(err instanceof Error ? err.message : 'Failed to load sheet music');
      })
      .finally(() => {
        if (!cancelled) setXmlLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeProject?.id,
    activeProject?.status,
    activeProject?.title,
    activeProject?.notes,
    selectedStems,
    transpose,
    quantizeGrid,
    includeChords,
  ]);

  // Sync audio controls to AudioEngine
  React.useEffect(() => {
    engineRef.current?.setSpeed(speed);
  }, [speed]);

  React.useEffect(() => {
    engineRef.current?.setTranspose(transpose);
  }, [transpose]);

  React.useEffect(() => {
    engineRef.current?.setMetronome(metronome);
  }, [metronome]);

  React.useEffect(() => {
    engineRef.current?.setSpeedTrainer(speedTrainer);
  }, [speedTrainer]);

  React.useEffect(() => {
    engineRef.current?.setLoop(loop);
  }, [loop]);

  React.useEffect(() => {
    engineRef.current?.setMixer(mixer);
  }, [mixer]);

  // Global studio keyboard shortcuts
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!activeProject || activeProject.status !== 'ready') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (isPlaying) engineRef.current?.pause();
        else engineRef.current?.play();
      } else if (e.key.toLowerCase() === 'r') {
        engineRef.current?.stop();
      } else if (e.key.toLowerCase() === 'l') {
        setLoop((prev) => ({ ...prev, enabled: !prev.enabled }));
      } else if (e.key.toLowerCase() === 'm') {
        setMetronome((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeProject, isPlaying]);

  const handleUpload = async (
    file: File,
    useDemucs: boolean,
    soloInstrument: string,
    customTitle?: string
  ) => {
    setIsBusy(true);
    setErrorBanner(null);
    engineRef.current?.stop();
    try {
      const meta = await api.uploadAudio(file, customTitle, useDemucs, soloInstrument);
      await refreshProjectList();
      await openProjectById(meta.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Audio upload failed');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRenameTitle = React.useCallback(
    async (newTitle: string) => {
      if (!activeProject) return;
      const cleaned = newTitle.trim();
      if (!cleaned || cleaned === activeProject.title) return;
      try {
        const updated = await api.updateSettings(activeProject.id, { title: cleaned });
        setActiveProject((prev) => (prev ? { ...prev, title: updated.title } : prev));
        refreshProjectList();
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Failed to rename piece');
      }
    },
    [activeProject, refreshProjectList]
  );

  const handleCommitTitle = async () => {
    setEditingTitle(false);
    await handleRenameTitle(titleDraft);
  };

  const handleStartDemo = async () => {
    setIsBusy(true);
    setErrorBanner(null);
    engineRef.current?.stop();
    try {
      const proj = await api.createDemo();
      await refreshProjectList();
      await openProjectById(proj.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Demo creation failed');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteProject = async (id: string) => {
    await api.deleteProject(id);
    if (activeProject?.id === id) {
      engineRef.current?.stop();
      setActiveProject(null);
    }
    refreshProjectList();
  };

  const handleChangeTrack = (stemName: string, patch: Partial<TrackMixerState>) => {
    setMixer((prev) => ({
      ...prev,
      [stemName]: {
        ...(prev[stemName] || { volume: 0.9, muted: false, solo: false, mode: 'original', blend: 0.5 }),
        ...patch,
      },
    }));
  };

  const handleChangeTranspose = async (nextVal: number) => {
    const clamped = Math.max(-12, Math.min(12, nextVal));
    setTranspose(clamped);
    if (activeProject && activeProject.status === 'ready') {
      try {
        const updated = await api.updateSettings(activeProject.id, { transpose_semitones: clamped });
        setActiveProject((prev) =>
          prev ? { ...prev, transpose_semitones: updated.transpose_semitones, chords: updated.chords } : prev
        );
      } catch {
        // non-fatal, live transposition still works
      }
    }
  };

  const handleChangeQuantize = async (grid: '1/4' | '1/8' | '1/16' | '1/32') => {
    setQuantizeGrid(grid);
    if (activeProject && activeProject.status === 'ready') {
      try {
        await api.updateSettings(activeProject.id, { quantize_grid: grid });
      } catch {
        // ignore
      }
    }
  };

  const handleNotesLocalChange = (stem: string, nextNotes: NoteEvent[]) => {
    setActiveProject((prev) => {
      if (!prev) return prev;
      const updatedNotes = { ...prev.notes, [stem]: nextNotes };
      engineRef.current?.updateNotes(updatedNotes);
      return {
        ...prev,
        notes: updatedNotes,
        stems: prev.stems.map((s) => (s.name === stem ? { ...s, note_count: nextNotes.length } : s)),
      };
    });
  };

  const handleSaveNotes = async (stem: string, notes: NoteEvent[]) => {
    if (!activeProject) return;
    setSavingNotes(true);
    try {
      const updated = await api.updateNotes(activeProject.id, stem, notes);
      setActiveProject(updated);
      engineRef.current?.updateNotes(updated.notes);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to save notes');
    } finally {
      setSavingNotes(false);
    }
  };

  const handleCleanOvertones = async () => {
    if (!activeProject) return;
    setCleaningOvertones(true);
    setErrorBanner(null);
    try {
      const updated = await api.cleanOvertones(activeProject.id);
      setActiveProject(updated);
      engineRef.current?.updateNotes(updated.notes);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to clean overtones');
    } finally {
      setCleaningOvertones(false);
    }
  };

  // Combine stem waveforms into a master waveform for the top scrubber
  const masterPeaks = React.useMemo(() => {
    if (!activeProject || activeProject.stems.length === 0) return [];
    const len = activeProject.stems[0].waveform_peaks.length || 260;
    const sum = new Array<number>(len).fill(0);
    for (const s of activeProject.stems) {
      for (let i = 0; i < len; i++) {
        sum[i] = Math.max(sum[i], s.waveform_peaks[i] || 0);
      }
    }
    return sum;
  }, [activeProject]);

  const activeKeyDisplay = activeProject
    ? getTransposedKeyLabel(activeProject.key, activeProject.mode, transpose)
    : '';

  return (
    <div className="flex min-h-screen flex-col bg-[#080A10] text-slate-100 lg:h-screen lg:overflow-hidden">
      {/* Top Studio Header Bar (Million-Dollar Clean Layout) */}
      <header className="sticky top-0 z-30 flex h-15 shrink-0 items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0A0D15]/95 px-4 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            aria-label="Open project library"
            onClick={() => setLibraryOpen((o) => !o)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-800 bg-slate-900/90 text-slate-300 transition hover:border-slate-700 hover:text-white cursor-pointer"
          >
            <FolderOpen className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              engineRef.current?.stop();
              setActiveProject(null);
            }}
            className="flex items-center gap-2.5 text-left cursor-pointer"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-500/35 bg-gradient-to-br from-indigo-500/20 to-cyan-500/15 text-indigo-300 shadow-inner">
              <AudioWaveform className="h-5 w-5" />
            </div>
            <div className="leading-tight">
              <div className="text-sm font-bold tracking-tight text-white">Transcriptor</div>
              <div className="text-[10px] font-medium tracking-wider text-slate-400 uppercase">
                Studio
              </div>
            </div>
          </button>

          {activeProject && (
            <>
              <div className="hidden h-6 w-px bg-slate-800 md:block" />
              <div className="flex min-w-0 flex-col">
                {editingTitle ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCommitTitle();
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      autoFocus
                      dir="auto"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onBlur={() => void handleCommitTitle()}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setEditingTitle(false);
                      }}
                      className="w-48 rounded-md border border-indigo-500 bg-[#0B0E17] px-2 py-0.5 text-sm font-semibold text-white outline-none sm:w-56"
                    />
                    <button
                      type="submit"
                      aria-label="Save title"
                      className="rounded p-1 text-emerald-400 hover:bg-slate-800 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    title="Click to rename piece (updates Sheet Music & PDF title)"
                    onClick={() => {
                      setTitleDraft(activeProject.title);
                      setEditingTitle(true);
                    }}
                    className="group inline-flex max-w-[260px] items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition hover:bg-slate-800/80 cursor-pointer"
                  >
                    <span dir="auto" className="truncate text-sm font-semibold text-slate-100 group-hover:text-indigo-200">
                      {activeProject.title}
                    </span>
                    <Pencil className="h-3 w-3 shrink-0 text-indigo-400/80 transition group-hover:text-indigo-300" />
                  </button>
                )}
                {activeProject.status === 'ready' && (
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
                    <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono-num text-slate-300">
                      {Math.round(activeProject.bpm)} BPM
                    </span>
                    <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-medium text-indigo-300">
                      {activeKeyDisplay}
                    </span>
                    <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono-num text-slate-300">
                      {activeProject.time_signature}
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Centered Segmented Workspace Switcher */}
        {activeProject?.status === 'ready' && (
          <nav
            aria-label="Workspace views"
            className="flex items-center rounded-xl border border-slate-800 bg-[#0E121D] p-1"
          >
            {(
              [
                { id: 'sheet', label: 'Sheet Music' },
                { id: 'pianoroll', label: 'Piano Roll' },
                { id: 'chords', label: 'Chords' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  activeTab === tab.id
                    ? 'bg-slate-700/90 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        )}

        {/* Right Primary Actions */}
        <div className="flex items-center gap-2">
          {activeProject && (
            <button
              type="button"
              onClick={() => {
                engineRef.current?.stop();
                setActiveProject(null);
              }}
              className="hidden items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:text-white sm:inline-flex cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              New Track
            </button>
          )}

          {activeProject?.status === 'ready' && (
            <button
              type="button"
              onClick={() => setExportOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-[0_6px_22px_rgba(99,102,241,0.4)] transition hover:brightness-110 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Export PDF / MIDI
            </button>
          )}
        </div>
      </header>

      {/* Error Toast Banner */}
      {errorBanner && (
        <div className="flex items-center justify-between gap-3 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="rounded p-1 hover:bg-rose-500/20 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Collapsible Left Library Drawer */}
        {libraryOpen && (
          <aside className="z-20 flex w-72 shrink-0 flex-col border-r border-slate-800/80 bg-[#0B0E17]">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Library ({projects.length})
              </span>
              <button
                type="button"
                onClick={() => setLibraryOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
              <button
                type="button"
                onClick={() => {
                  engineRef.current?.stop();
                  setActiveProject(null);
                  setLibraryOpen(false);
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-700 py-2 text-xs font-medium text-indigo-300 transition hover:border-indigo-500 hover:bg-indigo-500/10 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Upload New Audio
              </button>

              {projects.map((p) => (
                <div
                  key={p.id}
                  onClick={() => {
                    openProjectById(p.id);
                    setLibraryOpen(false);
                  }}
                  className={`group flex cursor-pointer items-center justify-between gap-2 rounded-xl border p-2.5 transition ${
                    activeProject?.id === p.id
                      ? 'border-indigo-500/50 bg-indigo-500/15'
                      : 'border-transparent bg-slate-900/50 hover:border-slate-800 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Music2 className="h-4 w-4 shrink-0 text-indigo-400" />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-slate-100">{p.title}</div>
                      <div className="text-[10px] text-slate-400">
                        {p.status === 'ready'
                          ? `${Math.round(p.bpm)} BPM • ${p.key} ${p.mode}`
                          : p.stage}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete ${p.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteProject(p.id);
                    }}
                    className="rounded p-1 text-slate-500 opacity-0 transition hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </aside>
        )}

        {/* Center Canvas */}
        {!activeProject ? (
          <UploadDropzone
            onUpload={handleUpload}
            onStartDemo={handleStartDemo}
            isBusy={isBusy}
          />
        ) : activeProject.status === 'processing' || activeProject.status === 'queued' ? (
          <ProcessingOverlay
            title={activeProject.title}
            progress={activeProject.progress}
            stage={activeProject.stage}
          />
        ) : activeProject.status === 'error' ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <AlertCircle className="h-10 w-10 text-rose-400" />
            <h2 className="mt-3 text-lg font-bold text-white">Processing Failed</h2>
            <p className="mt-1 max-w-md text-xs text-slate-400">{activeProject.error}</p>
            <button
              type="button"
              onClick={() => setActiveProject(null)}
              className="mt-5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              Try Another File
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
            {/* Hero Workspace Scroll Area */}
            <main className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-32 sm:px-6">
              <div className="mx-auto flex max-w-5xl flex-col gap-4">
                <ChordScrubber
                  chords={activeProject.chords}
                  waveformPeaks={masterPeaks}
                  duration={activeProject.duration}
                  currentTime={currentTime}
                  loop={loop}
                  onSeek={(t) => engineRef.current?.seek(t)}
                  onChangeLoop={setLoop}
                />

                {activeTab === 'sheet' && (
                  <SheetMusicView
                    musicXml={musicXml}
                    isLoading={xmlLoading}
                    stems={activeProject.stems}
                    selectedStems={selectedStems}
                    quantizeGrid={quantizeGrid}
                    includeChords={includeChords}
                    bpm={activeProject.bpm}
                    currentTime={currentTime}
                    isPlaying={isPlaying}
                    isCleaning={cleaningOvertones}
                    getPlaybackTime={() => engineRef.current?.getCurrentTime() ?? currentTime}
                    onSeek={(t) => engineRef.current?.seek(t)}
                    onCleanOvertones={handleCleanOvertones}
                    onChangeSelectedStems={setSelectedStems}
                    onChangeQuantize={handleChangeQuantize}
                    onToggleChords={() => setIncludeChords((v) => !v)}
                  />
                )}

                {activeTab === 'pianoroll' && (
                  <PianoRollEditor
                    stems={activeProject.stems}
                    activeStem={activeEditStem}
                    notes={activeProject.notes[activeEditStem] || []}
                    duration={activeProject.duration}
                    bpm={activeProject.bpm}
                    currentTime={currentTime}
                    transpose={transpose}
                    isSaving={savingNotes}
                    onSelectStem={setActiveEditStem}
                    onChangeNotes={handleNotesLocalChange}
                    onSaveNotes={handleSaveNotes}
                    onPreviewNote={(s, p, v) => engineRef.current?.previewNote(s, p, v)}
                    onSeek={(t) => engineRef.current?.seek(t)}
                  />
                )}

                {activeTab === 'chords' && (
                  <ChordsOverview
                    chords={activeProject.chords}
                    currentTime={currentTime}
                    duration={activeProject.duration}
                    baseKey={activeProject.key}
                    baseMode={activeProject.mode}
                    transpose={transpose}
                    bpm={activeProject.bpm}
                    onSeek={(t) => engineRef.current?.seek(t)}
                  />
                )}
              </div>
            </main>

            {/* Right Dockable 6-Stem Mixer */}
            <StemMixer
              stems={activeProject.stems}
              mixer={mixer}
              activeEditStem={activeEditStem}
              onSelectStem={(s) => setActiveEditStem(s)}
              onChangeTrack={handleChangeTrack}
            />

            {/* Floating Glassmorphic Practice & Transport Dock */}
            <TransportDock
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={activeProject.duration}
              bpm={activeProject.bpm}
              baseKey={activeProject.key}
              baseMode={activeProject.mode}
              speed={speed}
              transpose={transpose}
              metronome={metronome}
              loop={loop}
              speedTrainer={speedTrainer}
              onTogglePlay={() => {
                if (isPlaying) engineRef.current?.pause();
                else engineRef.current?.play();
              }}
              onRewind={() => engineRef.current?.stop()}
              onChangeSpeed={setSpeed}
              onChangeTranspose={handleChangeTranspose}
              onToggleMetronome={() => setMetronome((v) => !v)}
              onToggleLoop={() =>
                setLoop((prev) => ({
                  enabled: !prev.enabled,
                  start: prev.start,
                  end: prev.end > prev.start + 0.5 ? prev.end : Math.min(activeProject.duration, prev.start + 8),
                }))
              }
              onToggleSpeedTrainer={() => {
                setSpeedTrainer((v) => {
                  const next = !v;
                  if (next) setLoop((l) => ({ ...l, enabled: true }));
                  return next;
                });
              }}
            />
          </div>
        )}
      </div>

      {/* Export Modal */}
      {exportOpen && activeProject && activeProject.status === 'ready' && (
        <ExportModal
          project={activeProject}
          selectedStems={selectedStems}
          transpose={transpose}
          speed={speed}
          quantizeGrid={quantizeGrid}
          includeChords={includeChords}
          onRenameTitle={(t) => void handleRenameTitle(t)}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
