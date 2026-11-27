// audio.js — everything that makes sound when you press a key.
//
// Signal path:
//   keyboard instrument → level trim → keyboard volume (bus) ─┐
//   drone instrument    → level trim → drone volume ──────────┴→ light reverb → limiter → speakers
//   metronome clicks (metronome.js) ─────────────────────────────────────────→ limiter
//
// Drones get their own synth copies so tapping keys never cuts off a drone.
//
// Tone.js is loaded from a CDN <script> tag in index.html, so it lives on window.

const Tone = window.Tone;

// ---------------------------------------------------------------------------
// Instrument catalogue
// ---------------------------------------------------------------------------

export const INSTRUMENTS = [
  { id: 'piano', label: 'Piano' },
  { id: 'pure', label: 'Pure tone' },
  { id: 'organ', label: 'Organ' },
  { id: 'strings', label: 'Strings' },
  { id: 'voice', label: 'Voice' },
];

// Salamander Grand Piano samples hosted by the Tone.js project.
// One sample every 3 semitones is plenty: Tone.Sampler pitch-shifts the
// nearest sample to fill the gaps. We only load what the C2–C6 keyboard needs.
// NOTE: sw.js keeps a copy of this list so it can cache the samples for offline use.
export const PIANO_BASE = 'https://tonejs.github.io/audio/salamander/';
const PIANO_NOTES = [
  'A1', 'C2', 'D#2', 'F#2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4',
  'F#4', 'A4', 'C5', 'D#5', 'F#5', 'A5', 'C6', 'D#6',
];
// The sample files spell sharps with an "s": D#2 → Ds2.mp3
const PIANO_URLS = Object.fromEntries(PIANO_NOTES.map((n) => [n, n.replace('#', 's') + '.mp3']));

// Each instrument gets a level trim (in dB) so switching between them
// doesn't make you jump out of your seat.
const TRIM_DB = { piano: 0, pure: -12, organ: -12, strings: -10, voice: -6 };

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let master = null; // limiter — last stop before the speakers
let reverb = null; // shared room sound
let bus = null; // keyboard volume control
let droneBus = null; // drone volume control
const droneInstruments = {}; // drone synth copies, built the first time each is used
let drone = null; // the drone that's playing: { entry, freqs }
const instruments = {}; // id → { synth, out, state: 'loading' | 'ready' | 'error' }
let currentId = 'piano';
let a4 = 440; // reference pitch, so the keyboard matches the tuner
let sustainOn = false;

// Notes currently making sound: midi → { entry, freq }.
// We remember which instrument and exact frequency started each note so we
// can always stop it, even if you switched instruments in the meantime.
const sounding = new Map();
// Notes you've let go of that keep ringing only because sustain is on.
const pedalled = new Set();

const statusListeners = new Set();

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/**
 * Build the audio graph and start loading the piano samples.
 * Safe to call before the user taps (nothing plays until unlockAudio()).
 */
export function initAudio({ instrument = 'piano', volume = 80, sustain = false, a4: refPitch = 440 } = {}) {
  master = new Tone.Limiter(-1).toDestination();

  // A touch of room so synths don't sound harsh. Kept low so pitch stays clear.
  reverb = new Tone.Reverb({ decay: 2, preDelay: 0.01, wet: 0.14 }).connect(master);

  bus = new Tone.Volume(0).connect(reverb);
  droneBus = new Tone.Volume(0).connect(reverb);

  instruments.piano = buildPiano();
  instruments.pure = buildPure();
  instruments.organ = buildOrgan();
  instruments.strings = buildStrings();
  instruments.voice = buildVoice();

  for (const [id, entry] of Object.entries(instruments)) {
    entry.out.volume.value = TRIM_DB[id];
    entry.out.connect(bus);
  }

  currentId = instruments[instrument] ? instrument : 'piano';
  a4 = refPitch;
  setVolume(volume);
  sustainOn = sustain;
}

/**
 * Unlock audio. MUST be called directly inside a tap/click handler —
 * iOS only allows sound to start in response to a user gesture.
 */
export function unlockAudio() {
  try {
    // iOS 17+: play even when the ringer switch is on silent.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch {
    /* older browsers: ignore */
  }
  return Tone.start();
}

/** Wake the audio engine back up if the phone suspended it (calls, app switching). */
export function ensureRunning() {
  if (Tone.context.state !== 'running') Tone.context.resume().catch(() => {});
}

