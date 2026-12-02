import type { NoteEvent, ProjectDetail, ProjectMetadata } from '../types';

// Configurable API base URL so the exact same React app can be packaged into a native Android APK via Capacitor
export const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';

export function resolveApiUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return `${API_BASE}${path}`;
}

async function handleJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) msg = body.detail;
    } catch {
      // ignore non-json error
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  async health(): Promise<{ status: string; engines: Record<string, boolean> }> {
    const res = await fetch(resolveApiUrl('/api/health'));
    return handleJson(res);
  },

  async listProjects(): Promise<ProjectMetadata[]> {
    const res = await fetch(resolveApiUrl('/api/projects'));
    return handleJson(res);
  },

  async getProject(id: string): Promise<ProjectDetail> {
    const res = await fetch(resolveApiUrl(`/api/projects/${id}`));
    return handleJson(res);
  },

  async deleteProject(id: string): Promise<void> {
    const res = await fetch(resolveApiUrl(`/api/projects/${id}`), { method: 'DELETE' });
    if (!res.ok) throw new Error(`Failed to delete project (${res.status})`);
  },

  async uploadAudio(
    file: File,
    title?: string,
    useDemucs = true,
    soloInstrument: string = 'auto'
  ): Promise<ProjectMetadata> {
    const form = new FormData();
    form.append('file', file);
    if (title) form.append('title', title);
    form.append('use_demucs', String(useDemucs));
    form.append('solo_instrument', soloInstrument);
    const res = await fetch(resolveApiUrl('/api/projects/upload'), {
      method: 'POST',
      body: form,
    });
    return handleJson(res);
  },

  async createDemo(): Promise<ProjectDetail> {
    const res = await fetch(resolveApiUrl('/api/projects/demo'), { method: 'POST' });
    return handleJson(res);
  },

  subscribeEvents(
    projectId: string,
    onProgress: (ev: { status: string; progress: number; stage: string; error?: string | null }) => void,
    onError?: () => void
  ): EventSource {
    const es = new EventSource(resolveApiUrl(`/api/projects/${projectId}/events`));
    es.onmessage = (e) => {
      try {
        const parsed = JSON.parse(e.data);
        onProgress(parsed);
        if (parsed.status === 'ready' || parsed.status === 'error') {
          es.close();
        }
      } catch {
        // ignore malformed chunk
      }
    };
    es.onerror = () => {
      es.close();
      onError?.();
    };
    return es;
  },

  async getMusicXML(
    projectId: string,
    opts: { stems?: string[]; transpose?: number; quantize?: string; chords?: boolean }
  ): Promise<string> {
    const params = new URLSearchParams();
    if (opts.stems && opts.stems.length > 0) params.set('stems', opts.stems.join(','));
    if (opts.transpose !== undefined) params.set('transpose', String(opts.transpose));
    if (opts.quantize) params.set('quantize', opts.quantize);
    if (opts.chords !== undefined) params.set('chords', String(opts.chords));
    const res = await fetch(resolveApiUrl(`/api/projects/${projectId}/musicxml?${params.toString()}`));
    if (!res.ok) throw new Error(`Failed to load MusicXML (${res.status})`);
    return res.text();
  },

  async updateNotes(projectId: string, stem: string, notes: NoteEvent[]): Promise<ProjectDetail> {
    const res = await fetch(resolveApiUrl(`/api/projects/${projectId}/notes`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stem, notes }),
    });
    return handleJson(res);
  },

  async cleanOvertones(projectId: string): Promise<ProjectDetail> {
    const res = await fetch(resolveApiUrl(`/api/projects/${projectId}/clean`), {
      method: 'POST',
    });
    return handleJson(res);
  },

  async updateSettings(
    projectId: string,
    settings: Partial<{
      title: string;
      bpm: number;
      time_signature: string;
      quantize_grid: '1/4' | '1/8' | '1/16' | '1/32';
      transpose_semitones: number;
      include_chords: boolean;
    }>
  ): Promise<ProjectDetail> {
    const res = await fetch(resolveApiUrl(`/api/projects/${projectId}/settings`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    return handleJson(res);
  },

  exportPdfUrl(
    projectId: string,
    opts: { stems?: string[]; transpose?: number; quantize?: string; chords?: boolean; title?: string }
  ): string {
    const params = new URLSearchParams();
    if (opts.stems && opts.stems.length > 0) params.set('stems', opts.stems.join(','));
    if (opts.transpose !== undefined) params.set('transpose', String(opts.transpose));
    if (opts.quantize) params.set('quantize', opts.quantize);
    if (opts.chords !== undefined) params.set('chords', String(opts.chords));
    if (opts.title && opts.title.trim()) params.set('title', opts.title.trim());
    return resolveApiUrl(`/api/projects/${projectId}/export/pdf?${params.toString()}`);
  },

  exportMidiUrl(
    projectId: string,
    opts: { stems?: string[]; transpose?: number; quantized?: boolean }
  ): string {
    const params = new URLSearchParams();
    if (opts.stems && opts.stems.length > 0) params.set('stems', opts.stems.join(','));
    if (opts.transpose !== undefined) params.set('transpose', String(opts.transpose));
    if (opts.quantized !== undefined) params.set('quantized', String(opts.quantized));
    return resolveApiUrl(`/api/projects/${projectId}/export/midi?${params.toString()}`);
  },

  exportMusicXmlUrl(projectId: string, opts: { stems?: string[]; transpose?: number }): string {
    const params = new URLSearchParams();
    if (opts.stems && opts.stems.length > 0) params.set('stems', opts.stems.join(','));
    if (opts.transpose !== undefined) params.set('transpose', String(opts.transpose));
    return resolveApiUrl(`/api/projects/${projectId}/export/musicxml?${params.toString()}`);
  },

  exportAudioUrl(
    projectId: string,
    opts: { stem: string; tempoRatio: number; transpose: number }
  ): string {
    const params = new URLSearchParams({
      stem: opts.stem,
      tempo_ratio: String(opts.tempoRatio),
      transpose: String(opts.transpose),
    });
    return resolveApiUrl(`/api/projects/${projectId}/export/audio?${params.toString()}`);
  },

  exportBundleUrl(projectId: string, opts: { tempoRatio: number; transpose: number }): string {
    const params = new URLSearchParams({
      tempo_ratio: String(opts.tempoRatio),
      transpose: String(opts.transpose),
    });
    return resolveApiUrl(`/api/projects/${projectId}/export/bundle?${params.toString()}`);
  },
};
