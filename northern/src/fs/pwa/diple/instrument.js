/* Diple PWA - the instrument: fingers on the two sides, made into voices of the sample. No DOM. */
'use strict';

const DipleInstrument = (function () {
    // The notes of one strum start this far apart, the lowest first.
    const STAGGER = 0.012;
    // No more voices than this sound at once: the oldest makes way.
    const MAX_VOICES = 24;
    // How quickly a voice dies away when it is stopped, and slides when its row changes.
    const FADE = 0.03;
    const GLIDE = 0.01;

    /**
     * An instrument playing into `destination` of the audio context `ctx`.
     *
     * The pitch side holds notes: one per finger, by its pointer id. A finger
     * on the strum side plays every held note - or the root, when none is held,
     * as an open string - in a channel of its own: a gain node no other strum
     * shares, so a second strum starts while the first still sounds, and
     * lifting one finger stops only what that finger started.
     */
    function create(ctx, destination, rate) {
        const pitches = new Map();   // pitch finger -> the note it holds
        const strums = new Map();    // strum finger -> its channel
        let voices = [];             // what sounds, the oldest first
        let buffer = null;
        let root = 60;
        let release = 'ring';

        function now() {
            return ctx.currentTime;
        }

        /** A voice dies away from `at` and is let go. */
        function fade(voice, at) {
            if (voice.stopping) return;
            voice.stopping = true;
            const level = voice.gain.gain;
            level.cancelScheduledValues(at);
            level.setValueAtTime(level.value, at);
            level.setTargetAtTime(0, at, FADE);
            try {
                voice.source.stop(at + FADE * 6);
            } catch (e) {
                // Already stopped: it ends anyway.
            }
        }

        function ended(voice) {
            voices = voices.filter(other => other !== voice);
            voice.gain.disconnect();
            const channel = voice.channel;
            if (!voices.some(other => other.channel === channel)) {
                channel.node.disconnect();
                if (strums.get(channel.finger) === channel) strums.delete(channel.finger);
            }
        }

        function voice(midi, channel, pitch, at, level) {
            while (voices.filter(other => !other.stopping).length >= MAX_VOICES) {
                fade(voices.find(other => !other.stopping), now());
            }
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.playbackRate.value = rate(midi, root);
            const gain = ctx.createGain();
            gain.gain.value = level;
            source.connect(gain);
            gain.connect(channel.node);
            const made = { source, gain, channel, pitch, midi, stopping: false };
            source.onended = () => ended(made);
            voices.push(made);
            source.start(at);
            return made;
        }

        /** The notes held on the pitch side, the lowest first, each once. */
        function held() {
            return Array.from(new Set(pitches.values())).sort((a, b) => a - b);
        }

        return {
            /** The sample, as an AudioBuffer, and the note it sounds when played as it is. */
            setSample(next, nextRoot) {
                buffer = next;
                root = nextRoot;
            },

            /** 'ring' lets a note sound out; 'stop' stops it when a finger that made it lifts. */
            setRelease(mode) {
                release = mode;
            },

            held,

            /** How many voices sound. */
            sounding() {
                return voices.filter(other => !other.stopping).length;
            },

            pitchDown(finger, midi) {
                pitches.set(finger, midi);
            },

            /** The finger is on another row: what it started slides there. */
            pitchMove(finger, midi) {
                if (!pitches.has(finger) || pitches.get(finger) === midi) return;
                pitches.set(finger, midi);
                const at = now();
                for (const made of voices) {
                    if (made.pitch !== finger || made.stopping) continue;
                    made.midi = midi;
                    made.source.playbackRate.setTargetAtTime(rate(midi, root), at, GLIDE);
                }
            },

            pitchUp(finger) {
                pitches.delete(finger);
                if (release !== 'stop') return;
                const at = now();
                for (const made of voices) if (made.pitch === finger) fade(made, at);
            },

            /** A strum: the notes it plays, the lowest first. */
            strumDown(finger) {
                if (!buffer) return [];
                const channel = { finger, node: ctx.createGain() };
                channel.node.connect(destination);
                strums.set(finger, channel);

                // One voice per note, each tied to the finger holding it.
                const notes = [];
                for (const [pitch, midi] of pitches) {
                    if (!notes.some(note => note.midi === midi)) notes.push({ pitch, midi });
                }
                if (!notes.length) notes.push({ pitch: null, midi: root });
                notes.sort((a, b) => a.midi - b.midi);

                // Together no louder than about one voice and a half.
                const level = 0.8 / Math.sqrt(notes.length);
                const at = now();
                notes.forEach((note, i) => voice(note.midi, channel, note.pitch, at + i * STAGGER, level));
                return notes.map(note => note.midi);
            },

            strumUp(finger) {
                const channel = strums.get(finger);
                if (!channel) return;
                if (release !== 'stop') return;
                const at = now();
                for (const made of voices) if (made.channel === channel) fade(made, at);
            },

            /** The sample as it is, once: what the overlay plays to let it be heard. */
            preview() {
                if (!buffer) return;
                const channel = { finger: null, node: ctx.createGain() };
                channel.node.connect(destination);
                voice(root, channel, null, now(), 0.8);
            },

            /** Everything stops: the page is hidden, or the sample is changing. */
            silence() {
                const at = now();
                for (const made of voices) fade(made, at);
                pitches.clear();
            }
        };
    }

    return { STAGGER, MAX_VOICES, create };
})();
