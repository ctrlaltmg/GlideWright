/**
 * The installer's decisions, as pure functions of what it found on the instance, so they are
 * tested offline (test/plan.test.js).
 */
'use strict';
const core = require('../lib/retarget-core');

const APP_NAME = 'Instance Administrator Utilities';

/** -1, 0 or 1, comparing MAJOR.MINOR.PATCH versions (missing parts are 0). */
function compareVersions(a, b) {
    const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
    return 0;
}

/**
 * Which scope to install under, and whether that is a new install or an upgrade.
 *
 * Always the instance's vendor prefix: x_<prefix>_iau. That is ServiceNow's practice for scoped
 * apps, every instance of a company shares the prefix (so dev, test and prod get the same app),
 * and the SDK's installer refuses an app with another prefix ("third party application").
 * --scope can only change the name after the prefix (x_<prefix>_<name>), for a prefix too long for
 * x_<prefix>_iau. Copies of the app under another prefix are left alone and reported: they came
 * from update set files, and only update set files can upgrade or remove them.
 *
 * @param {{ probe: object, requested?: string, version: string, force?: boolean }} input
 * @returns {{ scope: string, source: string, action: 'install'|'upgrade'|'reinstall', existing: object|null, problems: string[], warnings: string[] }}
 */
function chooseScope({ probe, requested, version, force = false }) {
    const problems = [];
    const warnings = [];
    const apps = probe.apps || [];
    const ours = apps.filter((app) => app.name === APP_NAME);
    const prefix = String(probe.vendorPrefix || '').trim().toLowerCase();
    const ownPrefix = 'x_' + prefix + '_';

    let scope = '';
    let source = '';
    if (!prefix) {
        problems.push('The instance has no vendor prefix (system property glide.appcreator.company.code), so the app has no scope of its own. Set the prefix, or install the update set files instead (INSTALL.md).');
    } else if (requested) {
        scope = requested;
        source = 'given with --scope';
        if (!requested.startsWith(ownPrefix)) problems.push('The scope must start with the vendor prefix of this instance: ' + ownPrefix + '<name>. ServiceNow installs an app with another prefix only from update set files.');
    } else {
        scope = core.scopeForPrefix(prefix);
        source = "the instance's vendor prefix (" + prefix + ')';
        if (!scope) {
            scope = ownPrefix + 'iau';
            problems.push(scope + ' is longer than ' + core.MAX_SCOPE + ' characters. Choose a shorter name after the prefix, for example: npm run setup -- --scope ' + ownPrefix + 'a');
        }
    }

    if (scope && !problems.length) {
        const problem = core.scopeProblem(scope);
        if (problem) problems.push(problem);
    }

    const existing = apps.find((app) => app.scope === scope) || null;
    let action = 'install';
    if (existing) {
        if (existing.name !== APP_NAME) {
            problems.push('The scope ' + scope + ' already belongs to another application on this instance ("' + existing.name + '"). Pick another name with --scope ' + ownPrefix + '<name>.');
        } else {
            const order = compareVersions(existing.version, version);
            if (order > 0 && !force) problems.push('The instance has a newer version (' + existing.version + ') than this one (' + version + '). Use --force to install the older version anyway.');
            action = order === 0 ? 'reinstall' : 'upgrade';
        }
    }
    const others = ours.filter((app) => app.scope !== scope);
    if (others.length) {
        warnings.push('The app is also installed under ' + others.map((app) => app.scope + ' (' + app.version + ')').join(', ') + '. That copy does not match the vendor prefix, so this setup cannot upgrade it: it installs ' + scope + ' next to it. Remove the old copy afterwards (INSTALL.md, Remove).');
    }
    if (!probe.admin) problems.push('The signed-in user (' + (probe.user || 'unknown') + ') needs the admin role to install the app and the global loader.');
    return { scope, source, action, existing, problems, warnings };
}

/** Which test run is possible, and what is missing for the rest. */
function testPlan(probe) {
    if (!probe.atfEnabled) return { run: false, reason: 'ATF is turned off on this instance (property sn_atf.runner.enabled). Turn it on to run the tests.' };
    if (!probe.cicd) return { run: false, reason: 'The CI/CD REST API (scope sn_cicd) is not installed, so the suite cannot be started from here. Run it in the browser instead.' };
    return { run: true, reason: '' };
}

module.exports = { chooseScope, testPlan, compareVersions, APP_NAME };
