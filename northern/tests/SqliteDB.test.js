'use strict';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import sqlite3 from 'sqlite3';
import { freshDb, promisify1, TMP_DIR } from './helpers/db.js';
import path from 'node:path';
import { ensureDbFile, DB_PATH, SEED_DB_PATH } from '../src/h2t/SqliteDB.js';

let db;
let dbFile;
let get, insert, update, search, searchPlus, keyword, increment;

/** Polls until the predicate holds - the write paths finish work after their callback. */
async function eventually(fn, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await fn();
        if (value) return value;
        if (Date.now() > deadline) throw new Error('timed out waiting for condition');
        await new Promise(r => setTimeout(r, 25));
    }
}

before(async () => {
    const fixture = await freshDb('sqlitedb.test.db');
    db = fixture.db;
    dbFile = fixture.absolute;

    get = promisify1(db.get, db);
    insert = promisify1(db.insert, db);
    update = promisify1(db.update, db);
    search = promisify1(db.search, db);
    searchPlus = promisify1(db.searchPlus, db);
    keyword = promisify1(db.keyword, db);
    increment = promisify1(db.increment, db);
});

after(() => fs.rmSync(dbFile, { force: true }));

// Feature D1: schema
describe('SqliteDB schema', () => {
    it('creates the abcd table with the key/value columns', async () => {
        const columns = await new Promise((resolve, reject) => {
            const raw = new sqlite3.Database(dbFile, sqlite3.OPEN_READONLY);
            raw.all('PRAGMA table_info(abcd)', (err, rows) => err ? reject(err) : resolve(rows.map(r => r.name)));
        });

        assert.deepStrictEqual(columns, ['path', 'type', 'value', 'counter', 'author', 'public']);
    });

    it('keeps path unique', async () => {
        const indexes = await new Promise((resolve, reject) => {
            const raw = new sqlite3.Database(dbFile, sqlite3.OPEN_READONLY);
            raw.all("SELECT name, sql FROM sqlite_master WHERE type='index'", (err, rows) => err ? reject(err) : resolve(rows));
        });

        assert.ok(indexes.some(i => i.name === 'PathUniqueIndex' && /UNIQUE/.test(i.sql)));
    });
});

// Feature D4: read a value by key
describe('SqliteDB.insert + get', () => {
    it('stores a value under a path and reads it back', async () => {
        const result = await insert('/t/note', 'txt', 'hello', 'alice', 'public');
        assert.deepStrictEqual(result, { status: 'OK', path: '/t/note' });

        const row = await get('/t/note', 'alice', 'public');
        assert.strictEqual(row.value, 'hello');
        assert.strictEqual(row.type, 'txt');
        assert.strictEqual(row.author, 'alice');
        assert.strictEqual(row.public, 'public');
        assert.strictEqual(row.counter, 0);
    });

    it('reports unknown keys as unavailable rather than erroring', async () => {
        const row = await get('/t/nothing-here', 'alice', 'public');
        assert.deepStrictEqual(row, { unavailable: '/t/nothing-here', author: 'alice' });
    });

    it('keeps the value opaque, so JSON, HTML and JS are all storable', async () => {
        const html = '<html><body><script>var a = "</script>"</script></body></html>';
        await insert('/t/page.html', 'html', html, 'alice', 'public');

        assert.strictEqual((await get('/t/page.html', 'alice', 'public')).value, html);
    });
});

// Feature D4/D3: row level access control
describe('SqliteDB access control', () => {
    before(async () => {
        await insert('/t/acl/private', 'txt', 'secret', 'alice', 'alice');
        await insert('/t/acl/public', 'txt', 'open', 'alice', 'public');
        await insert('/t/acl/group', 'txt', 'team only', 'alice', 'friends');
    });

    it('lets the author read their own private row', async () => {
        assert.strictEqual((await get('/t/acl/private', 'alice', 'alice')).value, 'secret');
    });

    it('hides a private row from another author', async () => {
        assert.deepStrictEqual(await get('/t/acl/private', 'bob', 'bob'), { unavailable: '/t/acl/private', author: 'bob' });
    });

    it('lets anyone read a row published to public', async () => {
        assert.strictEqual((await get('/t/acl/public', 'bob', 'bob')).value, 'open');
    });

    it('lets a group member read a group row', async () => {
        assert.strictEqual((await get('/t/acl/group', 'bob', 'friends')).value, 'team only');
    });

    it('hides a group row from a non member', async () => {
        assert.ok((await get('/t/acl/group', 'bob', 'others')).unavailable);
    });
});

