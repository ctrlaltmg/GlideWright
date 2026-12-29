'use strict';
/** The policy and the audit entries (src/server/IAUGovernance.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInstance } = require('./lib/glide');

const policyOf = (properties) => createInstance({ properties }).governance.getPolicy();

test('a strict rule stays on however its value is written', () => {
    for (const value of ['true', 'TRUE', ' True ', '1', 'yes', 'on']) {
        const policy = policyOf({ 'x_iau_app.policy.regulated': value });
        assert.ok(policy.regulated && policy.separationOfDuties && policy.requireChange && policy.requireReason, value);
        assert.equal(policyOf({ 'x_iau_app.release.require_change': value }).requireChange, true, value);
    }
    for (const value of ['false', 'False', '', ' ']) assert.equal(policyOf({ 'x_iau_app.policy.regulated': value }).regulated, false, value);
});

test('separation of duties is off only for the value false', () => {
    for (const value of ['true', 'True', '', '0', 'no', 'fals']) assert.equal(policyOf({ 'x_iau_app.release.separation_of_duties': value }).separationOfDuties, true, value);
    for (const value of ['false', ' FALSE ']) assert.equal(policyOf({ 'x_iau_app.release.separation_of_duties': value }).separationOfDuties, false, value);
    assert.equal(policyOf({}).separationOfDuties, true);
});

test('local sets are allowed only for the value true, and never in regulated mode', () => {
    assert.equal(policyOf({ 'x_iau_app.release.allow_local_sets': 'True' }).allowLocalSets, true);
    assert.equal(policyOf({ 'x_iau_app.release.allow_local_sets': 'yes' }).allowLocalSets, false);
    assert.equal(policyOf({ 'x_iau_app.release.allow_local_sets': 'true', 'x_iau_app.policy.regulated': 'true' }).allowLocalSets, false);
});

test('commands turned off: names are cleaned, and compared without regard to case', () => {
    const app = createInstance({ properties: { 'x_iau_app.policy.disabled_commands': ' BR, us.add ,,bad name,us.add' } });
    assert.deepEqual(app.governance.getPolicy().disabledCommands, ['br', 'us.add']);
    assert.equal(app.governance.isAllowed('US.ADD'), false);
    assert.equal(app.governance.isAllowed('inc'), true);
});

test('an audit entry names the real person only while somebody impersonates', () => {
    const app = createInstance();
    app.governance.record('a.one');
    app.impersonate('ann', 'x_iau_app.user');
    app.governance.record('a.two');
    delete app.sandbox.gs.getSession;
    app.governance.record('a.three');
    app.as('olga', 'x_iau_app.auditor');
    assert.deepEqual(app.governance.entries().result.entries.map((e) => [e.action, e.user, e.realUser]), [['a.three', 'ann', 'unknown'], ['a.two', 'ann', 'admin'], ['a.one', 'admin', '']]);
});

test('a browser event with objects instead of text is refused or emptied, never an error', () => {
    const app = createInstance();
    const bad = { toString: 1, valueOf: 1 };
    assert.equal(app.governance.recordClientEvent({ action: bad }).status, 400);
    assert.equal(app.governance.recordClientEvent({ action: 'list.copy', table: bad, id: bad, label: bad, details: bad }).status, 201);
    assert.equal(app.governance.recordClientEvent(null).status, 400);
});
