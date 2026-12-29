/**
 * Copies of this project under another scope, for npm run setup and npm run retarget.
 *
 * The app's record ids are the ids in src/fluent/generated/keys.ts (every record the build makes
 * has its key there) plus the app's own id (scopeId in now.config.json). The copy rewrites them,
 * the scope and the loader name with tools/lib/retarget-core.js, and shares node_modules with this
 * project, so building it needs no second npm install.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('./retarget-core');

const root = path.join(__dirname, '..', '..');
const pkg = require('../../package.json');
const DEFAULT_SCOPE = pkg.servicenow.scope;
const DEFAULT_LOADER = pkg.servicenow.loader;

/** Folders that are never copied: outputs, dependencies, other versions, local state. */
const SKIP = new Set(['node_modules', '.git', '.iau', 'dist', 'target', 'build', 'release', '@types', '.DS_Store']);
const TEXT = /\.(js|ts|json|html|css|md|txt|xml|yml|yaml)$|^\.gitignore$|^LICENSE$/;

/** The record ids of the app in a project folder. */
function appIds(projectDir = root) {
    const keys = fs.readFileSync(path.join(projectDir, 'src/fluent/generated/keys.ts'), 'utf8');
    const ids = new Set([...keys.matchAll(/\bid: '([0-9a-f]{32})'/g)].map((match) => match[1]));
    ids.add(JSON.parse(fs.readFileSync(path.join(projectDir, 'now.config.json'), 'utf8')).scopeId);
    return ids;
}

function listFiles(dir, base = dir) {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...listFiles(full, base));
        else if (entry.isFile()) files.push(path.relative(base, full));
    }
    return files;
}

/** The folder npm run setup builds a scope in. */
const workspaceFor = (scope) => path.join(root, '.iau', 'builds', scope);

/** True for the folder itself and everything in it. */
const inside = (dir, parent) => dir === parent || dir.startsWith(parent + path.sep);

/**
 * Why a folder must not be replaced by a copy, or ''. The copy starts by deleting the folder, so
 * only a new or empty folder, an earlier copy, or a build folder of setup will do.
 */
function outputProblem(outDir, sourceDir) {
    if (fs.existsSync(path.join(outDir, '.git'))) return outDir + ' is a git repository. Nothing was deleted: choose a new or empty folder.';
    if (inside(sourceDir, outDir)) return 'The output folder must not be the project or one of its parents.';
    const builds = path.join(sourceDir, '.iau', 'builds');
    if (inside(outDir, builds) && outDir !== builds) return '';
    if (inside(outDir, sourceDir)) return 'The output folder must not be inside the project (only .iau/builds is).';
    const stat = fs.statSync(outDir, { throwIfNoEntry: false });
    if (!stat) return '';
    if (!stat.isDirectory()) return outDir + ' is a file, not a folder.';
    if (!fs.readdirSync(outDir).length) return '';
    let earlier = null;
    try { earlier = JSON.parse(fs.readFileSync(path.join(outDir, 'package.json'), 'utf8')); } catch { /* not a copy of this project */ }
    return earlier?.name === pkg.name && earlier.servicenow?.retargetedFrom ? '' : outDir + ' is not empty and is not an earlier copy of this project. Nothing was deleted: choose a new or empty folder.';
}

/**
 * The real path of a folder that may not exist yet, so a link cannot hide where it is. Only the
 * native version also gives the letter case on the disk: where case does not count, "/Project" and
 * "/project" are one folder, and these paths are compared as text.
 */
function realFolder(dir) {
    const resolved = path.resolve(dir);
    if (fs.existsSync(resolved)) return fs.realpathSync.native(resolved);
    const parent = path.dirname(resolved);
    return parent === resolved ? resolved : path.join(realFolder(parent), path.basename(resolved));
}

/**
 * Writes a copy of the project under the given scope and returns its folder. For the project's
 * own scope there is nothing to change: the project itself is returned.
 * @returns {{ dir: string, scope: string, loader: string, report: { files: number, scope: number, ids: number } }}
 */
function retargetProject(scope, { outDir = workspaceFor(scope), sourceDir = root } = {}) {
    if (scope === DEFAULT_SCOPE) return { dir: sourceDir, scope, loader: DEFAULT_LOADER, report: { files: 0, scope: 0, ids: 0 } };
    const problem = core.scopeProblem(scope);
    if (problem) throw new Error(problem);
    const resolvedOut = realFolder(outDir);
    const refused = outputProblem(resolvedOut, realFolder(sourceDir));
    if (refused) throw new Error(refused);

    const rewrite = core.rewriter({ from: DEFAULT_SCOPE, to: scope, loader: DEFAULT_LOADER, ids: appIds(sourceDir) });
    const loader = scope + '_loader';
    // Start clean, so files removed from the project do not linger in the copy.
    fs.rmSync(resolvedOut, { recursive: true, force: true });
    let files = 0;
    for (const relative of listFiles(sourceDir)) {
        const destination = path.join(resolvedOut, rewrite(relative));
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        const source = path.join(sourceDir, relative);
        if (TEXT.test(path.basename(relative))) {
            let text = rewrite(fs.readFileSync(source, 'utf8'));
            if (relative === 'package.json') {
                const copy = JSON.parse(text);
                copy.servicenow = { ...copy.servicenow, scope, loader, retargetedFrom: DEFAULT_SCOPE };
                text = JSON.stringify(copy, null, 4) + '\n';
            }
            fs.writeFileSync(destination, text);
        } else {
            fs.copyFileSync(source, destination);
        }
        files++;
    }
    const modules = path.join(sourceDir, 'node_modules');
    if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(resolvedOut, 'node_modules'), 'junction');
    return { dir: resolvedOut, scope, loader, report: { files, scope: rewrite.counts.scope, ids: rewrite.counts.ids } };
}

module.exports = { retargetProject, outputProblem, workspaceFor, appIds, DEFAULT_SCOPE, DEFAULT_LOADER, root };
