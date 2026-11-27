// harmony.js — the Harmony tab: sing against notes the app plays.
//
//  Drone mode:    the app holds a root note (or a whole chord) and you sing the
//                 interval you picked against it. Optionally the chord leaves out
//                 the note you're supposed to sing, so you have to find it.
//  Exercise mode: the app plays a short pattern in time with the metronome and you
//                 sing the same pattern at your interval (a parallel harmony line).
//                 Afterwards each note is scored by the % of time you were in the green.
//
// Throughout, the needle, pitch trail and glowing keyboard key coach you toward the
// TARGET note — the harmony note — not whatever note you happen to be nearest.

import * as audio from './audio.js';
import * as metronome from './metronome.js';
import * as pitch from './pitch.js';
import { INTERVALS, SCALES, keyLabels, midiToName, offsetFromTarget, pcName, pitchClass, prefersFlats, tuningStatus } from './notes.js';
import { loadStats, recordScore } from './storage.js';
import { setupMicButton, startListening } from './tuner.js';

const Tone = window.Tone;

const DEFAULT_RANGE = [48, 72]; // C3–C5, used until you set your range
const CHORDS = { major: [0, 4, 7], minor: [0, 3, 7] };
const SCORE_GRACE = 0.2; // seconds at the start of each note not scored (time to move)

// "Stay in key": how many scale steps each interval moves, and its generic name.
const SCALE_STEPS = { 0: 0, 3: 2, 4: 2, 5: 3, 7: 4, 8: 5, 9: 5, 12: 7 };
const GENERIC = { 0: 'unison', 3: '3rd', 4: '3rd', 5: '4th', 7: '5th', 8: '6th', 9: '6th', 12: 'octave' };

export const PATTERNS = {
  scale: { label: 'Scale', name: 'scale up & down', degrees: [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1, 0] },
  arpeggio: { label: '1-3-5-3-1', name: '1–3–5–3–1 arpeggio', degrees: [0, 2, 4, 2, 0] },
  melody: { label: 'Melody', name: '4-note melody (do–mi–re–do)', degrees: [0, 2, 1, 0] },
};

let settings = null;
let save = null;
let keyboard = null;
let coach = null;
let active = false;

let running = null; // null | 'drone' | 'exercise'
let exercise = null; // details of the exercise in progress
const hold = pitch.createHoldTracker();
let longestHold = 0;

const $ = (id) => document.getElementById(id);

export function initHarmony(o) {
  settings = o.settings;
  save = o.save;
  keyboard = o.keyboard;
  coach = pitch.createCoachView($('harmonyCoach'));

  buildControls();
  setupMicButton($('hMic'), $('hError'));
  metronome.bindBeatDots($('hBeatDots'));

  $('hStart').addEventListener('click', () => {
    if (running) stopAll();
    else if (settings.hMode === 'drone') startDrone();
    else startExercise();
  });
  $('hpDismiss').addEventListener('click', () => {
    save({ headphonesNoticeSeen: true });
    $('hpBanner').hidden = true;
  });

  pitch.onReading(onReading);

  // If the metronome takes the Transport back (Start pressed on the Play tab), stop the exercise.
  metronome.onChange(() => {
    if (running === 'exercise' && metronome.getMode() !== 'session') abortExercise();
    paintTempo();
  });

  refresh();
}

export function onShow() {
  active = true;
  $('hpBanner').hidden = settings.headphonesNoticeSeen;
  refresh();
}

export function onHide() {
  active = false;
  if (running === 'exercise') abortExercise();
}

/** Re-apply settings that other tabs can change (range, reference pitch). */
export function refreshFromOutside() {
  if (!settings) return; // not set up yet (called during start-up)
  if (running === 'drone') startDrone();
  refresh();
}

export const isRunning = () => running !== null;

// ---------------------------------------------------------------------------
// The plan: which notes the app plays and which notes you sing
// ---------------------------------------------------------------------------

function intervalSemis() {
  return settings.hInterval * (settings.hDirection === 'below' ? -1 : 1);
}

// Scale degrees the app plays (0 = root). A drone is just the root.
function melodyDegrees() {
  return settings.hMode === 'drone' ? [0] : PATTERNS[settings.hPattern].degrees;
}

