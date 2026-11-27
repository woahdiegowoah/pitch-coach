# Pitch Coach

A mobile-first web app that helps you sing in tune and practise harmonising against notes the app plays.
It's plain HTML, CSS and JavaScript with no build step, so it deploys to GitHub Pages as-is. It also installs to your
home screen and works offline.

## What's inside

| Tab | What it does |
|---|---|
| **Play** | 2-octave multi-touch keyboard (slide to play, C2–C6 via octave buttons). Five instruments: Salamander piano, pure tone, organ, strings and an "ooh" voice. Sustain, volume, and key/scale highlighting. Metronome with 40–220 BPM, tap tempo, 2/4 3/4 4/4 6/8, accented downbeat, its own volume and a 1-bar count-in. Practice stats. |
| **Tune** | Live tuner with a big note name, cents, needle, frequency and an 8-second pitch trail. Match mode: tap a key, sing it back, and see hit/miss plus a hold timer; your best hold is saved. Reference pitch from 430 to 450 Hz. Mic noise gate. Range finder, or voice-type presets. |
| **Harmony** | Drone of a root note or a chord, with an option to mute the note you should sing. Intervals from unison to octave, above or below. Exercises in time with the metronome: a scale, a 1-3-5-3-1 arpeggio or a 4-note melody, each with per-note and overall scores. |

Colour language everywhere: **green** = within ±10 cents, **yellow** = ±10–30, **red** = more than 30 cents off.

## Deploy to GitHub Pages

1. Create a repository (for example `pitch-coach`) and push these files to the `main` branch, with
   `index.html` at the root.
2. On GitHub, open the repo, then go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**, then pick **Branch: `main`**
   and **Folder: `/ (root)`**, and click **Save**.
4. Wait a minute, then open `https://<your-username>.github.io/pitch-coach/`.
   The Pages settings screen shows the exact link once it's live.

Pages serves over HTTPS, which the microphone and offline mode both need.

**Updating:** push new commits to `main`. Pages redeploys automatically. The app always fetches the newest
files when it's online. If a phone still shows an old version, close the app fully and reopen it.
When you change app files, bump `VERSION` in `sw.js` so the service worker clears old caches.

## Install on your phone

- **iPhone (Safari):** Share → **Add to Home Screen**.
- **Android (Chrome):** ⋮ menu → **Install app** (or **Add to Home screen**).

Open it once while online, so it can cache Tone.js, Pitchy and the piano samples. After that it works in
airplane mode.

## Tips

- **Headphones** are best for the Harmony tab. Without them the mic hears the app's notes instead of your voice.
- On iPhone with iOS 17 or later, sound plays even when the ringer switch is on silent. On older iOS, flip the
  switch off silent.
- If background noise shows up as notes, raise the **Mic noise gate** in the Tune tab. If quiet singing isn't
  picked up, lower it.
- In 6/8 the metronome clicks every eighth note, so the BPM counts eighth notes.
- Exercises use the tempo, time signature and count-in from the metronome. By default your harmony line moves by
  the exact interval you pick. Turn on **Stay in key** if you want thirds and sixths to follow the scale instead.

## Run locally

Any static file server works, for example:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Browsers only allow the microphone on `https://` or `localhost`.

## Files

```
index.html       the page: start screen, 3 tabs, keyboard
styles.css       all styling (dark theme, phone portrait + landscape)
manifest.json    install info (name, icons, colours)
sw.js            service worker: offline caching
icons/           app icons
js/app.js        wires everything together
js/audio.js      instruments (Tone.js), drones
js/keyboard.js   on-screen keyboard (multi-touch, slide, highlights)
js/metronome.js  metronome on Tone.Transport, tap tempo, beat dots
js/pitch.js      mic + Pitchy pitch detection, needle and pitch-trail display
js/tuner.js      Tune tab: tuner, match mode, reference pitch, range finder
js/harmony.js    Harmony tab: drones, intervals, exercises, scoring
js/storage.js    settings and practice stats (localStorage)
js/notes.js      note names and music maths
```

Libraries, loaded from the jsDelivr CDN:

- [Tone.js](https://tonejs.github.io/) 14.7.77
- [Pitchy](https://github.com/ianprime0509/pitchy) 4.1.0, using the McLeod pitch method

Piano samples are the Salamander Grand Piano set hosted by the Tone.js project.
