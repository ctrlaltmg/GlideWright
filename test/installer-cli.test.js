'use strict';
/** The command line itself: its options, what it prints, what it remembers, and how it starts the SDK. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('../tools/installer/cli');
const state = require('../tools/installer/state');
const { printable } = require('../tools/lib/safe');
const { sdk, sdkPath } = require('../tools/lib/sdk');

const cli = path.join(__dirname, '../tools/installer/cli.js');
const temporary = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iau-cli-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
};

test('a wrong option gives one line, not a stack trace', () => {
    for (const args of [['--bogus'], ['--scope'], ['--auth', '--yes'], ['--bo\u001b[31mgus']]) {
        const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
        assert.equal(run.status, 1);
        assert.match(run.stderr, /^\n✗ [^\n]+\n$/);
        assert.ok(!run.stderr.includes('\u001b'));
    }
});

test('options are read in any order', () => {
    assert.deepEqual(parseArgs(['--uninstall', '--dry-run', '--scope', 'x_acme_iau', '--auth', 'dev']), { tests: 'all', uninstall: true, dryRun: true, scope: 'x_acme_iau', auth: 'dev' });
});

test('printed text keeps newlines and tabs and loses every other control character', () => {
    for (let code = 0; code < 0x2100; code++) {
        const character = String.fromCharCode(code);
        const control = code < 32 || (code >= 127 && code < 160);
        assert.equal(printable('a' + character + 'b'), control && character !== '\n' && character !== '\t' ? 'ab' : 'a' + character + 'b', 'code ' + code);
    }
    assert.equal(printable('x\u001b]0;title\u0007\r\ny'), 'x]0;title\ny');
});

test('a damaged memory file counts as empty and can be written again', (t) => {
    const file = path.join(temporary(t), 'instances.json');
    for (const text of ['', '{', 'null', '[]', '1', '{}', '{"instances":null}', '{"instances":[]}', '{"instances":"x"}']) {
        fs.writeFileSync(file, text);
        assert.equal(state.forInstance('dev1', file), null, text);
        state.remember('dev1', { scope: 'x_acme_iau' }, file);
        assert.equal(state.forInstance('dev1', file).scope, 'x_acme_iau', text);
    }
});

test('the SDK gets its arguments as they are, without a shell', (t) => {
    const dir = temporary(t);
    const script = path.join(dir, 'node_modules/@servicenow/sdk/bin/index.js');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    const args = ['exec', '--reason', 'a & b | c > d "e" %PATH% $HOME `x` ;', "it's"];
    assert.deepEqual(JSON.parse(sdk(args, { cwd: dir, capture: true }).stdout), args);
    assert.ok(fs.existsSync(sdkPath()), 'the SDK of this project is found');
});
