'use strict';
/** IAUService (src/server/IAUService.js) on the in-memory instance of lib/glide.js. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInstance, newId } = require('./lib/glide');

const USER = 'x_iau_app.user', POWER = 'x_iau_app.power';
const RUNNER = { 'x_iau_app.script_runner.enabled': 'true' };

test('configuration: broken properties give the defaults and a message', () => {
    const app = createInstance({ properties: { 'x_iau_app.shared_commands': '{', 'x_iau_app.lint_rules': '[1]', 'glide.buildtag': 'glide-test' } });
    const config = app.service.getConfig();
    assert.match(config.sharedCommandErrors[0], /not valid JSON/);
    assert.deepEqual([config.lintRules, config.platformBuild, config.scriptRunnerEnabled, config.updateSetHelper], [{}, 'glide-test', false, true]);
    app.properties['x_iau_app.lint_rules'] = '{"rules":{"a":"off"},"style":[]}';
    assert.deepEqual(app.service.getLintRules(), { rules: { a: 'off' }, style: {} });
    app.properties['x_iau_app.lint_rules'] = '{';
    assert.deepEqual(app.service.getLintRules(), {});
    assert.equal(createInstance({ helper: false }).service.hasUpdateSetHelper(), false);
});

test('the cache key follows the script', () => {
    const app = createInstance({ tables: { sys_ui_script: [{ sys_id: newId(), name: 'x_iau_app.iau_command_palette', script: 'a' }] } });
    const first = app.service.getCacheKey();
    app.db.sys_ui_script[0].script = 'b';
    assert.notEqual(app.service.getCacheKey(), first);
    assert.equal(app.service.getCacheKey('nope'), app.sandbox.IAUService.VERSION);
});

test('config: whether the session impersonates, null when ServiceNow does not say', () => {
    const app = createInstance();
    app.as('dev', USER);
    assert.equal(app.service.getConfig().impersonating, false);
    app.impersonate('bob', USER);
    assert.equal(app.service.getConfig().impersonating, true);
    for (const getSession of [() => { throw new Error('not allowed'); }, () => ({}), () => ({ isImpersonating: () => undefined })]) {
        app.sandbox.gs.getSession = getSession;
        assert.equal(app.service.getConfig().impersonating, null);
    }
});

test('team commands: only addresses that stay on this instance', () => {
    const service = createInstance().service;
    const errorsOf = (url) => service.validateCommands([{ cmd: 'x', url }]).errors.length;
    for (const url of ['/incident_list.do', '/', '/now/sow/home?a=//b#//c', '/a/../b', '/a//b', '/$pa.do', '/a/%2e%2e/b', '/a/.']) assert.equal(errorsOf(url), 0, url);
    for (const url of ['//evil.example', '/\\evil.example', '/a\\b', '/\t/evil.example', '/a\nb', '/.//evil.example', '/..//evil.example', '/a/..//evil.example', '/%2e//evil.example', '/%2E%2e//evil.example', 'https://evil.example', 'javascript:alert(1)', 'a']) {
        assert.equal(errorsOf(url), 1, JSON.stringify(url));
    }
    // The palette passes the URL on without its first "/": the rest may not be an address of its own.
    for (const url of ['/https://evil.example/x', '/javascript:alert(1)', '/JavaScript:alert(1)', '/data:text/html,x', '/ //evil.example', '/\u00a0//evil.example', '/./https://evil.example', '/a/../javascript:alert(1)']) assert.equal(errorsOf(url), 1, JSON.stringify(url));
    for (const url of ['/incident.do?sysparm_query=a:b', '/now/x:y', '/a b.do']) assert.equal(errorsOf(url), 0, url);
    // The same answers as a browser's URL parser gives.
    for (const url of ['/.//x', '/a/..//x', '/a/./b', '/a/b/../..//x', '/a/../b', '/../a', '/a//..//x']) {
        assert.equal(errorsOf(url) === 1, new URL(url, 'https://i.example').pathname.startsWith('//'), url);
    }
});

test('team commands: every field is checked', () => {
    const service = createInstance().service;
    const result = service.validateCommands([null, { cmd: ['x'], table: 'incident' }, { cmd: 5, table: 'incident' }, { cmd: 'a b', table: 'incident' }, { cmd: 'x' }, { cmd: 'x', url: '/a', table: 'b' }, { cmd: 'x', table: 'a-b' }, { cmd: 'x', table: 'a', query: 5 }, { cmd: 'OK', table: 'incident', isNew: true, hint: 'h' }]);
    assert.equal(result.errors.length, 8);
    assert.deepEqual(result.valid, [{ cmd: 'ok', title: 'OK', table: 'incident', isNew: true, hint: 'h' }]);
    assert.match(service.validateCommands({}).errors[0], /array/);
});

/** An instance whose base tables are the given names; the record is in the last one. */
function scannable(names, id) {
    const tables = { sys_db_object: names.map((name) => ({ sys_id: newId(), name, label: name + ' label' })) };
    for (const name of names) tables[name] = [];
    tables[names.at(-1)] = [{ sys_id: id, name: 'Found' }];
    return createInstance({ tables });
}

