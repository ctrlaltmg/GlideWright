'use strict';
// Parts of the palette that do not need a page: they are cut out of the script and run here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'client', 'iau_command_palette.js'), 'utf8');

/** The source from one marker up to another. */
function cut(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start > -1 && end > start, 'not found in the palette: ' + from);
    return source.slice(start, end);
}

/* ---------- Colors of instance themes ---------- */

const theme = new Function(cut('    function parseTriplet', '    const THEME_STYLE_ID') + '\nreturn { themeColors, contrastRatio, parseTriplet };')();
const rgb = (text) => text.split(',').map(Number);
const colorsOf = (values) => theme.themeColors((name) => values[name] ?? '');

// The variables of real theme variants (background, text, accent, pill, muted, error).
const variant = (background, accent, pill, muted, error) => ({
    '--now-color_background--primary': background, '--now-color--primary-1': accent, '--now-color--primary-2': pill,
    '--now-color_text--tertiary': muted, '--now-color_alert--critical-2': error
});
const VARIANTS = {
    'Coral light': variant('255,255,255', '0,128,163', '0,86,110', '74,94,101', '228,35,56'),
    'Coral dark': variant('18,35,40', '0,128,163', '0,86,110', '176,192,197', '219,53,72'),
    'dark with a very dark accent': variant('31,31,29', '10,49,70', '10,49,70', '151,150,147', '234,61,61'),
    'near black': variant('4,9,10', '132,134,255', '132,134,255', '122,148,157', '219,53,72'),
    'light with a pale accent': variant('255,255,255', '180,220,255', '180,220,255', '200,200,200', '255,180,180')
};

for (const [name, values] of Object.entries(VARIANTS)) {
    test('theme colors can be read: ' + name, () => {
        const colors = colorsOf(values);
        const background = rgb(values['--now-color_background--primary']);
        for (const key of ['accent', 'pill', 'muted', 'error', 'ok']) {
            assert.ok(theme.contrastRatio(rgb(colors['--iau-' + key]), background) >= 4.5, key + ' ' + colors['--iau-' + key]);
        }
        assert.ok(theme.contrastRatio(rgb(colors['--iau-accent-fg']), rgb(colors['--iau-accent'])) >= 4.5, 'text on a filled button');
        assert.ok(theme.contrastRatio(rgb(colors['--iau-error-fg']), rgb(colors['--iau-error'])) >= 4.5, 'text on a red button');
        assert.equal(colors['--iau-scheme'], /light/.test(name) ? 'light' : 'dark');
    });
}

test('a theme color that reads well is kept as it is', () => {
    assert.equal(colorsOf(variant('4,9,10', '132,134,255', '132,134,255', '176,192,197', '255,123,114'))['--iau-accent'], '132,134,255');
});

test('no theme on the page (UI16, portals): the built-in colors stay', () => {
    assert.equal(colorsOf({}), null);
    assert.equal(theme.parseTriplet(''), null);
    assert.equal(theme.parseTriplet('#fff'), null);
    assert.deepEqual(theme.parseTriplet(' 0, 128,163 '), [0, 128, 163]);
});

/* ---------- Scope and update set across windows ---------- */

