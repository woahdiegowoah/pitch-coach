// tuner.js — the Tune tab.
//
//  • Live tuner: big note name, cents, needle, frequency and pitch trail.
//  • Match mode: tap a key, it plays, you sing it back. Shows hit/miss and
//    how long you held it in the green (your best hold is saved).
//  • Reference pitch (A4 = 430–450 Hz) and a mic noise gate.
//  • Range finder: sing your lowest and highest comfortable notes, or pick a
//    voice type. The keyboard and exercises then fit your voice.

import * as pitch from './pitch.js';
import { midiToName, offsetFromTarget, tuningStatus } from './notes.js';
import { loadStats, recordHold } from './storage.js';

// Typical comfortable ranges (MIDI numbers).
export const VOICE_TYPES = {
  bass: { label: 'Bass', low: 40, high: 64 }, // E2–E4
  baritone: { label: 'Baritone', low: 45, high: 69 }, // A2–A4
  tenor: { label: 'Tenor', low: 48, high: 72 }, // C3–C5
  alto: { label: 'Alto', low: 53, high: 77 }, // F3–F5
  soprano: { label: 'Soprano', low: 60, high: 84 }, // C4–C6
};

const A4_MIN = 430;
const A4_MAX = 450;
const MIN_HOLD = 0.3; // seconds in green that count as a "hit"
const RANGE_HOLD = 1.2; // seconds a note must be held steady to capture it

let ui = null;
let opts = null;
let settings = null;
let save = null;
let coach = null;
let active = false; // is the Tune tab showing?

const $ = (id) => document.getElementById(id);

/**
 * @param o.settings, o.save       — settings object and saver
 * @param o.keyboard               — to glow the target key
 * @param o.onA4Change(hz)         — reference pitch changed
 * @param o.onRangeChange(lo, hi)  — vocal range saved
 * @param o.flats()                — whether to spell notes with flats
 */
export function initTuner(o) {
  opts = o;
  settings = o.settings;
  save = o.save;
  coach = pitch.createCoachView($('tuneCoach'));

  setupMicButton($('tuneMic'), $('tuneError'));
  setupLevelMeter();
  setupMatchMode();
  setupReferencePitch();
  setupGate();
  setupRange();

  pitch.onReading((r) => {
    if (!active) return;
    coach.push(r);
    matchReading(r);
    rangeReading(r);
  });
}

export function onShow() {
  active = true;
  coach.setFlats(opts.flats());
  coach.setTarget(settings.matchMode ? match.target : null);
  opts.keyboard.setTarget(settings.matchMode ? match.target : null);
}

export function onHide() {
  active = false;
  cancelWizard();
}

/** Keyboard key pressed (only matters in Match mode on this tab). */
export function handleKey(midi) {
  if (!active || !settings.matchMode) return;
  match.target = midi;
  match.hold.reset();
  match.attempt = null;
  coach.setTarget(midi);
  opts.keyboard.setTarget(midi);
  setPill('Sing!', 'idle');
  startListening($('tuneError'));
}

// ---------------------------------------------------------------------------
// Mic button + level meter (the mic button pattern is shared with Harmony)
// ---------------------------------------------------------------------------

/** Wire a mic toggle button. Its label and state follow the mic everywhere. */
export function setupMicButton(btn, errorEl) {
  const label = btn.querySelector('span');
  const paint = (on) => {
    btn.setAttribute('aria-pressed', String(on));
    label.textContent = on ? 'Listening' : 'Start listening';
  };
  pitch.onMicState(paint);
  paint(pitch.isListening());
  btn.addEventListener('click', () => {
    if (pitch.isListening()) pitch.stopMic();
    else startListening(errorEl);
  });
}

/** Turn the mic on, showing a friendly message if that fails. */
export async function startListening(errorEl) {
  try {
    errorEl.hidden = true;
    await pitch.startMic();
    return true;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
    return false;
  }
}

