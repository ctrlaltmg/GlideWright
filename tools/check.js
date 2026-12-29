/**
 * check: guards against the two ways ServiceNow silently breaks UI Scripts.
 *   1. A dollar sign followed by a brace is expanded by the .jsdbx processor.
 *   2. A literal script tag inside a UI Script is escaped when the record is saved.
 * It also syntax-checks every script. Usage: node tools/check.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const acorn = require('acorn');

const root = path.join(__dirname, '..');
const uiScripts = ['src/client/iau_command_palette.js', 'src/client/iau_docs_content.js', 'src/client/iau_diagnostics.js', 'src/client/iau_releases.js', 'src/client/iau_acorn.js', 'src/global/iau_loader.js'];
const serverScripts = ['src/server/IAUService.js', 'src/server/IAUSession.js', 'src/server/IAUGovernance.js', 'src/server/IAUReleases.js', 'src/global/iau_update_sets.js'];
/** Server modules (ES modules): the REST handlers. */
const moduleDir = path.join(root, 'src/server/modules');
const serverModules = fs.readdirSync(moduleDir).filter((f) => f.endsWith('.js')).map((f) => 'src/server/modules/' + f);
let failed = false;

for (const file of [...uiScripts, ...serverScripts]) {
    try {
        execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'pipe' });
    } catch (error) {
        failed = true;
        console.error('Syntax error in ' + file + '\n' + error.stderr);
    }
}
for (const file of serverModules) {
    try {
        acorn.parse(fs.readFileSync(path.join(root, file), 'utf8'), { ecmaVersion: 2021, sourceType: 'module' });
    } catch (error) {
        failed = true;
        console.error('Syntax error in ' + file + ': ' + error.message);
    }
}
for (const file of uiScripts) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    if (text.includes('$' + '{')) { failed = true; console.error(file + ': contains a dollar-brace sequence. Run npm run build.'); }
    if (/<script/i.test(text)) { failed = true; console.error(file + ': contains a literal script tag.'); }
}
console.log(failed ? 'Check failed.' : 'All checks passed.');
process.exit(failed ? 1 : 0);
