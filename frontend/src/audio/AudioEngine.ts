import * as Tone from 'tone';
import { api, resolveApiUrl } from '../api/client';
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
  baseAudioUrl: string | null;
  audioEl: HTMLAudioElement | null;
  mediaSource: MediaElementAudioSourceNode | null;
  origGainNode: GainNode | null;
  midiGain: Tone.Gain;
  autoSampler: Tone.Sampler | null;
  autoSamplerReady: boolean;
  studioSynth: Tone.PolySynth | null;
  drumKick?: Tone.MembraneSynth;
  drumSnare?: Tone.NoiseSynth;
  drumHat?: Tone.MetalSynth;
  loadedTranspose: number;
}

export interface PlaybackCallbacks {
  onTimeUpdate: (timeSec: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onSpeedTrainerStep?: (newSpeed: number) => void;
}

/**
 * Silky-smooth multi-stem Studio AudioEngine:
 * - Uses native streaming HTMLAudioElement (preservesPitch = true) routed through WebAudio GainNodes
 *   for 0-glitch, artifact-free playback & slow-down (25%-150%) even on 5-minute recordings.
 * - Uses C++ Rubber Band R3 DSP from the local backend whenever transpose != 0 (cached on disk).
 * - Runs Original-Timbre Tone.Sampler & Studio Synths in tight lockstep with throttled UI clock updates.
 */
export class StudioAudioEngine {
  private stems = new Map<string, StemRuntime>();
  private notesByStem: Record<string, NoteEvent[]> = {};
  private mixer: Record<string, TrackMixerState> = {};
  private masterGain: Tone.Gain | null = null;
  private nativeMasterGain: GainNode | null = null;
  private metroSynth: Tone.Synth | null = null;

  private projectId: string | null = null;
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
  private lastUiEmitPerf = 0;
  private lastScheduledTime = -0.05;
  private lastMetroBeat = -1;
  private rafId: number | null = null;
  private callbacks: PlaybackCallbacks;
  private transposeSeq = 0;

  constructor(callbacks: PlaybackCallbacks) {
    this.callbacks = callbacks;
  }

  private getRawContext(): AudioContext {
    return Tone.getContext().rawContext as AudioContext;
  }

  private ensureMaster(): { toneMaster: Tone.Gain; nativeMaster: GainNode } {
    const rawCtx = this.getRawContext();
    if (!this.nativeMasterGain) {
      this.nativeMasterGain = rawCtx.createGain();
      this.nativeMasterGain.gain.value = 0.92;
      this.nativeMasterGain.connect(rawCtx.destination);
    }
    if (!this.masterGain) {
      this.masterGain = new Tone.Gain(0.92).toDestination();
    }
    if (!this.metroSynth) {
      this.metroSynth = new Tone.Synth({
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.002, decay: 0.04, sustain: 0, release: 0.02 },
      }).connect(this.masterGain);
      this.metroSynth.volume.value = -8;
    }
    return { toneMaster: this.masterGain, nativeMaster: this.nativeMasterGain };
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

  private configureAudioElement(el: HTMLAudioElement, speed: number): void {
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.playbackRate = speed;
    // Enable native browser pitch-preserving WSOLA time stretching
    const anyEl = el as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    anyEl.preservesPitch = true;
    anyEl.mozPreservesPitch = true;
    anyEl.webkitPreservesPitch = true;
  }

  async loadProject(project: ProjectDetail, initialMixer: Record<string, TrackMixerState>): Promise<void> {
    if (this.projectId === project.id) {
      this.notesByStem = project.notes;
      this.bpm = project.bpm;
      this.duration = project.duration;
      this.mixer = initialMixer;
      this.applyMixerGains();
      return;
    }

    this.stop();
    this.disposeStems();

    this.projectId = project.id;
    this.duration = project.duration;
    this.bpm = project.bpm;
    this.notesByStem = project.notes;
    this.mixer = initialMixer;
    this.currentTime = 0;

    const { toneMaster, nativeMaster } = this.ensureMaster();
    const rawCtx = this.getRawContext();

    for (const s of project.stems) {
      if (!s.has_audio && s.note_count === 0) continue;

      const midiGain = new Tone.Gain(0).connect(toneMaster);
      const synths = this.createStudioSynth(s.name, midiGain);

      let audioEl: HTMLAudioElement | null = null;
      let mediaSource: MediaElementAudioSourceNode | null = null;
      let origGainNode: GainNode | null = null;

      if (s.has_audio && s.audio_url) {
        audioEl = new Audio(resolveApiUrl(s.audio_url));
        this.configureAudioElement(audioEl, this.speed);
        try {
          mediaSource = rawCtx.createMediaElementSource(audioEl);
          origGainNode = rawCtx.createGain();
          origGainNode.gain.value = 0;
          mediaSource.connect(origGainNode);
          origGainNode.connect(nativeMaster);
        } catch (err) {
          console.warn(`WebAudio routing fallback for ${s.name}:`, err);
        }
      }

      const rt: StemRuntime = {
        name: s.name,
        isDrum: s.is_drum,
        baseAudioUrl: s.audio_url,
        audioEl,
        mediaSource,
        origGainNode,
        midiGain,
        autoSampler: null,
        autoSamplerReady: false,
        studioSynth: synths.studioSynth || null,
        drumKick: synths.drumKick,
        drumSnare: synths.drumSnare,
        drumHat: synths.drumHat,
        loadedTranspose: 0,
      };

      // Load Original-Timbre Auto-Sampler WAV slices asynchronously without blocking playback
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
    }

    this.applyMixerGains();
  }