function setupLevelMeter() {
  const fill = $('tuneLevel');
  const gate = $('tuneGateMark');
  const pct = (db) => Math.max(0, Math.min(100, ((db + 80) / 80) * 100)); // −80…0 dB
  const paintGate = () => (gate.style.left = pct(settings.gateDb) + '%');
  paintGate();
  opts.paintGate = paintGate;
  pitch.onReading((r) => {
    if (!active) return;
    fill.style.width = pct(r.db) + '%';
    fill.classList.toggle('open', r.db >= settings.gateDb);
  });
  pitch.onMicState((on) => {
    if (!on) fill.style.width = '0%';
  });
}

// ---------------------------------------------------------------------------
// Match mode
// ---------------------------------------------------------------------------

const match = {
  target: null,
  hold: pitch.createHoldTracker(),
  attempt: null, // { start, lastVoice, best }
  hits: 0,
  tries: 0,
};

function setupMatchMode() {
  const sw = $('matchSwitch');
  const body = $('matchBody');
  const paint = () => {
    sw.setAttribute('aria-checked', String(settings.matchMode));
    body.hidden = !settings.matchMode;
  };
  sw.addEventListener('click', () => {
    save({ matchMode: !settings.matchMode });
    if (!settings.matchMode) {
      match.target = null;
      coach.setTarget(null);
      opts.keyboard.setTarget(null);
    } else {
      setPill('Tap a key', 'idle');
    }
    paint();
  });
  paint();
  $('holdBest').textContent = formatSec(loadStats().bestHold);
  setPill('Tap a key', 'idle');
}

function matchReading(r) {
  if (!settings.matchMode || match.target === null) return;
  const sung = r.midi !== null;
  const status = sung ? tuningStatus(offsetFromTarget(r.midi, match.target).cents) : 'idle';
  opts.keyboard.setTargetStatus(sung ? status : null);

  // Hold timer: seconds continuously in green.
  const finished = match.hold.update(r.time, status === 'good');
  if (finished !== null && finished >= MIN_HOLD && recordHold(finished)) {
    $('holdBest').textContent = formatSec(finished);
    flashBest();
  }
  $('holdNow').textContent = formatSec(match.hold.current);

  // Attempts: from when you start singing until ~0.4 s of silence.
  if (sung) {
    if (!match.attempt) match.attempt = { start: r.time, lastVoice: r.time, best: 0 };
    match.attempt.lastVoice = r.time;
    match.attempt.best = Math.max(match.attempt.best, match.hold.current);
    setPill(status === 'good' ? 'Hit' : status === 'close' ? 'Close' : 'Miss', status);
  } else if (match.attempt && r.time - match.attempt.lastVoice > 0.4) {
    const a = match.attempt;
    match.attempt = null;
    if (a.lastVoice - a.start >= 0.25) {
      match.tries++;
      const hit = a.best >= MIN_HOLD;
      if (hit) match.hits++;
      $('matchTally').textContent = `${match.hits}/${match.tries}`;
      setPill(hit ? 'Hit ✓' : 'Miss ✗', hit ? 'good' : 'off');
    }
  }
}

function setPill(text, status) {
  const pill = $('matchPill');
  pill.textContent = text;
  pill.dataset.status = status;
}

