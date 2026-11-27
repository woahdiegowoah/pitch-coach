// pitch.js — listens to the microphone and works out what note you're singing.
//
// Pipeline, about 60 times a second:
//   mic → analyser (raw waveform) → volume gate → Pitchy (McLeod pitch method)
//       → keep only clear readings between 70 and 1100 Hz
//       → median of the last 5 readings (smooths out jitter and odd jumps)
//       → tell every listener { time, freq, midi, db }
//
// This file also has the "coach" display used by the Tune and Harmony tabs:
// the big note name, needle gauge, and scrolling pitch trail.

import { freqToMidi, midiToName, offsetFromTarget, tuningStatus } from './notes.js';

const Tone = window.Tone;

const PITCHY_URL = 'https://cdn.jsdelivr.net/npm/pitchy@4.1.0/+esm';
const MIN_HZ = 70;
const MAX_HZ = 1100;
const MIN_CLARITY = 0.9; // 0–1: how sure Pitchy is that this is a clear, pitched sound
const SMOOTH_COUNT = 5; // median of this many readings
const WINDOW = 2048; // samples analysed per reading (~43 ms)
const SILENCE_RESET = 0.12; // seconds without a clear reading before we say "silent"

let detector = null;
let analyser = null;
let source = null;
let sink = null;
let stream = null;
let buffer = null;
let rafId = 0;
let listening = false;
let starting = null;

let gateDb = -50;
let a4 = 440;
let recent = []; // last few clear frequencies
let lastClear = 0;

const readingListeners = new Set();
const stateListeners = new Set();

// ---------------------------------------------------------------------------
// Microphone
// ---------------------------------------------------------------------------

/** Fetch Pitchy early (after the start tap) so it's cached for offline use. */
export function preloadDetector() {
  import(PITCHY_URL).catch(() => {});
}

/**
 * Turn the mic on. Resolves true when listening, or throws an Error with a
 * friendly message (blocked permission, no HTTPS, offline before first load…).
 */
export function startMic() {
  if (listening) return Promise.resolve(true);
  if (starting) return starting;
  starting = (async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('This browser can’t use the microphone here. Open the app over https.');
    }
    let PitchDetector;
    try {
      ({ PitchDetector } = await import(PITCHY_URL));
    } catch {
      throw new Error('Couldn’t load the pitch detector. Connect to the internet once, then it works offline.');
    }

    // iOS: tell Safari we're recording as well as playing.
    setAudioSession('play-and-record');
    try {
      // All the "phone call" processing OFF: it smears pitch and fights singing.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch (err) {
      setAudioSession('playback');
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        throw new Error('Microphone access is blocked. Allow it in your browser’s site settings, then try again.');
      }
      if (err && err.name === 'NotFoundError') throw new Error('No microphone found.');
      throw new Error('Couldn’t start the microphone.');
    }

    const ctx = Tone.context;
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = WINDOW;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    // Some browsers only process nodes that lead to the speakers, so connect
    // through a silent gain. You never hear the mic.
    sink = ctx.createGain();
    sink.gain.value = 0;
    analyser.connect(sink);
    sink.connect(ctx.rawContext.destination);

    buffer = new Float32Array(WINDOW);
    detector = PitchDetector.forFloat32Array(WINDOW);
    recent = [];
    listening = true;
    loop();
    emitState();
    return true;
  })();
  starting.finally(() => (starting = null)).catch(() => {});
  return starting;
}

export function stopMic() {
  if (!listening) return;
  listening = false;
  cancelAnimationFrame(rafId);
  try {
    source.disconnect();
    analyser.disconnect();
    sink.disconnect();
  } catch {
    /* already disconnected */
  }
  stream.getTracks().forEach((t) => t.stop());
  stream = source = analyser = sink = null;
  recent = [];
  setAudioSession('playback');
  emitState();
}

export const isListening = () => listening;

function setAudioSession(type) {
  try {
    if (navigator.audioSession) navigator.audioSession.type = type;
  } catch {
    /* not supported */
  }
}

