'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { uninstall, partNames } = require('../tools/installer/uninstall');

function fakes({ parts, answer = false, remembered = null }) {
    const calls = { globalParts: [], removeGlobalParts: [] };
    const lines = [];
    const instance = {
        globalParts(input) { calls.globalParts.push(input); return { instanceName: 'dev1', ...parts(input) }; },
        removeGlobalParts(input) { calls.removeGlobalParts.push(input); return { removed: { portalLinks: input.portalLinks.length, portalInclude: input.portalInclude.length, helper: input.helper.length, loader: input.loader.length } }; }
    };
    const ui = { say: (text) => lines.push(text), ask: async () => answer };
    const state = { forInstance: () => remembered };
    return { instance, ui, state, calls, lines };
}

const someParts = () => ({
    app: { sysId: 'app1', version: '0.1.0' },
    loader: [{ sysId: 'l1', name: 'iau_loader' }],
    helper: [{ sysId: 'h1', name: 'x_iau_app_UpdateSets' }],
    portalInclude: [{ sysId: 'p1', name: 'iau_loader' }],
    portalLinks: [{ sysId: 'm1', name: 'a' }, { sysId: 'm2', name: 'b' }]
});

test('names follow the scope like setup', () => {
    assert.deepEqual(partNames('x_iau_app'), { scope: 'x_iau_app', loader: 'iau_loader', helper: 'x_iau_app_UpdateSets' });
    assert.deepEqual(partNames('x_acme_iau'), { scope: 'x_acme_iau', loader: 'x_acme_iau_loader', helper: 'x_acme_iau_UpdateSets' });
});

test('a dry run only reads', async () => {
    const f = fakes({ parts: someParts });
    const result = await uninstall(f, { dryRun: true });
    assert.equal(result.ok, true);
    assert.equal(f.calls.removeGlobalParts.length, 0);
    assert.ok(f.lines.some((line) => /Dry run/.test(line)));
});

test('nothing is deleted when the answer is no (the default)', async () => {
    const f = fakes({ parts: someParts, answer: false });
    const result = await uninstall(f, {});
    assert.equal(result.ok, false);
    assert.equal(f.calls.removeGlobalParts.length, 0);
});

test('yes deletes exactly the records found, and says how to delete the app', async () => {
    const f = fakes({ parts: someParts, answer: true });
    const result = await uninstall(f, {});
    assert.equal(result.ok, true);
    assert.deepEqual(f.calls.removeGlobalParts[0], { loader: ['l1'], helper: ['h1'], portalInclude: ['p1'], portalLinks: ['m1', 'm2'] });
    assert.deepEqual(result.removed, { portalLinks: 2, portalInclude: 1, helper: 1, loader: 1 });
    assert.ok(f.lines.some((line) => /My Company Applications/.test(line)));
});

test('the scope remembered for the instance is used when none is given', async () => {
    const f = fakes({ parts: () => ({ app: null, loader: [], helper: [], portalInclude: [], portalLinks: [] }), remembered: { scope: 'x_acme_iau' } });
    await uninstall(f, { dryRun: true });
    assert.equal(f.calls.globalParts.length, 2);
    assert.equal(f.calls.globalParts[1].loader, 'x_acme_iau_loader');
});
