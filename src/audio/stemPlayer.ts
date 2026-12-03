export type RealStemId =
  | 'piano'
  | 'guitar'
  | 'other'
  | 'bass'
  | 'drums'
  | 'lead_melody';

export const REAL_STEM_META: { id: RealStemId; label: string }[] = [
  { id: 'piano', label: 'Piano & Keys' },
  { id: 'guitar', label: 'Guitar' },
  { id: 'other', label: 'Strings, Pads & Synth' },
  { id: 'bass', label: 'Bass' },
  { id: 'drums', label: 'Drums' },
];

export interface StemPlayerStatus {
  hasStems: boolean;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  tempoRate: number;
  loopStartSec: number;
  loopEndSec: number;
  loopEnabled: boolean;
}

type StatusListener = (status: StemPlayerStatus) => void;

export class StemPlayer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private broadcastDest: MediaStreamAudioDestinationNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micGain: GainNode | null = null;

  private elements: Partial<Record<RealStemId, HTMLAudioElement>> = {};
  private singleElement: HTMLAudioElement | null = null;
  private singleObjectUrl: string | null = null;
  private gains: Partial<Record<RealStemId, GainNode>> = {};
  private enabled: Record<RealStemId, boolean> = {
    piano: true,
    guitar: true,
    other: true,
    bass: true,
    drums: true,
    lead_melody: false,
  };
  private volumes: Record<RealStemId, number> = {
    piano: 1.0,
    guitar: 1.0,
    other: 1.0,
    bass: 1.0,
    drums: 1.0,
    lead_melody: 1.15,
  };

  private hasStems = false;
  private tempoRate = 1.0;
  private masterVolume = 0.9;
  private loopStartSec = 0;
  private loopEndSec = 0;
  private loopEnabled = false;
  private rafId: number | null = null;
  private listeners = new Set<StatusListener>();

  private ensureContext(): void {
    if (this.ctx) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;
    this.masterGain.connect(this.ctx.destination);

    this.broadcastDest = this.ctx.createMediaStreamDestination();
    this.masterGain.connect(this.broadcastDest);
  }

  private setPreservesPitch(el: HTMLAudioElement): void {
    const anyEl = el as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    anyEl.preservesPitch = true;
    anyEl.mozPreservesPitch = true;
    anyEl.webkitPreservesPitch = true;
  }

  public subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => this.listeners.delete(listener);
  }

  private emitStatus(): void {
    const status = this.getStatus();
    this.listeners.forEach((fn) => fn(status));
  }

  public getStatus(): StemPlayerStatus {
    const lead = this.singleElement ?? this.elements.drums ?? this.elements.piano;
    return {
      hasStems: this.hasStems,
      isPlaying: Boolean(lead && !lead.paused),
      currentTime: lead?.currentTime ?? 0,
      duration: lead && Number.isFinite(lead.duration) ? lead.duration : 0,
      tempoRate: this.tempoRate,
      loopStartSec: this.loopStartSec,
      loopEndSec: this.loopEndSec,
      loopEnabled: this.loopEnabled,
    };
  }

  public async loadSingleInstrumental(file: File): Promise<void> {
    this.ensureContext();
    this.stop();

    Object.values(this.elements).forEach((el) => {
      if (el) {
        el.pause();
        el.src = '';
      }
    });
    this.elements = {};
    this.gains = {};

    if (this.singleObjectUrl) {
      URL.revokeObjectURL(this.singleObjectUrl);
    }
    this.singleObjectUrl = URL.createObjectURL(file);

    await new Promise<void>((resolve, reject) => {
      if (!this.ctx || !this.masterGain || !this.singleObjectUrl) return resolve();
      const el = new Audio();
      el.crossOrigin = 'anonymous';
      el.preload = 'auto';
      el.src = this.singleObjectUrl;
      el.playbackRate = this.tempoRate;
      this.setPreservesPitch(el);

      const src = this.ctx.createMediaElementSource(el);
      src.connect(this.masterGain);
      this.singleElement = el;

      const onReady = () => {
        window.clearTimeout(fallbackTimer);
        el.removeEventListener('loadedmetadata', onReady);
        el.removeEventListener('canplay', onReady);
        el.removeEventListener('error', onErr);
        resolve();
      };
      const onErr = () => {
        window.clearTimeout(fallbackTimer);
        el.removeEventListener('loadedmetadata', onReady);
        el.removeEventListener('canplay', onReady);
        el.removeEventListener('error', onErr);
        reject(new Error('Failed to load instrumental audio'));
      };
      const fallbackTimer = window.setTimeout(onReady, 5000);
      el.addEventListener('loadedmetadata', onReady);
      el.addEventListener('canplay', onReady);
      el.addEventListener('error', onErr);
      el.load();
    });

    this.hasStems = true;
    this.loopStartSec = 0;
    this.loopEndSec = this.getStatus().duration;
    this.loopEnabled = false;
    this.emitStatus();
  }

  public async loadStems(
    stemUrls: Partial<Record<RealStemId, string>>
  ): Promise<void> {
    this.ensureContext();
    this.stop();

    if (this.singleElement) {
      this.singleElement.pause();
      this.singleElement.src = '';
      this.singleElement = null;
    }
    if (this.singleObjectUrl) {
      URL.revokeObjectURL(this.singleObjectUrl);
      this.singleObjectUrl = null;
    }

    // Clean up old audio elements
    Object.values(this.elements).forEach((el) => {
      if (el) {
        el.pause();
        el.src = '';
      }
    });
    this.elements = {};
    this.gains = {};

    const loadPromises = (Object.keys(stemUrls) as RealStemId[]).map(
      (stemId) =>
        new Promise<void>((resolve, reject) => {
          if (!this.ctx || !this.masterGain) return resolve();
          const el = new Audio();
          el.crossOrigin = 'anonymous';
          el.preload = 'auto';
          el.src = stemUrls[stemId] ?? '';
          el.playbackRate = this.tempoRate;
          this.setPreservesPitch(el);

          const src = this.ctx.createMediaElementSource(el);
          const gain = this.ctx.createGain();
          gain.gain.value = this.enabled[stemId] ? this.volumes[stemId] : 0;
          src.connect(gain);
          gain.connect(this.masterGain);

          this.elements[stemId] = el;
          this.gains[stemId] = gain;

          const onReady = () => {
            window.clearTimeout(fallbackTimer);
            el.removeEventListener('loadedmetadata', onReady);
            el.removeEventListener('canplay', onReady);
            el.removeEventListener('error', onErr);
            resolve();
          };
          const onErr = () => {
            window.clearTimeout(fallbackTimer);
            el.removeEventListener('loadedmetadata', onReady);
            el.removeEventListener('canplay', onReady);
            el.removeEventListener('error', onErr);
            reject(new Error(`Failed to load ${stemId} stem`));
          };
          const fallbackTimer = window.setTimeout(onReady, 5000);
          el.addEventListener('loadedmetadata', onReady);
          el.addEventListener('canplay', onReady);
          el.addEventListener('error', onErr);
          el.load();
        })
    );

    await Promise.all(loadPromises);
    this.hasStems = true;
    this.loopStartSec = 0;
    this.loopEndSec = this.getStatus().duration;
    this.loopEnabled = false;
    this.emitStatus();
  }

  public async play(): Promise<void> {
    if (!this.hasStems || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    const lead = this.singleElement ?? this.elements.drums ?? this.elements.piano;
    const targetTime = lead?.currentTime ?? 0;

    if (this.singleElement) {
      this.singleElement.currentTime = targetTime;
      this.singleElement.playbackRate = this.tempoRate;
      this.setPreservesPitch(this.singleElement);
      await this.singleElement.play();
    } else {
      const plays = Object.values(this.elements).map((el) => {
        if (!el) return Promise.resolve();
        el.currentTime = targetTime;
        el.playbackRate = this.tempoRate;
        this.setPreservesPitch(el);
        return el.play();
      });
      await Promise.all(plays);
    }
    this.startTick();
    this.emitStatus();
  }

  public pause(): void {
    this.singleElement?.pause();
    Object.values(this.elements).forEach((el) => el?.pause());
    this.stopTick();
    this.emitStatus();
  }

  public stop(): void {
    const resetTo = this.loopEnabled ? this.loopStartSec : 0;
    if (this.singleElement) {
      this.singleElement.pause();
      this.singleElement.currentTime = resetTo;
    }
    Object.values(this.elements).forEach((el) => {
      if (el) {
        el.pause();
        el.currentTime = resetTo;
      }
    });
    this.stopTick();
    this.emitStatus();
  }

  public seek(sec: number): void {
    const t = Math.max(0, sec);
    if (this.singleElement) {
      this.singleElement.currentTime = t;
    }
    Object.values(this.elements).forEach((el) => {
      if (el) el.currentTime = t;
    });
    this.emitStatus();
  }

  public setSectionLoop(
    startSec: number,
    endSec: number,
    enabled: boolean,
    jumpAndPlay = true
  ): void {
    this.loopStartSec = Math.max(0, startSec);
    this.loopEndSec = Math.max(this.loopStartSec + 1, endSec);
    this.loopEnabled = enabled;
    if (jumpAndPlay && this.hasStems) {
      this.seek(this.loopStartSec);
      void this.play();
    } else {
      this.emitStatus();
    }
  }

  public setStemEnabled(id: RealStemId, isOn: boolean): void {
    this.enabled[id] = isOn;
    const g = this.gains[id];
    if (g && this.ctx) {
      g.gain.setTargetAtTime(
        isOn ? this.volumes[id] : 0,
        this.ctx.currentTime,
        0.025
      );
    }
  }

  public setStemVolume(id: RealStemId, vol: number): void {
    this.volumes[id] = Math.max(0, Math.min(1.5, vol));
    const g = this.gains[id];
    if (g && this.ctx && this.enabled[id]) {
      g.gain.setTargetAtTime(this.volumes[id], this.ctx.currentTime, 0.025);
    }
  }

  public setTempoRate(rate: number): void {
    this.tempoRate = Math.max(0.65, Math.min(1.4, rate));
    if (this.singleElement) {
      this.singleElement.playbackRate = this.tempoRate;
      this.setPreservesPitch(this.singleElement);
    }
    Object.values(this.elements).forEach((el) => {
      if (el) {
        el.playbackRate = this.tempoRate;
        this.setPreservesPitch(el);
      }
    });
    this.emitStatus();
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1.2, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.masterVolume,
        this.ctx.currentTime,
        0.03
      );
    }
  }

  public attachMic(micStream: MediaStream, micVolume: number): void {
    this.ensureContext();
    if (!this.ctx || !this.broadcastDest) return;
    try {
      this.micSource?.disconnect();
      this.micGain?.disconnect();
    } catch {
      // ignore
    }
    this.micSource = this.ctx.createMediaStreamSource(micStream);
    this.micGain = this.ctx.createGain();
    this.micGain.gain.value = micVolume;
    this.micSource.connect(this.micGain);
    this.micGain.connect(this.broadcastDest);
  }

  public updateMicVolume(micVolume: number): void {
    if (this.micGain && this.ctx) {
      this.micGain.gain.setTargetAtTime(micVolume, this.ctx.currentTime, 0.03);
    }
  }

  public getBroadcastStream(): MediaStream | null {
    return this.broadcastDest?.stream ?? null;
  }

  private startTick(): void {
    this.stopTick();
    const tick = () => {
      const lead = this.singleElement ?? this.elements.drums ?? this.elements.piano;
      if (lead && !lead.paused) {
        if (
          this.loopEnabled &&
          this.loopEndSec > this.loopStartSec &&
          lead.currentTime >= this.loopEndSec
        ) {
          this.seek(this.loopStartSec);
        } else {
          // Keep all stems tightly synced within 40ms
          const t = lead.currentTime;
          Object.values(this.elements).forEach((el) => {
            if (el && el !== lead && Math.abs(el.currentTime - t) > 0.04) {
              el.currentTime = t;
            }
          });
        }
        this.emitStatus();
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopTick(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }
}

export const stemPlayer = new StemPlayer();
