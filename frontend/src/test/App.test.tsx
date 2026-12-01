import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { formatTimecode, getTransposedKeyLabel, midiToPitchName } from '../types';
import { TransportDock } from '../components/TransportDock';
import { StemMixer } from '../components/StemMixer';
import { UploadDropzone } from '../components/UploadDropzone';

describe('Music Theory & Formatting Utilities', () => {
  it('transposes keys cleanly across major and minor modes', () => {
    expect(getTransposedKeyLabel('C', 'major', 0)).toBe('C Major');
    expect(getTransposedKeyLabel('C', 'major', 2)).toBe('D Major');
    expect(getTransposedKeyLabel('C', 'major', 3)).toBe('Eb Major');
    expect(getTransposedKeyLabel('A', 'minor', -2)).toBe('G Minor');
    expect(getTransposedKeyLabel('F', 'major', 12)).toBe('F Major');
  });

  it('formats timecodes and MIDI pitches accurately', () => {
    expect(formatTimecode(0)).toBe('00:00.0');
    expect(formatTimecode(78.46)).toBe('01:18.4');
    expect(midiToPitchName(60)).toBe('C4');
    expect(midiToPitchName(69)).toBe('A4');
  });
});

describe('TransportDock Slow-Down & Transposition Controls', () => {
  it('renders speed presets, BPM scaling, transpose key and Capo', () => {
    const onChangeSpeed = vi.fn();
    const onChangeTranspose = vi.fn();
    render(
      <TransportDock
        isPlaying={false}
        currentTime={18.4}
        duration={60}
        bpm={100}
        baseKey="C"
        baseMode="major"
        speed={0.75}
        transpose={2}
        metronome={false}
        loop={{ enabled: false, start: 0, end: 8 }}
        speedTrainer={false}
        onTogglePlay={vi.fn()}
        onRewind={vi.fn()}
        onChangeSpeed={onChangeSpeed}
        onChangeTranspose={onChangeTranspose}
        onToggleMetronome={vi.fn()}
        onToggleLoop={vi.fn()}
        onToggleSpeedTrainer={vi.fn()}
      />
    );

    expect(screen.getByText('00:18.4')).toBeInTheDocument();
    expect(screen.getByText('75 BPM')).toBeInTheDocument();
    expect(screen.getByText('D Major')).toBeInTheDocument();
    expect(screen.getByText('Capo 2')).toBeInTheDocument();

    fireEvent.click(screen.getByText('50%'));
    expect(onChangeSpeed).toHaveBeenCalledWith(0.5);

    fireEvent.click(screen.getByLabelText('Transpose up 1 semitone'));
    expect(onChangeTranspose).toHaveBeenCalledWith(3);
  });
});

describe('StemMixer Original-Timbre Mode Controls', () => {
  it('switches between Original, Auto-Sample, Studio and Mute/Solo', () => {
    const onChangeTrack = vi.fn();
    render(
      <StemMixer
        stems={[
          {
            name: 'piano',
            label: 'Piano',
            color: '#6366F1',
            midi_program: 0,
            is_drum: false,
            has_audio: true,
            rms_db: -18,
            note_count: 42,
            audio_url: '/api/projects/p1/audio/piano',
            waveform_peaks: [0.2, 0.8, 0.5],
            sampler_map: [{ midi_note: 60, note_name: 'C4', url: '/s/60.wav', rms: 0.4 }],
            sfz_url: '/s/piano.sfz',
          },
        ]}
        mixer={{
          piano: { volume: 0.9, muted: false, solo: false, mode: 'original', blend: 0.5 },
        }}
        activeEditStem="piano"
        onSelectStem={vi.fn()}
        onChangeTrack={onChangeTrack}
      />
    );

    expect(screen.getByText('Piano')).toBeInTheDocument();
    expect(screen.getByText('42 notes')).toBeInTheDocument();
    expect(screen.getByText('1 original timbre samples')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Sampler'));
    expect(onChangeTrack).toHaveBeenCalledWith('piano', { mode: 'autosample' });

    fireEvent.click(screen.getByLabelText('Solo Piano'));
    expect(onChangeTrack).toHaveBeenCalledWith('piano', { solo: true });
  });
});

describe('UploadDropzone', () => {
  it('triggers Studio Demo button and passes custom pre-upload title', () => {
    const onStartDemo = vi.fn();
    const onUpload = vi.fn();
    render(<UploadDropzone onUpload={onUpload} onStartDemo={onStartDemo} isBusy={false} />);
    fireEvent.click(screen.getByText(/Launch Studio Demo Song/i));
    expect(onStartDemo).toHaveBeenCalledTimes(1);

    const titleInput = screen.getByLabelText(/Score & PDF Title/i);
    fireEvent.change(titleInput, { target: { value: 'My Jazz Bass Transcription' } });
    expect((titleInput as HTMLInputElement).value).toBe('My Jazz Bass Transcription');
  });
});
