/**
 * npm run uninstall: removes what setup put outside the app, and says how to delete the app.
 *
 *   1. Checks there   reads the global loader, the update set helper and the portal include
 *                     (with its theme links), and whether the app is installed (read only)
 *   2. Global parts   deletes them, after asking (default: no)
 *   3. The app        the remaining steps, done in the instance: ServiceNow deletes a scoped
 *                     application with its own Delete action, which removes every app file,
 *                     role and property and asks for confirmation itself
 *
 * --dry-run stops after step 1. --yes answers the question for unattended runs.
 */
'use strict';
const core = require('../lib/retarget-core');
const pkg = require('../../package.json');

/** The names setup uses for a scope. */
function partNames(scope) {
    return {
        scope,
        loader: core.loaderName(scope, pkg.servicenow.scope, pkg.servicenow.loader),
        helper: scope + '_UpdateSets'
    };
}

/**
 * @param {{ instance: object, ui: { ask(question: string, fallback: boolean): Promise<boolean>, say(text: string): void }, state?: object }} deps
 * @param {{ scope?: string, dryRun?: boolean, yes?: boolean }} options
 * @returns {Promise<{ ok: boolean, removed: object|null, found: object }>}
 */
async function uninstall({ instance, ui, state }, options = {}) {
    const say = (text) => ui.say(text);
    let scope = options.scope;
    const names = partNames(scope || pkg.servicenow.scope);
    let found = instance.globalParts(names);
    if (!scope && state) {
        const remembered = state.forInstance(found.instanceName);
        if (remembered?.scope && remembered.scope !== names.scope) {
            Object.assign(names, partNames(remembered.scope));
            found = instance.globalParts(names);
        }
    }
    scope = names.scope;

    say('✓ Connected to ' + found.instanceName + ' (scope ' + scope + ')');
    const rows = [
        ['Global loader (UI Script)', names.loader, found.loader],
        ['Update set helper (Script Include)', names.helper, found.helper],
        ['Portal include (JS Include)', names.loader + '.jsdbx', found.portalInclude],
        ['Portal theme links', 'm2m_sp_theme_js_include', found.portalLinks]
    ];
    for (const [label, name, records] of rows) say('  ' + (records.length ? '•' : '–') + ' ' + label + ' ' + name + ': ' + (records.length ? records.length + ' found' : 'none'));
    const total = rows.reduce((sum, [, , records]) => sum + records.length, 0);
    const appLine = found.app
        ? 'The app ' + scope + ' ' + found.app.version + ' is installed.'
        : 'The app ' + scope + ' is not installed.';
    say('  ' + appLine);

    let removed = null;
    if (options.dryRun) {
        say('\nDry run: nothing was changed.');
    } else if (!total) {
        say('\nNothing to remove outside the app.');
    } else {
        const yes = options.yes || await ui.ask('Delete these ' + total + ' global records? They cannot be restored, but npm run setup creates them again.', false);
        if (!yes) {
            say('\nNothing was changed.');
            return { ok: false, removed: null, found };
        }
        removed = instance.removeGlobalParts({
            loader: found.loader.map((record) => record.sysId),
            helper: found.helper.map((record) => record.sysId),
            portalInclude: found.portalInclude.map((record) => record.sysId),
            portalLinks: found.portalLinks.map((record) => record.sysId)
        }).removed;
        say('✓ Removed: ' + Object.entries(removed).map(([key, count]) => key + ' ' + count).join(', '));
    }

    if (found.app && !options.dryRun) {
        say('\nTo finish, in the instance:');
        say('  1. Open System Applications > My Company Applications, open Instance Administrator Utilities, click Switch to if the form asks, then Delete, and type the app name to confirm.');
        say('     ServiceNow removes every app file, role and property, and asks you to confirm.');
        say('  2. Open /cache.do once, so browsers stop receiving the removed scripts.');
        say('  3. Optional: delete the users\' settings in sys_user_preference (names starting with iau.).');
    }
    return { ok: true, removed, found };
}

module.exports = { uninstall, partNames };
