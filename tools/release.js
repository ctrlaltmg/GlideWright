#!/usr/bin/env node
/**
 * release: builds the app and writes the release files in release/, for people who install
 * without the SDK (System Update Sets > Retrieved Update Sets > Import Update Set from XML):
 *
 *   Instance_Administrator_Utilities_<v>_batch.xml          the app and the global loader, one file
 *   Instance_Administrator_Utilities_<v>.xml                the app only
 *   Instance_Administrator_Utilities_Global_loader_<v>.xml  the global loader only
 *   instance_administrator_utilities_<v>.zip                the SDK's own package (now-sdk pack)
 *   retarget.html                                           puts the XML files under another scope, in the browser
 *   README.md                                               what each file is, with SHA-256 checksums
 *   SHA256SUMS                                              the checksums, for shasum -a 256 -c SHA256SUMS
 *
 * The update sets hold exactly the records now-sdk build writes to dist/app, so an XML install
 * and an SDK install give the same app. Their own ids derive from the scope and the version, so
 * building the same release twice gives the same files (apart from dates).
 *
 * Usage:  npm run release
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { sdk } = require('./lib/sdk');
const { globalRecordIds } = require('./lib/release-ids');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const config = JSON.parse(fs.readFileSync(path.join(root, 'now.config.json'), 'utf8'));
const VERSION = pkg.version;
const SCOPE = config.scope;
const APP_ID = config.scopeId;
const APP_NAME = config.name;
const LOADER = pkg.servicenow.loader;
const SUFFIX = pkg.servicenow.retargetedFrom ? ' [' + SCOPE + ']' : '';
const outDir = path.join(root, 'release');

/* ---------- Build ---------- */

execFileSync(process.execPath, [path.join(root, 'tools/build.js')], { cwd: root, stdio: 'inherit' });

/* ---------- Helpers ---------- */

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');
const escapeXml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const javaHash = (text) => { let hash = 0; for (let i = 0; i < text.length; i++) hash = (Math.imul(31, hash) + text.charCodeAt(i)) | 0; return hash; };
const now = new Date();
const stamp = now.toISOString().slice(0, 19).replace('T', ' ');
const recordedAt = now.getTime().toString(16) + '0000001';

const TYPES = {
    sys_app: 'Application', sys_app_application: 'Application Menu', sys_app_module: 'Module', sys_atf_step: 'Test Step',
    sys_atf_test: 'Test', sys_atf_test_suite: 'Test Suite', sys_atf_test_suite_test: 'Test Suite Test', sys_embedded_help_role: 'Embedded Help Role',
    sys_module: 'Module', sys_properties: 'System Property', sys_script_include: 'Script Include', sys_ui_page: 'UI Page', sys_ui_script: 'UI Script',
    sys_user_role: 'Role', sys_user_role_contains: 'Contained Role', sys_ws_definition: 'Scripted REST API', sys_ws_operation: 'Scripted REST Resource'
};

/** Table, sys_id and a readable name of one record_update document. */
function describe(record) {
    // record_update usually names its table; the SDK's sys_module records do not, so the first
    // element after it is the table.
    const table = record.match(/<record_update[^>]*table="([^"]+)"/)?.[1] ?? record.match(/<record_update[^>]*>\s*<([a-z0-9_]+) action=/)?.[1];
    const body = record.match(new RegExp('<' + table + ' action="[^"]*"[^>]*>([\\s\\S]*?)</' + table + '>'))?.[1] ?? '';
    const sysId = body.match(/<sys_id>([0-9a-f]{32})<\/sys_id>/)?.[1];
    if (!table || !sysId) throw new Error('Not a record: ' + record.slice(0, 160));
    const field = (name) => body.match(new RegExp('<' + name + '(?: [^>]*)?>(?:<!\\[CDATA\\[)?([^<\\]]{1,120})'))?.[1];
    return { table, sysId, name: field('name') || field('title') || field('endpoint') || field('display_name') || sysId };
}

