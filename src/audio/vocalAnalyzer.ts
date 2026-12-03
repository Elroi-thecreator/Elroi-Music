import {
  NOTE_NAMES,
  NoteName,
  PROGRESSION_PRESETS,
  ScaleMode,
  WORSHIP_STYLES,
  WorshipStyleId,
  frequencyToMidi,
} from './musicTheory';

export interface VocalAnalysisResult {
  key: NoteName;
  mode: ScaleMode;
  bpm: number;
  confidence: number;
  suggestedStyle: WorshipStyleId;
  suggestedProgressionId: string;
  detectedNotes: NoteName[];
  averageEnergy: number;
}

export interface PitchFrame {
  frequency: number | null;
  rms: number;
  timestampMs: number;
}

/**
 * Normalized autocorrelation pitch detector for human singing (75 Hz - 1050 Hz).
 */
export function detectPitch(
  buffer: Float32Array,
  sampleRate: number
): { frequency: number | null; rms: number } {
  const size = buffer.length;
  let rmsSum = 0;
  for (let i = 0; i < size; i++) {
    rmsSum += buffer[i] * buffer[i];
  }
  const rms = Math.sqrt(rmsSum / size);
  if (rms < 0.012) {
    return { frequency: null, rms };
  }

  const minLag = Math.floor(sampleRate / 1050);
  const maxLag = Math.min(Math.floor(sampleRate / 75), Math.floor(size / 2));

  let bestLag = -1;
  let bestCorrelation = 0;
  const correlations = new Float32Array(maxLag + 1);

  for (let lag = minLag; lag <= maxLag; lag++) {
    let numerator = 0;
    let denomA = 0;
    let denomB = 0;
    for (let i = 0; i < size - lag; i++) {
      const a = buffer[i];
      const b = buffer[i + lag];
      numerator += a * b;
      denomA += a * a;
      denomB += b * b;
    }
    const denom = Math.sqrt(denomA * denomB);
    const corr = denom > 0 ? numerator / denom : 0;
    correlations[lag] = corr;

    if (corr > bestCorrelation) {
      bestCorrelation = corr;
      bestLag = lag;
    }
  }

  if (bestLag === -1 || bestCorrelation < 0.62) {
    return { frequency: null, rms };
  }

  // Parabolic interpolation around bestLag for sub-sample accuracy
  const prev = correlations[bestLag - 1] ?? correlations[bestLag];
  const curr = correlations[bestLag];
  const next = correlations[bestLag + 1] ?? correlations[bestLag];
  const shift = (prev - next) / (2 * (prev - 2 * curr + next) || 1);
  const refinedLag = bestLag + (Math.abs(shift) < 1 ? shift : 0);

  return {
    frequency: sampleRate / refinedLag,
    rms,
  };
}

// Krumhansl-Schmuckler inspired profiles tuned for vocal worship melodies
const MAJOR_PROFILE = [6.35, 0.4, 3.48, 0.4, 4.38, 4.09, 0.5, 5.19, 0.4, 3.66, 0.4, 2.88];
const MINOR_PROFILE = [6.33, 0.4, 3.52, 5.38, 0.4, 3.53, 0.5, 4.75, 3.98, 0.4, 3.34, 0.4];

