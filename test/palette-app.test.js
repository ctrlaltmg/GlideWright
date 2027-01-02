'use strict';
/**
 * The whole palette script in a small stub of a page: the real code, started as on a classic
 * page, a Workspace or the Next Experience shell. No browser, no instance.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('acorn');
const { createInstance } = require('./lib/glide');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'client', 'iau_command_palette.js'), 'utf8');
/** The last line before the script starts: a look inside goes here, in the test's copy only. */
const START = "    Object.defineProperty(window, '__iauPaletteLoaded'";
assert.equal(source.split(START).length, 2, 'the start of the script moved');
const script = new vm.Script(source.replace(START, () => '    window.inside = (code) => eval(code);\n' + START));

const wait = (ms = 0) => new Promise((resolve) => { setTimeout(resolve, ms); });
const plain = (value) => JSON.parse(JSON.stringify(value));
const ID = (letter) => letter.repeat(32);

/* ---------- A page, just enough of it ---------- */

function makeDom() {
    const document = {};
    class Element {
        constructor(tag) {
            Object.assign(this, { tagName: tag.toUpperCase(), attributes: {}, children: [], parent: null, listeners: {}, style: {}, own: '', value: '', tabIndex: /^(a|button|input|select|textarea)$/.test(tag) ? 0 : -1 });
            const names = () => (this.attributes.class ?? '').split(' ').filter(Boolean);
            const save = (list) => { this.attributes.class = list.join(' '); };
            this.classList = {
                add: (name) => save([...new Set([...names(), name])]),
                remove: (name) => save(names().filter((item) => item !== name)),
                contains: (name) => names().includes(name),
                toggle: (name, on) => this.classList[on ? 'add' : 'remove'](name)
            };
        }
        get id() { return this.attributes.id ?? ''; }
        set id(value) { this.attributes.id = value; }
        get className() { return this.attributes.class ?? ''; }
        set className(value) { this.attributes.class = value; }
        get textContent() { return this.own + this.children.map((child) => (child instanceof Element ? child.textContent : child)).join(''); }
        set textContent(value) { this.children = []; this.own = String(value); }
        get isConnected() { return this === document.documentElement || Boolean(this.parent?.isConnected); }
        get firstChild() { return this.children[0] ?? null; }
        get lastChild() { return this.children.at(-1) ?? null; }
        get childElementCount() { return this.children.length; }
        get rows() { return this.children; }
        setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'tabindex') this.tabIndex = Number(value); }
        getAttribute(name) { return this.attributes[name] ?? null; }
        hasAttribute(name) { return name in this.attributes; }
        removeAttribute(name) { delete this.attributes[name]; }
        append(...nodes) { for (const node of nodes) { if (node instanceof Element) { node.remove(); node.parent = this; } this.children.push(node); } }
        appendChild(node) { this.append(node); return node; }
        prepend(...nodes) { const before = this.children; this.children = []; this.append(...nodes); this.children.push(...before); }
        after(...nodes) { const all = this.parent.children; for (const node of nodes) node.parent = this.parent; all.splice(all.indexOf(this) + 1, 0, ...nodes); }
        remove() { if (!this.parent) return; this.parent.children = this.parent.children.filter((node) => node !== this); this.parent = null; }
        replaceChildren(...nodes) { for (const child of this.children) if (child instanceof Element) child.parent = null; this.children = []; this.own = ''; this.append(...nodes); }
        all() { return this.children.flatMap((child) => (child instanceof Element ? [child, ...child.all()] : [])); }
        matches(selector) {
            return selector.split(',').some((part) => {
                const last = part.trim().split(/[\s>]+/).at(-1);
                const [tag] = /^[a-z0-9*]*/i.exec(last);
                return (!tag || tag === '*' || tag.toUpperCase() === this.tagName)
                    && [...last.matchAll(/#([\w-]+)/g)].every(([, id]) => this.id === id)
                    && [...last.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)].every(([, name]) => this.classList.contains(name))
                    && [...last.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, name, value]) => this.hasAttribute(name) && (value === undefined || this.getAttribute(name) === value));
            });
        }
        querySelectorAll(selector) { return this.all().filter((element) => element.matches(selector)); }
        querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
        closest(selector) { return this.matches(selector) ? this : this.parent?.closest?.(selector) ?? null; }
        addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
        removeEventListener(type, listener) { this.listeners[type] = (this.listeners[type] ?? []).filter((item) => item !== listener); }
        focus() { document.activeElement = this; }
        select() { /* nothing to select */ }
        scrollIntoView() { /* no layout */ }
        getClientRects() { return [1]; }
        click() { return this.fire('click'); }
        /** Calls the listeners up to the root, as an event that bubbles does. */
        fire(type, more = {}) {
            const composed = [];
            for (let node = this; node; node = node.parent) composed.push(node);
            const event = { type, target: this, button: 0, defaultPrevented: false, stopped: false, composedPath: () => composed, ...more };
            event.preventDefault = () => { event.defaultPrevented = true; };
            event.stopPropagation = () => { event.stopped = true; };
            for (const node of composed) {
                if (event.stopped) break;
                for (const listener of [...(node.listeners[type] ?? [])]) listener(event);
            }
            return event;
        }
    }
    const root = new Element('html');
    const [head, body] = [new Element('head'), new Element('body')];
    root.append(head, body);
    const listeners = {};
    Object.assign(document, {
        documentElement: root, head, body, activeElement: body, scripts: [], title: '', readyState: 'complete', hidden: false, listeners,
        currentScript: { src: 'https://x.example/x_iau_app.iau_command_palette.jsdbx?c=1' },
        createElement: (tag) => new Element(tag),
        createElementNS: (_, tag) => new Element(tag),
        createDocumentFragment: () => new Element('fragment'),
        getElementById: (id) => root.all().find((element) => element.id === id) ?? null,
        getElementsByTagName: () => root.all(),
        getElementsByClassName: (names) => root.all().filter((element) => names.split(' ').every((name) => element.classList.contains(name))),
        querySelector: (selector) => root.querySelector(selector),
        querySelectorAll: (selector) => root.querySelectorAll(selector),
        addEventListener: (type, listener) => { (listeners[type] ??= []).push(listener); },
        removeEventListener: () => {},
        execCommand: () => false
    });
    return { document, Element };
}

/**
 * Starts the app on a page.
 * @param {{ pathname?: string, search?: string, answer?: (path: string, options: object) => any, storage?: Map<string, string>, globals?: object }} [options]
 *     answer: the result of a request; throw or return an Error for a failure
 */
