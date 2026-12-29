'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const acorn = require('acorn');
const vm = require('node:vm');
const { createInstance, browserCommand, readResult, SCRIPTS, MARKER } = require('../tools/installer/instance');

test('results are read from plain output and from a JSON envelope', () => {
    assert.deepEqual(readResult('*** Script: ' + MARKER + '{"a":1}\n'), { a: 1 });
    assert.deepEqual(readResult(JSON.stringify({ status: 'ok', output: ['x', MARKER + '{"b":[2]}'] })), { b: [2] });
    assert.equal(readResult('nothing here'), null);
});

const SAMPLES = {
    probe: { appName: 'Instance Administrator Utilities', scopes: ['x_iau_app', 'x_acme_iau'] },
    installLoader: { name: 'iau_loader', script: 'var a = "</script>"; // ' + "'quotes'", description: 'd', helper: { name: 'x_iau_app_UpdateSets', script: 'var x = 1;', description: 'h' } },
    loadInPortals: { loader: 'iau_loader' },
    globalParts: { appName: 'Instance Administrator Utilities', scope: 'x_acme_iau', loader: 'x_acme_iau_loader', helper: 'x_acme_iau_UpdateSets' },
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

test('the suite is given more time than the SDK allows by default (15 minutes)', () => {
    let args = [];
    const sdk = (given) => { args = given; return { status: 0, stdout: '{"ok":true}', stderr: '' }; };
    assert.equal(createInstance({ auth: 'dev', sdk }).runSuite('My suite').ok, true);
    assert.ok(Number(args[args.indexOf('--poll-timeout') + 1]) > 15 * 60 * 1000);
    assert.deepEqual(args.slice(-2), ['--auth', 'dev']);
});

/** Runs an instance script against tables given as { table: [records] }, and returns its result. */
function runScript(name, input, tables = {}, properties = {}) {
    const saved = [];
    class GlideRecord {
        constructor(table) { this.table = table; this.rows = tables[table] || []; this.tests = []; this.at = -1; this.row = {}; }
        addQuery(field, operator, value) { if (value === undefined) this.tests.push((row) => String(row[field]) === String(operator)); return { addOrCondition() {} }; }
        addActiveQuery() { this.addQuery('active', '1'); }
        addEncodedQuery(query) { for (const term of query.split('^')) { const match = /^(\w+)=(.*)$/.exec(term); if (match) this.addQuery(match[1], match[2]); } }
        setLimit() {}
        query() { this.found = this.rows.filter((row) => this.tests.every((passes) => passes(row))); }
        hasNext() { return this.at + 1 < this.found.length; }
        next() { if (!this.hasNext()) return false; this.row = this.found[++this.at]; return true; }
        get(id) { this.row = this.rows.find((row) => row.sys_id === id); return !!this.row; }
        getValue(field) { return this.row[field] ?? null; }
        setValue(field, value) { this.row[field] = value === true ? '1' : String(value); }
        getUniqueValue() { return this.row.sys_id; }
        getDisplayValue() { return this.row.name; }
        update() { saved.push(this.table); return this.row.sys_id; }
    }
    const printed = [];
    const gs = { print: (text) => printed.push(text), getProperty: (key) => properties[key] ?? null, getCurrentApplicationId: () => 'global', setCurrentApplicationId() {} };
    class GlideAggregate extends GlideRecord { addAggregate() {} getAggregate() { return '0'; } }
    vm.runInNewContext(SCRIPTS[name](input), { gs, GlideRecord, GlideAggregate });
    return { result: readResult(printed.join('\n')), saved };
}

test('globalParts lists every installed copy of the app and the vendor prefix', () => {
    const { result } = runScript('globalParts', SAMPLES.globalParts, {
        sys_scope: [{ name: SAMPLES.globalParts.appName, scope: 'x_acme_iau', version: '1.0.0' }, { name: 'Other', scope: 'x_acme_other', version: '3' }, { name: SAMPLES.globalParts.appName, scope: 'x_old_iau', version: '0.9.0' }],
        sys_ui_script: [{ sys_id: 'l1', name: 'x_acme_iau_loader', sys_scope: 'global', script: '(function loadInstanceAdminUtilities() {' }, { sys_id: 'l2', name: 'x_acme_iau_loader', sys_scope: 'other' }]
    }, { instance_name: 'dev1', 'glide.appcreator.company.code': 'acme' });
    assert.deepEqual(result.apps, [{ scope: 'x_acme_iau', version: '1.0.0' }, { scope: 'x_old_iau', version: '0.9.0' }]);
    assert.equal(result.vendorPrefix, 'acme');
    assert.deepEqual(result.loader, [{ sysId: 'l1', name: 'x_acme_iau_loader' }]);
});

test('a loader that lost its Global flag is saved again, and a current one is not', () => {
    const code = '(function loadInstanceAdminUtilities() {';
    const input = { name: 'iau_loader', script: code, description: 'd' };
    for (const [global, changed] of [['0', true], ['1', false]]) {
        const { result, saved } = runScript('installLoader', input, { sys_ui_script: [{ sys_id: 'l1', name: 'iau_loader', sys_scope: 'global', script: code, active: '1', global }] });
        assert.equal(result.changed, changed);
        assert.deepEqual(saved, changed ? ['sys_ui_script'] : []);
    }
});

test('setup never replaces a global script of another author', () => {
    const ours = { loader: '(function loadInstanceAdminUtilities() { // old', helper: '// IAU-RELEASE v1 old' };
    const input = { name: 'iau_loader', script: 'new loader', description: 'd', helper: { name: 'x_iau_app_UpdateSets', script: 'new helper', description: 'h' } };
    const install = (loader, helper) => runScript('installLoader', input, {
        sys_ui_script: [{ sys_id: 'l1', name: 'iau_loader', sys_scope: 'global', script: loader, active: '1', global: '1' }],
        sys_script_include: [{ sys_id: 'h1', name: 'x_iau_app_UpdateSets', sys_scope: 'global', script: helper, active: '1', access: 'public' }]
    });
    assert.deepEqual(install(ours.loader, ours.helper).saved, ['sys_ui_script', 'sys_script_include']);
    assert.deepEqual(install('', '').saved, ['sys_ui_script', 'sys_script_include'], 'an empty script holds nothing to lose');
    for (const [loader, helper, named] of [['alert(1);', ours.helper, /UI Script named iau_loader/], [ours.loader, 'var Other = 1;', /Script Include named x_iau_app_UpdateSets/]]) {
        const { result, saved } = install(loader, helper);
        assert.match(result.error, named);
        assert.deepEqual(saved, [], 'nothing is written, not even the script that is ours');
    }
});

test('verify leaves out the loader and the helper that were not installed', () => {
    const names = (input) => runScript('verify', input).result.checks.map((check) => check.name).join('\n');
    assert.match(names(SAMPLES.verify), /Global loader[\s\S]*Global helper/);
    assert.doesNotMatch(names({ ...SAMPLES.verify, loader: null, helper: null }), /Global/);
});

test('an SDK login name cannot be an option or hold other characters', () => {
    for (const auth of ['', '-x', '--all', 'a b', 'a;b', 'a\nb', '.hidden', 'a"b', '$(x)']) assert.throws(() => createInstance({ auth }), /login name/, JSON.stringify(auth));
    for (const auth of ['dev', 'dev-1', 'admin@acme', 'a.b_c', undefined]) assert.doesNotThrow(() => createInstance({ auth }));
});

test('a login is added only for a plain https address', () => {
    const calls = [];
    const instance = createInstance({ sdk: (args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; } });
    for (const url of ['', '--help', 'acme.example', 'http://acme.example', 'https://user:secret@acme.example', 'https://user@acme.example', 'file:///etc/hosts', 'javascript:alert(1)']) {
        assert.throws(() => instance.addLogin(url), /address of the instance/, url);
    }
    assert.deepEqual(calls, []);
    instance.addLogin(' https://ACME.example/nav_to.do?uri=x ');
    assert.deepEqual(calls, [['auth', '--add', 'https://acme.example', '--type', 'basic']]);
});

test('the browser gets the whole address as one argument, never through a shell', () => {
    const url = 'https://acme.example/atf_test_runner.do?sysparm_nostack=true&sysparm_scheduled_tests_only=true';
    for (const platform of ['darwin', 'win32', 'linux']) {
        const [command, args] = browserCommand(url, platform);
        assert.equal(args.at(-1), url, platform);
        assert.doesNotMatch(command, /cmd|powershell|(^|\/)sh$/i, platform);
    }
});

test('open refuses what is not https and survives a computer without a browser', () => {
    const started = [];
    const said = [];
    const child = { on(event, handler) { if (event === 'error') handler(new Error('spawn xdg-open ENOENT')); return this; }, unref() {} };
    const instance = createInstance({ log: (text) => said.push(text), start: (...args) => { started.push(args); return child; } });
    for (const url of ['', '/x.do', 'http://acme.example/', 'file:///etc/passwd', 'https://a:b@acme.example/', 'calc.exe', '-a Calculator']) assert.equal(instance.open(url), false, url);
    assert.equal(started.length, 0);
    assert.equal(instance.open('https://acme.example/x.do?a="&calc&"'), true);
    assert.equal(started[0][1].at(-1), 'https://acme.example/x.do?a=%22&calc&%22');
    assert.equal(started[0][2].shell, undefined);
    assert.match(said.join(), /Could not open the browser/);
});

test('globalParts counts a script as ours by its code, for every released version', () => {
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const source = (name) => readFileSync(join(__dirname, '../src/global', name), 'utf8').replaceAll('x_iau_app', 'x_acme_iau');
    const input = { scope: 'x_acme_iau', loader: 'x_acme_iau_loader', helper: 'x_acme_iau_UpdateSets', appName: 'Instance Administrator Utilities' };
    const script = (id, name, text) => ({ sys_id: id, name, sys_scope: 'global', script: text });
    const read = (loaders, helpers) => runScript('globalParts', input, {
        sys_ui_script: loaders, sys_script_include: helpers,
        sp_js_include: [{ sys_id: 'p1', name: 'include', source: 'url' }], m2m_sp_theme_js_include: [{ sys_id: 'm1', name: 'link' }]
    }).result;
    const loader = script('l1', input.loader, source('iau_loader.js'));
    const helper = script('h1', input.helper, source('iau_update_sets.js'));
    const ids = (records) => records.map((record) => record.sysId);

    const ours = read([loader], [helper]);
    assert.deepEqual([ids(ours.loader), ids(ours.helper), ids(ours.portalInclude), ids(ours.portalLinks), ours.foreign], [['l1'], ['h1'], ['p1'], ['m1'], []]);
    const other = read([script('l2', input.loader, 'var mine = 1;')], [script('h2', input.helper, null)]);
    assert.deepEqual([other.loader, other.helper, other.portalInclude, other.portalLinks], [[], [], [], []], 'the include of a foreign loader stays too');
    assert.deepEqual(other.foreign, ['Global UI Script x_acme_iau_loader', 'Script Include x_acme_iau_UpdateSets']);
    assert.deepEqual(ids(read([], []).portalInclude), ['p1'], 'an include without its script is a leftover of ours');
    assert.deepEqual(ids(read([loader], [script('h2', input.helper, 'x')]).portalInclude), ['p1']);
});
