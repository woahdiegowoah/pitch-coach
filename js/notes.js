// notes.js — small music-theory helpers shared by every part of the app.
//
// Inside the app every note is a MIDI number: 60 = C4 (middle C), 69 = A4.
// That keeps the math simple; we only turn numbers into names ("C♯4") for display.

export const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

// Which pitch classes (0 = C … 11 = B) are black keys on a piano.
const BLACK = new Set([1, 3, 6, 8, 10]);

// Scale recipes, written as semitone steps above the root.
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10], // natural minor
};

// Keys that are normally written with flats instead of sharps.
// (e.g. F major has B♭, D minor has B♭, but G major has F♯.)
const FLAT_KEYS = {
  major: new Set([5, 10, 3, 8, 1]), // F, B♭, E♭, A♭, D♭
  minor: new Set([2, 7, 0, 5, 10, 3]), // D, G, C, F, B♭, E♭
};

/** Pitch class (0–11) of a MIDI note. Works for negative numbers too. */
export function pitchClass(midi) {
  return ((midi % 12) + 12) % 12;
}

/** True if the note is a black key. */
export function isBlack(midi) {
  return BLACK.has(pitchClass(midi));
}

/** Octave number in scientific pitch notation (C4 = middle C). */
export function octaveOf(midi) {
  return Math.floor(midi / 12) - 1;
}

/** Should a given key/scale be spelled with flats? */
export function prefersFlats(tonicPc, scale) {
  const set = FLAT_KEYS[scale];
  return set ? set.has(tonicPc) : false;
}

/** Name of a pitch class without an octave, e.g. "F♯" or "G♭". */
export function pcName(pc, flats = false) {
  return (flats ? FLAT_NAMES : SHARP_NAMES)[pitchClass(pc)];
}

/** Full note name, e.g. midiToName(61) → "C♯4", midiToName(61, true) → "D♭4". */
export function midiToName(midi, flats = false) {
  return pcName(midi, flats) + octaveOf(midi);
}

/** Frequency in Hz of a MIDI note, given the reference pitch for A4 (default 440). */
export function midiToFreq(midi, a4 = 440) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

/** The (fractional) MIDI number for a frequency. 440 Hz → 69.0, 452 Hz → ~69.47. */
export function freqToMidi(freq, a4 = 440) {
  return 69 + 12 * Math.log2(freq / a4);
}

/** Set of pitch classes in a scale, or null when no scale is selected. */
export function scalePitchClasses(tonicPc, scale) {
  const steps = SCALES[scale];
  if (!steps) return null;
  return new Set(steps.map((s) => pitchClass(tonicPc + s)));
}

/** Labels for the 12 key choices, spelled the way musicians expect for the scale. */
export function keyLabels(scale) {
  return Array.from({ length: 12 }, (_, pc) => pcName(pc, prefersFlats(pc, scale === 'none' ? 'major' : scale)));
}

// ---------------------------------------------------------------------------
// Intervals and tuning
// ---------------------------------------------------------------------------

/** The intervals you can practise in the Harmony tab, in semitones. */
export const INTERVALS = [
  { semis: 0, short: 'Unison', label: 'unison' },
  { semis: 3, short: 'm3', label: 'minor 3rd' },
  { semis: 4, short: 'M3', label: 'major 3rd' },
  { semis: 5, short: '4th', label: 'perfect 4th' },
  { semis: 7, short: '5th', label: 'perfect 5th' },
  { semis: 8, short: 'm6', label: 'minor 6th' },
  { semis: 9, short: 'M6', label: 'major 6th' },
  { semis: 12, short: 'Octave', label: 'octave' },
];

/**
 * How far a sung pitch is from a target note, ignoring which octave you sing in.
 * (A man singing a woman's harmony part an octave down still counts as on target.)
 * Returns { cents, octaves }: cents is −600…+600, octaves is how many octaves away.
 */
export function offsetFromTarget(sungMidi, targetMidi) {
  const diff = sungMidi - targetMidi;
  const octaves = Math.round(diff / 12);
  return { cents: (diff - octaves * 12) * 100, octaves };
}

/** Colour band for a cents offset: 'good' ≤10, 'close' ≤30, otherwise 'off'. */
export function tuningStatus(cents) {
  const a = Math.abs(cents);
  if (a <= 10) return 'good';
  if (a <= 30) return 'close';
  return 'off';
}
