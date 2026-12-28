'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { uninstall, partNames } = require('../tools/installer/uninstall');

const NAME_KEYS = ['loader', 'helper', 'portalInclude', 'portalLinks'];

/**
 * A fake instance: leftovers per scope, the installed copies, and the records it refuses to
 * delete. Deleting really removes the records, so what is left is read back like on an instance.
 */
function fakes({ records = {}, apps = [], foreign = [], vendorPrefix = '', keeps = [], answer = false, remembered = null } = {}) {
    const calls = { globalParts: [], removeGlobalParts: [] };
    const lines = [];
    const gone = new Set();
    const instance = {
        globalParts(input) {
            calls.globalParts.push(input);
            const own = records[input.scope] || {};
            return { instanceName: 'dev1', vendorPrefix, apps, foreign, ...Object.fromEntries(NAME_KEYS.map((key) => [key, (own[key] || []).filter((id) => !gone.has(id)).map((id) => ({ sysId: id, name: id }))])) };
        },
        removeGlobalParts(input) {
            calls.removeGlobalParts.push(input);
            const removed = {};
            for (const key of NAME_KEYS) {
                const ids = input[key].filter((id) => !keeps.includes(id));
                ids.forEach((id) => gone.add(id));
                removed[key] = ids.length;
            }
            return { removed };
        }
    };
    const ui = { say: (text) => lines.push(text), ask: async () => answer };
    const state = { forInstance: () => remembered };
    return { instance, ui, state, calls, lines };
}

const PARTS = { loader: ['l1'], helper: ['h1'], portalInclude: ['p1'], portalLinks: ['m1', 'm2'] };
const some = (more) => fakes({ records: { x_iau_app: PARTS }, apps: [{ scope: 'x_iau_app', version: '0.1.0' }], ...more });

test('names follow the scope like setup', () => {
    assert.deepEqual(partNames('x_iau_app'), { scope: 'x_iau_app', loader: 'iau_loader', helper: 'x_iau_app_UpdateSets' });
    assert.deepEqual(partNames('x_acme_iau'), { scope: 'x_acme_iau', loader: 'x_acme_iau_loader', helper: 'x_acme_iau_UpdateSets' });
});

test('a dry run only reads', async () => {
    const f = some();
    const result = await uninstall(f, { dryRun: true });
    assert.equal(result.ok, true);
    assert.equal(f.calls.removeGlobalParts.length, 0);
    assert.ok(f.lines.some((line) => /Dry run/.test(line)));
});

test('nothing is deleted when the answer is no (the default)', async () => {
    const f = some({ answer: false });
    const result = await uninstall(f, {});
    assert.equal(result.ok, false);
    assert.equal(f.calls.removeGlobalParts.length, 0);
});

test('yes deletes exactly the records found, and says how to delete the app', async () => {
    const f = some({ answer: true });
    const result = await uninstall(f, {});
    assert.equal(result.ok, true);
    assert.deepEqual(f.calls.removeGlobalParts[0], { loader: ['l1'], helper: ['h1'], portalInclude: ['p1'], portalLinks: ['m1', 'm2'] });
    assert.deepEqual(result.removed, { loader: 1, helper: 1, portalInclude: 1, portalLinks: 2 });
    assert.ok(f.lines.some((line) => /My Company Applications/.test(line)));
});

const LEFT = { loader: ['l9'] };
const app = (scope) => ({ scope, version: '1.0.0' });

test('the scope is the one given, else the installed app, the vendor prefix, the remembered one, the default', async () => {
    const all = { x_given_iau: LEFT, x_acme_iau: LEFT, x_old_iau: LEFT, x_iau_app: LEFT };
    const only = (...scopes) => Object.fromEntries(scopes.map((scope) => [scope, LEFT]));
    const cases = [
        ['given', { records: all, apps: [app('x_acme_iau'), app('x_old_iau')], vendorPrefix: 'acme' }, { scope: 'x_given_iau' }, 'x_given_iau'],
        ['installed app', { records: all, apps: [app('x_old_iau')], vendorPrefix: 'acme' }, {}, 'x_old_iau'],
        ['vendor prefix', { records: only('x_acme_iau'), vendorPrefix: 'acme', remembered: { scope: 'x_old_iau' } }, {}, 'x_acme_iau'],
        ['remembered', { records: only('x_old_iau'), vendorPrefix: 'acme', remembered: { scope: 'x_old_iau' } }, {}, 'x_old_iau'],
        ['default', { records: only('x_iau_app'), vendorPrefix: 'acme' }, {}, 'x_iau_app'],
        ['nothing left, prefix', { vendorPrefix: 'acme' }, {}, 'x_acme_iau'],
        ['a damaged memory is ignored', { records: only('x_acme_iau'), vendorPrefix: 'acme', remembered: { scope: 'x"^OR' } }, {}, 'x_acme_iau']
    ];
    for (const [name, given, options, expected] of cases) {
        const f = fakes(given);
        const result = await uninstall(f, { ...options, yes: true });
        assert.equal(result.ok, true, name);
        assert.ok(f.lines.some((line) => line.includes('(scope ' + expected + ')')), name + ': ' + f.lines[0]);
        assert.ok(f.calls.removeGlobalParts.length <= 1, name);
    }
});