// Feature D2: auto versioning on duplicate key
describe('SqliteDB.insert versioning', () => {
    it('answers the second insert of a key with the constraint error', async () => {
        await insert('/t/ver', 'txt', 'v1', 'alice', 'public');
        const result = await insert('/t/ver', 'txt', 'v2', 'alice', 'public');

        assert.strictEqual(result.code, 'SQLITE_CONSTRAINT');
    });

    it('moves the new value to <path>/<counter + 1> and bumps the counter', async () => {
        const versioned = await eventually(async () => {
            const row = await get('/t/ver/1', 'alice', 'public');
            return row.unavailable ? null : row;
        });

        assert.strictEqual(versioned.value, 'v2');
        assert.strictEqual((await get('/t/ver', 'alice', 'public')).value, 'v1', 'the original key keeps the first value');
        assert.strictEqual((await get('/t/ver', 'alice', 'public')).counter, 1);
    });

    it('keeps versioning further writes under increasing counters', async () => {
        await insert('/t/ver', 'txt', 'v3', 'alice', 'public');
        const versioned = await eventually(async () => {
            const row = await get('/t/ver/2', 'alice', 'public');
            return row.unavailable ? null : row;
        });

        assert.strictEqual(versioned.value, 'v3');
        assert.strictEqual(versioned.counter, 2);
        assert.strictEqual((await get('/t/ver', 'alice', 'public')).counter, 2);
    });

    it('shares the slot numbering with update history, so the two never collide', async () => {
        await insert('/t/mix', 'txt', 'v0', 'alice', 'public');
        await update('/t/mix', 'txt', 'v1', 'alice', 'public');     // history /1 = v0
        await insert('/t/mix', 'txt', 'posted', 'alice', 'public'); // version /2 = posted
        await update('/t/mix', 'txt', 'v2', 'alice', 'public');     // history /3 = v1

        assert.strictEqual((await get('/t/mix/1', 'alice', 'public')).value, 'v0');
        assert.strictEqual((await get('/t/mix/2', 'alice', 'public')).value, 'posted');
        assert.strictEqual((await get('/t/mix/3', 'alice', 'public')).value, 'v1');
        assert.strictEqual((await get('/t/mix', 'alice', 'public')).value, 'v2');
        assert.strictEqual((await get('/t/mix', 'alice', 'public')).counter, 3);
    });

    it('inherits the author and group of the original row when versioning', async () => {
        await insert('/t/ver2', 'txt', 'a', 'alice', 'friends');
        await insert('/t/ver2', 'txt', 'b', 'mallory', 'public');

        const versioned = await eventually(async () => {
            const row = await get('/t/ver2/1', 'alice', 'friends');
            return row.unavailable ? null : row;
        });

        assert.strictEqual(versioned.author, 'alice');
        assert.strictEqual(versioned.public, 'friends');
    });
});

