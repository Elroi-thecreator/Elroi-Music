export type NoteName =
  | 'C'
  | 'C#'
  | 'D'
  | 'Eb'
  | 'E'
  | 'F'
  | 'F#'
  | 'G'
  | 'Ab'
  | 'A'
  | 'Bb'
  | 'B';

export type ScaleMode = 'major' | 'minor';

export type WorshipStyleId =
  | 'soaking-pad'
  | 'acoustic-ballad'
  | 'modern-anthem'
  | 'joyful-praise'
  | 'hymnal-strings'
  | 'gospel-organ'
  | 'spontaneous-flow'
  | 'intimate-rhodes'
  | 'six-eight-sway'
  | 'cinematic-stadium'
  | 'acoustic-campfire'
  | 'afro-gospel'
  | 'cathedral-choir'
  | 'lofi-devotion'
  | 'power-ballad';

export type BackgroundLayerId =
  | 'grand-piano'
  | 'electric-piano'
  | 'warm-organ'
  | 'arp'
  | 'celesta-bell'
  | 'acoustic-guitar'
  | 'lead-guitar'
  | 'shimmer-pad'
  | 'strings'
  | 'choir-pad'
  | 'brass-swell'
  | 'bass'
  | 'drums';

export type SongSection = 'intro' | 'verse' | 'chorus' | 'bridge';

export interface BackgroundLayerOption {
  id: BackgroundLayerId;
  label: string;
  category: 'keyboard' | 'atmosphere' | 'rhythm';
}

export const BACKGROUND_LAYERS: BackgroundLayerOption[] = [
  { id: 'grand-piano', label: 'Grand Piano', category: 'keyboard' },
  { id: 'electric-piano', label: 'Electric Piano (Rhodes)', category: 'keyboard' },
  { id: 'warm-organ', label: 'Warm Organ', category: 'keyboard' },
  { id: 'arp', label: 'Keys Arpeggio', category: 'keyboard' },
  { id: 'celesta-bell', label: 'Crystal Bell / Celesta', category: 'keyboard' },
  { id: 'acoustic-guitar', label: 'Acoustic Guitar', category: 'keyboard' },
  { id: 'lead-guitar', label: 'Worship Guitar Lead', category: 'keyboard' },
  { id: 'shimmer-pad', label: 'Shimmer Pad', category: 'atmosphere' },
  { id: 'strings', label: 'Soft Strings', category: 'atmosphere' },
  { id: 'choir-pad', label: 'Angelic Choir', category: 'atmosphere' },
  { id: 'brass-swell', label: 'Brass Swell', category: 'atmosphere' },
  { id: 'bass', label: 'Warm Bass', category: 'rhythm' },
  { id: 'drums', label: 'Worship Drums', category: 'rhythm' },
];

export interface WorshipStyle {
  id: WorshipStyleId;
  name: string;
  subtitle: string;
  defaultBpm: number;
  hasDrums: boolean;
  hasArp: boolean;
  padFilterHz: number;
  pianoVelocity: number;
  defaultLayers: BackgroundLayerId[];
}

export interface ProgressionPreset {
  id: string;
  name: string;
  roman: string[];
  /** Scale degrees (0-indexed in diatonic scale) */
  degrees: number[];
  /** Chord quality override if needed, otherwise derived from diatonic scale */
  feel: string;
}

export const NOTE_NAMES: NoteName[] = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
];

export const WORSHIP_KEYS: NoteName[] = [
  'C',
  'G',
  'D',
  'A',
  'E',
  'F',
  'Bb',
  'Eb',
];