/** The shared limiter — the metronome connects here, skipping the reverb. */
export function getMasterInput() {
  return master;
}

// ---------------------------------------------------------------------------
// Instrument builders
// ---------------------------------------------------------------------------

function buildPiano() {
  const entry = { out: new Tone.Volume(0), state: 'loading', synth: null };
  entry.synth = new Tone.Sampler({
    urls: PIANO_URLS,
    baseUrl: PIANO_BASE,
    release: 1.2, // how long a note takes to fade after you let go
    onload: () => setStatus('piano', entry, 'ready'),
    onerror: () => setStatus('piano', entry, 'error'),
  }).connect(entry.out);
  return entry;
}

// A plain sine wave: no overtones, easiest to match with your voice.
function buildPure() {
  const out = new Tone.Volume(0);
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'sine' },
    envelope: { attack: 0.02, decay: 0.05, sustain: 1, release: 0.35 },
  }).connect(out);
  synth.maxPolyphony = 16;
  return { synth, out, state: 'ready' };
}

// Drawbar-style organ: a handful of harmonics mixed together, instant on/off,
// plus a little chorus for a rotating-speaker shimmer.
function buildOrgan() {
  const out = new Tone.Volume(0);
  const chorus = new Tone.Chorus({ frequency: 5.5, delayTime: 2.5, depth: 0.3, wet: 0.35 }).connect(out).start();
  const synth = new Tone.PolySynth(Tone.Synth, {
    // Harmonic strengths: fundamental, octave, 12th, 2 octaves, …
    oscillator: { type: 'custom', partials: [1, 0.7, 0.45, 0.35, 0, 0.2, 0, 0.18] },
    envelope: { attack: 0.008, decay: 0.01, sustain: 1, release: 0.09 },
  }).connect(chorus);
  synth.maxPolyphony = 16;
  return { synth, out, state: 'ready' };
}

// Soft string pad: three slightly detuned saws per note, slow swell, mellowed by a filter.
function buildStrings() {
  const out = new Tone.Volume(0);
  const filter = new Tone.Filter({ type: 'lowpass', frequency: 2200, Q: 0.6, rolloff: -12 }).connect(out);
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'fatsawtooth', count: 3, spread: 22 },
    envelope: { attack: 0.3, decay: 0.3, sustain: 0.85, release: 1.1 },
  }).connect(filter);
  synth.maxPolyphony = 12; // detuned saws are heavier on phone CPUs
  return { synth, out, state: 'ready' };
}

// "Ooh" voice: a buzzy source (like vocal cords) shaped by fixed resonant
// filters at the "oo" vowel formants (~330 Hz, ~800 Hz, ~2500 Hz), with a
// gentle vibrato. A low-passed "body" path keeps high notes from vanishing.
function buildVoice() {
  const out = new Tone.Volume(0);
  const vibrato = new Tone.Vibrato({ frequency: 5, depth: 0.06 });

  const paths = [
    { filter: { type: 'lowpass', frequency: 1000, Q: 0.7, rolloff: -24 }, gain: 0.35 }, // body
    { filter: { type: 'bandpass', frequency: 330, Q: 5 }, gain: 1.4 }, // formant 1
    { filter: { type: 'bandpass', frequency: 800, Q: 7 }, gain: 0.5 }, // formant 2
    { filter: { type: 'bandpass', frequency: 2500, Q: 9 }, gain: 0.12 }, // formant 3
  ];
  for (const p of paths) {
    const gain = new Tone.Gain(p.gain).connect(out);
    vibrato.connect(new Tone.Filter(p.filter).connect(gain));
  }

  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'sawtooth' },
    envelope: { attack: 0.12, decay: 0.2, sustain: 0.9, release: 0.5 },
  }).connect(vibrato);
  synth.maxPolyphony = 12;
  return { synth, out, state: 'ready' };
}

// ---------------------------------------------------------------------------
// Playing notes
// ---------------------------------------------------------------------------

/** The instrument to play right now (Pure Tone stands in while the piano loads). */
function playable() {
  const entry = instruments[currentId];
  return entry && entry.state === 'ready' ? entry : instruments.pure;
}

