#!/usr/bin/env node
/**
 * build-tests: turns atf/tests.js into src/fluent/generated/tests.now.ts, the Fluent definition
 * of the ATF tests and of the suite "Instance Administrator Utilities".
 *
 * atf/tests.js stays the place to write tests (it also feeds the test table in the docs).
 * Record keys: the test "IAU 06 - ..." is atf_iau_06, its steps atf_iau_06_step_1, _step_2...
 * A key that src/fluent/generated/keys.ts does not have yet is added there with a new sys_id, so
 * a browser or server step can name its setup step's sys_id ("__SETUP_STEP__" in atf/tests.js).
 *
 * Usage:  node tools/build-tests.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tests } = require('../atf/tests');
const { withShim } = require('./lib/atf');

const root = path.join(__dirname, '..');
const keysFile = path.join(root, 'src/fluent/generated/keys.ts');
const outFile = path.join(root, 'src/fluent/generated/tests.now.ts');

const SUITE_NAME = 'Instance Administrator Utilities';
const SUITE_DESCRIPTION = 'Every feature of the Instance Administrator Utilities app: installation, server logic, technical names and the command palette.';

/* ---------- Keys ---------- */

let keysText = fs.readFileSync(keysFile, 'utf8');
const knownKeys = new Map([...keysText.matchAll(/^\s{20}([a-z0-9_]+): \{\s*table: '([a-z0-9_]+)'\s*id: '([0-9a-f]{32})'/gm)].map((m) => [m[1], m[3]]));
const added = [];

/** The sys_id of a key, adding the key to keys.ts when it is new. */
function idOf(key, table) {
    if (!knownKeys.has(key)) {
        const id = crypto.randomBytes(16).toString('hex');
        knownKeys.set(key, id);
        added.push([key, table, id]);
    }
    return knownKeys.get(key);
}

function saveNewKeys() {
    if (!added.length) return;
    const marker = '                explicit: {\n';
    const at = keysText.indexOf(marker);
    if (at < 0) throw new Error('keys.ts has no explicit section');
    const entries = added.map(([key, table, id]) => [
        '                    ' + key + ': {',
        "                        table: '" + table + "'",
        "                        id: '" + id + "'",
        '                    }'
    ].join('\n')).join('\n') + '\n';
    keysText = keysText.slice(0, at + marker.length) + entries + keysText.slice(at + marker.length);
    fs.writeFileSync(keysFile, keysText);
}

/* ---------- Steps ---------- */

const str = (text) => JSON.stringify(String(text));

function testKey(test) {
    const number = test.name.match(/^IAU (\d+)\b/)?.[1];
    if (!number) throw new Error('Test names start with "IAU <number>": ' + test.name);
    return 'atf_iau_' + number;
}

function stepCode(step, key, setupStepId) {
    const id = "$id: Now.ID['" + key + "']";
    if (step.type === 'server') {
        return [
            '        atf.server.runServerSideScript({',
            '            ' + id + ',',
            "            description: 'Run Server Side Validation Script',",
            "            jasmineVersion: '3.1',",
            '            script: ' + str(withShim(step.script.split('__SETUP_STEP__').join(setupStepId))) + ',',
            '        })'
        ].join('\n');
    }
    if (step.type === 'ui') {
        return [
            '        atf.uiTestScript.runTest({',
            '            ' + id + ',',
            "            description: 'Run UI test script',",
            '            // Browser steps open several pages; the default 30 seconds is too short.',
            '            timeout: { minutes: ' + (step.timeoutMinutes ?? 2) + ' },',
            '            script: ' + str(step.script.split('__SETUP_STEP__').join(setupStepId)) + ',',
            '        })'
        ].join('\n');
    }
    if (step.type === 'createUser') {
        const inputs = step.inputs ?? {};
        return [
            '        atf.server.createUser({',
            '            ' + id + ',',
            '            description: ' + str('Create and impersonate user with the following values:\nFirst name = ' + inputs.first_name + '\nand Last name = ' + inputs.last_name) + ',',
            '            firstName: ' + str(inputs.first_name ?? '') + ',',
            '            lastName: ' + str(inputs.last_name ?? '') + ',',
            '            impersonate: ' + String(inputs.impersonate !== 'false') + ',',
            ...(inputs.roles ? ['            roles: ' + JSON.stringify(inputs.roles) + ','] : []),
            "            table: 'sys_user',",
            '            fieldValues: {},',
            '        })'
        ].join('\n');
    }
    throw new Error('Unknown step type ' + step.type + ' in ' + JSON.stringify(step).slice(0, 80));
}

/* ---------- File ---------- */

const blocks = [];
const variables = [];
for (const test of tests) {
    const key = testKey(test);
    idOf(key, 'sys_atf_test');
    const stepKeys = test.steps.map((step, index) => key + '_step_' + (index + 1));
    stepKeys.forEach((stepKey) => idOf(stepKey, 'sys_atf_step'));
    const setupStepId = knownKeys.get(stepKeys[0]);
    const variable = key.replace('atf_', '');
    variables.push(variable);
    blocks.push([
        'const ' + variable + ' = Test(',
        '    {',
        "        $id: Now.ID['" + key + "'],",
        '        name: ' + str(test.name) + ',',
        '        description: ' + str(test.checks) + ',',
        '    },',
        '    (atf) => {',
        test.steps.map((step, index) => stepCode(step, stepKeys[index], setupStepId)).join('\n'),
        '    }',
        ')'
    ].join('\n'));
}

const file = [
    '// GENERATED by tools/build-tests.js from atf/tests.js. Do not edit: change atf/tests.js and run npm run build.',
    "import { Test, TestSuite } from '@servicenow/sdk/core'",
    '',
    blocks.join('\n\n'),
    '',
    'TestSuite({',
    "    $id: Now.ID['atf_suite'],",
    '    name: ' + str(SUITE_NAME) + ',',
    '    description: ' + str(SUITE_DESCRIPTION) + ',',
    '    tests: [',
    variables.map((variable, index) => '        { test: ' + variable + ', order: ' + (index + 1) * 100 + ' },').join('\n'),
    '    ],',
    '})',
    ''
].join('\n');

saveNewKeys();
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, file);
console.log('Wrote ' + tests.length + ' tests (' + tests.reduce((n, t) => n + t.steps.length, 0) + ' steps) to ' + path.relative(root, outFile)
    + (added.length ? '; new keys: ' + added.map(([key]) => key).join(', ') : ''));
