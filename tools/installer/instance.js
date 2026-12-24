/**
 * The installer's connection to the instance, through the ServiceNow SDK CLI and the login it
 * keeps (now-sdk auth). The installer never sees a password: the SDK asks for it and stores it.
 *
 * Scripts that read or change the instance run with now-sdk exec. Each one prints a single line
 * "IAU_RESULT {json}", which is read back from the command's output. Every method returns plain
 * data, so tests replace this module with a fake instance (test/installer.test.js).
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { sdk: runSdk } = require('../lib/sdk');

// The suite takes about 20 minutes; the SDK stops waiting after 15 unless told otherwise.
const SUITE_TIMEOUT_MS = 45 * 60 * 1000;
const MARKER = 'IAU_RESULT ';

/** Finds the IAU_RESULT line in a command's output, also inside a JSON envelope (-o json). */
function readResult(output) {
    const texts = [];
    const collect = (value) => {
        if (typeof value === 'string') texts.push(value);
        else if (Array.isArray(value)) value.forEach(collect);
        else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    try { collect(JSON.parse(output)); } catch { /* not an envelope */ }
    texts.push(output);
    for (const text of texts) {
        for (const line of String(text).split(/\r?\n/)) {
            const at = line.indexOf(MARKER);
            if (at < 0) continue;
            const json = line.slice(at + MARKER.length).trim();
            try { return JSON.parse(json); } catch { /* keep looking */ }
        }
    }
    return null;
}

/** A server script that runs body (ES5) and prints its result as IAU_RESULT. */
const wrap = (body) => [
    '(function () {',
    '    var result;',
    '    try {',
    '        result = (function () {', body, '        })();',
    '    } catch (e) { result = { error: String(e && e.message || e) }; }',
    '    gs.print("' + MARKER + '" + JSON.stringify(result));',
    '})();'
].join('\n');

/**
 * A server script that writes global records. New records take the user's current application,
 * not the scope the script runs in, so it switches to Global while it works and then restores the
 * previous application (if it still exists).
 */
const wrapGlobal = (body) => wrap([
    'var previousApp = gs.getCurrentApplicationId();',
    'gs.setCurrentApplicationId("global");',
    'try {',
    '    return (function () {', body, '    })();',
    '} finally {',
    '    var app = new GlideRecord("sys_scope");',
    '    if (previousApp && previousApp !== "global" && app.get(previousApp)) gs.setCurrentApplicationId(previousApp);',
    '}'
].join('\n'));

/** The scripts, with their inputs written in as JSON. */
const SCRIPTS = {
    probe: (input) => wrap([
        'var input = ' + JSON.stringify(input) + ';',
        'var out = {',
        '    instanceName: gs.getProperty("instance_name"),',
        '    url: gs.getProperty("glide.servlet.uri"),',
        '    build: gs.getProperty("glide.buildname"),',
        '    vendorPrefix: gs.getProperty("glide.appcreator.company.code") || "",',
        '    user: gs.getUserName(),',
        '    admin: gs.hasRole("admin"),',
        '    atfEnabled: gs.getProperty("sn_atf.runner.enabled", "true") !== "false",',
        '    cicd: false, apps: [], loaders: []',
        '};',
        'var cicd = new GlideRecord("sys_scope"); cicd.addQuery("scope", "sn_cicd"); cicd.setLimit(1); cicd.query(); out.cicd = cicd.hasNext();',
        'var app = new GlideRecord("sys_scope");',
        'app.addQuery("scope", "IN", input.scopes.join(",")).addOrCondition("name", input.appName);',
        'app.query();',
        'while (app.next()) out.apps.push({ scope: app.getValue("scope"), name: app.getValue("name"), version: app.getValue("version"), sysId: app.getUniqueValue(), table: app.getValue("sys_class_name") });',
        'var loader = new GlideRecord("sys_ui_script");',
        'loader.addQuery("sys_scope", "global"); loader.addQuery("global", true); loader.addQuery("script", "CONTAINS", "loadInstanceAdminUtilities");',
        'loader.query();',
        'while (loader.next()) out.loaders.push({ name: loader.getValue("name"), sysId: loader.getUniqueValue(), active: loader.getValue("active") === "1" || loader.getValue("active") === "true" });',
        'return out;'
    ].join('\n')),

    installLoader: (input) => wrapGlobal([
        'var input = ' + JSON.stringify(input) + ';',
        'var gr = new GlideRecord("sys_ui_script");',
        'gr.addQuery("name", input.name); gr.addQuery("sys_scope", "global"); gr.query();',
        'var created = !gr.next();',
        // On current releases a UI Script's name is built from script_name.
        'if (created) { gr.initialize(); gr.setValue("script_name", input.name); gr.setValue("name", input.name); }',
        'var changed = created || gr.getValue("script") !== input.script || gr.getValue("active") !== "1";',
        'gr.setValue("script", input.script);',
        'gr.setValue("description", input.description);',
        'gr.setValue("global", true); gr.setValue("active", true); gr.setValue("ui_type", 0);',
        'var id = created ? gr.insert() : (changed ? gr.update() : gr.getUniqueValue());',
        'if (!id) return { error: "Could not save the UI Script " + input.name };',
        'var saved = new GlideRecord("sys_ui_script");',
        'if (!saved.get(gr.getUniqueValue()) || saved.getValue("name") !== input.name || saved.getValue("sys_scope") !== "global") {',
        '    return { error: "The UI Script was saved as \\"" + saved.getValue("name") + "\\" in scope " + saved.getValue("sys_scope") + ", not as " + input.name + " in global" };',
        '}',
        // The update set helper (us.add): a Global Script Include callable from the app's scope.
        'var helper = null;',
        'if (input.helper) {',
        '    var si = new GlideRecord("sys_script_include");',
        '    si.addQuery("name", input.helper.name); si.addQuery("sys_scope", "global"); si.query();',
        '    var siCreated = !si.next();',
        '    if (siCreated) { si.initialize(); si.setValue("name", input.helper.name); }',
        '    var siChanged = siCreated || si.getValue("script") !== input.helper.script || si.getValue("active") !== "1" || si.getValue("access") !== "public";',
        '    si.setValue("script", input.helper.script);',
        '    si.setValue("api_name", "global." + input.helper.name);',
        '    si.setValue("description", input.helper.description);',
        '    si.setValue("access", "public"); si.setValue("active", true); si.setValue("client_callable", false);',
        '    var siId = siCreated ? si.insert() : (siChanged ? si.update() : si.getUniqueValue());',
        '    if (!siId) return { error: "Could not save the Script Include " + input.helper.name };',
        '    helper = { created: siCreated, changed: siChanged, sysId: si.getUniqueValue() };',
        '}',
        'return { created: created, changed: changed, sysId: gr.getUniqueValue(), helper: helper };'
    ].join('\n')),

    loadInPortals: (input) => wrapGlobal([
        'var input = ' + JSON.stringify(input) + ';',
        'var loader = new GlideRecord("sys_ui_script");',
        'loader.addQuery("name", input.loader); loader.addQuery("sys_scope", "global"); loader.query();',
        'if (!loader.next()) return { error: "The loader " + input.loader + " is not installed." };',
        // Global UI Scripts must stay Desktop (a platform business rule), so portals load the
        // loader by its URL; the URL carries its last update, as browsers cache .jsdbx for a year.
        'var url = "/" + input.loader + ".jsdbx?c=" + String(loader.getValue("sys_updated_on")).replace(/\\D/g, "");',
        'var include = new GlideRecord("sp_js_include");',
        'include.addQuery("source", "url"); include.addQuery("url", "STARTSWITH", "/" + input.loader + ".jsdbx"); include.query();',
        'var includeId;',
        'if (include.next()) { if (include.getValue("url") !== url) { include.setValue("url", url); include.update(); } includeId = include.getUniqueValue(); }',
        'else { include.initialize(); include.setValue("display_name", input.loader); include.setValue("source", "url"); include.setValue("url", url); includeId = include.insert(); }',
        'var themes = {}, portal = new GlideRecord("sp_portal");',
        'portal.addNotNullQuery("theme"); portal.query();',
        'while (portal.next()) themes[portal.getValue("theme")] = true;',
        'var added = 0, total = 0;',
        'for (var theme in themes) {',
        '    total++;',
        '    var link = new GlideRecord("m2m_sp_theme_js_include");',
        '    link.addQuery("sp_theme", theme); link.addQuery("sp_js_include", includeId); link.query();',
        '    if (!link.hasNext()) { link.initialize(); link.setValue("sp_theme", theme); link.setValue("sp_js_include", includeId); link.setValue("order", 1000); link.insert(); added++; }',
        '}',
        'return { url: url, themes: total, added: added };'
    ].join('\n')),

    /** Read only: what the app put in the global scope and in portals, and whether the app is there. */
    globalParts: (input) => wrap([
        'var input = ' + JSON.stringify(input) + ';',
        'function list(table, query) { var out = [], gr = new GlideRecord(table); gr.addEncodedQuery(query); gr.query(); while (gr.next()) out.push({ sysId: gr.getUniqueValue(), name: gr.getDisplayValue() }); return out; }',
        'var app = new GlideRecord("sys_app"); app.addQuery("scope", input.scope); app.query();',
        'var include = list("sp_js_include", "source=url^urlSTARTSWITH/" + input.loader + ".jsdbx");',
        'var links = include.length ? list("m2m_sp_theme_js_include", "sp_js_includeIN" + include.map(function (i) { return i.sysId; }).join(",")) : [];',
        'return {',
        '    instanceName: gs.getProperty("instance_name"),',
        '    app: app.next() ? { sysId: app.getUniqueValue(), version: app.getValue("version") } : null,',
        '    loader: list("sys_ui_script", "name=" + input.loader + "^sys_scope=global"),',
        '    helper: list("sys_script_include", "name=" + input.helper + "^sys_scope=global"),',
        '    portalInclude: include,',
        '    portalLinks: links',
        '};'
    ].join('\n')),

    /** Deletes the global loader, the update set helper and the portal include with its theme links. */
    removeGlobalParts: (input) => wrapGlobal([
        'var input = ' + JSON.stringify(input) + ';',
        'var removed = {};',
        'function remove(key, table, ids) { removed[key] = 0; ids.forEach(function (id) { var gr = new GlideRecord(table); if (gr.get(id) && gr.deleteRecord()) removed[key]++; }); }',
        'remove("portalLinks", "m2m_sp_theme_js_include", input.portalLinks);',
        'remove("portalInclude", "sp_js_include", input.portalInclude);',
        'remove("helper", "sys_script_include", input.helper);',
        'remove("loader", "sys_ui_script", input.loader);',
        'return { removed: removed };'
    ].join('\n')),

    verify: (input) => wrap([
        'var input = ' + JSON.stringify(input) + ';',
        'var checks = [];',
        'function check(name, ok, detail) { checks.push({ name: name, ok: !!ok, detail: detail || "" }); }',
        'var app = new GlideRecord("sys_scope"); app.addQuery("scope", input.scope); app.query();',
        'var found = app.next();',
        'check("Application " + input.scope, found, found ? "version " + app.getValue("version") : "not found");',
        'if (found) check("Version " + input.version, app.getValue("version") === input.version, "installed: " + app.getValue("version"));',
        'input.scripts.forEach(function (name) {',
        '    var s = new GlideRecord("sys_ui_script"); s.addQuery("name", name); s.addActiveQuery(); s.query();',
        '    check("UI Script " + name, s.hasNext());',
        '});',
        'var loader = new GlideRecord("sys_ui_script"); loader.addQuery("name", input.loader); loader.addQuery("sys_scope", "global"); loader.addActiveQuery(); loader.query();',
        'check("Global loader " + input.loader, loader.next() && loader.getValue("global") === "1", "");',
        'if (input.helper) { var si = new GlideRecord("sys_script_include"); si.addQuery("name", input.helper); si.addQuery("sys_scope", "global"); si.addActiveQuery(); si.query(); check("Global helper " + input.helper, si.next() && si.getValue("access") === "public", "needed for us.add"); }',
        'var api = new GlideRecord("sys_ws_definition"); api.addQuery("namespace", input.scope); api.addQuery("service_id", "iau"); api.query();',
        'check("REST API /api/" + input.scope + "/iau", api.hasNext());',
        'var suite = new GlideRecord("sys_atf_test_suite"); suite.addQuery("name", input.suite); suite.query();',
        'var tests = 0; if (suite.next()) { var m = new GlideAggregate("sys_atf_test_suite_test"); m.addQuery("test_suite", suite.getUniqueValue()); m.addAggregate("COUNT"); m.query(); if (m.next()) tests = parseInt(m.getAggregate("COUNT"), 10); }',
        'check("ATF suite with " + input.tests + " tests", tests === input.tests, tests + " found");',
        'return { checks: checks, url: gs.getProperty("glide.servlet.uri") };'
    ].join('\n'))
};

/** Real instance, through the SDK. */
function createInstance({ auth, log = () => {}, sdk = runSdk } = {}) {
    const authArgs = auth ? ['--auth', auth] : [];

    function exec(name, input, { scope = 'global', reason } = {}) {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'iau-')), name + '.js');
        fs.writeFileSync(file, SCRIPTS[name](input));
        try {
            const run = sdk(['exec', '--file', file, '--scope', scope, '--reason', reason || ('Instance Administrator Utilities setup: ' + name), '-o', 'json', ...authArgs], { capture: true });
            const result = readResult(run.stdout) || readResult(run.stderr);
            if (!result) throw new Error('now-sdk exec gave no result for "' + name + '" (exit code ' + run.status + '):\n' + (run.stderr || run.stdout).slice(0, 800));
            if (result.error) throw new Error(name + ': ' + result.error);
            return result;
        } finally {
            fs.rmSync(path.dirname(file), { recursive: true, force: true });
        }
    }

    return {
        /** Saved SDK logins, as the SDK lists them (text). */
        listLogins() {
            const run = sdk(['auth', '--list'], { capture: true });
            return (run.stdout + run.stderr).trim();
        },
        /** Adds a login. The SDK asks for the user name and password itself. */
        addLogin(instanceUrl, alias) {
            sdk(['auth', '--add', instanceUrl, '--type', 'basic', ...(alias ? ['--alias', alias] : [])]);
        },
        probe(input) { return exec('probe', input, { reason: 'Instance Administrator Utilities setup: read-only checks' }); },
        installApp(projectDir) { sdk(['install', '--source', projectDir, ...authArgs], { cwd: projectDir }); },
        installLoader(input) { return exec('installLoader', input); },
        loadInPortals(input) { return exec('loadInPortals', input); },
        globalParts(input) { return exec('globalParts', input, { reason: 'Instance Administrator Utilities uninstall: read-only checks' }); },
        removeGlobalParts(input) { return exec('removeGlobalParts', input, { reason: 'Instance Administrator Utilities uninstall: remove the global parts' }); },
        verify(input) { return exec('verify', input, { reason: 'Instance Administrator Utilities setup: checks after install' }); },
        /** Runs the suite with the CI/CD API and waits. Returns the SDK's JSON result. */
        runSuite(suiteName) {
            const run = sdk(['cicd', 'testsuite', 'run', '--test-suite-name', suiteName, '--wait', '--poll-timeout', String(SUITE_TIMEOUT_MS), '-o', 'json', ...authArgs], { capture: true });
            let body = null;
            try { body = JSON.parse(run.stdout); } catch { /* not JSON */ }
            return { ok: run.status === 0, status: run.status, body, text: (run.stdout + run.stderr).trim() };
        },
        /** Opens a page in the default browser. */
        open(url) {
            const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
            const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
            try { spawn(command, args, { stdio: 'ignore', detached: true }).unref(); return true; } catch { return false; }
        },
        log
    };
}

module.exports = { createInstance, readResult, SCRIPTS, MARKER };