async function startApp({ pathname = '/incident.do', search = '', answer = () => undefined, storage = new Map(), globals = {}, copyWorks = true } = {}) {
    const { document, Element } = makeDom();
    const listeners = {};
    const page = { requests: [], warnings: [], opened: [], copied: [], went: [], storage };
    const location = {
        pathname, search, hash: '', origin: 'https://x.example', href: 'https://x.example' + pathname + search,
        assign: (url) => page.went.push(url), replace: (url) => page.went.push(url), reload: () => page.went.push('reload')
    };
    const window = {
        location, document, Element, HTMLElement: Element, URL, URLSearchParams, performance, setTimeout, clearTimeout, setInterval, clearInterval,
        frames: [], g_ck: 'token', innerWidth: 1200, innerHeight: 800,
        g_user: { userID: ID('a'), userName: 'admin', hasRole: () => true },
        navigator: { platform: 'MacIntel', userAgent: 'test', language: 'en', clipboard: { writeText: async (text) => { if (!copyWorks) throw new Error('refused'); page.copied.push(text); } } },
        console: { warn: (...parts) => page.warnings.push(parts.join(' ')), log: () => {} },
        localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) },
        matchMedia: () => ({ matches: true, addEventListener: () => {} }),
        getComputedStyle: () => ({ getPropertyValue: () => '', color: '' }),
        open: (url) => { page.opened.push(url); return {}; },
        addEventListener: (type, listener) => { (listeners[type] ??= []).push(listener); },
        removeEventListener: (type, listener) => { listeners[type] = (listeners[type] ?? []).filter((item) => item !== listener); },
        fetch: async (url, options = {}) => {
            page.requests.push((options.method ?? 'GET') + ' ' + decodeURIComponent(url).replaceAll('+', ' '));
            const result = await answer(decodeURIComponent(url).replaceAll('+', ' '), options);
            if (result instanceof Error) throw result;
            const status = result?.status ?? 200;
            const body = result === undefined ? defaultAnswer(url) : result;
            return { ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(status < 400 ? { result: body } : { error: { message: 'HTTP ' + status } })) };
        },
        ...globals
    };
    window.window = window;
    window.top ??= window;
    script.runInContext(vm.createContext(window));
    await wait(5);
    /** A key press: the window's capture listeners first, then the element with the focus. */
    const press = (key, more = {}) => {
        const target = more.target ?? document.activeElement;
        const probe = { key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...more, target };
        let stopped = false;
        const event = { ...probe, defaultPrevented: false, composedPath: () => { const nodes = []; for (let node = target; node; node = node.parent) nodes.push(node); return nodes; } };
        event.preventDefault = () => { event.defaultPrevented = true; };
        event.stopPropagation = () => { stopped = true; };
        for (const listener of [...(listeners.keydown ?? [])]) if (!stopped) listener(event);
        if (stopped) return event;
        const fired = target.fire('keydown', probe);
        fired.defaultPrevented ||= event.defaultPrevented;
        return fired;
    };
    return Object.assign(page, {
        window, document, Element, press, listeners,
        inside: window.inside,
        api: window.InstanceAdminUtilities,
        dialog: () => document.getElementById('sn-tn-palette')?.children[0] ?? null,
        toast: () => document.getElementById('sn-tn-toast')?.textContent ?? '',
        footer: () => document.querySelector('.sn-tn-foot')?.textContent ?? '',
        rows: () => document.querySelectorAll('.sn-tn-item').map((row) => row.querySelector('.sn-tn-title').textContent),
        type(text) { const input = document.querySelector('.sn-tn-input'); input.value = text; input.fire('input'); },
        button: (label) => document.querySelectorAll('button').find((button) => button.textContent === label),
        run(line) { window.InstanceAdminUtilities.runCommandLine(line); }
    });
}

function defaultAnswer(url) {
    if (url.includes('/iau/config')) return CONFIG_ANSWER;
    if (url.includes('/concoursepicker/current')) return { currentApplication: { sysId: 'global', name: 'Global', scopeName: 'global' }, currentUpdateSet: { sysId: ID('5'), name: 'Mine' } };
    return [];
}
const CONFIG_ANSWER = { version: require('../package.json').version, sharedCommands: [], hasPowerRole: true, scriptRunnerEnabled: true, policy: { regulated: false, disabledCommands: [] }, roles: {} };
const SETS = { updateSet: [{ sysId: ID('1'), name: 'Alpha' }, { sysId: ID('2'), name: 'Zulu fix' }], current: { sysId: ID('1') } };

/* ---------- Rows of the text before (F01, F05, F12, F25) ---------- */

test('Enter waits for the rows of the text typed: never another user, never another update set', async () => {
    const users = { ali: [{ sys_id: ID('1'), name: 'Alice', user_name: 'alice' }], bob: [{ sys_id: ID('2'), name: 'Bob', user_name: 'bob' }] };
    const app = await startApp({ answer: (url) => (url.includes('/table/sys_user?') ? users[/nameLIKE(\w+)/.exec(url)[1]] : undefined) });
    app.run('imp ali');
    await wait(20);
    assert.match(app.rows()[0], /^Alice/);
    app.type('bob');
    assert.equal(app.footer(), 'Searching...');
    app.press('Enter');
    app.press('Enter', { ctrlKey: true });
    assert.equal(app.button('Impersonate alice'), undefined, 'the row of the text before must not run');
    await wait(300);
    assert.match(app.footer(), /Impersonate Bob/);
    app.press('Enter');
    assert.ok(app.button('Impersonate bob'));
});

test('a picker reads its list once and filters it here; a switch elsewhere loads it again', async () => {
    let reads = 0;
    const app = await startApp({ answer: (url, { method }) => (url.includes('/concoursepicker/updateset') && method === 'GET' ? (reads++, SETS) : undefined) });
    app.run('us.switch');
    await wait(10);
    app.type('zulu');
    await wait(5);
    assert.deepEqual([...app.rows()], ['Zulu fix']);
    assert.equal(reads, 1);
    app.press('Enter');
    await wait(5);
    assert.ok(app.requests.some((request) => request.startsWith('PUT /api/now/ui/concoursepicker/updateset')));
    app.run('us.switch');
    await wait(5);
    app.inside('onContextChangedElsewhere()');
    await wait(5);
    assert.equal(reads, 3);
});

test('a picker that failed asks again at the next key', async () => {
    let fail = true;
    const app = await startApp({ answer: (url) => (url.includes('/concoursepicker/updateset') ? (fail ? new Error('offline') : SETS) : undefined) });
    app.run('us.switch');
    await wait(5);
    assert.equal(app.footer(), 'offline');
    fail = false;
    app.type('al');
    await wait(5);
    assert.deepEqual([...app.rows()], ['Alpha']);
});

test('the late error of a closed picker leaves the open palette alone', async () => {
    let refuse;
    const app = await startApp({ answer: (url) => (url.includes('/concoursepicker/updateset') ? new Promise((_, reject) => { refuse = reject; }) : undefined) });
    app.run('us.switch');
    app.api.closePalette();
    app.api.openPalette('inc');
    const before = app.inside('state.visibleEntries.length');
    refuse(new Error('too late'));
    await wait(5);
    assert.equal(app.inside('state.visibleEntries.length'), before);
    app.press('Tab');
    assert.equal(app.document.activeElement.value, 'inc ');
});

test('Tab completes the name and keeps what was typed after it; Shift + Tab does not complete', async () => {
    const app = await startApp();
    app.api.openPalette('inc.fin printer jam');
    app.press('Tab', { shiftKey: true });
    assert.equal(app.document.querySelector('.sn-tn-input').value, 'inc.fin printer jam');
    app.document.querySelector('.sn-tn-input').focus();
    app.press('Tab');
    assert.equal(app.document.activeElement.value, 'inc.find printer jam');
});

test('Enter that ends a word of an input method runs nothing, nor does Escape close', async () => {
    const app = await startApp();
    app.api.openPalette('inc');
    app.press('Enter', { isComposing: true });
    app.press('Enter', { keyCode: 229 });
    app.press('Escape', { isComposing: true });
    assert.ok(app.dialog());
    assert.deepEqual(app.opened, []);
});

test('only the main mouse button runs a row', async () => {
    const app = await startApp();
    app.api.openPalette('inc');
    const row = app.document.querySelector('.sn-tn-item');
    row.fire('mousedown', { button: 2 });
    row.fire('mousedown', { button: 1 });
    assert.deepEqual(app.opened, []);
    row.fire('mousedown');
    assert.equal(app.opened.length, 1);
});

/* ---------- Keys, focus (F12, F13, F31, F32) ---------- */

test('a shortcut held down runs once', async () => {
    const app = await startApp();
    app.inside("state.commandShortcuts.set('keys:ctrl+KeyJ', 'inc')");
    for (const repeat of [false, true, true]) app.press('j', { code: 'KeyJ', ctrlKey: true, repeat, target: app.document.body });
    assert.equal(app.opened.length, 1);
    for (const repeat of [false, true, true]) app.press('k', { code: 'KeyK', altKey: true, repeat, target: app.document.body });
    assert.ok(app.dialog(), 'open, not closed again by the repeats');
});

test('Option + ; opens the settings on a US Mac; another key that types an ellipsis does not', async () => {
    const { api } = await startApp();
    assert.equal(api.matchShortcut({ key: '\u2026', code: 'Semicolon', altKey: true }), 'settings');
    assert.equal(api.matchShortcut({ key: '\u2026', code: 'Period', altKey: true }), null);
});

test('Tab stays in the dialog, and Escape closes it wherever the focus went', async () => {
    const app = await startApp();
    const behind = new app.Element('button');
    app.document.body.append(behind);
    behind.focus();
    app.inside("showConfirmation({ title: 'Sure?', message: 'x', confirmLabel: 'Yes', onConfirm() {} })");
    assert.equal(app.document.activeElement.textContent, 'Cancel');
    app.press('Tab');
    assert.equal(app.document.activeElement.textContent, 'Yes');
    app.press('Tab', { shiftKey: true });
    assert.equal(app.document.activeElement.textContent, 'Cancel');
    app.press('Escape', { target: app.document.body });
    assert.equal(app.dialog(), null);
    assert.equal(app.document.activeElement, behind);
});

