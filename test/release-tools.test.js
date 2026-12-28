'use strict';
/** The tools behind a release: record ids, version numbers, and the settings read from ServiceNow's docs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('../tools/lib/retarget-core');
const { globalRecordIds } = require('../tools/lib/release-ids');
const { replaceSettings } = require('../tools/sync-servicenow-docs');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

/* ---------- Record ids ---------- */

test('the global records keep the ids of the first release', () => {
    assert.deepEqual(globalRecordIds({ scope: 'x_iau_app', retargeted: false }), {
        loader: '78af0f46c3b013104a75fe3d05013143',
        helper: crypto.createHash('md5').update('x_iau_app:update-sets-helper').digest('hex')
    });
});

test('a re-targeted build and retarget.html give the global records the same ids', () => {
    const neutral = globalRecordIds({ scope: 'x_iau_app', retargeted: false });
    const xml = Object.values(neutral).map((id) => '<sys_id>' + id + '</sys_id>').join('\n');
    for (const scope of ['x_acme_iau', 'x_globex_tools', 'x_1_a']) {
        const [file] = core.retargetReleaseFiles([{ name: 'loader.xml', text: xml }], { from: 'x_iau_app', loader: 'iau_loader', to: scope });
        const built = globalRecordIds({ scope, retargeted: true });
        assert.deepEqual(core.xmlDefinedIds(file.text), new Set(Object.values(built)), scope);
        assert.equal(new Set([...Object.values(built), ...Object.values(neutral)]).size, 4);
    }
});

test('the re-target leaves the file with these ids as it is', () => {
    // The copy builds its release with its own copy of the file: a rewritten id would be hashed twice.
    const { appIds } = require('../tools/lib/project');
    const source = read('tools/lib/release-ids.js');
    const rewritten = core.rewriter({ from: 'x_iau_app', to: 'x_acme_iau', loader: 'iau_loader', ids: appIds() })(source);
    const ids = (text) => text.match(/[0-9a-f]{32}/g);
    assert.deepEqual(ids(rewritten), ids(source));
});

test('the release files, when built, have these records', { skip: !fs.existsSync(path.join(root, 'release')) && 'no release/ yet (npm run release)' }, () => {
    const name = fs.readdirSync(path.join(root, 'release')).find((file) => /Global_loader.*\.xml$/.test(file));
    const ids = core.xmlDefinedIds(read(path.join('release', name)));
    for (const id of Object.values(globalRecordIds({ scope: 'x_iau_app', retargeted: false }))) assert.ok(ids.has(id));
});

/* ---------- Version numbers ---------- */

test('set-version also writes the lock file, and only the version of the project', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iau-version-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const files = ['tools/set-version.js', 'package.json', 'package-lock.json', 'src/server/IAUService.js', 'src/client/iau_command_palette.js', 'atf/tests.js', 'docs/body.template.html'];
    for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.copyFileSync(path.join(root, file), path.join(dir, file));
    }
    const setVersion = (version) => {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, version }));
        return spawnSync(process.execPath, [path.join(dir, 'tools/set-version.js')], { encoding: 'utf8' });
    };
    const before = JSON.parse(read('package-lock.json'));
    assert.equal(setVersion('9.8.7').status, 0);
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
    assert.equal(lock.version, '9.8.7');
    assert.equal(lock.packages[''].version, '9.8.7');
    lock.version = before.version;
    lock.packages[''].version = before.packages[''].version;
    assert.deepEqual(lock, before);
    assert.match(setVersion('9.8.7').stdout, /already everywhere/);
    assert.match(setVersion('9.8').stderr, /MAJOR\.MINOR\.PATCH/);
});

/* ---------- Security settings from the docs ---------- */

test('a sync that finds far fewer settings than there are writes nothing', () => {
    const source = read('src/client/iau_diagnostics.js');
    const setting = (index) => ({ prop: 'glide.test.' + index, rec: 'true', fallback: '', level: 'high', page: 'a/b', title: 'T' });
    const list = (length) => Array.from({ length }, (_, index) => setting(index));
    for (const length of [0, 1, 20]) assert.throws(() => replaceSettings(source, list(length)), /Nothing was written/, String(length));
    const next = replaceSettings(source, list(400));
    assert.ok(next.includes('"glide.test.399"'));
    assert.throws(() => replaceSettings(next, list(199)), /there are 400 now/);
    assert.doesNotThrow(() => replaceSettings(next, list(200)));
    assert.throws(() => replaceSettings('no markers', list(400)), /Markers not found/);
    assert.throws(() => replaceSettings(source, [...list(400), { ...setting(1), title: 'a $' + '{b}' }]), /dollar-brace/);
});
