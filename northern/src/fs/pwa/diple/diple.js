/* Diple PWA - the wiring: the start tap, the two sides, the overlay and the recorder. */
'use strict';

(function () {
    const M = DipleModel;
    const SETTINGS_KEY = 'diple_settings';
    const $ = id => document.getElementById(id);

    const el = {
        stage: $('stage'), pitch: $('pitch'), rows: $('rows'), strum: $('strum'),
        gear: $('gear'), start: $('start'),
        dialog: $('dlg_settings'), wave: $('wave'), meter: $('meter'), report: $('report'),
        record: $('record'), recordLabel: $('record_label'), preview: $('preview'), reset: $('reset'),
        upload: $('upload'), file: $('file'),
        root: $('root'), octaves: $('octaves'), release: $('release'), version: $('version'), slots: $('slots')
    };

    let ctx = null;
    let instrument = null;
    let settings = M.cleanSettings(readSettings());
    // What the instrument plays: the samples, their rate, their note, whether they were recorded or
    // uploaded here (or are the pluck), and the name of the file they came from.
    let sample = null;
    let notes = [];               // the rows on the pitch side, top first
    const marks = new Map();      // pitch finger -> the dot that shows it
    let recording = null;
    // The memory slots, 1 to M.SLOTS: `{data, sampleRate, root, name}` of a recording or a file, or null.
    const slots = new Array(M.SLOTS + 1).fill(null);
    let store = null;
    try {
        store = DipleStore.create(window.indexedDB, M.SLOTS);
    } catch (e) {
        store = DipleStore.create(null, M.SLOTS);
    }

    function readSettings() {
        try {
            return JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
        } catch (e) {
            return null;
        }
    }

    function writeSettings() {
        try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
        } catch (e) {
            // A private window: the settings last as long as the page.
        }
    }

    /** iPhone: 'playback' sounds with the ringer switched off; recording needs the microphone too. */
    function audioSession(type) {
        try {
            if (navigator.audioSession) navigator.audioSession.type = type;
        } catch (e) {
            // Not this browser.
        }
    }

    // ------------------------------------------------------------------
    // Sound
    // ------------------------------------------------------------------

    function makeContext() {
        const Context = window.AudioContext || window.webkitAudioContext;
        ctx = new Context({ latencyHint: 'interactive' });
        // Many fingers on many notes: kept from clipping.
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 6;
        limiter.ratio.value = 8;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.15;
        limiter.connect(ctx.destination);
        instrument = DipleInstrument.create(ctx, limiter, M.rate);
        instrument.setRelease(settings.release);
    }

    /** The context running again: it is suspended until a tap, and iPhone interrupts it for calls. */
    function wake() {
        if (!ctx || ctx.state === 'running') return;
        try {
            const resumed = ctx.resume();
            if (resumed && resumed.catch) resumed.catch(() => {});
        } catch (e) {
            // Tried again on the next touch.
        }
    }

    /** Samples into the instrument, and onto the screen. */
    function use(data, sampleRate, root, recorded, name) {
        const buffer = ctx.createBuffer(1, data.length, sampleRate);
        buffer.getChannelData(0).set(data);
        sample = { data, sampleRate, root, recorded, buffer, name: name || '' };
        instrument.setSample(buffer, root);
        buildRows();
        showRoot();
        drawWave();
    }

    function usePluck() {
        const rate = ctx.sampleRate;
        use(M.pluck(rate, M.hz(M.ROOT_DEFAULT), 2, Math.random), rate, M.ROOT_DEFAULT, false);
    }

    /** What a slot holds, into the instrument: an empty slot plays the pluck. */
    function playSlot(slot) {
        const kept = slots[slot];
        if (kept) use(kept.data, kept.sampleRate, kept.root, true, kept.name);
        else usePluck();
    }

    /** A recording into its slot, and into the database. */
    function keep(slot, kept) {
        slots[slot] = kept;
        store.save(slot, { sampleRate: kept.sampleRate, root: kept.root, bytes: kept.data.slice().buffer, name: kept.name });
        paintSlots();
    }

    function start() {
        audioSession('playback');
        if (!ctx) {
            makeContext();
            usePluck();
            store.loadAll().then(list => {
                list.forEach((raw, i) => {
                    const kept = M.cleanSample(raw);
                    // Unless a recording was made into it while it loaded: that one is newer.
                    if (kept && !slots[i + 1]) {
                        slots[i + 1] = { data: new Float32Array(kept.bytes), sampleRate: kept.sampleRate, root: kept.root, name: kept.name };
                    }
                });
                paintSlots();
                if (slots[settings.slot] && !sample.recorded) playSlot(settings.slot);
            });
        }
        wake();
        el.start.hidden = true;
    }

    // ------------------------------------------------------------------
    // The pitch side
    // ------------------------------------------------------------------

    function buildRows() {
        notes = M.rows(sample ? sample.root : M.ROOT_DEFAULT, settings.octaves);
        const root = sample ? sample.root : M.ROOT_DEFAULT;
        el.rows.innerHTML = notes.map(midi => {
            const kind = (M.isSharp(midi) ? ' sharp' : '') + ((midi - root) % 12 === 0 ? ' root' : '');
            return `<div class="row${kind}" data-midi="${midi}"><span>${M.noteName(midi)}</span></div>`;
        }).join('');
        paintHeld();
    }

    function paintHeld() {
        const held = instrument ? instrument.held() : [];
        for (const row of el.rows.children) {
            row.classList.toggle('on', held.indexOf(Number(row.dataset.midi)) !== -1);
        }
    }

    function noteAt(clientY) {
        const box = el.rows.getBoundingClientRect();
        return notes[M.rowAt(clientY - box.top, box.height, notes.length)];
    }

    function capture(side, event) {
        try {
            side.setPointerCapture(event.pointerId);
        } catch (e) {
            // A touch is held by where it landed anyway.
        }
    }

    function mark(finger, clientY) {
        let dot = marks.get(finger);
        if (!dot) {
            dot = document.createElement('span');
            dot.className = 'finger';
            el.pitch.appendChild(dot);
            marks.set(finger, dot);
        }
        dot.style.top = (clientY - el.pitch.getBoundingClientRect().top) + 'px';
    }

    function unmark(finger) {
        const dot = marks.get(finger);
        if (dot) dot.remove();
        marks.delete(finger);
    }

    el.pitch.addEventListener('pointerdown', event => {
        event.preventDefault();
        if (!instrument) return;
        capture(el.pitch, event);
        instrument.pitchDown(event.pointerId, noteAt(event.clientY));
        mark(event.pointerId, event.clientY);
        paintHeld();
    });

    el.pitch.addEventListener('pointermove', event => {
        if (!marks.has(event.pointerId)) return;
        instrument.pitchMove(event.pointerId, noteAt(event.clientY));
        mark(event.pointerId, event.clientY);
        paintHeld();
    });

    const pitchUp = event => {
        if (!marks.has(event.pointerId)) return;
        instrument.pitchUp(event.pointerId);
        unmark(event.pointerId);
        paintHeld();
        wake();
    };
    el.pitch.addEventListener('pointerup', pitchUp);
    el.pitch.addEventListener('pointercancel', pitchUp);

    // ------------------------------------------------------------------
    // The strum side
    // ------------------------------------------------------------------

    const strumming = new Set();

    function ripple(clientX, clientY, played) {
        const box = el.strum.getBoundingClientRect();
        const ring = document.createElement('span');
        ring.className = 'ripple';
        ring.style.left = (clientX - box.left) + 'px';
        ring.style.top = (clientY - box.top) + 'px';
        ring.textContent = played.map(M.noteName).join(' ');
        el.strum.appendChild(ring);
        const gone = () => ring.remove();
        ring.addEventListener('animationend', gone);
        setTimeout(() => gone(), 1500);
    }

    el.strum.addEventListener('pointerdown', event => {
        event.preventDefault();
        if (!instrument) return;
        wake();
        capture(el.strum, event);
        strumming.add(event.pointerId);
        ripple(event.clientX, event.clientY, instrument.strumDown(event.pointerId));
    });

    const strumUp = event => {
        if (!strumming.delete(event.pointerId)) return;
        instrument.strumUp(event.pointerId);
        wake();
    };
    el.strum.addEventListener('pointerup', strumUp);
    el.strum.addEventListener('pointercancel', strumUp);

    // Fingers on the instrument neither scroll, nor zoom, nor pick text, nor ask for a menu.
    const hold = event => event.preventDefault();
    for (const name of ['touchstart', 'touchmove', 'touchend', 'gesturestart', 'contextmenu', 'dblclick']) {
        el.stage.addEventListener(name, hold, { passive: false });
    }

    el.start.addEventListener('click', start);

    // ------------------------------------------------------------------
    // The overlay
    // ------------------------------------------------------------------

    function report(text) {
        el.report.textContent = text;
    }

    function showRoot() {
        if (sample) el.root.value = String(sample.root);
    }

    function drawWave() {
        const canvas = el.wave;
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        if (!width || !height || !sample) return;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const paint = canvas.getContext('2d');
        paint.setTransform(scale, 0, 0, scale, 0, 0);
        paint.clearRect(0, 0, width, height);
        paint.fillStyle = sample.recorded ? '#f0a840' : '#6fb7c9';
        const data = sample.data;
        const step = data.length / width;
        const middle = height / 2;
        for (let x = 0; x < width; x++) {
            let low = 0;
            let high = 0;
            const end = Math.min(data.length, Math.floor((x + 1) * step));
            for (let i = Math.floor(x * step); i < end; i++) {
                if (data[i] < low) low = data[i];
                if (data[i] > high) high = data[i];
            }
            paint.fillRect(x, middle - high * middle, 1, Math.max(1, (high - low) * middle));
        }
    }

    function describe() {
        if (!sample) return '';
        const seconds = (sample.data.length / sample.sampleRate).toFixed(1);
        if (sample.recorded && sample.name) return `Slot ${settings.slot}: ${sample.name}, ${seconds} s.`;
        return sample.recorded
            ? `Slot ${settings.slot}: your recording, ${seconds} s.`
            : `Slot ${settings.slot} is empty: the built-in plucked string.`;
    }

    /** The slots: each one's number, and the note of what it holds. */
    function paintSlots() {
        const html = [];
        for (let slot = 1; slot <= M.SLOTS; slot++) {
            const kept = slots[slot];
            const current = slot === settings.slot;
            const label = kept ? `Slot ${slot}, ${M.noteName(kept.root)}` : `Slot ${slot}, empty`;
            html.push(`<button type="button" class="slot${kept ? ' filled' : ''}${current ? ' current' : ''}" data-slot="${slot}"`
                + ` aria-pressed="${current}" aria-label="${label}"><b>${slot}</b><span>${kept ? M.noteName(kept.root) : '&ndash;'}</span></button>`);
        }
        el.slots.innerHTML = html.join('');
    }

    function selectSlot(slot) {
        // A recording under way is kept in the slot it was started in.
        if (recording) stopRecording();
        settings = M.cleanSettings(Object.assign({}, settings, { slot }));
        writeSettings();
        playSlot(settings.slot);
        paintSlots();
        report(describe());
    }

    el.root.innerHTML = '';
    for (let midi = M.ROOT_MAX; midi >= M.ROOT_MIN; midi--) {
        const option = document.createElement('option');
        option.value = String(midi);
        option.textContent = M.noteName(midi);
        el.root.appendChild(option);
    }
    el.version.textContent = String(DIPLE_VERSION);
    paintSlots();

    el.slots.addEventListener('click', event => {
        const button = event.target && event.target.closest ? event.target.closest('[data-slot]') : null;
        if (button && ctx) selectSlot(Number(button.getAttribute('data-slot')));
    });

    el.gear.addEventListener('click', () => {
        start();
        instrument.silence();
        for (const finger of Array.from(marks.keys())) unmark(finger);
        strumming.clear();
        paintHeld();
        el.octaves.value = String(settings.octaves);
        el.release.value = settings.release;
        showRoot();
        report(describe());
        el.dialog.showModal();
        drawWave();
    });

    el.dialog.addEventListener('close', () => {
        if (recording) stopRecording();
    });

    el.root.addEventListener('change', () => {
        if (!sample) return;
        sample.root = M.cleanRoot(Number(el.root.value));
        instrument.setSample(sample.buffer, sample.root);
        buildRows();
        if (sample.recorded) keep(settings.slot, { data: sample.data, sampleRate: sample.sampleRate, root: sample.root, name: sample.name });
    });

    el.octaves.addEventListener('change', () => {
        settings = M.cleanSettings(Object.assign({}, settings, { octaves: Number(el.octaves.value) }));
        writeSettings();
        buildRows();
    });

    el.release.addEventListener('change', () => {
        settings = M.cleanSettings(Object.assign({}, settings, { release: el.release.value }));
        writeSettings();
        instrument.setRelease(settings.release);
    });

    el.preview.addEventListener('click', () => {
        wake();
        instrument.preview();
    });

    /** The selected slot emptied: it plays the pluck again. */
    el.reset.addEventListener('click', () => {
        if (slots[settings.slot] && !confirm(`Delete the recording in slot ${settings.slot}?`)) return;
        if (recording) stopRecording(true);
        slots[settings.slot] = null;
        store.clear(settings.slot);
        usePluck();
        paintSlots();
        report(describe());
    });

    // ------------------------------------------------------------------
    // Upload: a sound file, made a sample as a recording is
    // ------------------------------------------------------------------

    el.upload.addEventListener('click', () => {
        // A recording under way is kept first, in its slot.
        if (recording) stopRecording();
        el.file.value = '';
        el.file.click();
    });

    el.file.addEventListener('change', () => {
        const file = el.file.files && el.file.files[0];
        if (!file || !ctx) return;
        const name = M.cleanName(file.name) || 'The file';
        if (file.size > M.MAX_FILE_BYTES) {
            report(`${name} is too big: a few seconds of sound is all a sample keeps.`);
            return;
        }
        report(`Reading ${name}...`);
        finish(file, settings.slot, name);
    });

    // ------------------------------------------------------------------
    // The recorder
    // ------------------------------------------------------------------

    el.record.addEventListener('click', () => {
        if (recording) stopRecording();
        else startRecording();
    });

    function showRecording(on) {
        el.record.classList.toggle('on', on);
        el.record.setAttribute('aria-pressed', on ? 'true' : 'false');
        el.recordLabel.textContent = on ? 'Stop' : 'Record';
        el.meter.style.width = '0';
    }

    function startRecording() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
            report('This browser cannot record.');
            return;
        }
        audioSession('play-and-record');
        report('Asking for the microphone...');
        // The sound as it is: no cancelling, no suppressing, no levelling.
        navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        }).then(stream => {
            if (!el.dialog.open || recording) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            const mime = M.mimeFor(type => MediaRecorder.isTypeSupported(type));
            const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
            const chunks = [];
            const listen = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 1024;
            listen.connect(analyser);
            recording = {
                recorder, stream, listen, discard: false, started: Date.now(), slot: settings.slot,
                level: new Uint8Array(analyser.fftSize), analyser,
                // A little over the most that is kept: the sound may start late.
                timer: setTimeout(() => stopRecording(), (M.MAX_SECONDS + 1) * 1000)
            };
            const made = recording;
            recorder.ondataavailable = event => {
                if (event.data && event.data.size) chunks.push(event.data);
            };
            recorder.onstop = () => {
                if (!made.discard) finish(new Blob(chunks, { type: recorder.mimeType || mime }), made.slot);
            };
            recorder.start();
            showRecording(true);
            requestAnimationFrame(() => level(made));
        }, error => {
            audioSession('playback');
            report(error && error.name === 'NotAllowedError'
                ? 'The microphone was not allowed: allow it for this site, and record again.'
                : 'No microphone could be opened.');
        });
    }

    /** How loud it is now, on the meter under the waveform, while it records. */
    function level(made) {
        if (recording !== made) return;
        made.analyser.getByteTimeDomainData(made.level);
        let peak = 0;
        for (const value of made.level) peak = Math.max(peak, Math.abs(value - 128) / 128);
        el.meter.style.width = Math.round(Math.min(1, peak * 1.5) * 100) + '%';
        report(`Recording ${((Date.now() - made.started) / 1000).toFixed(1)} s`);
        requestAnimationFrame(() => level(made));
    }

    function stopRecording(discard) {
        const made = recording;
        if (!made) return;
        recording = null;
        made.discard = !!discard;
        clearTimeout(made.timer);
        try {
            if (made.recorder.state !== 'inactive') made.recorder.stop();
        } catch (e) {
            // Stopped already.
        }
        made.stream.getTracks().forEach(track => track.stop());
        made.listen.disconnect();
        showRecording(false);
        audioSession('playback');
        if (!discard) report('Listening to it...');
    }

    /** Safari once knew only the callbacks; the rest return a promise. */
    function decode(bytes) {
        return new Promise((resolve, reject) => {
            const promise = ctx.decodeAudioData(bytes, resolve, reject);
            if (promise && promise.then) promise.then(resolve, reject);
        });
    }

    /**
     * A recording, or a file named `name`, made into `slot`: played at once if
     * that is still the slot selected.
     */
    function finish(blob, slot, name) {
        blob.arrayBuffer().then(decode).then(buffer => {
            const channels = [];
            for (let i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i));
            const data = M.prepare(M.mono(channels), buffer.sampleRate);
            if (!data) {
                report(name ? `Nothing could be heard in ${name}.` : 'Nothing was heard: record again, a little closer.');
                return;
            }
            const heard = M.detectPitch(data, buffer.sampleRate);
            // No clear note: the note of what the slot held, or of what plays now.
            const before = slots[slot] ? slots[slot].root : (sample ? sample.root : M.ROOT_DEFAULT);
            const kept = { data, sampleRate: buffer.sampleRate, root: M.rootOf(heard, before), name: name || '' };
            keep(slot, kept);
            if (slot !== settings.slot) {
                report(`Kept in slot ${slot}.`);
                return;
            }
            playSlot(slot);
            report(describe() + (heard
                ? ` It sounds ${M.noteName(kept.root)}.`
                : ' No clear note in it: say which it sounds, below.'));
        }).catch(() => report(name
            ? `${name} could not be read as sound: try a WAV, MP3 or M4A file.`
            : 'The recording could not be read: record again.'));
    }

    // ------------------------------------------------------------------
    // The page
    // ------------------------------------------------------------------

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            if (recording) stopRecording(true);
            if (instrument) instrument.silence();
            for (const finger of Array.from(marks.keys())) unmark(finger);
            strumming.clear();
            paintHeld();
        } else {
            wake();
        }
    });

    window.addEventListener('resize', () => {
        if (el.dialog.open) drawWave();
    });

    buildRows();

    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('./sw.js').catch(() => {});
        });
    }
})();
