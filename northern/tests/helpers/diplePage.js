'use strict';

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fakeIndexedDB, storage, settle } from './palsPage.js';

export const PWA_DIR = path.join(import.meta.dirname, '..', '..', 'src', 'fs', 'pwa', 'diple');
export const read = name => fs.readFileSync(path.join(PWA_DIR, name), 'utf8');
export { fakeIndexedDB, settle };

/** The scripts the page loads, in the order its script tags load them. */
export const FILES = ['version.js', 'model.js', 'instrument.js', 'store.js', 'diple.js'];

/** A function a browser binds to window: called on anything else, it throws as Chrome does. */
function bound(owner, fn) {
    return function (...args) {
        if (this !== undefined && this !== owner) throw new TypeError('Illegal invocation');
        return fn(...args);
    };
}

/** An AudioParam: its value, and every change scheduled on it. */
function param(value) {
    return {
        value,
        scheduled: [],
        setTargetAtTime(target, at, constant) { this.scheduled.push(['target', target, at, constant]); this.value = target; },
        setValueAtTime(target, at) { this.scheduled.push(['set', target, at]); this.value = target; },
        linearRampToValueAtTime(target, at) { this.scheduled.push(['ramp', target, at]); this.value = target; },
        cancelScheduledValues(at) { this.scheduled.push(['cancel', at]); }
    };
}

/**
 * An AudioContext that makes no sound and remembers everything: each node,
 * what it is connected to, each source started and stopped. A source ends
 * when the test says so - `end(source)` - as a sample would when it ran out.
 * `decoded` is what decodeAudioData makes of any recording: channels and a rate.
 */
export function fakeAudio(audio = {}) {
    const made = { contexts: [], sources: [], gains: [], analysers: [], streams: [], decoded: audio.decoded || null };
    const node = (kind, extra = {}) => ({
        kind, outputs: [], disconnected: 0,
        connect(to) { this.outputs.push(to); return to; },
        disconnect() { this.disconnected += 1; this.outputs = []; },
        ...extra
    });
    class AudioContext {
        constructor(options) {
            this.options = options;
            this.state = 'suspended';
            this.currentTime = 0;
            this.sampleRate = audio.sampleRate || 48000;
            this.destination = node('destination');
            this.resumes = 0;
            made.contexts.push(this);
        }
        resume() {
            this.resumes += 1;
            if (audio.resume !== false) this.state = 'running';
            return Promise.resolve();
        }
        createDynamicsCompressor() {
            return node('compressor', {
                threshold: param(-24), knee: param(30), ratio: param(12), attack: param(0.003), release: param(0.25)
            });
        }
        createGain() {
            const gain = node('gain', { gain: param(1) });
            made.gains.push(gain);
            return gain;
        }
        createBufferSource() {
            const source = node('source', {
                buffer: null, playbackRate: param(1), onended: null, started: null, stopped: null,
                start(at) { if (this.started !== null) throw new Error('InvalidStateError'); this.started = at; },
                stop(at) { this.stopped = at; }
            });
            made.sources.push(source);
            return source;
        }
        createBuffer(channels, length, sampleRate) {
            const data = Array.from({ length: channels }, () => new Float32Array(length));
            return { numberOfChannels: channels, length, sampleRate, getChannelData: i => data[i] };
        }
        createMediaStreamSource(stream) {
            const source = node('stream', { stream });
            made.streams.push(source);
            return source;
        }
        createAnalyser() {
            const analyser = node('analyser', {
                fftSize: 2048,
                getByteTimeDomainData(into) { into.fill(128); into[0] = 192; }
            });
            made.analysers.push(analyser);
            return analyser;
        }
        decodeAudioData(bytes, ok, fail) {
            const decoded = made.decoded;
            if (!decoded) {
                fail(new Error('EncodingError'));
                return Promise.reject(new Error('EncodingError'));
            }
            const buffer = this.createBuffer(decoded.channels.length, decoded.channels[0].length, decoded.sampleRate);
            decoded.channels.forEach((channel, i) => buffer.getChannelData(i).set(channel));
            ok(buffer);
            return Promise.resolve(buffer);
        }
    }
    made.AudioContext = AudioContext;
    made.end = source => source.onended && source.onended();
    /** The sources that still sound: started, and neither stopped nor ended. */
    made.sounding = () => made.sources.filter(source => source.started !== null && source.stopped === null);
    return made;
}

