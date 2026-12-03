import * as Tone from 'tone';
import {
  BackgroundLayerId,
  NoteName,
  PROGRESSION_PRESETS,
  ScaleMode,
  SongSection,
  WORSHIP_STYLES,
  WorshipStyleId,
  buildDiatonicChord,
} from './musicTheory';

export interface EngineConfig {
  key: NoteName;
  mode: ScaleMode;
  bpm: number;
  styleId: WorshipStyleId;
  progressionId: string;
  customDegrees?: number[];
  section: SongSection;
  musicVolume: number; // 0..1
  enabledLayers: BackgroundLayerId[];
  layerVolumes?: Partial<Record<BackgroundLayerId, number>>;
}

export interface EngineStatus {
  isPlaying: boolean;
  isPaused: boolean;
  currentStepIndex: number;
  currentChordSymbol: string;
  barProgress: number;
}

type StatusListener = (status: EngineStatus) => void;

export class WorshipEngine {
  private initialized = false;
  private isPlaying = false;
  private isPaused = false;
  private stepIndex = 0;

  private config: EngineConfig = {
    key: 'G',
    mode: 'major',
    bpm: 74,
    styleId: 'acoustic-ballad',
    progressionId: 'anthem',
    section: 'chorus',
    musicVolume: 0.78,
    enabledLayers: ['grand-piano', 'shimmer-pad', 'arp', 'bass'],
  };

  private masterBus!: Tone.Gain;
  private limiter!: Tone.Limiter;
  private reverb!: Tone.Reverb;
  private padFilter!: Tone.Filter;
  private padSynth!: Tone.PolySynth;
  private pianoSynth!: Tone.PolySynth;
  private electricPianoSynth!: Tone.PolySynth;
  private organSynth!: Tone.PolySynth;
  private stringsSynth!: Tone.PolySynth;
  private celestaSynth!: Tone.PolySynth;
  private guitarSynth!: Tone.PolySynth;
  private leadGuitarSynth!: Tone.MonoSynth;
  private choirSynth!: Tone.PolySynth;
  private brassSynth!: Tone.PolySynth;
  private bassSynth!: Tone.MonoSynth;
  private arpSynth!: Tone.PolySynth;
  private kickSynth!: Tone.MembraneSynth;
  private snareSynth!: Tone.NoiseSynth;
  private hatSynth!: Tone.MetalSynth;

  private broadcastDest: MediaStreamAudioDestinationNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micGain: GainNode | null = null;
  private micReverbSend: GainNode | null = null;

  private loopId: number | null = null;
  private listeners = new Set<StatusListener>();