function estimateBpmFromFrames(frames: PitchFrame[]): number {
  if (frames.length < 10) return 74;

  const avgRms = frames.reduce((acc, f) => acc + f.rms, 0) / frames.length;
  const onsetTimes: number[] = [];
  let wasBelow = true;
  const threshold = Math.max(0.018, avgRms * 1.15);

  for (const frame of frames) {
    if (frame.rms >= threshold && wasBelow) {
      const last = onsetTimes[onsetTimes.length - 1];
      if (last === undefined || frame.timestampMs - last >= 260) {
        onsetTimes.push(frame.timestampMs);
      }
      wasBelow = false;
    } else if (frame.rms < threshold * 0.72) {
      wasBelow = true;
    }
  }

  if (onsetTimes.length < 3) {
    // Gentle sustained singing -> slow worship tempo
    return avgRms > 0.08 ? 82 : 70;
  }

  const intervals: number[] = [];
  for (let i = 1; i < onsetTimes.length; i++) {
    const dt = onsetTimes[i] - onsetTimes[i - 1];
    if (dt >= 280 && dt <= 1400) {
      intervals.push(dt);
    }
  }

  if (intervals.length === 0) return 74;

  intervals.sort((a, b) => a - b);
  const medianMs = intervals[Math.floor(intervals.length / 2)];
  let bpm = Math.round(60000 / medianMs);

  // Normalize into natural worship BPM range (60..132)
  while (bpm < 60) bpm *= 2;
  while (bpm > 132) bpm = Math.round(bpm / 2);

  return Math.max(60, Math.min(132, bpm));
}

/**
 * Analyzes 5 seconds of captured vocal pitch frames and returns
 * a complete musical recommendation for Christian worship accompaniment.
 */
export function analyzeVocalWindow(frames: PitchFrame[]): VocalAnalysisResult {
  const histogram = new Float32Array(12);
  let totalWeight = 0;
  let totalRms = 0;

  for (const frame of frames) {
    totalRms += frame.rms;
    if (frame.frequency && frame.frequency >= 75 && frame.frequency <= 1050) {
      const midi = frequencyToMidi(frame.frequency);
      const pc = ((midi % 12) + 12) % 12;
      const weight = Math.min(frame.rms * 10, 2.0);
      histogram[pc] += weight;
      totalWeight += weight;
    }
  }

  const averageEnergy = frames.length > 0 ? totalRms / frames.length : 0;

  // Fallback if user was silent or mic had very low signal
  if (totalWeight < 0.5) {
    return {
      key: 'G',
      mode: 'major',
      bpm: 72,
      confidence: 0.2,
      suggestedStyle: 'acoustic-ballad',
      suggestedProgressionId: PROGRESSION_PRESETS[0].id,
      detectedNotes: [],
      averageEnergy,
    };
  }

  let bestKey: NoteName = 'G';
  let bestMode: ScaleMode = 'major';
  let bestScore = -Infinity;
  let secondScore = -Infinity;

  for (let root = 0; root < 12; root++) {
    let majorScore = 0;
    let minorScore = 0;
    for (let i = 0; i < 12; i++) {
      const pcWeight = histogram[(root + i) % 12];
      majorScore += pcWeight * MAJOR_PROFILE[i];
      minorScore += pcWeight * MINOR_PROFILE[i];
    }

    if (majorScore > bestScore) {
      secondScore = bestScore;
      bestScore = majorScore;
      bestKey = NOTE_NAMES[root];
      bestMode = 'major';
    } else if (majorScore > secondScore) {
      secondScore = majorScore;
    }

    if (minorScore > bestScore) {
      secondScore = bestScore;
      bestScore = minorScore;
      bestKey = NOTE_NAMES[root];
      bestMode = 'minor';
    } else if (minorScore > secondScore) {
      secondScore = minorScore;
    }
  }

  const bpm = estimateBpmFromFrames(frames);

  // Pick a worship style that fits tempo and vocal energy
  let suggestedStyle: WorshipStyleId = 'acoustic-ballad';
  if (bpm >= 104) {
    suggestedStyle = 'joyful-praise';
  } else if (bpm >= 76 && averageEnergy > 0.055) {
    suggestedStyle = 'modern-anthem';
  } else if (bpm <= 68 && averageEnergy < 0.045) {
    suggestedStyle = 'soaking-pad';
  }

  const suggestedProgressionId =
    bestMode === 'minor' || suggestedStyle === 'soaking-pad'
      ? 'devotion'
      : 'anthem';

  const detectedNotes = NOTE_NAMES.filter((_, idx) => histogram[idx] > totalWeight * 0.08);
  const rawMargin = bestScore > 0 ? (bestScore - Math.max(0, secondScore)) / bestScore : 0.3;
  const confidence = Math.max(0.35, Math.min(0.98, 0.5 + rawMargin * 1.5));

  // Ensure style exists
  const validStyle = WORSHIP_STYLES.some((s) => s.id === suggestedStyle)
    ? suggestedStyle
    : 'acoustic-ballad';

  return {
    key: bestKey,
    mode: bestMode,
    bpm,
    confidence,
    suggestedStyle: validStyle,
    suggestedProgressionId,
    detectedNotes,
    averageEnergy,
  };
}

