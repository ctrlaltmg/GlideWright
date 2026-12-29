/**
 * The installer's steps. run() takes the instance (tools/installer/instance.js, or a fake one in
 * the tests), a user interface (questions and messages) and the options, and returns a report.
 *
 *   1. Checks here       Node, the SDK, the project builds
 *   2. Login             an SDK login for the instance (the SDK asks for the password)
 *   3. Checks there      admin, vendor prefix, earlier installs, ATF and the CI/CD API
 *   4. Scope             x_<vendor prefix>_iau, always the instance's own prefix
 *   5. Build             the project, re-targeted to the scope when it is not the default
 *   6. Install the app   now-sdk install
 *   7. Global loader     created or updated in the global scope, with the update set helper
 *   8. Portals           optional: the loader in every portal theme
 *   9. Checks after      the app, its scripts, the loader, the REST API, the suite
 *  10. ATF suite         with the CI/CD API, while a Client Test Runner is open in the browser
 *
 * Every step that changes the instance asks first, unless --yes was given. --dry-run stops after
 * step 4 and changes nothing.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { chooseScope, testPlan, APP_NAME } = require('./plan');
const core = require('../lib/retarget-core');
const { appIds, DEFAULT_SCOPE } = require('../lib/project');
const { instanceOrigin } = require('../lib/safe');

const pkg = require('../../package.json');

/**
 * @param {object} deps
 * @param {object} deps.instance  see tools/installer/instance.js
 * @param {{ ask(question: string, fallback: boolean): Promise<boolean>, say(text: string): void, wait(text: string): Promise<void> }} deps.ui
 * @param {{ build(scope: string): { dir: string, loader: string }, loaderSource(dir: string, loader: string): string }} deps.project
 * @param {{ forInstance(name: string): object|null, remember(name: string, entry: object): void }} deps.state
 * @param {object} options  { scope, yes, dryRun, force, portals, tests: 'all'|'none', auth }
 */