// Feature D3: update in place
describe('SqliteDB.update', () => {
    it('replaces the value of an existing key', async () => {
        await insert('/t/upd', 'txt', 'before', 'alice', 'public');
        db.update('/t/upd', 'txt', 'after', 'alice', 'public');

        await eventually(async () => (await get('/t/upd', 'alice', 'public')).value === 'after');
    });

    it('can change the type and the group of a row', async () => {
        await insert('/t/upd2', 'txt', 'x', 'alice', 'public');
        db.update('/t/upd2', 'html', '<b>x</b>', 'alice', 'friends');

        const row = await eventually(async () => {
            const r = await get('/t/upd2', 'alice', 'friends');
            return r.type === 'html' ? r : null;
        });

        assert.strictEqual(row.value, '<b>x</b>');
        assert.strictEqual(row.public, 'friends');
    });

    it('ignores an update from another author', async () => {
        await insert('/t/upd3', 'txt', 'mine', 'alice', 'public');
        db.update('/t/upd3', 'txt', 'hijacked', 'mallory', 'public');

        await new Promise(r => setTimeout(r, 200));
        assert.strictEqual((await get('/t/upd3', 'alice', 'public')).value, 'mine');
    });

    it('lets anybody update a row authored by "public"', async () => {
        await insert('/t/upd4', 'txt', 'anon', 'public', 'public');
        db.update('/t/upd4', 'txt', 'edited by bob', 'bob', 'public');

        await eventually(async () => (await get('/t/upd4', 'bob', 'public')).value === 'edited by bob');
    });

    it('reports the outcome of the write', async () => {
        await insert('/t/upd5', 'txt', 'x', 'alice', 'public');
        const result = await update('/t/upd5', 'txt', 'y', 'alice', 'public');

        assert.deepStrictEqual(result, { status: 'OK', path: '/t/upd5', counter: 1 });
    });

    it('reports an update it was not allowed to make as unavailable', async () => {
        await insert('/t/upd6', 'txt', 'mine', 'alice', 'public');

        assert.deepStrictEqual(await update('/t/upd6', 'txt', 'hijacked', 'mallory', 'public'),
            { unavailable: '/t/upd6', author: 'mallory' });
    });
});

// Feature D3: update keeps the history of the row
describe('SqliteDB.update history', () => {
    it('copies the previous record to <path>/<counter + 1> before overwriting it', async () => {
        await insert('/t/h1', 'txt', 'original', 'alice', 'public');
        await update('/t/h1', 'txt', 'first edit', 'alice', 'public');

        const history = await get('/t/h1/1', 'alice', 'public');
        assert.strictEqual(history.value, 'original');
        assert.strictEqual(history.counter, 1);
    });

    it('updates the requested path in place, with the new value and the new counter', async () => {
        const row = await get('/t/h1', 'alice', 'public');

        assert.strictEqual(row.path, '/t/h1');
        assert.strictEqual(row.value, 'first edit');
        assert.strictEqual(row.counter, 1);
    });

    it('files every further update under the next counter', async () => {
        await update('/t/h1', 'txt', 'second edit', 'alice', 'public');

        assert.strictEqual((await get('/t/h1/1', 'alice', 'public')).value, 'original');
        assert.strictEqual((await get('/t/h1/2', 'alice', 'public')).value, 'first edit');
        assert.strictEqual((await get('/t/h1', 'alice', 'public')).value, 'second edit');
        assert.strictEqual((await get('/t/h1', 'alice', 'public')).counter, 2);
    });

    it('keeps the type, author and group the record had before the update', async () => {
        await insert('/t/h2', 'txt', 'plain', 'alice', 'alice');
        await update('/t/h2', 'html', '<b>rich</b>', 'alice', 'friends');

        const history = await get('/t/h2/1', 'alice', 'alice');
        assert.strictEqual(history.value, 'plain');
        assert.strictEqual(history.type, 'txt');
        assert.strictEqual(history.author, 'alice');
        assert.strictEqual(history.public, 'alice');
    });

    it('writes no history for an update from another author', async () => {
        await insert('/t/h3', 'txt', 'mine', 'alice', 'public');
        await update('/t/h3', 'txt', 'hijacked', 'mallory', 'public');

        assert.ok((await get('/t/h3/1', 'alice', 'public')).unavailable);
        assert.strictEqual((await get('/t/h3', 'alice', 'public')).counter, 0);
    });

    it('creates nothing when the key does not exist', async () => {
        const result = await update('/t/h4', 'txt', 'ghost', 'alice', 'public');

        assert.deepStrictEqual(result, { unavailable: '/t/h4', author: 'alice' });
        assert.ok((await get('/t/h4', 'alice', 'public')).unavailable);
        assert.ok((await get('/t/h4/1', 'alice', 'public')).unavailable);
    });

    it('gives concurrent updates of one key their own history slots', async () => {
        await insert('/t/h5', 'txt', 'v0', 'alice', 'public');
        const results = await Promise.all(['v1', 'v2', 'v3'].map(v => update('/t/h5', 'txt', v, 'alice', 'public')));

        assert.deepStrictEqual(results.map(r => r.counter), [1, 2, 3]);
        assert.strictEqual((await get('/t/h5', 'alice', 'public')).value, 'v3');
        assert.deepStrictEqual(
            [await get('/t/h5/1', 'alice', 'public'), await get('/t/h5/2', 'alice', 'public'), await get('/t/h5/3', 'alice', 'public')].map(r => r.value),
            ['v0', 'v1', 'v2']);
    });
});