test('sys_id search: application files, common tables, then every base table', () => {
    const id = newId();
    const app = scannable(['a_table', 'z_table'], id);
    assert.deepEqual(app.service.findSysId(id, false).matches, []);
    const deep = app.service.findSysId(id, true);
    assert.deepEqual([deep.matches[0].table, deep.matches[0].display, deep.matches[0].tableLabel, deep.incomplete], ['z_table', 'Found', 'z_table label', false]);
    app.db.sys_metadata.push({ sys_id: id, name: 'File', sys_class_name: 'sys_script' });
    assert.deepEqual([app.service.findSysId(id, true).matches[0].table, app.service.findSysId(id, true).searchedTables], ['sys_script', 1]);
    assert.deepEqual(app.service.findSysId('nope', true), { matches: [], searchedTables: 0, incomplete: false });
});

test('sys_id search: the deep scan leaves out tables closed to other applications', () => {
    const id = newId();
    for (const closed of [{ read_access: '0' }, { caller_access: '2' }, { access: 'package_private' }]) {
        const app = scannable(['a_table', 'closed_table'], id);
        const table = app.db.sys_db_object.find((row) => row.name === 'closed_table');
        const open = app.service.findSysId(id, true);
        Object.assign(table, closed);
        const result = app.service.findSysId(id, true);
        assert.deepEqual([open.matches.length, result.matches.length, open.searchedTables - result.searchedTables], [1, 0, 1], JSON.stringify(closed));
        Object.assign(table, { read_access: '1', caller_access: '1', access: 'public' });
        assert.equal(app.service.findSysId(id, true).matches.length, 1);
    }
});

test('sys_id search: a table that answers with any record is not a match', () => {
    const id = newId();
    const app = scannable(['odd_scores', 'z_table'], id);
    app.db.odd_scores.push({ sys_id: '1', name: 'Any' });
    const { GlideRecordSecure } = app.sandbox;
    const get = GlideRecordSecure.prototype.get;
    GlideRecordSecure.prototype.get = function (value) { return this._table === 'odd_scores' ? get.call(this, '1') : get.call(this, value); };
    const { matches } = app.service.findSysId(id, true);
    GlideRecordSecure.prototype.get = get;
    assert.deepEqual(matches.map((match) => match.table), ['z_table']);
});

test('the app does not make ServiceNow record a privilege for each table it reads', () => {
    assert.equal(require('../now.config.json').accessControls.runtimeAccessTracking, 'none');
});

test('sys_id search: the deep scan skips views and index tables, and says when it stopped early', () => {
    const id = newId();
    const app = scannable(['sys_rollback_x', 'ts_word', 'v_view', 'a_table', 'v_last'], id);
    const all = app.service.findSysId(id, true);
    assert.deepEqual([all.matches.length, all.incomplete], [0, false]);
    app.sandbox.IAUService.LIMITS.scanMs = -1;
    assert.equal(app.service.findSysId(id, true).incomplete, true);
    app.sandbox.IAUService.LIMITS.scanMs = 10000;
    app.sandbox.IAUService.LIMITS.scanTables = 2;
    assert.equal(app.service.findSysId(id, true).incomplete, true);
});

test('sys_id search: nothing from a table the caller may not read', () => {
    const id = newId();
    const app = createInstance({ tables: { task: [{ sys_id: id, number: 'T1' }] }, unreadable: ['task'] });
    assert.deepEqual(app.service.findSysId(id, false).matches, []);
});

test('script runner: refusals', () => {
    const app = createInstance({ properties: { ...RUNNER } });
    app.as('low', USER);
    assert.equal(app.service.logScriptRun('x', 'global').status, 403);
    app.as('dev', USER, POWER);
    for (const [script, scope] of [['', 'global'], [{}, 'global'], ['x'.repeat(60001), 'global'], ['x', 'x_nope'], ['x', { a: 1 }], ['x', 'a^b'], ['x', 'javascript:gs.log(1)']]) assert.equal(app.service.logScriptRun(script, scope).status, 400);
    assert.equal(app.db.syslog_app_scope.length, 0);
    app.properties['x_iau_app.policy.regulated'] = 'true';
    assert.equal(app.service.logScriptRun('x', 'global').status, 403);
});

/** The script as the log holds it. */
const fromLog = (rows) => rows.map((r) => r.message.replace(/^.*\n/, '').replace(/\n\.\.\. \(\d+ more characters\)$/, '')).join('');

