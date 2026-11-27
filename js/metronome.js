// metronome.js — clicks in time, driven by Tone.Transport.
//
// How timing works: Tone.Transport is the app's musical clock. One "beat" here
// is one Transport quarter note, and the Transport tempo is the click tempo.
// (In 6/8 each click is an eighth note, so the BPM counts eighth notes.)
// A single repeating event fires on every beat; it decides whether to click
// and tells the screen to flash the beat dot, perfectly in sync with the sound.
//
// Two ways the Transport gets started:
//   • "free"    — you pressed Start on the metronome.
//   • "session" — an exercise (harmony.js) is running; clicks can be limited
//                 to the count-in bar or play throughout.

import { getMasterInput } from './audio.js';

const Tone = window.Tone;

export const BPM_MIN = 40;
export const BPM_MAX = 220;

// Beats per bar and how strongly each beat is accented (2 = downbeat, 1 = secondary).
export const METERS = {
  '2/4': [2, 0],
  '3/4': [2, 0, 0],
  '4/4': [2, 0, 0, 0],
  '6/8': [2, 0, 0, 1, 0, 0],
};

// Click pitches are kept above 1100 Hz so the tuner never mistakes them for your voice.
const CLICK_HZ = [1320, 1568, 1976]; // normal, secondary, downbeat
const CLICK_VEL = [0.5, 0.7, 1];

let synth = null;
let vol = null;
let bpm = 90;
let meter = '4/4';
let countIn = true;
let mode = 'off'; // 'off' | 'free' | 'session'
let sessionClickBeats = 0; // in a session, click only on beats before this number

const beatListeners = new Set();
const changeListeners = new Set();

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export function initMetronome(settings) {
  vol = new Tone.Volume(0).connect(getMasterInput());
  // A short sine "blip" makes a clean, unobtrusive click.
  synth = new Tone.Synth({
    oscillator: { type: 'sine' },
    envelope: { attack: 0.001, decay: 0.06, sustain: 0, release: 0.02 },
  }).connect(vol);

  setBpm(settings.bpm);
  setMeter(settings.meter);
  setVolume(settings.metroVolume);
  countIn = settings.countIn;

  // One event on every beat, forever. Whether it makes a sound is decided inside.
  Tone.Transport.scheduleRepeat(onBeatEvent, '4n', 0);
}

// Runs slightly ahead of time; `time` is the exact moment the beat should sound.
function onBeatEvent(time) {
  const beat = Math.round(Tone.Transport.getTicksAtTime(time) / Tone.Transport.PPQ);
  const accents = METERS[meter];
  const inBar = beat % accents.length;
  const accent = accents[inBar];
  const audible = mode === 'free' || (mode === 'session' && beat < sessionClickBeats);

  if (audible) synth.triggerAttackRelease(CLICK_HZ[accent], 0.03, time, CLICK_VEL[accent]);

  // Tone.Draw runs the screen update exactly when the click is heard.
  Tone.Draw.schedule(() => {
    for (const cb of beatListeners) cb({ beat, inBar, beats: accents.length, accent, audible });
  }, time);
}

/** Start the metronome on its own (the Start button). */
export function start() {
  stop(); // also ends any running exercise
  mode = 'free';
  Tone.Transport.start('+0.05');
  emitChange();
}

/** Stop the metronome (or an exercise using it). */
export function stop() {
  Tone.Transport.stop(); // also rewinds to beat 0
  const wasOn = mode !== 'off';
  mode = 'off';
  if (wasOn) emitChange();
}

/**
 * Hand the Transport to an exercise. The caller schedules its notes, then
 * starts Tone.Transport itself. Clicks sound only on beats before clickBeats.
 */
export function beginSession(clickBeats) {
  stop();
  mode = 'session';
  sessionClickBeats = clickBeats;
  emitChange();
}

export function endSession() {
  if (mode === 'session') stop();
}

export const isRunning = () => mode === 'free';
export const getMode = () => mode;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function setBpm(value) {
  bpm = Math.round(Math.max(BPM_MIN, Math.min(BPM_MAX, Number(value) || 90)));
  Tone.Transport.bpm.value = bpm;
  emitChange();
}

export function setMeter(id) {
  meter = METERS[id] ? id : '4/4';
  Tone.Transport.timeSignature = METERS[meter].length;
  emitChange();
}

export function setVolume(percent) {
  const v = Math.max(0, Math.min(100, percent)) / 100;
  vol.mute = v === 0;
  if (v > 0) vol.volume.rampTo(20 * Math.log10(v * v), 0.05);
}

export function setCountIn(on) {
  countIn = on;
  emitChange();
}