  updateNotes(notesByStem: Record<string, NoteEvent[]>): void {
    this.notesByStem = notesByStem;
  }

  updateBpm(bpm: number): void {
    this.bpm = bpm;
  }

  getCurrentTime(): number {
    if (this.isPlaying) {
      const primary = this.getPrimaryAudioEl();
      if (primary && !primary.paused && !Number.isNaN(primary.currentTime)) {
        return primary.currentTime;
      }
    }
    return this.currentTime;
  }

  setMixer(mixer: Record<string, TrackMixerState>): void {
    this.mixer = mixer;
    this.applyMixerGains();
  }

  setMasterVolume(vol: number): void {
    const v = Math.max(0, Math.min(1.3, vol));
    if (this.masterGain) {
      this.masterGain.gain.rampTo(v, 0.04);
    }
    if (this.nativeMasterGain) {
      this.nativeMasterGain.gain.setTargetAtTime(v, this.getRawContext().currentTime, 0.02);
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
      if (rt.audioEl) {
        this.configureAudioElement(rt.audioEl, this.speed);
      }
    });
  }

  async setTranspose(semitones: number): Promise<void> {
    const nextShift = Math.max(-12, Math.min(12, Math.round(semitones)));
    if (nextShift === this.transpose) return;
    this.transpose = nextShift;

    const seq = ++this.transposeSeq;
    const pid = this.projectId;
    if (!pid) return;

    const wasPlaying = this.isPlaying;
    const resumePos = this.currentTime;

    // Swap non-drum stem URLs to backend Rubber Band R3 studio pitch-shifted WAVs (cached on disk!)
    const swaps: Promise<void>[] = [];
    this.stems.forEach((rt) => {
      if (!rt.audioEl || !rt.baseAudioUrl || rt.isDrum || rt.loadedTranspose === nextShift) return;
      const targetUrl =
        nextShift === 0
          ? resolveApiUrl(rt.baseAudioUrl)
          : api.exportAudioUrl(pid, { stem: rt.name, tempoRatio: 1.0, transpose: nextShift });

      swaps.push(
        new Promise<void>((resolve) => {
          const el = rt.audioEl!;
          const onReady = () => {
            el.removeEventListener('canplay', onReady);
            el.removeEventListener('error', onReady);
            rt.loadedTranspose = nextShift;
            resolve();
          };
          el.pause();
          el.addEventListener('canplay', onReady, { once: true });
          el.addEventListener('error', onReady, { once: true });
          el.src = targetUrl;
          this.configureAudioElement(el, this.speed);
          el.load();
        })
      );
    });

    if (swaps.length > 0) {
      await Promise.all(swaps);
      if (seq !== this.transposeSeq) return;
      if (wasPlaying) {
        this.syncAudioElementsTo(resumePos, true);
      }
    }
  }

