#!/usr/bin/env node
/**
 * set-version: writes the version from package.json into the places that show or check it:
 * the Script Include, the palette, two ATF expectations, the docs header and footer, and the lock
 * file (npm ci refuses a lock file that does not match package.json).
 * Run by npm run build, so a new release changes only package.json (and the changelog).
 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const version = require('../package.json').version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('package.json version must be MAJOR.MINOR.PATCH, not ' + version);

const V = '\\d+\\.\\d+\\.\\d+';
const PLACES = [
    ['src/server/IAUService.js', new RegExp("(IAUService\\.VERSION = ')" + V + "(';)")],
    ['src/client/iau_command_palette.js', new RegExp('( \\* @version )' + V + '()')],
    ['src/client/iau_command_palette.js', new RegExp("(        version: ')" + V + "(',)")],
    ['atf/tests.js', new RegExp('(expect\\(config\\.version\\)\\.toBe\\(\\\\?")' + V + '(\\\\?"\\);)')],
    ['atf/tests.js', new RegExp('(expect\\(result\\.status\\)\\.toContain\\(\\\\?")' + V + '(\\\\?"\\);)')],
    ['docs/body.template.html', new RegExp('(<span class="ver">v)' + V + '(</span>)')],
    ['docs/body.template.html', new RegExp('(Instance Administrator Utilities · v)' + V + '( · scope)')]
];

let changed = 0;
for (const [file, pattern] of PLACES) {
    const full = path.join(root, file);
    const text = fs.readFileSync(full, 'utf8');
    if (!pattern.test(text)) throw new Error('set-version: no version found in ' + file + ' for ' + pattern);
    const next = text.replace(pattern, (all, before, after) => before + version + after);
    if (next !== text) { fs.writeFileSync(full, next); changed++; }
}
// The lock file names the project's version twice; the same key also names every dependency's version.
const lockFile = path.join(root, 'package-lock.json');
const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
for (const place of [lock, lock.packages['']]) {
    if (place.version === version) continue;
    place.version = version;
    changed++;
}
const lockText = JSON.stringify(lock, null, 4) + '\n';
if (lockText !== fs.readFileSync(lockFile, 'utf8')) fs.writeFileSync(lockFile, lockText);

console.log('Version ' + version + (changed ? ' written to ' + changed + ' place' + (changed === 1 ? '' : 's') + '.' : ' already everywhere.'));
