// app.js — wires the screen together: tabs, the Play tab controls, keyboard,
// stats, and the Tune / Harmony tabs.
//
// Each feature lives in its own module:
//   audio.js      instruments, drones          metronome.js  clicks + Tone.Transport
//   keyboard.js   the on-screen piano          pitch.js      mic, pitch detection, needle + trail
//   tuner.js      the Tune tab                 harmony.js    the Harmony tab
//   storage.js    settings + practice stats    notes.js      note names and music maths
// This file connects the buttons on screen to those modules and saves your choices.

import * as audio from './audio.js';
import * as metronome from './metronome.js';
import * as pitch from './pitch.js';
import * as tuner from './tuner.js';
import * as harmony from './harmony.js';
import { createKeyboard } from './keyboard.js';
import { addPracticeSeconds, bestScoreOverall, getStreak, loadSettings, loadStats, onStatsChange, saveSettings } from './storage.js';
import { keyLabels, midiToName, prefersFlats, scalePitchClasses } from './notes.js';

const $ = (sel) => document.querySelector(sel);
const settings = loadSettings();

// The keyboard window can start at C2, C3 or C4, so the full range is C2–C6.
const KB_LOWEST_START = 36; // C2
const KB_HIGHEST_START = 60; // C4 (keyboard then ends on C6)

let keyboard = null;
let currentTab = null;

boot();

function boot() {
  // Tone.js comes from a CDN. If it didn't load (offline on first ever visit),
  // there's nothing we can play — say so on the start screen.
  if (!window.Tone) {
    showStartError('Couldn’t load the audio engine. Check your connection and reload.');
    return;
  }

  audio.initAudio(settings);
  audio.setDroneVolume(settings.hDroneVolume);
  pitch.setA4(settings.a4);
  metronome.initMetronome(settings);

  keyboard = createKeyboard($('#keyboard'), {
    start: clampStart(settings.kbStart),
    minStart: KB_LOWEST_START,
    maxStart: KB_HIGHEST_START,
    onNoteOn: (midi) => {
      audio.noteOn(midi);
      tuner.handleKey(midi);
    },
    onNoteOff: (midi) => audio.noteOff(midi),
    onShift: (start) => {
      saveSettings({ kbStart: start });
      paintOctave();
    },
  });

  setupStartScreen();
  setupInstruments();
  setupVolume();
  setupScale();
  setupOctave();
  setupSustain();
  metronome.setupMetronomeUI(settings, saveSettings);

  tuner.initTuner({
    settings,
    save: saveSettings,
    keyboard,
    flats: scaleFlats,
    onA4Change: (hz) => {
      audio.setA4(hz);
      pitch.setA4(hz);
      harmony.refreshFromOutside?.();
    },
    onRangeChange: (lo, hi) => {
      centerKeyboardOn(lo, hi);
      harmony.refreshFromOutside();
    },
  });
  harmony.initHarmony({ settings, save: saveSettings, keyboard });

  setupStats();
  setupTabs();
  registerServiceWorker();
}

// ---------------------------------------------------------------------------
// Tap to start — iOS won't play any sound until the user taps something.
// ---------------------------------------------------------------------------
function setupStartScreen() {
  const start = $('#start');
  start.addEventListener('click', () => {
    // unlockAudio() must be called right here, inside the tap, for iOS.
    audio
      .unlockAudio()
      .catch(() => showStartError('Audio could not start. Tap again.'));
    start.classList.add('hidden');
    setTimeout(() => start.remove(), 400);

    // Phones can suspend audio (phone call, switching apps). Wake it on the next touch.
    document.addEventListener('pointerdown', audio.ensureRunning, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) audio.ensureRunning();
    });
    // Fetch the pitch detector now so it's cached for offline use.
    pitch.preloadDetector();
  });
}

function showStartError(msg) {
  const el = $('#startError');
  el.textContent = msg;
  el.hidden = false;
}

// ---------------------------------------------------------------------------
// Tabs: Play / Tune / Harmony
// ---------------------------------------------------------------------------
function setupTabs() {
  const tabs = document.querySelectorAll('.tab');
  const show = (name) => {
    if (name === currentTab) return;
    if (currentTab === 'tune') tuner.onHide();
    if (currentTab === 'harmony') harmony.onHide();

    tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
    document.querySelectorAll('.panel').forEach((p) => (p.hidden = p.dataset.panel !== name));
    currentTab = name;
    $('#app').dataset.tab = name; // lets CSS adjust layout per tab
    saveSettings({ tab: name });

    // Each tab decides what (if anything) glows on the keyboard.
    keyboard.setTarget(null);
    if (name === 'tune') tuner.onShow();
    if (name === 'harmony') harmony.onShow();
    // The Play tab doesn't use the mic, so free it (unless a drone is still running).
    if (name === 'play' && !harmony.isRunning()) pitch.stopMic();
  };
  tabs.forEach((t) => t.addEventListener('click', () => show(t.dataset.tab)));
  show(['play', 'tune', 'harmony'].includes(settings.tab) ? settings.tab : 'play');

  // The mic stops when the app goes to the background (phones require it anyway).
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pitch.stopMic();
  });
}

