import { NoteName, ScaleMode, noteIndex } from './musicTheory';
import { analyzeAudioBuffer, VocalAnalysisResult } from './vocalAnalyzer';

export interface Mp3VersionSegment {
  id: string;
  label: string;
  description: string;
  startSec: number;
  endSec: number;
  energyLevel: 'soft' | 'medium' | 'full';
}

export interface Mp3FullAnalysis {
  musical: VocalAnalysisResult;
  durationSec: number;
  versions: Mp3VersionSegment[];
  customDegrees: number[];
  customRoman: string[];
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Scans an uploaded MP3 AudioBuffer to detect key/BPM and identify
 * distinct musical versions or arrangement sections (e.g., Soft/Acoustic vs. Full Band)
 * so the singer can switch between or loop them.
 */
export function analyzeMp3Structure(audioBuffer: AudioBuffer): Mp3FullAnalysis {
  const musical = analyzeAudioBuffer(audioBuffer);
  const sampleRate = audioBuffer.sampleRate;
  const totalSamples = audioBuffer.length;
  const durationSec = totalSamples / sampleRate;

  // Mix to mono for energy/brightness profiling
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 =
    audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;

  const blockSec = 4;
  const blockSamples = Math.floor(sampleRate * blockSec);
  const numBlocks = Math.max(1, Math.floor(totalSamples / blockSamples));

  const energies: number[] = [];
  for (let b = 0; b < numBlocks; b++) {
    const start = b * blockSamples;
    const end = Math.min(totalSamples, start + blockSamples);
    let sumSq = 0;
    let count = 0;
    for (let i = start; i < end; i += 16) {
      const m = (ch0[i] + ch1[i]) * 0.5;
      sumSq += m * m;
      count++;
    }
    energies.push(count > 0 ? Math.sqrt(sumSq / count) : 0);
  }

  const maxE = Math.max(...energies, 0.001);
  const norm = energies.map((e) => e / maxE);

  // Classify each 4s block into soft / medium / full
  const levels: ('soft' | 'medium' | 'full')[] = norm.map((v) =>
    v < 0.38 ? 'soft' : v < 0.68 ? 'medium' : 'full'
  );

  // Merge contiguous blocks of the same level (minimum 8s per segment)
  const rawSegments: {
    level: 'soft' | 'medium' | 'full';
    startSec: number;
    endSec: number;
  }[] = [];

  for (let b = 0; b < levels.length; b++) {
    const lvl = levels[b];
    const startSec = b * blockSec;
    const endSec = Math.min(durationSec, (b + 1) * blockSec);
    const prev = rawSegments[rawSegments.length - 1];
    if (prev && prev.level === lvl) {
      prev.endSec = endSec;
    } else {
      rawSegments.push({ level: lvl, startSec, endSec });
    }
  }

  // Filter out tiny <8s blips by merging them into neighbors
  const merged: typeof rawSegments = [];
  for (const seg of rawSegments) {
    if (
      merged.length > 0 &&
      seg.endSec - seg.startSec < 10
    ) {
      merged[merged.length - 1].endSec = seg.endSec;
    } else {
      merged.push({ ...seg });
    }
  }

  // Group into representative distinct versions (Soft / Medium / Full) if multiple exist
  const versions: Mp3VersionSegment[] = [];
  const seenLevels = new Set<'soft' | 'medium' | 'full'>();

  // Always include Full Song option first
  versions.push({
    id: 'full-song',
    label: 'Full Song (Original)',
    description: `0:00 – ${formatTime(durationSec)}`,
    startSec: 0,
    endSec: durationSec,
    energyLevel: 'full',
  });

  let versionCounter = 1;
  for (const seg of merged) {
    if (seg.endSec - seg.startSec < 12) continue;
    // Surface up to 4 distinct sections/versions so the UI stays clean
    if (versions.length >= 5) break;
    if (seenLevels.has(seg.level) && merged.length > 3) continue;
    seenLevels.add(seg.level);

    const levelTitle =
      seg.level === 'soft'
        ? 'Soft / Prayerful Version'
        : seg.level === 'medium'
          ? 'Verse / Mid Groove'
          : 'Full Band / Chorus';

    versions.push({
      id: `ver-${versionCounter}`,
      label: `Part ${versionCounter}: ${levelTitle}`,
      description: `${formatTime(seg.startSec)} – ${formatTime(seg.endSec)}`,
      startSec: seg.startSec,
      endSec: seg.endSec,
      energyLevel: seg.level,
    });
    versionCounter++;
  }

  return {
    musical,
    durationSec,
    versions,
    ...extractCustomProgression(
      audioBuffer,
      musical.key,
      musical.mode,
      versions[1]?.startSec ?? 0
    ),
  };
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];
const MAJOR_ROMANS = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'];
const MINOR_ROMANS = ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII'];

/**
 * Extracts a 4-bar diatonic chord progression from 4 consecutive ~2s windows
 * of the uploaded MP3 so the created instrumental music follows the song's harmonic movement.
 */
function extractCustomProgression(
  audioBuffer: AudioBuffer,
  keyRoot: NoteName,
  mode: ScaleMode,
  startSec: number
): { customDegrees: number[]; customRoman: string[] } {
  const sr = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);
  const scale = mode === 'major' ? MAJOR_SCALE : MINOR_SCALE;
  const romans = mode === 'major' ? MAJOR_ROMANS : MINOR_ROMANS;
  const rootPc = noteIndex(keyRoot);

  // Precompute Goertzel coefficients for MIDI 48..71 (C3..B4)
  const bins: { pc: number; coeff: number }[] = [];
  for (let midi = 48; midi <= 71; midi++) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    bins.push({
      pc: midi % 12,
      coeff: 2 * Math.cos((2 * Math.PI * freq) / sr),
    });
  }

  const stepSec = 2.0;
  const baseSample = Math.min(
    Math.max(0, Math.floor(startSec * sr)),
    Math.max(0, ch0.length - Math.floor(sr * stepSec * 4))
  );

  const degrees: number[] = [];
  for (let bar = 0; bar < 4; bar++) {
    const pos = baseSample + Math.floor(bar * stepSec * sr);
    const win = Math.min(2048, ch0.length - pos);
    if (win < 512) {
      degrees.push(bar === 0 ? 0 : 3);
      continue;
    }

    const chroma = new Float32Array(12);
    for (const { pc, coeff } of bins) {
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < win; i += 2) {
        s0 = ch0[pos + i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      chroma[pc] += Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2));
    }

    // Score each diatonic triad (root, 3rd, 5th)
    let bestDeg = 0;
    let bestScore = -Infinity;
    for (let deg = 0; deg < 7; deg++) {
      const rPc = (rootPc + scale[deg]) % 12;
      const tPc = (rootPc + scale[(deg + 2) % 7]) % 12;
      const fPc = (rootPc + scale[(deg + 4) % 7]) % 12;
      const score = chroma[rPc] * 1.4 + chroma[tPc] * 1.0 + chroma[fPc] * 1.1;
      if (score > bestScore) {
        bestScore = score;
        bestDeg = deg;
      }
    }
    degrees.push(bestDeg);
  }

  return {
    customDegrees: degrees,
    customRoman: degrees.map((d) => romans[d]),
  };
}