// Features D5/D6/D7: the three search modes
describe('SqliteDB search modes', () => {
    before(async () => {
        await insert('/t/s/1', 'txt', 'alpha bravo', 'alice', 'public');
        await insert('/t/s/2', 'txt', 'charlie delta', 'alice', 'public');
        await insert('/t/s/3', 'txt', 'echo foxtrot', 'alice', 'alice');
    });

    it('search returns metadata without the value', async () => {
        const rows = await search('/t/s/%', 'alice', 0, 'public');

        assert.strictEqual(rows.length, 3);
        assert.ok(rows.every(r => !('value' in r)));
        assert.ok(rows.every(r => 'path' in r && 'counter' in r && 'author' in r));
    });

    it('search orders by path descending', async () => {
        const rows = await search('/t/s/%', 'alice', 0, 'public');
        assert.deepStrictEqual(rows.map(r => r.path), ['/t/s/3', '/t/s/2', '/t/s/1']);
    });

    it('search honours the offset for paging', async () => {
        const rows = await search('/t/s/%', 'alice', 2, 'public');
        assert.deepStrictEqual(rows.map(r => r.path), ['/t/s/1']);
    });

    it('search applies the same access control as get', async () => {
        const rows = await search('/t/s/%', 'bob', 0, 'bob');
        assert.deepStrictEqual(rows.map(r => r.path), ['/t/s/2', '/t/s/1']);
    });

    it('search returns an empty list when nothing matches', async () => {
        assert.deepStrictEqual(await search('/t/no-such-prefix/%', 'alice', 0, 'public'), []);
    });

    it('searchPlus returns the values too', async () => {
        const rows = await searchPlus('/t/s/%', 'alice', 0, 'public');

        assert.strictEqual(rows.length, 3);
        assert.strictEqual(rows.find(r => r.path === '/t/s/1').value, 'alpha bravo');
    });

    it('keyword filters by value inside a path prefix', async () => {
        const rows = await keyword('/t/s/', '%delta%', 'alice', 0, 'public');

        assert.deepStrictEqual(rows.map(r => r.path), ['/t/s/2']);
        assert.strictEqual(rows[0].value, 'charlie delta');
    });

    it('keyword appends the wildcard to the path prefix itself', async () => {
        const rows = await keyword('/t/s', '%o%', 'alice', 0, 'alice');
        assert.ok(rows.length >= 1);
        assert.ok(rows.every(r => r.path.startsWith('/t/s')));
    });

    it('keyword applies access control', async () => {
        const rows = await keyword('/t/s/', '%foxtrot%', 'bob', 0, 'bob');
        assert.deepStrictEqual(rows, []);
    });

    it('caps a result page at 100 rows', async () => {
        for (let i = 0; i < 105; i++) {
            await insert(`/t/many/${String(i).padStart(3, '0')}`, 'txt', 'x', 'alice', 'public');
        }

        assert.strictEqual((await search('/t/many/%', 'alice', 0, 'public')).length, 100);
        assert.strictEqual((await search('/t/many/%', 'alice', 100, 'public')).length, 5);
    });
});