// ---------------------------------------------------------------------------
// Instrument picker
// ---------------------------------------------------------------------------
function setupInstruments() {
  const wrap = $('#instrumentChips');
  const status = $('#instrumentStatus');
  let current = settings.instrument;

  for (const { id, label } of audio.INSTRUMENTS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.id = id;
    chip.setAttribute('role', 'radio');
    chip.textContent = label;
    chip.addEventListener('click', () => {
      current = id;
      audio.setInstrument(id);
      saveSettings({ instrument: id });
      refresh();
    });
    wrap.appendChild(chip);
  }

  // Show which chip is selected and whether the piano is still loading.
  function refresh() {
    wrap.querySelectorAll('.chip').forEach((c) => {
      c.setAttribute('aria-checked', String(c.dataset.id === current));
      c.classList.toggle('loading', audio.getInstrumentState(c.dataset.id) === 'loading');
    });
    const state = audio.getInstrumentState(current);
    if (state === 'loading') {
      status.textContent = 'Loading piano samples… playing Pure tone until they arrive.';
      status.className = 'status';
    } else if (state === 'error') {
      status.textContent = 'Piano samples couldn’t load (offline?). Pure tone is filling in — reload when you’re online.';
      status.className = 'status warn';
    } else {
      status.textContent = '';
    }
  }

  audio.onInstrumentStatus(refresh);
  refresh();
}

// ---------------------------------------------------------------------------
// Volume
// ---------------------------------------------------------------------------
function setupVolume() {
  const slider = $('#volume');
  const out = $('#volumeValue');
  slider.value = settings.volume;
  out.textContent = settings.volume;
  metronome.paintFill(slider);

  slider.addEventListener('input', () => {
    const v = Number(slider.value);
    out.textContent = v;
    audio.setVolume(v);
    metronome.paintFill(slider);
    saveSettings({ volume: v });
  });
}

// ---------------------------------------------------------------------------
// Key / scale highlight
// ---------------------------------------------------------------------------
function setupScale() {
  const keySel = $('#keySelect');
  const scaleSel = $('#scaleSelect');

  // Fill the 12 key choices, spelled to match the scale (e.g. D♭ major but C♯ minor).
  function fillKeys() {
    const labels = keyLabels(scaleSel.value);
    keySel.textContent = '';
    labels.forEach((name, pc) => keySel.add(new Option(name, pc)));
    keySel.value = settings.keyTonic;
  }

  function apply() {
    const tonic = Number(keySel.value);
    const scale = scaleSel.value;
    keySel.disabled = scale === 'none';
    keyboard.setScale(scalePitchClasses(tonic, scale), tonic, prefersFlats(tonic, scale));
    saveSettings({ keyTonic: tonic, scale });
  }

  scaleSel.value = settings.scale;
  fillKeys();
  apply();

  keySel.addEventListener('change', apply);
  scaleSel.addEventListener('change', () => {
    settings.keyTonic = Number(keySel.value);
    fillKeys();
    apply();
  });
}

/** Spell notes with flats when the Play-tab key calls for it (used by the tuner). */
function scaleFlats() {
  return prefersFlats(settings.keyTonic, settings.scale);
}

// ---------------------------------------------------------------------------
// Octave shift
// ---------------------------------------------------------------------------
function setupOctave() {
  const shift = (semitones) => {
    const next = clampStart(keyboard.getStart() + semitones);
    keyboard.setStart(next);
    saveSettings({ kbStart: next });
    paintOctave();
  };
  $('#octDown').addEventListener('click', () => shift(-12));
  $('#octUp').addEventListener('click', () => shift(12));
  paintOctave();
}

function paintOctave() {
  const [lo, hi] = keyboard.getRange();
  $('#rangeLabel').textContent = `${midiToName(lo)}–${midiToName(hi)}`;
  $('#octDown').disabled = lo <= KB_LOWEST_START;
  $('#octUp').disabled = lo >= KB_HIGHEST_START;
}

function clampStart(midi) {
  const snapped = Math.round((midi - KB_LOWEST_START) / 12) * 12 + KB_LOWEST_START; // always start on a C
  return Math.max(KB_LOWEST_START, Math.min(KB_HIGHEST_START, snapped));
}

// After you set your range, show the keyboard window that best matches it.
function centerKeyboardOn(lo, hi) {
  const middle = (lo + hi) / 2;
  let best = KB_LOWEST_START;
  for (let s = KB_LOWEST_START; s <= KB_HIGHEST_START; s += 12) {
    if (Math.abs(s + 12 - middle) < Math.abs(best + 12 - middle)) best = s;
  }
  keyboard.setStart(best);
  saveSettings({ kbStart: best });
  paintOctave();
}

// ---------------------------------------------------------------------------
// Sustain toggle
// ---------------------------------------------------------------------------
function setupSustain() {
  const btn = $('#sustainBtn');
  const set = (on) => {
    btn.setAttribute('aria-pressed', String(on));
    audio.setSustain(on);
    saveSettings({ sustain: on });
  };
  btn.addEventListener('click', () => set(btn.getAttribute('aria-pressed') !== 'true'));
  set(!!settings.sustain);
}

// ---------------------------------------------------------------------------
// Practice stats: streak, best hold, best exercise score
// ---------------------------------------------------------------------------
function setupStats() {
  const paint = () => {
    const streak = getStreak();
    $('#statStreak').textContent = streak;
    $('#statHold').textContent = `${loadStats().bestHold.toFixed(1)}s`;
    const best = bestScoreOverall();
    $('#statScore').textContent = best ? `${best}%` : '–';
  };
  onStatsChange(paint);
  paint();

  // Count seconds of actual singing toward today's practice (30 s = a practice day).
  let last = null;
  let pending = 0;
  pitch.onReading((r) => {
    if (r.midi !== null && last !== null) pending += Math.min(0.1, r.time - last);
    last = r.time;
    if (pending >= 5) {
      addPracticeSeconds(pending);
      pending = 0;
    }
  });
  pitch.onMicState((on) => {
    if (!on && pending > 0) {
      addPracticeSeconds(pending);
      pending = 0;
    }
    last = null;
  });
}

// ---------------------------------------------------------------------------
// Offline support
// ---------------------------------------------------------------------------
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker failed:', err));
  });
}
