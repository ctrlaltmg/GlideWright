'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../tools/installer/installer');
const pkg = require('../package.json');

/** A fake instance that records what was done to it. */
function fakeInstance(more = {}) {
    const calls = [];
    const probe = { instanceName: 'acme', url: 'https://acme.service-now.com/', build: 'Zurich', vendorPrefix: 'acme', user: 'admin', admin: true, atfEnabled: true, cicd: true, apps: [], loaders: [], ...more.probe };
    return {
        calls,
        probe(input) { calls.push(['probe', input.scopes.join(',')]); return probe; },
        installApp(dir) { calls.push(['installApp', dir]); },
        installLoader(input) { calls.push(['installLoader', input.name]); return { created: true, changed: true }; },
        loadInPortals(input) { calls.push(['loadInPortals', input.loader]); return { themes: 9, added: 9 }; },
        verify(input) { calls.push(['verify', input.scope, input]); return more.verify ? more.verify(input) : { url: probe.url, checks: [{ name: 'Application ' + input.scope, ok: true }] }; },
        runSuite(name) { calls.push(['runSuite', name]); return more.suite || { ok: true, status: 0, body: {}, text: '' }; },
        open(url) { calls.push(['open', url]); return more.opens ?? true; }
    };
}

function fakeUi(answers = {}) {
    const said = [];
    return {
        said,
        say: (text) => said.push(text),
        ask: async (question, fallback) => { said.push('? ' + question); for (const [part, answer] of Object.entries(answers)) if (question.includes(part)) return answer; return fallback; },
        wait: async () => {}
    };
}

const fakeProject = () => ({
    built: [],
    build(scope) { this.built.push(scope); return { dir: '/tmp/build-' + scope, scope, loader: scope + '_loader' }; },
    loaderSource: () => '/* loader */',
    helperSource: () => '/* helper */',
    testCount: () => 21
});

function fakeState(saved = {}) {
    return { saved, remembered: [], forInstance(name) { return this.saved[name] || null; }, remember(name, entry) { this.remembered.push([name, entry]); } };
}

test('a dry run checks and changes nothing', async () => {
    const instance = fakeInstance();
    const state = fakeState();
    const report = await run({ instance, ui: fakeUi(), project: fakeProject(), state }, { dryRun: true });
    assert.equal(report.ok, true);
    assert.equal(report.scope, 'x_acme_iau');
    assert.deepEqual(instance.calls.map((c) => c[0]), ['probe', 'probe']);
    assert.deepEqual(state.remembered, []);
});

test('a full install goes through every step in order and remembers the scope', async () => {
    const instance = fakeInstance();
    const project = fakeProject();
    const state = fakeState();
    const ui = fakeUi();
    const report = await run({ instance, ui, project, state }, { yes: true });
    assert.equal(report.ok, true);
    assert.deepEqual(instance.calls.map((c) => c[0]), ['probe', 'probe', 'installApp', 'installLoader', 'verify', 'open', 'runSuite']);
    assert.deepEqual(project.built, ['x_acme_iau']);
    assert.equal(instance.calls.find((c) => c[0] === 'installLoader')[1], 'x_acme_iau_loader');
    assert.equal(state.remembered[0][1].scope, 'x_acme_iau');
    assert.equal(state.remembered[0][1].version, pkg.version);
    const runner = new URL(instance.calls.find((c) => c[0] === 'open')[1]);
    assert.equal(runner.pathname, '/atf_test_runner.do');
    assert.equal(runner.searchParams.get('sysparm_scheduled_tests_only'), 'true', 'a suite started through the CI/CD API only runs in a scheduled runner');
});

test('--yes leaves portals off; --portals turns them on', async () => {
    const off = fakeInstance();
    await run({ instance: off, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true, tests: 'none' });
    assert.ok(!off.calls.some((c) => c[0] === 'loadInPortals'));
    const on = fakeInstance();
    await run({ instance: on, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true, portals: true, tests: 'none' });
    assert.ok(on.calls.some((c) => c[0] === 'loadInPortals'));
});

test('saying no to the install changes nothing', async () => {
    const instance = fakeInstance();
    const report = await run({ instance, ui: fakeUi({ 'now?': false }), project: fakeProject(), state: fakeState() }, {});
    assert.equal(report.ok, false);
    assert.deepEqual(instance.calls.map((c) => c[0]), ['probe', 'probe']);
});

test('an install under the prefix is upgraded', async () => {
    const instance = fakeInstance({ probe: { apps: [{ scope: 'x_acme_iau', name: 'Instance Administrator Utilities', version: '0.0.1' }] } });
    const project = fakeProject();
    const report = await run({ instance, ui: fakeUi(), project, state: fakeState() }, { yes: true, tests: 'none' });
    assert.equal(report.action, 'upgrade');
    assert.deepEqual(project.built, ['x_acme_iau']);
});

test('the build scope itself uses the loader iau_loader', async () => {
    const instance = fakeInstance({ probe: { vendorPrefix: 'iau' } });
    const project = fakeProject();
    await run({ instance, ui: fakeUi(), project, state: fakeState() }, { yes: true, tests: 'none', scope: 'x_iau_app' });
    assert.deepEqual(project.built, ['x_iau_app']);
    assert.equal(instance.calls.find((c) => c[0] === 'installLoader')[1], 'iau_loader');
});

test('an app under a vendor prefix has the loader named after its scope', async () => {
    const instance = fakeInstance({ probe: { apps: [{ scope: 'x_acme_iau', name: 'Instance Administrator Utilities', version: '0.0.2', sysId: 'ffffffffffffffffffffffffffffffff' }] } });
    const project = fakeProject();
    await run({ instance, ui: fakeUi(), project, state: fakeState() }, { yes: true, tests: 'none' });
    assert.equal(instance.calls.find((c) => c[0] === 'installLoader')[1], 'x_acme_iau_loader');
});

