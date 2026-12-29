'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const core = require('../tools/lib/retarget-core');
const { spawnSync } = require('child_process');
const { retargetProject, outputProblem, appIds, DEFAULT_SCOPE } = require('../tools/lib/project');

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

test('md5 matches Node for ASCII, UTF-8 and block boundaries', () => {
    for (const text of ['', 'a', 'x_acme_iau:65eecb06c3b013104a75fe3d0501310b', 'é漢字🙂', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(1000)]) {
        assert.equal(core.md5(text), md5(text), 'length ' + text.length);
    }
});

test('scope names follow the ServiceNow rules', () => {
    assert.equal(core.scopeProblem('x_acme_iau'), '');
    assert.match(core.scopeProblem('x_YOUR_NAME_iau'), /not a valid scope/);
    assert.match(core.scopeProblem('acme_iau'), /not a valid scope/);
    assert.match(core.scopeProblem('x_averylongprefix_iau'), /at most 18/);
    assert.equal(core.scopeForPrefix('ACME '), 'x_acme_iau');
    assert.equal(core.scopeForPrefix(''), '');
    assert.equal(core.scopeForPrefix('averylongprefix'), '');
    assert.equal(core.scopeForPrefix('my-co'), '');
});

test('new ids depend only on the scope and the old id', () => {
    assert.equal(core.newId('x_acme_iau', '65eecb06c3b013104a75fe3d0501310b'), md5('x_acme_iau:65eecb06c3b013104a75fe3d0501310b'));
    assert.equal(core.newId('x_acme_iau', '65eecb06c3b013104a75fe3d0501310b'), '6002439c5f787c7befafdaf5eac014c9');
});

test('the rewriter changes the scope, the loader and listed ids only', () => {
    const id = '0123456789abcdef0123456789abcdef';
    const platformId = 'bfb48f59ffdf3210f972ffffffffffb3';
    const rewrite = core.rewriter({ from: 'x_iau_app', to: 'x_acme_iau', loader: 'iau_loader', ids: new Set([id]) });
    const out = rewrite('x_iau_app.user iau_loader iau_loader_x ' + id + ' ' + platformId);
    assert.equal(out, 'x_acme_iau.user x_acme_iau_loader iau_loader_x ' + md5('x_acme_iau:' + id) + ' ' + platformId);
});

test('a project copy is complete and the same every time', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iau-test-'));
    try {
        const first = retargetProject('x_acme_iau', { outDir: path.join(dir, 'a') });
        const second = retargetProject('x_acme_iau', { outDir: path.join(dir, 'b') });
        const read = (base, file) => fs.readFileSync(path.join(base, file), 'utf8');
        for (const file of ['now.config.json', 'src/fluent/generated/keys.ts', 'src/fluent/app.now.ts', 'src/global/x_acme_iau_loader.js']) {
            assert.equal(read(first.dir, file), read(second.dir, file), file);
        }
        const config = JSON.parse(read(first.dir, 'now.config.json'));
        assert.equal(config.scope, 'x_acme_iau');
        assert.equal(config.scopeId, '6002439c5f787c7befafdaf5eac014c9');
        // No original id and no original scope left in the code.
        const original = appIds();
        for (const file of ['src/fluent/generated/keys.ts', 'src/fluent/app.now.ts', 'src/fluent/client.now.ts', 'src/fluent/server.now.ts', 'atf/tests.js', 'src/client/iau_command_palette.js']) {
            const text = read(first.dir, file);
            assert.ok(!text.includes(DEFAULT_SCOPE), file + ' still names ' + DEFAULT_SCOPE);
            for (const id of original) assert.ok(!text.includes(id), file + ' still has the id ' + id);
        }
        assert.ok(!fs.existsSync(path.join(first.dir, 'src/global/iau_loader.js')), 'the loader file is renamed');
        assert.equal(JSON.parse(read(first.dir, 'package.json')).servicenow.retargetedFrom, DEFAULT_SCOPE);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** A small project in a temporary folder, so a wrong guard cannot delete anything that matters. */
function smallProject(t) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'iau-out-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const project = path.join(dir, 'project');
    const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
    write('project/src/fluent/generated/keys.ts', "a: { id: '" + 'a'.repeat(32) + "' }\n");
    write('project/now.config.json', JSON.stringify({ scope: DEFAULT_SCOPE, scopeId: 'c'.repeat(32) }));
    write('project/package.json', JSON.stringify({ name: 'instance-administrator-utilities', servicenow: { scope: DEFAULT_SCOPE } }));
    return { dir, project, write };
}

test('a copy never replaces the project, its folders, or a folder with other files', (t) => {
    const { dir, project, write } = smallProject(t);
    write('documents/letter.txt', 'keep me');
    write('other/package.json', JSON.stringify({ name: 'other', servicenow: { retargetedFrom: DEFAULT_SCOPE } }));
    write('clone/package.json', JSON.stringify({ name: 'instance-administrator-utilities', servicenow: { scope: DEFAULT_SCOPE } }));
    write('broken/package.json', '{');
    write('file.txt', 'keep me');
    fs.symlinkSync(path.join(project, 'src'), path.join(dir, 'link'));
    const snapshot = () => fs.readdirSync(dir, { recursive: true }).sort();
    const before = snapshot();
    for (const out of ['project', '.', 'project/src', 'project/new', 'project/.iau', 'project/.iau/builds', 'project/.iau/other', 'project/src/../src', 'link', 'link/new', 'documents', 'other', 'clone', 'broken', 'file.txt']) {
        assert.throws(() => retargetProject('x_acme_iau', { outDir: path.join(dir, out), sourceDir: project }), /must not be|not empty|is a file/, out);
        assert.deepEqual(snapshot(), before, out + ' changed something');
    }
});

test('a copy may go to a new or empty folder, over an earlier copy, and to the build folders', (t) => {
    const { dir, project } = smallProject(t);
    fs.mkdirSync(path.join(dir, 'empty'));
    for (const out of ['new/deeper', 'empty', 'project/.iau/builds/x_acme_iau']) {
        for (const pass of ['first', 'again']) {
            const copy = retargetProject('x_acme_iau', { outDir: path.join(dir, out), sourceDir: project });
            assert.equal(copy.report.files, 3, out + ', ' + pass);
            assert.equal(fs.existsSync(path.join(copy.dir, 'left-over')), false, 'an earlier copy is replaced as a whole');
            fs.writeFileSync(path.join(copy.dir, 'left-over'), '');
        }
    }
    assert.equal(outputProblem(path.join(dir, 'project-2'), project), '', 'a folder whose name starts with the project name is not inside it');
});

test('the command refuses unclear arguments before it writes anything', () => {
    const cases = [[], ['--out'], ['x_acme_iau', '--out'], ['x_acme_iau', '--out='], ['--bogus', 'x_acme_iau'], ['x_acme_iau', 'x_other_iau'], [DEFAULT_SCOPE], ['acme'], ['x_acme_iau', '--release', '--no-build']];
    for (const args of cases) {
        const run = spawnSync(process.execPath, [path.join(__dirname, '../tools/retarget.js'), ...args], { encoding: 'utf8' });
        assert.equal(run.status, 1, args.join(' '));
        assert.match(run.stderr, /^retarget: /, args.join(' '));
        assert.equal(run.stdout, '');
    }
});

test('options may come before the scope', (t) => {
    const { dir } = smallProject(t);
    const out = path.join(dir, 'copy');
    const run = spawnSync(process.execPath, [path.join(__dirname, '../tools/retarget.js'), '--out', out, '--no-build', 'x_acme_iau'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'now.config.json'), 'utf8')).scope, 'x_acme_iau');
});

