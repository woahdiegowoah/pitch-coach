// app.js — wires the screen together: tabs, controls, keyboard and audio.
//
// Each feature lives in its own module (audio.js, keyboard.js, storage.js …).
// This file just connects the buttons on screen to those modules and saves
// your choices so they're still there next time.

import * as audio from './audio.js';
import { createKeyboard } from './keyboard.js';
import { loadSettings, saveSettings } from './storage.js';
import { keyLabels, midiToName, prefersFlats, scalePitchClasses } from './notes.js';

const $ = (sel) => document.querySelector(sel);
const settings = loadSettings();

// The keyboard window can start at C2, C3 or C4, so the full range is C2–C6.
const KB_LOWEST_START = 36; // C2
const KB_HIGHEST_START = 60; // C4 (keyboard then ends on C6)

let keyboard = null;

boot();

function boot() {
  // Tone.js comes from a CDN. If it didn't load (offline on first ever visit),
  // there's nothing we can play — say so on the start screen.
  if (!window.Tone) {
    showStartError("Couldn't load the audio engine. Check your connection and reload.");
    return;
  }

  audio.initAudio(settings);

  keyboard = createKeyboard($('#keyboard'), {
    start: clampStart(settings.kbStart),
    onNoteOn: (midi) => audio.noteOn(midi),
    onNoteOff: (midi) => audio.noteOff(midi),
  });

  setupStartScreen();
  setupTabs();
  setupInstruments();
  setupVolume();
  setupScale();
  setupOctave();
  setupSustain();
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
    tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
    document.querySelectorAll('.panel').forEach((p) => (p.hidden = p.dataset.panel !== name));
    saveSettings({ tab: name });
  };
  tabs.forEach((t) => t.addEventListener('click', () => show(t.dataset.tab)));
  show(['play', 'tune', 'harmony'].includes(settings.tab) ? settings.tab : 'play');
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
      status.textContent = "Piano samples couldn't load (offline?). Pure tone is filling in — reload when you're online.";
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
  paintSlider(slider);

  slider.addEventListener('input', () => {
    const v = Number(slider.value);
    out.textContent = v;
    audio.setVolume(v);
    paintSlider(slider);
    saveSettings({ volume: v });
  });
}

// Fill the slider track up to the thumb (CSS reads --fill).
function paintSlider(slider) {
  const pct = ((slider.value - slider.min) / (slider.max - slider.min)) * 100;
  slider.style.setProperty('--fill', pct + '%');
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

// ---------------------------------------------------------------------------
// Octave shift
// ---------------------------------------------------------------------------
function setupOctave() {
  const down = $('#octDown');
  const up = $('#octUp');
  const label = $('#rangeLabel');

  function update() {
    const [lo, hi] = keyboard.getRange();
    label.textContent = `${midiToName(lo)}–${midiToName(hi)}`;
    down.disabled = lo <= KB_LOWEST_START;
    up.disabled = lo >= KB_HIGHEST_START;
  }

  function shift(semitones) {
    const next = clampStart(keyboard.getStart() + semitones);
    keyboard.setStart(next);
    saveSettings({ kbStart: next });
    update();
  }

  down.addEventListener('click', () => shift(-12));
  up.addEventListener('click', () => shift(12));
  update();
}

function clampStart(midi) {
  const snapped = Math.round((midi - KB_LOWEST_START) / 12) * 12 + KB_LOWEST_START; // always start on a C
  return Math.max(KB_LOWEST_START, Math.min(KB_HIGHEST_START, snapped));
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
// Offline support
// ---------------------------------------------------------------------------
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker failed:', err));
  });
}
