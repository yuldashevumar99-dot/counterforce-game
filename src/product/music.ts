const MUSIC_URL = `${import.meta.env.BASE_URL}assets/audio/sb_intervention_nomelody.mp3`;
const ENABLED_KEY = 'counterforce.music.enabled';
const VOLUME_KEY = 'counterforce.music.volume';
const DEFAULT_VOLUME = 0.16;

function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function persist(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* Private browsing may disable storage. */ }
}

function clampVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.max(0, Math.min(0.6, volume)) : DEFAULT_VOLUME;
}

export interface BackgroundMusicStats {
  playing: boolean;
  enabled: boolean;
  masterEnabled: boolean;
  volume: number;
  currentTime: number;
  duration: number;
  readyState: number;
  error: string | null;
}

/** Licensed, non-diegetic score: independent of simulation time and permitted world events. */
export class BackgroundMusic {
  private audio: HTMLAudioElement | null = null;
  private musicEnabled = stored(ENABLED_KEY) !== 'false';
  private musicVolume = DEFAULT_VOLUME;
  private masterEnabled = true;
  private hidden = typeof document !== 'undefined' && document.hidden;
  private unlocked = false;
  private disposed = false;
  private playPending = false;
  private lastError: string | null = null;

  private readonly onError = (): void => {
    const error = this.audio?.error;
    this.lastError = error ? `Music could not load (media error ${error.code}).` : 'Music could not load.';
  };

  constructor() {
    const savedVolume = stored(VOLUME_KEY);
    if (savedVolume !== null) this.musicVolume = clampVolume(Number(savedVolume));
  }

  get enabled(): boolean { return this.musicEnabled; }
  get volume(): number { return this.musicVolume; }

  get stats(): BackgroundMusicStats {
    return {
      playing: Boolean(this.audio && !this.audio.paused && !this.audio.ended && this.audio.readyState >= 2),
      enabled: this.musicEnabled,
      masterEnabled: this.masterEnabled,
      volume: this.musicVolume,
      currentTime: this.audio?.currentTime ?? 0,
      duration: Number.isFinite(this.audio?.duration) ? this.audio!.duration : 0,
      readyState: this.audio?.readyState ?? 0,
      error: this.lastError,
    };
  }

  /** Call directly from a user gesture. A blocked or unavailable player cannot interrupt the game. */
  unlock(): void {
    if (this.disposed) return;
    this.unlocked = true;
    this.sync();
  }

  enable(enabled: boolean): void {
    if (this.disposed) return;
    this.musicEnabled = enabled;
    persist(ENABLED_KEY, String(enabled));
    this.sync();
  }

  setMasterEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.masterEnabled = enabled;
    this.sync();
  }

  setVolume(volume: number): void {
    if (this.disposed) return;
    this.musicVolume = clampVolume(volume);
    persist(VOLUME_KEY, String(this.musicVolume));
    this.sync();
  }

  suspend(hidden: boolean): void {
    if (this.disposed) return;
    this.hidden = hidden;
    this.sync();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.audio) {
      this.audio.pause();
      this.audio.removeEventListener('error', this.onError);
      this.audio.removeAttribute('src');
      this.audio.load();
      this.audio = null;
    }
  }

  private shouldPlay(): boolean {
    return !this.disposed && this.unlocked && this.musicEnabled && this.masterEnabled && !this.hidden && this.musicVolume > 0;
  }

  private sync(): void {
    try {
      if (!this.shouldPlay()) {
        this.audio?.pause();
        return;
      }
      if (!this.audio) {
        // No asset request until the first enabled user interaction. One element preserves playback position.
        this.audio = new Audio();
        this.audio.preload = 'none';
        this.audio.loop = true;
        this.audio.addEventListener('error', this.onError);
        this.audio.src = MUSIC_URL;
      }
      this.audio.volume = this.musicVolume;
      if (this.playPending || !this.audio.paused) return;
      this.playPending = true;
      void this.audio.play().then(() => {
        this.playPending = false;
        if (!this.shouldPlay()) this.audio?.pause();
        else if (this.audio?.paused) this.sync();
        if (!this.disposed) this.lastError = null;
      }).catch((error: unknown) => {
        this.playPending = false;
        if (this.disposed) return;
        // A rapid mute/unmute can abort a pending play. Resume once, from the final preference.
        if (error instanceof DOMException && error.name === 'AbortError') {
          if (this.shouldPlay()) this.sync();
          return;
        }
        this.lastError = error instanceof Error ? error.message : 'Music playback is unavailable.';
      });
    } catch (error) {
      this.playPending = false;
      this.lastError = error instanceof Error ? error.message : 'Music playback is unavailable.';
    }
  }
}
