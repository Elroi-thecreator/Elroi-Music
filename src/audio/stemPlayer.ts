export type RealStemId =
  | 'piano'
  | 'guitar_rhythm'
  | 'guitar_lead'
  | 'other_pad'
  | 'other_strings'
  | 'other_synth'
  | 'bass'
  | 'drums_kick'
  | 'drums_snare'
  | 'drums_cymbals'
  | 'lead_melody';

export type BaseAudioStemId =
  | 'piano'
  | 'guitar'
  | 'other'
  | 'bass'
  | 'drums'
  | 'lead_melody';

export const REAL_STEM_META: {
  id: RealStemId;
  label: string;
  group: 'Keys & Guitars' | 'Strings & Synth' | 'Bass & Drums';
}[] = [
  { id: 'piano', label: 'Piano & Keys', group: 'Keys & Guitars' },
  { id: 'guitar_rhythm', label: 'Rhythm / Acoustic Guitar', group: 'Keys & Guitars' },
  { id: 'guitar_lead', label: 'Lead / Electric Guitar', group: 'Keys & Guitars' },
  { id: 'other_pad', label: 'Warm Pads & Low Strings', group: 'Strings & Synth' },
  { id: 'other_strings', label: 'Orchestral Strings & Brass', group: 'Strings & Synth' },
  { id: 'other_synth', label: 'Synth Shimmer & Bells', group: 'Strings & Synth' },
  { id: 'bass', label: 'Bass Guitar', group: 'Bass & Drums' },
  { id: 'drums_kick', label: 'Kick Drum', group: 'Bass & Drums' },
  { id: 'drums_snare', label: 'Snare & Toms', group: 'Bass & Drums' },
  { id: 'drums_cymbals', label: 'Hi-Hats & Cymbals', group: 'Bass & Drums' },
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

  private elements: Partial<Record<BaseAudioStemId, HTMLAudioElement>> = {};
  private singleElement: HTMLAudioElement | null = null;
  private singleObjectUrl: string | null = null;
  private gains: Partial<Record<RealStemId, GainNode>> = {};

  private enabled: Record<RealStemId, boolean> = {
    piano: true,
    guitar_rhythm: true,
    guitar_lead: true,
    other_pad: true,
    other_strings: true,
    other_synth: true,
    bass: true,
    drums_kick: true,
    drums_snare: true,
    drums_cymbals: true,
    lead_melody: false,
  };

  private volumes: Record<RealStemId, number> = {
    piano: 1.0,
    guitar_rhythm: 1.0,
    guitar_lead: 1.0,
    other_pad: 1.0,
    other_strings: 1.0,
    other_synth: 1.0,
    bass: 1.0,
    drums_kick: 1.0,
    drums_snare: 1.0,
    drums_cymbals: 1.0,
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
    const lead =
      this.singleElement ?? this.elements.drums ?? this.elements.piano;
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
      if (!this.ctx || !this.masterGain || !this.singleObjectUrl) {
        return resolve();
      }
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

  private wireSubBands(
    baseId: BaseAudioStemId,
    src: MediaElementAudioSourceNode
  ): void {
    if (!this.ctx || !this.masterGain) return;

    const addDirect = (id: RealStemId) => {
      if (!this.ctx || !this.masterGain) return;
      const g = this.ctx.createGain();
      g.gain.value = this.enabled[id] ? this.volumes[id] : 0;
      src.connect(g);
      g.connect(this.masterGain);
      this.gains[id] = g;
    };

    const addLow = (id: RealStemId, cutoffHz: number) => {
      if (!this.ctx || !this.masterGain) return;
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoffHz;
      f.Q.value = 0.707;
      const g = this.ctx.createGain();
      g.gain.value = this.enabled[id] ? this.volumes[id] : 0;
      src.connect(f);
      f.connect(g);
      g.connect(this.masterGain);
      this.gains[id] = g;
    };

    const addBand = (id: RealStemId, lowHz: number, highHz: number) => {
      if (!this.ctx || !this.masterGain) return;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = lowHz;
      hp.Q.value = 0.707;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = highHz;
      lp.Q.value = 0.707;
      const g = this.ctx.createGain();
      g.gain.value = this.enabled[id] ? this.volumes[id] : 0;
      src.connect(hp);
      hp.connect(lp);
      lp.connect(g);
      g.connect(this.masterGain);
      this.gains[id] = g;
    };

    const addHigh = (id: RealStemId, cutoffHz: number) => {
      if (!this.ctx || !this.masterGain) return;
      const f = this.ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = cutoffHz;
      f.Q.value = 0.707;
      const g = this.ctx.createGain();
      g.gain.value = this.enabled[id] ? this.volumes[id] : 0;
      src.connect(f);
      f.connect(g);
      g.connect(this.masterGain);
      this.gains[id] = g;
    };

    if (baseId === 'piano') {
      addDirect('piano');
    } else if (baseId === 'bass') {
      addDirect('bass');
    } else if (baseId === 'lead_melody') {
      addDirect('lead_melody');
    } else if (baseId === 'guitar') {
      addLow('guitar_rhythm', 1800);
      addHigh('guitar_lead', 1800);
    } else if (baseId === 'other') {
      addLow('other_pad', 450);
      addBand('other_strings', 450, 2800);
      addHigh('other_synth', 2800);
    } else if (baseId === 'drums') {
      addLow('drums_kick', 120);
      addBand('drums_snare', 120, 4000);
      addHigh('drums_cymbals', 4000);
    }
  }

  public async loadStems(
    stemUrls: Partial<Record<BaseAudioStemId, string>>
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

    Object.values(this.elements).forEach((el) => {
      if (el) {
        el.pause();
        el.src = '';
      }
    });
    this.elements = {};
    this.gains = {};

    const loadPromises = (Object.keys(stemUrls) as BaseAudioStemId[]).map(
      (baseId) =>
        new Promise<void>((resolve, reject) => {
          if (!this.ctx || !this.masterGain) return resolve();
          const el = new Audio();
          el.crossOrigin = 'anonymous';
          el.preload = 'auto';
          el.src = stemUrls[baseId] ?? '';
          el.playbackRate = this.tempoRate;
          this.setPreservesPitch(el);

          const src = this.ctx.createMediaElementSource(el);
          this.wireSubBands(baseId, src);
          this.elements[baseId] = el;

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
            reject(new Error(`Failed to load ${baseId} stem`));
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
    const lead =
      this.singleElement ?? this.elements.drums ?? this.elements.piano;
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
    this.masterVolume = Math.max(0, Math.min(1.5, vol));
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
      const lead =
        this.singleElement ?? this.elements.drums ?? this.elements.piano;
      if (lead && !lead.paused) {
        if (
          this.loopEnabled &&
          this.loopEndSec > this.loopStartSec &&
          lead.currentTime >= this.loopEndSec
        ) {
          this.seek(this.loopStartSec);
        } else {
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
