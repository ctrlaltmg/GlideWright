'use strict';
/** The parts of the Releases page that decide what it says, without a browser. */
const test = require('node:test');
const assert = require('node:assert/strict');
const pageApi = require('../src/client/iau_releases.js');

test('counts in words', () => {
    assert.equal(pageApi.countText({ error: 0, warning: 0, info: 0 }), 'No problems found');
    assert.equal(pageApi.countText({ error: 1, warning: 2, info: 3 }), '1 error, 2 warnings, 3 for review');
    assert.equal(pageApi.plural(2, 'entry', 'entries'), '2 entries');
});

test('findings: errors first, the order within a level kept', () => {
    const order = pageApi.sortFindings([{ level: 'info', rule: 'a' }, { level: 'warning', rule: 'b' }, { level: 'error', rule: 'c' }, { level: 'warning', rule: 'd' }]).map((f) => f.rule);
    assert.deepEqual(order, ['c', 'b', 'd', 'a']);
});

test('production is told to commit only an identical batch', () => {
    assert.equal(pageApi.incomingVerdict({ matches: true, state: 'loaded' }).level, 'ok');
    assert.match(pageApi.incomingVerdict({ matches: true, state: 'committed' }).text, /is committed/);
    assert.match(pageApi.incomingVerdict({ matches: false, sets: 1, updates: 3, expectedSets: 2, expectedUpdates: 4 }).text, /3 changes in 1 update set, approved were 4 in 2.*Do not commit/);
    assert.match(pageApi.incomingVerdict({ matches: false, sets: 1, updates: 3, expectedSets: 1, expectedUpdates: 3 }).text, /different contents/);
    assert.match(pageApi.incomingVerdict({ problem: 'damaged' }).text, /Cannot be checked: damaged/);
});

test('scripts are taken from the XML of an update, not from deletions or other tables', () => {
    const record = (nodeName, action, fields) => ({ querySelector: () => ({ nodeName, getAttribute: () => action, children: Object.entries(fields).map(([name, textContent]) => ({ nodeName: name, textContent })) }) });
    const read = (doc) => pageApi.scriptsOfPayload('', () => doc);
    assert.deepEqual(read(record('sys_script', 'INSERT_OR_UPDATE', { name: 'x', script: 'gs.info(1);' })), [{ table: 'sys_script', kind: 'server', field: 'script', code: 'gs.info(1);' }]);
    assert.deepEqual(read(record('sys_script', 'DELETE', { script: 'gs.info(1);' })), []);
    assert.deepEqual(read(record('sys_script', 'INSERT_OR_UPDATE', { script: '  ' })), []);
    assert.deepEqual(read(record('incident', 'INSERT_OR_UPDATE', { script: 'x' })), []);
    assert.deepEqual(read({ querySelector: () => null }), []);
});