/**
 * Computes a 12-bin Pitch Class Profile (Chromagram) from a mono audio slice
 * using Goertzel frequency bins across musical octaves 2..5 (65 Hz - 988 Hz).
 * Works reliably on polyphonic MP3s (chords, guitars, strings, vocals).
 */
function computeChromagram(
  samples: Float32Array,
  sampleRate: number,
  windowSize: number,
  hopSize: number,
  startSample: number,
  endSample: number
): Float32Array {
  const chroma = new Float32Array(12);
  // Precompute target frequencies for MIDI 36 (C2) to 83 (B5)
  const bins: { pc: number; coeff: number }[] = [];
  for (let midi = 36; midi <= 83; midi++) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const omega = (2 * Math.PI * freq) / sampleRate;
    bins.push({ pc: midi % 12, coeff: 2 * Math.cos(omega) });
  }

  for (let pos = startSample; pos + windowSize <= endSample; pos += hopSize) {
    // Quick silence skip
    let energy = 0;
    for (let i = 0; i < windowSize; i += 4) {
      const s = samples[pos + i];
      energy += s * s;
    }
    if (energy < 0.0005) continue;

    for (let b = 0; b < bins.length; b++) {
      const { pc, coeff } = bins[b];
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < windowSize; i += 2) {
        s0 = samples[pos + i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const mag = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
      chroma[pc] += Math.sqrt(mag);
    }
  }

  return chroma;
}

/**
 * Estimates musical BPM from a mono audio buffer using RMS onset-strength
 * autocorrelation across 56..140 BPM.
 */
function estimatePolyphonicBpm(
  mono: Float32Array,
  sampleRate: number,
  startSample: number,
  endSample: number
): { bpm: number; drumIntensity: number } {
  const hop = Math.floor(sampleRate * 0.02); // 20ms frames (50 Hz)
  const frameCount = Math.floor((endSample - startSample) / hop);
  if (frameCount < 40) return { bpm: 72, drumIntensity: 0.3 };

  const rms = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const offset = startSample + f * hop;
    let sum = 0;
    for (let i = 0; i < hop; i++) {
      const v = mono[offset + i];
      sum += v * v;
    }
    rms[f] = Math.sqrt(sum / hop);
  }

  // Half-wave rectified onset flux
  const onset = new Float32Array(frameCount);
  let meanOnset = 0;
  for (let f = 1; f < frameCount; f++) {
    const diff = rms[f] - rms[f - 1];
    onset[f] = diff > 0 ? diff : 0;
    meanOnset += onset[f];
  }
  meanOnset /= frameCount;

  const avgRms = rms.reduce((a, b) => a + b, 0) / frameCount;
  const drumIntensity = avgRms > 0 ? Math.min(1, (meanOnset / avgRms) * 6) : 0.3;

  // Autocorrelate onset curve for lags corresponding to 56..138 BPM
  const minLag = Math.floor((60 / 138) * 50); // ~21 frames
  const maxLag = Math.ceil((60 / 56) * 50); // ~54 frames

  let bestLag = 42; // ~71 BPM fallback
  let bestCorr = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let f = 0; f < frameCount - lag; f++) {
      corr += onset[f] * onset[f + lag];
    }
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  const bpm = Math.round((60 * 50) / bestLag);
  return {
    bpm: Math.max(56, Math.min(138, bpm)),
    drumIntensity,
  };
}