test('the focus goes back into a shadow root', async () => {
    const app = await startApp();
    const [host, inner] = [new app.Element('header'), new app.Element('button')];
    app.document.body.append(host, inner);
    host.shadowRoot = { activeElement: inner, querySelectorAll: () => [] };
    app.document.activeElement = host;
    app.api.openPalette();
    app.api.closePalette();
    assert.equal(app.document.activeElement, inner);
});

test('closing the dialog while it records keys does not lose the next shortcut', async () => {
    const app = await startApp();
    app.run(':keys');
    app.document.querySelector('[data-sn-tn-keys-command]').value = 'inc';
    app.button('Record keys').click();
    assert.equal(app.inside('state.recordingShortcut'), true);
    app.api.closePalette();
    app.press('k', { code: 'KeyK', altKey: true, target: app.document.body });
    assert.ok(app.dialog());
});

test('a shortcut whose removal is not saved stays', async () => {
    const app = await startApp({ answer: (url) => (url.includes('sys_user_preference') ? { status: 403 } : undefined) });
    app.inside("state.commandShortcuts.set('keys:ctrl+KeyJ', 'inc')");
    app.run(':keys');
    app.button('Remove').click();
    await wait(5);
    assert.deepEqual(plain(app.api.commandShortcuts()), { 'keys:ctrl+KeyJ': 'inc' });
    assert.match(app.document.querySelector('.err').textContent, /Could not save/);
});

/* ---------- Impersonation (F02) ---------- */

const IMPERSONATOR = 'x_iau_app.impersonator';
const asBob = { g_user: { userID: ID('b'), userName: 'bob', hasRole: (role) => role === 'x_iau_app.user' } };
const byAlice = () => new Map([[IMPERSONATOR, JSON.stringify({ original: ID('a'), originalName: 'alice', target: ID('b') })]]);
/** GET /config with a value for impersonating; no config at all when it is an error. */
const session = (impersonating) => (url) => (url.includes('/config') ? (impersonating instanceof Error ? impersonating : { ...CONFIG_ANSWER, impersonating }) : undefined);
const impersonations = (app) => app.requests.filter((request) => request.includes('/impersonate/'));

test('unimp goes back to who started it, across the change of user and without the power role', async () => {
    const storage = new Map();
    const admin = await startApp({ storage, answer: session(false) });
    admin.inside(`confirmImpersonation({ sysId: '${ID('b')}', title: 'Bob', cmd: 'bob' })`);
    admin.button('Impersonate bob').click();
    await wait(10);
    assert.deepEqual(admin.went, ['reload']);

    const bob = await startApp({ storage, globals: asBob, answer: (url) => (url.endsWith('/iau/audit') ? { status: 403 } : url.includes('/config') ? { ...CONFIG_ANSWER, hasPowerRole: false, impersonating: true } : undefined) });
    bob.run('unimp');
    await wait(5);
    assert.match(bob.dialog().textContent, /Return to the account admin\?/);
    bob.button('End impersonation').click();
    await wait(10);
    const posts = bob.requests.filter((request) => request.startsWith('POST'));
    assert.deepEqual(posts, ['POST /api/x_iau_app/iau/audit', 'POST /api/now/ui/impersonate/' + ID('a')], 'an audit entry that is refused does not keep the user there');
    assert.deepEqual(bob.went, ['reload']);
    assert.equal(storage.has(IMPERSONATOR), false, 'the entry is used once');
});

test('an entry left behind does not let the user who signs in later become somebody else', async () => {
    const storage = byAlice();
    const bob = await startApp({ storage, globals: asBob, answer: session(false) });
    assert.equal(storage.has(IMPERSONATOR), false);
    bob.run('unimp');
    await wait(5);
    assert.match(bob.footer(), /No impersonation started/);
    storage.set(IMPERSONATOR, byAlice().get(IMPERSONATOR));
    bob.inside(`confirmImpersonation({ sysId: '${ID('c')}', title: 'Carol', cmd: 'carol' })`);
    bob.button('Impersonate carol').click();
    await wait(10);
    assert.deepEqual(JSON.parse(storage.get(IMPERSONATOR)), { original: ID('b'), originalName: 'bob', target: ID('c') });
});

test('unimp sends nothing when the server does not say that this is an impersonation', async () => {
    for (const answer of [undefined, null, 'true', new Error('offline')]) {
        const app = await startApp({ storage: byAlice(), globals: asBob, answer: session(answer) });
        app.run('unimp');
        await wait(5);
        assert.match(app.footer(), /did not say .* user menu/);
        assert.deepEqual(impersonations(app), []);
    }
});

test('unimp asks again: the impersonation may have ended since the page loaded', async () => {
    let now = true;
    const app = await startApp({ storage: byAlice(), globals: asBob, answer: (url) => session(now)(url) });
    now = false;
    app.run('unimp');
    await wait(5);
    assert.equal(app.button('End impersonation'), undefined);
    assert.deepEqual(impersonations(app), []);
});

test('a second impersonation keeps the first account; one started elsewhere has no known account', async () => {
    for (const [storage, kept] of [[byAlice(), { original: ID('a'), originalName: 'alice', target: ID('c') }], [new Map(), null]]) {
        const app = await startApp({ storage, globals: asBob, answer: session(true) });
        app.inside(`confirmImpersonation({ sysId: '${ID('c')}', title: 'Carol', cmd: 'carol' })`);
        app.button('Impersonate carol').click();
        await wait(10);
        assert.deepEqual(JSON.parse(storage.get(IMPERSONATOR) ?? 'null'), kept);
    }
});

test('an impersonation entry for another user, or a broken one, is not used', async () => {
    for (const entry of ['{', '"x"', JSON.stringify({ original: ID('c'), originalName: 'c', target: ID('d') }), JSON.stringify({ original: 5, originalName: 'c', target: ID('a') }), JSON.stringify({ original: ID('c'), target: ID('a') })]) {
        const app = await startApp({ storage: new Map([[IMPERSONATOR, entry]]), answer: session(true) });
        assert.equal(app.inside('impersonationNow()'), null, entry);
    }
});

/* ---------- The header (F03, F04, F42, F43) ---------- */

test('a header that cannot load waits its turn and warns once until it works', async () => {
    let fail = true;
    let asked = 0;
    const app = await startApp({ pathname: '/now/nav/ui/classic/params/target/x', answer: (url) => (url.includes('/concoursepicker/current') ? (asked++, fail ? new Error('offline') : undefined) : undefined) });
    app.inside('state.enabled.headerContext = true');
    for (let tick = 0; tick < 10; tick++) { app.inside('headerContextTick()'); await wait(1); }
    assert.equal(asked, 1);
    const again = async () => { app.inside('state.header.loadedAt = 0'); await app.inside('refreshHeaderContext()'); };
    await again();
    assert.equal(asked, 2);
    assert.equal(app.warnings.length, 1);
    fail = false;
    await again();
    fail = true;
    await again();
    assert.equal(app.warnings.length, 2, 'after a success the next failure is news');
});

test('the end of the session stops the header job', async () => {
    const app = await startApp({ pathname: '/now/nav/ui/home' });
    app.inside('state.enabled.headerContext = true; syncHeaderContext()');
    assert.equal(typeof app.inside('state.header.timer.stop'), 'function');
    app.inside('endSession()');
    assert.equal(app.inside('state.header.timer'), 0);
});

test('the search for the header stops at the first match', async () => {
    const app = await startApp();
    const header = { tagName: 'SN-POLARIS-HEADER', shadowRoot: null };
    const after = { tagName: 'DIV', get shadowRoot() { throw new Error('looked past the match'); } };
    app.window.root = { querySelectorAll: () => [{ tagName: 'X', shadowRoot: { querySelectorAll: () => [header] } }, after] };
    assert.equal(app.inside("findDeep(root, 'SN-POLARIS-HEADER')"), header);
});