/** The microphone and MediaRecorder: `allow: false` is a user who said no. */
function stubMicrophone({ allow = true, supported = ['audio/webm;codecs=opus'] } = {}) {
    const mic = { asked: [], stopped: 0, recorders: [] };
    mic.mediaDevices = {
        getUserMedia: constraints => {
            mic.asked.push(constraints);
            if (!allow) {
                const e = new Error('Permission denied');
                e.name = 'NotAllowedError';
                return Promise.reject(e);
            }
            return Promise.resolve({ getTracks: () => [{ stop: () => { mic.stopped += 1; } }] });
        }
    };
    mic.MediaRecorder = class {
        constructor(stream, options) {
            this.mimeType = options && options.mimeType || '';
            this.state = 'inactive';
            mic.recorders.push(this);
        }
        static isTypeSupported(type) {
            if (this !== mic.MediaRecorder) throw new TypeError('Illegal invocation');
            return supported.includes(type);
        }
        start() { this.state = 'recording'; }
        stop() {
            this.state = 'inactive';
            this.ondataavailable({ data: new Blob(['sound'], { type: this.mimeType }) });
            this.onstop();
        }
    };
    return mic;
}

const idsOf = html => new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));

/** A box 400 wide and 500 tall at the top left of the screen: every side of the stub is one. */
const BOX = { top: 0, left: 0, width: 400, height: 500, right: 400, bottom: 500 };

/**
 * A DOM node: classes, attributes, listeners, children. The rows' innerHTML
 * is read back into children, a row per data-midi, as a browser would parse it.
 */
function stubNode(tag, html) {
    const classes = new Set();
    const node = {
        tagName: tag.toUpperCase(), id: '', value: '', textContent: '', hidden: false, open: false,
        style: {}, dataset: {}, attributes: {}, listeners: {}, children: [], parent: null, captured: [],
        clientWidth: 300, clientHeight: 90, width: 0, height: 0,
        classList: {
            add: (...names) => names.forEach(n => classes.add(n)),
            remove: (...names) => names.forEach(n => classes.delete(n)),
            toggle: (name, on) => { (on === undefined ? !classes.has(name) : on) ? classes.add(name) : classes.delete(name); },
            contains: name => classes.has(name)
        },
        get className() { return [...classes].join(' '); },
        set className(value) { classes.clear(); String(value).split(/\s+/).filter(Boolean).forEach(n => classes.add(n)); },
        addEventListener(event, fn, options) { (this.listeners[event] = this.listeners[event] || []).push({ fn, options }); },
        fire(event, data = {}) { (this.listeners[event] || []).forEach(({ fn }) => fn(data)); },
        setAttribute(name, value) { this.attributes[name] = String(value); },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; },
        appendChild(child) { child.parent = this; this.children.push(child); return child; },
        remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; },
        getBoundingClientRect: () => ({ ...BOX }),
        setPointerCapture(id) { this.captured.push(id); },
        showModal() { this.open = true; },
        close() { if (this.open) { this.open = false; this.fire('close'); } },
        // A file picker, opened by the page: the test then sets `files` and fires change.
        clicks: 0,
        click() { this.clicks += 1; },
        getContext: () => new Proxy({}, { get: (target, name) => name in target ? target[name] : () => {}, set: (target, name, value) => { target[name] = value; return true; } })
    };
    let inner = '';
    Object.defineProperty(node, 'innerHTML', {
        get: () => inner,
        set(value) {
            inner = value;
            node.children = [...String(value).matchAll(/<div class="([^"]*)" data-midi="(\d+)"><span>([^<]*)<\/span><\/div>/g)].map(m => {
                const row = stubNode('div');
                row.className = m[1];
                row.dataset.midi = m[2];
                row.textContent = m[3];
                row.parent = node;
                return row;
            });
        }
    });
    if (html) {
        const tagText = new RegExp(`<[^>]*\\bid="${html.id}"[^>]*>`).exec(html.text)[0];
        node.id = html.id;
        node.className = ((/\bclass="([^"]*)"/.exec(tagText) || [])[1] || '');
        node.hidden = /\shidden[\s>]/.test(tagText);
    }
    return node;
}

/**
 * Runs the real page in a sandbox: the DOM stub, a fake AudioContext,
 * IndexedDB in memory, a fake microphone, and timers and frames the test runs
 * by hand. It proves the wiring - what each finger does, what is recorded and
 * kept. The sound itself, and how it looks, are a browser's to show.
 */