test('the default scope needs no copy', () => {
    const result = retargetProject(DEFAULT_SCOPE);
    assert.equal(result.loader, 'iau_loader');
    assert.equal(result.report.files, 0);
});

test('release files re-targeted in the browser get the same record ids as a re-targeted build', { skip: !fs.existsSync(path.join(__dirname, '../release')) && 'no release/ yet (npm run release)' }, () => {
    const releaseDir = path.join(__dirname, '../release');
    const files = fs.readdirSync(releaseDir).filter((name) => name.endsWith('.xml')).map((name) => ({ name, text: fs.readFileSync(path.join(releaseDir, name), 'utf8') }));
    const result = core.retargetReleaseFiles(files, { from: DEFAULT_SCOPE, loader: 'iau_loader', to: 'x_acme_iau' });
    for (const file of result) {
        assert.ok(!file.text.includes(DEFAULT_SCOPE), file.name + ' still names ' + DEFAULT_SCOPE);
        assert.ok(!file.name.includes(DEFAULT_SCOPE));
    }
    const batch = result.find((file) => file.name.endsWith('_batch.xml')).text;
    for (const id of appIds()) {
        if (!batch.includes(core.newId('x_acme_iau', id)) && files.some((file) => file.text.includes(id))) assert.fail('record ' + id + ' did not get its new id');
    }
    assert.match(batch, /\[x_acme_iau\]<\/name>/, 'update set names carry the scope');
});

test('a git repository is never replaced, also when it is an earlier copy or a build folder', (t) => {
    const { dir, project, write } = smallProject(t);
    write('copy/package.json', JSON.stringify({ name: 'instance-administrator-utilities', servicenow: { retargetedFrom: DEFAULT_SCOPE } }));
    assert.equal(outputProblem(path.join(dir, 'copy'), project), '');
    write('copy/.git/HEAD', 'ref');
    write('worktree/.git', 'gitdir: elsewhere');
    write('project/.iau/builds/x_acme_iau/.git/HEAD', 'ref');
    for (const folder of ['copy', 'worktree', 'project/.iau/builds/x_acme_iau']) {
        const outDir = path.join(dir, folder);
        assert.throws(() => retargetProject('x_acme_iau', { outDir, sourceDir: project }), /git repository/, folder);
        assert.ok(fs.existsSync(path.join(outDir, '.git')), folder);
    }
});

test('another letter case is the same folder where the disk says so', (t) => {
    const { dir, project, write } = smallProject(t);
    if (!fs.existsSync(path.join(dir, 'PROJECT'))) return t.skip('this disk tells letter cases apart');
    // An earlier copy as the project: the case in which a wrong comparison would delete it.
    write('project/package.json', JSON.stringify({ name: 'instance-administrator-utilities', servicenow: { scope: DEFAULT_SCOPE, retargetedFrom: DEFAULT_SCOPE } }));
    for (const [outDir, sourceDir] of [['PROJECT', 'project'], ['project', 'PROJECT'], ['PROJECT/src', 'project'], ['Project/new/folder', 'project']]) {
        assert.throws(() => retargetProject('x_acme_iau', { outDir: path.join(dir, outDir), sourceDir: path.join(dir, sourceDir) }), /must not be/, outDir);
        assert.ok(fs.existsSync(path.join(project, 'now.config.json')), outDir);
    }
});
