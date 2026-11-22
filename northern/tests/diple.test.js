'use strict';

import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { mountDiple, fakeAudio, fakeIndexedDB, read, settle, PWA_DIR, FILES } from './helpers/diplePage.js';

/** model.js and instrument.js need no DOM: they run in a context of their own. */
function loadDiple() {
    const context = { console, Float32Array, ArrayBuffer };
    vm.createContext(context);
    for (const file of ['model.js', 'instrument.js']) {
        vm.runInContext(read(file), context, { filename: file });
    }
    return { Model: vm.runInContext('DipleModel', context), Instrument: vm.runInContext('DipleInstrument', context) };
}

const { Model, Instrument } = loadDiple();
const plain = value => JSON.parse(JSON.stringify(value));
const close = (actual, expected, within, message) =>
    assert.ok(Math.abs(actual - expected) <= within, `${message || ''} ${actual} is not within ${within} of ${expected}`);

/** A random that is not random: the same numbers every run. */
function seeded(seed = 1) {
    let state = seed;
    return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** `seconds` of a sine of `frequency`, `level` loud, after `quiet` seconds of nothing. */
function tone(frequency, { sampleRate = 48000, seconds = 1, level = 0.5, quiet = 0 } = {}) {
    const lead = Math.round(quiet * sampleRate);
    const out = new Float32Array(lead + Math.round(seconds * sampleRate));
    for (let i = 0; i < out.length - lead; i++) out[lead + i] = level * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
    return out;
}

const SEMITONE = Math.pow(2, 1 / 12);

// ---------------------------------------------------------------------------
// model.js
// ---------------------------------------------------------------------------

describe('Diple model - notes', () => {
    it('names notes as a piano does, middle C being C4', () => {
        assert.deepStrictEqual([60, 61, 69, 48, 71, 72, 36, 84].map(Model.noteName), ['C4', 'C#4', 'A4', 'C3', 'B4', 'C5', 'C2', 'C6']);
        assert.deepStrictEqual([60, 61, 62, 63, 64, 65, 66].map(Model.isSharp), [false, true, false, true, false, false, true]);
        close(Model.hz(69), 440, 1e-9);
        close(Model.hz(60), 261.6256, 1e-3);
    });

    it('plays a sample a half tone up at 2^(1/12) its speed, and an octave at twice', () => {
        assert.strictEqual(Model.rate(60, 60), 1);
        close(Model.rate(61, 60), SEMITONE, 1e-12);
        close(Model.rate(59, 60), 1 / SEMITONE, 1e-12);
        close(Model.rate(72, 60), 2, 1e-12);
        close(Model.rate(48, 60), 0.5, 1e-12);
        close(Model.rate(67, 60), 1.4983, 1e-4, 'a fifth');
    });

    it('finds the nearest note to a frequency, and none for no frequency', () => {
        assert.strictEqual(Model.midiOf(440), 69);
        assert.strictEqual(Model.midiOf(452), 69, 'under a quarter tone sharp');
        assert.strictEqual(Model.midiOf(457), 70, 'over a quarter tone sharp');
        assert.strictEqual(Model.midiOf(0), 0);
        assert.strictEqual(Model.midiOf(NaN), 0);
        assert.strictEqual(Model.rootOf(440, 60), 69);
        assert.strictEqual(Model.rootOf(0, 62), 62, 'no pitch: what it was');
        assert.strictEqual(Model.rootOf(20, 60), Model.ROOT_MIN, 'too low to show: the lowest there is');
        assert.strictEqual(Model.rootOf(5000, 60), Model.ROOT_MAX);
        assert.strictEqual(Model.cleanRoot(64), 64);
        for (const junk of [undefined, '60', 60.5, 12, 120]) assert.strictEqual(Model.cleanRoot(junk), Model.ROOT_DEFAULT, String(junk));
    });

    it('runs the rows down from an octave over the root, to the root or an octave under it', () => {
        const one = Model.rows(60, 1);
        assert.strictEqual(one.length, 13);
        assert.strictEqual(one[0], 72);
        assert.strictEqual(one[12], 60);
        const two = Model.rows(60, 2);
        assert.strictEqual(two.length, 25);
        assert.deepStrictEqual([two[0], two[12], two[24]], [72, 60, 48]);
        assert.ok(two.every((midi, i) => i === 0 || two[i - 1] - midi === 1), 'a half tone apart');
    });

    it('puts a finger on the row it is over, and anything off the side on the nearest row', () => {
        assert.strictEqual(Model.rowAt(0, 500, 25), 0);
        assert.strictEqual(Model.rowAt(19.9, 500, 25), 0);
        assert.strictEqual(Model.rowAt(20, 500, 25), 1);
        assert.strictEqual(Model.rowAt(499.9, 500, 25), 24);
        assert.strictEqual(Model.rowAt(500, 500, 25), 24);
        assert.strictEqual(Model.rowAt(-30, 500, 25), 0);
        assert.strictEqual(Model.rowAt(900, 500, 25), 24);
        assert.strictEqual(Model.rowAt(10, 0, 25), 0, 'a side with no height yet');
        assert.strictEqual(Model.rowAt(NaN, 500, 25), 0);
    });

    it('reads back the settings it stored, and the defaults for anything else', () => {
        assert.deepStrictEqual(plain(Model.cleanSettings(null)), { octaves: 2, release: 'ring', slot: 1 });
        assert.deepStrictEqual(plain(Model.cleanSettings({ octaves: 1, release: 'stop', slot: 8 })), { octaves: 1, release: 'stop', slot: 8 });
        assert.deepStrictEqual(plain(Model.cleanSettings({ octaves: 3, release: 'loud', slot: 9 })), { octaves: 2, release: 'ring', slot: 1 });
        for (const slot of [0, 2.5, '3', -1]) assert.strictEqual(Model.cleanSettings({ slot }).slot, 1, String(slot));
        assert.deepStrictEqual(plain(Model.cleanSettings('x')), { octaves: 2, release: 'ring', slot: 1 });
        assert.strictEqual(Model.SLOTS, 8);
    });

    it('records in the first format the browser can make, or leaves it to the browser', () => {
        assert.strictEqual(Model.mimeFor(type => type === 'audio/mp4'), 'audio/mp4', 'Safari');
        assert.strictEqual(Model.mimeFor(type => type.startsWith('audio/webm')), 'audio/webm;codecs=opus', 'Chrome');
        assert.strictEqual(Model.mimeFor(() => false), '');
    });
});

describe('Diple model - the sample', () => {
    const RATE = 48000;

    it('starts the sample where the sound starts, and ends it where the sound dies away', () => {
        const recorded = tone(440, { quiet: 0.5, seconds: 1, level: 0.25 });
        const ready = Model.prepare(recorded, RATE);
        // 5 ms kept before the first loud sample; the tail ends at the last one.
        close(ready.length, RATE * 1.005, RATE * 0.002);
        const peak = ready.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
        close(peak, Model.PEAK, 0.01, 'brought up to the peak');
        assert.ok(ready[0] === 0, 'fades in');
        assert.ok(ready[ready.length - 1] === 0, 'fades out');
    });

    it('keeps no more than four seconds of a long sound', () => {
        const ready = Model.prepare(tone(220, { seconds: 7 }), RATE);
        assert.strictEqual(ready.length, Model.MAX_SECONDS * RATE);
    });

    it('takes a silent recording for nothing', () => {
        assert.strictEqual(Model.prepare(new Float32Array(RATE), RATE), null);
        assert.strictEqual(Model.prepare(tone(440, { level: 0.001 }), RATE), null);
        assert.strictEqual(Model.prepare(new Float32Array(0), RATE), null);
        assert.strictEqual(Model.prepare(null, RATE), null);
    });

    it('hears the pitch of a tone to well under a quarter tone', () => {
        for (const rate of [44100, 48000]) {
            for (const frequency of [82.41, 130.81, 261.63, 440, 659.26, 1046.5]) {
                const heard = Model.detectPitch(tone(frequency, { sampleRate: rate }), rate);
                close(heard, frequency, frequency * 0.003, `${frequency} Hz at ${rate}`);
            }
        }
    });

    it('hears a voice-like tone by its fundamental, not its overtones', () => {
        const out = new Float32Array(RATE);
        for (let i = 0; i < out.length; i++) {
            const t = (2 * Math.PI * 196 * i) / RATE;
            out[i] = 0.3 * Math.sin(t) + 0.25 * Math.sin(2 * t) + 0.2 * Math.sin(3 * t) + 0.1 * Math.sin(5 * t);
        }
        assert.strictEqual(Model.midiOf(Model.detectPitch(out, RATE)), 55, 'G3');
    });

    it('hears no pitch in noise, in silence, or in too little', () => {
        const random = seeded(7);
        assert.strictEqual(Model.detectPitch(new Float32Array(RATE).map(() => random() * 2 - 1), RATE), 0);
        assert.strictEqual(Model.detectPitch(new Float32Array(RATE), RATE), 0);
        assert.strictEqual(Model.detectPitch(tone(440, { seconds: 0.002 }), RATE), 0);
        assert.strictEqual(Model.detectPitch(null, RATE), 0);
    });

    it('has a plucked string of its own, tuned to the note asked for', () => {
        for (const rate of [44100, 48000]) {
            const string = Model.pluck(rate, Model.hz(60), 2, seeded(3));
            assert.ok(string.length > rate, 'rings for over a second');
            assert.ok(string.length <= 2 * rate);
            assert.strictEqual(Model.midiOf(Model.detectPitch(string, rate)), 60, `C4 at ${rate}`);
            // Brought up to the peak, which is in the burst it starts with: the fade in takes a little off.
            const peak = string.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
            assert.ok(peak > 0.7 && peak <= Model.PEAK, String(peak));
        }
    });

    it('makes one channel of many', () => {
        const left = new Float32Array([1, 0.5, 0]);
        const right = new Float32Array([0, 0.5, 1]);
        assert.deepStrictEqual([...Model.mono([left, right])], [0.5, 0.5, 0.5]);
        assert.strictEqual(Model.mono([left]), left);
        assert.strictEqual(Model.mono([]).length, 0);
    });

    it('reads back the sample it stored, and nothing that is not one', () => {
        const bytes = new Float32Array([0.1, -0.2]).buffer;
        const kept = Model.cleanSample({ sampleRate: 48000, root: 57, bytes });
        assert.deepStrictEqual([kept.sampleRate, kept.root, kept.bytes === bytes, kept.name], [48000, 57, true, '']);
        assert.strictEqual(Model.cleanSample({ sampleRate: 48000, root: 57, bytes, name: ' bell.wav ' }).name, 'bell.wav');
        assert.strictEqual(Model.cleanSample({ sampleRate: 48000, root: 57, bytes, name: 7 }).name, '');
        assert.strictEqual(Model.cleanSample({ sampleRate: 48000, root: 'A3', bytes }).root, Model.ROOT_DEFAULT);
        for (const junk of [null, 'x', {}, { sampleRate: 48000, bytes: new ArrayBuffer(0) }, { sampleRate: 48000, bytes: new ArrayBuffer(6) },
            { sampleRate: 100, bytes }, { sampleRate: 48000.5, bytes }, { sampleRate: 48000, bytes: [1, 2] }]) {
            assert.strictEqual(Model.cleanSample(junk), null, JSON.stringify(junk));
        }
    });
});

// ---------------------------------------------------------------------------
// instrument.js
// ---------------------------------------------------------------------------

/** An instrument on a fake context, with a sample of root C4 loaded. */
function playing(release = 'ring') {
    const sound = fakeAudio();
    const ctx = new sound.AudioContext();
    const out = ctx.createGain();
    const instrument = Instrument.create(ctx, out, Model.rate);
    instrument.setSample(ctx.createBuffer(1, 100, 48000), 60);
    instrument.setRelease(release);
    sound.gains.length = 0;
    return { sound, ctx, out, instrument };
}

describe('Diple instrument', () => {
    it('plays every held note when a strum lands, the lowest first, a little apart', () => {
        const { sound, ctx, instrument } = playing();
        ctx.currentTime = 2;
        instrument.pitchDown('a', 67);
        instrument.pitchDown('b', 64);
        instrument.pitchDown('c', 60);
        assert.deepStrictEqual([...instrument.strumDown('s')], [60, 64, 67]);
        assert.deepStrictEqual(sound.sources.map(s => s.started), [2, 2 + Instrument.STAGGER, 2 + 2 * Instrument.STAGGER]);
        close(sound.sources[0].playbackRate.value, 1, 1e-12);
        close(sound.sources[1].playbackRate.value, Math.pow(SEMITONE, 4), 1e-12);
        close(sound.sources[2].playbackRate.value, Math.pow(SEMITONE, 7), 1e-12);
        assert.strictEqual(instrument.sounding(), 3);
    });

    it('plays the root, as an open string, when no note is held', () => {
        const { sound, instrument } = playing();
        assert.deepStrictEqual([...instrument.strumDown('s')], [60]);
        assert.strictEqual(sound.sources[0].playbackRate.value, 1);
    });

    it('plays a note held by two fingers once', () => {
        const { sound, instrument } = playing();
        instrument.pitchDown('a', 62);
        instrument.pitchDown('b', 62);
        assert.deepStrictEqual([...instrument.held()], [62]);
        assert.deepStrictEqual([...instrument.strumDown('s')], [62]);
        assert.strictEqual(sound.sources.length, 1);
    });

    it('starts each strum in a channel of its own, leaving the last one sounding', () => {
        const { sound, out, instrument } = playing();
        instrument.pitchDown('a', 64);
        instrument.strumDown('s1');
        instrument.strumDown('s2');
        const channels = sound.gains.filter(gain => gain.outputs.includes(out));
        assert.strictEqual(channels.length, 2, 'two channels into the output');
        const [first, second] = sound.sources;
        assert.ok(first.outputs[0].outputs[0] === channels[0]);
        assert.ok(second.outputs[0].outputs[0] === channels[1]);
        assert.strictEqual(first.stopped, null, 'the first strum still sounds');
        assert.strictEqual(instrument.sounding(), 2);
    });

    it('keeps the voices of many notes together about as loud as one and a half', () => {
        const { sound, instrument } = playing();
        for (const [i, midi] of [60, 64, 67, 72].entries()) instrument.pitchDown(i, midi);
        instrument.strumDown('s');
        const levels = sound.sources.map(source => source.outputs[0].gain.value);
        close(levels.reduce((sum, level) => sum + level, 0), 1.6, 1e-9);
    });

    it('lets a note ring when a finger lifts, by default', () => {
        const { sound, instrument } = playing('ring');
        instrument.pitchDown('a', 64);
        instrument.strumDown('s');
        instrument.strumUp('s');
        instrument.pitchUp('a');
        assert.strictEqual(sound.sources[0].stopped, null);
        assert.deepStrictEqual([...instrument.held()], []);
    });

    it('stops what a strum started when its finger lifts, and only that, when asked to', () => {
        const { sound, ctx, instrument } = playing('stop');
        instrument.pitchDown('a', 64);
        instrument.strumDown('s1');
        instrument.strumDown('s2');
        ctx.currentTime = 3;
        instrument.strumUp('s1');
        const [first, second] = sound.sources;
        assert.ok(first.stopped > 3, 'stopped after a fade');
        assert.deepStrictEqual(first.outputs[0].gain.scheduled.at(-1), ['target', 0, 3, 0.03]);
        assert.strictEqual(second.stopped, null);
        assert.strictEqual(instrument.sounding(), 1);
    });

    it('stops what a pitch finger held when it lifts, when asked to', () => {
        const { sound, instrument } = playing('stop');
        instrument.pitchDown('a', 60);
        instrument.pitchDown('b', 67);
        instrument.strumDown('s');
        instrument.pitchUp('b');
        assert.strictEqual(sound.sources[0].stopped, null, 'C4 still held');
        assert.ok(sound.sources[1].stopped !== null, 'G4 lifted');
    });

    it('slides what a finger holds to the row it moves to', () => {
        const { sound, ctx, instrument } = playing();
        instrument.pitchDown('a', 60);
        instrument.pitchDown('b', 64);
        instrument.strumDown('s');
        ctx.currentTime = 1;
        instrument.pitchMove('a', 62);
        const [c, e] = sound.sources;
        assert.deepStrictEqual(c.playbackRate.scheduled, [['target', Math.pow(SEMITONE, 2), 1, 0.01]]);
        assert.deepStrictEqual(e.playbackRate.scheduled, [], 'the other finger did not move');
        assert.deepStrictEqual([...instrument.held()], [62, 64]);
        instrument.pitchMove('a', 62);
        assert.strictEqual(c.playbackRate.scheduled.length, 1, 'the same row: nothing to slide');
        instrument.pitchMove('z', 70);
        assert.deepStrictEqual([...instrument.held()], [62, 64], 'a finger it does not know');
    });

    it('lets the oldest voice go when too many sound', () => {
        const { sound, instrument } = playing();
        for (let i = 0; i < Instrument.MAX_VOICES + 2; i++) instrument.strumDown('s' + i);
        assert.strictEqual(instrument.sounding(), Instrument.MAX_VOICES);
        assert.ok(sound.sources[0].stopped !== null && sound.sources[1].stopped !== null);
        assert.strictEqual(sound.sources[2].stopped, null);
    });

    it('lets a channel go once everything in it has ended', () => {
        const { sound, instrument } = playing();
        instrument.pitchDown('a', 60);
        instrument.pitchDown('b', 64);
        instrument.strumDown('s');
        const channel = sound.gains[0];
        sound.end(sound.sources[0]);
        assert.strictEqual(channel.disconnected, 0, 'one voice still in it');
        sound.end(sound.sources[1]);
        assert.strictEqual(channel.disconnected, 1);
        assert.strictEqual(instrument.sounding(), 0);
    });

    it('plays nothing before it has a sample, and falls silent on demand', () => {
        const sound = fakeAudio();
        const ctx = new sound.AudioContext();
        const instrument = Instrument.create(ctx, ctx.destination, Model.rate);
        assert.deepStrictEqual([...instrument.strumDown('s')], []);
        instrument.setSample(ctx.createBuffer(1, 10, 48000), 60);
        instrument.pitchDown('a', 62);
        instrument.strumDown('s');
        instrument.silence();
        assert.strictEqual(instrument.sounding(), 0);
        assert.deepStrictEqual([...instrument.held()], []);
    });
});

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

describe('Diple page - starting', () => {
    it('asks for a tap first: until then a touch makes no sound', () => {
        const page = mountDiple();
        assert.strictEqual(page.element('start').hidden, false);
        assert.strictEqual(page.sound.contexts.length, 0);
        const touch = page.down('strum', 1, 100);
        assert.ok(touch.prevented, 'no scroll, no zoom');
        assert.strictEqual(page.sound.sources.length, 0);
    });

    it('makes the sound on the tap: the context, playback past the ringer switch, the pluck and its rows', () => {
        const page = mountDiple();
        page.click('start');
        assert.strictEqual(page.element('start').hidden, true);
        assert.strictEqual(page.sound.contexts.length, 1);
        assert.strictEqual(page.ctx().state, 'running');
        assert.deepStrictEqual(plain(page.ctx().options), { latencyHint: 'interactive' });
        assert.deepStrictEqual(page.sessions, ['playback']);
        const rows = page.rows();
        assert.strictEqual(rows.length, 25);
        assert.deepStrictEqual([rows[0].name, rows[12].name, rows[24].name], ['C5', 'C4', 'C3']);
        assert.ok(rows[12].className.includes('root'));
        assert.ok(rows[2].className.includes('sharp'), 'A#4');
        assert.ok(!rows[1].className.includes('sharp'), 'B4');
    });

    it('draws the rows even before the tap, and registers its worker', () => {
        const page = mountDiple();
        assert.strictEqual(page.rows().length, 25);
        page.listeners.load();
        assert.deepStrictEqual(page.registered, ['./sw.js']);
        assert.strictEqual(page.element('version').textContent, String(page.global('DIPLE_VERSION')));
    });

    it('keeps the touches to itself: no scroll, zoom or menu on the stage', () => {
        const page = mountDiple();
        const stage = page.element('stage');
        for (const name of ['touchstart', 'touchmove', 'touchend', 'contextmenu']) {
            const [listener] = stage.listeners[name];
            assert.deepStrictEqual(plain(listener.options), { passive: false }, name);
            const event = { prevented: false, preventDefault() { this.prevented = true; } };
            listener.fn(event);
            assert.ok(event.prevented, name);
        }
    });
});

describe('Diple page - playing', () => {
    const started = (options) => {
        const page = mountDiple(options);
        page.click('start');
        return page;
    };

    it('holds the note of the row under each finger, and lights it', () => {
        const page = started();
        page.down('pitch', 1, page.rowY(12, 25));
        page.down('pitch', 2, page.rowY(5, 25));
        const lit = page.rows().filter(row => row.on).map(row => row.name);
        assert.deepStrictEqual(lit, ['G4', 'C4']);
        assert.deepStrictEqual(page.element('pitch').captured, [1, 2]);
        assert.strictEqual(page.element('pitch').children.filter(c => c.className === 'finger').length, 2, 'a dot per finger');
    });

    it('strums the held notes at the speeds of their half tones', () => {
        const page = started();
        page.down('pitch', 1, page.rowY(12, 25));   // C4
        page.down('pitch', 2, page.rowY(8, 25));    // E4
        page.down('pitch', 3, page.rowY(5, 25));    // G4
        page.down('strum', 9, 200, 100);
        const rates = page.sound.sources.map(source => source.playbackRate.value);
        assert.strictEqual(rates.length, 3);
        close(rates[0], 1, 1e-12);
        close(rates[1], Math.pow(SEMITONE, 4), 1e-12);
        close(rates[2], Math.pow(SEMITONE, 7), 1e-12);
        const ripple = page.element('strum').children.find(child => child.className === 'ripple');
        assert.strictEqual(ripple.textContent, 'C4 E4 G4');
        assert.deepStrictEqual([ripple.style.left, ripple.style.top], ['100px', '200px']);
    });

    it('starts another channel for every finger that lands on the strum side', () => {
        const page = started();
        page.down('pitch', 1, page.rowY(10, 25));
        page.down('strum', 7, 100);
        page.down('strum', 8, 300);
        page.down('strum', 9, 400);
        assert.strictEqual(page.channels().length, 3);
        assert.strictEqual(page.sound.sounding().length, 3, 'none stopped the one before');
    });

    it('slides a held note when the finger moves to another row, and lights the new row', () => {
        const page = started();
        page.down('pitch', 1, page.rowY(12, 25));
        page.down('strum', 9, 100);
        page.move('pitch', 1, page.rowY(10, 25));
        const [source] = page.sound.sources;
        close(source.playbackRate.scheduled[0][1], Math.pow(SEMITONE, 2), 1e-12);
        assert.deepStrictEqual(page.rows().filter(row => row.on).map(row => row.name), ['D4']);
        page.up('pitch', 1);
        assert.deepStrictEqual(page.rows().filter(row => row.on), []);
        assert.strictEqual(page.element('pitch').children.filter(c => c.className === 'finger').length, 0);
    });

    it('stops the notes when the fingers lift, if the settings say so', () => {
        const page = started({ localStorage: { diple_settings: JSON.stringify({ octaves: 2, release: 'stop' }) } });
        page.down('pitch', 1, page.rowY(12, 25));
        page.down('strum', 9, 100);
        page.cancel('strum', 9);
        assert.strictEqual(page.sound.sounding().length, 0);
    });

    it('wakes a context the phone suspended, on the next touch', () => {
        const page = started();
        page.ctx().state = 'interrupted';
        page.down('strum', 9, 100);
        assert.strictEqual(page.ctx().state, 'running');
        assert.strictEqual(page.ctx().resumes, 2);
    });

    it('falls silent and lets go of every finger when the page is hidden', () => {
        const page = started();
        page.down('pitch', 1, page.rowY(12, 25));
        page.down('strum', 9, 100);
        page.hide();
        assert.strictEqual(page.sound.sounding().length, 0);
        assert.deepStrictEqual(page.rows().filter(row => row.on), []);
        page.up('pitch', 1);
        page.up('strum', 9);
        page.show();
        page.down('strum', 9, 100);
        assert.strictEqual(page.sound.sources.at(-1).playbackRate.value, 1, 'the open string: nothing held');
    });
});

describe('Diple page - the overlay', () => {
    const opened = (options) => {
        const page = mountDiple(options);
        page.click('start');
        page.click('gear');
        return page;
    };

    it('opens over the instrument, silencing it, and shows the sample and the settings', () => {
        const page = mountDiple();
        page.click('start');
        page.down('pitch', 1, page.rowY(12, 25));
        page.down('strum', 9, 100);
        page.click('gear');
        assert.ok(page.element('dlg_settings').open);
        assert.strictEqual(page.sound.sounding().length, 0);
        assert.strictEqual(page.element('report').textContent, 'Slot 1 is empty: the built-in plucked string.');
        assert.strictEqual(page.element('root').value, '60');
        assert.strictEqual(page.element('octaves').value, '2');
        assert.deepStrictEqual(page.slots().map(slot => [slot.slot, slot.shows, slot.filled, slot.current]),
            [1, 2, 3, 4, 5, 6, 7, 8].map(n => [n, '&ndash;', false, n === 1]));
        assert.strictEqual(page.element('release').value, 'ring');
        assert.strictEqual(page.element('root').children.length, page.global('DipleModel.ROOT_MAX - DipleModel.ROOT_MIN + 1'));
    });

    it('changes the range, and remembers it', () => {
        const page = opened();
        page.change('octaves', 1);
        assert.strictEqual(page.rows().length, 13);
        assert.deepStrictEqual([page.rows()[0].name, page.rows()[12].name], ['C5', 'C4']);
        const again = mountDiple({ localStorage: { diple_settings: page.global('localStorage').diple_settings } });
        assert.strictEqual(again.rows().length, 13);
    });

    it('changes what a finger lifting does', () => {
        const page = opened();
        page.change('release', 'stop');
        page.element('dlg_settings').close();
        page.down('strum', 9, 100);
        page.up('strum', 9);
        assert.strictEqual(page.sound.sounding().length, 0);
        assert.strictEqual(JSON.parse(page.global('localStorage').diple_settings).release, 'stop');
    });

    it('renames the rows when told which note the sample sounds', () => {
        const page = opened();
        page.change('root', 57);
        assert.deepStrictEqual([page.rows()[0].name, page.rows()[12].name], ['A4', 'A3']);
        page.element('dlg_settings').close();
        page.down('pitch', 1, page.rowY(0, 25));
        page.down('strum', 9, 100);
        close(page.sound.sources.at(-1).playbackRate.value, 2, 1e-12, 'A4 is the A3 sample at twice');
    });

    it('plays the sample as it is', () => {
        const page = opened();
        page.click('preview');
        assert.strictEqual(page.sound.sources.length, 1);
        assert.strictEqual(page.sound.sources[0].playbackRate.value, 1);
    });
});

describe('Diple page - recording', () => {
    /** A page with its overlay open, whose microphone hears `decoded`. */
    const recordingPage = (options = {}) => {
        const page = mountDiple(options);
        page.click('start');
        page.click('gear');
        return page;
    };
    const record = async page => {
        page.click('record');
        await settle();
    };

    it('records the sound as it is, a little longer than it keeps, in a format the browser has', async () => {
        const page = recordingPage({ microphone: { supported: ['audio/mp4'] } });
        await record(page);
        assert.deepStrictEqual(plain(page.mic.asked), [{ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }]);
        assert.strictEqual(page.mic.recorders[0].mimeType, 'audio/mp4');
        assert.strictEqual(page.mic.recorders[0].state, 'recording');
        assert.deepStrictEqual(page.sessions, ['playback', 'playback', 'play-and-record']);
        assert.ok(page.element('record').classList.contains('on'));
        assert.strictEqual(page.element('record_label').textContent, 'Stop');
        assert.ok(page.timers.some(timer => timer.ms === (page.global('DipleModel.MAX_SECONDS') + 1) * 1000));
        page.frame();
        assert.strictEqual(page.element('meter').style.width, '75%');
        assert.match(page.element('report').textContent, /^Recording \d+\.\d s$/);
    });

    it('makes the recording the sample, at the note it hears, and keeps it', async () => {
        const page = recordingPage({ audio: { decoded: { sampleRate: 44100, channels: [tone(440, { sampleRate: 44100, quiet: 0.3 })] } } });
        await record(page);
        page.click('record');
        await settle();
        assert.strictEqual(page.mic.stopped, 1, 'the microphone let go');
        assert.strictEqual(page.sessions.at(-1), 'playback');
        assert.strictEqual(page.element('record_label').textContent, 'Record');
        assert.strictEqual(page.element('report').textContent, 'Slot 1: your recording, 1.0 s. It sounds A4.');
        assert.deepStrictEqual(page.slots()[0], { slot: 1, shows: 'A4', filled: true, current: true });
        assert.strictEqual(page.element('root').value, '69');
        assert.deepStrictEqual([page.rows()[0].name, page.rows()[12].name], ['A5', 'A4']);

        const kept = page.stored();
        assert.strictEqual(kept.root, 69);
        assert.strictEqual(kept.sampleRate, 44100);
        close(kept.bytes.byteLength / 4, 44100 * 1.005, 100);

        // Tomorrow: the same recording, before anything else is done.
        const tomorrow = mountDiple({ indexedDB: page.indexedDB });
        tomorrow.click('start');
        await settle();
        assert.deepStrictEqual([tomorrow.rows()[0].name, tomorrow.rows()[12].name], ['A5', 'A4']);
        tomorrow.down('strum', 9, 100);
        assert.strictEqual(tomorrow.sound.sources[0].buffer.sampleRate, 44100);
    });

    it('stops by itself after a little over four seconds', async () => {
        const page = recordingPage({ audio: { decoded: { sampleRate: 48000, channels: [tone(220)] } } });
        await record(page);
        page.fireTimer(5000);
        await settle();
        assert.strictEqual(page.mic.recorders[0].state, 'inactive');
        assert.strictEqual(page.element('root').value, '57');
    });

    it('takes the middle of a stereo recording', async () => {
        const left = tone(330);
        const right = tone(330);
        const page = recordingPage({ audio: { decoded: { sampleRate: 48000, channels: [left, right] } } });
        await record(page);
        page.click('record');
        await settle();
        assert.strictEqual(page.element('root').value, '64', 'E4');
    });

    it('says so when it heard nothing, and keeps the sample it had', async () => {
        const page = recordingPage({ audio: { decoded: { sampleRate: 48000, channels: [new Float32Array(48000)] } } });
        await record(page);
        page.click('record');
        await settle();
        assert.strictEqual(page.element('report').textContent, 'Nothing was heard: record again, a little closer.');
        assert.strictEqual(page.stored(), undefined);
        assert.strictEqual(page.element('root').value, '60');
    });

    it('keeps the root it had when the recording has no clear note', async () => {
        const random = seeded(5);
        const noise = new Float32Array(48000).map(() => (random() * 2 - 1) * 0.5);
        const page = recordingPage({ audio: { decoded: { sampleRate: 48000, channels: [noise] } } });
        page.change('root', 62);
        await record(page);
        page.click('record');
        await settle();
        assert.strictEqual(page.element('root').value, '62');
        assert.match(page.element('report').textContent, /No clear note in it/);
    });

    it('says so when the recording cannot be read', async () => {
        const page = recordingPage();
        await record(page);
        page.click('record');
        await settle();
        assert.strictEqual(page.element('report').textContent, 'The recording could not be read: record again.');
    });

    it('says so when the microphone is not allowed, and gives back the ringer switch', async () => {
        const page = recordingPage({ microphone: { allow: false } });
        await record(page);
        assert.match(page.element('report').textContent, /not allowed/);
        assert.strictEqual(page.sessions.at(-1), 'playback');
        assert.strictEqual(page.mic.recorders.length, 0);
    });

    it('says so when the browser cannot record', () => {
        const page = recordingPage({ recorder: false });
        page.click('record');
        assert.strictEqual(page.element('report').textContent, 'This browser cannot record.');
    });

    it('keeps what was recorded when the overlay closes while recording', async () => {
        const page = recordingPage({ audio: { decoded: { sampleRate: 48000, channels: [tone(440)] } } });
        await record(page);
        page.element('dlg_settings').close();
        await settle();
        assert.strictEqual(page.mic.stopped, 1);
        assert.strictEqual(page.stored().root, 69);
    });

    it('throws away a recording cut short by the page going away', async () => {
        const page = recordingPage({ audio: { decoded: { sampleRate: 48000, channels: [tone(440)] } } });
        await record(page);
        page.hide();
        await settle();
        assert.strictEqual(page.mic.stopped, 1);
        assert.strictEqual(page.stored(), undefined);
        assert.strictEqual(page.element('root').value, '60');
    });

    it('empties the selected slot, once the user agrees, and goes back to the pluck', async () => {
        const page = recordingPage({ audio: { decoded: { sampleRate: 48000, channels: [tone(440)] } } });
        await record(page);
        page.click('record');
        await settle();
        assert.ok(page.stored());
        page.click('reset');
        await settle();
        assert.deepStrictEqual(page.confirms, ['Delete the recording in slot 1?']);
        assert.strictEqual(page.stored(), undefined);
        assert.strictEqual(page.element('root').value, '60');
        assert.strictEqual(page.element('report').textContent, 'Slot 1 is empty: the built-in plucked string.');
        assert.strictEqual(page.slots()[0].filled, false);
    });

    it('keeps the recording when the user does not agree to delete it', async () => {
        const page = recordingPage({ confirm: false, audio: { decoded: { sampleRate: 48000, channels: [tone(440)] } } });
        await record(page);
        page.click('record');
        await settle();
        page.click('reset');
        await settle();
        assert.strictEqual(page.stored().root, 69);
        assert.strictEqual(page.element('root').value, '69');
    });

    it('plays the pluck when there is no database', async () => {
        const page = mountDiple({ indexedDB: null });
        page.click('start');
        await settle();
        page.down('strum', 9, 100);
        assert.strictEqual(page.sound.sources.length, 1);
    });
});


describe('Diple page - memory slots', () => {
    /** A page whose microphone hears, recording after recording, the tones of `frequencies`. */
    const slotted = (frequencies, options = {}) => {
        const page = mountDiple(options);
        page.click('start');
        page.click('gear');
        const queue = frequencies.map(frequency => ({ sampleRate: 48000, channels: [tone(frequency)] }));
        page.recordTone = async () => {
            page.sound.decoded = queue.shift();
            page.click('record');
            await settle();
            page.click('record');
            await settle();
        };
        return page;
    };
    const root = page => page.element('root').value;

    it('records into the slot selected, and keeps each slot apart', async () => {
        const page = slotted([440, 261.63, 196]);
        await page.recordTone();                 // slot 1: A4
        page.pickSlot(3);
        assert.strictEqual(root(page), '60', 'an empty slot plays the pluck');
        assert.strictEqual(page.element('report').textContent, 'Slot 3 is empty: the built-in plucked string.');
        await page.recordTone();                 // slot 3: C4
        page.pickSlot(8);
        await page.recordTone();                 // slot 8: G3
        assert.deepStrictEqual(page.slots().map(slot => slot.shows),
            ['A4', '&ndash;', 'C4', '&ndash;', '&ndash;', '&ndash;', '&ndash;', 'G3']);
        assert.deepStrictEqual([1, 3, 8].map(slot => page.stored(slot).root), [69, 60, 55]);
        assert.strictEqual(page.stored(2), undefined);
    });

    it('plays a slot as soon as it is selected', async () => {
        const page = slotted([440, 196]);
        await page.recordTone();
        page.pickSlot(2);
        await page.recordTone();
        page.pickSlot(1);
        assert.strictEqual(root(page), '69');
        assert.deepStrictEqual(page.slots().map(slot => slot.current), [true, false, false, false, false, false, false, false]);
        assert.strictEqual(page.element('report').textContent, 'Slot 1: your recording, 1.0 s.');
        page.element('dlg_settings').close();
        page.down('pitch', 1, page.rowY(0, 25));    // the top row: an octave over the root
        page.down('strum', 9, 100);
        const played = page.sound.sources.at(-1);
        assert.strictEqual(played.buffer.length, page.stored(1).bytes.byteLength / 4, 'the sample of slot 1');
        close(played.playbackRate.value, 2, 1e-12);
    });

    it('remembers the slot selected, and plays it on the next visit', async () => {
        const page = slotted([440, 196]);
        await page.recordTone();
        page.pickSlot(5);
        await page.recordTone();
        const tomorrow = mountDiple({ indexedDB: page.indexedDB, localStorage: { diple_settings: page.global('localStorage').diple_settings } });
        tomorrow.click('start');
        await settle();
        assert.deepStrictEqual(tomorrow.slots().filter(slot => slot.filled).map(slot => [slot.slot, slot.shows]), [[1, 'A4'], [5, 'G3']]);
        assert.strictEqual(tomorrow.slots()[4].current, true);
        assert.strictEqual(tomorrow.element('root').value, '55');
    });

    it('starts on the pluck when the slot it remembers is empty', async () => {
        const page = slotted([440]);
        await page.recordTone();
        const tomorrow = mountDiple({ indexedDB: page.indexedDB, localStorage: { diple_settings: JSON.stringify({ slot: 4 }) } });
        tomorrow.click('start');
        await settle();
        assert.strictEqual(tomorrow.slots()[0].filled, true);
        assert.strictEqual(tomorrow.element('root').value, '60');
    });

    it('keeps the note named for a slot with the slot', async () => {
        const page = slotted([440, 196]);
        await page.recordTone();
        page.pickSlot(2);
        await page.recordTone();
        page.change('root', 50);
        await settle();
        assert.strictEqual(page.stored(2).root, 50);
        assert.strictEqual(page.stored(1).root, 69, 'the other slot as it was');
        page.pickSlot(1);
        page.pickSlot(2);
        assert.strictEqual(root(page), '50');
    });

    it('keeps a recording in the slot it started in, when another is selected meanwhile', async () => {
        const page = slotted([]);
        page.sound.decoded = { sampleRate: 48000, channels: [tone(440)] };
        page.click('record');
        await settle();
        page.pickSlot(6);
        await settle();
        assert.strictEqual(page.mic.recorders[0].state, 'inactive', 'selecting a slot stops the recording');
        assert.strictEqual(page.stored(1).root, 69);
        assert.strictEqual(page.stored(6), undefined);
        assert.strictEqual(page.element('report').textContent, 'Kept in slot 1.');
        assert.strictEqual(root(page), '60', 'slot 6 is empty: the pluck plays');
        assert.deepStrictEqual(page.slots().filter(slot => slot.filled).map(slot => slot.slot), [1]);
    });

    it('empties only the selected slot', async () => {
        const page = slotted([440, 196]);
        await page.recordTone();
        page.pickSlot(2);
        await page.recordTone();
        page.click('reset');
        await settle();
        assert.strictEqual(page.stored(2), undefined);
        assert.strictEqual(page.stored(1).root, 69);
    });

    it('asks nothing when emptying a slot that holds nothing', () => {
        const page = slotted([]);
        page.click('reset');
        assert.deepStrictEqual(page.confirms, []);
    });

    it('moves the one sample of version 1 into slot 1', async () => {
        const bytes = new Float32Array(tone(440, { seconds: 0.5 })).buffer;
        const page = mountDiple({ idb: { sample: { current: { sampleRate: 48000, root: 69, bytes } } } });
        page.click('start');
        await settle();
        assert.strictEqual(page.element('root').value, '69');
        assert.strictEqual(page.stored(1).root, 69);
        assert.strictEqual(page.indexedDB.stores.sample.has('current'), false);
    });

    it('ignores a tap on the slots before the instrument has started', () => {
        const page = mountDiple();
        page.pickSlot(3);
        assert.strictEqual(page.slots()[0].current, true);
    });
});


describe('Diple page - upload', () => {
    /** A page with its overlay open, which decodes any file into `decoded`. */
    const uploading = (decoded, options = {}) => {
        const page = mountDiple({ ...options, audio: { decoded } });
        page.click('start');
        page.click('gear');
        return page;
    };
    const file = (name = 'bell.wav', type = 'audio/wav') => new File(['RIFF....WAVE'], name, { type });

    it('opens the picker for sound files, cleared so the same file can be picked again', () => {
        const page = uploading(null);
        page.element('file').value = 'C:\\fakepath\\bell.wav';
        page.click('upload');
        assert.strictEqual(page.element('file').clicks, 1);
        assert.strictEqual(page.element('file').value, '');
        assert.match(read('index.html'), /<input type="file" class="picker" id="file" accept="audio\/\*,[^"]*\.wav[^"]*\.mp3[^"]*\.m4a/);
    });

    it('makes the file the sample of the selected slot, at the note it hears, and keeps its name', async () => {
        const page = uploading({ sampleRate: 44100, channels: [tone(440, { sampleRate: 44100, quiet: 0.2 })] });
        page.pickSlot(4);
        await page.upload(file('bell.wav'));
        assert.strictEqual(page.element('report').textContent, 'Slot 4: bell.wav, 1.0 s. It sounds A4.');
        assert.strictEqual(page.element('root').value, '69');
        assert.deepStrictEqual(page.slots()[3], { slot: 4, shows: 'A4', filled: true, current: true });
        assert.strictEqual(page.stored(4).name, 'bell.wav');
        assert.strictEqual(page.stored(4).sampleRate, 44100);
        assert.strictEqual(page.stored(1), undefined);
        page.element('dlg_settings').close();
        page.down('strum', 9, 100);
        assert.strictEqual(page.sound.sources.at(-1).buffer.sampleRate, 44100, 'the file is what plays');
    });

    it('trims a long file to the first four seconds of sound in it', async () => {
        const page = uploading({ sampleRate: 48000, channels: [tone(220, { seconds: 30, quiet: 1 })] });
        await page.upload(file('song.mp3', 'audio/mpeg'));
        assert.strictEqual(page.stored(1).bytes.byteLength / 4, 4 * 48000);
        assert.strictEqual(page.element('root').value, '57');
    });

    it('says the file name again on the next visit', async () => {
        const page = uploading({ sampleRate: 48000, channels: [tone(440)] });
        await page.upload(file('bell.wav'));
        await page.settle();
        const tomorrow = mountDiple({ indexedDB: page.indexedDB });
        tomorrow.click('start');
        await settle();
        tomorrow.click('gear');
        assert.strictEqual(tomorrow.element('report').textContent, 'Slot 1: bell.wav, 1.0 s.');
    });

    it('keeps the name when the note is changed, and forgets it when the slot is recorded over', async () => {
        const page = uploading({ sampleRate: 48000, channels: [tone(440)] });
        await page.upload(file('bell.wav'));
        page.change('root', 62);
        await settle();
        assert.deepStrictEqual([page.stored(1).name, page.stored(1).root], ['bell.wav', 62]);
        page.click('record');
        await settle();
        page.click('record');
        await settle();
        assert.strictEqual(page.stored(1).name, '');
        assert.match(page.element('report').textContent, /^Slot 1: your recording/);
    });

    it('refuses a file too big to be a sample, before reading it', async () => {
        const page = uploading({ sampleRate: 48000, channels: [tone(440)] });
        let read = 0;
        const big = { name: 'album.flac', size: page.global('DipleModel.MAX_FILE_BYTES') + 1, arrayBuffer: () => { read += 1; return Promise.resolve(new ArrayBuffer(8)); } };
        await page.upload(big);
        assert.strictEqual(page.element('report').textContent, 'album.flac is too big: a few seconds of sound is all a sample keeps.');
        assert.strictEqual(read, 0);
        assert.strictEqual(page.stored(1), undefined);
    });

    it('says so when the file is not sound it can read', async () => {
        const page = uploading(null);
        await page.upload(file('notes.txt', 'text/plain'));
        assert.strictEqual(page.element('report').textContent, 'notes.txt could not be read as sound: try a WAV, MP3 or M4A file.');
        assert.strictEqual(page.stored(1), undefined);
        assert.strictEqual(page.element('root').value, '60');
    });

    it('says so when the file is silent', async () => {
        const page = uploading({ sampleRate: 48000, channels: [new Float32Array(48000)] });
        await page.upload(file('quiet.wav'));
        assert.strictEqual(page.element('report').textContent, 'Nothing could be heard in quiet.wav.');
        assert.strictEqual(page.stored(1), undefined);
    });

    it('does nothing when the picker is closed with no file picked', async () => {
        const page = uploading({ sampleRate: 48000, channels: [tone(440)] });
        page.click('upload');
        page.element('file').files = [];
        page.element('file').fire('change', {});
        await settle();
        assert.strictEqual(page.element('report').textContent, 'Slot 1 is empty: the built-in plucked string.');
    });

    it('keeps a recording under way in its slot before it opens the picker', async () => {
        const page = uploading({ sampleRate: 48000, channels: [tone(440)] });
        page.click('record');
        await settle();
        page.click('upload');
        await settle();
        assert.strictEqual(page.mic.recorders[0].state, 'inactive');
        assert.strictEqual(page.stored(1).name, '');
        assert.strictEqual(page.element('file').clicks, 1);
    });
});