async function run({ instance, ui, project, state }, options = {}) {
    const report = { steps: [], scope: null, action: null, ok: false };
    const step = (name, detail) => { report.steps.push({ name, detail }); ui.say('✓ ' + name + (detail ? ': ' + detail : '')); };
    const confirm = (question, fallback = true) => (options.yes ? Promise.resolve(true) : ui.ask(question, fallback));

    /* 3. Checks on the instance (read only) */
    const defaultScope = pkg.servicenow.scope;
    const candidates = [defaultScope, options.scope].filter(Boolean);
    let probe;
    try {
        probe = instance.probe({ appName: APP_NAME, scopes: candidates });
    } catch (error) {
        throw new Error('Could not reach the instance with the SDK login: ' + error.message + '\nCheck the login with: npx now-sdk auth --list', { cause: error });
    }
    // A second probe with the scope of the vendor prefix, once the prefix is known.
    const prefixScope = core.scopeForPrefix(probe.vendorPrefix);
    const more = [prefixScope].filter((scope) => scope && !candidates.includes(scope));
    if (more.length) probe = instance.probe({ appName: APP_NAME, scopes: candidates.concat(more) });
    step('Connected to ' + probe.instanceName, probe.user + ', ' + (probe.build || 'release unknown') + (probe.vendorPrefix ? ', vendor prefix ' + probe.vendorPrefix : ', no vendor prefix'));

    /* 4. Scope */
    const decision = chooseScope({ probe, requested: options.scope, version: pkg.version, force: options.force });
    for (const warning of decision.warnings) ui.say('! ' + warning);
    if (decision.problems.length) throw new Error(decision.problems.join('\n'));
    report.scope = decision.scope;
    report.action = decision.action;
    const loader = core.loaderName(decision.scope, defaultScope, pkg.servicenow.loader);
    const verb = decision.action === 'install' ? 'Install' : decision.action === 'upgrade' ? 'Upgrade ' + decision.existing.version + ' to' : 'Reinstall';
    ui.say([
        '',
        verb + ' ' + APP_NAME + ' ' + pkg.version + ' on ' + probe.instanceName,
        '  Scope:  ' + decision.scope + '  (' + decision.source + ')',
        '  Loader: ' + loader + ' (Global UI Script)',
        ''
    ].join('\n'));
    if (decision.action === 'install') ui.say('Every later version installs under ' + decision.scope + ' too, on every instance with this vendor prefix.');
    if (options.dryRun) {
        step('Dry run', 'nothing was changed');
        report.ok = true;
        return report;
    }
    if (!(await confirm(verb + ' now?', true))) {
        ui.say('Stopped. Nothing was changed.');
        return report;
    }

    /* 5. Build */
    const built = project.build(decision.scope);
    step('Built ' + decision.scope, path.relative(process.cwd(), built.dir) || '.');

    /* 6. Install the app */
    instance.installApp(built.dir);
    state.remember(probe.instanceName, { scope: decision.scope, version: pkg.version, installedOn: new Date().toISOString() });
    step(({ install: 'Installed ', upgrade: 'Upgraded ', reinstall: 'Reinstalled ' })[decision.action] + APP_NAME + ' ' + pkg.version, decision.scope);

    /* 7. Global loader */
    const helper = decision.scope + '_UpdateSets';
    const withLoader = await confirm('Create or update the global loader ' + loader + ' (a Global UI Script) and the helper ' + helper + ' (a Global Script Include for update sets and releases) in the global scope? Without the loader the palette does not load.', true);
    // Without it, the loader of an earlier install still counts for the portals and the checks.
    const hasLoader = withLoader || (probe.loaders || []).some((found) => found.name === loader && found.active);
    if (withLoader) {
        const result = instance.installLoader({
            name: loader,
            script: project.loaderSource(built.dir, loader),
            description: 'Loads the Instance Administrator Utilities app (' + decision.scope + ') on every page. Global UI Scripts must be in the global scope.',
            helper: {
                name: helper,
                script: project.helperSource(built.dir),
                description: 'Adds records to the current update set for Instance Administrator Utilities (' + decision.scope + '), command us.add. GlideUpdateManager2 is allowed only in the global scope.'
            }
        });
        step('Global loader ' + loader, result.created ? 'created' : result.changed ? 'updated' : 'already current');
        if (result.helper) step('Global helper ' + helper, result.helper.created ? 'created' : result.helper.changed ? 'updated' : 'already current');
    } else {
        ui.say('! Skipped the loader. Install it later in the app\'s Setup check.');
    }

    /* 8. Portals (optional) */
    const portals = !hasLoader ? false : options.portals === undefined ? await (options.yes ? Promise.resolve(false) : ui.ask('Also load the palette in portals (Service Portal, Employee Center)? It adds the loader to every portal theme.', false)) : options.portals;
    if (!hasLoader && options.portals) ui.say('! Skipped the portals: they need the global loader.');
    if (portals) {
        const result = instance.loadInPortals({ loader });
        step('Portals', result.themes + ' theme' + (result.themes === 1 ? '' : 's') + (result.added ? ', ' + result.added + ' added' : ', already loaded'));
    }

    /* 9. Checks after the install */
    const expectedTests = project.testCount();
    const verified = instance.verify({
        scope: decision.scope,
        version: pkg.version,
        loader: hasLoader ? loader : null,
        helper: withLoader ? helper : null,
        suite: pkg.servicenow.suite,
        tests: expectedTests,
        scripts: [decision.scope + '.iau_command_palette', decision.scope + '.iau_docs_content', decision.scope + '.iau_acorn', decision.scope + '.iau_diagnostics', decision.scope + '.iau_releases']
    });
    const failed = verified.checks.filter((check) => !check.ok);
    for (const check of verified.checks) ui.say((check.ok ? '  ✓ ' : '  ✗ ') + check.name + (check.detail && !check.ok ? ' (' + check.detail + ')' : ''));
    report.checks = verified.checks;
    if (failed.length) throw new Error(failed.length + ' check' + (failed.length === 1 ? '' : 's') + ' failed after the install.');
    step('Checks after the install', verified.checks.length + ' passed');

    /* 10. ATF suite */
    const base = instanceOrigin(verified.url) || instanceOrigin(probe.url);
    const suiteUrl = base + '/sys_atf_test_suite_list.do?sysparm_query=' + encodeURIComponent('name=' + pkg.servicenow.suite);
    if (options.tests === 'none') {
        ui.say('Skipped the ATF suite (--skip-tests). Run it later: ' + suiteUrl);
    } else {
        const plan = testPlan(probe);
        if (!plan.run) {
            ui.say('! ' + plan.reason + '\n  The suite: ' + suiteUrl);
            report.tests = { run: false, reason: plan.reason };
        } else {
            // The browser tests need a Client Test Runner: a browser tab that runs them. A suite started
            // through the CI/CD API is a scheduled run: other runners do not take it, and every test is skipped.
            const runner = base + '/atf_test_runner.do?sysparm_nostack=true&sysparm_scheduled_tests_only=true';
            const opened = instance.open(runner);
            ui.say('The browser tests need a Client Test Runner. ' + (opened ? 'Opening ' : 'Open this page of the instance yourself: ') + runner + ' (keep that tab open, signed in as an admin).');
            await ui.wait('Press Enter when the Client Test Runner shows the connection status "Connected"...');
            ui.say('Running the suite "' + pkg.servicenow.suite + '" (about 20 minutes)...');
            const result = instance.runSuite(pkg.servicenow.suite);
            report.tests = { run: true, ok: result.ok, body: result.body };
            if (!result.ok) throw new Error('The ATF suite did not pass. Details:\n' + (result.text || '').slice(0, 2000) + '\nResults: ' + base + '/sys_atf_test_suite_result_list.do');
            step('ATF suite', 'passed');
        }
    }

    report.ok = true;
    ui.say([
        '',
        'Done. Open any page and press Option/Alt + K for the palette, or Ctrl + ; for its settings.',
        'Documentation: ' + base + '/' + decision.scope + '_docs.do'
    ].join('\n'));
    return report;
}

/** The project side: building for a scope and reading the loader and the test count. */
function createProject({ retargetProject, build }) {
    return {
        build(scope) {
            const copy = retargetProject(scope);
            const known = appIds(copy.dir);
            build(copy.dir);
            // The build invents an id for a record it does not know. In a copy that id is new on every
            // install, and each install would leave the previous record behind as a duplicate.
            const invented = [...appIds(copy.dir)].filter((id) => !known.has(id));
            if (invented.length && copy.scope !== DEFAULT_SCOPE) {
                throw new Error(invented.length + ' new record(s) have no fixed id yet. Run "npm run build" first, then install again. Nothing was installed.');
            }
            return copy;
        },
        loaderSource(dir, loader) {
            return fs.readFileSync(path.join(dir, 'src', 'global', loader + '.js'), 'utf8');
        },
        helperSource(dir) {
            return fs.readFileSync(path.join(dir, 'src', 'global', 'iau_update_sets.js'), 'utf8');
        },
        testCount() {
            return require('../../atf/tests').tests.length;
        }
    };
}

module.exports = { run, createProject };