function remoteSet({ sysId, name, description, application, applicationName, applicationScope, applicationVersion, parent, state }) {
    return [
        '<sys_remote_update_set action="INSERT_OR_UPDATE">',
        '<application display_value="' + escapeXml(applicationName) + '">' + application + '</application>',
        '<application_name>' + escapeXml(applicationName) + '</application_name>',
        '<application_scope>' + applicationScope + '</application_scope>',
        applicationVersion ? '<application_version>' + applicationVersion + '</application_version>' : '<application_version/>',
        '<collisions/>', '<commit_date/>', '<deleted/>',
        '<description>' + escapeXml(description) + '</description>',
        '<inserted/>',
        '<name>' + escapeXml(name) + '</name>',
        '<origin_sys_id/>',
        parent ? '<parent display_value="' + escapeXml(parent.name) + '">' + parent.sysId + '</parent>' : '<parent display_value=""/>',
        '<release_date/>',
        parent ? '<remote_base_update_set display_value="' + escapeXml(parent.name) + '">' + parent.sysId + '</remote_base_update_set>' : '<remote_base_update_set display_value=""/>',
        '<remote_parent_id/>',
        '<remote_sys_id>' + md5(sysId + ':remote') + '</remote_sys_id>',
        '<state>' + state + '</state>',
        '<summary/>', '<sys_class_name>sys_remote_update_set</sys_class_name>',
        '<sys_created_by>admin</sys_created_by>', '<sys_created_on>' + stamp + '</sys_created_on>',
        '<sys_id>' + sysId + '</sys_id>', '<sys_mod_count>0</sys_mod_count>',
        '<sys_updated_by>admin</sys_updated_by>', '<sys_updated_on>' + stamp + '</sys_updated_on>',
        '<update_set display_value=""/>', '<update_source display_value=""/>', '<updated/>',
        '</sys_remote_update_set>'
    ].join('\n');
}

function updateEntry(record, { set, application, applicationName }) {
    const { table, sysId, name } = describe(record);
    const updateName = table + '_' + sysId;
    const hash = javaHash(record);
    const guid = md5(set.sysId + ':' + updateName + ':' + hash);
    // A record the app no longer has (for example a removed property) is sent as a DELETE, so
    // committing the update set removes it from an instance that has an older version.
    const action = new RegExp('<' + table + ' action="DELETE"').test(record) ? 'DELETE' : 'INSERT_OR_UPDATE';
    return [
        '<sys_update_xml action="INSERT_OR_UPDATE">',
        '<action>' + action + '</action>',
        '<application display_value="' + escapeXml(applicationName) + '">' + application + '</application>',
        '<category>customer</category>', '<comments/>',
        '<name>' + updateName + '</name>',
        '<payload>' + escapeXml(record) + '</payload>',
        '<payload_hash>' + hash + '</payload_hash>',
        '<remote_update_set display_value="' + escapeXml(set.name) + '">' + set.sysId + '</remote_update_set>',
        '<replace_on_upgrade>false</replace_on_upgrade>',
        '<sys_created_by>admin</sys_created_by>', '<sys_created_on>' + stamp + '</sys_created_on>',
        '<sys_id>' + md5(set.sysId + ':' + updateName) + '</sys_id>',
        '<sys_mod_count>0</sys_mod_count>',
        '<sys_recorded_at>' + recordedAt + '</sys_recorded_at>',
        '<sys_updated_by>admin</sys_updated_by>', '<sys_updated_on>' + stamp + '</sys_updated_on>',
        '<table/>',
        '<target_name>' + escapeXml(name) + '</target_name>',
        '<type>' + escapeXml(TYPES[table] || table) + '</type>',
        '<update_domain>global</update_domain>',
        '<update_guid>' + guid + '</update_guid>',
        '<update_guid_history>' + guid + ':' + hash + '</update_guid_history>',
        '<update_set display_value=""/>', '<view/>',
        '</sys_update_xml>'
    ].join('\n');
}

const unload = (parts) => '<?xml version="1.0" encoding="UTF-8"?><unload unload_date="' + stamp + '">\n' + parts.join('\n') + '\n</unload>\n';

/* ---------- The records ---------- */

const dist = path.join(root, 'dist/app');
const read = (file) => fs.readFileSync(file, 'utf8').replace(/^<\?xml[^>]*\?>\s*/, '<?xml version="1.0" encoding="UTF-8"?>');
const appRecords = [
    ...fs.readdirSync(path.join(dist, 'scope')).map((file) => read(path.join(dist, 'scope', file))),
    ...fs.readdirSync(path.join(dist, 'update')).sort().map((file) => read(path.join(dist, 'update', file)))
];
// Records removed from the app since earlier versions: deleted when the update set is committed.
const deletionsDir = path.join(dist, 'author_elective_update');
const deletions = fs.existsSync(deletionsDir) ? fs.readdirSync(deletionsDir).sort().map((file) => read(path.join(deletionsDir, file))) : [];
appRecords.push(...deletions);
if (deletions.length) console.log('release: ' + deletions.length + ' removed records are deleted on commit: ' + deletions.map((record) => describe(record).table).join(', '));