function flashBest() {
  const el = $('holdBest').parentElement;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

function formatSec(s) {
  return `${(s || 0).toFixed(1)}s`;
}

// ---------------------------------------------------------------------------
// Reference pitch and noise gate
// ---------------------------------------------------------------------------

function setupReferencePitch() {
  const value = $('a4Value');
  const set = (hz) => {
    const v = Math.max(A4_MIN, Math.min(A4_MAX, Math.round(hz)));
    save({ a4: v });
    value.textContent = `${v} Hz`;
    $('a4Down').disabled = v <= A4_MIN;
    $('a4Up').disabled = v >= A4_MAX;
    opts.onA4Change(v);
  };
  $('a4Down').addEventListener('click', () => set(settings.a4 - 1));
  $('a4Up').addEventListener('click', () => set(settings.a4 + 1));
  $('a4Reset').addEventListener('click', () => set(440));
  set(settings.a4);
}

function setupGate() {
  const slider = $('gateSlider');
  const out = $('gateValue');
  const paint = () => {
    out.textContent = `${settings.gateDb} dB`;
    const pct = ((slider.value - slider.min) / (slider.max - slider.min)) * 100;
    slider.style.setProperty('--fill', pct + '%');
  };
  slider.value = settings.gateDb;
  pitch.setGate(settings.gateDb);
  paint();
  slider.addEventListener('input', () => {
    save({ gateDb: Number(slider.value) });
    pitch.setGate(settings.gateDb);
    paint();
    opts.paintGate();
  });
}

// ---------------------------------------------------------------------------
// Range finder
// ---------------------------------------------------------------------------

const wizard = {
  step: null, // null | 'low' | 'high'
  low: null,
  captured: null,
  values: [],
  since: 0,
};

function setupRange() {
  const types = $('voiceTypes');
  for (const [id, v] of Object.entries(VOICE_TYPES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.id = id;
    b.setAttribute('role', 'radio');
    b.textContent = v.label;
    b.addEventListener('click', () => saveRange(v.low, v.high, id));
    types.appendChild(b);
  }
  $('findRangeBtn').addEventListener('click', startWizard);
  $('wizardRetry').addEventListener('click', () => beginStep(wizard.step));
  $('wizardCancel').addEventListener('click', cancelWizard);
  $('wizardNext').addEventListener('click', () => {
    if (wizard.step === 'low') {
      wizard.low = wizard.captured;
      beginStep('high');
    } else {
      let lo = wizard.low;
      let hi = wizard.captured;
      if (hi < lo) [lo, hi] = [hi, lo];
      saveRange(lo, hi, null);
      cancelWizard();
    }
  });
  paintRange();
}

function saveRange(low, high, voiceType) {
  save({ rangeLow: low, rangeHigh: high, voiceType });
  paintRange();
  opts.onRangeChange(low, high);
}

function paintRange() {
  const { rangeLow: lo, rangeHigh: hi, voiceType } = settings;
  $('rangeValue').textContent = lo === null
    ? 'Not set'
    : `${midiToName(lo)}–${midiToName(hi)}${voiceType ? ` · ${VOICE_TYPES[voiceType].label}` : ''}`;
  $('voiceTypes').querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.id === voiceType)));
}

async function startWizard() {
  $('rangeWizard').hidden = false;
  $('findRangeBtn').hidden = true;
  beginStep('low');
  await startListening($('tuneError'));
}

function beginStep(step) {
  Object.assign(wizard, { step, captured: null, values: [], since: 0 });
  $('wizardStep').textContent = step === 'low'
    ? 'Step 1 of 2 — sing your LOWEST comfortable note and hold it steady.'
    : 'Step 2 of 2 — now your HIGHEST comfortable note. Hold it steady.';
  $('wizardNote').textContent = '–';
  $('wizardProgress').style.width = '0%';
  $('wizardNext').disabled = true;
  $('wizardNext').textContent = step === 'low' ? 'Next' : 'Save range';
}

function cancelWizard() {
  wizard.step = null;
  const w = $('rangeWizard');
  if (w) w.hidden = true;
  const b = $('findRangeBtn');
  if (b) b.hidden = false;
}

// Capture a note once it's been held steady (within ±40 cents) for RANGE_HOLD seconds.
function rangeReading(r) {
  if (!wizard.step || wizard.captured !== null) return;
  if (r.midi === null) {
    wizard.values = [];
    $('wizardProgress').style.width = '0%';
    return;
  }
  const mid = wizard.values.length ? middle(wizard.values) : r.midi;
  if (!wizard.values.length || Math.abs(r.midi - mid) > 0.4) {
    wizard.values = [r.midi];
    wizard.since = r.time;
  } else {
    wizard.values.push(r.midi);
  }
  const note = Math.round(middle(wizard.values));
  $('wizardNote').textContent = midiToName(note);
  const progress = Math.min(1, (r.time - wizard.since) / RANGE_HOLD);
  $('wizardProgress').style.width = `${progress * 100}%`;
  if (progress >= 1) {
    if (wizard.step === 'high' && note < wizard.low + 5) {
      $('wizardStep').textContent = `${midiToName(note)} is too close to your low note (${midiToName(wizard.low)}). Go higher and hold it.`;
      wizard.values = [];
      return;
    }
    wizard.captured = note;
    $('wizardNote').textContent = `${midiToName(note)} ✓`;
    $('wizardNext').disabled = false;
  }
}

function middle(values) {
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
}