// Feature D8/H1: counters
describe('SqliteDB.increment', () => {
    it('increments the counter of an existing row and marks it as a counter', async () => {
        await insert('/metrics/counter/hits', 'txt', '', 'public', 'public');

        assert.strictEqual(
            (await increment('/metrics/counter/hits', 'public', 'public')).status, 'OK');

        const row = await get('/metrics/counter/hits', 'public', 'public');
        assert.strictEqual(row.counter, 1);
        assert.strictEqual(row.type, 'counter');
    });

    it('keeps counting on repeated calls', async () => {
        await increment('/metrics/counter/hits', 'public', 'public');
        await increment('/metrics/counter/hits', 'public', 'public');

        assert.strictEqual((await get('/metrics/counter/hits', 'public', 'public')).counter, 3);
    });

    it('creates the row on the first increment, already counting that one', async () => {
        const result = await increment('/metrics/counter/brand-new', 'public', 'public');
        assert.strictEqual(result.status, 'OK');

        const row = await get('/metrics/counter/brand-new', 'public', 'public');
        assert.strictEqual(row.counter, 1);
        assert.strictEqual(row.type, 'counter');
    });

    it('keeps counting after creating the row', async () => {
        await increment('/metrics/counter/brand-new', 'public', 'public');
        assert.strictEqual((await get('/metrics/counter/brand-new', 'public', 'public')).counter, 2);
    });

    it('files a new counter under the author and group it was given', async () => {
        await increment('/metrics/counter/alices', 'alice', 'alice');

        const row = await get('/metrics/counter/alices', 'alice', 'alice');
        assert.strictEqual(row.author, 'alice');
        assert.strictEqual(row.public, 'alice');
        assert.ok((await get('/metrics/counter/alices', 'bob', 'bob')).unavailable);
    });

    it('survives concurrent first increments of the same counter', async () => {
        const results = await Promise.all([
            increment('/metrics/counter/racy', 'public', 'public'),
            increment('/metrics/counter/racy', 'public', 'public'),
            increment('/metrics/counter/racy', 'public', 'public')
        ]);

        assert.ok(results.every(r => r.status === 'OK'), JSON.stringify(results));
        const row = await get('/metrics/counter/racy', 'public', 'public');
        assert.ok(row.counter >= 1 && row.counter <= 3);
    });
});

// UPDATE_11: the live database lives one folder above the repo and starts as
// a copy of the starter abcd.db kept in git.
describe('ensureDbFile', () => {
    const dir = path.join(TMP_DIR, 'ensure');
    const rel = name => `../../tests/.tmp/ensure/${name}`;

    before(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'seed.db'), 'starter');
    });
    after(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('points the live database one folder above the repo and the seed at the repo root', () => {
        const srcH2t = path.join(import.meta.dirname, '..', 'src', 'h2t');
        const repoRoot = path.resolve(import.meta.dirname, '..', '..');
        assert.strictEqual(path.join(srcH2t, SEED_DB_PATH), path.join(repoRoot, 'abcd.db'));
        assert.strictEqual(path.join(srcH2t, DB_PATH), path.join(repoRoot, '..', 'abcd.db'));
    });

    it('copies the seed when the live database is missing, creating its folder', () => {
        assert.strictEqual(ensureDbFile(rel('live/abcd.db'), rel('seed.db')), 'copied');
        assert.strictEqual(fs.readFileSync(path.join(dir, 'live', 'abcd.db'), 'utf8'), 'starter');
    });

    it('mounts an existing live database without touching it', () => {
        fs.writeFileSync(path.join(dir, 'live', 'abcd.db'), 'live data');
        assert.strictEqual(ensureDbFile(rel('live/abcd.db'), rel('seed.db')), 'mounted');
        assert.strictEqual(fs.readFileSync(path.join(dir, 'live', 'abcd.db'), 'utf8'), 'live data');
        assert.strictEqual(fs.readFileSync(path.join(dir, 'seed.db'), 'utf8'), 'starter');
    });

    it('throws rather than leave sqlite3 to create an empty database when the seed is missing', () => {
        assert.throws(() => ensureDbFile(rel('other/abcd.db'), rel('no-seed.db')), { code: 'ENOENT' });
        assert.strictEqual(fs.existsSync(path.join(dir, 'other', 'abcd.db')), false);
    });

    it('opens the copied file as a working database', async () => {
        fs.copyFileSync(dbFile, path.join(dir, 'seed-real.db'));
        assert.strictEqual(ensureDbFile(rel('real/abcd.db'), rel('seed-real.db')), 'copied');
        const live = new sqlite3.Database(path.join(dir, 'real', 'abcd.db'));
        const row = await new Promise((resolve, reject) =>
            live.get("SELECT count(*) AS n FROM sqlite_master WHERE name = 'abcd'", (err, r) => err ? reject(err) : resolve(r)));
        await new Promise(resolve => live.close(resolve));
        assert.strictEqual(row.n, 1);
    });
});
