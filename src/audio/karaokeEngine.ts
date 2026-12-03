export interface KaraokeStems {
  keysAndStrings: boolean;
  bass: boolean;
  drums: boolean;
}

export interface KaraokeStatus {
  hasTrack: boolean;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  tempoRate: number;
  loopStartSec: number;
  loopEndSec: number;
  loopEnabled: boolean;
}

type KaraokeListener = (status: KaraokeStatus) => void;

export class KaraokeEngine {
  private ctx: AudioContext | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private objectUrl: string | null = null;

  private masterGain: GainNode | null = null;
  private keysGain: GainNode | null = null;
  private bassGain: GainNode | null = null;
  private drumsGain: GainNode | null = null;

  private broadcastDest: MediaStreamAudioDestinationNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micGain: GainNode | null = null;

  private stems: KaraokeStems = {
    keysAndStrings: true,
    bass: true,
    drums: true,
  };

  private tempoRate = 1.0;
  private musicVolume = 0.85;
  private loopStartSec = 0;
  private loopEndSec = 0;
  private loopEnabled = false;
  private rafId: number | null = null;
  private listeners = new Set<KaraokeListener>();

  private initGraph(): void {
    if (this.ctx && this.audioEl) return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.ctx = new AudioCtx();

    this.audioEl = new Audio();
    this.audioEl.crossOrigin = 'anonymous';
    this.setPreservesPitch(this.audioEl);

    this.sourceNode = this.ctx.createMediaElementSource(this.audioEl);
    const splitter = this.ctx.createChannelSplitter(2);
    this.sourceNode.connect(splitter);

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.musicVolume;
    this.masterGain.connect(this.ctx.destination);

    this.broadcastDest = this.ctx.createMediaStreamDestination();
    this.masterGain.connect(this.broadcastDest);

    // Mid = 0.5 * (L + R)
    const midSum = this.ctx.createGain();
    midSum.gain.value = 0.5;
    splitter.connect(midSum, 0);
    splitter.connect(midSum, 1);

    // 1. BASS STEM (Cascaded steep < 115 Hz from Mid so zero vocal fundamental leaks)
    const bassFilter1 = this.ctx.createBiquadFilter();
    bassFilter1.type = 'lowpass';
    bassFilter1.frequency.value = 115;
    bassFilter1.Q.value = 0.707;
    const bassFilter2 = this.ctx.createBiquadFilter();
    bassFilter2.type = 'lowpass';
    bassFilter2.frequency.value = 115;
    bassFilter2.Q.value = 0.707;

    this.bassGain = this.ctx.createGain();
    this.bassGain.gain.value = this.stems.bass ? 1.25 : 0;
    midSum.connect(bassFilter1);
    bassFilter1.connect(bassFilter2);
    bassFilter2.connect(this.bassGain);
    this.bassGain.connect(this.masterGain);

    // 2. KEYS, GUITARS & STRINGS STEM (Stereo Side: L-R and R-L cancels center vocals completely)
    // Plus gentle stereo vocal-reverb attenuation (700Hz - 2.8kHz) so choir/reverb tails don't leak
    const invR = this.ctx.createGain();
    invR.gain.value = -1;
    splitter.connect(invR, 1);

    const invL = this.ctx.createGain();
    invL.gain.value = -1;
    splitter.connect(invL, 0);

    const sideL = this.ctx.createGain();
    sideL.gain.value = 1.0;
    splitter.connect(sideL, 0);
    invR.connect(sideL);

    const sideR = this.ctx.createGain();
    sideR.gain.value = 1.0;
    splitter.connect(sideR, 1);
    invL.connect(sideR);

    const stereoMerger = this.ctx.createChannelMerger(2);
    sideL.connect(stereoMerger, 0, 0);
    sideR.connect(stereoMerger, 0, 1);

    const vocalReverbCut = this.ctx.createBiquadFilter();
    vocalReverbCut.type = 'peaking';
    vocalReverbCut.frequency.value = 1350;
    vocalReverbCut.Q.value = 0.75;
    vocalReverbCut.gain.value = -6.5;

    this.keysGain = this.ctx.createGain();
    this.keysGain.gain.value = this.stems.keysAndStrings ? 1.05 : 0;
    stereoMerger.connect(vocalReverbCut);
    vocalReverbCut.connect(this.keysGain);
    this.keysGain.connect(this.masterGain);

    // 3. DRUMS & PERCUSSION STEM (Sub-kick 50-100Hz + Ultra-high cymbal air > 7.8kHz, avoiding vocal consonants)
    const kickBp = this.ctx.createBiquadFilter();
    kickBp.type = 'bandpass';
    kickBp.frequency.value = 78;
    kickBp.Q.value = 1.6;

    const hatHp = this.ctx.createBiquadFilter();
    hatHp.type = 'highpass';
    hatHp.frequency.value = 7800;
    hatHp.Q.value = 0.8;

    this.drumsGain = this.ctx.createGain();
    this.drumsGain.gain.value = this.stems.drums ? 0.95 : 0;
    midSum.connect(kickBp);
    midSum.connect(hatHp);
    kickBp.connect(this.drumsGain);
    hatHp.connect(this.drumsGain);
    this.drumsGain.connect(this.masterGain);

    this.audioEl.addEventListener('ended', () => {
      this.emitStatus();
    });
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

  public subscribe(listener: KaraokeListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => this.listeners.delete(listener);
  }

  private emitStatus(): void {
    const status = this.getStatus();
    this.listeners.forEach((fn) => fn(status));
  }

  public getStatus(): KaraokeStatus {
    return {
      hasTrack: Boolean(this.objectUrl),
      isPlaying: Boolean(this.audioEl && !this.audioEl.paused),
      currentTime: this.audioEl?.currentTime ?? 0,
      duration:
        this.audioEl && Number.isFinite(this.audioEl.duration)
          ? this.audioEl.duration
          : 0,
      tempoRate: this.tempoRate,
      loopStartSec: this.loopStartSec,
      loopEndSec: this.loopEndSec,
      loopEnabled: this.loopEnabled,
    };
  }

  public async loadFile(file: File): Promise<void> {
    this.initGraph();
    if (!this.audioEl) return;

    this.stop();
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
    }

    this.objectUrl = URL.createObjectURL(file);
    this.audioEl.src = this.objectUrl;
    this.audioEl.playbackRate = this.tempoRate;
    this.setPreservesPitch(this.audioEl);

    await new Promise<void>((resolve) => {
      if (!this.audioEl) return resolve();
      const onMeta = () => {
        this.loopStartSec = 0;
        this.loopEndSec = this.audioEl?.duration ?? 0;
        this.loopEnabled = false;
        this.audioEl?.removeEventListener('loadedmetadata', onMeta);
        resolve();
      };
      this.audioEl.addEventListener('loadedmetadata', onMeta);
    });

    this.emitStatus();
  }