// The loader is a global record, so it is not in the app: a UI Script record of its own, with a
// fixed sys_id per scope.
const { loader: LOADER_ID, helper: HELPER_ID } = globalRecordIds({ scope: SCOPE, retargeted: Boolean(pkg.servicenow.retargetedFrom) });
const loaderScript = fs.readFileSync(path.join(root, 'src/global', LOADER + '.js'), 'utf8');
const loaderRecord = [
    '<?xml version="1.0" encoding="UTF-8"?><record_update table="sys_ui_script"><sys_ui_script action="INSERT_OR_UPDATE">',
    '<active>true</active>',
    '<description>' + escapeXml('Loads the Instance Administrator Utilities app (' + SCOPE + ') on every page. Global UI Scripts must be in the global scope.') + '</description>',
    '<global>true</global>',
    '<ignore_in_now_experience>false</ignore_in_now_experience>',
    '<name>' + LOADER + '</name>',
    '<script>' + escapeXml(loaderScript) + '</script>',
    '<script_name>' + LOADER + '</script_name>',
    '<sys_class_name>sys_ui_script</sys_class_name>',
    '<sys_id>' + LOADER_ID + '</sys_id>',
    '<sys_name>' + LOADER + '</sys_name>',
    '<sys_package display_value="Global" source="global">global</sys_package>',
    '<sys_scope display_value="Global">global</sys_scope>',
    '<sys_update_name>sys_ui_script_' + LOADER_ID + '</sys_update_name>',
    '<ui_type>0</ui_type>',
    '<use_scoped_format>false</use_scoped_format>',
    '</sys_ui_script></record_update>'
].join('');

// The update set helper (us.add): a Global Script Include, as GlideUpdateManager2 is global only.
const HELPER = SCOPE + '_UpdateSets';
const helperRecord = [
    '<?xml version="1.0" encoding="UTF-8"?><record_update table="sys_script_include"><sys_script_include action="INSERT_OR_UPDATE">',
    '<access>public</access>',
    '<active>true</active>',
    '<api_name>global.' + HELPER + '</api_name>',
    '<client_callable>false</client_callable>',
    '<description>' + escapeXml('Adds records to the current update set for Instance Administrator Utilities (' + SCOPE + '), command us.add. GlideUpdateManager2 is allowed only in the global scope.') + '</description>',
    '<name>' + HELPER + '</name>',
    '<script>' + escapeXml(fs.readFileSync(path.join(root, 'src/global/iau_update_sets.js'), 'utf8')) + '</script>',
    '<sys_class_name>sys_script_include</sys_class_name>',
    '<sys_id>' + HELPER_ID + '</sys_id>',
    '<sys_name>' + HELPER + '</sys_name>',
    '<sys_package display_value="Global" source="global">global</sys_package>',
    '<sys_scope display_value="Global">global</sys_scope>',
    '<sys_update_name>sys_script_include_' + HELPER_ID + '</sys_update_name>',
    '</sys_script_include></record_update>'
].join('');

/* ---------- The update sets ---------- */

const ids = { batch: md5('iau-release:' + SCOPE + ':' + VERSION + ':batch'), app: md5('iau-release:' + SCOPE + ':' + VERSION + ':app'), loader: md5('iau-release:' + SCOPE + ':' + VERSION + ':loader') };
const names = {
    batch: APP_NAME + ' ' + VERSION + ' (app + global loader)' + SUFFIX,
    app: APP_NAME + ' ' + VERSION + SUFFIX,
    loader: APP_NAME + ' - Global loader ' + VERSION + SUFFIX
};
const descriptions = {
    batch: 'Batch for ' + APP_NAME + ' ' + VERSION + '. Children: the app update set and the global loader update set. Import, preview and commit this batch to install everything.',
    app: 'Technical names (Classic UI, Workspaces and portals), the current scope and update set in the header, test data for forms, a command palette and admin tools for ServiceNow administrators.',
    loader: 'The ' + LOADER + ' Global UI Script that loads the ' + APP_NAME + ' app (' + SCOPE + ') on every page, and the ' + HELPER + ' Global Script Include for us.add. Install after the app update set.'
};
const appSet = (parent, state) => remoteSet({ sysId: ids.app, name: names.app, description: descriptions.app, application: APP_ID, applicationName: APP_NAME, applicationScope: SCOPE, applicationVersion: VERSION, parent, state });
const loaderSet = (parent, state) => remoteSet({ sysId: ids.loader, name: names.loader, description: descriptions.loader, application: 'global', applicationName: 'Global', applicationScope: 'global', parent, state });
const appEntries = appRecords.map((record) => updateEntry(record, { set: { sysId: ids.app, name: names.app }, application: APP_ID, applicationName: APP_NAME }));
const loaderEntries = [loaderRecord, helperRecord].map((record) => updateEntry(record, { set: { sysId: ids.loader, name: names.loader }, application: 'global', applicationName: 'Global' }));
const parent = { sysId: ids.batch, name: names.batch };