// ---------------------------------------------------------------------------
// The files
// ---------------------------------------------------------------------------

describe('Diple files', () => {
    const html = read('index.html');
    const version = Number(/const DIPLE_VERSION = (\d+);/.exec(read('version.js'))[1]);

    it('loads its scripts in order, each asked for by the version, as is the stylesheet', () => {
        const scripts = [...html.matchAll(/<script src="\.\/([^"?]+)\?v=(\d+)"/g)];
        assert.deepStrictEqual(scripts.map(m => m[1]), FILES);
        assert.ok(scripts.every(m => Number(m[2]) === version), 'every script at the version');
        assert.match(html, new RegExp(`href="\\./styles\\.css\\?v=${version}"`));
    });

    it('caches every file the page needs, and each of them is there', () => {
        const sw = read('sw.js');
        const cached = [...sw.matchAll(/'\.\/([^']+)'/g)].map(m => m[1]);
        for (const name of [...FILES, 'index.html', 'styles.css', 'manifest.json', 'icon-192.png', 'icon-512.png']) {
            assert.ok(cached.includes(name), name);
        }
        for (const name of cached) assert.ok(fs.existsSync(path.join(PWA_DIR, name)), name);
        assert.match(sw, /'diple-v' \+ DIPLE_VERSION/);
    });

    it('installs as a dark, full-screen app with both icons', () => {
        const manifest = JSON.parse(read('manifest.json'));
        assert.strictEqual(manifest.display, 'fullscreen');
        assert.strictEqual(manifest.background_color, '#0b0c10');
        assert.deepStrictEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
    });
});
