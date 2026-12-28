'use strict';
/** Every handler of src/server/modules/rest.js: the right role, the wrong role, bad bodies, commands turned off. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createInstance, newId } = require('./lib/glide');

const ROLES = { user: 'x_iau_app.user', power: 'x_iau_app.power', manager: 'x_iau_app.release_manager', approver: 'x_iau_app.release_approver', auditor: 'x_iau_app.auditor' };
const ID = 'd'.repeat(32);

/**
 * handler: [request, who may (admin always), status for them, command that turns it off].
 * who: 'user' for every user of the app, 'admin' for admins only.
 */
const ROUTES = {
    getConfig: [{}, ['user'], 200],
    getVersion: [{}, ['user'], 200],
    getSysId: [{ path: { sys_id: ID } }, ['user'], 200, 'sysid'],
    getAccess: [{ query: { table: 'incident' } }, [], 200, 'access'],
    postScriptRun: [{ body: { script: 'gs.info(1);', scope: 'global' } }, ['power'], 201, 'script'],
    postUpdateSetRecords: [{ body: { table: 'incident', sys_ids: [ID] } }, [], 200, 'us.add'],
    getReleases: [{}, ['user'], 200, 'releases'],
    getRelease: [{ path: { sys_id: 'release' } }, ['user'], 200, 'releases'],
    postRelease: [{ body: { name: 'New' } }, ['manager'], 200, 'releases'],
    postReleaseAction: [{ path: { sys_id: 'release', action: 'update' }, body: { name: 'Renamed' } }, ['manager'], 200, 'releases'],
    getCandidates: [{ query: { text: 'a' } }, ['power', 'manager'], 200, 'releases'],
    getIncoming: [{}, ['manager', 'approver'], 200, 'releases'],
    getUpdateSets: [{}, [], 200, 'us.manage'],
    postUpdateSetAction: [{ path: { action: 'create' }, body: { name: 'Set' } }, [], 200, 'us.manage'],
    getAudit: [{}, ['auditor'], 200, 'audit.log'],
    postAudit: [{ body: { action: 'list.copy' } }, ['user'], 201]
};

function instance(properties = {}) {
    const app = createInstance({
        properties: { 'x_iau_app.script_runner.enabled': 'true', ...properties },
        tables: {
            incident: [{ sys_id: ID, number: 'INC1' }], change_request: [], sys_db_object: [], sys_script: [], sys_security_acl: [], sys_security_acl_role: [],
            sys_user: ['nobody', 'someone', 'root'].map((name) => ({ sys_id: require('node:crypto').createHash('md5').update(name).digest('hex'), user_name: name, name })), sys_user_has_role: []
        }
    });
    app.as('root', 'admin');
    app.release = app.releases.create({ name: 'January' }).result.sysId;
    app.call = (handler, request = {}) => app.rest(handler, { ...request, path: { ...request.path, ...(request.path?.sys_id === 'release' ? { sys_id: app.release } : {}) } });
    // ServiceNow's rule: only admins read ACLs.
    app.sandbox.GlideRecordSecure.prototype.canRead = function() { return this._table !== 'sys_security_acl' || app.sandbox.gs.hasRole('admin'); };
    return app;
}
const messageOf = (sent) => sent.body?.error?.message;

test('the table covers every handler, and every handler has a route with the ACL', () => {
    const names = instance().rest.names();
    assert.deepEqual(Object.keys(ROUTES).sort(), [...names].sort());
    const fluent = fs.readFileSync(path.join(__dirname, '../src/fluent/server.now.ts'), 'utf8');
    const routes = fluent.slice(fluent.indexOf('routes: [')).split('$id:').slice(1);
    assert.equal(routes.length, names.length);
    for (const name of names) {
        const route = routes.find((r) => r.includes('script: ' + name + ','));
        assert.ok(route, name);
        assert.match(route, /enforceAcl: \[restAcl\]/, name);
        assert.equal(/method: 'POST'/.test(route), name.startsWith('post'), name);
    }
    // The SDK refuses a GET route with a type of its own, so the API sets it for all.
    assert.ok(routes.every((r) => !/consumes|produces/.test(r)));
    assert.match(fluent, /const JSON_ONLY = 'application\/json'\n/);
    assert.match(fluent.slice(0, fluent.indexOf('routes: [')), /consumes: JSON_ONLY,\s+produces: JSON_ONLY,/);
});

