#!/usr/bin/env node
/**
 * npm run setup: installs or upgrades Instance Administrator Utilities on an instance, with the
 * global loader, and runs the ATF suite. See tools/installer/installer.js for the steps.
 *
 * Usage: npm run setup -- [options]
 *   --auth <alias>   SDK login to use (default: the SDK's default login)
 *   --scope <scope>  install under this scope (default: x_<vendor prefix>_iau); with
 *                    --uninstall, the scope to remove (default: the one that is installed)
 *   --dry-run        check and show what would happen; change nothing
 *   --yes            answer yes to every question (for unattended runs); portals stay off
 *   --portals        also load the palette in portals   --no-portals  do not ask
 *   --skip-tests     do not run the ATF suite
 *   --force          allow installing an older version over a newer one
 *   --uninstall      remove the global loader, the update set helper and the portal include
 *                    (npm run uninstall); then says how to delete the app in the instance
 */
'use strict';
const path = require('path');
const readline = require('readline/promises');
const { run, createProject } = require('./installer');
const { uninstall } = require('./uninstall');
const { createInstance } = require('./instance');
const state = require('./state');
const { retargetProject } = require('../lib/project');
const { sdkPath } = require('../lib/sdk');
const { printable } = require('../lib/safe');
const pkg = require('../../package.json');

const HELP = require('fs').readFileSync(__filename, 'utf8').match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, '').trim();

function parseArgs(argv) {
    const options = { tests: 'all' };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const value = () => { const next = argv[++i]; if (!next || next.startsWith('--')) throw new Error(arg + ' needs a value.'); return next; };
        if (arg === '--auth') options.auth = value();
        else if (arg === '--scope') options.scope = value();
        else if (arg === '--dry-run') options.dryRun = true;
        else if (arg === '--yes' || arg === '-y') options.yes = true;
        else if (arg === '--portals') options.portals = true;
        else if (arg === '--no-portals') options.portals = false;
        else if (arg === '--skip-tests') options.tests = 'none';
        else if (arg === '--force') options.force = true;
        else if (arg === '--uninstall') options.uninstall = true;
        else if (arg === '--help' || arg === '-h') options.help = true;
        else throw new Error('Unknown option ' + arg + '. See npm run setup -- --help');
    }
    return options;
}

function createUi({ yes }) {
    const interactive = process.stdin.isTTY;
    let rl = null;
    const open = () => (rl ??= readline.createInterface({ input: process.stdin, output: process.stdout }));
    return {
        // What is printed can hold text from the instance (names, error messages).
        say: (text) => console.log(printable(text)),
        async ask(question, fallback) {
            if (yes) return true;
            if (!interactive) throw new Error('A question needs an answer, but this is not an interactive terminal: ' + question + '\nRun with --yes to accept the defaults.');
            const answer = (await open().question(printable(question) + (fallback ? ' [Y/n] ' : ' [y/N] '))).trim().toLowerCase();
            return answer ? answer.startsWith('y') : fallback;
        },
        async wait(text) {
            if (yes || !interactive) { console.log(text.replace(/Press Enter when/, 'Waiting 20 seconds while')); await new Promise((resolve) => setTimeout(resolve, 20000)); return; }
            await open().question(text + ' ');
        },
        async text(question) {
            if (!interactive) throw new Error(question + ' (run in an interactive terminal)');
            return (await open().question(question + ' ')).trim();
        },
        close: () => rl && rl.close()
    };
}

async function main() {
    let ui = null;
    try {
        const options = parseArgs(process.argv.slice(2));
        if (options.help) { console.log(HELP); return; }
        ui = createUi(options);
        /* 1. Checks on this computer */
        const major = parseInt(process.versions.node, 10);
        if (major < 22) throw new Error('Node.js 22 or later is needed (this is ' + process.versions.node + ').');
        sdkPath();
        ui.say(pkg.name + ' ' + pkg.version + ' · ServiceNow SDK ' + JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', '..', 'node_modules', '@servicenow', 'sdk', 'package.json'), 'utf8')).version);

        /* 2. Login */
        const instance = createInstance({ auth: options.auth, log: ui.say });
        if (!options.auth) {
            const logins = instance.listLogins();
            if (!logins || /no credentials found/i.test(logins)) {
                ui.say('There is no SDK login yet.');
                if (options.yes) throw new Error('Add one first: npx now-sdk auth --add https://<instance>.service-now.com --type basic');
                const url = await ui.text('Instance URL (for example https://acme.service-now.com):');
                ui.say('The SDK asks for the user name and password now and stores them encrypted. Setup never sees them.');
                instance.addLogin(url);
            }
        }

        if (options.uninstall) {
            const result = await uninstall({ instance, ui, state }, options);
            process.exitCode = result.ok ? 0 : 1;
            return;
        }

        const project = createProject({
            retargetProject,
            build: (dir) => sdkBuild(dir)
        });
        const report = await run({ instance, ui, project, state }, options);
        process.exitCode = report.ok ? 0 : 1;
    } catch (error) {
        console.error('\n✗ ' + printable(error.message));
        process.exitCode = 1;
    } finally {
        ui?.close();
    }
}

/** npm run build in a project folder (this one, or a re-targeted copy). */
function sdkBuild(dir) {
    const { execFileSync } = require('child_process');
    execFileSync(process.execPath, [path.join(dir, 'tools', 'build.js')], { cwd: dir, stdio: 'inherit' });
}

if (require.main === module) main();
module.exports = { parseArgs };
