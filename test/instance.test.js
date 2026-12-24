'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const acorn = require('acorn');
const { readResult, SCRIPTS, MARKER } = require('../tools/installer/instance');

test('results are read from plain output and from a JSON envelope', () => {
    assert.deepEqual(readResult('*** Script: ' + MARKER + '{"a":1}\n'), { a: 1 });
    assert.deepEqual(readResult(JSON.stringify({ status: 'ok', output: ['x', MARKER + '{"b":[2]}'] })), { b: [2] });
    assert.equal(readResult('nothing here'), null);
});

const SAMPLES = {
    probe: { appName: 'Instance Administrator Utilities', scopes: ['x_iau_app', 'x_acme_iau'] },
    installLoader: { name: 'iau_loader', script: 'var a = "</script>"; // ' + "'quotes'", description: 'd', helper: { name: 'x_iau_app_UpdateSets', script: 'var x = 1;', description: 'h' } },
    loadInPortals: { loader: 'iau_loader' },
    globalParts: { scope: 'x_acme_iau', loader: 'x_acme_iau_loader', helper: 'x_acme_iau_UpdateSets' },
    removeGlobalParts: { loader: ['a'], helper: ['b'], portalInclude: [], portalLinks: ['c', 'd'] },
    verify: { scope: 'x_acme_iau', version: '0.0.2', loader: 'x_acme_iau_loader', helper: 'x_acme_iau_UpdateSets', suite: 'Instance Administrator Utilities', tests: 21, scripts: ['x_acme_iau.iau_command_palette'] }
};

for (const [name, input] of Object.entries(SAMPLES)) {
    test('the ' + name + ' script is valid ES5 for the instance', () => {
        const script = SCRIPTS[name](input);
        assert.doesNotThrow(() => acorn.parse(script, { ecmaVersion: 5 }));
        assert.ok(script.includes(MARKER));
    });
}

test('every script has a sample here', () => {
    assert.deepEqual(Object.keys(SCRIPTS).sort(), Object.keys(SAMPLES).sort());
});
