// keyboard.js — the on-screen piano pinned to the bottom of every tab.
//
// • 2 octaves plus the top C (25 keys), with note names on the keys.
// • Multi-touch: every finger is tracked separately.
// • Slide-to-play: drag a finger across keys and each new key sounds.
// • Highlights the notes of the selected key/scale.
// • Can glow a "target" key (the note to sing), coloured green/yellow/red
//   by how close you are, and light up notes the app is playing.
//
// This file only draws keys and reports presses. It doesn't make sound itself:
// you pass in onNoteOn / onNoteOff callbacks and decide what happens.

import { isBlack, midiToName, pcName, pitchClass } from './notes.js';

const SPAN = 24; // semitones from the lowest to the highest key (2 octaves)

export function createKeyboard(container, { onNoteOn, onNoteOff, onShift, start = 48, minStart = 36, maxStart = 60 } = {}) {
  let startMidi = start;
  let scale = null; // { pcs: Set, tonicPc, flats } or null
  let target = null; // MIDI note to glow, or null
  let targetStatus = null; // 'good' | 'close' | 'off' | null
  const played = new Set(); // notes the app is playing right now
  const keyEls = new Map(); // midi → element

  // Which key each finger (pointer) is currently on: pointerId → midi | null
  const fingers = new Map();
  // How many fingers are on each key, so two fingers on one key = one note.
  const holds = new Map();

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  function render() {
    releaseAll();
    container.textContent = '';
    keyEls.clear();

    const midis = Array.from({ length: SPAN + 1 }, (_, i) => startMidi + i);
    const whiteCount = midis.filter((m) => !isBlack(m)).length;
    const whiteW = 100 / whiteCount; // each white key's width, in %
    const blackW = whiteW * 0.62;

    let whiteIndex = 0;
    for (const midi of midis) {
      const el = document.createElement('div');
      el.className = 'key ' + (isBlack(midi) ? 'black' : 'white');
      el.dataset.midi = midi;

      const label = document.createElement('span');
      label.className = 'key-label';
      el.appendChild(label);

      if (isBlack(midi)) {
        // Black keys sit on the line between two white keys.
        el.style.left = `${whiteIndex * whiteW - blackW / 2}%`;
        el.style.width = `${blackW}%`;
      } else {
        el.style.left = `${whiteIndex * whiteW}%`;
        el.style.width = `${whiteW}%`;
        whiteIndex++;
      }
      keyEls.set(midi, el);
      container.appendChild(el);
    }
    paintScale();
    paintTarget();
    for (const m of played) keyEls.get(m)?.classList.add('played');
  }

  // The target key glows; its colour shows how close your voice is.
  function paintTarget() {
    for (const [midi, el] of keyEls) {
      const isTarget = midi === target;
      el.classList.toggle('target', isTarget);
      if (isTarget && targetStatus) el.dataset.status = targetStatus;
      else delete el.dataset.status;
    }
  }

  // Move the 2-octave window so lo..hi is visible (as much as fits).
  function fitWindow(lo, hi) {
    if (lo >= startMidi && hi <= startMidi + SPAN) return;
    let best = startMidi;
    let bestMissing = Infinity;
    for (let s = minStart; s <= maxStart; s += 12) {
      const missing = Math.max(0, s - lo) + Math.max(0, hi - (s + SPAN));
      if (missing < bestMissing) {
        bestMissing = missing;
        best = s;
      }
    }
    if (best !== startMidi) {
      startMidi = best;
      render();
      onShift?.(startMidi);
    }
  }

  // Mark scale notes and refresh labels (sharps or flats depending on key).
  function paintScale() {
    const flats = scale ? scale.flats : false;
    for (const [midi, el] of keyEls) {
      const pc = pitchClass(midi);
      const inScale = scale ? scale.pcs.has(pc) : false;
      el.classList.toggle('in-scale', inScale);
      el.classList.toggle('out-scale', !!scale && !inScale);
      el.classList.toggle('tonic', !!scale && pc === scale.tonicPc);
      // White keys show the octave ("C4"); black keys are narrow, so just "C♯".
      el.firstChild.textContent = isBlack(midi) ? pcName(pc, flats) : midiToName(midi, flats);
    }
  }

  // -------------------------------------------------------------------------
  // Touch / mouse handling (Pointer Events cover both)
  // -------------------------------------------------------------------------

  // Find the key under a screen point. Black keys are drawn on top, so they win.
  function keyAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const key = el && el.closest ? el.closest('.key') : null;
    return key && container.contains(key) ? Number(key.dataset.midi) : null;
  }

  function press(midi) {
    const n = holds.get(midi) || 0;
    holds.set(midi, n + 1);
    if (n === 0) {
      keyEls.get(midi)?.classList.add('down');
      onNoteOn?.(midi);
    }
  }

  function release(midi) {
    const n = holds.get(midi) || 0;
    if (n <= 1) {
      holds.delete(midi);
      keyEls.get(midi)?.classList.remove('down');
      onNoteOff?.(midi);
    } else {
      holds.set(midi, n - 1);
    }
  }

  // Move a finger onto a new key (or off the keyboard when midi is null).
  function moveFinger(id, midi) {
    const prev = fingers.get(id);
    if (prev === midi) return;
    if (prev != null) release(prev);
    if (midi != null) press(midi);
    fingers.set(id, midi);
  }

  function liftFinger(id) {
    if (!fingers.has(id)) return;
    const midi = fingers.get(id);
    fingers.delete(id);
    if (midi != null) release(midi);
  }

  function releaseAll() {
    for (const id of [...fingers.keys()]) liftFinger(id);
  }

  container.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    // Touch pointers are "captured" by the key they started on. Release that
    // so the finger can slide freely; we look up the key under it ourselves.
    if (e.target.hasPointerCapture?.(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
    moveFinger(e.pointerId, keyAt(e.clientX, e.clientY));
  });

  // Listen on window so a slide that wanders off the keyboard still ends cleanly.
  window.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    moveFinger(e.pointerId, keyAt(e.clientX, e.clientY));
  });
  window.addEventListener('pointerup', (e) => liftFinger(e.pointerId));
  window.addEventListener('pointercancel', (e) => liftFinger(e.pointerId));

  // Never leave a note stuck if the app loses focus mid-press.
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseAll();
  });
  // Long-press shouldn't open a menu or start selecting text.
  container.addEventListener('contextmenu', (e) => e.preventDefault());

  render();

  // -------------------------------------------------------------------------
  // Public controls
  // -------------------------------------------------------------------------
  return {
    /** Change the lowest key (e.g. 36 = C2, 48 = C3, 60 = C4). */
    setStart(midi) {
      if (midi === startMidi) return;
      startMidi = midi;
      render();
    },
    getStart: () => startMidi,
    getRange: () => [startMidi, startMidi + SPAN],
    /** Highlight a scale: pcs = Set of pitch classes, or pass null to clear. */
    setScale(pcs, tonicPc = 0, flats = false) {
      scale = pcs ? { pcs, tonicPc, flats } : null;
      paintScale();
    },
    /** Glow the note you should sing (null to clear). */
    setTarget(midi) {
      if (midi === target) return;
      target = midi;
      targetStatus = null;
      paintTarget();
    },
    /** Colour the target key: 'good' | 'close' | 'off' | null. */
    setTargetStatus(status) {
      if (status === targetStatus) return;
      targetStatus = status;
      const el = keyEls.get(target);
      if (!el) return;
      if (status) el.dataset.status = status;
      else delete el.dataset.status;
    },
    /** Light up (or un-light) a note the app is playing. */
    setPlayed(midi, on) {
      if (on) played.add(midi);
      else played.delete(midi);
      keyEls.get(midi)?.classList.toggle('played', on);
    },
    /** Shift octaves if needed so this note is on screen. */
    ensureVisible(midi) {
      fitWindow(midi, midi);
    },
    /** Shift octaves so as much of lo..hi as possible is on screen. */
    showRange(lo, hi) {
      fitWindow(lo, hi);
    },
    releaseAll,
  };
}

export const KEYBOARD_SPAN = SPAN;
