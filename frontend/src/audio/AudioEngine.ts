import * as Tone from 'tone';
import { resolveApiUrl } from '../api/client';
import {
  LoopRegion,
  NoteEvent,
  ProjectDetail,
  TrackMixerState,
  midiToPitchName,
} from '../types';

interface StemRuntime {
  name: string;
  isDrum: boolean;
  buffer: Tone.ToneAudioBuffer | null;
  grainPlayer: Tone.GrainPlayer | null;
  origGain: Tone.Gain;
  midiGain: Tone.Gain;
  autoSampler: Tone.Sampler | null;
  autoSamplerReady: boolean;
  studioSynth: Tone.PolySynth | null;
  drumKick?: Tone.MembraneSynth;
  drumSnare?: Tone.NoiseSynth;
  drumHat?: Tone.MetalSynth;
}

export interface PlaybackCallbacks {
  onTimeUpdate: (timeSec: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onSpeedTrainerStep?: (newSpeed: number) => void;
}

export class StudioAudioEngine {
  private stems = new Map<string, StemRuntime>();
  private notesByStem: Record<string, NoteEvent[]> = {};
  private mixer: Record<string, TrackMixerState> = {};
  private masterGain: Tone.Gain | null = null;
  private metroSynth: Tone.Synth | null = null;

  private duration = 0;
  private bpm = 120;
  private speed = 1.0; // 0.25 .. 1.50
  private transpose = 0; // -12 .. +12
  private metronomeEnabled = false;
  private speedTrainerEnabled = false;
  private loop: LoopRegion = { enabled: false, start: 0, end: 8 };

  private isPlaying = false;
  private currentTime = 0;
  private lastTickPerf = 0;
  private lastScheduledTime = -0.05;
  private lastMetroBeat = -1;
  private rafId: number | null = null;
  private callbacks: PlaybackCallbacks;
  private loadedProjectId: string | null = null;

  constructor(callbacks: PlaybackCallbacks) {
    this.callbacks = callbacks;
  }

  private ensureMaster(): Tone.Gain {
    if (!this.masterGain) {
      this.masterGain = new Tone.Gain(0.9).toDestination();
    }
    if (!this.metroSynth) {
      this.metroSynth = new Tone.Synth({
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.002, decay: 0.04, sustain: 0, release: 0.02 },
      }).connect(this.masterGain);
      this.metroSynth.volume.value = -8;
    }
    return this.masterGain;
  }