test('a copy under another prefix is reported and a new one installed', async () => {
    const instance = fakeInstance({ probe: { vendorPrefix: 'globex', apps: [{ scope: 'x_acme_iau', name: 'Instance Administrator Utilities', version: '0.0.1' }] } });
    const ui = fakeUi();
    const report = await run({ instance, ui, project: fakeProject(), state: fakeState() }, { yes: true, tests: 'none' });
    assert.equal(report.scope, 'x_globex_iau');
    assert.equal(report.action, 'install');
    assert.ok(ui.said.some((line) => /x_acme_iau \(0\.0\.1\)[\s\S]*Remove the old copy/.test(line)));
});

test('a failed check after the install stops before the tests', async () => {
    const instance = fakeInstance({ verify: () => ({ url: '', checks: [{ name: 'Global loader', ok: false, detail: 'missing' }] }) });
    await assert.rejects(run({ instance, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true }), /1 check failed/);
    assert.ok(!instance.calls.some((c) => c[0] === 'runSuite'));
});

test('without the CI/CD API the suite is not started, and the install still succeeds', async () => {
    const instance = fakeInstance({ probe: { cicd: false } });
    const report = await run({ instance, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true });
    assert.equal(report.ok, true);
    assert.equal(report.tests.run, false);
    assert.ok(!instance.calls.some((c) => c[0] === 'runSuite'));
});

test('a failing suite fails the setup', async () => {
    const instance = fakeInstance({ suite: { ok: false, status: 1, body: null, text: '20 passed, 1 failed' } });
    await assert.rejects(run({ instance, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true }), /did not pass[\s\S]*1 failed/);
});

test('problems found on the instance stop before anything changes', async () => {
    const instance = fakeInstance({ probe: { admin: false } });
    await assert.rejects(run({ instance, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true }), /admin role/);
    assert.deepEqual(instance.calls.map((c) => c[0]), ['probe', 'probe']);
});

test('uninstall looks for the loader and helper under the names setup gave them', async () => {
    const { partNames } = require('../tools/installer/uninstall');
    for (const [prefix, scope] of [['acme', 'x_acme_iau'], ['iau', 'x_iau_app']]) {
        const instance = fakeInstance({ probe: { vendorPrefix: prefix } });
        await run({ instance, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true, tests: 'none', scope });
        assert.equal(instance.calls.find((c) => c[0] === 'installLoader')[1], partNames(scope).loader);
    }
});

test('without the loader the install succeeds: no check for it, and no portals', async () => {
    const instance = fakeInstance();
    const ui = fakeUi({ 'global loader': false });
    const report = await run({ instance, ui, project: fakeProject(), state: fakeState() }, { portals: true, tests: 'none' });
    assert.equal(report.ok, true);
    assert.ok(!instance.calls.some((c) => c[0] === 'installLoader' || c[0] === 'loadInPortals'));
    const checked = instance.calls.find((c) => c[0] === 'verify')[2];
    assert.equal(checked.loader, null);
    assert.equal(checked.helper, null);
    assert.ok(ui.said.some((line) => /Skipped the portals/.test(line)));
});

test('a loader from an earlier install is still checked and can go in portals', async () => {
    const loaders = [{ name: 'x_acme_iau_loader', active: true }, { name: 'iau_loader', active: true }];
    const instance = fakeInstance({ probe: { loaders } });
    await run({ instance, ui: fakeUi({ 'global loader': false }), project: fakeProject(), state: fakeState() }, { portals: true, tests: 'none' });
    assert.equal(instance.calls.find((c) => c[0] === 'verify')[2].loader, 'x_acme_iau_loader');
    assert.ok(instance.calls.some((c) => c[0] === 'loadInPortals'));
    const inactive = fakeInstance({ probe: { loaders: [{ name: 'x_acme_iau_loader', active: false }] } });
    await run({ instance: inactive, ui: fakeUi({ 'global loader': false }), project: fakeProject(), state: fakeState() }, { portals: true, tests: 'none' });
    assert.equal(inactive.calls.find((c) => c[0] === 'verify')[2].loader, null);
});

test('every UI Script of the app is checked after the install', async () => {
    const instance = fakeInstance();
    await run({ instance, ui: fakeUi(), project: fakeProject(), state: fakeState() }, { yes: true, tests: 'none' });
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/fluent/client.now.ts'), 'utf8');
    const names = [...source.matchAll(/name: 'x_iau_app\.(iau_\w+)'/g)].map((match) => 'x_acme_iau.' + match[1]);
    assert.ok(names.length >= 5);
    assert.deepEqual([...instance.calls.find((c) => c[0] === 'verify')[2].scripts].sort(), [...new Set(names)].sort());
});

test('pages open on the origin of the instance only', async () => {
    const address = async (verified, probed) => {
        const instance = fakeInstance({ opens: false, probe: { url: probed }, verify: () => ({ url: verified, checks: [] }) });
        const ui = fakeUi();
        await run({ instance, ui, project: fakeProject(), state: fakeState() }, { yes: true });
        assert.ok(ui.said.some((line) => /Open this page of the instance yourself/.test(line)));
        return instance.calls.find((c) => c[0] === 'open')[1].replace(/\/atf_test_runner.*/, '');
    };
    assert.equal(await address('https://acme.example/some/path?x=1', ''), 'https://acme.example');
    assert.equal(await address('http://acme.example/', 'https://real.example/'), 'https://real.example');
    assert.equal(await address('https://user:pw@evil.example/', 'https://real.example/'), 'https://real.example');
    assert.equal(await address('" & calc & "', null), '');
});
