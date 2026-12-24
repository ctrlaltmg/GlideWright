'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chooseScope, testPlan, compareVersions, APP_NAME } = require('../tools/installer/plan');

const probe = (more = {}) => ({ instanceName: 'acme', vendorPrefix: 'acme', admin: true, user: 'admin', apps: [], atfEnabled: true, cicd: true, ...more });
const app = (scope, version = '0.0.1', name = APP_NAME) => ({ scope, version, name, sysId: 'x' });
const choose = (p, more = {}) => chooseScope({ probe: p, version: '0.0.2', ...more });

test('the scope is always the instance vendor prefix', () => {
    const plan = choose(probe());
    assert.equal(plan.scope, 'x_acme_iau');
    assert.equal(plan.action, 'install');
    assert.deepEqual(plan.problems, []);
    assert.equal(choose(probe({ vendorPrefix: 'ACME ' })).scope, 'x_acme_iau');
});

test('an install under the prefix is upgraded', () => {
    const plan = choose(probe({ apps: [app('x_acme_iau')] }));
    assert.equal(plan.action, 'upgrade');
    assert.equal(plan.existing.version, '0.0.1');
    assert.deepEqual(plan.warnings, []);
});

test('a copy under another prefix is left alone and reported', () => {
    const plan = choose(probe({ apps: [app('x_iau_app')] }));
    assert.equal(plan.scope, 'x_acme_iau');
    assert.equal(plan.action, 'install');
    assert.match(plan.warnings.join(), /x_iau_app \(0\.0\.1\)[\s\S]*cannot upgrade it/);
});

test('the same version again is a reinstall', () => {
    assert.equal(choose(probe({ apps: [app('x_acme_iau', '0.0.2')] })).action, 'reinstall');
});

test('a newer version on the instance stops the install unless forced', () => {
    const p = probe({ apps: [app('x_acme_iau', '0.1.0')] });
    assert.match(choose(p).problems.join(), /newer version/);
    assert.deepEqual(choose(p, { force: true }).problems, []);
});

test('a scope that belongs to another app is a conflict', () => {
    assert.match(choose(probe({ apps: [app('x_acme_iau', '1.0.0', 'Acme Tools')] })).problems.join(), /another application/);
});

test('--scope may only change the name after the prefix', () => {
    assert.equal(choose(probe(), { requested: 'x_acme_admin' }).scope, 'x_acme_admin');
    assert.deepEqual(choose(probe(), { requested: 'x_acme_admin' }).problems, []);
    assert.match(choose(probe(), { requested: 'x_other_iau' }).problems.join(), /must start with the vendor prefix of this instance: x_acme_/);
    assert.match(choose(probe(), { requested: 'x_acme_Bad' }).problems.join(), /not a valid scope/);
});

test('without a vendor prefix there is no scope', () => {
    assert.match(choose(probe({ vendorPrefix: '' })).problems.join(), /no vendor prefix/);
});

test('a prefix too long for x_<prefix>_iau asks for a shorter name', () => {
    assert.match(choose(probe({ vendorPrefix: 'averylongprefix' })).problems.join(), /longer than 18[\s\S]*--scope x_averylongprefix_a/);
});

test('admin is required', () => {
    assert.match(choose(probe({ admin: false, user: 'abel.tuter' })).problems.join(), /admin role/);
});

test('the tests run only with ATF on and the CI/CD API installed', () => {
    assert.equal(testPlan(probe()).run, true);
    assert.match(testPlan(probe({ atfEnabled: false })).reason, /ATF is turned off/);
    assert.match(testPlan(probe({ cicd: false })).reason, /CI\/CD REST API/);
});

test('versions compare by number', () => {
    assert.equal(compareVersions('0.0.10', '0.0.9'), 1);
    assert.equal(compareVersions('0.0.2', '0.0.2'), 0);
    assert.equal(compareVersions('', '0.0.1'), -1);
});
