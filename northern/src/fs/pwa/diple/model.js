/* Diple PWA - the instrument as numbers: notes, rows, rates, settings and the sample. No DOM, no audio. */
'use strict';

const DipleModel = (function () {
    const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

    // The note a sample sounds when it is played as it was recorded: C4, which
    // is what the built-in pluck is tuned to. A recording is listened to for
    // its own, and the user can say otherwise in the overlay.
    const ROOT_DEFAULT = 60;
    const ROOT_MIN = 36;
    const ROOT_MAX = 84;

    // How much of a recording is kept, from the moment it starts to sound.
    const MAX_SECONDS = 4;
    // A recording quieter than this, at its loudest, is taken for silence.
    const SILENT = 0.005;
    // Where a recording starts: the first sample this loud, against its peak.
    const GATE = 0.1;
    // Where it ends: the last sample this loud, against its peak.
    const TAIL = 0.02;
    // What the loudest sample is brought to.
    const PEAK = 0.9;
    // The largest sound file taken: a few seconds of sound need nowhere near it.
    const MAX_FILE_BYTES = 30 * 1024 * 1024;
    // How much of a file's name is kept, to say what a slot holds.
    const NAME_MAX = 80;

    // Memory slots for recordings: the one selected is what the instrument plays.
    const SLOTS = 8;

    const SETTINGS = { octaves: 2, release: 'ring', slot: 1 };
    const RELEASES = ['ring', 'stop'];

    const pitchClass = midi => ((midi % 12) + 12) % 12;

    /** 'C4', 'F#3': the name of a MIDI note. */
    function noteName(midi) {
        return NAMES[pitchClass(midi)] + (Math.floor(midi / 12) - 1);
    }

    /** A black key on a piano. */
    function isSharp(midi) {
        return NAMES[pitchClass(midi)].length > 1;
    }

    function hz(midi) {
        return 440 * Math.pow(2, (midi - 69) / 12);
    }

    /** The nearest note to a frequency, or 0 for none. */
    function midiOf(frequency) {
        if (!(frequency > 0)) return 0;
        return Math.round(69 + 12 * Math.log2(frequency / 440));
    }

    /** How fast to play a sample of `root` for it to sound `midi`: a half tone is 2^(1/12). */
    function rate(midi, root) {
        return Math.pow(2, (midi - root) / 12);
    }

    /** A root the overlay can show, or the default. */
    function cleanRoot(root) {
        return Number.isInteger(root) && root >= ROOT_MIN && root <= ROOT_MAX ? root : ROOT_DEFAULT;
    }

    /** The root of a recording heard at `frequency`, within what the overlay shows; `fallback` when it has no pitch. */
    function rootOf(frequency, fallback) {
        const midi = midiOf(frequency);
        return midi ? Math.min(ROOT_MAX, Math.max(ROOT_MIN, midi)) : fallback;
    }

    /**
     * The notes on the pitch side, the highest first, as they run down the
     * screen: one octave from the root up, or two - one either side of it.
     */
    function rows(root, octaves) {
        const low = octaves === 2 ? root - 12 : root;
        const out = [];
        for (let midi = root + 12; midi >= low; midi--) out.push(midi);
        return out;
    }

    /** Which of `count` rows a finger `y` down a side `height` tall is on. */
    function rowAt(y, height, count) {
        if (!(height > 0) || !(count > 0)) return 0;
        const row = Math.floor((y / height) * count);
        return Math.min(count - 1, Math.max(0, Number.isFinite(row) ? row : 0));
    }

    /** What was stored, as the app knows its settings; anything else, the defaults. */
    function cleanSettings(raw) {
        const settings = Object.assign({}, SETTINGS);
        if (raw && typeof raw === 'object') {
            if (raw.octaves === 1 || raw.octaves === 2) settings.octaves = raw.octaves;
            if (RELEASES.indexOf(raw.release) !== -1) settings.release = raw.release;
            if (Number.isInteger(raw.slot) && raw.slot >= 1 && raw.slot <= SLOTS) settings.slot = raw.slot;
        }
        return settings;
    }

    /**
     * A recording made into a sample: from where it starts to sound to where it
     * dies away, no longer than MAX_SECONDS, its peak brought to PEAK, and a
     * fade at either end so it neither clicks on nor clicks off.
     * Null when there is nothing in it but silence.
     */
    function prepare(input, sampleRate) {
        const length = input ? input.length : 0;
        let peak = 0;
        for (let i = 0; i < length; i++) {
            const level = Math.abs(input[i]);
            if (level > peak) peak = level;
        }
        if (!(peak >= SILENT) || !(sampleRate > 0)) return null;

        let start = 0;
        while (start < length && Math.abs(input[start]) < peak * GATE) start++;
        start = Math.max(0, start - Math.round(sampleRate * 0.005));
        let end = length;
        while (end > start && Math.abs(input[end - 1]) < peak * TAIL) end--;
        end = Math.min(end, start + Math.round(MAX_SECONDS * sampleRate));

        const out = new Float32Array(end - start);
        const gain = PEAK / peak;
        const fadeIn = Math.min(Math.round(sampleRate * 0.003), out.length);
        const fadeOut = Math.min(Math.round(sampleRate * 0.03), out.length);
        for (let i = 0; i < out.length; i++) {
            let value = input[start + i] * gain;
            if (i < fadeIn) value *= i / fadeIn;
            const left = out.length - 1 - i;
            if (left < fadeOut) value *= left / fadeOut;
            out[i] = value;
        }
        return out;
    }

    /**
     * The pitch a sample sounds, in Hz, or 0 when it has none to speak of.
     *
     * The normalised square difference of a stretch past the attack against
     * itself, shifted (McLeod's): the first shift that lines it up nearly as
     * well as the best one is the period. Between 50 Hz and 1500 Hz.
     */
    function detectPitch(samples, sampleRate) {
        if (!samples || !(sampleRate > 0)) return 0;
        const skip = Math.min(Math.round(sampleRate * 0.03), Math.floor(samples.length / 4));
        const size = Math.min(samples.length - skip, 4096);
        const minLag = Math.max(2, Math.floor(sampleRate / 1500));
        const maxLag = Math.min(Math.ceil(sampleRate / 50), Math.floor(size / 2));
        if (maxLag <= minLag + 2) return 0;

        const nsdf = new Float32Array(maxLag + 2);
        for (let lag = 0; lag <= maxLag + 1; lag++) {
            let cross = 0;
            let power = 0;
            for (let j = skip; j < skip + size - lag; j++) {
                const a = samples[j];
                const b = samples[j + lag];
                cross += a * b;
                power += a * a + b * b;
            }
            nsdf[lag] = power > 0 ? (2 * cross) / power : 0;
        }

        // The tops of the hills between one crossing of zero and the next.
        const tops = [];
        let lag = 1;
        while (lag <= maxLag && nsdf[lag] > 0) lag++;
        while (lag <= maxLag) {
            while (lag <= maxLag && nsdf[lag] <= 0) lag++;
            let top = -1;
            while (lag <= maxLag && nsdf[lag] > 0) {
                if (lag >= minLag && (top < 0 || nsdf[lag] > nsdf[top])) top = lag;
                lag++;
            }
            if (top > 0) tops.push(top);
        }
        if (!tops.length) return 0;

        const best = tops.reduce((max, at) => Math.max(max, nsdf[at]), 0);
        if (best < 0.6) return 0;
        const period = tops.find(at => nsdf[at] >= best * 0.9);

        // Between the samples: the top of the parabola through the three around it.
        const left = nsdf[period - 1];
        const middle = nsdf[period];
        const right = nsdf[period + 1];
        const bend = left - 2 * middle + right;
        const shift = bend < 0 ? (0.5 * (left - right)) / bend : 0;
        return sampleRate / (period + shift);
    }

    /**
     * The sample the instrument has before anything is recorded: a plucked
     * string (Karplus and Strong's) of `frequency`, `seconds` long - a burst of
     * noise, round and round a delay line one period long, softened each time.
     */
    function pluck(sampleRate, frequency, seconds, random) {
        const length = Math.round(sampleRate * seconds);
        const out = new Float32Array(length);
        // The averaging delays the loop by half a sample: the line is that much shorter.
        const period = Math.max(2, Math.round(sampleRate / frequency - 0.5));
        const line = new Float32Array(period);
        for (let i = 0; i < period; i++) line[i] = random() * 2 - 1;
        let at = 0;
        for (let i = 0; i < length; i++) {
            const next = (at + 1) % period;
            const value = line[at];
            line[at] = 0.997 * 0.5 * (value + line[next]);
            out[i] = value;
            at = next;
        }
        return prepare(out, sampleRate) || out;
    }

    /** One channel out of many, or the only one: what a sample is made of. */
    function mono(channels) {
        if (!channels.length) return new Float32Array(0);
        if (channels.length === 1) return channels[0];
        const out = new Float32Array(channels[0].length);
        for (const channel of channels) {
            for (let i = 0; i < out.length; i++) out[i] += channel[i] / channels.length;
        }
        return out;
    }

    /** The name of a file a sample came from, as it is kept: '' for a recording. */
    function cleanName(name) {
        return typeof name === 'string' ? name.trim().slice(0, NAME_MAX) : '';
    }

    /** The sample as it is stored, or null when what was stored is not one. */
    function cleanSample(raw) {
        if (!raw || typeof raw !== 'object') return null;
        if (!(raw.bytes instanceof ArrayBuffer) || !raw.bytes.byteLength || raw.bytes.byteLength % 4) return null;
        if (!Number.isInteger(raw.sampleRate) || raw.sampleRate < 8000 || raw.sampleRate > 192000) return null;
        return { sampleRate: raw.sampleRate, root: cleanRoot(raw.root), bytes: raw.bytes, name: cleanName(raw.name) };
    }

    /** The first format the browser can record in, or '' to leave it to the browser. */
    function mimeFor(supported) {
        for (const type of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) {
            if (supported(type)) return type;
        }
        return '';
    }

    return {
        NAMES, ROOT_DEFAULT, ROOT_MIN, ROOT_MAX, MAX_SECONDS, SILENT, PEAK, MAX_FILE_BYTES, NAME_MAX, SLOTS, SETTINGS, RELEASES,
        noteName, isSharp, hz, midiOf, rate, cleanRoot, rootOf, rows, rowAt, cleanSettings,
        prepare, detectPitch, pluck, mono, cleanName, cleanSample, mimeFor
    };
})();
