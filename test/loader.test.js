'use strict';
/** The global loader: which key it loads the palette with, and when it asks the server for a new one. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = new vm.Script(fs.readFileSync(path.join(__dirname, '..', 'src', 'global', 'iau_loader.js'), 'utf8'));
const KEY = 'x_iau_app.cache_key';
const CHECKED = 'x_iau_app.cache_key_checked';
const NOW = 1_800_000_000_000;

/** Loads one page; storage is kept between pages. @returns {Promise<{ loaded: string[], asked: number }>} */
async function page(storage, { answer = async () => ({ ok: true, json: async () => ({ result: { cacheKey: 'new' } }) }), user = { userID: 'a', userName: 'admin', hasRole: () => true }, now = NOW, blocked = false } = {}) {
    const seen = { loaded: [], asked: 0 };
    const guard = () => { if (blocked) throw new Error('blocked'); };
    const window = {
        g_user: user,
        Date: class extends Date { static now() { return now; } },
        document: { readyState: 'complete', head: { appendChild: (node) => seen.loaded.push(node.src) }, createElement: () => ({}) },
        localStorage: { getItem: (key) => { guard(); return storage.get(key) ?? null; }, setItem: (key, value) => { guard(); storage.set(key, value); }, removeItem: (key) => { guard(); storage.delete(key); } },
        fetch: () => { seen.asked++; return answer(); }
    };
    window.window = window;
    script.runInContext(vm.createContext(window));
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    return seen;
}
const known = (checked) => new Map([[KEY, 'old'], [CHECKED, String(checked)]]);

test('the first page waits for the key; the next ones load at once and ask at most once a minute', async () => {
    const storage = new Map();
    assert.deepEqual(await page(storage), { loaded: ['/x_iau_app.iau_command_palette.jsdbx?c=new'], asked: 1 });
    assert.equal((await page(storage, { now: NOW + 59000 })).asked, 0);
    assert.equal((await page(storage, { now: NOW + 60000 })).asked, 1);
});

test('while the server fails, a known key is still checked only once a minute', async () => {
    for (const answer of [async () => { throw new Error('offline'); }, async () => ({ ok: false, status: 500 }), async () => ({ ok: true, json: async () => { throw new SyntaxError('a login page'); } })]) {
        const storage = known(0);
        assert.deepEqual(await page(storage, { answer }), { loaded: ['/x_iau_app.iau_command_palette.jsdbx?c=old'], asked: 1 });
        assert.equal((await page(storage, { answer, now: NOW + 1000 })).asked, 0);
        assert.equal(storage.get(KEY), 'old');
    }
});

test('a check noted in the future does not stop the checks', async () => {
    const storage = known(NOW + 1e10);
    assert.equal((await page(storage)).asked, 1);
    assert.equal(storage.get(KEY), 'new');
    assert.equal(storage.get(CHECKED), String(NOW));
});

test('without a key and without an answer, the key of the day loads the palette', async () => {
    const seen = await page(new Map(), { answer: async () => ({ ok: false }) });
    assert.equal(seen.loaded.length, 1);
    assert.match(seen.loaded[0], /\?c=\d{4}-\d\d-\d\d$/);
});

test('blocked storage still loads the palette, once', async () => {
    assert.equal((await page(new Map(), { blocked: true })).loaded.length, 1);
});

test('guests and users without the role load nothing and ask nothing', async () => {
    for (const user of [{ userID: 'g', userName: 'guest', hasRole: () => true }, { userID: 'b', userName: 'bob', hasRole: () => false }]) {
        assert.deepEqual(await page(known(0), { user }), { loaded: [], asked: 0 });
    }
});