/** The header's loading code with a fake server, storage and platform. */
function contextWindow({ rows = true, storage = new Map() } = {}) {
    const calls = { platform: 0, placed: 0, loads: 0 };
    const world = { answer: null, calls, storage };
    const make = new Function('world', 'state', 'featureOn', `
        const IS_NEXT_TOP = true;
        const CONFIG = { storage: { contextSeen: 'seen' } };
        const log = { warn() {} };
        const window = { CustomEvent: { fire() { world.calls.platform += 0.5; } } };
        const placeHeaderContext = () => { world.calls.placed++; };
        const readStorage = (key, fallback) => (world.storage.has(key) ? world.storage.get(key) : fallback);
        const writeStorage = (key, value) => { world.storage.set(key, value); };
        const loadHeaderContext = () => { world.calls.loads++; return world.answer(); };
        ${cut('    async function refreshHeaderContext()', '    /** A switch in another window')}
        return { refreshHeaderContext, reloadContextNow };`);
    const state = { enabled: { app: true }, sessionEnded: false, header: { data: null, loadedAt: 0, loading: null, reloadQueued: false } };
    return { ...make(world, state, () => rows), world, state, calls };
}
const inSet = (name) => () => Promise.resolve({ updateSet: { name } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('a switch is passed on to the other windows and to the menu of the platform, once', async () => {
    const w = contextWindow();
    w.world.answer = inSet('One');
    await w.refreshHeaderContext();
    assert.equal(w.calls.platform, 0, 'the menu is right when the page loads');
    assert.match(w.world.storage.get('seen'), /One/);
    w.world.answer = inSet('Two');
    w.reloadContextNow();
    await settle();
    assert.equal(w.calls.platform, 1);
    assert.match(w.world.storage.get('seen'), /Two/);
    w.reloadContextNow();
    await settle();
    assert.equal(w.calls.platform, 1, 'nothing changed: nothing to tell');
});

test('an answer from before the switch is not used', async () => {
    const w = contextWindow();
    let release;
    w.world.answer = () => new Promise((resolve) => { release = () => resolve({ updateSet: { name: 'Old' } }); });
    const first = w.refreshHeaderContext();
    w.world.answer = inSet('New');
    w.reloadContextNow(); // the switch, while the first request is still running
    release();
    await first;
    await settle();
    assert.equal(w.state.header.data.updateSet.name, 'New');
    assert.match(w.world.storage.get('seen'), /New/);
    assert.equal(w.calls.loads, 2);
});

test('with the header rows off, a switch elsewhere still refreshes the menu of the platform', async () => {
    const w = contextWindow({ rows: false });
    w.world.answer = inSet('Two');
    w.reloadContextNow();
    await settle();
    assert.equal(w.calls.platform, 1);
    assert.equal(w.calls.placed, 0);
});

test('the instance label leaves the tab icon of the page alone', () => {
    assert.doesNotMatch(source, /rel~?=\\?"icon|favicon/i);
});

/* ---------- The icon that opens an update set from its row ---------- */

/** The list rows and their keys, with just enough of a page to click and type in. */
function listParts() {
    const opened = [];
    const make = new Function('state', 'openInNewTab', 'createElement', 'strokeIcon',
        cut('    /** One row of a palette list.', '    /**\n     * @typedef {Object} PaletteRow') + '\nreturn { listRowNode, listKeyDown };');
    const createElement = (tag, attributes = {}, text = '') => ({
        tag, attributes, text, children: [], listeners: {},
        append(...nodes) { this.children.push(...nodes); },
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener(type, listener) { this.listeners[type] = listener; }
    });
    const parts = make({ selectedIndex: 0 }, (url) => opened.push(url), createElement, () => createElement('svg'));
    return { ...parts, opened };
}
const press = (more = {}) => {
    const event = { key: 'Enter', prevented: false, stopped: false, ...more };
    event.preventDefault = () => { event.prevented = true; };
    event.stopPropagation = () => { event.stopped = true; };
    return event;
};
const SET_ROW = { cmd: '', title: 'My "set"', recordUrl: '/sys_update_set.do?sys_id=abc' };
const linkIn = (node) => node.children.find((child) => child.tag === 'a');

test('a row with a record has an icon that opens it in a new tab', () => {
    const link = linkIn(listParts().listRowNode(SET_ROW, 0, () => {}));
    assert.equal(link.attributes.href, SET_ROW.recordUrl);
    assert.equal(link.attributes.target, '_blank');
    assert.equal(link.attributes.rel, 'noopener');
    assert.equal(link.attributes['aria-label'], 'Open "My "set"" in a new tab');
});

test('pressing the icon does not reach the row, which would switch the update set', () => {
    const event = press();
    linkIn(listParts().listRowNode(SET_ROW, 0, () => {})).listeners.mousedown(event);
    assert.ok(event.stopped && event.prevented);
});

test('rows without a record have no icon', () => {
    assert.equal(linkIn(listParts().listRowNode({ cmd: 'dict', title: 'Dictionary' }, 0, () => {})), undefined);
});

test('Ctrl or Cmd + Enter opens the record; Enter alone still runs the row', () => {
    const { listKeyDown, opened } = listParts();
    const ran = [];
    const view = { rows: [SET_ROW], input: { value: 'my' } };
    const options = { onRun: (row, text, { inNewTab }) => ran.push([row.title, text, inNewTab]) };
    listKeyDown(press({ ctrlKey: true }), view, options);
    listKeyDown(press({ metaKey: true }), view, options);
    assert.deepEqual([opened, ran], [[SET_ROW.recordUrl, SET_ROW.recordUrl], []]);
    listKeyDown(press(), view, options);
    listKeyDown(press({ ctrlKey: true }), { ...view, rows: [{ cmd: 'dict', title: 'Dictionary' }] }, options);
    assert.deepEqual([opened.length, ran], [2, [['My "set"', 'my', true], ['Dictionary', 'my', true]]]);
});