test('the shell sees the classic page in a frame inside a shadow root', async () => {
    const app = await startApp({ pathname: '/now/nav/ui/classic/params/target/incident.do' });
    const frame = new app.Element('iframe');
    frame.contentWindow = { location: { origin: 'https://x.example', pathname: '/incident.do', search: '' }, g_form: { getTableName: () => 'incident', getUniqueValue: () => ID('9') } };
    const host = new app.Element('macroponent');
    host.shadowRoot = { querySelectorAll: () => [frame] };
    app.document.body.append(host, frame);
    const context = app.inside('getPageContext()');
    assert.deepEqual([context.table, context.sys_id, context.kind], ['incident', ID('9'), 'classic-form']);
});

test('a new record has no sys_id yet, whatever id its form already has', async () => {
    const form = (isNew) => ({ getTableName: () => 'incident', getUniqueValue: () => ID('9'), isNewRecord: () => isNew });
    assert.equal((await startApp({ globals: { g_form: form(true) } })).api.getPageContext().sys_id, '');
    assert.equal((await startApp({ globals: { g_form: form(false) } })).api.getPageContext().sys_id, ID('9'));
});

test('a page inside another site can still ask the instance', async () => {
    const top = {};
    Object.defineProperty(top, 'g_ck', { get() { throw new Error('cross-origin'); } });
    const app = await startApp();
    app.window.g_ck = undefined;
    app.window.top = top;
    assert.equal(app.inside('sessionToken()'), '');
});

/* ---------- Addresses (F07, F08, F41) ---------- */

const ELSEWHERE = ['//evil.example/x', '/\t/evil.example/x', '/\n/evil.example', '/\\evil.example', '/.//evil.example/a_list.do', '/a/..//evil.example', 'https://evil.example', 'javascript:alert(1)', '', null, 5];

test('an address that leaves the instance is neither saved in a command nor opened', async () => {
    const app = await startApp();
    for (const url of ELSEWHERE) {
        assert.equal(app.api.validateCustomCommands([{ cmd: 'a', url }]).valid.length, 0, String(url));
        app.window.address = url;
        app.inside('navigateTo(address, { inNewTab: true })');
        app.inside('navigateTo(address)');
    }
    assert.deepEqual([...app.opened, ...app.went], []);
    for (const url of ['/incident_list.do?sysparm_query=nameLIKE{arg}', '/now/sow/home', '/$flow-designer.do', '/x.do?u=https://a.example/b#c']) {
        assert.equal(app.api.validateCustomCommands([{ cmd: 'a', url }]).valid.length, 1, url);
    }
    assert.equal(app.inside("addToListUrl('/.//evil.example/a_list.do', ['active=true'])"), '/evil.example/a_list.do?sysparm_query=active%3Dtrue');
});

const INSIDE = ['/', '/incident_list.do?sysparm_query=nameLIKE{arg}', '/now/sow/home', '/$flow-designer.do', '/x.do?u=https://a.example/b#c', '/a/../b.do', '/a/https://b.example', '/x.do?t=10:30'];
const OWN_ADDRESSES = ['/https://evil.example/x', '/HTTPS:evil.example', '/javascript:alert(1)', '/data:text/html,x', '/blob:https://x.example/1', '/ //evil.example', '/ https://evil.example', '/./javascript:alert(1)', '/a/../https://evil.example', '/%2e//evil.example/'];

test('in the classic shell, where the first slash goes, an address of its own is not opened', async () => {
    const app = await startApp({ pathname: '/now/nav/ui/classic/params/target/incident.do' });
    assert.equal(app.inside('isClassicShell()'), true);
    for (const url of [...OWN_ADDRESSES, ...ELSEWHERE]) {
        app.window.address = url;
        app.inside('navigateTo(address)');
        app.inside('navigateTo(address, { inNewTab: true })');
        assert.deepEqual([...app.went, ...app.opened], [], String(url));
        assert.match(app.toast(), /not a page of this instance/);
    }
    app.inside("navigateTo('/incident.do?sys_id=1')");
    assert.deepEqual(app.went, ['/now/nav/ui/classic/params/target/incident.do%3Fsys_id%3D1']);
});

test('the browser and the server accept the same addresses in commands', async () => {
    const { api } = await startApp();
    const { service } = createInstance();
    for (const url of [...INSIDE, ...OWN_ADDRESSES, ...ELSEWHERE]) {
        const [browser, server] = [api.validateCustomCommands([{ cmd: 'a', url }]), service.validateCommands([{ cmd: 'a', url }])].map(({ valid }) => valid.length === 1);
        assert.deepEqual([browser, server], [INSIDE.includes(url), INSIDE.includes(url)], JSON.stringify(url));
    }
});

test('a command name that is not text is an error, not an exception', async () => {
    const { api } = await startApp();
    for (const cmd of [123, ['a'], null, {}, true]) assert.match(api.validateCustomCommands([{ cmd, url: '/a.do' }]).errors[0], /"cmd" is required/);
});

test('the launcher opens Workspace pages only, as they are written', async () => {
    const { api } = await startApp();
    for (const target of ['/now/sow/home', '/now/sow/record/incident/' + ID('a') + '?x=1#tab', '/now/nav/ui/home', '/now/navigator/home', '/now/sow/list/params/q/a%2Fb']) assert.equal(api.isWorkspaceTarget(target), true, target);
    for (const target of ['/now/../logout.do', '/now/%2e%2e/logout.do', '/now/./nav/ui/classic/params/target/x', '/now/%2E/nav/ui/classic', '/now/nav%2Fui/classic', '/now/nav', '/now/sow/../../logout.do', '/now/sow/\\x', '/now/sow//x', null]) assert.equal(api.isWorkspaceTarget(target), false, String(target));
});

test('the reload keys keep the app on a Workspace page', async () => {
    const pathname = '/now/sow/record/incident/' + ID('a');
    const app = await startApp({ pathname, search: '?x=1' });
    const reload = '/x_iau_app_open.do?target=' + encodeURIComponent(pathname + '?x=1');
    const windows = await startApp({ pathname, search: '?x=1', globals: { navigator: { platform: 'Win32', userAgent: 'test', language: 'en' } } });
    for (const [page, key, more] of [[app, 'r', { metaKey: true }], [windows, 'r', { ctrlKey: true }], [windows, 'F5', {}]]) {
        page.went.length = 0;
        assert.equal(page.press(key, more).defaultPrevented, true, key);
        assert.equal(page.press(key, { ...more, repeat: true }).defaultPrevented, true, key + ' held down');
        await wait(5);
        assert.deepEqual(page.went, [reload], key);
    }
    app.went.length = 0;
    for (const [key, more] of [['r', {}], ['r', { ctrlKey: true }], ['R', { metaKey: true, shiftKey: true }], ['r', { metaKey: true, altKey: true }], ['F5', {}], ['t', { metaKey: true }]]) {
        assert.equal(app.press(key, more).defaultPrevented, false, key + JSON.stringify(more));
    }
    app.inside('state.enabled.app = false');
    assert.equal(app.press('r', { metaKey: true }).defaultPrevented, false, 'the master switch is off');
    assert.deepEqual(app.went, []);
    assert.equal(windows.press('r', { metaKey: true }).defaultPrevented, false, 'the Windows key');
    assert.equal(windows.press('F5', { ctrlKey: true }).defaultPrevented, false, 'a full reload');
});

test('without the role, a session or an answer, the reload keys reload as the browser does', async () => {
    for (const refusal of [{ status: 403 }, { status: 401 }, new Error('offline')]) {
        let refuse = false;
        const app = await startApp({ pathname: '/now/sow/home', answer: (url) => (refuse && url.includes('/iau/config') ? refusal : undefined) });
        refuse = true;
        app.press('r', { metaKey: true });
        await wait(5);
        assert.deepEqual(app.went, ['reload'], String(refusal.status ?? refusal));
    }
});

test('an address too long for the launcher is left to the browser', async () => {
    const app = await startApp({ pathname: '/now/sow/list/params/' + 'a'.repeat(6000) });
    assert.equal(app.press('r', { metaKey: true }).defaultPrevented, false);
});

test('the reload keys are left alone where the app comes back by itself, or the launcher cannot go', async () => {
    for (const pathname of ['/incident.do', '/now/nav/ui/classic/params/target/incident.do', '/now/builder/ui/home', '/now/workflow-studio/home']) {
        const app = await startApp({ pathname });
        assert.equal(app.press('r', { metaKey: true }).defaultPrevented, false, pathname);
        assert.deepEqual(app.went, [], pathname);
    }
});