test('script runner: the whole script is in the log before it runs, whatever it holds', () => {
    const odd = '"\\\'\n\t{0}%s<&>\u00e9\u20ac';
    for (const script of ['x', '//' + 'x'.repeat(19000) + '\nEVIL()', odd.repeat(4000).slice(0, 59999) + ';', '\ud83d\ude00'.repeat(30000), 'a' + '\ud83d\ude00'.repeat(20000), '\n'.repeat(9000) + 'x']) {
        const app = createInstance({ properties: { ...RUNNER }, tables: { sys_scope: [{ sys_id: 'c'.repeat(32), scope: 'x_acme' }] } });
        app.as('dev'.repeat(13), USER, POWER);
        assert.deepEqual(app.service.logScriptRun(script, 'x_acme'), { ok: true, status: 201, scopeSysId: 'c'.repeat(32) });
        const parts = app.db.syslog_app_scope.filter((r) => r.message.startsWith('[Instance Admin Utilities] Script run by devdev'));
        assert.equal(fromLog(parts), script);
        assert.ok(parts.length <= 17, String(parts.length));
        for (const part of parts) {
            assert.ok(part.message.length <= 3900 && part.message.isWellFormed());
            assert.match(part.message, / in scope x_acme: \(run [0-9a-f]{32}, part \d+ of \d+\)\n/);
        }
    }
});

test('script runner: a script that the log changed or cut does not run', () => {
    for (const damage of [(m) => m.slice(0, -1), (m) => m.replace(/'/g, '')]) {
        const app = createInstance({ properties: { ...RUNNER }, onUpdate: (table, row) => { if (table === 'syslog_app_scope' && row.level === '1') row.message = damage(row.message); } });
        app.as('dev', USER, POWER);
        assert.equal(app.service.logScriptRun("gs.info('x');", 'global').status, 500);
    }
});

test('script runner: a script that is not completely in the log does not run', () => {
    let written = 0;
    const app = createInstance({ properties: { ...RUNNER }, onUpdate: (table, row) => !(table === 'syslog_app_scope' && row.level === '1' && ++written === 2) });
    app.as('dev', USER, POWER);
    assert.equal(app.service.logScriptRun('x'.repeat(20000), 'global').status, 500);
});

test('the script runner waits for log entries that appear late', () => {
    const app = createInstance({ properties: { ...RUNNER }, lateLog: 3 });
    assert.equal(app.service.logScriptRun('x'.repeat(20000), 'global').status, 201);
});

test('adding to an update set: input, role, helper and audit', () => {
    const id = newId();
    const app = createInstance({ tables: { incident: [{ sys_id: id, number: 'INC1' }] } });
    for (const [table, ids] of [['', [id]], [{}, [id]], ['incident', []], ['incident', 'x'], ['incident', ['x']], ['incident', [{ toString: 1 }]], ['incident', Array(101).fill(id)]]) assert.equal(app.service.addToUpdateSet(table, ids).status, 400);
    app.as('dev', USER, POWER);
    assert.equal(app.service.addToUpdateSet('incident', [id]).status, 403);
    app.as('root', 'admin');
    assert.equal(createInstance({ helper: false }).service.addToUpdateSet('incident', [id]).status, 501);
    assert.equal(createInstance({ onUpdate: () => false }).service.addToUpdateSet('incident', [id]).status, 500);
});

/** An instance with one ACL on incident and a user with a role. */
function withAcls(extra = {}, count = 1) {
    const operation = newId(), type = newId();
    return createInstance({
        ...extra,
        tables: {
            incident: [{ sys_id: 'd'.repeat(32), number: 'INC1', state: '1' }], sys_script: [], sys_user_role: [], sys_security_acl_role: [], sys_user_has_role: [],
            sys_user: [{ sys_id: 'a'.repeat(32), user_name: 'admin', name: 'Admin' }],
            sys_security_operation: [{ sys_id: operation, name: 'read' }], sys_security_type: [{ sys_id: type, name: 'record' }],
            sys_security_acl: Array.from({ length: count }, (_, i) => ({ sys_id: newId(), name: 'incident', operation, type, active: '1', description: 'ACL ' + i }))
        }
    });
}

test('access check: without access to ACLs, nothing is said about tables and fields', () => {
    const app = withAcls({ unreadable: ['sys_security_acl'] });
    const answers = [['incident', ''], ['nope', ''], ['incident', 'state'], ['incident', 'nope']].map(([table, field]) => app.service.checkAccess({ table, field }));
    assert.deepEqual(answers.map((a) => a.status), [403, 403, 403, 403]);
    assert.equal(new Set(answers.map((a) => a.message)).size, 1);
});

test('access check: input', () => {
    const app = withAcls();
    const status = (input) => app.service.checkAccess(input).status;
    assert.deepEqual([{}, { table: 'incident', operation: 'x' }, { table: 'incident', sysId: 'x' }, { table: 'incident', field: 'a^b' }].map(status), [400, 400, 400, 400]);
    assert.deepEqual([{ table: 'nope' }, { table: 'incident', field: 'nope' }, { table: 'incident', user: 'nobody' }].map(status), [404, 404, 404]);
});

test('access check: says what it did not look at', () => {
    const few = withAcls().service.checkAccess({ table: 'incident' }).result;
    assert.deepEqual([few.record.verdict, few.aclsCut, few.notes.length], ['granted', false, 1]);
    assert.match(few.notes[0], /query_match and query_range/);
    const many = withAcls({}, 201).service.checkAccess({ table: 'incident' }).result;
    assert.deepEqual([many.acls.length, many.aclsCut], [200, true]);
    assert.match(many.notes[0], /More than 200/);
    assert.equal(withAcls({}, 200).service.checkAccess({ table: 'incident' }).result.aclsCut, false);
});