export const WORSHIP_STYLES: WorshipStyle[] = [
  {
    id: 'soaking-pad',
    name: 'Soaking & Prayer',
    subtitle: 'Warm ambient pads, strings & gentle swells',
    defaultBpm: 64,
    hasDrums: false,
    hasArp: false,
    padFilterHz: 1100,
    pianoVelocity: 0.45,
    defaultLayers: ['shimmer-pad', 'strings', 'electric-piano'],
  },
  {
    id: 'acoustic-ballad',
    name: 'Acoustic Ballad',
    subtitle: 'Grand piano, warm pad & soft arpeggio',
    defaultBpm: 74,
    hasDrums: false,
    hasArp: true,
    padFilterHz: 1500,
    pianoVelocity: 0.65,
    defaultLayers: ['grand-piano', 'shimmer-pad', 'arp', 'bass'],
  },
  {
    id: 'modern-anthem',
    name: 'Modern Worship',
    subtitle: 'Full piano, bass, shimmer & steady drums',
    defaultBpm: 78,
    hasDrums: true,
    hasArp: true,
    padFilterHz: 2100,
    pianoVelocity: 0.75,
    defaultLayers: ['grand-piano', 'shimmer-pad', 'arp', 'bass', 'drums'],
  },
  {
    id: 'joyful-praise',
    name: 'Joyful Praise',
    subtitle: 'Upbeat celebratory groove & bright keys',
    defaultBpm: 118,
    hasDrums: true,
    hasArp: true,
    padFilterHz: 2800,
    pianoVelocity: 0.85,
    defaultLayers: ['grand-piano', 'electric-piano', 'arp', 'bass', 'drums'],
  },
  {
    id: 'hymnal-strings',
    name: 'Hymnal Piano & Strings',
    subtitle: 'Classic sanctuary piano with orchestral strings',
    defaultBpm: 70,
    hasDrums: false,
    hasArp: false,
    padFilterHz: 1400,
    pianoVelocity: 0.72,
    defaultLayers: ['grand-piano', 'strings', 'bass'],
  },
  {
    id: 'gospel-organ',
    name: 'Gospel Keys & Organ',
    subtitle: 'Rich organ, electric piano & soulful groove',
    defaultBpm: 84,
    hasDrums: true,
    hasArp: false,
    padFilterHz: 2000,
    pianoVelocity: 0.78,
    defaultLayers: ['warm-organ', 'electric-piano', 'grand-piano', 'bass', 'drums'],
  },
  {
    id: 'spontaneous-flow',
    name: 'Spontaneous Flow',
    subtitle: 'Lush multi-key atmosphere for free worship',
    defaultBpm: 68,
    hasDrums: false,
    hasArp: true,
    padFilterHz: 1350,
    pianoVelocity: 0.58,
    defaultLayers: ['electric-piano', 'warm-organ', 'shimmer-pad', 'strings', 'arp'],
  },
  {
    id: 'intimate-rhodes',
    name: 'Intimate Rhodes',
    subtitle: 'Soft electric piano & warm bass pulse',
    defaultBpm: 72,
    hasDrums: false,
    hasArp: true,
    padFilterHz: 1250,
    pianoVelocity: 0.62,
    defaultLayers: ['electric-piano', 'shimmer-pad', 'bass'],
  },
  {
    id: 'six-eight-sway',
    name: '6/8 Worship Sway',
    subtitle: 'Rolling ballad feel with piano, strings & sway drums',
    defaultBpm: 68,
    hasDrums: true,
    hasArp: true,
    padFilterHz: 1700,
    pianoVelocity: 0.74,
    defaultLayers: ['grand-piano', 'strings', 'shimmer-pad', 'arp', 'bass', 'drums'],
  },
  {
    id: 'cinematic-stadium',
    name: 'Cinematic Stadium',
    subtitle: 'Arena worship pulse, brass/strings swell & big drums',
    defaultBpm: 82,
    hasDrums: true,
    hasArp: true,
    padFilterHz: 2400,
    pianoVelocity: 0.82,
    defaultLayers: ['grand-piano', 'shimmer-pad', 'strings', 'brass-swell', 'arp', 'bass', 'drums'],
  },
  {
    id: 'acoustic-campfire',
    name: 'Acoustic Campfire',
    subtitle: 'Picked acoustic guitar, warm piano & soft bass',
    defaultBpm: 76,
    hasDrums: false,
    hasArp: true,
    padFilterHz: 1450,
    pianoVelocity: 0.64,
    defaultLayers: ['acoustic-guitar', 'grand-piano', 'shimmer-pad', 'bass'],
  },
  {
    id: 'afro-gospel',
    name: 'Afro-Gospel Praise',
    subtitle: 'Joyful syncopated groove, Rhodes, bells & bass',
    defaultBpm: 112,
    hasDrums: true,
    hasArp: true,
    padFilterHz: 2600,
    pianoVelocity: 0.84,
    defaultLayers: ['electric-piano', 'celesta-bell', 'warm-organ', 'bass', 'drums'],
  },
  {
    id: 'cathedral-choir',
    name: 'Cathedral Choir & Organ',
    subtitle: 'Majestic pipe organ, angelic choir & strings',
    defaultBpm: 66,
    hasDrums: false,
    hasArp: false,
    padFilterHz: 1500,
    pianoVelocity: 0.68,
    defaultLayers: ['warm-organ', 'choir-pad', 'strings', 'brass-swell', 'bass'],
  },
  {
    id: 'lofi-devotion',
    name: 'Ambient Lo-Fi Devotion',
    subtitle: 'Muted Rhodes, crystal bells & gentle chill beat',
    defaultBpm: 70,
    hasDrums: true,
    hasArp: true,
    padFilterHz: 1150,
    pianoVelocity: 0.56,
    defaultLayers: ['electric-piano', 'celesta-bell', 'shimmer-pad', 'bass', 'drums'],
  },
  {
    id: 'power-ballad',
    name: 'Worship Power Ballad',
    subtitle: 'Emotional guitar lead, strings, piano & ballad drums',
    defaultBpm: 66,
    hasDrums: true,
    hasArp: true,
    padFilterHz: 1850,
    pianoVelocity: 0.78,
    defaultLayers: ['grand-piano', 'strings', 'shimmer-pad', 'lead-guitar', 'bass', 'drums'],
  },
];