test('the launcher leaves no page of its own to go Back to', async () => {
    const history = [];
    const parent = {
        location: { origin: 'https://x.example', pathname: '/now/nav/ui/classic/params/target/x' }, InstanceAdminUtilities: {},
        history: { pushState: (...entry) => history.push(['push', entry[2]]), replaceState: (...entry) => history.push(['replace', entry[2]]) },
        dispatchEvent: (event) => history.push([event.type])
    };
    await startApp({ pathname: '/x_iau_app_open.do', search: '?target=' + encodeURIComponent('/now/sow/home'), globals: { parent, top: parent, PopStateEvent: class { constructor(type) { this.type = type; } } } });
    await wait(10);
    assert.deepEqual(history, [['replace', '/now/sow/home'], ['popstate']]);
});

/* ---------- Privacy mode (F17) ---------- */

test('addresses are masked in any alphabet, quoted or in a URL', async () => {
    const { api } = await startApp();
    const cases = {
        'josé.p@acme.com': 'j***@acme.com', "o'brien@acme.com": 'o***@acme.com', "'bob@x.com'": "'b***@x.com'", "x='bob@x.com'": "x='b***@x.com'", 'jane@bücher.de': 'j***@bücher.de',
        '<jane.doe+x@mail.acme.co.uk>': '<j***@mail.acme.co.uk>', '田中@example.jp': '田***@example.jp', 'e\u0301va@acme.com': 'e***@acme.com', '_svc@acme.com': '_***@acme.com',
        '?u=jane%40acme.com': '?u=j***%40acme.com', 'a@b and 5 @ 3': 'a@b and 5 @ 3', 'a@x.com, b@y.org': 'a***@x.com, b***@y.org'
    };
    for (const [text, masked] of Object.entries(cases)) assert.equal(api.maskPrivate(text), masked);
});

test('a long text is masked without holding up the page', async () => {
    const { api } = await startApp();
    const started = performance.now();
    for (const text of ['a'.repeat(200000), 'a'.repeat(200000) + '@', "a'".repeat(100000) + '@', '@a.'.repeat(60000), 'a@'.repeat(60000)]) api.maskPrivate(text);
    assert.ok(performance.now() - started < 2000, 'took ' + Math.round(performance.now() - started) + ' ms');
});

test('privacy mode covers the footer, errors and labels, but never the script that will run', async () => {
    const app = await startApp({ answer: (url) => (url.includes('/table/sys_user?') ? [{ sys_id: ID('2'), name: 'Jane', user_name: 'jane.doe@acme.com', email: '' }] : undefined) });
    app.inside('state.enabled.privacy = true');
    app.run('imp jane');
    await wait(20);
    assert.equal(app.footer(), 'Impersonate Jane (j***@acme.com)');
    app.inside("state.palette.view.showError('No access for jane.doe@acme.com')");
    assert.equal(app.footer(), 'No access for j***@acme.com');
    assert.equal(app.inside("createElement('a', { title: 'jane.doe@acme.com', 'aria-label': 'jane.doe@acme.com', href: '/x?u=jane.doe@acme.com' })").getAttribute('title'), 'j***@acme.com');
    app.run('script');
    app.document.querySelector('textarea').value = "gs.info('jane.doe@acme.com');";
    app.button('Review and run').click();
    assert.equal(app.document.querySelector('pre').textContent, "gs.info('jane.doe@acme.com');");
});

test('an address that a cut would split is masked before the cut', async () => {
    const app = await startApp({ globals: { g_form: { getTableName: () => 'incident', getUniqueValue: () => ID('9') } } });
    app.inside('state.enabled.privacy = true');
    for (let before = 40; before < 82; before++) {
        app.window.text = 'x'.repeat(before) + ' jane.doe@mail.acme.com and more text after it, long enough to be cut';
        for (const max of [50, 60, 80]) assert.doesNotMatch(app.inside(`shortText(text, ${max})`), /jane/);
        assert.doesNotMatch(app.inside("snapshotChanges(new Map([['a', { value: '' }]]), new Map([['a', { value: text }]])).join()"), /jane/);
        await app.inside("copyFromContext('it', text, '')");
        assert.doesNotMatch(app.toast(), /jane/);
        app.window.script = "gs.info('" + 'x'.repeat(before - 20) + " jane.doe@mail.acme.com');";
        app.inside("writeStorage(CONFIG.storage.scripts, [{ scope: 'global', script }]); showScriptRunner()");
        assert.doesNotMatch(app.document.querySelectorAll('option').map((option) => option.textContent).join(), /jane/);
    }
    assert.equal(app.copied[0], 'x'.repeat(40) + ' jane.doe@mail.acme.com and more text after it, long enough to be cut', 'what is copied is the value itself');
    app.inside('state.enabled.privacy = false');
    assert.equal(app.inside("shortText('abcdef', 3)"), 'abc...');
    assert.equal(app.inside("shortText('abc', 3)"), 'abc');
});

test('no text is cut for the screen without the helper that masks first', () => {
    // Known cuts that show no text of a record: the log of the app itself, saved settings, names and paths.
    const cuts = [...source.matchAll(/^.*\.slice\(0, (?:[4-9]\d|\d{3,})\).*$/gm)].map(([line]) => line.trim());
    const known = [/state\.warnings\.push/, /cleanLabelText/, /b\[1\]\.last/, /commandShortcuts\.set/, /perf\.paths\.push/, /^\}\)\)\.slice\(0, 100\)/, /^\.slice\(0, 60\)$/];
    assert.deepEqual(cuts.filter((line) => !known.some((pattern) => pattern.test(line))), []);
});

/* ---------- Commands and queries (F16, F21, F24, F35, F37) ---------- */

test('copy.gr gives one string, whatever the query holds', async () => {
    const { api } = await startApp();
    for (const query of ['a=1', "a=it's", 'a=\\', "a=\\'); gs.info(1); ('", 'a=x\ny\r\nz', 'a=\u2028\u2029', "a='+gs.x()+'"]) {
        const program = acorn.parse(api.glideRecordSnippet({ table: 'incident', sys_id: '', query }), { ecmaVersion: 5 });
        const call = program.body.map((node) => node.expression).find((node) => node?.callee?.property?.name === 'addEncodedQuery');
        assert.equal(call.arguments.length, 1);
        assert.deepEqual([call.arguments[0].type, call.arguments[0].value], ['Literal', query]);
        assert.equal(program.body.length, 5, 'and nothing after it');
    }
});

test('the query of the page keeps its conditions; a typed one cannot add any; no filter is a filter too', async () => {
    const { api, inside } = await startApp();
    inside("state.customCommands = [{ cmd: 'mine', title: 'x', table: 'task', query: '{0|query}' }]; rebuildCommandIndex()");
    const list = { table: 'incident', sys_id: '', query: 'active=true^priority=1', kind: 'classic-list' };
    assert.equal(decodeURIComponent(api.buildCommandUrl('mine', [], list)), '/task_list.do?sysparm_query=active=true^priority=1');
    assert.equal(decodeURIComponent(api.buildCommandUrl('mine', ['a=1^b=2'], list)), '/task_list.do?sysparm_query=a=1 b=2');
    assert.equal(api.readinessProblem('list.this', [], { ...list, query: '' }), null);
    assert.match(api.readinessProblem('list.this', [], { ...list, query: '', kind: 'classic-form' }), /Open a list first/);
});

test('the preview counts what Enter opens, also for a name typed in part', async () => {
    const app = await startApp();
    app.api.openPalette('br.ta problem');
    await wait(500);
    assert.ok(app.requests.some((request) => request.includes('/stats/sys_script?') && request.includes('collection=problem')), app.requests.join('\n'));
});

test('what an action throws is shown, at once or later', async () => {
    const app = await startApp();
    app.inside("TOOL_ACTIONS.showStatus = () => { throw new Error('at once'); }; TOOL_ACTIONS.listCount = async () => { throw new Error('later'); }");
    app.run('status');
    await wait();
    assert.equal(app.footer(), 'at once');
    app.api.closePalette();
    app.inside("runEntry(state.commandsByName.get('status'), [])");
    await wait();
    assert.equal(app.toast(), 'status: at once');
});

