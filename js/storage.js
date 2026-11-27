// storage.js — remembers your settings between visits using localStorage.
//
// Everything lives under one key as a JSON object. If localStorage is
// unavailable (private browsing, storage blocked) the app still works,
// it just forgets your settings when you close it.

const KEY = 'pitchCoach.settings.v1';

// The settings a brand-new user starts with.
export const DEFAULTS = {
  tab: 'play', // which tab was open last: 'play' | 'tune' | 'harmony'
  instrument: 'piano', // 'piano' | 'pure' | 'organ' | 'strings' | 'voice'
  volume: 80, // keyboard volume, 0–100
  sustain: false, // sustain pedal toggle
  keyTonic: 0, // key of the scale highlight, as a pitch class (0 = C)
  scale: 'major', // 'none' | 'major' | 'minor'
  kbStart: 48, // lowest note on the keyboard (48 = C3)
  a4: 440, // reference pitch in Hz (adjustable later in the Tune tab)
};

let cache = null;

/** Read all settings (falls back to defaults for anything missing). */
export function loadSettings() {
  if (cache) return cache;
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    saved = {};
  }
  cache = { ...DEFAULTS, ...saved };
  return cache;
}

/** Change one or more settings and save them straight away. */
export function saveSettings(changes) {
  cache = { ...loadSettings(), ...changes };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // Storage full or blocked — not fatal, settings just won't persist.
  }
  return cache;
}