export const getBpm = () => bpm;
export const getMeter = () => meter;
export const getCountIn = () => countIn;
export const beatsPerBar = () => METERS[meter].length;

/** cb({ beat, inBar, beats, accent, audible }) on every beat, in sync with the sound. */
export function onBeat(cb) {
  beatListeners.add(cb);
}

/** cb() whenever tempo, meter, count-in or running state changes. */
export function onChange(cb) {
  changeListeners.add(cb);
}

function emitChange() {
  for (const cb of changeListeners) cb();
}

// ---------------------------------------------------------------------------
// Tap tempo: tap a few times and the BPM follows your taps.
// ---------------------------------------------------------------------------

let taps = [];

/** Call on every tap. Returns the new BPM, or null until there are 2+ taps. */
export function tap() {
  const now = performance.now();
  // A pause of over 2 seconds starts a fresh count.
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  taps = taps.slice(-6);
  if (taps.length < 2) return null;
  const gaps = taps.slice(1).map((t, i) => t - taps[i]);
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  setBpm(60000 / avg);
  return bpm;
}

// ---------------------------------------------------------------------------
// Beat dots: a row of dots that flash with the clicks. Used on the Play tab
// and during exercises.
// ---------------------------------------------------------------------------

export function bindBeatDots(container) {
  let dots = [];
  const build = () => {
    container.textContent = '';
    dots = METERS[meter].map((accent) => {
      const d = document.createElement('span');
      d.className = 'beat-dot' + (accent === 2 ? ' down' : accent === 1 ? ' second' : '');
      d.addEventListener('animationend', () => d.classList.remove('flash'));
      container.appendChild(d);
      return d;
    });
  };
  build();
  onChange(() => {
    if (dots.length !== METERS[meter].length) build();
  });
  onBeat(({ inBar, beats }) => {
    if (!container.offsetParent) return; // hidden tab: don't queue up flashes
    if (beats !== dots.length) build();
    const d = dots[inBar];
    // Restart the CSS flash animation.
    d.classList.remove('flash');
    void d.offsetWidth;
    d.classList.add('flash');
  });
}

// ---------------------------------------------------------------------------
// Play tab controls
// ---------------------------------------------------------------------------

export function setupMetronomeUI(settings, save) {
  const $ = (id) => document.getElementById(id);
  const toggle = $('metroToggle');
  const bpmValue = $('bpmValue');
  const slider = $('bpmSlider');
  const meterSeg = $('meterSeg');
  const volume = $('metroVolume');
  const volumeValue = $('metroVolumeValue');
  const countSwitch = $('countInSwitch');

  bindBeatDots($('beatDots'));

  const refresh = () => {
    bpmValue.textContent = bpm;
    slider.value = bpm;
    paintFill(slider);
    meterSeg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.meter === meter)));
    countSwitch.setAttribute('aria-checked', String(countIn));
    toggle.textContent = mode === 'free' ? 'Stop' : 'Start';
    toggle.classList.toggle('active', mode === 'free');
    toggle.setAttribute('aria-pressed', String(mode === 'free'));
  };
  onChange(refresh);

  const changeBpm = (v) => {
    setBpm(v);
    save({ bpm });
  };

  toggle.addEventListener('click', () => (mode === 'free' ? stop() : start()));
  $('bpmDown').addEventListener('click', () => changeBpm(bpm - 1));
  $('bpmUp').addEventListener('click', () => changeBpm(bpm + 1));
  slider.addEventListener('input', () => changeBpm(slider.value));

  const tapBtn = $('tapBtn');
  // pointerdown (not click) so the tap registers the instant your finger lands.
  tapBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (tap() !== null) save({ bpm });
    tapBtn.classList.remove('flash');
    void tapBtn.offsetWidth;
    tapBtn.classList.add('flash');
  });

  meterSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-meter]');
    if (!b) return;
    setMeter(b.dataset.meter);
    save({ meter });
  });

  volume.value = settings.metroVolume;
  volumeValue.textContent = settings.metroVolume;
  paintFill(volume);
  volume.addEventListener('input', () => {
    const v = Number(volume.value);
    setVolume(v);
    volumeValue.textContent = v;
    paintFill(volume);
    save({ metroVolume: v });
  });

  countSwitch.addEventListener('click', () => {
    setCountIn(!countIn);
    save({ countIn });
  });

  refresh();
}

// Fill a slider's track up to the thumb (CSS reads --fill).
export function paintFill(slider) {
  const pct = ((slider.value - slider.min) / (slider.max - slider.min)) * 100;
  slider.style.setProperty('--fill', pct + '%');
}