  public async play(): Promise<void> {
    if (!this.audioEl || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.audioEl.playbackRate = this.tempoRate;
    this.setPreservesPitch(this.audioEl);
    await this.audioEl.play();
    this.startTick();
    this.emitStatus();
  }

  public pause(): void {
    if (!this.audioEl) return;
    this.audioEl.pause();
    this.stopTick();
    this.emitStatus();
  }

  public stop(): void {
    if (!this.audioEl) return;
    this.audioEl.pause();
    this.audioEl.currentTime = this.loopEnabled ? this.loopStartSec : 0;
    this.stopTick();
    this.emitStatus();
  }

  public seek(sec: number): void {
    if (!this.audioEl) return;
    this.audioEl.currentTime = Math.max(0, sec);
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
    if (jumpAndPlay && this.audioEl) {
      this.audioEl.currentTime = this.loopStartSec;
      void this.play();
    } else {
      this.emitStatus();
    }
  }

  public setStems(next: KaraokeStems): void {
    this.stems = next;
    const t = this.ctx?.currentTime ?? 0;
    this.keysGain?.gain.setTargetAtTime(next.keysAndStrings ? 1.05 : 0, t, 0.03);
    this.bassGain?.gain.setTargetAtTime(next.bass ? 1.25 : 0, t, 0.03);
    this.drumsGain?.gain.setTargetAtTime(next.drums ? 0.95 : 0, t, 0.03);
  }

  public setTempoRate(rate: number): void {
    this.tempoRate = Math.max(0.65, Math.min(1.4, rate));
    if (this.audioEl) {
      this.audioEl.playbackRate = this.tempoRate;
      this.setPreservesPitch(this.audioEl);
    }
    this.emitStatus();
  }

  public setMusicVolume(vol: number): void {
    this.musicVolume = Math.max(0, Math.min(1.2, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.musicVolume,
        this.ctx.currentTime,
        0.03
      );
    }
  }

  public attachMic(micStream: MediaStream, micVolume: number): void {
    this.initGraph();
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
    const loop = () => {
      if (this.audioEl && !this.audioEl.paused) {
        if (
          this.loopEnabled &&
          this.loopEndSec > this.loopStartSec &&
          this.audioEl.currentTime >= this.loopEndSec
        ) {
          this.audioEl.currentTime = this.loopStartSec;
        }
        this.emitStatus();
        this.rafId = requestAnimationFrame(loop);
      }
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private stopTick(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }
}

export const karaokeEngine = new KaraokeEngine();