export const PROGRESSION_PRESETS: ProgressionPreset[] = [
  {
    id: 'anthem',
    name: 'Classic Anthem',
    roman: ['I', 'V', 'vi', 'IV'],
    degrees: [0, 4, 5, 3],
    feel: 'Uplifting & timeless',
  },
  {
    id: 'devotion',
    name: 'Deep Devotion',
    roman: ['vi', 'IV', 'I', 'V'],
    degrees: [5, 3, 0, 4],
    feel: 'Reflective & soulful',
  },
  {
    id: 'hymn',
    name: 'Hymn & Grace',
    roman: ['I', 'IV', 'I', 'V'],
    degrees: [0, 3, 0, 4],
    feel: 'Traditional & grounded',
  },
  {
    id: 'surrender',
    name: 'Surrender',
    roman: ['IV', 'I', 'V', 'vi'],
    degrees: [3, 0, 4, 5],
    feel: 'Building & expectant',
  },
];

const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];
const MAJOR_QUALITIES = ['', 'm', 'm', '', '', 'm', 'dim'];
const MINOR_QUALITIES = ['m', 'dim', '', 'm', 'm', '', ''];

export function noteIndex(note: NoteName): number {
  return NOTE_NAMES.indexOf(note);
}

export function midiToNoteName(midi: number): string {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[pc]}${octave}`;
}

export function frequencyToMidi(freq: number): number {
  return Math.round(69 + 12 * Math.log2(freq / 440));
}

export interface ChordVoicing {
  symbol: string;
  bassNote: string;
  padNotes: string[];
  pianoNotes: string[];
  arpNotes: string[];
}

/**
 * Builds rich, warm worship chord voicings (add9 / suspended-friendly)
 * for a given key, mode, and diatonic scale degree (0..6).
 */
export function buildDiatonicChord(
  keyRoot: NoteName,
  mode: ScaleMode,
  degree: number
): ChordVoicing {
  const intervals = mode === 'major' ? MAJOR_INTERVALS : MINOR_INTERVALS;
  const qualities = mode === 'major' ? MAJOR_QUALITIES : MINOR_QUALITIES;
  const rootMidi = 48 + noteIndex(keyRoot); // C3 = 48

  const deg = ((degree % 7) + 7) % 7;
  const chordRootOffset = intervals[deg];
  const thirdOffset = intervals[(deg + 2) % 7] + (deg + 2 >= 7 ? 12 : 0);
  const fifthOffset = intervals[(deg + 4) % 7] + (deg + 4 >= 7 ? 12 : 0);
  const ninthOffset = intervals[(deg + 1) % 7] + 12 + (deg + 1 >= 7 ? 12 : 0);

  const chordRootMidi = rootMidi + chordRootOffset;
  const thirdMidi = rootMidi + thirdOffset;
  const fifthMidi = rootMidi + fifthOffset;
  const ninthMidi = rootMidi + ninthOffset;

  const quality = qualities[deg];
  const rootPc = NOTE_NAMES[(noteIndex(keyRoot) + chordRootOffset) % 12];
  const symbol = `${rootPc}${quality}`;

  // Bass sits in octave 2 (MIDI 36..47)
  let bassMidi = chordRootMidi - 12;
  if (bassMidi < 34) bassMidi += 12;

  return {
    symbol,
    bassNote: midiToNoteName(bassMidi),
    padNotes: [
      midiToNoteName(chordRootMidi),
      midiToNoteName(fifthMidi),
      midiToNoteName(thirdMidi + 12),
      midiToNoteName(ninthMidi),
    ],
    pianoNotes: [
      midiToNoteName(chordRootMidi),
      midiToNoteName(thirdMidi),
      midiToNoteName(fifthMidi),
      midiToNoteName(chordRootMidi + 12),
    ],
    arpNotes: [
      midiToNoteName(chordRootMidi + 12),
      midiToNoteName(fifthMidi + 12),
      midiToNoteName(ninthMidi + 12),
      midiToNoteName(thirdMidi + 12),
    ],
  };
}
