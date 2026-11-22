# Plan: (PWA) Diple — an instrument out of any sound you record

A PWA under `/fs/get/pwa/diple/`, built as `PROMPT.md` describes. Nobody needs
to sign in: it is an instrument, and nothing leaves the device. This document
says what is built, where the build reads the prompt in a particular way, and
what only a real browser can show.

Everything stated as a fact below is pinned by a test (`tests/diple.test.js`),
except what is listed under *Not verified*.

---

## Files

| File | What it is |
| --- | --- |
| `index.html` | The two sides, the gear, the start tap, the overlay, and the scripts, each asked for by `?v=<version>` |
| `version.js` | `DIPLE_VERSION`: the cache is named after it, the overlay shows it |
| `model.js` | `DipleModel`: notes, rows, rates, settings, and the sample — trimming, pitch, the built-in pluck. No DOM, no audio |
| `instrument.js` | `DipleInstrument`: fingers made into voices, a channel per strum. Takes any AudioContext |
| `store.js` | `DipleStore`: the eight memory slots in IndexedDB |
| `diple.js` | The wiring: start tap, pointers, overlay, recorder |
| `sw.js` | The offline shell, network first |
| `styles.css`, `manifest.json`, `icon-*.png` | Look, install, icons |

## Sound

- **One sample, played at other speeds.** A half tone up is the sample played
  2^(1/12) times as fast (`AudioBufferSourceNode.playbackRate`); an octave is
  twice. The sample's own note — its *root* — is where the speed is 1.
- **Before anything is recorded** the instrument has a plucked string of its
  own (Karplus–Strong), tuned to C4, made on the start tap. It plays at once,
  and it is what any empty memory slot plays.
- **A recording** (the overlay's **Record**) is the microphone with echo
  cancelling, noise suppression and gain levelling off, for up to five seconds
  (it stops by itself; **Stop** ends it sooner). It is then made a sample:
  trimmed to where it starts sounding and where it dies away, no longer than
  four seconds, its peak brought to 0.9, faded in over 3 ms and out over 30 ms.
  Stereo is mixed to one channel. Silence is refused, with a message.
- **A sound file** (the overlay's **Upload**) is made a sample the same way:
  decoded by the browser (`decodeAudioData` — WAV, MP3, M4A/AAC everywhere;
  others as the browser can), trimmed to four seconds from where it starts
  sounding, and heard for its note. It goes into the slot selected, with its
  file name, which the overlay then shows ("Slot 3: bell.wav, 1.2 s.").
  Files over 30 MB are refused before they are read; a file the browser cannot
  decode, or a silent one, is refused with a message.
- **Its root is heard**, by McLeod's normalised square difference over 4096
  samples past the attack, 50–1500 Hz. A sound with no clear pitch keeps the
  root the instrument had, and says so. Either way the overlay's *The sample
  sounds* lets the user name it; the rows are renamed to match.
- **Eight memory slots.** A recording goes into the slot
  selected; selecting a slot plays what it holds at once, or the pluck when it
  is empty. Each is kept in IndexedDB `diple`, store `sample`, under its
  number 1–8: `{sampleRate, root, bytes, name}` — the samples as Float32
  bytes, and the name of the file they came from ('' for a recording). The
  slot selected is kept with the settings, so the next visit plays it.
  Version 1 kept one sample under the key `current`: it is moved into slot 1.
  Without IndexedDB the slots last as long as the page.
- **The output** goes through a compressor set as a limiter, so many fingers on
  many notes do not clip.

## The screen

Dark, split down the middle. A gear on the line between the sides, at the top,
opens the overlay. A browser makes no sound until it is tapped, so a start
screen asks for that tap first; behind it the AudioContext is made, and on
iPhone `navigator.audioSession.type = 'playback'` lets it sound with the ringer
switched off.

**Left: pitch.** A row per half tone, the highest at the top: one octave from
the root up (13 rows) or two, one either side of it (25 rows, the default).
Each row is named; sharps are darker, the root's rows marked. Every finger
holds the note of the row it is on — as many fingers, as many notes — and the
rows held are lit. A finger that moves to another row takes the note with it,
and whatever that finger is sounding slides there (10 ms).

**Right: strum.** Every finger that lands plays every held note, the lowest
first, 12 ms apart, in a **channel of its own** — a gain node no other strum
shares. A second finger, or the same one again, starts another channel while
the last still sounds. With no note held it plays the root, as an open string
would. Each strum shows a ring with the names of what it played.

Pointer events, with each side capturing its own fingers: a finger that starts
on the left stays a pitch finger wherever it slides. Nothing on the stage
scrolls, zooms, selects text or calls up a menu.

## The overlay

The eight slots, four by two — each shows its number and, when it holds a
recording, the note it sounds; the one selected is ringed. Under them the
sample's waveform (amber when recorded, blue for the pluck), a level meter
while recording, **Record**/**Stop**, **Upload** (a sound file from the
device), **Play** (the sample as it is),
**Clear** (empties the slot selected, after asking), and three settings:

| Setting | Values | Kept |
| --- | --- | --- |
| The sample sounds | C2 … C6 | with the slot's recording, in IndexedDB |
| Range | one octave, two octaves | localStorage `diple_settings` |
| When a finger lifts | let it ring (default), stop the note | localStorage `diple_settings` |
| The slot selected | 1 … 8 | localStorage `diple_settings` |

*Let it ring*: a note plays out the sample whatever the fingers do. *Stop*:
lifting a strum finger fades what that strum started; lifting a pitch finger
fades what it was holding.

Opening the overlay silences the instrument. Closing it during a recording
keeps the recording; so does selecting another slot, and the recording is kept
in the slot it was started in. The page going out of view throws it away, and
silences everything.

## Limits

- No more than 24 voices sound at once: the oldest fades to make way.
- A strum's notes together are about as loud as one and a half voices
  (each at 0.8/√n).
- The sample plays once through: a note lasts as long as the sample, slowed or
  sped up.

## Not verified

The tests run the page in a DOM stub with a fake AudioContext and microphone.
What only a real phone can show:

- How it sounds, and how quick the response is on each phone.
- That iPhone Safari decodes its own `audio/mp4` recording (it should, from 14.5).
- Which file formats each phone's browser decodes, and that iPhone's Files
  sheet offers sound files for the picker's `accept` list.
- That iPhone lets the context run after the start tap and resumes it after a
  call (the page tries again on every touch).
- Multi-touch limits of each device: many phones stop reporting past 5 or 10
  fingers.
