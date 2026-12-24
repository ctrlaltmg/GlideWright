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
 *   npm run retarget -- x_acme_iau --out ../acme   copy somewhere else
 *   npm run retarget -- x_acme_iau --no-build      copy only
 *   npm run retarget -- x_acme_iau --release       copy, build and write its release/ files
 */
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');
const { retargetProject, DEFAULT_SCOPE } = require('./lib/project');

const args = process.argv.slice(2);
const scope = args.find((arg) => !arg.startsWith('--'));
const option = (name) => { const at = args.indexOf(name); return at > -1 ? args[at + 1] : undefined; };
if (!scope) fail('Give the new scope, for example: npm run retarget -- x_acme_iau');
if (scope === DEFAULT_SCOPE) fail('That is already the scope of this project.');

let result;
try {
    result = retargetProject(scope, option('--out') ? { outDir: option('--out') } : {});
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

if (!args.includes('--no-build')) {
    execFileSync(process.execPath, [path.join(result.dir, 'tools/build.js')], { cwd: result.dir, stdio: 'inherit' });
    if (args.includes('--release')) execFileSync(process.execPath, [path.join(result.dir, 'tools/release.js')], { cwd: result.dir, stdio: 'inherit' });
    console.log('\nBuilt in ' + result.dir + (args.includes('--release') ? '. Release files: ' + path.join(result.dir, 'release') : '. Install it with: npm run setup -- --scope ' + scope));
}

function fail(message) {
    console.error('retarget: ' + message);
    process.exit(1);
}