export function mountDiple({ localStorage = {}, indexedDB: reuse, idb, audio, microphone, recorder = true, session = true, confirm = true } = {}) {
    const html = read('index.html');
    const ids = idsOf(html);
    const elements = {};
    const element = id => {
        if (!ids.has(id)) return null;
        if (!elements[id]) elements[id] = stubNode('div', { id, text: html });
        return elements[id];
    };
    const sound = fakeAudio(audio);
    const mic = stubMicrophone(microphone);
    // `indexedDB: null` is a browser without one: a private window.
    const indexedDB = reuse === null ? undefined : reuse || fakeIndexedDB(idb || {});
    const timers = [];
    const frames = [];
    const sessions = [];
    const registered = [];
    const listeners = {};
    const confirms = [];

    const document = {
        visibilityState: 'visible', listeners: {},
        getElementById: element,
        createElement: tag => stubNode(tag),
        addEventListener(event, fn) { this.listeners[event] = fn; }
    };
    const navigator = {
        serviceWorker: { register: url => { registered.push(url); return Promise.resolve({}); } },
        ...(recorder ? { mediaDevices: mic.mediaDevices } : {})
    };
    if (session) {
        let type = 'auto';
        navigator.audioSession = {
            get type() { return type; },
            set type(value) { type = value; sessions.push(value); }
        };
    }
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        document, navigator, indexedDB, Blob, Promise, JSON, Math, Date,
        ArrayBuffer, Float32Array, Uint8Array,
        localStorage: storage(localStorage),
        AudioContext: sound.AudioContext,
        devicePixelRatio: 2,
        confirm: text => { confirms.push(text); return confirm; },
        addEventListener: (event, fn) => { listeners[event] = fn; }
    };
    sandbox.setTimeout = bound(sandbox, (fn, ms) => timers.push({ fn, ms }));
    sandbox.clearTimeout = bound(sandbox, at => { if (timers[at - 1]) timers[at - 1].cleared = true; });
    sandbox.requestAnimationFrame = bound(sandbox, fn => frames.push(fn));
    if (recorder) sandbox.MediaRecorder = mic.MediaRecorder;
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    for (const name of FILES) vm.runInContext(read(name), context, { filename: name });

    const pointer = (id, event, pointerId, clientY = 0, clientX = 0) => {
        const data = { pointerId, clientX, clientY, prevented: false, preventDefault() { this.prevented = true; } };
        element(id).fire(event, data);
        return data;
    };
    const ctx = () => sound.contexts[0];

    return {
        element, sound, mic, indexedDB, timers, frames, sessions, registered, listeners, document, confirms,
        global: name => vm.runInContext(name, context),
        click: id => element(id).fire('click', {}),
        change: (id, value) => { element(id).value = String(value); element(id).fire('change', {}); },
        /** The rows of the pitch side: their note, and whether they are lit. */
        rows: () => element('rows').children.map(row => ({ midi: Number(row.dataset.midi), name: row.textContent, on: row.classList.contains('on'), className: row.className })),
        /** A finger on row `row` of `count` rows: the middle of it, in the stub's 500-tall box. */
        rowY: (row, count) => ((row + 0.5) / count) * BOX.height,
        down: (side, pointerId, clientY, clientX) => pointer(side, 'pointerdown', pointerId, clientY, clientX),
        move: (side, pointerId, clientY) => pointer(side, 'pointermove', pointerId, clientY),
        up: (side, pointerId) => pointer(side, 'pointerup', pointerId),
        cancel: (side, pointerId) => pointer(side, 'pointercancel', pointerId),
        ctx,
        /** The gain nodes the strums made, one per strum: what the limiter takes in. */
        channels: () => sound.gains.filter(gain => gain.outputs.some(out => out.kind === 'compressor')),
        /** Runs the timer set for `ms`. */
        fireTimer: ms => { const timer = timers.find(t => t.ms === ms && !t.cleared && !t.ran); timer.ran = true; timer.fn(); },
        frame: () => { const now = frames.splice(0); now.forEach(fn => fn()); },
        hide: () => { document.visibilityState = 'hidden'; document.listeners.visibilitychange(); },
        show: () => { document.visibilityState = 'visible'; document.listeners.visibilitychange(); },
        /** Upload, and this file picked in the picker it opens. */
        upload: async file => {
            element('upload').fire('click', {});
            element('file').files = [file];
            element('file').fire('change', {});
            await settle();
        },
        /** What the database holds for a slot. */
        stored: (slot = 1) => indexedDB.stores.sample && indexedDB.stores.sample.get(slot),
        /** The slot buttons: number, what they show, whether they hold a recording and are the one selected. */
        slots: () => [...element('slots').innerHTML.matchAll(/<button[^>]*class="([^"]*)" data-slot="(\d+)"[^>]*><b>\d+<\/b><span>([^<]*)<\/span>/g)]
            .map(m => ({ slot: Number(m[2]), shows: m[3], filled: m[1].includes('filled'), current: m[1].includes('current') })),
        /** A tap on slot `slot`'s button, as it lands on the number in it. */
        pickSlot: slot => element('slots').fire('click', {
            target: { closest: selector => selector === '[data-slot]' ? { getAttribute: name => name === 'data-slot' ? String(slot) : null } : null }
        }),
        settle
    };
}