  private createStudioSynth(stemName: string, dest: Tone.Gain): Partial<StemRuntime> {
    if (stemName === 'drums') {
      const drumKick = new Tone.MembraneSynth({
        pitchDecay: 0.05,
        octaves: 5,
        envelope: { attack: 0.002, decay: 0.25, sustain: 0.01, release: 0.15 },
      }).connect(dest);
      const drumSnare = new Tone.NoiseSynth({
        noise: { type: 'white' },
        envelope: { attack: 0.002, decay: 0.14, sustain: 0 },
      }).connect(dest);
      const drumHat = new Tone.MetalSynth({
        envelope: { attack: 0.001, decay: 0.06, release: 0.02 },
        harmonicity: 5.1,
        modulationIndex: 32,
        resonance: 4000,
        octaves: 1.5,
      }).connect(dest);
      drumHat.volume.value = -10;
      return { studioSynth: null, drumKick, drumSnare, drumHat };
    }

    const oscByStem: Record<string, 'triangle' | 'sine' | 'fatsawtooth' | 'amsine'> = {
      piano: 'triangle',
      guitar: 'triangle',
      bass: 'sine',
      vocals: 'amsine',
      other: 'fatsawtooth',
    };
    const poly = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: oscByStem[stemName] || 'triangle' },
      envelope:
        stemName === 'bass'
          ? { attack: 0.01, decay: 0.25, sustain: 0.5, release: 0.2 }
          : stemName === 'vocals' || stemName === 'other'
            ? { attack: 0.04, decay: 0.2, sustain: 0.65, release: 0.45 }
            : { attack: 0.008, decay: 0.35, sustain: 0.25, release: 0.45 },
    }).connect(dest);
    poly.maxPolyphony = 12;
    poly.volume.value = stemName === 'other' ? -10 : -5;
    return { studioSynth: poly };
  }

  async loadProject(project: ProjectDetail, initialMixer: Record<string, TrackMixerState>): Promise<void> {
    if (this.loadedProjectId === project.id) {
      this.notesByStem = project.notes;
      this.bpm = project.bpm;
      this.duration = project.duration;
      this.mixer = initialMixer;
      this.applyMixerGains();
      return;
    }

    this.stop();
    this.disposeStems();

    this.loadedProjectId = project.id;
    this.duration = project.duration;
    this.bpm = project.bpm;
    this.notesByStem = project.notes;
    this.mixer = initialMixer;
    this.currentTime = 0;

    const master = this.ensureMaster();

    await Promise.all(
      project.stems.map(async (s) => {
        const origGain = new Tone.Gain(0).connect(master);
        const midiGain = new Tone.Gain(0).connect(master);
        const synths = this.createStudioSynth(s.name, midiGain);

        const rt: StemRuntime = {
          name: s.name,
          isDrum: s.is_drum,
          buffer: null,
          grainPlayer: null,
          origGain,
          midiGain,
          autoSampler: null,
          autoSamplerReady: false,
          studioSynth: synths.studioSynth || null,
          drumKick: synths.drumKick,
          drumSnare: synths.drumSnare,
          drumHat: synths.drumHat,
        };

        // Load isolated original stem WAV buffer
        if (s.has_audio && s.audio_url) {
          try {
            const buf = new Tone.ToneAudioBuffer();
            await buf.load(resolveApiUrl(s.audio_url));
            rt.buffer = buf;
            const gp = new Tone.GrainPlayer({
              url: buf,
              grainSize: 0.09,
              overlap: 0.045,
              playbackRate: this.speed,
              detune: s.is_drum ? 0 : this.transpose * 100,
            }).connect(origGain);
            rt.grainPlayer = gp;
          } catch (err) {
            console.warn(`Could not load audio buffer for stem ${s.name}:`, err);
          }
        }

        // Load Original-Timbre Auto-Sampler WAV slices into Tone.Sampler!
        if (s.sampler_map && s.sampler_map.length > 0) {
          const urls: Record<string, string> = {};
          for (const item of s.sampler_map) {
            urls[item.note_name] = resolveApiUrl(item.url);
          }
          try {
            const sampler = new Tone.Sampler({
              urls,
              release: s.is_drum ? 0.15 : 0.45,
              onload: () => {
                rt.autoSamplerReady = true;
              },
            }).connect(midiGain);
            rt.autoSampler = sampler;
          } catch (err) {
            console.warn(`Could not initialize Auto-Sampler for ${s.name}:`, err);
          }
        }

        this.stems.set(s.name, rt);
      })
    );

    this.applyMixerGains();
  }

  updateNotes(notesByStem: Record<string, NoteEvent[]>): void {
    this.notesByStem = notesByStem;
  }

  updateBpm(bpm: number): void {
    this.bpm = bpm;
  }

  setMixer(mixer: Record<string, TrackMixerState>): void {
    this.mixer = mixer;
    this.applyMixerGains();
  }

  setMasterVolume(vol: number): void {
    if (this.masterGain) {
      this.masterGain.gain.rampTo(Math.max(0, Math.min(1.3, vol)), 0.04);
    }
  }

  setMetronome(enabled: boolean): void {
    this.metronomeEnabled = enabled;
  }

  setSpeedTrainer(enabled: boolean): void {
    this.speedTrainerEnabled = enabled;
  }

  setLoop(loop: LoopRegion): void {
    this.loop = loop;
  }

  setSpeed(newSpeed: number): void {
    this.speed = Math.max(0.25, Math.min(1.5, newSpeed));
    this.stems.forEach((rt) => {
      if (rt.grainPlayer) {
        rt.grainPlayer.playbackRate = this.speed;
      }
    });
  }

  setTranspose(semitones: number): void {
    this.transpose = Math.max(-12, Math.min(12, Math.round(semitones)));
    this.stems.forEach((rt) => {
      if (rt.grainPlayer && !rt.isDrum) {
        rt.grainPlayer.detune = this.transpose * 100;
      }
    });
  }

  private applyMixerGains(): void {
    const anySolo = Object.values(this.mixer).some((m) => m.solo);
    this.stems.forEach((rt, name) => {
      const m = this.mixer[name];
      if (!m) return;
      const audible = !m.muted && (!anySolo || m.solo);
      const baseVol = audible ? m.volume : 0;

      let origV = 0;
      let midiV = 0;
      if (m.mode === 'original') {
        origV = baseVol;
      } else if (m.mode === 'autosample' || m.mode === 'studio') {
        midiV = baseVol;
      } else {
        origV = baseVol * (1 - m.blend);
        midiV = baseVol * m.blend;
      }

      rt.origGain.gain.rampTo(origV, 0.03);
      rt.midiGain.gain.rampTo(midiV, 0.03);
    });
  }

  async play(fromTime?: number): Promise<void> {
    await Tone.start();
    if (fromTime !== undefined) {
      this.currentTime = Math.max(0, Math.min(this.duration, fromTime));
    }
    if (this.currentTime >= this.duration - 0.05) {
      this.currentTime = this.loop.enabled ? this.loop.start : 0;
    }

    this.stopGrainPlayers();
    this.startGrainPlayersAt(this.currentTime);

    this.isPlaying = true;
    this.lastTickPerf = performance.now();
    this.lastScheduledTime = this.currentTime - 0.005;
    this.lastMetroBeat = -1;
    this.callbacks.onPlayStateChange(true);
    this.startLoop();
  }

  pause(): void {
    this.isPlaying = false;
    this.stopGrainPlayers();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.callbacks.onPlayStateChange(false);
  }

  stop(): void {
    this.pause();
    this.currentTime = this.loop.enabled ? this.loop.start : 0;
    this.callbacks.onTimeUpdate(this.currentTime);
  }

  seek(timeSec: number): void {
    const clamped = Math.max(0, Math.min(this.duration, timeSec));
    this.currentTime = clamped;
    this.callbacks.onTimeUpdate(clamped);
    if (this.isPlaying) {
      this.stopGrainPlayers();
      this.startGrainPlayersAt(clamped);
      this.lastTickPerf = performance.now();
      this.lastScheduledTime = clamped - 0.005;
      this.lastMetroBeat = -1;
    }
  }

  async previewNote(stemName: string, pitch: number, velocity = 95): Promise<void> {
    await Tone.start();
    const rt = this.stems.get(stemName);
    if (!rt) return;
    const mode = this.mixer[stemName]?.mode || 'autosample';
    const shifted = rt.isDrum ? pitch : Math.max(21, Math.min(108, pitch + this.transpose));
    this.triggerStemNote(rt, mode === 'original' ? 'autosample' : mode, shifted, 0.35, velocity / 127);
  }

  private startGrainPlayersAt(offsetSec: number): void {
    const now = Tone.now() + 0.02;
    this.stems.forEach((rt) => {
      if (rt.grainPlayer && rt.buffer && rt.buffer.loaded) {
        try {
          rt.grainPlayer.playbackRate = this.speed;
          rt.grainPlayer.detune = rt.isDrum ? 0 : this.transpose * 100;
          rt.grainPlayer.start(now, Math.max(0, offsetSec));
        } catch {
          // ignore if offset >= buffer duration
        }
      }
    });
  }

  private stopGrainPlayers(): void {
    this.stems.forEach((rt) => {
      if (rt.grainPlayer) {
        try {
          rt.grainPlayer.stop();
        } catch {
          // already stopped
        }
      }
      if (rt.studioSynth) {
        try {
          rt.studioSynth.releaseAll();
        } catch {
          // ignore
        }
      }
    });
  }

  private triggerStemNote(
    rt: StemRuntime,
    mode: TrackMixerState['mode'],
    pitch: number,
    durSec: number,
    velNorm: number
  ): void {
    const clampedDur = Math.max(0.06, Math.min(2.5, durSec / this.speed));
    const v = Math.max(0.15, Math.min(1.0, velNorm));

    // Use Original-Timbre Auto-Sampler when selected (or in blend mode) and loaded!
    if ((mode === 'autosample' || mode === 'blend') && rt.autoSampler && rt.autoSamplerReady) {
      try {
        rt.autoSampler.triggerAttackRelease(midiToPitchName(pitch), clampedDur, undefined, v);
        return;
      } catch {
        // fall through to studio synth
      }
    }

    if (rt.isDrum) {
      if (pitch <= 37 && rt.drumKick) {
        rt.drumKick.triggerAttackRelease('C1', '8n', Tone.now(), v);
      } else if (pitch <= 40 && rt.drumSnare) {
        rt.drumSnare.triggerAttackRelease('16n', Tone.now(), v * 0.7);
      } else if (rt.drumHat) {
        rt.drumHat.triggerAttackRelease('C6', '32n', Tone.now(), v * 0.45);
      }
      return;
    }

    if (rt.studioSynth) {
      try {
        rt.studioSynth.triggerAttackRelease(midiToPitchName(pitch), clampedDur, undefined, v);
      } catch {
        // ignore polyphony limit edge case
      }
    }
  }

  private startLoop(): void {
    const tick = () => {
      if (!this.isPlaying) return;
      const nowPerf = performance.now();
      const dtReal = (nowPerf - this.lastTickPerf) / 1000;
      this.lastTickPerf = nowPerf;

      const nextTime = this.currentTime + dtReal * this.speed;

      // Schedule MIDI notes falling inside (lastScheduledTime, nextTime]
      const anySolo = Object.values(this.mixer).some((m) => m.solo);
      this.stems.forEach((rt, stemName) => {
        const m = this.mixer[stemName];
        if (!m) return;
        const audible = !m.muted && (!anySolo || m.solo);
        if (!audible || m.mode === 'original') return;

        const notes = this.notesByStem[stemName];
        if (!notes) return;
        for (let i = 0; i < notes.length; i++) {
          const n = notes[i];
          if (n.start > this.lastScheduledTime && n.start <= nextTime) {
            const shifted = rt.isDrum ? n.pitch : Math.max(21, Math.min(108, n.pitch + this.transpose));
            this.triggerStemNote(rt, m.mode, shifted, n.end - n.start, n.velocity / 127);
          }
        }
      });

      // Metronome click on beat crossings
      if (this.metronomeEnabled && this.metroSynth && this.bpm > 0) {
        const beatSec = 60 / this.bpm;
        const curBeat = Math.floor(nextTime / beatSec);
        if (curBeat !== this.lastMetroBeat && curBeat >= 0) {
          this.lastMetroBeat = curBeat;
          const isDownbeat = curBeat % 4 === 0;
          this.metroSynth.triggerAttackRelease(isDownbeat ? 'C6' : 'G5', '32n', undefined, isDownbeat ? 0.8 : 0.45);
        }
      }

      this.lastScheduledTime = nextTime;

      // Handle A-B Practice Loop + Speed Trainer
      if (this.loop.enabled && this.loop.end > this.loop.start + 0.25 && nextTime >= this.loop.end) {
        if (this.speedTrainerEnabled && this.speed < 1.0) {
          const bumped = Math.min(1.0, Math.round((this.speed + 0.05) * 100) / 100);
          this.setSpeed(bumped);
          this.callbacks.onSpeedTrainerStep?.(bumped);
        }
        this.currentTime = this.loop.start;
        this.lastScheduledTime = this.loop.start - 0.005;
        this.lastMetroBeat = -1;
        this.stopGrainPlayers();
        this.startGrainPlayersAt(this.loop.start);
        this.callbacks.onTimeUpdate(this.currentTime);
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      // End of song
      if (nextTime >= this.duration) {
        this.currentTime = this.duration;
        this.callbacks.onTimeUpdate(this.duration);
        this.pause();
        return;
      }

      this.currentTime = nextTime;
      this.callbacks.onTimeUpdate(this.currentTime);
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private disposeStems(): void {
    this.stems.forEach((rt) => {
      try {
        rt.grainPlayer?.dispose();
        rt.autoSampler?.dispose();
        rt.studioSynth?.dispose();
        rt.drumKick?.dispose();
        rt.drumSnare?.dispose();
        rt.drumHat?.dispose();
        rt.origGain.dispose();
        rt.midiGain.dispose();
      } catch {
        // ignore dispose errors
      }
    });
    this.stems.clear();
  }

  dispose(): void {
    this.stop();
    this.disposeStems();
    this.metroSynth?.dispose();
    this.masterGain?.dispose();
  }
}
