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

test('production is told to commit only a batch that matches, and not who approved it', () => {
    assert.equal(pageApi.incomingVerdict({ matches: true, state: 'loaded' }).level, 'ok');
    assert.match(pageApi.incomingVerdict({ matches: true, state: 'committed' }).text, /is committed/);
    assert.match(pageApi.incomingVerdict({ matches: false, sets: 1, updates: 3, expectedSets: 2, expectedUpdates: 4 }).text, /3 changes in 1 update set, submitted were 4 in 2.*Do not commit/);
    assert.match(pageApi.incomingVerdict({ matches: true, state: 'loaded' }).text, /match the fingerprint in the batch.*on the source instance/);
    assert.doesNotMatch(pageApi.incomingVerdict({ matches: true, state: 'loaded' }).text, /identical|was approved/i);
    assert.match(pageApi.incomingVerdict({ matches: false, sets: 1, updates: 3, expectedSets: 1, expectedUpdates: 3 }).text, /different contents/);
    assert.match(pageApi.incomingVerdict({ problem: 'damaged' }).text, /Cannot be checked: damaged/);
});

test('scripts are taken from the XML of an update, not from deletions or other tables', () => {
    const record = (nodeName, action, fields) => ({ documentElement: {}, querySelector: (selector) => selector === 'parsererror' ? null : ({ nodeName, getAttribute: () => action, children: Object.entries(fields).map(([name, textContent]) => ({ nodeName: name, textContent })) }) });
    const read = (doc) => pageApi.scriptsOfPayload('<xml>', () => doc);
    assert.deepEqual(read(record('sys_script', 'INSERT_OR_UPDATE', { name: 'x', script: 'gs.info(1);' })), [{ table: 'sys_script', kind: 'server', field: 'script', code: 'gs.info(1);', when: '', type: '' }]);
    assert.deepEqual(read(record('sys_script', 'DELETE', { script: 'gs.info(1);' })), []);
    assert.deepEqual(read(record('sys_script', 'INSERT_OR_UPDATE', { script: '  ' })), []);
    assert.deepEqual(read(record('incident', 'INSERT_OR_UPDATE', { script: 'x' })), []);
    assert.deepEqual(read({ documentElement: {}, querySelector: () => null }), []);
});

test('the code check gets what it needs from the XML: the base table, when, type and client', () => {
    const doc = (nodeName, fields) => () => ({ documentElement: {}, querySelector: (selector) => selector === 'parsererror' ? null : ({ nodeName, getAttribute: () => 'INSERT_OR_UPDATE', children: Object.entries(fields).map(([name, textContent]) => ({ nodeName: name, textContent })) }) });
    const read = (table, fields) => pageApi.scriptsOfPayload('<xml>', doc(table, fields));
    assert.equal(read('sys_script', { when: 'before', script: 'x' })[0].when, 'before');
    assert.deepEqual(read('sys_script_client', { type: 'onChange', script: 'x' }).map((s) => [s.kind, s.type]), [['client', 'onChange']]);
    // A client UI action holds client and server code in one field.
    assert.equal(read('sys_ui_action', { client: 'true', script: 'x' })[0].kind, 'mixed');
    assert.equal(read('sys_ui_action', { client: 'false', script: 'x' })[0].kind, 'server');
    for (const name of ['constructor', '__proto__', 'toString']) assert.deepEqual(read(name, { script: 'x' }), [], name);
});

test('a finding level this page does not know comes last, and does not break the list', () => {
    const order = pageApi.sortFindings([{ level: 'new', rule: 'a' }, { level: 'error', rule: 'b' }]).map((f) => f.rule);
    assert.deepEqual(order, ['b', 'a']);
});

test('a move says how many of the chosen changes moved, and names the others', () => {
    const chosen = Array.from({ length: 130 }, (_, i) => ({ sysId: 'id' + i, name: 'u' + i }));
    const ids = (from, to) => chosen.slice(from, to).map((u) => u.sysId);
    const text = (count, movedIds, skipped = []) => pageApi.moveText(chosen.slice(0, count), { movedIds, skipped });
    assert.equal(text(1, ids(0, 1)), '1 of 1 chosen change moved.');
    assert.equal(text(3, ids(0, 1), [{ name: 'u1', reason: 'another application' }]), '1 of 3 chosen changes moved. Not moved: u1 (another application), u2 (not found, or you may not change it).');
    assert.match(text(20, []), /^0 of 20 chosen changes moved\. Not moved: u0 .*u9 \([^)]*\) and 10 more\.$/);
    assert.equal(text(130, ids(0, 100)), '100 of 130 chosen changes moved. Only the first 100 were sent; repeat for the rest.');
});

test('an update that cannot be read is told apart from one without scripts', () => {
    const broken = { documentElement: {}, querySelector: () => ({ nodeName: 'parsererror' }) };
    for (const payload of ['', '  ', null, undefined]) assert.equal(pageApi.scriptsOfPayload(payload, () => assert.fail('nothing to parse')), null);
    for (const doc of [broken, null, { documentElement: null, querySelector: () => null }]) assert.equal(pageApi.scriptsOfPayload('<a', () => doc), null);
});