for (const [handler, [request, who, status, command]] of Object.entries(ROUTES)) {
    test(handler + ': who may call it', () => {
        const app = instance();
        app.as('nobody');
        const refused = app.call(handler, request);
        assert.equal(refused.status, 403);
        assert.match(messageOf(refused), /x_iau_app\.user role/);
        for (const role of Object.keys(ROLES)) {
            app.as('someone', ROLES.user, ROLES[role]);
            const expected = who.includes('user') || who.includes(role) ? status : 403;
            assert.equal(app.call(handler, request).status, expected, role);
        }
        app.as('root', 'admin');
        assert.equal(app.call(handler, request).status, status, 'admin');
    });

    if (command) {
        test(handler + ': refused when ' + command + ' is turned off', () => {
            const app = instance({ 'x_iau_app.policy.disabled_commands': command.toUpperCase() });
            app.as('root', 'admin');
            const sent = app.call(handler, request);
            assert.equal(sent.status, 403);
            assert.match(messageOf(sent), /turned off/);
        });
    }

    if (handler.startsWith('post')) {
        test(handler + ': bad bodies', () => {
            const app = instance();
            const sets = app.db.sys_update_set.length;
            const malformed = app.call(handler, { ...request, malformed: true });
            assert.equal(malformed.status, 400);
            assert.match(messageOf(malformed), /not valid JSON/);
            const bad = { toString: 1, valueOf: 1 };
            for (const body of [[], [1], 'text', 5, true, { name: bad }, { reason: ['x'] }, { action: bad }, { script: bad }, { updateSets: 'x' }, { updates: [bad] }, { sys_ids: [null] }, { sys_ids: { length: 1 } }]) {
                const sent = app.call(handler, { ...request, body });
                assert.equal(sent.status, 400, JSON.stringify(body));
                assert.ok(messageOf(sent));
            }
            assert.equal(app.db.sys_update_set.length, sets);
            // Somebody without the role learns nothing from the body.
            app.as('nobody');
            assert.equal(app.call(handler, { ...request, malformed: true }).status, 403);
        });
    }
}

test('us.check is a command of its own', () => {
    const id = newId();
    const off = instance({ 'x_iau_app.policy.disabled_commands': 'us.check' });
    off.db.sys_update_set.push({ sys_id: id, name: 'S', state: 'in progress', application: 'global' });
    assert.equal(off.call('getUpdateSets', { query: { check: id } }).status, 403);
    assert.equal(off.call('getUpdateSets').status, 200);
    assert.equal(off.call('getUpdateSets', { query: { updates: id } }).status, 200);
    const on = instance({ 'x_iau_app.policy.disabled_commands': 'us.manage' });
    on.db.sys_update_set.push({ sys_id: id, name: 'S', state: 'in progress', application: 'global' });
    assert.equal(on.call('getUpdateSets', { query: { check: id } }).status, 200);
});

test('every release action reaches its method, and unknown ones do not', () => {
    const app = instance();
    const act = (action, body) => app.call('postReleaseAction', { path: { sys_id: 'release', action }, body });
    for (const action of ['drop', '', 'constructor', '__proto__', 'toString']) assert.equal(act(action).status, 404, action);
    const statuses = { check: 200, add: 400, remove: 404, submit: 409, approve: 409, deploy: 409, reopen: 409 };
    for (const [action, status] of Object.entries(statuses)) assert.equal(act(action).status, status, action);
    assert.equal(act('cancel').status, 400, 'a reason is needed');
    assert.equal(act('cancel', { reason: 'Not needed any more' }).body.state, 'cancelled');
    app.as('low', ROLES.user);
    for (const action of ['update', 'check', 'add', 'remove', 'submit', 'approve', 'deploy', 'reopen', 'cancel']) assert.equal(act(action, {}).status, 403, action);
    assert.equal(app.call('postUpdateSetAction', { path: { action: 'drop' }, body: {} }).status, 403);
    app.as('root', 'admin');
    assert.equal(app.call('postUpdateSetAction', { path: { action: 'drop' }, body: {} }).status, 400);
});

test('bad ids and parameters', () => {
    const app = instance();
    assert.equal(app.call('getSysId', { path: { sys_id: 'x' } }).status, 400);
    assert.equal(app.call('getSysId', { path: {} }).status, 400);
    assert.equal(app.call('getSysId', { path: { sys_id: ID.toUpperCase() }, query: { deep: 'true' } }).body.incomplete, false);
    assert.equal(app.call('getRelease', { path: { sys_id: 'x' } }).status, 404);
    assert.deepEqual(['x', ID].map((batch) => app.call('getIncoming', { query: { batch } }).status), [400, 404]);
    assert.equal(app.call('getAccess').status, 400);
    assert.deepEqual(app.call('getUpdateSets', { query: { updates: 'x' } }).body.updates, []);
    assert.equal(app.call('getAudit', { query: { page: '-5' } }).status, 200);
    assert.equal(app.call('postAudit', { body: { action: 'release.approve' } }).status, 400);
});