/** Start a note. `midi` is a MIDI number (60 = C4). */
export function noteOn(midi, velocity = 0.8) {
  if (!master) return;
  ensureRunning();
  // Pressing a note that's still ringing (e.g. sustained) restarts it cleanly.
  if (sounding.has(midi)) stopNow(midi);

  const entry = playable();
  const freq = midiFreq(midi);
  // Tone.immediate() = "right now", skipping Tone's scheduling look-ahead,
  // so the keyboard responds without delay.
  entry.synth.triggerAttack(freq, Tone.immediate(), velocity);
  sounding.set(midi, { entry, freq });
  pedalled.delete(midi);
}

/** Let go of a note. With sustain on it keeps ringing until sustain is turned off. */
export function noteOff(midi) {
  if (!sounding.has(midi)) return;
  if (sustainOn) {
    pedalled.add(midi);
    return;
  }
  stopNow(midi);
}

/** Silence everything immediately (used when switching instruments, etc.). */
export function allNotesOff() {
  for (const midi of [...sounding.keys()]) stopNow(midi);
  pedalled.clear();
}

function stopNow(midi) {
  const s = sounding.get(midi);
  if (!s) return;
  s.entry.synth.triggerRelease(s.freq, Tone.immediate());
  sounding.delete(midi);
  pedalled.delete(midi);
}

function midiFreq(midi) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

// ---------------------------------------------------------------------------
// Scheduled notes (exercises) and drones (Harmony tab)
// ---------------------------------------------------------------------------

/**
 * Play a note at an exact time (from Tone.Transport) for a set duration.
 * Used by exercises. Uses the same instruments as the keyboard.
 */
export function playNote(midi, durationSec, time, instrumentId) {
  const entry = instruments[instrumentId] && instruments[instrumentId].state === 'ready'
    ? instruments[instrumentId]
    : instruments.pure;
  entry.synth.triggerAttackRelease(midiFreq(midi), durationSec, time, 0.8);
}

// Instruments that can hold a note forever (the piano fades, so it can't drone).
export const DRONE_INSTRUMENTS = INSTRUMENTS.filter((i) => i.id !== 'piano');
const BUILDERS = { pure: buildPure, organ: buildOrgan, strings: buildStrings, voice: buildVoice };

/** Start holding one or more notes (MIDI numbers) until stopDrone() is called. */
export function startDrone(midis, instrumentId = 'strings') {
  if (!master) return;
  ensureRunning();
  stopDrone();
  const id = BUILDERS[instrumentId] ? instrumentId : 'strings';
  let entry = droneInstruments[id];
  if (!entry) {
    entry = BUILDERS[id]();
    entry.out.volume.value = TRIM_DB[id];
    entry.out.connect(droneBus);
    droneInstruments[id] = entry;
  }
  const freqs = midis.map(midiFreq);
  entry.synth.triggerAttack(freqs, Tone.immediate(), 0.7);
  drone = { entry, freqs };
}

export function stopDrone() {
  if (!drone) return;
  drone.entry.synth.triggerRelease(drone.freqs, Tone.immediate());
  drone = null;
}

export function isDroneOn() {
  return drone !== null;
}

/** Drone volume, 0–100 (same curve as the keyboard volume). */
export function setDroneVolume(percent) {
  setLevel(droneBus, percent);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function setInstrument(id) {
  if (!instruments[id] || id === currentId) return;
  allNotesOff();
  currentId = id;
}

export function getInstrumentState(id) {
  return instruments[id] ? instruments[id].state : 'error';
}

/** Keyboard volume, 0–100. Uses a squared curve so the slider feels even. */
export function setVolume(percent) {
  setLevel(bus, percent);
}

function setLevel(node, percent) {
  if (!node) return;
  const v = Math.max(0, Math.min(100, percent)) / 100;
  node.mute = v === 0;
  if (v > 0) node.volume.rampTo(20 * Math.log10(v * v), 0.05);
}

export function setSustain(on) {
  sustainOn = on;
  if (!on) {
    // Pedal up: release everything that was only ringing because of sustain.
    for (const midi of [...pedalled]) stopNow(midi);
  }
}

/** Reference pitch for A4 in Hz (430–450). Affects notes played from now on (restart a drone to apply). */
export function setA4(hz) {
  a4 = hz;
}

/** Get told when an instrument finishes loading (or fails): cb(id, state). */
export function onInstrumentStatus(cb) {
  statusListeners.add(cb);
  return () => statusListeners.delete(cb);
}

function setStatus(id, entry, state) {
  entry.state = state;
  for (const cb of statusListeners) cb(id, state);
}
