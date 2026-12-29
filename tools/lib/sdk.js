/**
 * Runs the project's own copy of the ServiceNow SDK CLI (node_modules/@servicenow/sdk), so the
 * version in package.json is the one used, whatever is installed globally.
 *
 * It starts the CLI's script with this Node, not the now-sdk command: on Windows that command is a
 * .cmd file, which needs a shell, and a shell would interpret the arguments.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..', '..');

/** The script of now-sdk for a project folder (this project by default). */
function sdkPath(projectDir = root) {
    for (const dir of [projectDir, root]) {
        const script = path.join(dir, 'node_modules', '@servicenow', 'sdk', 'bin', 'index.js');
        if (fs.existsSync(script)) return script;
    }
    throw new Error('The ServiceNow SDK is not installed. Run npm install first.');
}

/**
 * Runs now-sdk. With capture, returns { status, stdout, stderr }; otherwise output goes to the
 * terminal and the call throws when the command fails.
 */
function sdk(args, { cwd = root, capture = false, input } = {}) {
    const result = spawnSync(process.execPath, [sdkPath(cwd), ...args], {
        cwd,
        input,
        encoding: 'utf8',
        stdio: capture ? ['pipe', 'pipe', 'pipe'] : (input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit']),
        maxBuffer: 64 * 1024 * 1024
    });
    if (result.error) throw result.error;
    if (!capture && result.status !== 0) throw new Error('now-sdk ' + args[0] + ' failed (exit code ' + result.status + ').');
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

module.exports = { sdk, sdkPath, root };