/**
 * Analyzes an uploaded MP3 / audio file's AudioBuffer using polyphonic
 * Goertzel chromagram key detection and onset-autocorrelation BPM estimation.
 */
export function analyzeAudioBuffer(audioBuffer: AudioBuffer): VocalAnalysisResult {
  const sampleRate = audioBuffer.sampleRate;
  const channelCount = audioBuffer.numberOfChannels;
  const totalSamples = audioBuffer.length;

  const mono = new Float32Array(totalSamples);
  for (let ch = 0; ch < channelCount; ch++) {
    const chData = audioBuffer.getChannelData(ch);
    for (let i = 0; i < totalSamples; i++) {
      mono[i] += chData[i] / channelCount;
    }
  }

  // Sample up to 24 seconds starting 10% into the song (captures main groove/verse)
  const startSample =
    totalSamples > sampleRate * 20
      ? Math.floor(totalSamples * 0.12)
      : 0;
  const endSample = Math.min(totalSamples, startSample + sampleRate * 24);

  const chroma = computeChromagram(
    mono,
    sampleRate,
    2048,
    4096,
    startSample,
    endSample
  );

  const totalChroma = chroma.reduce((a, b) => a + b, 0);
  if (totalChroma <= 0) {
    return {
      key: 'D',
      mode: 'minor',
      bpm: 68,
      confidence: 0.4,
      suggestedStyle: 'six-eight-sway',
      suggestedProgressionId: 'devotion',
      detectedNotes: [],
      averageEnergy: 0.05,
    };
  }

  let bestKey: NoteName = 'G';
  let bestMode: ScaleMode = 'major';
  let bestScore = -Infinity;
  let secondScore = -Infinity;

  for (let root = 0; root < 12; root++) {
    let majorScore = 0;
    let minorScore = 0;
    for (let i = 0; i < 12; i++) {
      const w = chroma[(root + i) % 12];
      majorScore += w * MAJOR_PROFILE[i];
      minorScore += w * MINOR_PROFILE[i];
    }

    if (majorScore > bestScore) {
      secondScore = bestScore;
      bestScore = majorScore;
      bestKey = NOTE_NAMES[root];
      bestMode = 'major';
    } else if (majorScore > secondScore) {
      secondScore = majorScore;
    }

    if (minorScore > bestScore) {
      secondScore = bestScore;
      bestScore = minorScore;
      bestKey = NOTE_NAMES[root];
      bestMode = 'minor';
    } else if (minorScore > secondScore) {
      secondScore = minorScore;
    }
  }

  const { bpm, drumIntensity } = estimatePolyphonicBpm(
    mono,
    sampleRate,
    startSample,
    endSample
  );

  let suggestedStyle: WorshipStyleId = 'modern-anthem';
  if (bpm >= 104) {
    suggestedStyle = 'joyful-praise';
  } else if (bpm <= 72 && drumIntensity > 0.35) {
    suggestedStyle = bestMode === 'minor' ? 'power-ballad' : 'six-eight-sway';
  } else if (drumIntensity > 0.55) {
    suggestedStyle = 'cinematic-stadium';
  } else if (drumIntensity < 0.22) {
    suggestedStyle = 'soaking-pad';
  }

  const suggestedProgressionId =
    bestMode === 'minor' ? 'devotion' : 'anthem';

  const detectedNotes = NOTE_NAMES.filter(
    (_, idx) => chroma[idx] > totalChroma * 0.08
  );
  const rawMargin =
    bestScore > 0 ? (bestScore - Math.max(0, secondScore)) / bestScore : 0.35;
  const confidence = Math.max(0.45, Math.min(0.97, 0.58 + rawMargin * 1.6));

  return {
    key: bestKey,
    mode: bestMode,
    bpm,
    confidence,
    suggestedStyle,
    suggestedProgressionId,
    detectedNotes,
    averageEnergy: drumIntensity * 0.1,
  };
}