  public async init(): Promise<void> {
    if (this.initialized) return;
    await Tone.start();

    this.limiter = new Tone.Limiter(-2).toDestination();
    this.masterBus = new Tone.Gain(this.config.musicVolume).connect(this.limiter);

    // Broadcast destination taps the same limited master output for live recording/streaming
    const rawCtx = Tone.getContext().rawContext as AudioContext;
    this.broadcastDest = rawCtx.createMediaStreamDestination();
    this.limiter.connect(this.broadcastDest as unknown as Tone.ToneAudioNode);

    this.reverb = new Tone.Reverb({
      decay: 4.5,
      wet: 0.42,
      preDelay: 0.04,
    }).connect(this.masterBus);

    this.padFilter = new Tone.Filter({
      type: 'lowpass',
      frequency: 1500,
      rolloff: -12,
    }).connect(this.reverb);

    this.padSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'fatsawtooth', count: 3, spread: 24 },
      envelope: {
        attack: 0.85,
        decay: 0.6,
        sustain: 0.85,
        release: 2.4,
      },
      volume: -14,
    }).connect(this.padFilter);

    this.pianoSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: {
        attack: 0.015,
        decay: 0.9,
        sustain: 0.35,
        release: 1.8,
      },
      volume: -8,
    }).connect(this.reverb);

    this.electricPianoSynth = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 2,
      modulationIndex: 1.8,
      oscillator: { type: 'sine' },
      envelope: {
        attack: 0.01,
        decay: 1.1,
        sustain: 0.35,
        release: 1.6,
      },
      modulation: { type: 'sine' },
      modulationEnvelope: {
        attack: 0.01,
        decay: 0.4,
        sustain: 0.1,
        release: 0.5,
      },
      volume: -10,
    }).connect(this.reverb);

    this.organSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine4' },
      envelope: {
        attack: 0.08,
        decay: 0.2,
        sustain: 0.85,
        release: 0.6,
      },
      volume: -15,
    }).connect(this.reverb);

    this.stringsSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sawtooth' },
      envelope: {
        attack: 0.65,
        decay: 0.5,
        sustain: 0.8,
        release: 2.0,
      },
      volume: -16,
    }).connect(this.padFilter);

    this.celestaSynth = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 3.5,
      modulationIndex: 2.4,
      oscillator: { type: 'sine' },
      envelope: {
        attack: 0.005,
        decay: 1.4,
        sustain: 0.05,
        release: 1.8,
      },
      volume: -15,
    }).connect(this.reverb);

    this.guitarSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: {
        attack: 0.004,
        decay: 0.55,
        sustain: 0.08,
        release: 0.9,
      },
      volume: -12,
    }).connect(this.reverb);

    this.leadGuitarSynth = new Tone.MonoSynth({
      oscillator: { type: 'sawtooth' },
      filter: { Q: 2.2, type: 'lowpass', frequency: 1950 },
      envelope: {
        attack: 0.06,
        decay: 0.4,
        sustain: 0.65,
        release: 1.4,
      },
      filterEnvelope: {
        attack: 0.05,
        decay: 0.3,
        sustain: 0.5,
        release: 1.0,
        baseFrequency: 600,
        octaves: 2.2,
      },
      volume: -13,
    }).connect(this.reverb);

    this.choirSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine4' },
      envelope: {
        attack: 0.95,
        decay: 0.4,
        sustain: 0.85,
        release: 2.2,
      },
      volume: -16,
    }).connect(this.padFilter);

    this.brassSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sawtooth' },
      envelope: {
        attack: 0.35,
        decay: 0.4,
        sustain: 0.72,
        release: 1.4,
      },
      volume: -18,
    }).connect(this.padFilter);

    this.arpSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine' },
      envelope: {
        attack: 0.01,
        decay: 0.45,
        sustain: 0.1,
        release: 0.9,
      },
      volume: -14,
    }).connect(this.reverb);

    this.bassSynth = new Tone.MonoSynth({
      oscillator: { type: 'triangle' },
      filter: { Q: 1.5, type: 'lowpass', frequency: 420 },
      envelope: {
        attack: 0.03,
        decay: 0.3,
        sustain: 0.75,
        release: 0.8,
      },
      volume: -9,
    }).connect(this.masterBus);

    this.kickSynth = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 4,
      envelope: { attack: 0.005, decay: 0.25, sustain: 0.01, release: 0.3 },
      volume: -9,
    }).connect(this.masterBus);

    this.snareSynth = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.005, decay: 0.18, sustain: 0, release: 0.12 },
      volume: -16,
    }).connect(this.reverb);

    this.hatSynth = new Tone.MetalSynth({
      envelope: { attack: 0.001, decay: 0.06, release: 0.02 },
      harmonicity: 5.1,
      modulationIndex: 28,
      resonance: 3200,
      octaves: 1.2,
      volume: -24,
    }).connect(this.masterBus);

    Tone.getTransport().bpm.value = this.config.bpm;
    this.initialized = true;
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

  private getActiveDegrees(): number[] {
    if (this.config.customDegrees && this.config.customDegrees.length > 0) {
      return this.config.customDegrees;
    }
    const prog =
      PROGRESSION_PRESETS.find((p) => p.id === this.config.progressionId) ??
      PROGRESSION_PRESETS[0];
    return prog.degrees;
  }

  public getStatus(): EngineStatus {
    const degrees = this.getActiveDegrees();
    const deg = degrees[this.stepIndex % degrees.length];
    const chord = buildDiatonicChord(this.config.key, this.config.mode, deg);

    return {
      isPlaying: this.isPlaying,
      isPaused: this.isPaused,
      currentStepIndex: this.stepIndex % degrees.length,
      currentChordSymbol: chord.symbol,
      barProgress: 0,
    };
  }

  public updateConfig(partial: Partial<EngineConfig>): void {
    this.config = { ...this.config, ...partial };
    if (this.initialized) {
      Tone.getTransport().bpm.rampTo(this.config.bpm, 0.2);
      this.masterBus.gain.rampTo(this.config.musicVolume, 0.08);
      const style =
        WORSHIP_STYLES.find((s) => s.id === this.config.styleId) ??
        WORSHIP_STYLES[1];
      this.padFilter.frequency.rampTo(style.padFilterHz, 0.25);
    }
    this.emitStatus();
  }

  public async play(): Promise<void> {
    await this.init();

    if (this.isPaused) {
      this.isPaused = false;
      this.isPlaying = true;
      Tone.getTransport().start();
      this.emitStatus();
      return;
    }

    if (this.isPlaying) return;

    this.stepIndex = 0;
    this.isPlaying = true;
    this.isPaused = false;

    if (this.loopId !== null) {
      Tone.getTransport().clear(this.loopId);
    }

    // Schedule 1-bar chord cycle with 8th-note rhythmic detail
    let eighthTick = 0;
    this.loopId = Tone.getTransport().scheduleRepeat((time) => {
      const barBeat = eighthTick % 8; // 8 eighth-notes per 4/4 bar
      const degrees = this.getActiveDegrees();
      const style =
        WORSHIP_STYLES.find((s) => s.id === this.config.styleId) ??
        WORSHIP_STYLES[1];

      if (barBeat === 0 && eighthTick > 0) {
        this.stepIndex = (this.stepIndex + 1) % degrees.length;
      }

      const chordIdx = this.stepIndex % degrees.length;
      const chord = buildDiatonicChord(
        this.config.key,
        this.config.mode,
        degrees[chordIdx]
      );

      const section = this.config.section;
      const isChorus = section === 'chorus';
      const isIntro = section === 'intro';
      const isBridge = section === 'bridge';
      const hasLayer = (id: BackgroundLayerId) =>
        this.config.enabledLayers.includes(id);
      const layerVol = (id: BackgroundLayerId) =>
        this.config.layerVolumes?.[id] ?? 1.0;
      const scaledVel = (id: BackgroundLayerId, base: number) =>
        Math.max(0.02, Math.min(1.0, base * layerVol(id)));

      // 1. Shimmer Pad (on beat 1 of every bar)
      if (barBeat === 0 && hasLayer('shimmer-pad')) {
        this.padSynth.releaseAll(time);
        const padVel = isChorus ? 0.62 : isIntro ? 0.42 : 0.52;
        this.padSynth.triggerAttackRelease(
          chord.padNotes,
          '1m',
          time,
          scaledVel('shimmer-pad', padVel)
        );
      }

      // 2. Soft Strings (sustained orchestral swell)
      if (barBeat === 0 && hasLayer('strings')) {
        this.stringsSynth.releaseAll(time);
        const strVel = isChorus ? 0.56 : isIntro ? 0.32 : 0.44;
        this.stringsSynth.triggerAttackRelease(
          chord.padNotes,
          '1m',
          time,
          scaledVel('strings', strVel)
        );
      }

      // 2b. Angelic Choir Pad
      if (barBeat === 0 && hasLayer('choir-pad')) {
        this.choirSynth.releaseAll(time);
        const choirVel = isChorus ? 0.62 : isIntro ? 0.38 : 0.5;
        this.choirSynth.triggerAttackRelease(
          chord.padNotes,
          '1m',
          time,
          scaledVel('choir-pad', choirVel)
        );
      }

      // 2c. Brass Swell (strongest on Chorus / Bridge)
      if (barBeat === 0 && hasLayer('brass-swell') && !isIntro) {
        this.brassSynth.releaseAll(time);
        const brassVel = isChorus ? 0.58 : isBridge ? 0.45 : 0.34;
        this.brassSynth.triggerAttackRelease(
          chord.pianoNotes,
          '1m',
          time,
          scaledVel('brass-swell', brassVel)
        );
      }

      // 3. Warm Organ (sustained sanctuary organ)
      if (barBeat === 0 && hasLayer('warm-organ') && !isIntro) {
        this.organSynth.releaseAll(time);
        const orgVel = isChorus ? 0.6 : isBridge ? 0.45 : 0.5;
        this.organSynth.triggerAttackRelease(
          chord.pianoNotes,
          '1m',
          time,
          scaledVel('warm-organ', orgVel)
        );
      }

      // 4. Grand Piano Voicing
      if (hasLayer('grand-piano') && !isIntro) {
        const vel =
          style.pianoVelocity * (isChorus ? 1.05 : isBridge ? 0.85 : 0.9);
        if (barBeat === 0 || (isChorus && barBeat === 4)) {
          this.pianoSynth.triggerAttackRelease(
            chord.pianoNotes,
            isChorus ? '2n' : '1m',
            time,
            scaledVel('grand-piano', vel)
          );
        } else if (
          style.id === 'joyful-praise' &&
          (barBeat === 2 || barBeat === 6)
        ) {
          this.pianoSynth.triggerAttackRelease(
            chord.pianoNotes.slice(1),
            '8n',
            time,
            scaledVel('grand-piano', vel * 0.65)
          );
        }
      }

      // 5. Electric Piano (Rhodes)
      if (hasLayer('electric-piano')) {
        const epVel =
          style.pianoVelocity * (isIntro ? 0.6 : isChorus ? 0.92 : 0.78);
        if (barBeat === 0 || barBeat === 3 || (isChorus && barBeat === 6)) {
          this.electricPianoSynth.triggerAttackRelease(
            chord.pianoNotes,
            barBeat === 0 ? '2n' : '4n',
            time,
            scaledVel('electric-piano', epVel)
          );
        }
      }

      // 6. Keys Arpeggio / Shimmer
      if (hasLayer('arp')) {
        const shouldArp =
          style.id === 'six-eight-sway'
            ? barBeat === 0 || barBeat === 1 || barBeat === 2 || barBeat === 4 || barBeat === 5 || barBeat === 6
            : barBeat % 2 === 0 || isChorus || style.id === 'modern-anthem' || style.id === 'cinematic-stadium';
        if (shouldArp) {
          const arpNote = chord.arpNotes[barBeat % chord.arpNotes.length];
          this.arpSynth.triggerAttackRelease(
            arpNote,
            '8n',
            time,
            scaledVel('arp', isChorus ? 0.45 : isIntro ? 0.25 : 0.34)
          );
        }
      }

      // 6b. Crystal Bell / Celesta Shimmer
      if (hasLayer('celesta-bell')) {
        if (barBeat === 0 || barBeat === 3 || (isChorus && barBeat === 6)) {
          const bellNote = chord.arpNotes[barBeat % chord.arpNotes.length];
          this.celestaSynth.triggerAttackRelease(
            bellNote,
            '4n',
            time,
            scaledVel('celesta-bell', isChorus ? 0.5 : 0.36)
          );
        }
      }

      // 6c. Acoustic Guitar Fingerpick / Strum
      if (hasLayer('acoustic-guitar')) {
        if (barBeat === 0 || barBeat === 2 || barBeat === 3 || barBeat === 5 || barBeat === 6) {
          const gNote =
            barBeat === 0
              ? chord.pianoNotes.slice(0, 3)
              : chord.arpNotes[barBeat % chord.arpNotes.length];
          this.guitarSynth.triggerAttackRelease(
            gNote,
            '8n',
            time,
            scaledVel('acoustic-guitar', barBeat === 0 ? 0.58 : 0.42)
          );
        }
      }

      // 6d. Worship Electric Guitar Lead (melodic soaring phrases on Intro / Chorus / Bridge)
      if (hasLayer('lead-guitar') && (isIntro || isChorus || isBridge || style.id === 'power-ballad')) {
        if (barBeat === 0 || barBeat === 3 || barBeat === 5) {
          const leadNote = chord.arpNotes[(barBeat + chordIdx) % chord.arpNotes.length];
          this.leadGuitarSynth.triggerAttackRelease(
            leadNote,
            barBeat === 5 ? '4n' : '4n.',
            time,
            scaledVel('lead-guitar', isIntro || isChorus ? 0.65 : 0.45)
          );
        }
      }

      // 7. Warm Bass
      if (hasLayer('bass') && !isIntro) {
        if (barBeat === 0) {
          this.bassSynth.triggerAttackRelease(
            chord.bassNote,
            isChorus ? '2n' : '1m',
            time,
            scaledVel('bass', isChorus ? 0.85 : 0.68)
          );
        } else if (isChorus && barBeat === 4 && style.hasDrums) {
          this.bassSynth.triggerAttackRelease(
            chord.bassNote,
            '4n',
            time,
            scaledVel('bass', 0.72)
          );
        }
      }

      // 8. Worship Drums
      if (hasLayer('drums') && !isIntro) {
        const isAfro = style.id === 'afro-gospel';
        const isSixEight = style.id === 'six-eight-sway';
        const isStadium = style.id === 'cinematic-stadium';

        if (
          barBeat === 0 ||
          (isSixEight && barBeat === 4) ||
          (!isSixEight && (barBeat === 3 || (isAfro && (barBeat === 2 || barBeat === 5)) || (style.id === 'joyful-praise' && barBeat === 4) || (isStadium && barBeat === 4)))
        ) {
          this.kickSynth.triggerAttackRelease(
            'C1',
            '8n',
            time,
            scaledVel('drums', isChorus || isStadium ? 0.8 : 0.58)
          );
        }
        if (
          (isSixEight && barBeat === 3) ||
          (!isSixEight && (barBeat === 4 || ((style.id === 'joyful-praise' || isAfro) && barBeat === 2) || (isAfro && barBeat === 6)))
        ) {
          this.snareSynth.triggerAttackRelease(
            '16n',
            time,
            scaledVel('drums', isChorus || isStadium ? 0.58 : 0.35)
          );
        }
        if (barBeat % 2 === 0 || isChorus || isSixEight || isAfro) {
          this.hatSynth.triggerAttackRelease(
            '32n',
            time,
            scaledVel('drums', isChorus ? 0.35 : 0.2)
          );
        }
      }

      if (barBeat === 0) {
        Tone.getDraw().schedule(() => {
          this.emitStatus();
        }, time);
      }

      eighthTick++;
    }, '8n');

    Tone.getTransport().start();
    this.emitStatus();
  }

  public pause(): void {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    this.isPaused = true;
    Tone.getTransport().pause();
    this.padSynth?.releaseAll();
    this.pianoSynth?.releaseAll();
    this.electricPianoSynth?.releaseAll();
    this.organSynth?.releaseAll();
    this.stringsSynth?.releaseAll();
    this.celestaSynth?.releaseAll();
    this.guitarSynth?.releaseAll();
    this.choirSynth?.releaseAll();
    this.brassSynth?.releaseAll();
    this.emitStatus();
  }

  public stop(): void {
    if (!this.initialized) return;
    this.isPlaying = false;
    this.isPaused = false;
    this.stepIndex = 0;
    Tone.getTransport().stop();
    if (this.loopId !== null) {
      Tone.getTransport().clear(this.loopId);
      this.loopId = null;
    }
    this.padSynth?.releaseAll();
    this.pianoSynth?.releaseAll();
    this.electricPianoSynth?.releaseAll();
    this.organSynth?.releaseAll();
    this.stringsSynth?.releaseAll();
    this.celestaSynth?.releaseAll();
    this.guitarSynth?.releaseAll();
    this.choirSynth?.releaseAll();
    this.brassSynth?.releaseAll();
    this.emitStatus();
  }

  public jumpToChordStep(index: number): void {
    this.stepIndex = index;
    this.emitStatus();
  }

  /**
   * Connects a live microphone MediaStream into the broadcast/recording mix
   * WITHOUT routing it to local speakers (prevents feedback while allowing
   * clean live recording & OBS/streaming output).
   */
  public async attachMicToBroadcastMix(
    micStream: MediaStream,
    micVolume: number,
    vocalReverb: number
  ): Promise<MediaStream | null> {
    await this.init();
    const rawCtx = Tone.getContext().rawContext as AudioContext;
    if (!this.broadcastDest) return null;

    this.detachMicFromBroadcastMix();

    this.micSource = rawCtx.createMediaStreamSource(micStream);
    this.micGain = rawCtx.createGain();
    this.micGain.gain.value = micVolume;

    this.micReverbSend = rawCtx.createGain();
    this.micReverbSend.gain.value = vocalReverb;

    // Dry vocal -> broadcast mix only (no local speaker echo)
    this.micSource.connect(this.micGain);
    this.micGain.connect(this.broadcastDest);

    // Optional subtle reverb send -> broadcast mix
    this.micSource.connect(this.micReverbSend);
    this.micReverbSend.connect(this.broadcastDest);

    return this.broadcastDest.stream;
  }

  public updateMicMix(micVolume: number, vocalReverb: number): void {
    if (this.micGain) {
      this.micGain.gain.value = micVolume;
    }
    if (this.micReverbSend) {
      this.micReverbSend.gain.value = vocalReverb;
    }
  }

  public detachMicFromBroadcastMix(): void {
    try {
      this.micSource?.disconnect();
      this.micGain?.disconnect();
      this.micReverbSend?.disconnect();
    } catch {
      // Ignore already-disconnected nodes
    }
    this.micSource = null;
    this.micGain = null;
    this.micReverbSend = null;
  }

  public getBroadcastStream(): MediaStream | null {
    return this.broadcastDest?.stream ?? null;
  }
}

export const worshipEngine = new WorshipEngine();