const files = {
    ['Instance_Administrator_Utilities_' + VERSION + '_batch.xml']: unload([
        remoteSet({ sysId: ids.batch, name: names.batch, description: descriptions.batch, application: 'global', applicationName: 'Global', applicationScope: 'global', state: 'loaded' }),
        loaderSet(parent, 'in_hierarchy'),
        appSet(parent, 'in_hierarchy'),
        ...loaderEntries,
        ...appEntries
    ]),
    ['Instance_Administrator_Utilities_' + VERSION + '.xml']: unload([appSet(null, 'loaded'), ...appEntries]),
    ['Instance_Administrator_Utilities_Global_loader_' + VERSION + '.xml']: unload([loaderSet(null, 'loaded'), ...loaderEntries])
};

/* ---------- Write ---------- */

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(outDir, name), text);

// The SDK package, for now-sdk install or the application repository.
sdk(['pack']);
const targetDir = path.join(root, 'target');
const zip = fs.readdirSync(targetDir).find((file) => file.endsWith('.zip') && file.includes(VERSION.replace(/\./g, '_')));
if (!zip) throw new Error('now-sdk pack wrote no zip for ' + VERSION + ' in target/.');
fs.copyFileSync(path.join(targetDir, zip), path.join(outDir, zip));

// The browser page that re-targets the XML files (tools/retarget-page.html, with the core inlined).
const page = fs.readFileSync(path.join(root, 'tools/retarget-page.html'), 'utf8')
    .replace('/*__RETARGET_CORE__*/', () => fs.readFileSync(path.join(root, 'tools/lib/retarget-core.js'), 'utf8'))
    .replace(/__SCOPE__/g, SCOPE).replace(/__LOADER__/g, LOADER).replace(/__VERSION__/g, VERSION);
fs.writeFileSync(path.join(outDir, 'retarget.html'), page);

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, file))).digest('hex');
const listed = fs.readdirSync(outDir).filter((file) => file !== 'README.md').sort();
const describeFile = {
    ['Instance_Administrator_Utilities_' + VERSION + '_batch.xml']: '**Everything in one file**: the app and the global loader, as one update set batch (' + (appEntries.length + loaderEntries.length) + ' updates).',
    ['Instance_Administrator_Utilities_' + VERSION + '.xml']: 'The scoped app ' + SCOPE + ' only (' + appEntries.length + ' updates).',
    ['Instance_Administrator_Utilities_Global_loader_' + VERSION + '.xml']: 'The global records only: the ' + LOADER + ' UI Script and the ' + HELPER + ' Script Include.',
    [zip]: 'The SDK package (now-sdk pack): for now-sdk install or an application repository.',
    'retarget.html': 'Open it in a browser to put the XML files under your own scope (x_<vendor prefix>_iau) before you import them. Nothing is uploaded.'
};
// Two spaces between hash and name: the format shasum and sha256sum read.
fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), listed.map((file) => sha(file) + '  ' + file + '\n').join(''));
fs.writeFileSync(path.join(outDir, 'README.md'), [
    '# Release files: ' + APP_NAME + ' ' + VERSION,
    '',
    'Built from the source with `npm run release` (scope `' + SCOPE + '`). The easiest install is `npm run setup` from the repository: it picks your scope, installs, and runs the tests. To install without the SDK, import the batch file as described in [INSTALL.md](https://github.com/ctrlaltmg/GlideWright/blob/main/INSTALL.md).',
    '',
    '| File | Contents | SHA-256 |',
    '|---|---|---|',
    ...listed.map((file) => '| `' + file + '` | ' + (describeFile[file] || '') + ' | `' + sha(file) + '` |'),
    '',
    'Check the downloaded files, in their folder: `shasum -a 256 -c SHA256SUMS` (macOS, Linux) or `Get-FileHash <file>` (Windows PowerShell).',
    '',
    'Try it on a sub-production instance first.',
    ''
].join('\n'));

console.log('Release ' + VERSION + ' (' + SCOPE + ') in ' + path.relative(process.cwd(), outDir) + ':\n  ' + listed.join('\n  '));
