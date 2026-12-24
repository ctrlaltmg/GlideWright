#!/usr/bin/env node
/**
 * build: everything that turns the sources into an installable app, in order.
 *   0. tools/set-version.js  the version from package.json into the scripts, tests and docs
 *   1. tools/detemplate.js   the palette may not contain template literals (.jsdbx expands them)
 *      tools/vendor-acorn.js the JavaScript parser of the linter, as a UI Script
 *   2. tools/build-docs.js   docs/ -> docs/index.html and src/client/iau_docs_content.js
 *   3. tools/build-tests.js  atf/tests.js -> src/fluent/generated/tests.now.ts
 *   4. now-sdk build         src/fluent -> dist/app (the app's records)
 *
 * Usage:  npm run build [-- --skip-sdk]   (--skip-sdk stops after step 3)
 */
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');
const { sdk } = require('./lib/sdk');

const root = path.join(__dirname, '..');
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });

run(process.execPath, ['tools/set-version.js']);
run(process.execPath, ['tools/detemplate.js', 'src/client/iau_command_palette.js', 'src/client/iau_command_palette.js']);
run(process.execPath, ['tools/vendor-acorn.js']);
run(process.execPath, ['tools/build-docs.js']);
run(process.execPath, ['tools/build-tests.js']);
if (!process.argv.includes('--skip-sdk')) sdk(['build']);
