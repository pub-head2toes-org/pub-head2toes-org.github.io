'use strict';

// Zine UPDATE_1: admin sets up an issue in the Northern DB. admin.js and
// store.js run in a DOM stub, against a Northern server of their own.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import vm from 'node:vm';
import { REPO_ROOT, tmpDbPaths, seedSchema } from './helpers/db.js';
import sjclClass from '../src/h2t/sjclClass.js';

process.chdir(REPO_ROOT);
const { default: Server } = await import('../src/h2t/Server.js');

const PWA_DIR = path.join(REPO_ROOT, 'src', 'fs', 'pwa', 'zine');
const read = name => fs.readFileSync(path.join(PWA_DIR, name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const sjcl = new sjclClass().get();

/** A Northern identity with a live cookie, as reg/session.js makes one. */
function identity(name) {
    const keys = sjcl.ecc.ecdsa.generateKeys(256, 0);
    const pub = sjcl.codec.base64.fromBits(keys.pub.get().x.concat(keys.pub.get().y));
    const signed = `${pub}.${Date.now()}`;
    const ssid = `${signed}.${sjcl.codec.base64.fromBits(keys.sec.sign(sjcl.hash.sha256.hash(signed), 0))}`;
    return { name, pub, ssid };
}
const ana = identity('ana');
const bo = identity('bo');

let server;
let base;
let dbFile;

async function freePort() {
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

before(async () => {
    const paths = tmpDbPaths('zineAdmin.test.db');
    dbFile = paths.absolute;
    await seedSchema(dbFile);
    const port = await freePort();
    server = new Server(port, paths.relativeToSrcH2t, await freePort());
    base = `http://127.0.0.1:${port}`;
    await new Promise(resolve => server.httpServer.once('listening', resolve));
});

after(async () => {
    server.httpServer.closeAllConnections();
    server.sslServer.closeAllConnections();
    await new Promise(resolve => server.httpServer.close(resolve));
    await new Promise(resolve => server.sslServer.close(resolve));
    fs.rmSync(dbFile, { force: true });
});

/** A row as anybody reads it. */
const row = p => fetch(`${base}${p}`).then(res => res.text());

// Images, by their base64, and the size a browser would find them.
const FLOOR = Buffer.from('a 5000 x 5000 floor').toString('base64');
const FRAME = Buffer.from('a 220 x 170 frame').toString('base64');
const FRAME2 = Buffer.from('another 220 x 170 frame').toString('base64');
const SIZES = { [FLOOR]: [5000, 5000], [FRAME]: [220, 170], [FRAME2]: [220, 170] };
const file = (name, b64) => ({ name, dataUrl: `data:image/png;base64,${b64}` });

/** As the browser has its globals: called bare or on the window, never as a
 *  method of something else (\`{ fetch }.fetch()\` throws in Chrome). */
function strict(fn, win) {
    return function (...args) {
        if (this !== undefined && this !== globalThis && this !== win.self && this !== win.global) throw new TypeError('Illegal invocation');
        return fn(...args);
    };
}

/** Just enough of a DOM for admin.html: its elements by id, with their tags. */
function fakeDocument() {
    const html = read('admin.html');
    const tags = {};
    for (const m of html.matchAll(/<(\w+)\b[^>]*\sid="([^"]+)"([^>]*)>/g)) tags[m[2]] = m[1];
    const ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });

    class El {
        constructor(tag, id = '') {
            this.tagName = tag.toUpperCase();
            this.id = id;
            this.children = [];
            this.listeners = {};
            this.hidden = /\shidden[\s>]/.test((html.match(new RegExp(`<\\w+[^>]*id="${id}"[^>]*>`)) || [''])[0]) && !!id;
            this.disabled = false;
            this.checked = false;
            this.selected = false;
            this.style = {};
            this.className = '';
            this._text = '';
            this._value = '';
            this.clientWidth = 600;
            this.clientHeight = 400;
            this.scrollLeft = 0;
            this.scrollTop = 0;
            const classes = new Set();
            this.classList = {
                add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
                toggle: (c, on) => ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
            };
        }
        get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
        set textContent(v) { this._text = String(v); this.children = []; }
        appendChild(c) { this.children.push(c); return c; }
        append(...cs) { for (const c of cs) this.appendChild(c); }
        get options() { return this.children.filter(c => c.tagName === 'OPTION'); }
        get value() {
            if (this.tagName !== 'SELECT') return this._value;
            const o = this.options.find(x => x.selected) || this.options[0];
            return o ? o.value : '';
        }
        set value(v) {
            if (this.tagName !== 'SELECT') { this._value = String(v); return; }
            for (const o of this.options) o.selected = o.value === String(v);
        }
        addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
        fire(type, extra = {}) {
            for (const fn of this.listeners[type] || []) fn({ target: this, preventDefault() {}, ...extra });
        }
        getContext() { return ctx2d; }
        getBoundingClientRect() {
            return { left: 0, top: 0, width: parseFloat(this.style.width) || 600, height: parseFloat(this.style.height) || 600 };
        }
        setPointerCapture() {}
    }

    const byId = {};
    const document = {
        getElementById: id => {
            if (!byId[id]) {
                byId[id] = new El(tags[id] || 'div', id);
                if (id === 'obj_type') {
                    for (const t of ['obstacle', 'cover', 'floor']) {
                        const o = new El('option');
                        o.value = t;
                        byId[id].appendChild(o);
                    }
                }
                if (id === 'show_footprints') byId[id].checked = true;
            }
            return byId[id];
        },
        createElement: tag => new El(tag),
        addEventListener() {},
    };
    return document;
}

/**
 * admin.js on a page, signed in as `who` (or nobody), its requests going to
 * the test's Northern server with that identity's cookie.
 */
function loadAdmin({ who = ana, search = '', confirm = () => true } = {}) {
    const document = fakeDocument();
    const page = { replaced: null, search, history: [] };
    const location = {
        pathname: '/fs/get/pwa/zine/admin.html', hash: '',
        get search() { return page.search; },
        replace: value => { page.replaced = value; },
    };
    class Image {
        set src(value) {
            this._src = value;
            const size = SIZES[String(value).split(',')[1]];
            queueMicrotask(() => {
                if (size) {
                    [this.naturalWidth, this.naturalHeight] = size;
                    this.onload && this.onload();
                } else if (this.onerror) {
                    this.onerror();
                }
            });
        }
        get src() { return this._src; }
    }
    class FileReader {
        readAsDataURL(blob) {
            queueMicrotask(() => {
                if (blob.dataUrl) {
                    this.result = blob.dataUrl;
                    this.onload();
                    return;
                }
                blob.arrayBuffer().then(buf => {
                    this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buf).toString('base64')}`;
                    this.onload();
                });
            });
        }
    }
    const requests = [];
    const win = {};
    const context = {
        console: { log() {}, warn() {}, error() {} },
        URL, URLSearchParams, Image, FileReader, Promise, JSON, Date, Math,
        location, document, navigator: {}, devicePixelRatio: 2,
        session: {
            signedIn: () => !!who, pub: () => (who ? who.pub : ''), userName: () => (who ? who.name : ''),
        },
        history: { replaceState(state, title, url) { page.history.push(url); } },
        confirm: strict(confirm, win),
        addEventListener() {},
        queueMicrotask,
        fetch: strict((url, options = {}) => {
            const target = String(url).startsWith('./') ? `/fs/get/pwa/zine/${url.slice(2)}` : url;
            requests.push([options.method || 'GET', target]);
            const headers = Object.assign({}, options.headers, who ? { cookie: `ssid=${who.ssid}` } : {});
            return fetch(`${base}${target}`, Object.assign({}, options, { headers, redirect: 'manual' }));
        }, win),
    };
    context.window = context;
    win.self = context;
    vm.createContext(context);
    win.global = vm.runInContext('globalThis', context);
    vm.runInContext(read('store.js'), context);
    vm.runInContext(read('admin.js'), context);
    const admin = vm.runInContext('admin', context);
    const ZineStore = vm.runInContext('ZineStore', context);
    for (const name of ['toObjectsJson', 'toMapJson']) context[name] = vm.runInContext(name, context);
    return Object.assign(context, { admin, ZineStore, page, requests, el: id => document.getElementById(id) });
}

// ---------------------------------------------------------------------------

describe('Zine admin: the issue as data', () => {
    const page = loadAdmin();

    it('reads the bundled objects/current.json as it is', () => {
        const data = JSON.parse(read('objects/current.json'));
        const { objects, error } = page.objectsFromJson(data);

        assert.strictEqual(error, undefined);
        assert.deepStrictEqual(plain(page.toObjectsJson(objects)), data);
    });

    it('gives an object without an id, or with one already used, an id of its own', () => {
        const { objects } = page.objectsFromJson({ objects: [
            { src: 'frame.png', x: 1, y: 2 }, { id: 'frame', src: 'b.png', x: 1, y: 2 }, { id: 'frame', src: 'c.png', x: '3', y: 4.4 },
        ] });

        assert.deepStrictEqual(plain(objects.map(o => o.id)), ['frame', 'frame-2', 'frame-3']);
        assert.deepStrictEqual(plain(objects[2]), { id: 'frame-3', src: 'c.png', x: 3, y: 4 });
    });

    it('says what is wrong with JSON it cannot take', () => {
        assert.match(page.objectsFromJson({ things: [] }).error, /"objects" list/);
        assert.match(page.objectsFromJson({ objects: [{ src: 'a.png', x: 'left', y: 1 }] }).error, /Object 1/);
        assert.match(page.mapFromJson({ image: '../x.png' }).error, /cannot be an image name/);
        assert.match(page.mapFromJson([]).error, /object/);
        assert.deepStrictEqual(plain(page.mapFromJson({ image: 'floor.png', saved: 5 })), { map: { image: 'floor.png' } });
    });

    it('drops a footprint from all but an obstacle, and sizes that are not sizes', () => {
        assert.deepStrictEqual(plain(page.normalizeObject({ id: 'a', src: 'a.png', x: 1, y: 1, type: 'cover', footprint: { w: 5, h: 5 }, w: -3, h: 'x' })),
            { id: 'a', src: 'a.png', x: 1, y: 1, type: 'cover' });
        assert.deepStrictEqual(plain(page.normalizeObject({ id: 'a', src: 'a.png', x: 1, y: 1, type: 'tree' })),
            { id: 'a', src: 'a.png', x: 1, y: 1 });
    });

    it('lays a new object flat on the floor: its footprint the whole picture', () => {
        const o = page.newObject('frame.png', 100.4, 200.6, [], { w: 220, h: 170 });

        assert.deepStrictEqual(plain(o), { id: 'frame', src: 'frame.png', x: 100, y: 201, type: 'obstacle', footprint: { w: 220, h: 170 } });
        assert.deepStrictEqual(plain(page.footprintOf(o, { w: 220, h: 170 })), plain(page.rectOf(o, { w: 220, h: 170 })));
    });

    it('picks the object drawn on top: a cover over all, then the one lower down', () => {
        const images = { 'a.png': { w: 200, h: 200 } };
        const objects = [
            { id: 'cover', src: 'a.png', x: 500, y: 450, type: 'cover' },
            { id: 'low', src: 'a.png', x: 500, y: 500, type: 'obstacle' },
            { id: 'high', src: 'a.png', x: 500, y: 400, type: 'obstacle' },
        ];

        assert.strictEqual(page.hitTest(objects, images, 500, 420), 0);
        assert.strictEqual(page.hitTest(objects, images, 500, 480), 1);
        assert.strictEqual(page.hitTest(objects, images, 500, 220), 2);
        assert.strictEqual(page.hitTest(objects, images, 50, 50), -1);
    });

    it('lists what keeps an issue from walking as it should', () => {
        const images = { 'floor.png': { w: 5087, h: 4916 }, 'a.png': { w: 10, h: 10 } };
        const found = page.problems(images, { image: 'floor.png' }, [
            { id: 'a', src: 'a.png', x: 10, y: 10 }, { id: 'a', src: 'b.png', x: 6000, y: 10 },
        ]);

        assert.deepStrictEqual(plain(found), [
            'The floor is 5087 × 4916 px, not 5000 × 5000.',
            'a: image "b.png" is not uploaded.',
            'a: the id is used twice.',
            'a: stands off the floor.',
        ]);
        assert.deepStrictEqual(plain(page.problems({}, { image: '' }, [])), ['No floor image chosen.']);
    });
});

describe('Zine store: names and rows', () => {
    const { ZineStore } = loadAdmin();

    it('keeps every issue under /zine/<issue>', () => {
        assert.strictEqual(ZineStore.mapPath('spring'), '/zine/spring/map.json');
        assert.strictEqual(ZineStore.objectsPath('spring'), '/zine/spring/objects.json');
        assert.strictEqual(ZineStore.imagePath('spring', 'a.png'), '/zine/spring/img/a.png');
    });

    it('takes only plain names for issues and images', () => {
        for (const ok of ['spring', 'a_b-1']) assert.ok(ZineStore.validIssue(ok), ok);
        for (const bad of ['', 'a/b', '../x', 'a.b', 'x'.repeat(65)]) assert.ok(!ZineStore.validIssue(bad), bad);
        for (const ok of ['a.png', 'Frame-1.JPG', 'x.jpeg', 'y.webp']) assert.ok(ZineStore.validImageName(ok), ok);
        for (const bad of ['a', 'a.svg', '../a.png', '.png', 'a/b.png', 'a.png/1']) assert.ok(!ZineStore.validImageName(bad), bad);
    });

    it('makes an image name of any file name', () => {
        assert.strictEqual(ZineStore.cleanImageName('Floor Plan (1).PNG'), 'Floor-Plan-1-.png');
        assert.strictEqual(ZineStore.cleanImageName('photo.JPEG'), 'photo.jpeg');
        assert.strictEqual(ZineStore.cleanImageName('.hidden'), 'hidden.png');
        assert.strictEqual(ZineStore.cleanImageName('scan.tiff'), 'scan.png');
        for (const name of ['Floor Plan (1).PNG', '..', 'ü.gif', 'x'.repeat(200) + '.png']) {
            assert.ok(ZineStore.validImageName(ZineStore.cleanImageName(name)), name);
        }
    });

    it('reads a value, a whole row and a missing row for what they are', () => {
        assert.strictEqual(ZineStore.valueOf('QUJD'), 'QUJD');
        assert.strictEqual(ZineStore.valueOf('{"image":"a.png"}'), '{"image":"a.png"}');
        assert.strictEqual(ZineStore.valueOf('{"path":"/zine/a/img/x.webp","type":"webp","value":"QUJD"}'), 'QUJD');
        assert.strictEqual(ZineStore.valueOf('{"unavailable":"/zine/a/map.json","author":"public"}'), null);
    });
});

describe('Zine admin page', () => {
    it('sends whoever is not signed in to Northern to sign in, and back here after', () => {
        const page = loadAdmin({ who: null, search: '?issue=spring' });

        assert.strictEqual(page.initAdmin(), false);
        assert.strictEqual(page.page.replaced, '/fs/get/reg/Reg.html#/fs/get/pwa/zine/admin.html?issue=spring');
        assert.strictEqual(page.requests.length, 0);
    });

    it('asks for the issue first, and turns away a name that cannot be one', async () => {
        const page = loadAdmin();
        page.initAdmin();
        await new Promise(resolve => setTimeout(resolve, 50));

        assert.strictEqual(page.el('admin_user').textContent, 'ana');
        assert.strictEqual(page.el('editor_view').hidden, true);
        assert.ok(page.requests.some(([m, p]) => m === 'GET' && p.startsWith('/zine/?search=%25%2Fmap.json')));

        page.el('issue_input').value = '../secret';
        page.el('issue_form').fire('submit');
        assert.strictEqual(page.el('issue_msg').hidden, false);
        assert.strictEqual(page.admin.issue, '');
    });

    it('sets up an issue: images uploaded, the floor chosen, an object placed, all saved in Northern', async () => {
        const page = loadAdmin();
        page.initAdmin();
        await page.openIssue('spring');

        assert.strictEqual(page.el('editor_view').hidden, false);
        assert.deepStrictEqual(page.page.history, ['/fs/get/pwa/zine/admin.html?issue=spring']);
        assert.strictEqual(page.el('open_link').href, './index.html?issue=spring');
        assert.strictEqual(page.el('import_btn').hidden, false, 'a new issue may start from the bundled one');

        await page.uploadFiles([file('Floor Plan.PNG', FLOOR), file('frame.png', FRAME)]);
        assert.strictEqual(await row('/zine/spring/img/Floor-Plan.png'), FLOOR, 'the base64 itself');
        assert.strictEqual(await row('/zine/spring/img/frame.png'), FRAME);
        assert.strictEqual(page.admin.map.image, 'Floor-Plan.png', 'the big one is the floor');
        assert.strictEqual(page.el('add_src').value, 'frame.png', 'and the others go on it');

        // In the middle of what the preview shows: 600 x 400 px of a 600 x 600 floor.
        page.el('add_object_btn').fire('click');
        assert.deepStrictEqual(plain(page.admin.objects), [
            { id: 'frame', src: 'frame.png', x: 2500, y: 1667, type: 'obstacle', footprint: { w: 220, h: 170 } },
        ]);
        assert.strictEqual(page.admin.selected, 0);
        assert.strictEqual(page.el('object_form').hidden, false);

        // Tap the floor at (120, 480) of the 600 px preview: there it goes.
        const canvas = page.el('preview_canvas');
        canvas.fire('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 120, clientY: 480 });
        canvas.fire('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 120, clientY: 480 });
        assert.deepStrictEqual([page.admin.objects[0].x, page.admin.objects[0].y], [1000, 4000]);
        assert.strictEqual(page.el('obj_x').value, '1000');

        // Drag it with a mouse, by 60 px: 500 on the floor.
        canvas.fire('pointerdown', { pointerId: 2, pointerType: 'mouse', clientX: 120, clientY: 475 });
        canvas.fire('pointermove', { pointerId: 2, pointerType: 'mouse', clientX: 180, clientY: 475 });
        canvas.fire('pointerup', { pointerId: 2, pointerType: 'mouse', clientX: 180, clientY: 475 });
        assert.deepStrictEqual([page.admin.objects[0].x, page.admin.objects[0].y], [1500, 4000]);

        // A cover, from its form.
        page.el('obj_type').value = 'cover';
        page.el('obj_type').fire('change');
        assert.strictEqual(page.admin.objects[0].type, 'cover');
        assert.strictEqual(page.admin.objects[0].footprint, undefined);
        assert.ok(page.admin.dirty);
        assert.match(page.el('objects_json').value, /"type": "cover"/);

        const before = Date.now();
        assert.strictEqual(await page.saveIssue(), true);
        assert.strictEqual(page.admin.dirty, false);
        const map = JSON.parse(await row('/zine/spring/map.json'));
        assert.strictEqual(map.image, 'Floor-Plan.png');
        assert.ok(map.saved >= before, 'stamped with the time of the save');
        assert.deepStrictEqual(JSON.parse(await row('/zine/spring/objects.json')),
            { objects: [{ id: 'frame', src: 'frame.png', x: 1500, y: 4000, type: 'cover' }] });
        // Public: anybody signed in walks it.
        const stored = await server.db.getConfig('/zine/spring/map.json');
        assert.strictEqual(stored.public, 'public');
        assert.strictEqual(stored.author, ana.pub);
    });

    it('opens a saved issue as it was saved, and lists it among the issues', async () => {
        const page = loadAdmin();
        page.initAdmin();
        await page.openIssue('spring');

        assert.strictEqual(page.admin.map.image, 'Floor-Plan.png');
        assert.deepStrictEqual(plain(Object.keys(page.admin.images).sort()), ['Floor-Plan.png', 'frame.png']);
        assert.deepStrictEqual(plain(page.admin.images['frame.png'].w), 220);
        assert.strictEqual(page.admin.objects[0].x, 1500);
        assert.strictEqual(page.el('import_btn').hidden, true);
        assert.strictEqual(page.admin.dirty, false);
        assert.deepStrictEqual(plain(await page.ZineStore.listIssues()), ['spring']);
    });

    it('lists an image replaced once, not its history', async () => {
        const page = loadAdmin();
        page.initAdmin();
        await page.openIssue('spring');
        await page.uploadFiles([file('frame.png', FRAME2)]);

        assert.strictEqual(await row('/zine/spring/img/frame.png'), FRAME2);
        assert.strictEqual(await row('/zine/spring/img/frame.png/1'), FRAME, 'Northern keeps the old one');
        assert.deepStrictEqual(plain(await page.ZineStore.listImages('spring')), ['Floor-Plan.png', 'frame.png']);
        assert.ok(page.admin.dirty, 'an image in use: save, so the gallery reads it again');
    });

    it('keeps an image when the replacing is not confirmed', async () => {
        const page = loadAdmin({ confirm: () => false });
        page.initAdmin();
        await page.openIssue('spring');
        await page.uploadFiles([file('frame.png', FRAME)]);

        assert.strictEqual(await row('/zine/spring/img/frame.png'), FRAME2);
    });

    it('takes JSON edited by hand, and leaves the issue be when it does not parse', async () => {
        const page = loadAdmin();
        page.initAdmin();
        await page.openIssue('spring');

        page.el('objects_json').value = '{ "objects": [ { "src": "frame.png", "x": 10, "y": 20 } ';
        page.el('objects_json').fire('input');
        assert.strictEqual(page.el('apply_json_btn').disabled, false);
        page.el('apply_json_btn').fire('click');
        assert.strictEqual(page.el('json_msg').hidden, false);
        assert.strictEqual(page.admin.objects[0].id, 'frame');
        assert.strictEqual(await page.saveIssue(), false, 'nor saves it');

        page.el('objects_json').value = '{ "objects": [ { "src": "frame.png", "x": 10, "y": 20 } ] }';
        page.el('apply_json_btn').fire('click');
        assert.strictEqual(page.el('json_msg').hidden, true);
        assert.deepStrictEqual(plain(page.admin.objects), [{ id: 'frame', src: 'frame.png', x: 10, y: 20 }]);
        assert.ok(page.admin.dirty);
    });

    it('cannot save over an issue somebody else set up', async () => {
        const page = loadAdmin({ who: bo });
        page.initAdmin();
        await page.openIssue('spring');
        page.admin.objects = [];

        assert.strictEqual(await page.saveIssue(), false);
        assert.match(page.el('ed_msg').textContent, /Not saved: .*somebody else's/);
        assert.strictEqual(JSON.parse(await row('/zine/spring/objects.json')).objects.length, 1);
    });

    it('starts a new issue from the bundled one: its floor, images and objects', async () => {
        const page = loadAdmin();
        page.initAdmin();
        await page.openIssue('copy');
        await page.importBundled();

        const bundled = JSON.parse(read('objects/current.json'));
        const names = [...new Set(bundled.objects.map(o => o.src))];
        assert.strictEqual(page.admin.map.image, 'floor.png');
        assert.deepStrictEqual(plain(page.toObjectsJson(page.admin.objects)), bundled);
        assert.strictEqual(await row('/zine/copy/img/floor.png'), fs.readFileSync(path.join(PWA_DIR, 'maps', 'current.png')).toString('base64'));
        for (const name of names) {
            assert.strictEqual(await row(`/zine/copy/img/${name}`), fs.readFileSync(path.join(PWA_DIR, 'objects', name)).toString('base64'), name);
        }
        assert.ok(page.admin.dirty, 'saved on Save');
        assert.strictEqual(await page.saveIssue(), true);
        assert.deepStrictEqual(JSON.parse(await row('/zine/copy/objects.json')), bundled);
    });
});