test('field.info asks the form of a Workspace', async () => {
    const app = await startApp({ pathname: '/now/sow/record/incident/' + ID('9') });
    const field = new app.Element('sn-record-input-connected');
    Object.entries({ context: 'form', name: 'priority' }).forEach(([name, value]) => field.setAttribute(name, value));
    Object.assign(field, { value: '1', label: 'Priority' });
    app.document.body.append(field);
    app.run('field.info priority');
    await wait(5);
    assert.ok(app.document.querySelector('[data-sn-tn-field-info]'));
    app.run('field.info nothing');
    await wait(5);
    assert.match(app.footer(), /No field "nothing"/);
});

test('187 commands are built in, each once', async () => {
    const names = (await startApp()).api.builtInCommands();
    assert.equal(names.length, 187);
    assert.equal(new Set(names).size, 187);
});

/* ---------- Answers that are late, null or fail (F06, F10, F11, F18, F26, F27) ---------- */

test('a table answer without a list is an empty list', async () => {
    const app = await startApp({ answer: (url) => (url.includes('/api/now/table/') ? '{"result":null}' : undefined) });
    assert.deepEqual(plain(await app.inside("queryTable('task', '', 'number')")), []);
    assert.deepEqual(plain(await app.api.openEditsOf('sys_script', ID('1'))), []);
    assert.deepEqual(app.warnings, []);
});

test('settings that cannot be read do not stop the policy, the team commands or the last switches', async () => {
    const storage = new Map([['x_iau_app.preferences.' + ID('a'), JSON.stringify({ app: true, editWarning: false, privacy: true })]]);
    const app = await startApp({ storage, answer: (url) => (url.includes('sys_user_preference') ? { status: 500 } : url.includes('/config') ? { ...CONFIG_ANSWER, policy: { regulated: true, disabledCommands: ['br'] } } : undefined) });
    assert.equal(app.api.getState().server.loaded, true);
    assert.equal(app.api.getState().enabled.privacy, true);
    assert.equal(app.api.getCommand('br'), null);
});

test('a switch changed while the settings load keeps the new value', async () => {
    let release;
    const app = await startApp({ answer: (url) => (url.includes('sys_user_preference') ? new Promise((resolve) => { release = () => resolve([{ name: 'iau.edit_warning', value: 'false' }, { name: 'iau.privacy', value: 'true' }]); }) : undefined) });
    app.inside('state.enabled.editWarning = true');
    release();
    await wait(5);
    const { enabled } = app.api.getState();
    assert.deepEqual([enabled.editWarning, enabled.privacy], [true, true]);
});

test('a command that waits for the policy asks for it again', async () => {
    let fail = true;
    const app = await startApp({ answer: (url) => (url.includes('/config') && fail ? { status: 500 } : undefined) });
    fail = false;
    app.run('script');
    assert.match(app.footer(), /waits for the policy/);
    await wait(5);
    app.run('script');
    assert.ok(app.button('Review and run'));
});

test('the shell asks for its configuration once', async () => {
    const app = await startApp({ pathname: '/now/nav/ui/home' });
    assert.equal(app.requests.filter((request) => request.includes('/iau/config')).length, 1);
});

test('the access check shows the answer to the last question', async () => {
    const verdict = (user) => ({ user: { name: user, userName: user }, operation: 'read', record: { verdict: 'granted', allowAcls: [], denyAcls: [] }, acls: [], queryRules: [] });
    const app = await startApp({ answer: async (url) => { if (!url.includes('/access?')) return undefined; const user = /user=(\w+)/.exec(url)[1]; await wait(user === 'slow' ? 20 : 1); return verdict(user); } });
    const body = new app.Element('div');
    app.document.body.append(body);
    app.window.body = body;
    await Promise.all(['slow', 'fast'].map((user) => app.inside(`renderAccessCheck(body, { table: 'task', operation: 'read', user: '${user}' })`)));
    assert.match(body.textContent, /fast \(fast\)/);
    assert.doesNotMatch(body.textContent, /slow/);
});

test('the access check shows what it could not check, as text', async () => {
    const note = 'More than 200 ACLs match. <b>Only</b> 200 were read.';
    const app = await startApp({ answer: (url) => (url.includes('/access?') ? { user: { name: 'A', userName: 'a' }, operation: 'read', record: { verdict: 'granted', allowAcls: [], denyAcls: [] }, acls: [], aclsCut: true, notes: [note], queryRules: [] } : undefined) });
    app.window.body = new app.Element('div');
    app.document.body.append(app.window.body);
    await app.inside("renderAccessCheck(body, { table: 'task', operation: 'read' })");
    assert.equal(app.document.querySelector('[data-sn-tn-access-note]').textContent, note);
});

test('sysid says when the search stopped before the last table, found or not', async () => {
    const footer = async (matches, incomplete) => {
        const app = await startApp({ answer: (url) => (url.includes('/sysid/') ? { matches: url.includes('deep') ? matches : [], incomplete: incomplete && url.includes('deep') } : undefined) });
        app.run('sysid ' + ID('9'));
        await wait(10);
        return app.footer();
    };
    assert.match(await footer([], true), /^Not found so far\. .*not every table was searched/);
    assert.match(await footer([{ table: 'task', display: 'x' }], true), /^\/task\.do\?sys_id=9+ .*not every table was searched/);
    assert.equal(await footer([], false), 'No record with this sys_id was found in the searched tables.');
});

test('what the app sends to its own API is an object of texts, as the server asks', async () => {
    const bodies = [];
    const app = await startApp({ answer: (url, { method, body }) => { if (method === 'POST' && url.includes('/x_iau_app/')) { bodies.push(JSON.parse(body)); return { status: 500 }; } return url.includes('/config') ? { ...CONFIG_ANSWER, updateSetHelper: true } : undefined; } });
    await app.inside(`runBackgroundScript('gs.info(1)', 'global')`);
    await app.inside(`confirmAddToUpdateSet({ table: 'incident', sys_id: '${ID('9')}' })`);
    app.button('Add').click();
    await app.inside("copyWithAudit('x', { table: 'incident', label: 'TSV', details: '1 rows' })");
    await wait(5);
    assert.equal(bodies.length, 3);
    for (const body of bodies) for (const [name, value] of Object.entries(body)) assert.equal(name === 'sys_ids' ? value.every((id) => typeof id === 'string') : typeof value === 'string', true, name);
});

test('diff shows the version picked last', async () => {
    const versions = ['1', '2'].map((letter) => ({ sys_id: ID(letter), sys_recorded_at: 'day ' + letter, state: 'Previous' }));
    const app = await startApp({
        globals: { DOMParser: class { parseFromString(text) { const field = { nodeName: 'script', textContent: text }; return { getElementsByTagName: () => [], documentElement: { nodeName: 'x', children: [{ hasAttribute: () => true, children: [field] }] } }; } } },
        answer: async (url) => {
            if (url.includes('payload')) { const first = url.includes('sys_id=' + ID('1')); await wait(first ? 20 : 1); return [{ payload: first ? 'from one' : 'from two' }]; }
            return url.includes('/sys_update_version?') ? versions : url.includes('/table/sys_script/') ? { script: 'now' } : undefined;
        }
    });
    const shown = app.inside(`showVersionCompare({ table: 'sys_script', sys_id: '${ID('9')}' })`);
    await wait(5);
    app.document.querySelector(`[data-sn-tn-version="${ID('2')}"]`).click();
    await shown;
    await wait(25);
    assert.match(app.dialog().textContent, /from two/);
    assert.doesNotMatch(app.dialog().textContent, /from one/);
});

test('us.add can be tried again after an error', async () => {
    let posts = 0;
    const app = await startApp({ answer: (url) => (url.includes('/update_set_records') ? (posts++, { status: 500 }) : url.includes('/config') ? { ...CONFIG_ANSWER, updateSetHelper: true } : undefined) });
    await app.inside(`confirmAddToUpdateSet({ table: 'incident', sys_id: '${ID('9')}' })`);
    for (let click = 0; click < 2; click++) { app.button('Add').click(); await wait(5); }
    assert.equal(posts, 2);
});