/** Ignore sounds quieter than this (dBFS, e.g. −50). */
export function setGate(db) {
  gateDb = db;
}

/** Reference pitch for A4, so notes and cents match the keyboard. */
export function setA4(hz) {
  a4 = hz;
}
export const getA4 = () => a4;

/** cb({ time, freq, midi, db }) about 60×/s while listening. freq/midi are null when silent. */
export function onReading(cb) {
  readingListeners.add(cb);
  return () => readingListeners.delete(cb);
}

/** cb(isListening) when the mic turns on or off. */
export function onMicState(cb) {
  stateListeners.add(cb);
}

function emitState() {
  for (const cb of stateListeners) cb(listening);
}

// The detection loop. requestAnimationFrame is only used to *read* the mic
// in step with the screen; all musical timing lives on Tone.Transport.
function loop() {
  if (!listening) return;
  rafId = requestAnimationFrame(loop);

  analyser.getFloatTimeDomainData(buffer);
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
  const db = 20 * Math.log10(Math.sqrt(sum / buffer.length) || 1e-9);
  const now = Tone.context.currentTime;

  let freq = null;
  if (db >= gateDb) {
    const [f, clarity] = detector.findPitch(buffer, Tone.context.sampleRate);
    if (clarity >= MIN_CLARITY && f >= MIN_HZ && f <= MAX_HZ) freq = f;
  }

  if (freq) {
    recent.push(freq);
    if (recent.length > SMOOTH_COUNT) recent.shift();
    lastClear = now;
  } else if (now - lastClear > SILENCE_RESET) {
    recent = [];
  }

  const smoothed = recent.length ? median(recent) : null;
  const reading = { time: now, freq: smoothed, midi: smoothed ? freqToMidi(smoothed, a4) : null, db };
  for (const cb of readingListeners) cb(reading);
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ---------------------------------------------------------------------------
// Hold tracker: measures how long you stay in the green.
// ---------------------------------------------------------------------------

/**
 * update(time, inGreen) every reading. Returns the length of a hold when one
 * finishes (you left green for longer than `grace` seconds), otherwise null.
 */
export function createHoldTracker(grace = 0.15) {
  let start = null;
  let lastGood = 0;
  let current = 0;
  return {
    update(time, good) {
      if (good) {
        if (start === null) start = time;
        lastGood = time;
        current = time - start;
        return null;
      }
      if (start !== null && time - lastGood > grace) {
        const finished = lastGood - start;
        start = null;
        current = 0;
        return finished;
      }
      return null;
    },
    get current() {
      return current;
    },
    reset() {
      start = null;
      current = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Coach display: note name + needle gauge + pitch trail
// ---------------------------------------------------------------------------

const GAUGE_RANGE = 50; // cents shown either side of centre
const GAUGE_ANGLE = 62; // degrees the needle swings either side

/**
 * Build the coach display inside `root`.
 *   coach.setTarget(midi | null) — coach toward this note (null = free tuner)
 *   coach.setFuture(fn | null)   — fn(time) → upcoming target, drawn ahead of "now"
 *   coach.push(reading)          — feed every mic reading
 *   coach.setFlats(bool)         — spell notes with flats
 */
export function createCoachView(root, { seconds = 8 } = {}) {
  root.classList.add('coach');
  root.innerHTML = `
    <div class="coach-top">
      <div class="coach-note">
        <div class="coach-name">–</div>
        <div class="coach-sub">&nbsp;</div>
      </div>
      <svg class="gauge" viewBox="0 0 160 92" aria-hidden="true">
        ${gaugeArcs()}
        <g class="gauge-ticks">${gaugeTicks()}</g>
        <g class="gauge-needle"><line x1="80" y1="84" x2="80" y2="22"/></g>
        <circle class="gauge-hub" cx="80" cy="84" r="5"/>
      </svg>
      <div class="coach-readout">
        <div class="coach-cents">–</div>
        <div class="coach-hz">&nbsp;</div>
      </div>
    </div>
    <canvas class="trail" aria-label="Pitch trail: your pitch over the last ${seconds} seconds"></canvas>`;

  const nameEl = root.querySelector('.coach-name');
  const subEl = root.querySelector('.coach-sub');
  const centsEl = root.querySelector('.coach-cents');
  const hzEl = root.querySelector('.coach-hz');
  const needle = root.querySelector('.gauge-needle');
  const canvas = root.querySelector('.trail');
  const g = canvas.getContext('2d');

  let target = null;
  let future = null;
  let flats = false;
  let samples = []; // { t, y (midi shown on the graph), status, target }
  let center = null; // vertical centre of the trail (MIDI), eased for smooth motion
  let lastStatus = '';

  function setStatus(status) {
    if (status !== lastStatus) {
      root.dataset.status = status;
      lastStatus = status;
    }
  }

  function setNeedle(cents) {
    const c = Math.max(-GAUGE_RANGE, Math.min(GAUGE_RANGE, cents));
    needle.setAttribute('transform', `rotate(${(c / GAUGE_RANGE) * GAUGE_ANGLE} 80 84)`);
  }

  function showIdle() {
    nameEl.textContent = target !== null ? midiToName(target, flats) : '–';
    subEl.textContent = target !== null ? 'Sing!' : ' ';
    centsEl.textContent = '–';
    hzEl.textContent = ' ';
    setNeedle(0);
    setStatus('idle');
  }

  function push(reading) {
    const { time, midi, freq } = reading;
    let y = null;
    let status = 'idle';

    if (midi === null) {
      showIdle();
    } else if (target !== null) {
      // Coach toward the TARGET note (any octave), not the nearest note.
      const { cents, octaves } = offsetFromTarget(midi, target);
      status = tuningStatus(cents);
      y = target + cents / 100;
      nameEl.textContent = midiToName(target, flats);
      subEl.textContent = hint(cents, octaves, midi);
      centsEl.textContent = formatCents(cents);
      hzEl.textContent = `${freq.toFixed(1)} Hz`;
      setNeedle(cents);
    } else {
      // Free tuner: show the nearest note.
      const nearest = Math.round(midi);
      const cents = (midi - nearest) * 100;
      status = tuningStatus(cents);
      y = midi;
      nameEl.textContent = midiToName(nearest, flats);
      subEl.textContent = status === 'good' ? 'In tune' : cents < 0 ? 'Flat ↑' : 'Sharp ↓';
      centsEl.textContent = formatCents(cents);
      hzEl.textContent = `${freq.toFixed(1)} Hz`;
      setNeedle(cents);
    }
    setStatus(status);
    samples.push({ t: time, y, status, target });
    const cutoff = time - seconds - 0.5;
    while (samples.length && samples[0].t < cutoff) samples.shift();
    draw(time);
  }

  function hint(cents, octaves, midi) {
    if (Math.abs(cents) <= 10) {
      return octaves ? `In tune · ${octaves < 0 ? 'octave below' : 'octave above'}` : 'In tune';
    }
    if (Math.abs(cents) > 100) return `You: ${midiToName(Math.round(midi), flats)} · ${cents < 0 ? 'higher ↑' : 'lower ↓'}`;
    return cents < 0 ? 'Sing higher ↑' : 'Sing lower ↓';
  }

  // --- Pitch trail --------------------------------------------------------

  function draw(now) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return; // hidden
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    // Time axis: the past on the left; with an upcoming-target lane, "now" sits at 78%.
    const ahead = future ? 2 : 0;
    const span = seconds + ahead;
    const t0 = now - seconds;
    const x = (t) => ((t - t0) / span) * w;

    // Vertical centre follows the target (or your voice), eased so it glides.
    const latest = samples.length ? samples[samples.length - 1] : null;
    const want = target !== null ? target : latest && latest.y !== null ? latest.y : center;
    if (want !== null) center = center === null ? want : center + (want - center) * 0.08;
    if (center === null) return;
    const half = 3.5; // semitones above and below the centre
    const y = (m) => h / 2 - ((m - center) / half) * (h / 2);

    // Semitone grid with note names.
    g.font = '10px system-ui, sans-serif';
    g.textBaseline = 'middle';
    for (let m = Math.ceil(center - half); m <= Math.floor(center + half); m++) {
      const yy = Math.round(y(m)) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.06)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(26, yy);
      g.lineTo(w, yy);
      g.stroke();
      g.fillStyle = 'rgba(231,236,242,0.4)';
      g.fillText(midiToName(m, flats), 2, yy);
    }

    // Target line (past part from stored samples).
    g.strokeStyle = 'rgba(143,176,255,0.55)';
    g.lineWidth = 6;
    g.lineCap = 'round';
    g.beginPath();
    let prev = null;
    for (const s of samples) {
      if (s.target === null) {
        prev = null;
        continue;
      }
      if (prev && prev.target === s.target && s.t - prev.t < 0.25) g.lineTo(x(s.t), y(s.target));
      else g.moveTo(x(s.t), y(s.target));
      prev = s;
    }
    if (target !== null && !future) g.lineTo(x(now), y(target));
    g.stroke();

    // Upcoming targets (exercises): dashed, to the right of "now".
    if (future) {
      g.save();
      g.setLineDash([6, 6]);
      g.beginPath();
      let last = null;
      for (let t = now; t <= now + ahead; t += 0.05) {
        const m = future(t);
        if (m === null || m === undefined) {
          last = null;
          continue;
        }
        if (last === m) g.lineTo(x(t), y(m));
        else g.moveTo(x(t), y(m));
        last = m;
      }
      g.stroke();
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.25)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x(now), 0);
      g.lineTo(x(now), h);
      g.stroke();
    }

    // Your pitch: one path per colour so it draws fast.
    g.lineWidth = 3;
    for (const [status, color] of [['off', '#f85149'], ['close', '#e3b341'], ['good', '#3fb950']]) {
      g.strokeStyle = color;
      g.beginPath();
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1];
        const b = samples[i];
        if (b.status !== status || a.y === null || b.y === null || b.t - a.t > 0.1) continue;
        if (Math.abs(a.y - b.y) > 2) continue; // don't draw big jumps as lines
        g.moveTo(x(a.t), clampY(y(a.y), h));
        g.lineTo(x(b.t), clampY(y(b.y), h));
      }
      g.stroke();
    }
  }

  return {
    setTarget(midi) {
      target = midi;
      if (midi === null) future = null;
      showIdle();
    },
    setFuture(fn) {
      future = fn;
    },
    setFlats(on) {
      flats = on;
    },
    push,
    reset() {
      samples = [];
      center = null;
      showIdle();
      g.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}

function clampY(v, h) {
  return Math.max(2, Math.min(h - 2, v));
}

function formatCents(c) {
  const r = Math.round(c);
  return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r)}¢`;
}

// Coloured zones of the gauge: red | yellow | green | yellow | red.
function gaugeArcs() {
  const zones = [[-50, -30, 'off'], [-30, -10, 'close'], [-10, 10, 'good'], [10, 30, 'close'], [30, 50, 'off']];
  return zones.map(([a, b, cls]) => `<path class="zone ${cls}" d="${arc(a, b)}"/>`).join('');
}

function gaugeTicks() {
  return [-50, -30, -10, 0, 10, 30, 50].map((c) => {
    const [x1, y1] = polar(c, 58);
    const [x2, y2] = polar(c, c === 0 ? 50 : 54);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  }).join('');
}

function polar(cents, r) {
  const a = ((cents / GAUGE_RANGE) * GAUGE_ANGLE - 90) * (Math.PI / 180);
  return [(80 + r * Math.cos(a)).toFixed(2), (84 + r * Math.sin(a)).toFixed(2)];
}

function arc(fromCents, toCents) {
  const r = 66;
  const [x1, y1] = polar(fromCents, r);
  const [x2, y2] = polar(toCents, r);
  return `M${x1} ${y1} A${r} ${r} 0 0 1 ${x2} ${y2}`;
}
