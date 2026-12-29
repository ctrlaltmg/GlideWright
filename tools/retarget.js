#!/usr/bin/env node
/**
 * retarget: builds the app under another application scope, for example your company's vendor
 * prefix (x_acme_iau). npm run setup does this for you, from the instance's vendor prefix; use
 * this command to make the copy yourself, for instance to build release files for your scope.
 *
 * It writes a copy of the project in which the scope, the global loader's name ("<scope>_loader")
 * and every record id are re-targeted (see tools/lib/retarget-core.js), then builds it there.
 * The ids depend only on the scope and the original ids, so re-targeting a later version to the
 * same scope gives the same ids, and that version upgrades the earlier one.
 *
 * Usage:
 *   npm run retarget -- x_acme_iau                 copy in .iau/builds/x_acme_iau, then build it
 *   npm run retarget -- x_acme_iau --out ../acme   copy somewhere else: a new or empty folder, or an earlier copy
 *   npm run retarget -- x_acme_iau --no-build      copy only
 *   npm run retarget -- x_acme_iau --release       copy, build and write its release/ files
 */
'use strict';
const path = require('path');
const { parseArgs } = require('util');
const { execFileSync } = require('child_process');
const { retargetProject, DEFAULT_SCOPE } = require('./lib/project');

let options;
let scope;
let result;
try {
    ({ options, scope } = readArgs(process.argv.slice(2)));
    result = retargetProject(scope, options.out ? { outDir: options.out } : {});
} catch (error) {
    fail(error.message);
}
console.log([
    'Re-targeted ' + DEFAULT_SCOPE + ' -> ' + scope,
    '  Folder:        ' + result.dir,
    '  Files:         ' + result.report.files,
    '  Scope names:   ' + result.report.scope + ' replaced',
    '  Record ids:    ' + result.report.ids + ' replaced',
    '  Global loader: ' + result.loader
].join('\n'));

if (!options['no-build']) {
    execFileSync(process.execPath, [path.join(result.dir, 'tools/build.js')], { cwd: result.dir, stdio: 'inherit' });
    if (options.release) execFileSync(process.execPath, [path.join(result.dir, 'tools/release.js')], { cwd: result.dir, stdio: 'inherit' });
    console.log('\nBuilt in ' + result.dir + (options.release ? '. Release files: ' + path.join(result.dir, 'release') : '. Install it with: npm run setup -- --scope ' + scope));
}

/** Unknown options, a missing value or a second scope throw: a misread --out would write elsewhere. */
function readArgs(argv) {
    const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: { out: { type: 'string' }, 'no-build': { type: 'boolean' }, release: { type: 'boolean' } }
    });
    if (positionals.length !== 1) throw new Error('Give one new scope, for example: npm run retarget -- x_acme_iau');
    if (positionals[0] === DEFAULT_SCOPE) throw new Error('That is already the scope of this project.');
    if (values.out === '') throw new Error('--out needs a folder.');
    if (values.release && values['no-build']) throw new Error('--release builds the copy, so it cannot be combined with --no-build.');
    return { options: values, scope: positionals[0] };
}

function fail(message) {
    console.error('retarget: ' + message);
    process.exit(1);
}