test('pasted settings that were not saved do not apply', async () => {
    const app = await startApp({ answer: (url, { method }) => (method === 'POST' && url.includes('sys_user_preference') ? { status: 403 } : undefined) });
    const text = JSON.stringify({ format: 'instance-administrator-utilities/settings', version: 1, preferences: { 'iau.privacy': 'true', 'iau.theme': 'dark' } });
    const { saved, errors } = await app.api.importSettings(text);
    assert.deepEqual([saved, errors.length], [0, 2]);
    assert.deepEqual([app.api.getState().enabled.privacy, app.api.getState().choices.theme], [false, 'instance']);
});

test('status shown twice at once has one row of buttons', async () => {
    const app = await startApp();
    await Promise.all([app.inside('showStatusView()'), app.inside('showStatusView()')]);
    assert.equal(app.dialog().querySelectorAll('.sn-tn-bar').length, 1);
});

test('two passes during one slow request name the right table of an action', async () => {
    const app = await startApp({ answer: async (url) => { if (!url.includes('sys_metadata')) return undefined; await wait(10); return [{ sys_id: ID('7'), sys_class_name: 'sys_declarative_action_assignment' }]; } });
    const ask = `resolveActionTables(['${ID('7')}']).then((known) => known.get('${ID('7')}'))`;
    assert.deepEqual([...await Promise.all([app.inside(ask), app.inside(ask)])], ['sys_declarative_action_assignment', 'sys_declarative_action_assignment']);
    assert.equal(app.requests.filter((request) => request.includes('sys_metadata')).length, 1);
});

/* ---------- Forms (F14, F15, F28, F29, F30, F33, F34) ---------- */

test('double-click works on names shown with "tn", bound once', async () => {
    const app = await startApp();
    app.api.toggleTechnicalNames();
    app.api.toggleTechnicalNames();
    app.api.toggleTechnicalNames();
    assert.equal(app.document.listeners.dblclick?.length, 1);
});

test('test dates follow 12-hour formats', async () => {
    const { inside } = await startApp();
    const at = (hour, format) => inside(`formatDateLike(new Date(2026, 0, 5, ${hour}, 6, 7), '${format}')`);
    assert.equal(at(15, 'MM/dd/yyyy hh:mm:ss a'), '01/05/2026 03:06:07 PM');
    assert.equal(at(0, 'dd.MM.yyyy h:mm a'), '05.01.2026 12:06 AM');
    assert.equal(at(12, 'd/M/yy hh:mm a'), '5/1/26 12:06 PM');
    assert.equal(at(9, 'yyyy-MM-dd HH:mm:ss'), '2026-01-05 09:06:07');
    assert.equal(inside("formatForPicker(new Date(2026, 0, 5, 15, 6, 7), 'MM/DD/YYYY hh:mm:ss A')"), '01/05/2026 03:06:07 PM');
});

test('rows and labels that left the page are let go', async () => {
    const app = await startApp({ pathname: '/now/sow/home' });
    app.window.detached = Array.from({ length: 300 }, () => new app.Element('label'));
    app.inside('detached.forEach((node) => { state.workspaceNames.fieldLabels.add(node); addUndo(node, () => {}); }); addUndo(document.body, () => {}); workspaceNamesTick(); pruneUndo()');
    assert.equal(app.inside('state.workspaceNames.fieldLabels.size'), 0);
    assert.equal(app.inside('state.decorationUndo.length'), 1);
});

test('the code check also watches an editor that is still empty', async () => {
    const app = await startApp();
    const listening = [];
    const editor = { getModel() {}, onDidChangeModelContent: (listener) => { listening.push(listener); return { dispose() {} }; } };
    const win = { document: app.document, g_glideEditors: {}, setTimeout, clearTimeout };
    app.window.win = win;
    app.inside("watchEditors(win, 'sys_script', [{ field: 'script' }])");
    win.g_glideEditors['sys_script.script'] = { editor };
    app.inside("watchEditors(win, 'sys_script', [{ field: 'script' }])");
    assert.equal(listening.length, 1, 'an editor that came later is found by the next check');
    assert.match(source, /watchEditors\(win, table, onForm\)/);
});

test('fixes are refused in CodeMirror when the code changed since the check', async () => {
    const app = await startApp();
    let code = 'a == b';
    const holder = new app.Element('div');
    holder.id = 'element.sys_script.script';
    const mirror = new app.Element('div');
    mirror.className = 'CodeMirror';
    mirror.CodeMirror = { getValue: () => code, setValue: (value) => { code = value; } };
    holder.append(mirror);
    app.document.body.append(holder);
    app.window.win = { document: app.document, IAUDiagnostics: { applyEdits: (text, [edit]) => text.slice(0, edit.start) + edit.text + text.slice(edit.end) } };
    app.window.finding = { edits: [{ start: 2, end: 4, text: '===' }] };
    app.inside("markFindings(win, 'sys_script', 'script', [finding], 'a == b')");
    code = '// new\na == b';
    assert.equal(app.inside("applyFixes(win, 'sys_script', 'script', [finding])"), false);
    assert.equal(code, '// new\na == b');
    code = 'a == b';
    assert.equal(app.inside("applyFixes(win, 'sys_script', 'script', [finding])"), true);
    assert.equal(code, 'a === b');
});

test('rec.copy leaves out read-only fields and fields of other records, unless the whole form is read-only', async () => {
    const form = (readOnly) => ({
        getTableName: () => 'incident', getUniqueValue: () => ID('9'), elements: ['impact', 'priority', 'caller_id.email'].map((fieldName) => ({ fieldName })),
        getValue: (name) => (name === 'impact' ? '1' : '3'), isDisabled: (name) => readOnly.includes(name)
    });
    const copy = async (readOnly) => {
        const app = await startApp({ globals: { g_form: form(readOnly) } });
        app.run('rec.copy');
        await wait(5);
        return { query: decodeURIComponent(app.opened[0]).split('sysparm_query=')[1], toast: app.toast() };
    };
    const some = await copy(['priority']);
    assert.equal(some.query, 'impact=1');
    assert.match(some.toast, /Left out \(read-only\): priority/);
    assert.equal((await copy(['impact', 'priority'])).query, 'impact=1^priority=3');
});

test('the master switch also ends names shown with "tn" on a portal', async () => {
    const { inside } = await startApp();
    inside('state.portalNames.override = true');
    assert.equal(inside('portalNamesWanted()'), true);
    inside('state.enabled.app = false');
    assert.equal(inside('portalNamesWanted()'), false);
});

/* ---------- Report, titles, versions, messages (F09, F19, F20, F39) ---------- */

test('the report names no record and says which versions run', async () => {
    const app = await startApp({ pathname: '/now/sow/record/incident/' + ID('9') + '/params/query/active%3Dtrue' });
    const text = app.inside('problemReportText(getPageContext())');
    assert.doesNotMatch(text, new RegExp(ID('9') + '|active%3D'));
    assert.match(text, /\/now\/sow\/record\/incident\/<sys_id>\/params\/\.\.\./);
    assert.ok(text.includes('App: ' + CONFIG_ANSWER.version + ' in the browser, ' + CONFIG_ANSWER.version + ' on the server'));
});

test('the instance label comes and goes without touching a title in brackets', async () => {
    const app = await startApp();
    const { document } = app;
    document.title = '[DRAFT] Plan';
    const show = (label) => app.inside(`state.choices.labelText = '${label}'; applyInstanceLabel()`);
    show('');
    assert.equal(document.title, '[DRAFT] Plan');
    show('PROD');
    show('PROD');
    assert.equal(document.title, '[PROD] [DRAFT] Plan');
    show('TEST');
    assert.equal(document.title, '[TEST] [DRAFT] Plan');
    document.title = '[Urgent] Printer';
    app.inside('labelTitle()');
    assert.equal(document.title, '[TEST] [Urgent] Printer');
    show('');
    assert.equal(document.title, '[Urgent] Printer');
});

test('a tab that still runs another version is told once', async () => {
    const top = { location: { origin: 'https://x.example', pathname: '/now/nav/ui/classic' }, InstanceAdminUtilities: { version: '0.9.0' } };
    const first = await startApp({ globals: { top } });
    assert.ok(first.toast().includes('uses 0.9.0 and ' + CONFIG_ANSWER.version + '. '));
    assert.match(first.toast(), /reload the browser tab/);
    assert.deepEqual(first.went, []);
    assert.equal((await startApp({ globals: { top } })).toast(), '');
});