  private applyMixerGains(): void {
    const anySolo = Object.values(this.mixer).some((m) => m.solo);
    const rawNow = this.getRawContext().currentTime;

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

      if (rt.origGainNode) {
        rt.origGainNode.gain.setTargetAtTime(origV, rawNow, 0.015);
      } else if (rt.audioEl) {
        rt.audioEl.volume = Math.max(0, Math.min(1, origV));
      }
      rt.midiGain.gain.rampTo(midiV, 0.03);
    });
  }

  private getPrimaryAudioEl(): HTMLAudioElement | null {
    for (const rt of this.stems.values()) {
      if (rt.audioEl && rt.audioEl.readyState >= 2) return rt.audioEl;
    }
    return null;
  }

  private syncAudioElementsTo(posSec: number, shouldPlay: boolean): void {
    const clamped = Math.max(0, Math.min(Math.max(0, this.duration - 0.05), posSec));
    this.stems.forEach((rt) => {
      if (!rt.audioEl) return;
      try {
        rt.audioEl.currentTime = clamped;
        this.configureAudioElement(rt.audioEl, this.speed);
        if (shouldPlay) {
          const p = rt.audioEl.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } else {
          rt.audioEl.pause();
        }
      } catch {
        // ignore media not-ready race
      }
    });
  }

  async play(fromTime?: number): Promise<void> {
    await Tone.start();
    const rawCtx = this.getRawContext();
    if (rawCtx.state === 'suspended') {
      await rawCtx.resume();
    }

    if (fromTime !== undefined) {
      this.currentTime = Math.max(0, Math.min(this.duration, fromTime));
    }
    if (this.currentTime >= this.duration - 0.08) {
      this.currentTime = this.loop.enabled ? this.loop.start : 0;
    }

    this.applyMixerGains();
    this.syncAudioElementsTo(this.currentTime, true);

    this.isPlaying = true;
    this.lastTickPerf = performance.now();
    this.lastUiEmitPerf = 0;
    this.lastScheduledTime = this.currentTime - 0.005;
    this.lastMetroBeat = -1;
    this.callbacks.onPlayStateChange(true);
    this.startLoop();
  }

  pause(): void {
    this.isPlaying = false;
    this.stems.forEach((rt) => {
      rt.audioEl?.pause();
      try {
        rt.studioSynth?.releaseAll();
      } catch {
        // ignore
      }
    });
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.callbacks.onPlayStateChange(false);
  }

  stop(): void {
    this.pause();
    this.currentTime = this.loop.enabled ? this.loop.start : 0;
    this.syncAudioElementsTo(this.currentTime, false);
    this.callbacks.onTimeUpdate(this.currentTime);
  }

  seek(timeSec: number): void {
    const clamped = Math.max(0, Math.min(this.duration, timeSec));
    this.currentTime = clamped;
    this.callbacks.onTimeUpdate(clamped);
    this.syncAudioElementsTo(clamped, this.isPlaying);
    this.lastTickPerf = performance.now();
    this.lastScheduledTime = clamped - 0.005;
    this.lastMetroBeat = -1;
  }

  async previewNote(stemName: string, pitch: number, velocity = 95): Promise<void> {
    await Tone.start();
    const rt = this.stems.get(stemName);
    if (!rt) return;
    const mode = this.mixer[stemName]?.mode || 'autosample';
    const shifted = rt.isDrum ? pitch : Math.max(21, Math.min(108, pitch + this.transpose));
    // Ensure midiGain is temporarily audible if user previews in Original mode
    const m = this.mixer[stemName];
    if (m?.mode === 'original') {
      rt.midiGain.gain.rampTo(0.85, 0.01);
    }
    this.triggerStemNote(rt, mode === 'original' ? 'autosample' : mode, shifted, 0.35, velocity / 127);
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

    if ((mode === 'autosample' || mode === 'blend') && rt.autoSampler && rt.autoSamplerReady) {
      try {
        rt.autoSampler.triggerAttackRelease(midiToPitchName(pitch), clampedDur, Tone.now(), v);
        return;
      } catch {
        // fall through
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
        rt.studioSynth.triggerAttackRelease(midiToPitchName(pitch), clampedDur, Tone.now(), v);
      } catch {
        // ignore polyphony limit
      }
    }
  }

  private startLoop(): void {
    const tick = () => {
      if (!this.isPlaying) return;
      const nowPerf = performance.now();
      const dtReal = (nowPerf - this.lastTickPerf) / 1000;
      this.lastTickPerf = nowPerf;

      // Follow hardware audio element clock if active (eliminates drift & stutter!)
      const primary = this.getPrimaryAudioEl();
      const nextTime =
        primary && !primary.paused && !Number.isNaN(primary.currentTime)
          ? primary.currentTime
          : this.currentTime + dtReal * this.speed;

      // Keep any secondary stems gently aligned only if drift exceeds 120ms
      if (primary && !primary.paused) {
        this.stems.forEach((rt) => {
          if (rt.audioEl && rt.audioEl !== primary && !rt.audioEl.paused) {
            if (Math.abs(rt.audioEl.currentTime - nextTime) > 0.12) {
              rt.audioEl.currentTime = nextTime;
            }
          }
        });
      }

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
          this.metroSynth.triggerAttackRelease(
            isDownbeat ? 'C6' : 'G5',
            '32n',
            Tone.now(),
            isDownbeat ? 0.8 : 0.45
          );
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
        this.syncAudioElementsTo(this.loop.start, true);
        this.callbacks.onTimeUpdate(this.currentTime);
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      // End of song
      if (nextTime >= this.duration - 0.04) {
        this.currentTime = this.duration;
        this.callbacks.onTimeUpdate(this.duration);
        this.pause();
        return;
      }

      this.currentTime = nextTime;

      // Throttle React UI updates to ~12fps (every 80ms) so big scores never stutter!
      if (nowPerf - this.lastUiEmitPerf >= 80) {
        this.lastUiEmitPerf = nowPerf;
        this.callbacks.onTimeUpdate(this.currentTime);
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private disposeStems(): void {
    this.stems.forEach((rt) => {
      try {
        if (rt.audioEl) {
          rt.audioEl.pause();
          rt.audioEl.src = '';
        }
        rt.mediaSource?.disconnect();
        rt.origGainNode?.disconnect();
        rt.autoSampler?.dispose();
        rt.studioSynth?.dispose();
        rt.drumKick?.dispose();
        rt.drumSnare?.dispose();
        rt.drumHat?.dispose();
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
    this.nativeMasterGain?.disconnect();
  }
}
