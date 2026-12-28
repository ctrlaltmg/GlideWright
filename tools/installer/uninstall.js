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
 * The scope is the one given with --scope, else the installed app's, else the one that left records
 * behind. When several match, it stops and asks for --scope.
 *
 * --dry-run stops after step 1. --yes answers the question for unattended runs.
 */
'use strict';
const core = require('../lib/retarget-core');
const { APP_NAME } = require('./plan');
const pkg = require('../../package.json');

/** The names setup uses for a scope. */
function partNames(scope) {
    return {
        scope,
        loader: core.loaderName(scope, pkg.servicenow.scope, pkg.servicenow.loader),
        helper: scope + '_UpdateSets'
    };
}

/** Any application can have our display name: ours also has a scope that setup could have made. */
const isOurs = (app) => !core.scopeProblem(app.scope);

/** The records found outside the app, as rows: label, name, key, records. */
const rowsOf = (names, found) => [
    ['Global loader (UI Script)', names.loader, 'loader', found.loader],
    ['Update set helper (Script Include)', names.helper, 'helper', found.helper],
    ['Portal include (JS Include)', names.loader + '.jsdbx', 'portalInclude', found.portalInclude],
    ['Portal theme links', 'm2m_sp_theme_js_include', 'portalLinks', found.portalLinks]
];
const totalOf = (names, found) => rowsOf(names, found).reduce((sum, [, , , records]) => sum + records.length, 0);

/**
 * Which scope to remove, and what is there for it: the one asked for; else the installed app's;
 * else the first of these that left records behind: the vendor prefix, the scope remembered from
 * setup, the project's own. More than one match is never guessed: the choices are returned.
 */
function findParts({ instance, state, requested }) {
    const read = (scope) => { const names = partNames(scope); return { names, found: instance.globalParts({ ...names, appName: APP_NAME }) }; };
    const first = read(requested || pkg.servicenow.scope);
    if (requested) return { match: first };

    const { instanceName, vendorPrefix } = first.found;
    const apps = first.found.apps.filter(isOurs);
    if (apps.length > 1) return { instanceName, choices: apps.map((app) => app.scope) };
    const again = (scope) => (scope === first.names.scope ? first : read(scope));
    if (apps.length) return { match: again(apps[0].scope) };

    const remembered = state?.forInstance(instanceName)?.scope;
    const scopes = [core.scopeForPrefix(vendorPrefix), remembered, pkg.servicenow.scope].filter((scope) => scope && !core.scopeProblem(scope));
    const candidates = [...new Set(scopes)].map(again);
    const matches = candidates.filter(({ names, found }) => totalOf(names, found));
    if (matches.length > 1) return { instanceName, choices: matches.map(({ names }) => names.scope) };
    return { match: matches[0] || candidates[0] };
}

/**
 * @param {{ instance: object, ui: { ask(question: string, fallback: boolean): Promise<boolean>, say(text: string): void }, state?: object }} deps
 * @param {{ scope?: string, dryRun?: boolean, yes?: boolean }} options
 * @returns {Promise<{ ok: boolean, removed: object|null, found: object|null }>} ok is false when anything outside the app is left
 */
async function uninstall({ instance, ui, state }, options = {}) {
    const say = (text) => ui.say(text);
    const problem = options.scope === undefined ? '' : core.scopeProblem(options.scope);
    if (problem) throw new Error(problem);

    const { match, instanceName, choices } = findParts({ instance, state, requested: options.scope });
    if (!match) {
        say('The app has parts under more than one scope on ' + instanceName + ': ' + choices.join(', ') + '.');
        say('Nothing was changed. Say which one to remove, for example: npm run uninstall -- --scope ' + choices[0]);
        return { ok: false, removed: null, found: null };
    }
    const { names, found } = match;
    const scope = names.scope;
    const app = found.apps.filter(isOurs).find((installed) => installed.scope === scope);

    say('✓ Connected to ' + found.instanceName + ' (scope ' + scope + ')');
    const rows = rowsOf(names, found);
    for (const [label, name, , records] of rows) say('  ' + (records.length ? '•' : '–') + ' ' + label + ' ' + name + ': ' + (records.length ? records.length + ' found' : 'none'));
    const total = totalOf(names, found);
    say('  The app ' + scope + (app ? ' ' + app.version + ' is installed.' : ' is not installed.'));

    for (const other of found.apps.filter((installed) => !isOurs(installed))) say('! Left alone: the application with the scope ' + other.scope + ' has the same name, but it is not this app.');
    for (const other of found.foreign) say('! Left alone: ' + other + ' in the global scope has our name, but not our script. Look at it in the instance.');

    let left = 0;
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
        const ids = Object.fromEntries(rows.map(([, , key, records]) => [key, records.map((record) => record.sysId)]));
        removed = instance.removeGlobalParts(ids).removed;
        say('✓ Removed: ' + Object.entries(removed).map(([key, count]) => key + ' ' + count).join(', '));
        // A business rule or an access rule can keep a record without an error: look again.
        const after = instance.globalParts({ ...names, appName: APP_NAME });
        const deleted = Object.values(removed).reduce((sum, count) => sum + count, 0);
        // Theme links are found through their include, so a link that outlived it shows only in the count.
        left = Math.max(totalOf(names, after), total - deleted);
        if (left) say('✗ ' + left + ' of ' + total + ' records could not be deleted.');
        for (const [label, name, , records] of rowsOf(names, after)) if (records.length) say('✗ Still there: ' + label + ' ' + name + ' (' + records.length + '). Delete it in the instance.');
    }

    if (app && !options.dryRun) {
        say('\nTo finish, in the instance:');
        say('  1. Open System Applications > My Company Applications, open Instance Administrator Utilities, click Switch to if the form asks, then Delete, and type the app name to confirm.');
        say('     ServiceNow removes every app file, role and property, and asks you to confirm.');
        say('  2. Open /cache.do once, so browsers stop receiving the removed scripts.');
        say('  3. Optional: delete the users\' settings in sys_user_preference (names starting with iau.).');
    }
    return { ok: left === 0, removed, found };
}

module.exports = { uninstall, partNames };