test('a blocked debugger window or copy is not reported as done', async () => {
    const app = await startApp({ copyWorks: false, globals: { open: () => null } });
    app.run('debug.sql');
    assert.match(app.toast(), /blocked the debugger window/);
    await app.inside('copyWorkspaceLink()');
    assert.equal(app.toast(), 'Copy was blocked by the browser.');
});

/* ---------- Lists (F36, list titles, list.copy) ---------- */

test('each list gets its own table link, also when a list before it has no title', async () => {
    const app = await startApp();
    const title = new app.Element('span');
    title.className = 'navbar-title list_title';
    const box = new app.Element('div');
    box.id = 'second_list';
    box.append(title);
    app.document.body.append(box);
    app.window.GlideLists2 = { a: { listID: 'first', tableName: 'problem' }, b: { listID: 'second', tableName: 'incident' } };
    app.inside('decorateLists()');
    assert.match(box.textContent, /incident/);
    assert.doesNotMatch(box.textContent, /problem/);
});

test('titles are matched by position only when there is one for each list', async () => {
    const app = await startApp();
    const title = new app.Element('span');
    title.className = 'navbar-title list_title';
    app.document.body.append(title);
    const lists = { a: { tableName: 'problem' }, b: { tableName: 'incident' } };
    app.window.GlideLists2 = lists;
    app.inside('decorateLists()');
    assert.equal(title.hasAttribute('data-sn-tn'), false);
    app.window.GlideLists2 = { b: lists.b };
    app.inside('decorateLists()');
    assert.match(app.document.body.textContent, /incident/);
});

test('the text of a cell leaves out the links of the app', async () => {
    const app = await startApp();
    const cell = new app.Element('td');
    const link = new app.Element('span');
    link.setAttribute('data-sn-tn-loglinks', '1');
    link.textContent = 'open sys_script_include';
    cell.append('failed at line 3', link);
    cell.cloneNode = () => cell; // the copy the code edits
    app.window.cell = cell;
    assert.equal(app.inside('cellText(cell)'), 'failed at line 3');
});

test('a copied cell never runs as a formula; numbers stay numbers', async () => {
    const { api } = await startApp();
    const data = (value) => ({ columns: [{ index: 0, name: 'a', label: 'A' }], rows: [{ sysId: 'x', cells: [value] }] });
    const cell = (value, format) => api.formatListCells(data(value), { format }).slice(2);
    for (const value of ['=1+1', '+cmd|x', '-2+3', '@SUM(A1)', '-1 day', '+1 555 0100']) {
        assert.equal(cell(value, 'tsv'), "'" + value);
        assert.equal(cell(value, 'csv'), "'" + value);
    }
    for (const value of ['-1', '+5', '-1.5', '-1,234.50', 'a=b', '', '1-2']) assert.equal(cell(value, 'tsv'), value);
    assert.equal(cell('\t=1', 'tsv'), "' =1");
    assert.equal(cell('"=1+1"', 'tsv'), '\'"=1+1"');
    assert.equal(cell('=A1,"x"', 'csv'), '"\'=A1,""x"""');
    assert.equal(api.formatListCells(data('=1|2'), { format: 'md' }).split('\n')[2], '| =1\\|2 |');
});

/** An incident list whose filter finds `total` records, of which the rows in `hidden` cannot be read. */
async function listApp({ total, hidden = 0, regulated = false, audit = {}, delay = 0, copyWorks = true, count = total }) {
    const app = await startApp({
        pathname: '/incident_list.do', copyWorks,
        answer: async (url, { method }) => {
            if (url.includes('/iau/config')) return { ...CONFIG_ANSWER, policy: { regulated, disabledCommands: [] } };
            if (url.includes('/iau/audit')) return audit;
            if (url.includes('/stats/')) return count === null ? { status: 403 } : { stats: { count: String(count) } };
            if (!url.includes('/table/incident?') || method !== 'GET') return undefined;
            await wait(delay);
            const [offset, limit] = ['offset', 'limit'].map((name) => Number(new RegExp('sysparm_' + name + '=(\\d+)').exec(url)[1]));
            return Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, index) => ({ sys_id: String(offset + index), number: 'INC' + (offset + index), short_description: 'one\ntwo' })).slice(offset ? 0 : hidden);
        }
    });
    const list = { listID: 'incident', tableName: 'incident', getQuery: (options) => (options?.all ? 'active=true^GROUPBYstate^ORDERBYnumber' : 'active=true') };
    app.window.GlideLists2 = { incident: list };
    const columns = ['number', 'short_description'].map((name, index) => ({ index: index + 2, name, label: name }));
    app.window.columns = columns;
    app.window.list = list;
    app.copyAll = (options = {}) => { app.window.options = { format: 'tsv', labels: false, withId: false, fields: [], ...options }; return app.inside('openPalette(); copyEveryRecord(list, columns, options)'); };
    app.status = () => app.document.querySelector('[data-sn-tn-copy-all]')?.textContent ?? '';
    app.pages = () => app.requests.filter((request) => request.includes('/table/incident?'));
    return app;
}

test('list.copy all reads every page of the filter in a stable order, then copies on a click', async () => {
    const app = await listApp({ total: 1200, hidden: 3 });
    await app.copyAll();
    assert.equal(app.pages().length, 3, 'the short first page is not the end');
    assert.ok(app.pages().every((request) => request.includes('sysparm_query=active=true^ORDERBYnumber^ORDERBYsys_id&')));
    assert.match(app.status(), /^1,197 rows ready as TSV\. 3 are missing/);
    assert.deepEqual(app.copied, []);
    app.button('Copy 1,197 rows').click();
    await wait(5);
    const lines = app.copied[0].split('\n');
    assert.equal(lines.length, 1198);
    assert.deepEqual([lines[0], lines[1]], ['number\tshort_description', 'INC3\tone two']);
    assert.match(app.toast(), /every record of the filter/);
    assert.equal(app.requests.filter((request) => request.includes('/iau/audit')).length, 1);
});

test('list.copy all stops at 5,000 records and says so', async () => {
    const app = await listApp({ total: 5400 });
    await app.copyAll({ fields: ['number'], withId: true, format: 'csv' });
    assert.equal(app.pages().length, 10);
    assert.match(app.status(), /^5,000 rows ready as CSV\. Only the first 5,000 of 5,400 records/);
});

test('list.copy all works without a count', async () => {
    const app = await listApp({ total: 700, count: null });
    await app.copyAll();
    assert.match(app.status(), /^700 rows ready/);
    assert.equal(app.pages().length, 3);
});

test('closing the dialog stops the reading', async () => {
    const app = await listApp({ total: 5000, delay: 5 });
    const reading = app.copyAll();
    await wait(12);
    app.api.closePalette();
    await reading;
    assert.ok(app.pages().length < 5, app.pages().length + ' pages');
    assert.equal(app.dialog(), null);
});

test('regulated: without an audit entry nothing is copied; a refused copy can be tried again', async () => {
    const strict = await listApp({ total: 2, regulated: true, audit: { status: 500 } });
    await strict.copyAll();
    strict.button('Copy 2 rows').click();
    await wait(5);
    assert.deepEqual(strict.copied, []);
    assert.match(strict.toast(), /^Stopped/);
    const refused = await listApp({ total: 1, copyWorks: false });
    await refused.copyAll();
    refused.button('Copy 1 row').click();
    await wait(5);
    assert.match(refused.status(), /blocked by the browser/);
    assert.equal(refused.button('Copy 1 row').disabled, false);
});

test('list.copy all refuses a list that does not tell its whole filter', async () => {
    for (const getQuery of [undefined, () => undefined, (options) => { if (options) throw new Error('old'); return 'active=true'; }]) {
        const app = await listApp({ total: 5 });
        app.window.list.getQuery = getQuery;
        await app.copyAll();
        assert.match(app.footer(), /does not tell its whole filter/);
        assert.deepEqual(app.pages(), []);
    }
});

test('while neither the policy nor the audit log answers, nothing reaches the clipboard', async () => {
    const app = await startApp({ pathname: '/incident_list.do', answer: (url) => (url.includes('/x_iau_app/') ? { status: 500 } : undefined) });
    app.run('list.copy');
    await wait(5);
    assert.match(app.footer(), /list\.copy waits for the policy/);
    assert.equal(await app.inside("copyWithAudit('secret', { table: 'incident' })"), null, 'also when it is called another way');
    assert.deepEqual(app.copied, []);
});
