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

/**
 * Writes a copy of the project under the given scope and returns its folder. For the project's
 * own scope there is nothing to change: the project itself is returned.
 * @returns {{ dir: string, scope: string, loader: string, report: { files: number, scope: number, ids: number } }}
 */
function retargetProject(scope, { outDir = workspaceFor(scope), sourceDir = root } = {}) {
    if (scope === DEFAULT_SCOPE) return { dir: sourceDir, scope, loader: DEFAULT_LOADER, report: { files: 0, scope: 0, ids: 0 } };
    const problem = core.scopeProblem(scope);
    if (problem) throw new Error(problem);
    const resolvedOut = path.resolve(outDir);
    if (resolvedOut === sourceDir || sourceDir.startsWith(resolvedOut + path.sep)) throw new Error('The output folder must not be the project or one of its parents.');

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

module.exports = { retargetProject, workspaceFor, appIds, DEFAULT_SCOPE, DEFAULT_LOADER, root };
