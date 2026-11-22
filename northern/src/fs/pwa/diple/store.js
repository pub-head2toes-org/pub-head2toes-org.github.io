/* Diple PWA - the recorded samples, kept in IndexedDB so the instrument still has them tomorrow. */
'use strict';

const DipleStore = (function () {
    const DB = 'diple';
    const STORE = 'sample';
    // A slot is kept under its number, 1 to DipleModel.SLOTS.
    // Version 1 kept its one sample under this key: it is moved into slot 1.
    const OLD_KEY = 'current';

    function open(indexedDB) {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB, 1);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    /** `work` makes its requests and returns what reads their results once the transaction completes. */
    function run(db, mode, work) {
        return db.then(open => new Promise((resolve, reject) => {
            const tx = open.transaction(STORE, mode);
            const result = work(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(result());
            tx.onerror = tx.onabort = () => reject(tx.error);
        }));
    }

    /**
     * The store over `indexedDB`. Nothing it does fails the page: without a
     * database (a private window) the instrument plays the built-in pluck, and
     * a recording lasts as long as the page.
     */
    function create(indexedDB, slots) {
        // Opened once, when first asked for, and kept open.
        let db = null;
        const opened = () => db || (db = open(indexedDB));
        const numbers = Array.from({ length: slots }, (_, i) => i + 1);

        return {
            /** Every slot, slot 1 first: `{sampleRate, root, bytes}` - the samples as Float32 bytes - or null. */
            loadAll() {
                if (!indexedDB) return Promise.resolve(numbers.map(() => null));
                return run(opened(), 'readwrite', store => {
                    const requests = numbers.map(slot => store.get(slot));
                    // Asked for last, so it is answered last: slot 1 is known by then.
                    const old = store.get(OLD_KEY);
                    old.onsuccess = () => {
                        if (!old.result) return;
                        store.delete(OLD_KEY);
                        if (!requests[0].result) store.put(old.result, 1);
                    };
                    return () => requests.map((request, i) => request.result || (i === 0 && old.result) || null);
                }).catch(() => numbers.map(() => null));
            },

            save(slot, sample) {
                if (!indexedDB) return Promise.resolve(false);
                return run(opened(), 'readwrite', store => {
                    store.put(sample, slot);
                    return () => true;
                }).catch(() => false);
            },

            clear(slot) {
                if (!indexedDB) return Promise.resolve(false);
                return run(opened(), 'readwrite', store => {
                    store.delete(slot);
                    return () => true;
                }).catch(() => false);
            }
        };
    }

    return { DB, STORE, OLD_KEY, create };
})();
