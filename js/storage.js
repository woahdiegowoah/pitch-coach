// storage.js — remembers your settings and practice stats between visits.
//
// Two localStorage entries, each a JSON object:
//   pitchCoach.settings.v1 — every control you've set (instrument, tempo, range…)
//   pitchCoach.stats.v1    — practice streak, best hold, best exercise scores
// If localStorage is unavailable (private browsing, storage blocked) the app
// still works, it just forgets everything when you close it.

const KEY = 'pitchCoach.settings.v1';
const STATS_KEY = 'pitchCoach.stats.v1';

// The settings a brand-new user starts with.
export const DEFAULTS = {
  tab: 'play', // which tab was open last: 'play' | 'tune' | 'harmony'

  // Keyboard & instruments
  instrument: 'piano', // 'piano' | 'pure' | 'organ' | 'strings' | 'voice'
  volume: 80, // keyboard volume, 0–100
  sustain: false, // sustain pedal toggle
  keyTonic: 0, // key of the scale highlight, as a pitch class (0 = C)
  scale: 'major', // 'none' | 'major' | 'minor'
  kbStart: 48, // lowest note on the keyboard (48 = C3)

  // Metronome
  bpm: 90,
  meter: '4/4', // '2/4' | '3/4' | '4/4' | '6/8'
  metroVolume: 70,
  countIn: true, // 1 bar of clicks before exercises

  // Tuner
  a4: 440, // reference pitch in Hz (430–450)
  gateDb: -50, // mic noise gate: quieter sounds are ignored
  matchMode: false,

  // Your vocal range (MIDI numbers), or null when not set yet
  rangeLow: null,
  rangeHigh: null,
  voiceType: null, // 'bass' | 'baritone' | 'tenor' | 'alto' | 'soprano' | null (custom)

  // Harmony
  hMode: 'drone', // 'drone' | 'exercise'
  hRootPc: 0, // root note as a pitch class (0 = C)
  hOctave: 'auto', // 'auto' (fit my range) or an octave number as a string, e.g. '3'
  hQuality: 'major', // 'major' | 'minor' — chord and scale used for drones/exercises
  hInterval: 4, // semitones between the root/melody and the note you sing
  hDirection: 'above', // 'above' | 'below'
  hDroneInstrument: 'strings',
  hChord: false, // drone plays a full chord instead of just the root
  hMuteTarget: true, // leave out the chord tone you're meant to sing
  hDroneVolume: 70,
  hPattern: 'scale', // 'scale' | 'arpeggio' | 'melody'
  hPatternInstrument: 'piano',
  hClickTrack: true, // metronome clicks while the exercise plays
  hDiatonic: false, // exercises: harmony follows the scale instead of an exact interval
  headphonesNoticeSeen: false,
};

let cache = null;

/** Read all settings (falls back to defaults for anything missing). */
export function loadSettings() {
  if (cache) return cache;
  cache = { ...DEFAULTS, ...readJSON(KEY) };
  return cache;
}

/** Change one or more settings and save them straight away. */
export function saveSettings(changes) {
  // Mutate in place so every module holding the settings object sees the change.
  Object.assign(loadSettings(), changes);
  writeJSON(KEY, cache);
  return cache;
}

// ---------------------------------------------------------------------------
// Practice stats
// ---------------------------------------------------------------------------

const STATS_DEFAULTS = {
  days: [], // local dates you practised, e.g. "2026-11-27" (most recent last)
  todayDate: '',
  todaySeconds: 0, // seconds of singing detected today
  bestHold: 0, // longest hold in green in Match mode (seconds)
  bestScores: { scale: 0, arpeggio: 0, melody: 0 }, // best exercise score per pattern (%)
};

// Singing this many seconds in a day counts as a practice day.
const PRACTICE_SECONDS_FOR_STREAK = 30;

let stats = null;
const statsListeners = new Set();

export function loadStats() {
  if (stats) return stats;
  const saved = readJSON(STATS_KEY);
  stats = { ...STATS_DEFAULTS, ...saved, bestScores: { ...STATS_DEFAULTS.bestScores, ...(saved.bestScores || {}) } };
  return stats;
}

function saveStats() {
  writeJSON(STATS_KEY, stats);
  for (const cb of statsListeners) cb(stats);
}

/** Get told whenever stats change (to refresh the display). */
export function onStatsChange(cb) {
  statsListeners.add(cb);
}

/** Today's date in the phone's own time zone, as YYYY-MM-DD. */
function today(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Count today as a practice day. */
export function markPracticeDay() {
  loadStats();
  const t = today();
  if (!stats.days.includes(t)) {
    stats.days.push(t);
    stats.days = stats.days.slice(-400); // keep about a year
    saveStats();
  }
}

/** Add seconds of detected singing; 30 s in a day marks it as practised. */
export function addPracticeSeconds(seconds) {
  loadStats();
  const t = today();
  if (stats.todayDate !== t) {
    stats.todayDate = t;
    stats.todaySeconds = 0;
  }
  stats.todaySeconds += seconds;
  if (stats.todaySeconds >= PRACTICE_SECONDS_FOR_STREAK) markPracticeDay();
  else saveStats();
}

/** Consecutive practice days up to today (or yesterday, if you haven't practised yet today). */
export function getStreak() {
  const days = new Set(loadStats().days);
  let offset = days.has(today()) ? 0 : -1;
  let streak = 0;
  while (days.has(today(offset))) {
    streak++;
    offset--;
  }
  return streak;
}

/** Record a hold time; returns true if it's a new best. */
export function recordHold(seconds) {
  loadStats();
  if (seconds <= stats.bestHold) return false;
  stats.bestHold = Math.round(seconds * 10) / 10;
  saveStats();
  return true;
}

/** Record an exercise score (0–100); returns true if it's a new best for that pattern. */
export function recordScore(pattern, score) {
  loadStats();
  markPracticeDay();
  if (score <= (stats.bestScores[pattern] || 0)) return false;
  stats.bestScores[pattern] = score;
  saveStats();
  return true;
}

/** Highest score across all patterns. */
export function bestScoreOverall() {
  return Math.max(0, ...Object.values(loadStats().bestScores));
}

// ---------------------------------------------------------------------------

function readJSON(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch {
    return {};
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked — not fatal, things just won't persist.
  }
}