// Semitones above the root for a scale degree (works for negative degrees too).
function degreeSemis(d) {
  const steps = SCALES[settings.hQuality];
  return steps[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
}

const inKey = () => settings.hMode === 'exercise' && settings.hDiatonic;

function userRange() {
  return settings.rangeLow !== null ? [settings.rangeLow, settings.rangeHigh] : DEFAULT_RANGE;
}

/**
 * Work out the actual notes. With octave "Auto", try every octave and keep the
 * one that puts the most of YOUR notes inside your vocal range.
 */
function plan() {
  const degrees = melodyDegrees();
  const iv = intervalSemis();
  const steps = SCALE_STEPS[settings.hInterval] * (settings.hDirection === 'below' ? -1 : 1);
  const [lo, hi] = userRange();
  const centre = (lo + hi) / 2;
  const build = (root) => {
    const melody = degrees.map((d) => root + degreeSemis(d));
    // Exact interval: every note moves by the same semitones (parallel harmony).
    // In key: every note moves by the same number of scale steps.
    const targets = degrees.map((d, i) => (inKey() ? root + degreeSemis(d + steps) : melody[i] + iv));
    const outside = targets.filter((t) => t < lo || t > hi).length;
    return { root, melody, targets, outside };
  };

  if (settings.hOctave !== 'auto') return build(settings.hRootPc + 12 * (Number(settings.hOctave) + 1));

  let best = null;
  for (let oct = 1; oct <= 6; oct++) {
    const p = build(settings.hRootPc + 12 * (oct + 1));
    const mean = p.targets.reduce((a, b) => a + b, 0) / p.targets.length;
    const score = -p.outside * 100 - Math.abs(mean - centre);
    if (!best || score > best.score) best = { ...p, score };
  }
  return best;
}

function flats() {
  return prefersFlats(settings.hRootPc, settings.hQuality);
}

// Notes for the drone: the root, or the chord minus (optionally) the note you sing.
function droneNotes(p) {
  if (!settings.hChord) return [p.root];
  const tones = CHORDS[settings.hQuality].map((s) => p.root + s);
  if (!settings.hMuteTarget) return tones;
  const targetPc = pitchClass(p.targets[0]);
  return tones.filter((m) => pitchClass(m) !== targetPc);
}

// ---------------------------------------------------------------------------
// Drone
// ---------------------------------------------------------------------------

function startDrone() {
  if (running === 'exercise') abortExercise();
  const p = plan();
  audio.setDroneVolume(settings.hDroneVolume);
  audio.startDrone(droneNotes(p), settings.hDroneInstrument);
  if (running !== 'drone') {
    longestHold = 0;
    hold.reset();
  }
  running = 'drone';
  showTarget(p.targets[0]);
  paintRunState();
  startListening($('hError'));
}

function stopAll() {
  if (running === 'exercise') abortExercise();
  audio.stopDrone();
  running = null;
  keyboard.setTargetStatus(null);
  paintRunState();
  refresh();
}

// ---------------------------------------------------------------------------
// Exercises
// ---------------------------------------------------------------------------

function startExercise() {
  audio.stopDrone();
  $('hResults').hidden = true;

  const p = plan();
  const count = p.melody.length;
  const beatsFor = (i) => (i === count - 1 ? 2 : 1); // last note rings for 2 beats
  const leadBeats = metronome.getCountIn() ? metronome.beatsPerBar() : 0;
  const totalBeats = leadBeats + p.melody.reduce((sum, _, i) => sum + beatsFor(i), 0);
  const spb = 60 / metronome.getBpm(); // seconds per beat

  // Take over the Transport: clicks for the count-in, and throughout if Click track is on.
  metronome.beginSession(settings.hClickTrack ? totalBeats : leadBeats);

  const startAt = Tone.now() + 0.15;
  let beat = leadBeats;
  const notes = p.melody.map((melody, i) => {
    const n = { melody, target: p.targets[i], beat, start: startAt + beat * spb, end: startAt + (beat + beatsFor(i)) * spb };
    beat += beatsFor(i);
    return n;
  });

  // Schedule every note on the Transport so it lands exactly on the beat.
  const ticks = (b) => `${Math.round(b * Tone.Transport.PPQ)}i`;
  const ids = notes.map((n, i) =>
    Tone.Transport.schedule((time) => {
      audio.playNote(n.melody, (n.end - n.start) * 0.92, time, settings.hPatternInstrument);
      Tone.Draw.schedule(() => {
        if (i > 0) keyboard.setPlayed(notes[i - 1].melody, false);
        keyboard.setPlayed(n.melody, true);
      }, time);
    }, ticks(n.beat)),
  );
  ids.push(Tone.Transport.schedule((time) => Tone.Draw.schedule(finishExercise, time), ticks(totalBeats)));

  exercise = { notes, ids, samples: [], pattern: settings.hPattern, current: null };
  running = 'exercise';
  keyboard.showRange(Math.min(...p.targets, ...p.melody), Math.max(...p.targets, ...p.melody));
  coach.setFlats(flats());
  showTarget(notes[0].target);
  coach.setFuture(targetAt);
  paintRunState();

  Tone.Transport.start(startAt);
  startListening($('hError'));
}

// Which note you should be singing at audio time t (the first one during the count-in).
function targetAt(t) {
  if (!exercise) return null;
  const { notes } = exercise;
  if (t < notes[0].start) return notes[0].target;
  for (const n of notes) if (t >= n.start && t < n.end) return n.target;
  return null;
}

function clearExerciseEvents() {
  for (const id of exercise.ids) Tone.Transport.clear(id);
  for (const n of exercise.notes) keyboard.setPlayed(n.melody, false);
  coach.setFuture(null);
}

function abortExercise() {
  if (!exercise) return;
  clearExerciseEvents();
  exercise = null;
  running = null;
  metronome.endSession();
  $('hNow').textContent = 'Stopped.';
  paintRunState();
  refresh();
}

function finishExercise() {
  if (!exercise) return;
  const ex = exercise;
  clearExerciseEvents();
  exercise = null;
  running = null;
  metronome.endSession();

  // Your voice reaches the mic a little after the app's note reaches your ears.
  const raw = Tone.context.rawContext;
  const lag = Math.min(0.3, (raw.outputLatency || 0) + (raw.baseLatency || 0));
  const heard = ex.samples.some((s) => s.midi !== null);

  const results = ex.notes.map((n) => {
    const from = n.start + SCORE_GRACE + lag;
    const to = n.end + lag;
    const window = ex.samples.filter((s) => s.t >= from && s.t < to);
    const green = window.filter((s) => s.midi !== null && Math.abs(offsetFromTarget(s.midi, n.target).cents) <= 10).length;
    return { target: n.target, pct: window.length ? Math.round((100 * green) / window.length) : 0, weight: to - from };
  });
  const totalWeight = results.reduce((a, r) => a + r.weight, 0);
  const overall = Math.round(results.reduce((a, r) => a + r.pct * r.weight, 0) / totalWeight);
  const newBest = heard ? recordScore(ex.pattern, overall) : false;

  showResults(results, overall, ex.pattern, newBest, heard);
  paintRunState();
  refresh();
}

function showResults(results, overall, pattern, newBest, heard) {
  const box = $('hResults');
  box.hidden = false;
  const scoreEl = $('hScore');
  scoreEl.textContent = heard ? `${overall}%` : '–';
  scoreEl.dataset.status = heard ? scoreStatus(overall) : 'idle';
  $('hScoreLabel').textContent = heard ? `${PATTERNS[pattern].label} · time in tune` : 'No voice detected — is the mic on?';
  $('hBest').textContent = newBest ? 'New best!' : `Best ${loadStats().bestScores[pattern] || 0}%`;
  $('hBest').classList.toggle('new-best', newBest);

  const list = $('hNoteScores');
  list.textContent = '';
  for (const r of results) {
    const pill = document.createElement('span');
    pill.className = 'note-score';
    pill.dataset.status = scoreStatus(r.pct);
    pill.innerHTML = `<b>${midiToName(r.target, flats())}</b>${r.pct}%`;
    list.appendChild(pill);
  }
  $('hNow').textContent = heard ? 'Done! Tap Start to go again.' : 'Done.';
}

// Colour for a score: same green / yellow / red language as the tuner.
function scoreStatus(pct) {
  return pct >= 70 ? 'good' : pct >= 40 ? 'close' : 'off';
}

// ---------------------------------------------------------------------------
// Live coaching from the mic
// ---------------------------------------------------------------------------

function onReading(r) {
  if (exercise) exercise.samples.push({ t: r.time, midi: r.midi });
  if (!active) return;

  let target = currentTarget;
  if (exercise) {
    target = targetAt(r.time);
    if (target !== exercise.current) {
      exercise.current = target;
      if (target !== null) {
        coach.setTarget(target);
        keyboard.setTarget(target);
        const i = exercise.notes.findIndex((n) => r.time < n.end);
        const next = exercise.notes[i + 1];
        const counting = r.time < exercise.notes[0].start;
        $('hNow').textContent = counting
          ? `Count-in… get ready for ${midiToName(target, flats())}`
          : `Sing ${midiToName(target, flats())}${next ? ` · next ${midiToName(next.target, flats())}` : ''}`;
      }
    }
  }

  coach.push(r);
  if (target === null) return;
  const status = r.midi !== null ? tuningStatus(offsetFromTarget(r.midi, target).cents) : null;
  keyboard.setTargetStatus(status);

  if (running === 'drone') {
    hold.update(r.time, status === 'good');
    longestHold = Math.max(longestHold, hold.current);
    $('hNow').textContent = `In tune for ${hold.current.toFixed(1)}s · longest ${longestHold.toFixed(1)}s`;
  }
}

let currentTarget = null;

function showTarget(midi) {
  currentTarget = midi;
  coach.setFlats(flats());
  coach.setTarget(midi);
  keyboard.setTarget(midi);
  if (midi !== null) keyboard.ensureVisible(midi);
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

function buildControls() {
  // Mode: Drone / Exercise
  bindSeg($('hModeSeg'), 'hMode', () => {
    if (running) stopAll();
    $('hResults').hidden = true;
  });

  // Root note + octave + major/minor
  $('hRoot').addEventListener('change', () => change({ hRootPc: Number($('hRoot').value) }));
  const oct = $('hOctave');
  oct.add(new Option('Auto', 'auto')); // picks the octave that fits your range
  for (const o of [2, 3, 4, 5]) oct.add(new Option(`Octave ${o}`, String(o)));
  oct.addEventListener('change', () => change({ hOctave: oct.value }));
  bindSeg($('hQualitySeg'), 'hQuality');

  // Interval chips
  const chips = $('hIntervals');
  for (const iv of INTERVALS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.setAttribute('role', 'radio');
    b.dataset.value = iv.semis;
    b.textContent = iv.short;
    b.title = iv.label;
    b.addEventListener('click', () => change({ hInterval: iv.semis }));
    chips.appendChild(b);
  }
  bindSeg($('hDirectionSeg'), 'hDirection');

  // Drone options
  const droneInst = $('hDroneInstrument');
  for (const i of audio.DRONE_INSTRUMENTS) droneInst.add(new Option(i.label, i.id));
  droneInst.addEventListener('change', () => change({ hDroneInstrument: droneInst.value }));
  bindSwitch($('hChordSwitch'), 'hChord');
  bindSwitch($('hMuteSwitch'), 'hMuteTarget');
  const vol = $('hDroneVolume');
  vol.value = settings.hDroneVolume;
  metronome.paintFill(vol);
  vol.addEventListener('input', () => {
    save({ hDroneVolume: Number(vol.value) });
    $('hDroneVolumeValue').textContent = vol.value;
    audio.setDroneVolume(settings.hDroneVolume);
    metronome.paintFill(vol);
  });
  $('hDroneVolumeValue').textContent = settings.hDroneVolume;

  // Exercise options
  const pats = $('hPatterns');
  for (const [id, pat] of Object.entries(PATTERNS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.setAttribute('role', 'radio');
    b.dataset.value = id;
    b.textContent = pat.label;
    b.addEventListener('click', () => change({ hPattern: id }));
    pats.appendChild(b);
  }
  const patInst = $('hPatternInstrument');
  for (const i of audio.INSTRUMENTS) patInst.add(new Option(i.label, i.id));
  patInst.addEventListener('change', () => change({ hPatternInstrument: patInst.value }));
  bindSwitch($('hClickSwitch'), 'hClickTrack');
  bindSwitch($('hKeySwitch'), 'hDiatonic');
  $('hBpmDown').addEventListener('click', () => setBpm(metronome.getBpm() - 2));
  $('hBpmUp').addEventListener('click', () => setBpm(metronome.getBpm() + 2));
}

function setBpm(v) {
  metronome.setBpm(v);
  save({ bpm: metronome.getBpm() });
}

// Save a change; if a drone is playing, it follows along live.
function change(values) {
  save(values);
  if (running === 'drone') startDrone();
  else if (running === 'exercise') abortExercise();
  refresh();
}

function bindSeg(seg, key, after) {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    after?.();
    change({ [key]: b.dataset.value });
  });
}

function bindSwitch(sw, key) {
  sw.addEventListener('click', () => change({ [key]: !settings[key] }));
}

/** Repaint every control from the settings and update the target preview. */
function refresh() {
  const p = plan();
  const f = flats();

  // Root select, spelled for the chosen key quality.
  const root = $('hRoot');
  const labels = keyLabels(settings.hQuality);
  root.textContent = '';
  labels.forEach((name, pc) => root.add(new Option(name, pc)));
  root.value = settings.hRootPc;
  $('hOctave').value = settings.hOctave;
  $('hDroneInstrument').value = settings.hDroneInstrument;
  $('hPatternInstrument').value = settings.hPatternInstrument;

  paintSeg($('hModeSeg'), settings.hMode);
  paintSeg($('hQualitySeg'), settings.hQuality);
  paintSeg($('hDirectionSeg'), settings.hDirection);
  paintChips($('hIntervals'), String(settings.hInterval));
  paintChips($('hPatterns'), settings.hPattern);
  $('hChordSwitch').setAttribute('aria-checked', String(settings.hChord));
  $('hMuteSwitch').setAttribute('aria-checked', String(settings.hMuteTarget));
  $('hMuteRow').hidden = !settings.hChord;
  $('hClickSwitch').setAttribute('aria-checked', String(settings.hClickTrack));
  $('hKeySwitch').setAttribute('aria-checked', String(settings.hDiatonic));

  document.querySelectorAll('[data-hmode]').forEach((el) => (el.hidden = el.dataset.hmode !== settings.hMode));
  paintTempo();

  // Direction makes no sense for unison.
  $('hDirectionSeg').classList.toggle('disabled', settings.hInterval === 0);

  // Plain-language summary of what you'll sing.
  const iv = INTERVALS.find((i) => i.semis === settings.hInterval);
  const dir = settings.hInterval === 0 ? '' : ` ${settings.hDirection}`;
  const key = `${pcName(settings.hRootPc, f)} ${settings.hQuality}`;
  let text;
  if (settings.hMode === 'drone') {
    text = `Drone on ${midiToName(p.root, f)} → you sing <b>${midiToName(p.targets[0], f)}</b> (${iv.label}${dir}).`;
  } else {
    const lo = Math.min(...p.targets);
    const hi = Math.max(...p.targets);
    const howFar = inKey() ? `a ${GENERIC[settings.hInterval]}${dir}, staying in key` : `a ${iv.label}${dir}`;
    text = `App plays the ${PATTERNS[settings.hPattern].name} in ${key} from ${midiToName(p.root, f)}. ` +
      `You sing it ${howFar}: <b>${midiToName(lo, f)}–${midiToName(hi, f)}</b>.`;
  }
  if (settings.rangeLow === null) text += ' <span class="muted">Set your range in the Tune tab to fit exercises to your voice.</span>';
  else if (p.outside) text += ` <span class="warn">${p.outside} note${p.outside > 1 ? 's' : ''} outside your range.</span>`;
  $('hSummary').innerHTML = text;

  // Muting explanation.
  if (settings.hChord) {
    const targetPc = pitchClass(p.targets[0]);
    const inChord = CHORDS[settings.hQuality].some((s) => pitchClass(p.root + s) === targetPc);
    $('hMuteHint').textContent = inChord
      ? `Leaves ${pcName(targetPc, f)} out of the chord so you have to find it.`
      : `${pcName(targetPc, f)} isn’t in the chord, so there’s nothing to mute.`;
  }

  // Preview the target on the keyboard and needle even before you press Start.
  if (!running && active) {
    showTarget(p.targets[0]);
    if (settings.hMode === 'exercise') keyboard.showRange(Math.min(...p.targets, ...p.melody), Math.max(...p.targets, ...p.melody));
  }
  paintRunState();
}

function paintTempo() {
  $('hBpmValue').textContent = `${metronome.getBpm()} BPM`;
  $('hMeterInfo').textContent = `${metronome.getMeter()} · count-in ${metronome.getCountIn() ? 'on' : 'off'}`;
}

function paintRunState() {
  const btn = $('hStart');
  btn.textContent = running ? 'Stop' : settings.hMode === 'drone' ? 'Start drone' : 'Start exercise';
  btn.classList.toggle('active', !!running);
  $('hBeatDots').hidden = settings.hMode !== 'exercise';
  if (!running && !exercise && $('hResults').hidden) {
    $('hNow').textContent = settings.hMode === 'drone' ? 'Press Start, then sing the glowing note.' : 'Press Start. The app plays; you sing the harmony.';
  }
}

function paintSeg(seg, value) {
  seg.querySelectorAll('button[data-value]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === value)));
}

function paintChips(wrap, value) {
  wrap.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.value === value)));
}