test('several matching scopes stop and ask for --scope', async () => {
    const cases = [
        { records: { x_acme_iau: LEFT }, apps: [app('x_acme_iau'), app('x_old_iau')], vendorPrefix: 'acme' },
        { records: { x_acme_iau: LEFT, x_old_iau: LEFT }, vendorPrefix: 'acme', remembered: { scope: 'x_old_iau' } }
    ];
    for (const given of cases) {
        const f = fakes(given);
        const result = await uninstall(f, { yes: true });
        assert.equal(result.ok, false);
        assert.equal(f.calls.removeGlobalParts.length, 0);
        assert.match(f.lines.join('\n'), /x_acme_iau, x_old_iau[\s\S]*--scope x_acme_iau/);
    }
});

test('a scope that is not a scope name never reaches the instance', async () => {
    for (const scope of ['', 'global', 'x_acme', 'x_acme_iau^ORnameISNOTEMPTY', 'x_acme_iau"', 'X_ACME_IAU', 'x_averyveryverylong_iau']) {
        const f = some();
        await assert.rejects(uninstall(f, { scope, yes: true }), /not a valid scope|at most/, scope);
        assert.equal(f.calls.globalParts.length, 0, scope);
    }
});

test('a record that stays makes the uninstall fail and is named', async () => {
    for (const kept of ['l1', 'h1', 'p1', 'm2']) {
        const f = some({ keeps: [kept] });
        const result = await uninstall(f, { yes: true });
        assert.equal(result.ok, false, kept);
        assert.match(f.lines.join('\n'), /1 of 5 records could not be deleted[\s\S]*Still there/, kept);
    }
});

test('a theme link that outlives its include still counts as left', async () => {
    const f = some({ keeps: ['m1'] });
    const read = f.instance.globalParts;
    f.instance.globalParts = (input) => { const found = read(input); return found.portalInclude.length ? found : { ...found, portalLinks: [] }; };
    assert.equal((await uninstall(f, { yes: true })).ok, false);
});

test('an application that only shares the name is not removed, and does not decide the scope', async () => {
    for (const scope of ['global', 'x_acme_a_long_scope_name', 'sn_something', 'X_ACME_IAU', '']) {
        const f = fakes({ records: { x_acme_iau: LEFT, [scope]: PARTS }, apps: [app(scope)], vendorPrefix: 'acme' });
        const result = await uninstall(f, { yes: true });
        assert.deepEqual(f.calls.removeGlobalParts.map((input) => input.loader), [['l9']], scope);
        assert.equal(result.ok, true);
        const text = f.lines.join('\n');
        assert.ok(text.includes('Left alone: the application with the scope ' + scope), text);
        assert.ok(!text.includes('My Company Applications'), 'no instructions to delete it');
        const both = fakes({ records: { x_acme_iau: LEFT }, apps: [app(scope), app('x_acme_iau')] });
        assert.equal((await uninstall(both, { yes: true })).ok, true, 'one real app is no choice between two');
    }
});

test('a script with our name but not our code is left and named', async () => {
    const f = fakes({ foreign: ['Global UI Script x_acme_iau_loader'], vendorPrefix: 'acme' });
    const result = await uninstall(f, { yes: true });
    assert.equal(f.calls.removeGlobalParts.length, 0);
    assert.equal(result.ok, true, 'nothing of ours is left');
    assert.match(f.lines.join('\n'), /Left alone: Global UI Script x_acme_iau_loader/);
});
