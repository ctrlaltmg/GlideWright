/**
 * iau_diagnostics (UI Script, scope x_iau_app, not global)
 *
 * The Diagnostics page (UI Page x_iau_app_diagnostics.do), opened from the palette:
 *   log.scan [hours]     Errors tab: the system log and other error sources, grouped by error,
 *                        ranked by criticality, with the likely cause and how to fix it.
 *   lint                 Code tab for one record: its scripts checked for common mistakes.
 *   lint.app [scope]     Code tab for an application: every script of the scope.
 *   field.who <field>    Field tab: everything that sets, controls or reads a field.
 *
 * Everything runs in the browser with the user's own session (Table API), so the user sees only
 * what their ACLs allow. Nothing is sent anywhere else and nothing is changed on the instance.
 *
 * The rules (lintScript, analyzeLogEntries, classifyFieldUse) have no DOM or instance access, so
 * test/diagnostics.test.js runs them in node: this file also works as a CommonJS module.
 *
 * Two things ServiceNow breaks in UI Scripts are avoided on purpose: a dollar sign followed by a
 * brace (expanded by the .jsdbx processor) and a literal script tag (escaped on save).
 */
(function iauDiagnostics(root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
        return;
    }
    root.IAUDiagnostics = api;
    function mount() { if (document.getElementById('iau-diagnostics-root')) api.startPage(); }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mount);
    } else {
        mount();
    }
})(typeof window !== 'undefined' ? window : this, function diagnosticsFactory() {
    'use strict';

    var APP_SCOPE = 'x_iau_app';
    var PAGE_PATH = '/' + APP_SCOPE + '_diagnostics.do';
    var SYS_ID = /^[0-9a-f]{32}$/;
    var IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

    /* ====================================================================== *
     * 1. Reading code: comments and strings masked, positions kept
     * ====================================================================== */

    /** Characters after which a slash starts a regular expression, not a division. */
    var REGEX_BEFORE = '(,=:[!&|?{};+-*%<>~^';

    /**
     * Offset of the slash that ends the regular expression starting at `start`, or -1 when the
     * line ends first (then the slash was a division). A slash inside [...] does not end it.
     */
    function regexEnd(text, start) {
        var inClass = false;
        for (var j = start + 1; j < text.length && text[j] !== '\n'; j++) {
            var ch = text[j];
            if (ch === '\\') {
                j++;
            } else if (ch === '[') {
                inClass = true;
            } else if (ch === ']') {
                inClass = false;
            } else if (ch === '/' && !inClass) {
                return j;
            }
        }
        return -1;
    }

    /**
     * Two copies of the code with the same length and line breaks: `masked` has comments and the
     * contents of strings and regular expressions blanked (the quotes stay), `plain` has only the
     * comments blanked. Rules search `masked`, then read string values from `plain`. `texts` has the
     * ranges of the strings and template literals that span lines.
     * @param {string} code
     * @returns {{ masked: string, plain: string, texts: number[][] }}
     */
    function maskCode(code) {
        var text = String(code || '');
        var masked = text.split('');
        var plain = text.split('');
        var n = text.length;
        var i = 0;
        var last = '';
        var lastWord = '';
        var texts = [];
        function blank(at, both) {
            if (text[at] === '\n') return;
            masked[at] = ' ';
            if (both) plain[at] = ' ';
        }
        while (i < n) {
            var c = text[i];
            var d = text[i + 1];
            if (c === '/' && d === '/') {
                while (i < n && text[i] !== '\n') { blank(i, true); i++; }
                continue;
            }
            if (c === '/' && d === '*') {
                blank(i, true); blank(i + 1, true); i += 2;
                while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { blank(i, true); i++; }
                if (i < n) { blank(i, true); blank(i + 1, true); i += 2; }
                continue;
            }
            if (c === '"' || c === "'" || c === '`') {
                var quote = c;
                var from = ++i;
                var lines = false;
                // Blank the contents; a backslash and the character it escapes go together.
                while (i < n && text[i] !== quote && !(text[i] === '\n' && quote !== '`')) {
                    var escaped = text[i] === '\\' && i + 1 < n;
                    if (text[i] === '\n' || (escaped && text[i + 1] === '\n')) lines = true;
                    blank(i);
                    if (escaped) blank(i + 1);
                    i += escaped ? 2 : 1;
                }
                if (lines) texts.push([from, i]);
                i++;
                last = 'a';
                lastWord = '';
                continue;
            }
            if (c === '/' && (last === '' || REGEX_BEFORE.indexOf(last) > -1 || lastWord === 'return' || lastWord === 'typeof')) {
                var j = regexEnd(text, i);
                if (j > -1) {
                    for (var k = i + 1; k < j; k++) blank(k);
                    i = j + 1;
                    last = 'a';
                    lastWord = '';
                    continue;
                }
            }
            if (/[A-Za-z0-9_$]/.test(c)) {
                lastWord = /[A-Za-z0-9_$]/.test(text[i - 1] || '') ? lastWord + c : c;
                last = c;
            } else if (!/\s/.test(c)) {
                last = c;
                lastWord = '';
            }
            i++;
        }
        return { masked: masked.join(''), plain: plain.join(''), texts: texts };
    }

    /** The closing bracket of every opening one, found in one pass and kept for the last text asked about. */
    var brackets = { text: '', ends: [] };
    function bracketEnds(masked) {
        if (brackets.text === masked) return brackets.ends;
        var openers = { ')': [], '}': [], ']': [] };
        var closerOf = { '(': ')', '{': '}', '[': ']' };
        var ends = [];
        for (var i = 0; i < masked.length; i++) {
            var c = masked[i];
            if (closerOf[c]) openers[closerOf[c]].push(i);
            else if (openers[c] && openers[c].length) ends[openers[c].pop()] = i;
        }
        brackets = { text: masked, ends: ends };
        return ends;
    }

    /** Offset of the bracket that closes the one at `open`, or -1. */
    function closingBracket(masked, open) {
        var end = bracketEnds(masked)[open];
        return end === undefined ? -1 : end;
    }

    /** Splits the arguments of a call at depth 0. `open` is the offset of "(". */
    function callArguments(masked, plain, open) {
        var close = closingBracket(masked, open);
        if (close < 0) return { args: [], close: -1 };
        var args = [];
        var depth = 0;
        var start = open + 1;
        for (var i = open + 1; i < close; i++) {
            var c = masked[i];
            if (c === '(' || c === '[' || c === '{') depth++;
            else if (c === ')' || c === ']' || c === '}') depth--;
            else if (c === ',' && depth === 0) {
                args.push({ masked: masked.slice(start, i), plain: plain.slice(start, i), at: start });
                start = i + 1;
            }
        }
        if (masked.slice(start, close).trim() || args.length) args.push({ masked: masked.slice(start, close), plain: plain.slice(start, close), at: start });
        return { args: args, close: close };
    }

    /** The value of a string literal argument ('incident'), or null when it is not one. */
    function literalValue(arg) {
        if (!arg) return null;
        var match = /^\s*(['"])([^'"\\]*)\1\s*$/.exec(arg.plain);
        return match ? match[2] : null;
    }

    function lineStarts(text) {
        var starts = [0];
        for (var i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
        return starts;
    }

    function lineAt(starts, offset) {
        var low = 0;
        var high = starts.length - 1;
        while (low < high) {
            var mid = (low + high + 1) >> 1;
            if (starts[mid] <= offset) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return low + 1;
    }

    function escapeRegExp(text) {
        return String(text).replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    }

    /* ====================================================================== *
     * 2. The linter
     * ====================================================================== */

    /**
     * Where each kind of script lives, and where it runs.
     * kind: server, client, or mixed (a UI action with "Client" checked holds both).
     */
    var SCRIPT_TABLES = Object.freeze({
        sys_script: { label: 'Business rule', name: 'name', table: 'collection', fields: [{ field: 'script', kind: 'server' }], extra: 'when,order,collection' },
        sys_script_include: { label: 'Script include', name: 'name', fields: [{ field: 'script', kind: 'server' }] },
        sys_script_client: { label: 'Client script', name: 'name', table: 'table', fields: [{ field: 'script', kind: 'client' }], extra: 'type,table,ui_type' },
        sys_ui_action: { label: 'UI action', name: 'name', table: 'table', fields: [{ field: 'script', kind: 'server' }, { field: 'client_script_v2', kind: 'client' }], extra: 'client,table' },
        sys_ui_policy: { label: 'UI policy', name: 'short_description', table: 'table', fields: [{ field: 'script_true', kind: 'client' }, { field: 'script_false', kind: 'client' }] },
        sys_ui_script: { label: 'UI script', name: 'name', fields: [{ field: 'script', kind: 'browser' }] },
        sys_ui_page: { label: 'UI page', name: 'name', fields: [{ field: 'client_script', kind: 'browser' }, { field: 'processing_script', kind: 'server' }] },
        sp_widget: { label: 'Portal widget', name: 'name', fields: [{ field: 'script', kind: 'server' }, { field: 'client_script', kind: 'browser' }, { field: 'link', kind: 'browser' }] },
        sysauto_script: { label: 'Scheduled script', name: 'name', fields: [{ field: 'script', kind: 'server' }] },
        sys_script_fix: { label: 'Fix script', name: 'name', fields: [{ field: 'script', kind: 'server' }] },
        sys_ws_operation: { label: 'Scripted REST resource', name: 'name', fields: [{ field: 'operation_script', kind: 'server' }] },
        sysevent_script_action: { label: 'Script action', name: 'name', fields: [{ field: 'script', kind: 'server' }] },
        sys_transform_script: { label: 'Transform script', name: 'sys_id', fields: [{ field: 'script', kind: 'server' }] },
        sys_transform_map: { label: 'Transform map', name: 'name', fields: [{ field: 'script', kind: 'server' }] },
        sys_script_email: { label: 'Email script', name: 'name', fields: [{ field: 'script', kind: 'server' }] },
        sys_processor: { label: 'Processor', name: 'name', fields: [{ field: 'script', kind: 'server' }] },
        sys_security_acl: { label: 'ACL', name: 'name', fields: [{ field: 'script', kind: 'server' }], extra: 'operation' }
    });

    /** Tables that extend a script table and keep its script fields. */
    var SCRIPT_TABLE_PARENT = Object.freeze({ catalog_script_client: 'sys_script_client', sys_script_ajax: 'sys_script_include' });
    function scriptTableOf(table) { return SCRIPT_TABLE_PARENT[table] || table; }

    /** Where a script field runs. The script of a UI action with "Client" checked holds client and server code. */
    function scriptKind(table, field, client) {
        return field.kind === 'server' && table === 'sys_ui_action' && field.field === 'script' && String(client) === 'true' ? 'mixed' : field.kind;
    }

    var SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };

    /**
     * Each rule: what it finds, why it matters and what to do instead.
     * kinds: where the rule applies (server, client, browser, mixed); none means everywhere.
     */
    var LINT_RULES = Object.freeze({
        'current-update': {
            severity: 'error', kinds: ['server'],
            title: 'current.update() in a business rule',
            why: 'In a before rule the record is saved right after the rule anyway, so update() saves it twice and runs every business rule again. In an after rule it runs them again too, and can loop.',
            fix: 'In a before rule, set the fields on current and remove current.update(). In an after or async rule, update another GlideRecord of the same record only if you must, with setWorkflow(false) if the other rules must not run again.'
        },
        'query-in-loop': {
            severity: 'warning',
            title: 'A query inside a loop',
            why: 'One query per row (N+1 queries): slow on large tables, and a common cause of transactions cancelled for time.',
            fix: 'Query once before the loop, for example with addQuery(field, "IN", ids.join(",")), or use a GlideAggregate, a join (addJoinQuery) or a dot-walked condition.'
        },
        'glide-element-copy': {
            severity: 'warning', kinds: ['server', 'mixed'],
            title: 'A field object is stored instead of its value',
            why: 'gr.field is a GlideElement that changes when gr.next() moves on: every item pushed in a loop ends up with the last record\'s value.',
            fix: 'Store the value: gr.getValue("field") (or String(gr.field)).'
        },
        'glide-element-strict': {
            severity: 'warning', kinds: ['server', 'mixed'],
            title: 'A field object compared with === or !==',
            why: 'gr.field is a GlideElement object, not a string: === is always false and !== always true.',
            fix: 'Compare its value: gr.getValue("field") === "x".'
        },
        'encoded-query-concat': {
            severity: 'info', kinds: ['server', 'mixed'],
            title: 'An encoded query built from variables',
            why: 'If a part comes from user input, the user can add conditions (^OR, ^NQ) and read records they should not.',
            fix: 'Use addQuery(field, value) for values that come from users, or check them first (sys_id pattern, known choice values).'
        },
        'get-row-count': {
            severity: 'warning', kinds: ['server', 'mixed'],
            title: 'getRowCount() to count records',
            why: 'It reads every matching record to count them.',
            fix: 'Use a GlideAggregate with addAggregate("COUNT") and getAggregate("COUNT").'
        },
        'single-row-no-limit': {
            severity: 'info', kinds: ['server', 'mixed'],
            title: 'Only the first row is read, without setLimit(1)',
            why: 'The database still returns every matching row.',
            fix: 'Add setLimit(1) before query(), or use get(field, value) for one record.'
        },
        'unfiltered-query': {
            severity: 'warning', kinds: ['server', 'mixed'],
            title: 'A query with no condition and no limit',
            why: 'It reads every record of the table.',
            fix: 'Add the conditions you need (addQuery, addEncodedQuery, addActiveQuery) or a setLimit().'
        },
        'multiple-unfiltered': {
            severity: 'error', kinds: ['server', 'mixed'],
            title: 'deleteMultiple() or updateMultiple() with no condition',
            why: 'It deletes or changes every record of the table.',
            fix: 'Add the conditions first, and test with a count of the same query.'
        },
        'get-unchecked': {
            severity: 'warning', kinds: ['server', 'mixed'],
            title: 'The result of get() is not checked',
            why: 'When no record is found, the code goes on with an empty record: empty values, or an insert where an update was meant.',
            fix: 'if (!gr.get(id)) { ... return; } before reading or updating the record.'
        },
        'gs-log': {
            severity: 'error', kinds: ['server', 'mixed'],
            title: 'gs.log() in a scoped application',
            why: 'gs.log does not exist in scoped applications: the line throws an error and the rest of the script does not run. (In the global scope gs.log works, so it is not reported there.)',
            fix: 'Use gs.info(), gs.warn(), gs.error() or gs.debug(). The source (the second argument of gs.log) can go at the start of the message.',
            fixable: true
        },
        'global-only-api': {
            severity: 'error', kinds: ['server', 'mixed'],
            title: 'An API that scoped applications do not have',
            why: 'gs.nowDateTime(), gs.print() and Packages (Java classes) work only in the global scope: in a scoped application the line throws an error and the rest of the script does not run.',
            fix: 'For the time, use new GlideDateTime().getDisplayValue(); for output, gs.info(); for Java classes, the scoped API that does the same.'
        },
        'gs-sleep': {
            severity: 'warning', kinds: ['server', 'mixed'],
            title: 'gs.sleep()',
            why: 'It blocks a worker thread (or the user\'s transaction) while it waits.',
            fix: 'Schedule the work instead: an event with a delay, a scheduled job, or a flow wait.'
        },
        'set-workflow-false': {
            severity: 'info', kinds: ['server', 'mixed'],
            title: 'setWorkflow(false)',
            why: 'Business rules, script engines (workflows, flows and the notifications they start) and the audit history are skipped for this update. The sys_updated fields still change: only autoSysFields(false), available in the global scope, stops that.',
            fix: 'Keep it only when that is what you want, and add a comment that says why.'
        },
        'hardcoded-sys-id': {
            severity: 'warning',
            title: 'What looks like a sys_id in the code',
            why: 'The record may not exist, or have another sys_id, on other instances (records created by hand are not in update sets). A value that only looks like one, such as an MD5 hash, is fine.',
            fix: 'Keep it in a system property (gs.getProperty) or find the record by a name or other unique value.'
        },
        'hardcoded-instance-url': {
            severity: 'warning',
            title: 'An instance URL written in the code',
            why: 'The code points to this instance even after a clone or a move to another instance.',
            fix: 'Use gs.getProperty("glide.servlet.uri") for this instance, or a REST message or connection alias for others.'
        },
        'eval': {
            severity: 'error',
            title: 'eval() or new Function()',
            why: 'It runs any text as code: a security risk, and hard to debug.',
            fix: 'Use JSON.parse for data, or call the function directly. For stored scripts, use GlideScopedEvaluator.'
        },
        'empty-catch': {
            severity: 'warning',
            title: 'An empty catch block',
            why: 'Errors disappear without a trace.',
            fix: 'Log the error (gs.error in server code, console.error in the browser), or handle it.'
        },
        'debugger': {
            severity: 'warning',
            title: 'A debugger statement',
            why: 'It stops the script in the browser of anyone with the developer tools open.',
            fix: 'Remove it.'
        },
        'console-server': {
            severity: 'warning', kinds: ['server'],
            title: 'console in server code',
            why: 'Server scripts have no console: the line fails or writes nowhere useful.',
            fix: 'Use gs.info(), gs.warn() or gs.error().'
        },
        'get-xml-wait': {
            severity: 'error', kinds: ['client', 'browser', 'mixed'],
            title: 'getXMLWait() (synchronous GlideAjax)',
            why: 'The browser freezes until the server answers, and it does not work in Workspaces or the Service Portal.',
            fix: 'Use getXMLAnswer(callback) or getXML(callback).'
        },
        'client-glide-record': {
            severity: 'error', kinds: ['client'],
            title: 'GlideRecord in a client script',
            why: 'Each call is a synchronous round trip to the server that freezes the form; it is not available in Workspaces or the Service Portal.',
            fix: 'Get the data with GlideAjax (a client-callable script include), g_scratchpad (a display business rule) or g_form.getReference with a callback.'
        },
        'get-reference-sync': {
            severity: 'warning', kinds: ['client', 'mixed'],
            title: 'g_form.getReference() without a callback',
            why: 'Without a callback it is synchronous: the form freezes until the server answers.',
            fix: 'g_form.getReference("field", function(record) { ... });'
        },
        'client-dom': {
            severity: 'warning', kinds: ['client'],
            title: 'DOM access in a client script',
            why: 'The page structure is not an API: it changes with upgrades, and Workspaces and portals do not have it.',
            fix: 'Use the g_form API (setDisplay, setReadOnly, showFieldMsg, addDecoration...).'
        },
        'client-alert': {
            severity: 'info', kinds: ['client'],
            title: 'alert()',
            why: 'It blocks the page and looks like a browser error.',
            fix: 'Use g_form.addInfoMessage, g_form.showFieldMsg or a modal.'
        },
        'client-gs': {
            severity: 'error', kinds: ['client'],
            title: 'gs in a client script',
            why: 'gs (GlideSystem) is a server API: the script fails in the browser.',
            fix: 'Use g_user, g_form and g_scratchpad in the browser, or GlideAjax to ask the server.'
        },
        'onchange-is-loading': {
            severity: 'info', kinds: ['client'],
            title: 'onChange without an isLoading check',
            why: 'An onChange script also runs when the form loads, with the saved value.',
            fix: 'Start with: if (isLoading || newValue === "") return;'
        },
        'unknown-table': {
            severity: 'error',
            title: 'A table that does not exist',
            why: 'The query fails (or runs on nothing). The plugin may be missing on this instance, or the name is misspelled.',
            fix: 'Check the table name.'
        },
        'unknown-field': {
            severity: 'error',
            title: 'A field that does not exist on the table',
            why: 'The platform ignores conditions on unknown fields, so the query returns more records than meant (often all of them), and logs "Invalid query detected".',
            fix: 'Check the field name, and that it is on this table or one it extends. If a plugin adds the field, run this code only when the plugin is active.'
        }
    });

    /**
     * ServiceNow documentation pages, as paths under DOCS_BASE. Every path is checked against
     * github.com/ServiceNow/ServiceNowDocs by tools/sync-servicenow-docs.js.
     */
    var DOCS_BASE = 'https://www.servicenow.com/docs/r/';
    var DOC_REFS = {
        glideRecord: ['GlideRecord (scoped API)', 'api-reference/server-api-reference/c_GlideRecordScopedAPI'],
        glideRecordGlobal: ['GlideRecord (global API)', 'api-reference/server-api-reference/c_GlideRecordAPI'],
        glideElement: ['GlideElement (scoped API)', 'api-reference/server-api-reference/c_GlideElementScopedAPI'],
        glideAggregate: ['GlideAggregate (scoped API)', 'api-reference/server-api-reference/c_GlideAggregateScopedAPI'],
        glideSystem: ['GlideSystem (scoped API)', 'api-reference/server-api-reference/c_GlideSystemScopedAPI'],
        gsLog: ['GSLog and logging', 'api-reference/server-api-reference/GSLogBoth'],
        scopedEvaluator: ['GlideScopedEvaluator', 'api-reference/server-api-reference/c_GlideEvaluatorScopedAPI'],
        pluginManager: ['GlidePluginManager', 'api-reference/server-api-reference/c_GlidePluginManagerScopedAPI'],
        queryTables: ['Querying tables in script', 'api-reference/scripts/c_UsingGlideRecordToQueryTables'],
        debugLog: ['Writing to the debug log', 'api-reference/scripts/c_WritingToTheDebugLog'],
        scriptDebugger: ['Script Debugger and Session Log', 'api-reference/scripts/script-debugger'],
        businessRules: ['Business rules', 'api-reference/business-rules-classic/c_BusinessRules'],
        businessRulesScoped: ['Business rules in scoped applications', 'api-reference/business-rules-classic/c_BusinessRulesInScopedApps'],
        displayRules: ['Display business rules (g_scratchpad)', 'api-reference/business-rules-classic/c_ScriptingWithDisplayBusinessRules'],
        scriptIncludes: ['Script includes', 'api-reference/scripts/c_ScriptIncludes'],
        clientScripts: ['Guidelines for client scripts', 'api-reference/scripts/client-script-best-practices'],
        glideAjax: ['GlideAjax', 'api-reference/c_GlideAjaxAPI'],
        glideForm: ['GlideForm (g_form)', 'api-reference/c_GlideFormAPI'],
        uiScripts: ['UI scripts', 'api-reference/scripts/c_UIScripts'],
        restMessage: ['REST message elements', 'api-reference/web-services/r_RESTMessageElements'],
        scriptedRest: ['Scripted REST APIs good practices', 'api-reference/rest-api-explorer/scripted-rest-good-practices'],
        acl: ['Access Control Lists (ACLs)', 'platform-security/access-control/access-control-rules'],
        aclDeletedRoles: ['ACLs that name deleted roles', 'platform-security/instance-security-hardening-settings/sc-enforce-deny-acls-referencing-deleted-roles'],
        elevatedRoles: ['Elevated privilege roles', 'platform-security/c_ElevatedPrivilege'],
        systemRoles: ['System roles', 'platform-administration/user-administration/base-system-roles'],
        scheduledJobs: ['Scheduled jobs', 'platform-administration/time-configuration/c_ScheduledJobs'],
        coalesce: ['Updating records using coalesce', 'integrate-applications/system-import-sets/c_ImportSetCoalesce'],
        dataPolicy: ['Data policy', 'platform-administration/c_DataPolicy'],
        flowErrors: ['Flow error handler', 'build-workflows/workflow-studio/flow-error-handler'],
        updateSets: ['System update sets', 'application-development/system-update-sets/system-update-sets'],
        instanceScan: ['Instance Scan', 'platform-administration/instance-scan/hs-landing-page']
    };

    /** Links for a list of DOC_REFS keys: [{ title, url }]. */
    function docLinks(keys) {
        return (keys || []).filter(function(k) { return DOC_REFS[k]; }).map(function(k) {
            return { title: DOC_REFS[k][0], url: DOCS_BASE + DOC_REFS[k][1] + '.html' };
        });
    }

    var LINT_REFS = {
        'current-update': ['businessRules', 'glideRecord'],
        'query-in-loop': ['queryTables', 'glideAggregate'],
        'glide-element-copy': ['glideElement', 'glideRecord'],
        'glide-element-strict': ['glideElement'],
        'encoded-query-concat': ['glideRecord', 'acl'],
        'get-row-count': ['glideAggregate'],
        'single-row-no-limit': ['glideRecord'],
        'unfiltered-query': ['glideRecord', 'queryTables'],
        'multiple-unfiltered': ['glideRecord'],
        'get-unchecked': ['glideRecord'],
        'gs-log': ['gsLog', 'glideSystem'],
        'global-only-api': ['glideSystem'],
        'gs-sleep': ['scheduledJobs', 'glideSystem'],
        'set-workflow-false': ['glideRecord', 'businessRules'],
        'hardcoded-sys-id': ['glideSystem'],
        'hardcoded-instance-url': ['restMessage', 'glideSystem'],
        'eval': ['scopedEvaluator'],
        'empty-catch': ['debugLog'],
        'debugger': ['scriptDebugger'],
        'console-server': ['glideSystem', 'debugLog'],
        'get-xml-wait': ['glideAjax', 'clientScripts'],
        'client-glide-record': ['clientScripts', 'glideAjax', 'displayRules'],
        'get-reference-sync': ['glideForm', 'clientScripts'],
        'client-dom': ['clientScripts', 'glideForm'],
        'client-alert': ['glideForm'],
        'client-gs': ['clientScripts', 'displayRules'],
        'onchange-is-loading': ['clientScripts'],
        'unknown-table': ['queryTables', 'pluginManager'],
        'unknown-field': ['queryTables', 'pluginManager']
    };

    /**
     * Applies the edits of findings to the code, last first, skipping edits that overlap one
     * already applied (the code is then checked again for the rest).
     * @returns {string}
     */
    function applyEdits(code, edits) {
        var sorted = edits.slice().sort(function(a, b) { return b.start - a.start || b.end - a.end; });
        var out = String(code);
        var floor = Infinity;
        sorted.forEach(function(e) {
            if (e.end > floor) return;
            out = out.slice(0, e.start) + e.text + out.slice(e.end);
            floor = e.start;
        });
        return out;
    }

    /** A rule by id, from the ServiceNow rules or the JavaScript and readability rules. */
    function ruleOf(ruleId) { return LINT_RULES[ruleId] || JS_RULES[ruleId]; }

    /**
     * A bundled third-party library (a license header at the top, or minified code): its
     * authors maintain it, so the app check and the Best practices tab leave it out.
     */
    function isThirdPartyLibrary(code) {
        var text = String(code || '');
        var head = text.slice(0, 3000);
        if (/@license\b|\b(MIT|BSD|Apache|ISC|MPL) License\b|Licensed under the Apache License|\bPermission is hereby granted, free of charge\b/i.test(head)) return true;
        var lines = text.split('\n');
        return text.length > 5000 && text.length / lines.length > 300;
    }

    /**
     * The scheduled job ServiceNow makes to run an ATF suite (for example "CICD adhoc schedule",
     * from the CI/CD API): the platform owns its code, sys_id included.
     */
    function isPlatformTestJob(table, code) {
        return table === 'sysauto_script' && /^\s*new\s+(?:global\.)?ScheduledTestProcessor\s*\(\s*\)\s*\.\s*executeScheduledSuites\s*\(\s*['"][0-9a-f]{32}['"]\s*\)\s*;?\s*$/i.test(String(code || ''));
    }

    /** Why the app check and the Best practices tab leave a script out, or '' to check it. */
    function leftOutReason(table, code) {
        if (isThirdPartyLibrary(code)) return 'bundled or generated code: a license header, or minified lines';
        if (isPlatformTestJob(table, code)) return 'the job the platform makes to run ATF suites';
        return '';
    }

    /** Every rule with its id and category, for the Rules tab: ServiceNow, JavaScript, readability. */
    function allRules() {
        var list = [];
        Object.keys(LINT_RULES).forEach(function(id) { list.push({ id: id, category: 'servicenow', rule: LINT_RULES[id] }); });
        Object.keys(JS_RULES).forEach(function(id) { list.push({ id: id, category: JS_RULES[id].category, rule: JS_RULES[id] }); });
        return list;
    }

    /** The references of a rule: ServiceNow docs, then the JavaScript standard of the script's version. */
    function ruleRefs(ruleId, ecma) {
        if (LINT_RULES[ruleId]) return docLinks(LINT_REFS[ruleId]);
        var rule = JS_RULES[ruleId];
        var refs = (rule.refs || []).slice();
        var version = ECMA_VERSIONS[ecma === 5 ? 5 : 2021];
        if (rule.spec && rule.spec[ecma === 5 ? 5 : 2021]) refs.push({ title: version.specTitle, url: version.spec + rule.spec[ecma === 5 ? 5 : 2021] });
        return refs;
    }

    /**
     * GlideRecord-like variables: var gr = new GlideRecord('incident'). type, table and at are those
     * of the first use; one name can hold several records in turn, and `all` has each of them.
     */
    function glideVariables(masked, plain) {
        var vars = Object.create(null);
        // The name starts after another kind of character: without that, a very long name is read again from each of its letters.
        var pattern = /(^|[^\w$])(?:(?:var|let|const)\s+)?([A-Za-z_$][\w$]*)\s*=\s*new\s+(?:global\.)?(GlideRecordSecure|GlideRecord|GlideAggregate)\s*\(/g;
        var match;
        while ((match = pattern.exec(masked))) {
            var call = callArguments(masked, plain, match.index + match[0].length - 1);
            var use = { type: match[3], table: literalValue(call.args[0]), at: match.index + match[1].length };
            if (vars[match[2]]) vars[match[2]].all.push(use);
            else vars[match[2]] = { type: use.type, table: use.table, at: use.at, all: [use] };
        }
        return vars;
    }

    /** Body ranges of loops: for (...) {...}, while (...) {...}, .forEach(function () {...}). */
    function loopBodies(masked) {
        var bodies = [];
        var pattern = /\b(for|while)\s*\(|\.(forEach|map|filter|some|every|reduce)\s*\(/g;
        var match;
        while ((match = pattern.exec(masked))) {
            var open = match.index + match[0].length - 1;
            var close = closingBracket(masked, open);
            if (close < 0) continue;
            if (match[1]) {
                var after = masked.slice(close + 1).match(/^\s*/)[0].length + close + 1;
                // The while of do { } while (x); has no body of its own.
                if (match[1] === 'while' && masked[after] === ';') continue;
                if (masked[after] === '{') {
                    var end = closingBracket(masked, after);
                    if (end > 0) bodies.push([after, end]);
                } else {
                    var semi = masked.indexOf(';', after);
                    bodies.push([after, semi < 0 ? masked.length : semi]);
                }
            } else {
                bodies.push([open, close]);
            }
        }
        return bodies;
    }

    /** Record variables looked at per script: each one is searched for in the whole text. */
    var MAX_RECORD_NAMES = 200;

    /**
     * Checks a script for common ServiceNow mistakes.
     * @param {string} code
     * @param {{ kind?: string, table?: string, when?: string, type?: string, scoped?: boolean, ecma?: number, config?: object }} [options]
     *   kind: server, client, browser or mixed; table: the script's table (sys_script...);
     *   when: before/after/async/display for business rules; type: onLoad/onChange... for client scripts;
     *   scoped: the script is in a scoped application; ecma: 5 or 2021, the version it runs with
     *   (see scriptEcma); config: { rules: { id: off|error|warning|info }, style: { indent, maxLen... } }.
     * @returns {{ findings: Array<{ rule: string, severity: string, line: number, column: number, title: string, why: string, fix: string, detail?: string }>, references: Array<{ table: string, field?: string, line: number }> }}
     */
    function lintScript(code, options) {
        var opts = options || {};
        var kind = opts.kind || 'server';
        var text = String(code || '');
        var masks = maskCode(text);
        var masked = masks.masked;
        var plain = masks.plain;
        var starts = lineStarts(text);
        var findings = [];
        var seen = {};
        var references = [];

        var config = opts.config || {};
        var ruleConfig = config.rules || {};
        // The version the script runs with; unknown: any syntax is accepted and the rules that
        // depend on the version (var or let...) are not used.
        var ecmaKnown = opts.ecma === 5 || opts.ecma === 2021;
        var ecma = opts.ecma === 5 ? 5 : 2021;
        function applies(ruleId) {
            var rule = ruleOf(ruleId);
            var setting = ruleConfig[ruleId];
            if (setting === 'off' || (rule.off && !setting)) return false;
            if (rule.es && (!ecmaKnown || rule.es !== ecma)) return false;
            return !rule.kinds || rule.kinds.indexOf(kind) > -1;
        }
        function add(ruleId, offset, detail, severity, extra) {
            if (!applies(ruleId)) return;
            var line = lineAt(starts, offset);
            var key = ruleId + ':' + line;
            if (seen[key]) return;
            seen[key] = true;
            var rule = ruleOf(ruleId);
            var setting = ruleConfig[ruleId];
            findings.push({
                rule: ruleId,
                category: rule.category || 'servicenow',
                severity: SEVERITY_ORDER[setting] !== undefined ? setting : severity || rule.severity,
                line: line,
                column: offset - starts[line - 1] + 1,
                offset: offset,
                title: rule.title,
                why: rule.why,
                fix: rule.fix,
                refs: ruleRefs(ruleId, ecma),
                detail: detail || '',
                edits: extra && extra.edits ? extra.edits : null
            });
        }
        function each(pattern, fn) {
            var re = new RegExp(pattern.source, pattern.flags.indexOf('g') > -1 ? pattern.flags : pattern.flags + 'g');
            var match;
            while ((match = re.exec(masked))) {
                fn(match);
                if (match[0] === '') re.lastIndex++;
            }
        }

        var vars = glideVariables(masked, plain);
        // The business rule's when field holds before, after, async_always or before_display.
        var when = /display/.test(opts.when || '') ? 'display' : /async/.test(opts.when || '') ? 'async' : opts.when;
        var ctx = {
            text: text, masked: masked, plain: plain, starts: starts, kind: kind, opts: opts, add: add, each: each,
            references: references, vars: vars, names: Object.keys(vars).slice(0, MAX_RECORD_NAMES), serverLike: kind === 'server' || kind === 'mixed', when: when
        };
        businessRuleChecks(ctx);
        loopQueryChecks(ctx);
        glideElementChecks(ctx);
        glideRecordChecks(ctx);
        serverApiChecks(ctx);
        clientChecks(ctx);
        var js = javaScriptRules(text, masks, { kind: kind, table: opts.table, ecma: ecma, style: config.style }, add);

        findings.sort(function(a, b) { return a.line - b.line || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]; });
        return { findings: findings, references: references, ecma: ecmaKnown ? ecma : null, parsed: js.parsed };
    }

    /** current.update() in business rules. */
    function businessRuleChecks(ctx) {
        var opts = ctx.opts, add = ctx.add, each = ctx.each, when = ctx.when;
        // current.update() in business rules. The when field holds before, after, async_always or before_display.
        if (opts.table === 'sys_script' && when !== 'display') {
            each(/\bcurrent\s*\.\s*update\s*\(/, function(m) {
                add('current-update', m.index, when ? 'This is a ' + when + ' rule.' : '', when === 'before' ? 'error' : 'warning');
            });
        }
    }

    /** Queries inside loops: a record made there, or one made before the loop and queried again in it. */
    function loopQueryChecks(ctx) {
        var add = ctx.add, each = ctx.each;
        var bodies = loopBodies(ctx.masked);
        if (!bodies.length) return;
        var loopsAt = function(offset) { return bodies.filter(function(body) { return offset > body[0] && offset < body[1]; }); };
        each(/\bnew\s+(?:global\.)?(GlideRecordSecure|GlideRecord|GlideAggregate)\s*\(/, function(m) {
            if (loopsAt(m.index).length) add('query-in-loop', m.index, 'new ' + m[1] + ' inside a loop.');
        });
        ctx.names.forEach(function(name) {
            each(new RegExp('(^|[^.\\w$])' + escapeRegExp(name) + '\\s*\\.\\s*(query|get)\\s*\\('), function(m) {
                var at = m.index + m[1].length;
                // Made in the same loop: reported above.
                var again = loopsAt(at).some(function(body) {
                    return !ctx.vars[name].all.some(function(use) { return use.at > body[0] && use.at < body[1]; });
                });
                if (again) add('query-in-loop', at, name + '.' + m[2] + '() inside a loop.');
            });
        });
    }

    /** GlideElement pitfalls: field objects copied or compared with === (declared GlideRecords, and current/previous in server code). */
    function glideElementChecks(ctx) {
        var masked = ctx.masked, add = ctx.add, each = ctx.each, vars = ctx.vars, names = ctx.names, serverLike = ctx.serverLike;
        /**
         * Field names are lower case (sys_id, short_description); a variable name reused for a
         * plain object elsewhere in the file (user.sysId) is not a record. GlideRecord variables
         * count only after they are declared.
         */
        var parameters = Object.create(null);
        var paramPattern = /\bfunction\b[^(){};]{0,200}\(([^)]{0,2000})\)|\(([^()]*)\)\s*=>|(?:^|[^\w$])([A-Za-z_$][\w$]*)\s*=>/g;
        var paramMatch;
        while ((paramMatch = paramPattern.exec(masked))) {
            String(paramMatch[1] || paramMatch[2] || paramMatch[3] || '').split(',').forEach(function(p) {
                var n = p.replace(/=.*$/, '').trim();
                if (n) parameters[n] = true;
            });
        }
        /** chain: what follows the name, ".caller_id.name". */
        function isFieldUse(name, chain, offset) {
            var fields = chain.replace(/\s+/g, '').slice(1).split('.');
            if (!fields.every(function(field) { return /^[a-z][a-z0-9_]*$/.test(field) && !/^(get|set|next|has|is)_/.test(field); })) return false;
            // The same name is also a function parameter somewhere: it may hold anything there.
            if (vars[name] && parameters[name]) return false;
            return !vars[name] || offset > vars[name].at;
        }
        var elementOwners = names.slice();
        if (serverLike) elementOwners.push('current', 'previous');
        var CHAIN = '((?:\\s*\\.\\s*[A-Za-z_]\\w*)+)';
        var clean = function(chain) { return chain.replace(/\s+/g, ''); };
        var pushed = [];
        each(/\.push\s*\(/, function(m) {
            callArguments(masked, ctx.plain, m.index + m[0].length - 1).args.forEach(function(arg) {
                if (arg.masked.length < 5000) pushed.push({ at: m.index, arg: arg });
            });
        });
        elementOwners.forEach(function(name) {
            var n = escapeRegExp(name);
            // push(gr.field), and push({ id: gr.field }).
            var whole = new RegExp('^\\s*' + n + CHAIN + '\\s*$');
            var value = new RegExp(':\\s*' + n + CHAIN + '\\s*[,}]', 'g');
            pushed.forEach(function(push) {
                var match = whole.exec(push.arg.masked);
                if (match && isFieldUse(name, match[1], push.at)) add('glide-element-copy', push.at, name + clean(match[1]) + ' is pushed.');
                value.lastIndex = 0;
                while ((match = value.exec(push.arg.masked))) {
                    if (isFieldUse(name, match[1], push.at)) add('glide-element-copy', push.arg.at + match.index + match[0].indexOf(name), name + clean(match[1]) + ' is pushed.');
                }
            });
            each(new RegExp('(^|[^.\\w$])' + n + CHAIN + '\\s*(===|!==)\\s*(undefined\\b)?'), function(m) {
                var at = m.index + m[1].length;
                // typeof gr.field is text, and undefined asks whether the field is there.
                if (m[4] || /\btypeof[\s(]*$/.test(masked.slice(Math.max(0, at - 20), at)) || !isFieldUse(name, m[2], at)) return;
                add('glide-element-strict', at, name + clean(m[2]) + ' ' + m[3]);
            });
            each(new RegExp('(===|!==)\\s*' + n + CHAIN + '(?!\\w)\\s*([([.]|)'), function(m) {
                // A call at the end (toString()) gives a value, not the field.
                if (m[3] || /\bundefined\s*$/.test(masked.slice(Math.max(0, m.index - 20), m.index)) || !isFieldUse(name, m[2], m.index)) return;
                add('glide-element-strict', m.index, m[1] + ' ' + name + clean(m[2]));
            });
        });
    }

    /**
     * Where get() is a statement of its own, so its result is dropped, and no isValidRecord()
     * follows before the next get(). `n` is the variable name, escaped.
     */
    function uncheckedGets(masked, n) {
        var pattern = new RegExp('(^|[^.\\w$])' + n + '\\s*\\.\\s*get\\s*\\(', 'g');
        var validates = new RegExp('(?:^|[^.\\w$])' + n + '\\s*\\.\\s*isValidRecord\\s*\\(');
        var gets = [];
        var match;
        while ((match = pattern.exec(masked))) gets.push(match.index + match[1].length);
        return gets.filter(function(at, i) {
            var from = at;
            while (from > 0 && /\s/.test(masked[from - 1])) from--;
            var before = masked[from - 1] || '';
            var newLine = masked.slice(from, at).indexOf('\n') > -1;
            // On a new line it continues the statement before it only after an operator.
            var statement = before === '' || /[;{}]/.test(before) || (newLine && !/[=(,:?&|!+\-*/%<>[^~.]/.test(before));
            return statement && !validates.test(masked.slice(at, gets[i + 1]));
        });
    }

    /** GlideRecord use: encoded queries built with +, getRowCount(), and per variable limits, filters, unchecked get(), table and field names. */
    function glideRecordChecks(ctx) {
        var masked = ctx.masked, plain = ctx.plain, starts = ctx.starts, add = ctx.add, each = ctx.each, references = ctx.references, vars = ctx.vars, names = ctx.names;
        // Encoded queries built from parts.
        each(/\.addEncodedQuery\s*\(/, function(m) {
            var call = callArguments(masked, plain, m.index + m[0].length - 1);
            var arg = call.args[0];
            if (!arg) return;
            var joined = /\+/.test(arg.masked) && /[A-Za-z_$]/.test(arg.masked.replace(/(['"])\s*\1/g, ''));
            // A template literal with a value in it (its contents are blank in the masked text).
            var filledIn = arg.masked.indexOf('`') > -1 && arg.plain.indexOf('$' + '{') > -1;
            if (joined || filledIn) add('encoded-query-concat', m.index);
        });

        each(/\.getRowCount\s*\(\s*\)/, function(m) { add('get-row-count', m.index); });

        // Per GlideRecord variable: limits, filters, unchecked get(), table and field names.
        names.forEach(function(name) {
            var info = vars[name];
            var n = escapeRegExp(name);
            var calls = function(methods) { return new RegExp('(?:^|[^.\\w$])' + n + '\\s*\\.\\s*(?:' + methods + ')\\s*\\(').test(masked); };
            var filtered = calls('addQuery|addEncodedQuery|addActiveQuery|addInactiveQuery|addNullQuery|addNotNullQuery|addJoinQuery|addDomainQuery|get|addOrCondition');
            var limited = calls('setLimit|chooseWindow');
            if (info.type !== 'GlideAggregate') {
                each(new RegExp('\\bif\\s*\\(\\s*' + n + '\\s*\\.\\s*next\\s*\\(\\s*\\)\\s*\\)'), function(m) {
                    if (!limited && !new RegExp('\\bwhile\\s*\\(\\s*' + n + '\\s*\\.\\s*next\\s*\\(').test(masked)) add('single-row-no-limit', m.index);
                });
                each(new RegExp('(?:^|[^.\\w$])' + n + '\\s*\\.\\s*query\\s*\\(\\s*\\)'), function(m) {
                    if (!filtered && !limited) add('unfiltered-query', m.index + m[0].indexOf(name), info.table ? 'Table ' + info.table + '.' : '');
                });
            }
            each(new RegExp('(?:^|[^.\\w$])' + n + '\\s*\\.\\s*(deleteMultiple|updateMultiple)\\s*\\('), function(m) {
                if (!filtered) add('multiple-unfiltered', m.index + m[0].indexOf(name), info.table ? 'Table ' + info.table + '.' : '');
            });
            uncheckedGets(masked, n).forEach(function(at) { add('get-unchecked', at); });
            var named = info.all.filter(function(use) { return use.table && IDENTIFIER.test(use.table); });
            named.forEach(function(use) { references.push({ table: use.table, line: lineAt(starts, use.at) }); });
            if (named.length) {
                each(new RegExp('(?:^|[^.\\w$])' + n + '\\s*\\.\\s*(addQuery|addNullQuery|addNotNullQuery|orderBy|orderByDesc|getValue|setValue|getDisplayValue|setDisplayValue|getElement|addAggregate|groupBy)\\s*\\('), function(m) {
                    var open = m.index + m[0].length - 1;
                    var args = callArguments(masked, plain, open).args;
                    var field = literalValue(m[1] === 'addAggregate' ? args[1] : args[0]);
                    if (!field) return;
                    field = field.split('.')[0];
                    // Catalog variables, and ref_ joins to an extending table, are not in the dictionary.
                    if (!IDENTIFIER.test(field) || field === 'variables' || /^ref_/.test(field)) return;
                    // The record the name holds here: the last one given to it before this call.
                    var owner = info.all.filter(function(use, i) { return !i || use.at <= open; }).pop();
                    if (named.indexOf(owner) > -1) references.push({ table: owner.table, field: field, line: lineAt(starts, open) });
                });
            }
        });
    }

    /** Logging, sleeping, workflows off, literal sys_ids and URLs, eval, empty catch, debugger, console and getXMLWait. */
    function serverApiChecks(ctx) {
        var text = ctx.text, masked = ctx.masked, plain = ctx.plain, kind = ctx.kind, opts = ctx.opts, add = ctx.add, each = ctx.each;
        // gs.log only fails in scoped applications; in the global scope it is a valid API.
        if (opts.scoped) {
            each(/\bgs\s*\.\s*log\s*\(/, function(m) {
                var call = callArguments(masked, plain, m.index + m[0].length - 1);
                var args = call.args;
                var edits = [{ start: m.index, end: m.index + m[0].length, text: 'gs.info(' }];
                // gs.log(message, source): keep the source as a prefix of the message.
                if (args.length === 2) edits = [{ start: m.index, end: call.close + 1, text: 'gs.info((' + args[1].plain.trim() + ') + ": " + (' + args[0].plain.trim() + '))' }];
                // The source moves in front of the message: not when it does something (a call, ++).
                var movable = args.length < 2 || (args.length === 2 && !/[(=`]|\+\+|--/.test(args[1].masked));
                add('gs-log', m.index, '', null, movable ? { edits: edits } : null);
            });
            each(/(^|[^.\w$])(gs\s*\.\s*(?:nowDateTime|print)(?=\s*\()|Packages(?=\s*\.))/, function(m) { add('global-only-api', m.index + m[1].length, m[2].replace(/\s+/g, '')); });
        }
        each(/\bgs\s*\.\s*sleep\s*\(/, function(m) { add('gs-sleep', m.index); });
        each(/\.setWorkflow\s*\(\s*false\s*\)/, function(m) { add('set-workflow-false', m.index); });

        // Literals: sys_ids and instance URLs (read from the code without comments).
        var literal = /(['"])([^'"\n]*)\1/g;
        var lm;
        while ((lm = literal.exec(plain))) {
            if (SYS_ID.test(lm[2])) add('hardcoded-sys-id', lm.index, lm[2]);
            else if (/^https?:\/\/[\w-]+\.service-now\.com/i.test(lm[2])) add('hardcoded-instance-url', lm.index, lm[2]);
        }

        each(/(?:^|[^.\w$])eval\s*\(/, function(m) { add('eval', m.index + m[0].indexOf('eval')); });
        each(/\bnew\s+Function\s*\(/, function(m) { add('eval', m.index); });
        each(/\bcatch\s*(?:\(\s*(?:[\w$]+\s*)?\)\s*)?\{\s*\}/, function(m) {
            // A comment inside says it is empty on purpose.
            if (!/\/\/|\/\*/.test(text.slice(m.index, m.index + m[0].length))) add('empty-catch', m.index);
        });
        each(/\bdebugger\s*;/, function(m) { add('debugger', m.index); });
        if (kind === 'server') each(/\bconsole\s*\.\s*\w+\s*\(/, function(m) { add('console-server', m.index); });
        each(/\.getXMLWait\s*\(/, function(m) { add('get-xml-wait', m.index); });
    }

    /** Whether an onChange function uses its fourth parameter (isLoading, whatever its name). `open` is the offset of "(". */
    function readsIsLoading(masked, plain, open) {
        var params = callArguments(masked, plain, open);
        var name = params.args[3] ? params.args[3].masked.trim() : 'isLoading';
        var start = masked.indexOf('{', params.close);
        var end = start < 0 ? -1 : closingBracket(masked, start);
        var body = masked.slice(start < 0 ? params.close + 1 : start, end < 0 ? masked.length : end);
        return new RegExp('(^|[^.\\w$])' + escapeRegExp(name) + '(?![\\w$])').test(body);
    }

    /** Client code: GlideRecord, the DOM, alert(), gs, onChange without isLoading, synchronous getReference(). */
    function clientChecks(ctx) {
        var masked = ctx.masked, plain = ctx.plain, kind = ctx.kind, opts = ctx.opts, add = ctx.add, each = ctx.each;
        if (kind === 'client') {
            each(/\bnew\s+GlideRecord\s*\(/, function(m) { add('client-glide-record', m.index); });
            // UI scripts and widget controllers are page code: the DOM is theirs to use.
            if (opts.table !== 'sys_ui_script' && opts.table !== 'sp_widget') {each(/(?:^|[^.\w$])(document\s*\.\s*(?:getElementById|querySelector|querySelectorAll|getElementsByClassName|getElementsByTagName|getElementsByName)|gel|\$\$|\$j|\$|jQuery)\s*\(/, function(m) {
                add('client-dom', m.index + m[0].indexOf(m[1]), m[1].replace(/\s+/g, '') + '(...)');
            });}
            each(/(?:^|[^.\w$])alert\s*\(/, function(m) { add('client-alert', m.index + m[0].indexOf('alert')); });
            each(/(?:^|[^.\w$])gs\s*\.\s*\w+\s*\(/, function(m) { add('client-gs', m.index + m[0].indexOf('gs')); });
            if (opts.type === 'onChange' || /\bfunction\s+onChange\s*\(/.test(masked)) {
                var on = /\bfunction\s+onChange\s*\(/.exec(masked);
                if (on && !readsIsLoading(masked, plain, on.index + on[0].length - 1)) add('onchange-is-loading', on.index);
            }
        }
        if (kind === 'client' || kind === 'mixed') {
            each(/\bg_form\s*\.\s*getReference\s*\(/, function(m) {
                var args = callArguments(masked, plain, m.index + m[0].length - 1).args;
                if (args.length < 2) add('get-reference-sync', m.index);
            });
        }
    }

    /** A finding for a reference that the instance does not have (checked by the page). */
    function referenceFinding(ref, problem) {
        var rule = LINT_RULES[problem];
        return {
            rule: problem,
            severity: rule.severity,
            line: ref.line,
            column: 1,
            title: rule.title,
            why: rule.why,
            fix: rule.fix,
            refs: docLinks(LINT_REFS[problem]),
            category: 'servicenow',
            edits: null,
            detail: problem === 'unknown-table' ? 'Table "' + ref.table + '".' : 'Field "' + ref.field + '" on ' + ref.table + '.'
        };
    }

    /* ====================================================================== *
     * 2b. JavaScript and readability rules, on the parsed code
     * ====================================================================== */

    /**
     * The ECMAScript version a script runs with. Server scripts: ServiceNow's JavaScript modes
     * (ES5 Standards and Compatibility parse as ES5; ECMAScript 2021 (ES12) as 2021). Browser
     * code runs in the user's browser: 2021.
     */
    var ECMA_VERSIONS = {
        5: { label: 'ES5', spec: 'https://262.ecma-international.org/5.1/', specTitle: 'ECMAScript 5.1 standard' },
        2021: { label: 'ECMAScript 2021 (ES12)', spec: 'https://262.ecma-international.org/12.0/', specTitle: 'ECMAScript 2021 standard' }
    };

    /** The parser: window.acorn in the browser (UI Script iau_acorn), the acorn package in Node. */
    function parserApi() {
        if (typeof window !== 'undefined' && window.acorn && window.acorn.parse) return window.acorn;
        try { return typeof require === 'function' ? require('acorn') : null; } catch (e) { return null; }
    }

    /** Options of the readability rules; the Rules tab changes them. */
    var STYLE_DEFAULTS = Object.freeze({ indent: 'auto', indentSize: 4, maxLen: 120, maxDepth: 4, maxFunctionLines: 80, maxEmptyLines: 2, quotes: 'any' });

    var ESLINT = 'https://eslint.org/docs/latest/rules/';
    var MDN = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/';
    function ref(title, url) { return { title: title, url: url }; }

    /**
     * category: javascript (correctness and good practice) or style (readability).
     * spec: the section of the ECMAScript standard, by version. fixable: the editor can fix it.
     * es: only for scripts that run with that version. off: off until turned on in the Rules tab.
     */
    var JS_RULES = Object.freeze({
        'syntax-error': {
            severity: 'error', category: 'javascript',
            title: 'Syntax error',
            why: 'The script does not compile: nothing in it runs, and ServiceNow refuses to save it.',
            fix: 'Correct the code at the line shown (the message says what the parser expected).',
            refs: [ref('MDN: JavaScript syntax errors', MDN + 'Reference/Errors')]
        },
        'too-deep': {
            severity: 'info', category: 'javascript',
            title: 'Too deeply nested to check',
            why: 'The code is nested deeper than the browser can follow (usually generated code), so the JavaScript rules were not all checked.',
            fix: 'Split long chains and deeply nested code into functions. For generated code, check its source instead.',
            refs: [ref('ESLint: max-depth', ESLINT + 'max-depth')]
        },
        'es-version': {
            severity: 'error', category: 'javascript',
            title: 'Syntax that this script\'s JavaScript mode does not support',
            why: 'This script runs in ES5 mode (the application\'s JavaScript mode, and ECMAScript 2021 (ES12) mode is not turned on for the script). Newer syntax fails to compile.',
            fix: 'Write it the ES5 way, or turn on ECMAScript 2021 (ES12) mode for this script (the switch above the script field).',
            refs: [ref('ServiceNow: JavaScript modes', 'https://www.servicenow.com/docs/r/api-reference/scripts/c_JS_modes.html'), ref('ServiceNow: Turn on ES12 mode for a script', 'https://www.servicenow.com/docs/r/api-reference/scripts/set-es12-mode-scripts.html'), ref('ServiceNow: JavaScript engine feature support', 'https://www.servicenow.com/docs/r/api-reference/scripts/javascript-engine-feature-support.html')]
        },
        'eqeqeq': {
            severity: 'info', category: 'javascript', fixable: true,
            title: '== or != instead of === or !==',
            why: '== converts the types before comparing ("" == 0 and "0" == false are true), which hides bugs. The comparison with null is the one common exception (x == null is true for null and undefined).',
            fix: 'Use === or !==. To compare a GlideRecord field, compare its value: gr.getValue("state") === "2" (gr.state is an object, so gr.state === "2" is always false).',
            spec: { 5: '#sec-11.9.6', 2021: '#sec-strict-equality-comparison' },
            refs: [ref('ESLint: eqeqeq', ESLINT + 'eqeqeq'), ref('MDN: Equality comparisons', MDN + 'Equality_comparisons_and_sameness')]
        },
        'use-isnan': {
            severity: 'error', category: 'javascript', fixable: true,
            title: 'A comparison with NaN',
            why: 'NaN is not equal to anything, itself included: x === NaN is always false.',
            fix: 'Use isNaN(x) (or Number.isNaN(x) in ES2021 mode).',
            spec: { 5: '#sec-15.1.2.4', 2021: '#sec-isnan-number' },
            refs: [ref('ESLint: use-isnan', ESLINT + 'use-isnan'), ref('MDN: isNaN()', MDN + 'Reference/Global_Objects/isNaN')]
        },
        'valid-typeof': {
            severity: 'error', category: 'javascript',
            title: 'typeof compared with a type that does not exist',
            why: 'typeof returns one of "undefined", "object", "boolean", "number", "string", "function", "symbol" or "bigint": any other string never matches.',
            fix: 'Check the spelling of the type name.',
            spec: { 5: '#sec-11.4.3', 2021: '#sec-typeof-operator' },
            refs: [ref('ESLint: valid-typeof', ESLINT + 'valid-typeof'), ref('MDN: typeof', MDN + 'Reference/Operators/typeof')]
        },
        'radix': {
            severity: 'info', category: 'javascript', fixable: true,
            title: 'parseInt() without a radix',
            why: 'Without the second argument, the base depends on the text: "0x1A" is read as hexadecimal, and older engines read "08" as octal.',
            fix: 'Give the base: parseInt(text, 10).',
            spec: { 5: '#sec-15.1.2.2', 2021: '#sec-parseint-string-radix' },
            refs: [ref('ESLint: radix', ESLINT + 'radix'), ref('MDN: parseInt()', MDN + 'Reference/Global_Objects/parseInt')]
        },
        'no-cond-assign': {
            severity: 'warning', category: 'javascript',
            title: 'An assignment in a condition',
            why: 'if (a = b) assigns b to a and tests the result; it is usually a mistyped comparison.',
            fix: 'Use === to compare. If the assignment is meant, wrap it in another pair of parentheses: while ((match = re.exec(text))).',
            refs: [ref('ESLint: no-cond-assign', ESLINT + 'no-cond-assign')]
        },
        'no-dupe-keys': {
            severity: 'error', category: 'javascript',
            title: 'The same key twice in an object',
            why: 'The second value silently replaces the first.',
            fix: 'Remove or rename one of them.',
            refs: [ref('ESLint: no-dupe-keys', ESLINT + 'no-dupe-keys')]
        },
        'no-duplicate-case': {
            severity: 'error', category: 'javascript',
            title: 'The same case twice in a switch',
            why: 'Only the first one can ever run.',
            fix: 'Remove the second case, or correct its value.',
            refs: [ref('ESLint: no-duplicate-case', ESLINT + 'no-duplicate-case')]
        },
        'no-unreachable': {
            severity: 'warning', category: 'javascript',
            title: 'Code that never runs',
            why: 'It comes after a return, throw, break or continue in the same block.',
            fix: 'Remove it, or move it before the statement that leaves the block.',
            refs: [ref('ESLint: no-unreachable', ESLINT + 'no-unreachable')]
        },
        'no-fallthrough': {
            severity: 'warning', category: 'javascript',
            title: 'A switch case that runs into the next one',
            why: 'Without break, return or throw, the code of the next case runs too.',
            fix: 'End the case with break (or return). If it is meant, add the comment // falls through.',
            refs: [ref('ESLint: no-fallthrough', ESLINT + 'no-fallthrough'), ref('MDN: switch', MDN + 'Reference/Statements/switch')]
        },
        'no-self-assign': {
            severity: 'warning', category: 'javascript',
            title: 'A value assigned to itself',
            why: 'x = x does nothing: usually another variable was meant.',
            fix: 'Assign the value that was meant, or remove the line.',
            refs: [ref('ESLint: no-self-assign', ESLINT + 'no-self-assign')]
        },
        'no-empty': {
            severity: 'info', category: 'javascript',
            title: 'An empty block',
            why: 'An empty if, else or loop body is usually unfinished code.',
            fix: 'Add the missing code, or remove the block. If it is empty on purpose, add a comment inside that says why.',
            refs: [ref('ESLint: no-empty', ESLINT + 'no-empty')]
        },
        'no-constant-condition': {
            severity: 'warning', category: 'javascript',
            title: 'A condition that is always true or always false',
            why: 'if (true), if (0) or a constant ternary: the other branch never runs. Often left over from debugging.',
            fix: 'Remove the condition (keep the branch that runs) or use the real test.',
            refs: [ref('ESLint: no-constant-condition', ESLINT + 'no-constant-condition')]
        },
        'no-sparse-arrays': {
            severity: 'warning', category: 'javascript',
            title: 'An array with an empty slot',
            why: '[a, , b] has a hole: usually a typed comma too many.',
            fix: 'Remove the extra comma, or write undefined explicitly.',
            refs: [ref('ESLint: no-sparse-arrays', ESLINT + 'no-sparse-arrays')]
        },
        'no-with': {
            severity: 'error', category: 'javascript',
            title: 'with statement',
            why: 'It makes every name ambiguous and is forbidden in strict mode.',
            fix: 'Use a variable for the object: var o = a.b.c; o.x = 1;',
            spec: { 5: '#sec-12.10', 2021: '#sec-with-statement' },
            refs: [ref('ESLint: no-with', ESLINT + 'no-with'), ref('MDN: with', MDN + 'Reference/Statements/with')]
        },
        'no-new-wrappers': {
            severity: 'warning', category: 'javascript', fixable: true,
            title: 'new String(), new Number() or new Boolean()',
            why: 'They create objects, not values: new Boolean(false) is truthy and new String("a") !== "a".',
            fix: 'Convert without new: String(x), Number(x), Boolean(x).',
            refs: [ref('ESLint: no-new-wrappers', ESLINT + 'no-new-wrappers')]
        },
        'no-throw-literal': {
            severity: 'info', category: 'javascript',
            title: 'A string or number thrown instead of an Error',
            why: 'It has no stack trace, so the log does not say where it came from.',
            fix: 'throw new Error("what went wrong");',
            refs: [ref('ESLint: no-throw-literal', ESLINT + 'no-throw-literal'), ref('MDN: throw', MDN + 'Reference/Statements/throw')]
        },
        'no-implicit-global': {
            severity: 'warning', category: 'javascript',
            title: 'A value assigned to a variable that is not declared',
            why: 'Without var, let or const the name becomes a global variable. On the server, globals are shared with every other script that runs in the same transaction, which causes bugs that are hard to find.',
            fix: 'Declare the variable (var, or let/const in ES2021 mode), or check the spelling of the name.',
            refs: [ref('ESLint: no-implicit-globals', ESLINT + 'no-implicit-globals'), ref('MDN: var', MDN + 'Reference/Statements/var')]
        },
        'no-redeclare': {
            severity: 'warning', category: 'javascript',
            title: 'A variable declared twice',
            why: 'The second var reuses the first variable: its old value is still there if the new declaration has no value.',
            fix: 'Declare it once, or use another name.',
            refs: [ref('ESLint: no-redeclare', ESLINT + 'no-redeclare')]
        },
        'no-unused-vars': {
            severity: 'info', category: 'javascript',
            title: 'A variable or function that is never used',
            why: 'Unused code makes the script harder to read and can hide a typo (the value was meant for another name).',
            fix: 'Remove it, or use it where it was meant.',
            refs: [ref('ESLint: no-unused-vars', ESLINT + 'no-unused-vars')]
        },
        'no-inner-declarations': {
            severity: 'warning', category: 'javascript', es: 5,
            title: 'A function declared inside a block',
            why: 'In ES5, function declarations are only allowed at the top of a script or function; inside if or loop blocks engines behave differently.',
            fix: 'Move the function out of the block, or assign a function expression: var f = function() { ... };',
            refs: [ref('ESLint: no-inner-declarations', ESLINT + 'no-inner-declarations')]
        },
        'no-var': {
            severity: 'info', category: 'javascript', es: 2021, fixable: true,
            title: 'var in an ECMAScript 2021 script',
            why: 'let and const are scoped to the block, which avoids values leaking out of loops and ifs.',
            fix: 'Use const for values that are not reassigned and let for the others.',
            spec: { 2021: '#sec-let-and-const-declarations' },
            refs: [ref('ESLint: no-var', ESLINT + 'no-var'), ref('MDN: let', MDN + 'Reference/Statements/let')]
        },
        'prefer-const': {
            severity: 'info', category: 'javascript', es: 2021, fixable: true,
            title: 'let that is never reassigned',
            why: 'const tells the reader the value does not change, and the engine stops accidental reassignments.',
            fix: 'Use const.',
            refs: [ref('ESLint: prefer-const', ESLINT + 'prefer-const'), ref('MDN: const', MDN + 'Reference/Statements/const')]
        },
        'br-global-scope': {
            severity: 'info', category: 'javascript',
            title: 'Business rule code outside a function',
            why: 'Variables and functions declared at the top of a business rule are global for the whole transaction: another rule with the same names overwrites them.',
            fix: 'Keep the code inside the function of the default template: (function executeRule(current, previous) { ... })(current, previous);',
            refs: [ref('ServiceNow: Business rules', 'https://www.servicenow.com/docs/r/api-reference/business-rules-classic/c_BusinessRules.html'), ref('MDN: Closures and scope', MDN + 'Closures')]
        },
        'max-depth': {
            severity: 'info', category: 'style',
            title: 'Blocks nested too deeply',
            why: 'Deep nesting (if inside a loop inside an if...) is hard to follow and to test.',
            fix: 'Return early (if (!x) return;), or move the inner part into a function with a clear name.',
            refs: [ref('ESLint: max-depth', ESLINT + 'max-depth')]
        },
        'max-lines-per-function': {
            severity: 'info', category: 'style',
            title: 'A long function',
            why: 'Long functions do several things at once: they are hard to read, test and reuse.',
            fix: 'Split it into smaller functions, each named after what it does.',
            refs: [ref('ESLint: max-lines-per-function', ESLINT + 'max-lines-per-function')]
        },
        'curly': {
            severity: 'info', category: 'style',
            title: 'if, else or a loop without braces, over several lines',
            why: 'A line added later under it looks like part of the block but is not.',
            fix: 'Add braces: if (x) { ... }',
            refs: [ref('ESLint: curly', ESLINT + 'curly')]
        },
        'semi': {
            severity: 'info', category: 'style', fixable: true,
            title: 'A missing semicolon',
            why: 'JavaScript inserts it for you, but not always where you expect (a line that starts with ( or [ continues the previous one). ServiceNow\'s own script editor rules ask for it too.',
            fix: 'End the statement with ;',
            spec: { 5: '#sec-7.9', 2021: '#sec-automatic-semicolon-insertion' },
            refs: [ref('ESLint: semi', ESLINT + 'semi'), ref('MDN: Automatic semicolon insertion', MDN + 'Reference/Lexical_grammar#automatic_semicolon_insertion')]
        },
        'no-extra-semi': {
            severity: 'info', category: 'style', fixable: true,
            title: 'An unnecessary semicolon',
            why: 'A semicolon after a function or block does nothing and looks like a mistake.',
            fix: 'Remove it.',
            refs: [ref('ESLint: no-extra-semi', ESLINT + 'no-extra-semi')]
        },
        'no-trailing-spaces': {
            severity: 'info', category: 'style', fixable: true,
            title: 'Spaces at the end of a line',
            why: 'Invisible changes that show up in update set and version comparisons.',
            fix: 'Remove them (Fix all style does it for the whole script).',
            refs: [ref('ESLint: no-trailing-spaces', ESLINT + 'no-trailing-spaces')]
        },
        'no-mixed-spaces-and-tabs': {
            severity: 'info', category: 'style', fixable: true,
            title: 'Tabs and spaces mixed in the indentation',
            why: 'The code looks indented differently in each editor, which makes the structure hard to read. ServiceNow\'s own script editor rules warn about it too.',
            fix: 'Indent with one kind only (the Rules tab sets which one).',
            refs: [ref('ESLint: no-mixed-spaces-and-tabs', ESLINT + 'no-mixed-spaces-and-tabs')]
        },
        'indent-style': {
            severity: 'info', category: 'style', fixable: true,
            title: 'Indentation that does not match the rest',
            why: 'One indentation style for the whole script keeps the structure easy to see.',
            fix: 'Indent this line like the others (the Rules tab sets tabs or spaces, and how many).',
            refs: [ref('ESLint: indent', ESLINT + 'indent')]
        },
        'max-len': {
            severity: 'info', category: 'style',
            title: 'A long line',
            why: 'Long lines need horizontal scrolling in the script editor and are hard to compare in versions.',
            fix: 'Break the line after an operator or a comma, or move a part into a variable with a clear name.',
            refs: [ref('ESLint: max-len', ESLINT + 'max-len')]
        },
        'no-multiple-empty-lines': {
            severity: 'info', category: 'style', fixable: true,
            title: 'Several empty lines in a row',
            why: 'They spread the code without adding meaning.',
            fix: 'Keep at most the number of empty lines set in the Rules tab.',
            refs: [ref('ESLint: no-multiple-empty-lines', ESLINT + 'no-multiple-empty-lines')]
        },
        'no-irregular-whitespace': {
            severity: 'warning', category: 'style', fixable: true,
            title: 'An invisible special space',
            why: 'Non-breaking or zero-width spaces (often pasted from documents or chats) look like spaces but are not: they can break the code or a string comparison.',
            fix: 'Replace it with a normal space (or remove it).',
            refs: [ref('ESLint: no-irregular-whitespace', ESLINT + 'no-irregular-whitespace')]
        },
        'quotes': {
            severity: 'info', category: 'style', fixable: true, off: true,
            title: 'Quotes that differ from the chosen style',
            why: 'One quote style makes the code consistent.',
            fix: 'Use the quote style set in the Rules tab.',
            refs: [ref('ESLint: quotes', ESLINT + 'quotes')]
        }
    });

    /**
     * Names that scripts assign without declaring them, by design: the platform reads them after
     * the script (answer in conditions and ACLs, data in widgets...).
     */
    var PLATFORM_GLOBALS = ['answer', 'data', 'result', 'outputs', 'status', 'response', 'current', 'previous', 'g_scratchpad', 'options', 'input', 'template', 'email', 'event', 'action', 'workflow', 'activity', 'producer', 'cart', 'parm1', 'parm2', 'context', 'vaVars', 'vaInputs', 'vaSystem', 'target', 'source', 'map', 'log', 'error', 'error_message', 'ignore', 'status_message'];

    // eslint-disable-next-line no-control-regex -- the vertical tab and form feed are what it finds
    var IRREGULAR_SPACE = /[\u000B\u000C\u0085\u00A0\u1680\u180E\u2000-\u200B\u2028\u2029\u202F\u205F\u3000\uFEFF]/;

    /** Nodes and their children, with the parent and the path of ancestors. */
    function walkAst(node, visit, parent, ancestors) {
        if (!node || typeof node.type !== 'string') return;
        var path = ancestors || [];
        if (visit(node, parent, path) === false) return;
        path.push(node);
        for (var key in node) {
            if (key === 'loc' || key === 'start' || key === 'end' || key === 'type') continue;
            var value = node[key];
            if (Array.isArray(value)) {
                for (var i = 0; i < value.length; i++) if (value[i] && typeof value[i].type === 'string') walkAst(value[i], visit, node, path);
            } else if (value && typeof value.type === 'string') {
                walkAst(value, visit, node, path);
            }
        }
        path.pop();
    }

    var ES2021_FEATURES = {
        ArrowFunctionExpression: 'an arrow function (=>)', TemplateLiteral: 'a template literal (`...`)', ClassDeclaration: 'a class', ClassExpression: 'a class',
        ForOfStatement: 'for...of', SpreadElement: 'spread (...)', RestElement: 'a rest parameter (...)', ObjectPattern: 'destructuring', ArrayPattern: 'destructuring',
        AssignmentPattern: 'a default parameter value', ChainExpression: 'optional chaining (?.)', AwaitExpression: 'await'
    };

    /** The first ES2021 construct of an AST, for the es-version message. */
    function firstModernSyntax(ast) {
        var found = null;
        walkAst(ast, function(node) {
            if (found) return false;
            if (node.type === 'VariableDeclaration' && node.kind !== 'var') found = { node: node, what: node.kind };
            else if (ES2021_FEATURES[node.type]) found = { node: node, what: ES2021_FEATURES[node.type] };
            else if (node.type === 'Property' && (node.shorthand || node.method)) found = { node: node, what: node.shorthand ? 'a shorthand property' : 'a method shorthand' };
            else if (node.type === 'LogicalExpression' && node.operator === '??') found = { node: node, what: 'the ?? operator' };
            else if (node.type === 'Literal' && node.bigint) found = { node: node, what: 'a BigInt' };
            else if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && (node.async || node.generator)) found = { node: node, what: node.async ? 'an async function' : 'a generator' };
            return !found;
        });
        return found;
    }

    /**
     * The dominant indentation of a script: tabs, or spaces with their size (2 or 4). Lines indented
     * with spaces only decide the size: 2 when some indents are not multiples of 4.
     */
    function detectIndent(lines) {
        var tabs = 0, spaces = 0, twos = 0;
        lines.forEach(function(line) {
            var lead = /^[ \t]*/.exec(line)[0];
            if (!line.trim() || !lead || /^\s*\*/.test(line)) return; // empty, top level, block comment bodies
            if (lead[0] === '\t') { tabs++; return; }
            spaces++;
            if (/^ +$/.test(lead) && lead.length % 4 !== 0 && lead.length % 2 === 0) twos++;
        });
        if (!tabs && !spaces) return null;
        if (tabs > spaces) return { style: 'tabs', size: 1 };
        return { style: 'spaces', size: twos > spaces / 4 ? 2 : 4 };
    }

    /**
     * The JavaScript and readability rules. Edits (fixes) are { start, end, text } in the code.
     * @param {string} text
     * @param {{ masked: string, texts: number[][] }} masks the text with comments and strings blanked (maskCode)
     * @param {{ kind?: string, table?: string, ecma?: number, style?: object }} opts
     * @param {function} add add(ruleId, offset, detail, severity, extra)
     */
    function javaScriptRules(text, masks, opts, add) {
        var style = {};
        Object.keys(STYLE_DEFAULTS).forEach(function(k) { style[k] = opts.style && opts.style[k] !== undefined ? opts.style[k] : STYLE_DEFAULTS[k]; });
        var ecma = opts.ecma === 5 ? 5 : 2021;

        var parsed = parseScript(text, ecma, add);
        // The text rules need no parser and still help when the code does not compile.
        textRules(text, masks.masked, multiLineTexts(text, parsed, masks.texts), style, add);
        if (!parsed) return { parsed: false };
        try {
            treeRules(text, parsed, opts, ecma, style, add);
        } catch (error) {
            if (!isStackError(error)) throw error;
            add('too-deep', 0);
            return { parsed: false };
        }
        return { parsed: true };
    }

    /** The browser ran out of stack: acorn turns that into a syntax error of its own. */
    function isStackError(error) {
        return error instanceof RangeError || /stack space|call stack|too much recursion/i.test(String(error && error.message));
    }

    /** Offsets of the line breaks that are part of a string or a template literal. */
    function multiLineTexts(text, parsed, maskedTexts) {
        var ranges = maskedTexts;
        if (parsed) {
            // The parser also knows the templates inside templates.
            try {
                ranges = [];
                walkAst(parsed.ast, function(n) {
                    if (n.type === 'TemplateElement' || (n.type === 'Literal' && n.loc.start.line !== n.loc.end.line)) ranges.push([n.start, n.end]);
                    return true;
                });
            } catch (error) {
                if (!isStackError(error)) throw error;
                ranges = maskedTexts;
            }
        }
        var breaks = new Set();
        ranges.forEach(function(range) {
            for (var at = text.indexOf('\n', range[0]); at > -1 && at < range[1]; at = text.indexOf('\n', at + 1)) breaks.add(at);
        });
        return breaks;
    }

    /** The rules that need the parsed code. */
    function treeRules(text, parsed, opts, ecma, style, add) {
        var ast = parsed.ast;
        parsed.semicolons.forEach(function(pos) {
            // A statement that ends at the end of a line with no semicolon. Not after } of a block-like expression.
            add('semi', pos, '', null, { edits: [{ start: pos, end: pos, text: ';' }] });
        });

        var scoping = buildScopes(ast, ecma, add);
        var ctx = {
            text: text, opts: opts, add: add, ecma: ecma, server: opts.kind === 'server' || opts.kind === 'mixed',
            depthLimit: Number(style.maxDepth) || 0, functionLimit: Number(style.maxFunctionLines) || 0, scope: null
        };
        // Pass 2: references, writes, and the rules that need the tree.
        walkAst(ast, function(n, parent, path) {
            ctx.scope = innermostScope(scoping, path);
            var check = NODE_CHECKS[n.type];
            if (check) check(n, parent, path, ctx);
            checkDepth(n, parent, path, ctx);
            return true;
        });

        declarationRules(scoping.scopes, ast, ecma, add);
        if (opts.table === 'sys_script' && ctx.server) businessRuleScope(ast, add);
        if (style.quotes === 'single' || style.quotes === 'double') quoteRules(ast, text, style.quotes === 'single' ? "'" : '"', add);
    }

    /**
     * Indentation, trailing spaces, line length, empty lines and unusual spaces, line by line.
     * inText: the line breaks inside strings and templates, where spaces are part of the value.
     */
    function textRules(text, masked, inText, style, add) {
        var lines = text.split('\n');
        var offset = 0;
        var detected = detectIndent(lines);
        var wanted = style.indent === 'tabs' ? { style: 'tabs', size: 1 } : style.indent === 'spaces' ? { style: 'spaces', size: Number(style.indentSize) || 4 } : detected;
        var unit = wanted ? (wanted.style === 'tabs' ? '\t' : new Array(wanted.size + 1).join(' ')) : '';
        var empty = 0;
        var maxEmpty = Number(style.maxEmptyLines);
        lines.forEach(function(line, i) {
            var body = line.replace(/\r$/, '');
            var lead = /^[ \t]*/.exec(body)[0];
            var startsInText = inText.has(offset - 1);
            var kept = body.length;
            while (kept && (body[kept - 1] === ' ' || body[kept - 1] === '\t')) kept--;
            if (kept < body.length && body.trim() && !inText.has(offset + line.length)) add('no-trailing-spaces', offset + kept, '', null, { edits: [{ start: offset + kept, end: offset + body.length, text: '' }] });
            if (body.trim() && !startsInText && wanted && lead && !/^\s*\*/.test(body)) indentRule(lead, offset, wanted, unit, style, add);
            var max = Number(style.maxLen) || 0;
            var visible = body.replace(/\t/g, '    ');
            if (max && visible.length > max && !/^\s*(\/\/|\*|\/\*)/.test(body) && !/https?:\/\//.test(body)) add('max-len', offset + Math.min(body.length, max), visible.length + ' characters; the limit is ' + max + '.');
            // What follows the last line break is the end of the file, not a line.
            var endOfFile = i === lines.length - 1 && !line;
            empty = body.trim() || startsInText || endOfFile ? 0 : empty + 1;
            if (empty === maxEmpty + 1) {
                // Remove this empty line and the following ones.
                var end = offset;
                for (var k = i; k < lines.length && !lines[k].trim(); k++) end += lines[k].length + 1;
                add('no-multiple-empty-lines', offset, 'More than ' + maxEmpty + ' empty line' + (maxEmpty === 1 ? '' : 's') + '.', null, { edits: [{ start: offset, end: Math.min(end, text.length), text: '' }] });
            }
            // Outside strings and comments only: there a special space may be meant.
            var inCode = IRREGULAR_SPACE.exec(masked.slice(offset, offset + body.length));
            if (inCode && !startsInText && !inText.has(offset + line.length)) {
                var at = offset + inCode.index;
                var ch = body.charAt(inCode.index);
                add('no-irregular-whitespace', at, 'Character U+' + ('000' + ch.charCodeAt(0).toString(16).toUpperCase()).slice(-4) + '.', null,
                    { edits: [{ start: at, end: at + 1, text: /[\u200B\uFEFF]/.test(ch) ? '' : ' ' }] });
            }
            offset += line.length + 1;
        });
    }

    /** Tabs and spaces mixed, or the other indent style than the script's (or the settings'). */
    function indentRule(lead, offset, wanted, unit, style, add) {
        var hasTab = lead.indexOf('\t') > -1;
        // Tabs then spaces is alignment (smart tabs); a space before a tab is a mix.
        var mixed = / \t/.test(lead);
        var size = wanted.style === 'tabs' ? 4 : wanted.size;
        var width = 0;
        // A tab moves to the next tab stop, as editors show it.
        for (var c = 0; c < lead.length; c++) width = lead[c] === '\t' ? width + size - (width % size) : width + 1;
        var levels = Math.floor(width / size);
        var fixed = new Array(levels + 1).join(unit) + new Array(width - levels * size + 1).join(' ');
        if (fixed === lead) return; // less than one level: nothing to change
        var edit = { edits: [{ start: offset, end: offset + lead.length, text: fixed }] };
        if (mixed) {
            add('no-mixed-spaces-and-tabs', offset, '', null, edit);
        } else if ((wanted.style === 'tabs' && !hasTab && lead.length >= 2) || (wanted.style === 'spaces' && hasTab)) {
            add('indent-style', offset, 'This line is indented with ' + (hasTab ? 'tabs' : 'spaces') + '; the script uses '
                + (wanted.style === 'tabs' ? 'tabs' : wanted.size + ' spaces') + (style.indent === 'auto' ? ' (most of its lines)' : '') + '.', null, edit);
        }
    }

    /**
     * Parses the script for its JavaScript version. On a syntax error, reports it (or, in ES5, the
     * newer syntax that needs ES12 mode) and returns null.
     * @returns {{ ast: object, semicolons: number[] }|null}
     */
    function parseScript(text, ecma, add) {
        var acorn = parserApi();
        if (!acorn) return null;
        var semicolons = [];
        var options = { ecmaVersion: ecma, sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true, locations: true, preserveParens: true, onInsertedSemicolon: function(pos) { semicolons.push(pos); } };
        try {
            return { ast: acorn.parse(text, options), semicolons: semicolons };
        } catch (error) {
            if (isStackError(error)) {
                add('too-deep', 0);
                return null;
            }
            var where = typeof error.pos === 'number' ? error.pos : 0;
            if (ecma === 5) {
                try {
                    var modern = acorn.parse(text, { ecmaVersion: 2021, sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true, locations: true });
                    var first = firstModernSyntax(modern);
                    add('es-version', first ? first.node.start : where, 'It uses ' + (first ? first.what : 'newer syntax') + ', which needs ECMAScript 2021 (ES12) mode.');
                    return null;
                } catch (e) {
                    if (isStackError(e)) {
                        add('too-deep', 0);
                        return null;
                    }
                    // Otherwise a real syntax error: reported below.
                }
            }
            add('syntax-error', where, String(error.message).replace(/ ?\(\d+:\d+\)$/, '').slice(0, 300) + ' (' + ECMA_VERSIONS[ecma].label + ').');
            return null;
        }
    }

    /**
     * Pass 1: scopes and declarations (var and function declarations are hoisted; let, const and
     * class are block scoped from ES2015). Reports var declared twice in one function.
     * @returns {{ scopes: object[], scopeOf: Map, program: object }}
     */
    function buildScopes(ast, ecma, add) {
        var scopes = [];
        var scopeOf = new Map();
        function newScope(node, kind, parentScope) {
            var s = { node: node, kind: kind, parent: parentScope, names: Object.create(null), top: kind === 'program' };
            scopes.push(s);
            scopeOf.set(node, s);
            return s;
        }
        function declare(scope, id, kind, node) {
            if (!id) return;
            if (id.type === 'Identifier') {
                var existing = scope.names[id.name];
                if (existing && kind === 'var' && existing.kind === 'var') add('no-redeclare', id.start, '"' + id.name + '" is declared on line ' + existing.line + ' too.');
                if (!existing) scope.names[id.name] = { kind: kind, node: id, decl: node, line: id.loc.start.line, refs: 0, writes: 0 };
                return;
            }
            patternNames(id).forEach(function(inner) { declare(scope, inner, kind, node); });
        }
        var program = newScope(ast, 'program', null);
        (function build(node, scope) {
            walkAst(node, function(n, parent) {
                if (n === node) return true;
                if (/^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(n.type)) {
                    if (n.type === 'FunctionDeclaration') declare(functionScopeOf(scope), n.id, 'function', n);
                    var fs = newScope(n, 'function', scope);
                    if (n.type === 'FunctionExpression' && n.id) declare(fs, n.id, 'self', n);
                    n.params.forEach(function(p) { declare(fs, p, 'param', n); });
                    build(n.body, fs);
                    return false;
                }
                if (n.type === 'ClassDeclaration') declare(scope, n.id, 'let', n);
                if (n.type === 'VariableDeclaration') {
                    var target = n.kind === 'var' ? functionScopeOf(scope) : scope;
                    n.declarations.forEach(function(d) { declare(target, d.id, n.kind, d); });
                }
                if (n.type === 'CatchClause') {
                    var cs = newScope(n, 'block', scope);
                    if (n.param) declare(cs, n.param, 'param', n);
                    build(n.body, cs);
                    return false;
                }
                if (ecma > 5 && /^(BlockStatement|ForStatement|ForInStatement|ForOfStatement)$/.test(n.type) && parent && parent.type !== 'CatchClause') {
                    var bs = newScope(n, 'block', scope);
                    build(n.type === 'BlockStatement' ? { type: 'Wrapper', body: n.body } : n, bs);
                    return false;
                }
                return true;
            });
        })(ast.type === 'Program' ? { type: 'Wrapper', body: ast.body } : ast, program);
        return { scopes: scopes, scopeOf: scopeOf, program: program };
    }

    /** The identifiers and nested patterns one level inside a destructuring pattern. */
    function patternNames(id) {
        if (id.type === 'ObjectPattern') return id.properties.map(function(p) { return p.type === 'RestElement' ? p.argument : p.value; });
        if (id.type === 'ArrayPattern') return id.elements.filter(Boolean);
        if (id.type === 'AssignmentPattern') return [id.left];
        if (id.type === 'RestElement') return [id.argument];
        return [];
    }

    function functionScopeOf(s) {
        while (s && s.kind === 'block') s = s.parent;
        return s;
    }

    function innermostScope(scoping, path) {
        for (var i = path.length - 1; i >= 0; i--) {
            if (scoping.scopeOf.has(path[i])) return scoping.scopeOf.get(path[i]);
        }
        return scoping.program;
    }

    function resolveName(name, scope) {
        for (var s = scope; s; s = s.parent) {
            if (s.names[name]) return s.names[name];
        }
        return null;
    }

    /** True when the identifier reads or writes a variable (not a property name, label or declaration). */
    function isReference(n, parent) {
        if (!parent) return true;
        if (parent.type === 'MemberExpression' && parent.property === n && !parent.computed) return false;
        if ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parent.key === n && !parent.computed) return !!(parent.shorthand && parent.value === n);
        if (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return false;
        if (/^(FunctionDeclaration|FunctionExpression|ClassDeclaration|ClassExpression)$/.test(parent.type) && parent.id === n) return false;
        if (parent.type === 'VariableDeclarator' && parent.id === n) return false;
        if (/^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(parent.type) && parent.params.indexOf(n) > -1) return false;
        return !(parent.type === 'CatchClause' && parent.param === n);
    }

    /** gr.field, current.field: a GlideElement, compared on purpose with == (it converts to the value). */
    function isGlideField(node) {
        var n = node.type === 'ParenthesizedExpression' ? node.expression : node;
        return n.type === 'MemberExpression' || (n.type === 'CallExpression' && n.callee.type === 'MemberExpression');
    }

    function unwrap(node) {
        while (node && node.type === 'ParenthesizedExpression') node = node.expression;
        return node;
    }

    function isConstant(node) {
        node = unwrap(node);
        if (!node) return false;
        if (/^(Literal|ObjectExpression|ArrayExpression|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)) return true;
        if (node.type === 'UnaryExpression' && node.operator !== 'typeof' && node.operator !== 'delete') return isConstant(node.argument);
        return false;
    }

    function isNaNNode(node) {
        var s = unwrap(node);
        return (s.type === 'Identifier' && s.name === 'NaN') || (s.type === 'MemberExpression' && !s.computed && s.object.name === 'Number' && s.property.name === 'NaN');
    }

    var TYPEOF_RESULTS = ['undefined', 'object', 'boolean', 'number', 'string', 'function', 'symbol', 'bigint'];
    var NESTING_BLOCKS = { IfStatement: 1, ForStatement: 1, ForInStatement: 1, ForOfStatement: 1, WhileStatement: 1, DoWhileStatement: 1, SwitchStatement: 1, TryStatement: 1 };

    function isElseIf(node, parent) {
        return node.type === 'IfStatement' && !!parent && parent.type === 'IfStatement' && parent.alternate === node;
    }

    /** if, else, for and while bodies: braces, and empty blocks without a comment. */
    function checkBranches(n, ctx) {
        [n.consequent, n.alternate, n.body].forEach(function(b) {
            if (b && b.type !== 'BlockStatement' && b.type !== 'IfStatement' && b.loc.start.line !== n.loc.start.line) ctx.add('curly', b.start);
            if (b && b.type === 'BlockStatement' && !b.body.length && !/\/[/*]/.test(ctx.text.slice(b.start, b.end))) ctx.add('no-empty', b.start);
        });
    }

    function checkTest(n, parent, path, ctx) {
        var test = n.test;
        var text = ctx.text;
        if (test && test.type === 'AssignmentExpression') ctx.add('no-cond-assign', test.start, text.slice(test.start, test.end).slice(0, 60));
        if (test && isConstant(test) && !(n.type === 'WhileStatement' && unwrap(test).value === true) && n.type !== 'ForStatement') ctx.add('no-constant-condition', test.start, text.slice(test.start, test.end).slice(0, 60));
        if (n.type !== 'ConditionalExpression') checkBranches(n, ctx);
    }

    /** The type a side always has ('string' for typeof x and for text), or '' when it can differ. */
    function knownType(side) {
        side = unwrap(side);
        if (side.type === 'UnaryExpression' && side.operator === 'typeof') return 'string';
        return side.type === 'Literal' && side.value !== null && !side.regex ? typeof side.value : '';
    }

    function sameKnownType(a, b) { return !!knownType(a) && knownType(a) === knownType(b); }

    function checkEquality(n, ctx) {
        var isNull = function(side) { side = unwrap(side); return side.type === 'Literal' && side.value === null; };
        if ((n.operator !== '==' && n.operator !== '!=') || isNull(n.left) || isNull(n.right)) return;
        var opStart = ctx.text.indexOf(n.operator, n.left.end);
        var glide = isGlideField(n.left) || isGlideField(n.right);
        // Comparing a GlideElement with == converts it on purpose, and "5" == 5 is true: an automatic
        // fix only where both sides always have the same type, so the result cannot change.
        ctx.add('eqeqeq', opStart, glide ? 'One side may be a GlideRecord field (an object): === would compare the object. Compare its value instead.' : '', null,
            !glide && sameKnownType(n.left, n.right) ? { edits: [{ start: opStart, end: opStart + 2, text: n.operator + '=' }] } : null);
    }

    function checkNaNCompare(n, ctx) {
        if (!/^[!=]==?$|^[<>]=?$/.test(n.operator) || !(isNaNNode(n.left) || isNaNNode(n.right))) return;
        var other = isNaNNode(n.left) ? n.right : n.left;
        var negate = n.operator.charAt(0) === '!';
        ctx.add('use-isnan', n.start, '', null, /^[!=]/.test(n.operator)
            ? { edits: [{ start: n.start, end: n.end, text: (negate ? '!' : '') + 'isNaN(' + ctx.text.slice(other.start, other.end) + ')' }] } : null);
    }

    function checkTypeof(n, ctx) {
        if (!/^[!=]==?$/.test(n.operator)) return;
        var isTypeof = function(side) { side = unwrap(side); return side.type === 'UnaryExpression' && side.operator === 'typeof'; };
        var pair = isTypeof(n.left) ? unwrap(n.right) : isTypeof(n.right) ? unwrap(n.left) : null;
        if (pair && pair.type === 'Literal' && typeof pair.value === 'string' && TYPEOF_RESULTS.indexOf(pair.value) < 0) ctx.add('valid-typeof', pair.start, '"' + pair.value + '"');
    }

    /** Whether the code after this statement is never reached: break, return..., also in every branch of an if or try. */
    function alwaysLeaves(n) {
        if (!n) return false;
        if (/^(BreakStatement|ReturnStatement|ThrowStatement|ContinueStatement)$/.test(n.type)) return true;
        if (n.type === 'BlockStatement') return n.body.some(alwaysLeaves);
        if (n.type === 'IfStatement') return alwaysLeaves(n.consequent) && alwaysLeaves(n.alternate);
        if (n.type === 'TryStatement') return alwaysLeaves(n.finalizer) || (alwaysLeaves(n.block) && (!n.handler || alwaysLeaves(n.handler.body)));
        return false;
    }

    function checkSwitch(n, ctx) {
        var seen = Object.create(null);
        n.cases.forEach(function(c, i) {
            if (c.test) {
                var key = ctx.text.slice(c.test.start, c.test.end).replace(/\s+/g, '');
                if (seen[key]) ctx.add('no-duplicate-case', c.start, 'case ' + key.slice(0, 40));
                seen[key] = true;
            }
            var last = c.consequent[c.consequent.length - 1];
            var next = n.cases[i + 1];
            if (!next || !last) return;
            var marked = /falls?\s?through/i.test(ctx.text.slice(last.end, next.start));
            if (!c.consequent.some(alwaysLeaves) && !marked) ctx.add('no-fallthrough', next.start);
        });
    }

    function checkBlock(n, parent, path, ctx) {
        var body = n.body;
        for (var i = 0; i < body.length - 1; i++) {
            if (/^(ReturnStatement|ThrowStatement|BreakStatement|ContinueStatement)$/.test(body[i].type)) {
                // Hoisted function declarations and var without a value still count as reached.
                var after = body.slice(i + 1).filter(function(s) { return s.type !== 'FunctionDeclaration' && !(s.type === 'VariableDeclaration' && s.kind === 'var' && s.declarations.every(function(d) { return !d.init; })); });
                if (after.length) ctx.add('no-unreachable', after[0].start);
                break;
            }
        }
        if (n.type === 'BlockStatement' && ctx.ecma === 5 && parent && NESTING_BLOCKS[parent.type] !== undefined) {
            body.forEach(function(s) { if (s.type === 'FunctionDeclaration') ctx.add('no-inner-declarations', s.start, 'function ' + s.id.name); });
        }
    }

    function checkFunctionLength(n, parent, path, ctx) {
        var length = n.loc.end.line - n.loc.start.line + 1;
        // Wrappers are not counted (as ESLint's IIFEs option): the executeRule template,
        // (function() { ... })() and module factories passed to a top-level call.
        var calledRightAway = parent && parent.type === 'CallExpression' && (parent.callee === n || path.length <= 3);
        var wrappedCall = parent && parent.type === 'ParenthesizedExpression' && path[path.length - 2] && path[path.length - 2].type === 'CallExpression';
        if (ctx.functionLimit && length > ctx.functionLimit && !calledRightAway && !wrappedCall) ctx.add('max-lines-per-function', n.start, (n.id ? n.id.name + ': ' : '') + length + ' lines; the limit is ' + ctx.functionLimit + '.');
    }

    /** Blocks nested deeper than the limit inside one function (else if counts as one level). */
    function checkDepth(n, parent, path, ctx) {
        if (!ctx.depthLimit || !NESTING_BLOCKS[n.type] || isElseIf(n, parent)) return;
        var depth = 1;
        for (var p = path.length - 1; p >= 0 && !/Function/.test(path[p].type); p--) {
            if (NESTING_BLOCKS[path[p].type] && !isElseIf(path[p], path[p - 1])) depth++;
        }
        if (depth === ctx.depthLimit + 1) ctx.add('max-depth', n.start, 'Depth ' + depth + '; the limit is ' + ctx.depthLimit + '.');
    }

    /** Whether an identifier is assigned to: =, ++, for...of/in, destructuring, also in parentheses. */
    function isWriteTarget(n, path) {
        var child = n;
        for (var i = path.length - 1; i >= 0; i--) {
            var p = path[i];
            if (p.type === 'UpdateExpression') return true;
            if (/^(AssignmentExpression|ForOfStatement|ForInStatement)$/.test(p.type)) return p.left === child;
            var inPattern = /^(ArrayPattern|ObjectPattern|RestElement|ParenthesizedExpression)$/.test(p.type)
                || (p.type === 'Property' && p.value === child) || (p.type === 'AssignmentPattern' && p.left === child);
            if (!inPattern) return false;
            child = p;
        }
        return false;
    }

    /** The checks per kind of syntax node: check(node, parent, path, ctx). */
    var NODE_CHECKS = {
        Identifier: function(n, parent, path, ctx) {
            if (!isReference(n, parent)) return;
            var decl = resolveName(n.name, ctx.scope);
            var written = isWriteTarget(n, path);
            if (decl) {
                if (written) decl.writes++;
                if (!written || parent.type === 'UpdateExpression' || parent.operator !== '=') decl.refs++;
            } else if (written && PLATFORM_GLOBALS.indexOf(n.name) < 0 && !/^g_/.test(n.name)) {
                ctx.add('no-implicit-global', n.start, '"' + n.name + '" is not declared in this script.', ctx.server ? null : 'info');
            }
        },
        BinaryExpression: function(n, parent, path, ctx) {
            checkEquality(n, ctx);
            checkNaNCompare(n, ctx);
            checkTypeof(n, ctx);
        },
        CallExpression: function(n, parent, path, ctx) {
            if (n.callee.type === 'Identifier' && n.callee.name === 'parseInt' && n.arguments.length === 1 && n.arguments[0].type !== 'SpreadElement' && !resolveName('parseInt', ctx.scope)) {
                ctx.add('radix', n.start, '', null, { edits: [{ start: n.arguments[0].end, end: n.arguments[0].end, text: ', 10' }] });
            }
        },
        NewExpression: function(n, parent, path, ctx) {
            if (n.callee.type === 'Identifier' && /^(String|Number|Boolean)$/.test(n.callee.name) && !resolveName(n.callee.name, ctx.scope)) {
                // new String without parentheses would become the function itself.
                var called = ctx.text.slice(n.callee.end, n.end).indexOf('(') > -1;
                ctx.add('no-new-wrappers', n.start, 'new ' + n.callee.name + '(...)', null, called ? { edits: [{ start: n.start, end: n.callee.start, text: '' }] } : null);
            }
        },
        IfStatement: checkTest,
        WhileStatement: checkTest,
        DoWhileStatement: checkTest,
        ForStatement: checkTest,
        ConditionalExpression: checkTest,
        ObjectExpression: function(n, parent, path, ctx) {
            var keys = Object.create(null);
            n.properties.forEach(function(p) {
                if (p.type !== 'Property' || p.computed || p.kind !== 'init') return;
                var k = p.key.type === 'Identifier' ? p.key.name : String(p.key.value);
                if (keys[k]) {
                    ctx.add('no-dupe-keys', p.key.start, '"' + k + '" is also on line ' + keys[k] + '.');
                } else {
                    keys[k] = p.loc.start.line;
                }
            });
        },
        SwitchStatement: function(n, parent, path, ctx) { checkSwitch(n, ctx); },
        BlockStatement: checkBlock,
        Program: checkBlock,
        EmptyStatement: function(n, parent, path, ctx) {
            if (parent && (parent.type === 'Program' || parent.type === 'BlockStatement')) ctx.add('no-extra-semi', n.start, '', null, { edits: [{ start: n.start, end: n.end, text: '' }] });
        },
        ArrayExpression: function(n, parent, path, ctx) {
            if (n.elements.some(function(e) { return e === null; })) ctx.add('no-sparse-arrays', n.start);
        },
        WithStatement: function(n, parent, path, ctx) { ctx.add('no-with', n.start); },
        ThrowStatement: function(n, parent, path, ctx) {
            var thrown = unwrap(n.argument);
            var joined = thrown.type === 'BinaryExpression' && thrown.operator === '+' && (unwrap(thrown.left).type === 'Literal' || unwrap(thrown.right).type === 'Literal');
            if (thrown.type === 'Literal' || thrown.type === 'TemplateLiteral' || joined) ctx.add('no-throw-literal', n.argument.start);
        },
        AssignmentExpression: function(n, parent, path, ctx) {
            var l = unwrap(n.left);
            var r = unwrap(n.right);
            var same = ctx.text.slice(l.start, l.end) === ctx.text.slice(r.start, r.end);
            if (n.operator === '=' && same && (l.type === 'Identifier' || l.type === 'MemberExpression')) ctx.add('no-self-assign', n.start, ctx.text.slice(l.start, l.end));
        },
        VariableDeclaration: function(n, parent, path, ctx) {
            // A script include is found through its top-level name (var Name = Class.create()):
            // that declaration stays var.
            var includeName = !!parent && parent.type === 'Program' && ctx.opts.table === 'sys_script_include';
            if (ctx.ecma > 5 && n.kind === 'var' && !includeName) ctx.add('no-var', n.start);
        },
        FunctionDeclaration: checkFunctionLength,
        FunctionExpression: checkFunctionLength,
        ArrowFunctionExpression: checkFunctionLength
    };

    /**
     * Unused variables (inside functions: top-level names are entry points the platform calls),
     * and let that could be const.
     */
    function declarationRules(scopes, ast, ecma, add) {
        var declarationOf = new Map();
        walkAst(ast, function(n) {
            if (n.type === 'VariableDeclaration') n.declarations.forEach(function(d) { declarationOf.set(d, n); });
            return true;
        });
        scopes.forEach(function(s) {
            Object.keys(s.names).forEach(function(name) {
                var d = s.names[name];
                if (ecma > 5 && d.kind === 'let' && !d.writes && d.decl.type === 'VariableDeclarator' && d.decl.init) {
                    var declaration = declarationOf.get(d.decl);
                    var allConst = declaration && declaration.declarations.every(function(x) { var dd = x.id.type === 'Identifier' && s.names[x.id.name]; return dd && !dd.writes && x.init; });
                    if (allConst && declaration.declarations[0] === d.decl) add('prefer-const', declaration.start, 'let ' + name, null, { edits: [{ start: declaration.start, end: declaration.start + 3, text: 'const' }] });
                }
                if (s.top || d.kind === 'param' || d.kind === 'self' || /^_/.test(name) || d.refs) return;
                add('no-unused-vars', d.node.start, (d.kind === 'function' ? 'Function "' : '"') + name + '" is declared but never used.');
            });
        });
    }

    /** Business rule code outside a function: its names leak into the shared global scope. */
    function businessRuleScope(ast, add) {
        var leaked = ast.body.filter(function(s) { return s.type === 'VariableDeclaration' || s.type === 'FunctionDeclaration'; });
        if (!leaked.length) return;
        var names = leaked.map(function(s) {
            return s.type === 'FunctionDeclaration' ? 'function ' + s.id.name : s.kind + ' ' + s.declarations.map(function(x) { return x.id.name || '…'; }).join(', ');
        });
        add('br-global-scope', leaked[0].start, names.slice(0, 4).join('; '));
    }

    /** Strings in the other kind of quotes than the settings ask for (directives such as 'use strict' left alone). */
    function quoteRules(ast, text, want, add) {
        walkAst(ast, function(n, parent) {
            if (n.type !== 'Literal' || typeof n.value !== 'string' || (parent && parent.type === 'ExpressionStatement' && parent.directive)) return true;
            var raw = text.slice(n.start, n.end);
            if (raw[0] !== want && raw.indexOf(want) < 0) add('quotes', n.start, raw.slice(0, 30), null, { edits: [{ start: n.start, end: n.end, text: want + raw.slice(1, -1).replace(/\\(['"])/g, '$1') + want }] });
            return true;
        });
    }

    /* ====================================================================== *
     * 3. The log scan: groups, criticality, causes and fixes
     * ====================================================================== */

    var LEVELS = ['critical', 'high', 'medium', 'low'];
    var LEVEL_LABEL = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

    /**
     * Known errors. The first rule whose pattern matches the message decides the group's level,
     * title, cause and fixes. platform: the platform's own jobs, where usually nothing is to be
     * fixed in your code (hidden unless "Show platform noise" is on). They are checked first.
     * Captured groups are used in `title` and `cause` as {1}, {2}...
     */
    var LOG_RULES = Object.freeze([
        // This app's own audit trail: a script-runner run is logged as a warning on purpose.
        {
            id: 'iau-script-run-audit', level: 'low', platform: true,
            pattern: /^\[Instance Admin Utilities\] Script run by ([\w.@-]+) in scope ([\w]+):/,
            title: 'Script runs (audit trail of this app)',
            cause: 'Instance Administrator Utilities logs every script-runner run, with the user ({1}), the scope ({2}) and the script, so that admins can see who ran what. Not an error.',
            fixes: ['Nothing to fix. To stop script runs, set the x_iau_app.script_runner.enabled property to false.']
        },
        // The platform's own jobs first: their messages look like real failures (credential errors, 401).
        {
            id: 'platform-usage-analytics', level: 'low', platform: true,
            pattern: /UADownloader|USAGEANALYTICS|UsageEventsDownloader|UXADownloader|Analytics framework send status|Failed to send scoped app information|LicensingCacheManager|PM_LICENSE_CHECK_ERROR|sn_pd_context|sys_pd_context/,
            title: 'Usage analytics and licensing jobs',
            cause: 'The platform\'s own usage and licensing jobs could not reach ServiceNow\'s servers. Common on personal developer instances; nothing in your code.',
            fixes: ['Nothing to do on a developer instance. On a customer instance, open a case with ServiceNow if it continues.']
        },
        {
            id: 'platform-jobs', level: 'low', platform: true,
            pattern: /DMTableCleaner|MIF is disabled|DataCollectorJob|Async Up-Down counter|SDU stats not present|WDF Warn|RecommendationModelScoreGenerator|NAV_ITEM_SELECTED_RELAY|CatalogScriptStaticAnalyser|Could not find sys_plugins record|has missing dependency on|checkDCSupportsTLS|sncmlscheduler|Update parent app for experience|No\/Invalid breakdown mapping|Error rolling up for date time range/,
            title: 'Platform job messages',
            cause: 'Messages from the platform\'s own background jobs. Usually nothing in your code.',
            fixes: ['Nothing to do unless a feature you use is broken.']
        },
        {
            id: 'missing-servicenow-app', level: 'low', platform: true,
            pattern: /(?:^|[^\w$.])(?:global\.)?(sn_\w+)(?:\.[\w.$]+)?"? is not defined/,
            title: 'ServiceNow application {1} is not available',
            cause: 'Code, usually the platform\'s own, calls the ServiceNow application {1}, which is not installed or not active on this instance.',
            fixes: ['If a feature you use needs it, install or activate {1}.', 'In your own code, check first that the application is active (new GlidePluginManager().isActive(...)).']
        },
        {
            id: 'script-not-defined', level: 'critical',
            pattern: /(?:^|[^\w$.])([\w$.]+)"? is not defined/,
            title: 'Script error: {1} is not defined',
            cause: 'A script uses {1}, which does not exist where it runs: a script include or variable that is misspelled, inactive, from a plugin that is not installed, or not accessible from this scope (scoped script includes need their scope prefix, such as x_acme_app.MyUtil).',
            fixes: ['Open the script (link below) at the line in the message.', 'Check the name, that the script include is active, and its "Accessible from" setting.', 'In a scoped app, call other scopes with their prefix (global.MyUtil) and add a cross-scope privilege if one is asked for.']
        },
        {
            id: 'script-null', level: 'critical',
            pattern: /Cannot (?:read|set) propert(?:y|ies) (?:"?'?([\w$]+)'?"? )?(?:of|from) (null|undefined)|cannot read properties of (null|undefined)/i,
            title: 'Script error: reading a property of {2}',
            cause: 'A script reads a value from something that is null or undefined: usually a GlideRecord.get() that found nothing, an empty reference, or a missing parameter.',
            fixes: ['Check the result before using it: if (!gr.get(id)) { ... }.', 'Check references for an empty value (gr.field.nil()) before dot-walking.']
        },
        {
            id: 'script-not-function', level: 'critical',
            pattern: /Cannot find function ([\w$]+) in object|undefined is not a function|(?:^|[^\w$.])([\w$.]+) is not a function/,
            title: 'Script error: calling something that is not a function',
            cause: 'A script calls a method that the object does not have: a typo, a script include without that method, or a GlideElement used as a string (call getValue() or toString() first).',
            fixes: ['Open the script at the line in the message and check the object and the method name.', 'For field values, use gr.getValue("field") before string methods such as split or indexOf.']
        },
        {
            id: 'script-syntax', level: 'critical',
            pattern: /RhinoEcmaError: syntax error|SyntaxError: (?!Unexpected token: o|Unexpected token in JSON)|missing [;)}] (?:before|after)|unterminated string literal/,
            title: 'Script syntax error',
            cause: 'A script cannot be compiled, so it never runs.',
            fixes: ['Open the script at the line in the message; the editor marks the error.', 'Recently changed script? Compare it with the previous version (diff in the palette).']
        },
        {
            id: 'java-exception', level: 'high',
            pattern: /NullPointerException|ConcurrentModificationException|IllegalArgumentException|IllegalStateException|ClassCastException/,
            title: 'Platform exception: {0}',
            cause: 'A platform API failed, usually because a script passed it an empty or wrong value, or changed a list while reading it.',
            fixes: ['Look at the stack in the message for the script that called the API.', 'Check the values passed to the API for null and the right type.']
        },
        {
            id: 'database', level: 'high',
            pattern: /FAILED TRYING TO EXECUTE ON CONNECTION|Duplicate entry|Unique Key violation|Deadlock|Lock wait timeout/i,
            title: 'Database error',
            cause: 'The database refused a statement: often a duplicate key (the same record inserted twice), or two updates of the same rows at once.',
            fixes: ['For duplicates: check for an existing record before inserting, or set a coalesce field on the transform map.', 'Look at the statement in the entries for the table.']
        },
        {
            id: 'script-evaluation', level: 'critical',
            pattern: /JavaScript evaluation error|RhinoEcmaError|EcmaError|EvaluatorException|JavaScriptException|org\.mozilla\.javascript/,
            title: 'Script error',
            cause: 'A server script failed while it ran. The message and the stack say which script and line.',
            fixes: ['Open the script (link below) at the line in the message.', 'Run the same code in a background script with sample data to reproduce it.']
        },
        {
            id: 'transaction-cancelled', level: 'critical',
            pattern: /Transaction cancelled|maximum execution time exceeded|exceeded the maximum execution time|Script execution timed out/i,
            title: 'Transaction cancelled: too slow',
            cause: 'A request or job ran longer than the transaction quota allows, so the platform stopped it. Often a query in a loop, a query on an unindexed field, or a slow integration call.',
            fixes: ['Find the transaction in the transaction log (syslog_transaction) and the script it ran.', 'Move heavy work to an async business rule, an event or a scheduled job.', 'Query once instead of in a loop; filter on indexed fields; add setLimit().']
        },
        {
            id: 'recursion', level: 'critical',
            pattern: /too much recursion|Stack overflow|StackOverflowError|recursive (?:business rule|call)|Recursion detected/i,
            title: 'Recursion',
            cause: 'Code calls itself without end, most often a business rule that calls current.update() and so runs itself again.',
            fixes: ['Remove current.update() from before business rules.', 'In after rules, add a condition so the rule does not run on its own update, or use setWorkflow(false) on the update.']
        },
        {
            id: 'invalid-query', level: 'high',
            pattern: /Invalid query detected[^[]*\[Unknown field ([\w.]+) in table (\w+)\]/,
            title: 'Query on an unknown field: {2}.{1}',
            cause: 'A script, filter, report, ACL condition, related list or link queries {1}, which {2} does not have. The platform drops the condition, so the query returns more records than meant, often all of them.',
            fixes: ['Find what queries it: "Who uses this field" lists the scripts and conditions that name {1} for {2}.', 'Fix the field name, or query the table that has the field.', 'If a plugin or custom field was removed, update what still refers to it.'],
            field: { table: 2, field: 1 }
        },
        {
            id: 'invalid-query-other', level: 'high',
            pattern: /Invalid query detected|InvalidConditionException|Invalid query conditions/,
            title: 'Invalid query',
            cause: 'A query or condition names something the table does not have, so the platform ignores it and the result is wrong.',
            fixes: ['Open the entries for the details (table, field, caller).', 'Fix the condition in the script, filter, report or indicator.']
        },
        {
            id: 'cross-scope', level: 'high',
            pattern: /cross[- ]scope|Access to [\w.]+ from scope [\w.]+ has been refused|is not allowed in scoped applications|Security restricted/i,
            title: 'Cross-scope access refused',
            cause: 'A scoped script used a table, API or script include of another scope without permission.',
            fixes: ['In the calling application, add a cross-scope privilege (sys_scope_privilege) for the target and operation in the message.', 'Or allow the target to be used by all application scopes ("Accessible from").']
        },
        {
            id: 'acl-invalid-roles', level: 'medium',
            pattern: /ACL \[([^\]]+)\].*has all invalid role references/,
            title: 'ACL with deleted roles: {1}',
            cause: 'Every role of this ACL was deleted, so it now denies everyone.',
            fixes: ['Open the ACL and set the right roles, or deactivate it if it is not needed.']
        },
        {
            id: 'auth', level: 'high',
            pattern: /\b401\b|403 Forbidden|Unauthorized|authentication failed|Failed to authenticate|invalid_grant|invalid_client|credential error/i,
            title: 'Authentication failed',
            cause: 'An integration was refused: wrong or expired credentials, an expired OAuth token, or missing rights on the other system.',
            fixes: ['Check the credentials or OAuth profile used by the integration (Connection & Credential aliases, REST message).', 'Test the REST message from its form.']
        },
        {
            id: 'connection', level: 'high',
            pattern: /Connection refused|connect timed out|Connection timed out|Read timed out|SocketTimeout|UnknownHostException|No route to host|SSLHandshake|PKIX path|certificate/i,
            title: 'Cannot reach another system',
            cause: 'An outbound call could not connect: wrong URL, the other system is down, a firewall, a MID Server that is down, or a certificate the instance does not trust.',
            fixes: ['Check the endpoint URL and whether it needs a MID Server.', 'For certificate errors, add the CA certificate to the instance (or the MID Server).', 'Check the outbound HTTP log for the request and response.']
        },
        {
            id: 'json', level: 'high',
            pattern: /JSON\.parse|Unexpected token in JSON|JSONException|String contains control character|Unexpected token: o|Unexpected end of JSON/i,
            title: 'Invalid JSON',
            cause: 'A script parsed text that is not valid JSON: an integration returned an error page or HTML, a value contains control characters, or an object was parsed again ("Unexpected token: o" is "[object Object]").',
            fixes: ['Check the response status before parsing, and log the body when it fails.', 'Do not call JSON.parse on something that is already an object.', 'Escape or strip control characters before parsing.']
        },
        {
            id: 'email', level: 'high',
            pattern: /SMTP|MessagingException|Error sending email|mail server|AddressException/i,
            title: 'Email cannot be sent',
            cause: 'The instance could not send email: the email account, server or credentials, or invalid recipients.',
            fixes: ['Check the email account (sys_email_account) and its connection.', 'Check the failed emails (sys_email, type send-failed) for the recipients.']
        },
        {
            id: 'truncation', level: 'medium',
            pattern: /Data truncation|Data too long|exceeds (?:the )?max(?:imum)? length|truncated/i,
            title: 'Value too long for its field',
            cause: 'A value was longer than the field\'s maximum length and was cut or refused.',
            fixes: ['Raise the field\'s max length in the dictionary, or shorten the value before saving.']
        },
        {
            id: 'unknown-table', level: 'high',
            pattern: /Invalid table name|Table (?:name )?['"]?([\w.]+)['"]? (?:does not exist|not found)|Invalid table/i,
            title: 'Table not found',
            cause: 'A script uses a table that is not on this instance: misspelled, or from a plugin that is not installed.',
            fixes: ['Check the table name in the script.', 'Install the plugin, or guard the code with gs.tableExists(name).']
        },
        {
            id: 'flow', level: 'high',
            pattern: /Flow (?:Designer|engine)|flow execution|sn_fd\.|FlowAPI/i,
            title: 'Flow error',
            cause: 'A flow, subflow or action failed.',
            fixes: ['Open the flow execution details to see the failing step and its inputs.']
        },
        {
            id: 'deleted-event-target', level: 'low',
            pattern: /getEventTarget\(\) called with invalid record reference: ([\w]+)\./,
            title: 'Event for a deleted {1} record',
            cause: 'An event was queued for a record that was deleted before the event ran. Usually harmless (test data, cleanup jobs).',
            fixes: ['Nothing to do unless it is frequent for your own records: then check what deletes them right after the event.']
        },
        {
            id: 'deprecated', level: 'low',
            pattern: /deprecated/i,
            title: 'Deprecated API',
            cause: 'Code uses an API that will be removed in a later release.',
            fixes: ['Replace it with the API the message names.']
        },
        {
            id: 'performance', level: 'medium',
            pattern: /slow (?:query|business rule|script|transaction)|took \d{4,} ?ms|exceeded .*threshold|Large Table/i,
            title: 'Slow operation',
            cause: 'Something took longer than the platform\'s threshold.',
            fixes: ['Use the "health" command in the palette for slow queries and transactions.', 'Add indexes for fields used in large queries; avoid queries in loops.']
        }
    ]);

    /**
     * Log text comes from anywhere and can be very long, so the searches below look at a part of it
     * only. A signature has 200 characters: this much is enough for it, however much is replaced.
     */
    var SIGNATURE_TEXT = 2000;
    /** The start and the end of a message: what failed, and the cause that ends a stack. */
    function searchedText(message) {
        var text = String(message || '');
        return text.length > 4000 ? text.slice(0, 3000) + '\n' + text.slice(-1000) : text;
    }

    /** Removes what changes from one copy of an error to the next. */
    function signatureOf(message) {
        return String(message || '')
            .replace(/\s+/g, ' ')
            .slice(0, SIGNATURE_TEXT)
            .replace(/[0-9a-f]{32}/gi, '<id>')
            .replace(/\b\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?\b/g, '<time>')
            .replace(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,}\b/g, '<email>')
            .replace(/\b[A-Z]{2,8}\d{5,}\b/g, '<number>')
            .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
            .replace(/\d+/g, '#')
            .trim()
            // The start says what failed; the rest (stacks, SQL values) varies between copies.
            .slice(0, 200);
    }

    /**
     * The platform logs many errors twice: once as they are, once through the servlet error
     * listener as "<source>: <message>: no thrown error". The copy is folded into the original.
     */
    function cleanMessage(entry) {
        var message = String(entry.message || '');
        var source = String(entry.source || '');
        if (source === 'com.glide.ui.ServletErrorListener') {
            message = message.replace(/: no thrown error\s*$/, '');
            var prefixed = /^([\w.\- *]+?): ([\s\S]*)$/.exec(message);
            if (prefixed && prefixed[1].length < 60) return { message: prefixed[2], source: prefixed[1].trim(), copy: true };
            return { message: message, source: source, copy: true };
        }
        return { message: message, source: source, copy: false };
    }

    /** table.sys_id and the line, when an error names the script it came from. */
    function scriptLocation(message) {
        var text = String(message || '');
        var pattern = /\b([a-z][a-z0-9_]*)\.([0-9a-f]{32})(?:\.([a-z_]+))?/g;
        var record;
        while ((record = pattern.exec(text)) && !SCRIPT_TABLES[scriptTableOf(record[1])]) { /* skip records that are not scripts */ }
        var line = /Line\((\d+)\)|:(\d+) \(|lineNumber"?:\s*(\d+)|line (\d+)/i.exec(text);
        if (!record) return null;
        return { table: record[1], sys_id: record[2], field: record[3] || '', line: line ? Number(line[1] || line[2] || line[3] || line[4]) : 0 };
    }

    function fillTemplate(text, match) {
        return String(text).replace(/\{(\d)\}/g, function(_, i) { return (match && match[Number(i)]) || ''; });
    }

    /** Docs for each log rule, and for the other error sources (by table). */
    var LOG_REFS = {
        'missing-servicenow-app': ['pluginManager'],
        'script-not-defined': ['scriptIncludes', 'scriptDebugger'],
        'script-null': ['glideRecord', 'scriptDebugger'],
        'script-not-function': ['scriptIncludes', 'scriptDebugger'],
        'script-syntax': ['scriptDebugger'],
        'java-exception': ['scriptDebugger', 'debugLog'],
        'database': ['queryTables'],
        'script-evaluation': ['scriptDebugger', 'debugLog'],
        'transaction-cancelled': ['queryTables', 'glideAggregate', 'scheduledJobs'],
        'recursion': ['businessRules', 'glideRecord'],
        'invalid-query': ['queryTables', 'glideRecord'],
        'invalid-query-other': ['queryTables', 'glideRecord'],
        'cross-scope': ['businessRulesScoped'],
        'acl-invalid-roles': ['aclDeletedRoles', 'acl'],
        'auth': ['restMessage'],
        'connection': ['restMessage'],
        'unknown-table': ['pluginManager', 'queryTables'],
        'flow': ['flowErrors'],
        'performance': ['queryTables', 'glideAggregate'],
        'other-error': ['scriptDebugger', 'debugLog'],
        sys_flow_context: ['flowErrors'],
        sys_outbound_http_log: ['restMessage'],
        sys_import_set_row: ['coalesce'],
        sys_atf_test_result: ['instanceScan']
    };

    /**
     * Classifies one message (and its log source).
     * @returns {{ rule: string, level: string, title: string, cause: string, fixes: string[], platform: boolean, field?: { table: string, field: string } }}
     */
    function classifyMessage(message, level, source) {
        // The source is matched too: some jobs name themselves only there (UADownloader-...).
        var text = searchedText(message) + (source ? '\n[source] ' + String(source).slice(0, 200) : '');
        for (var i = 0; i < LOG_RULES.length; i++) {
            var rule = LOG_RULES[i];
            var match = rule.pattern.exec(text);
            if (!match) continue;
            var out = {
                rule: rule.id,
                level: rule.level,
                title: fillTemplate(rule.title, match).replace(/\s+$/, ''),
                cause: fillTemplate(rule.cause, match),
                fixes: rule.fixes.map(function(fix) { return fillTemplate(fix, match); }),
                refs: docLinks(LOG_REFS[rule.id]),
                platform: !!rule.platform
            };
            if (rule.field && match[rule.field.table] && match[rule.field.field]) out.field = { table: match[rule.field.table], field: match[rule.field.field] };
            return out;
        }
        var isError = String(level) === 'error' || String(level) === '2';
        return {
            rule: isError ? 'other-error' : 'other-warning',
            level: isError ? 'medium' : 'low',
            title: isError ? 'Other error' : 'Other warning',
            cause: 'No known pattern. The message and its source say where it comes from.',
            fixes: ['Open the entries and look at the source and the first one\'s details.', 'Search the code for a distinctive part of the message (the "code" command in the palette).'],
            refs: docLinks(LOG_REFS['other-error']),
            platform: false
        };
    }

    /**
     * Groups log entries by error, ranks them and adds causes and fixes.
     * @param {Array<{ message: string, source?: string, level?: string, created?: string, user?: string, origin?: string, link?: string, sys_id?: string, table?: string }>} entries
     *   level: error or warning (or the syslog values 2 and 1); origin: the error source (System log, Flows...).
     * @returns {Array<object>} groups, most critical first, then most frequent
     */
    function analyzeLogEntries(entries) {
        var groups = Object.create(null);
        (entries || []).forEach(function(entry) {
            var clean = cleanMessage(entry);
            var signature = signatureOf(clean.message);
            var key = (entry.origin || 'log') + '|' + signature;
            var group = groups[key];
            if (!group) {
                var classified = classifyMessage(clean.message, entry.level, clean.source);
                group = groups[key] = {
                    key: key,
                    signature: signature,
                    origin: entry.origin || 'System log',
                    sample: clean.message,
                    level: classified.level,
                    rule: classified.rule,
                    title: classified.title,
                    cause: classified.cause,
                    fixes: classified.fixes,
                    refs: classified.refs,
                    // Errors in a plugin's own files (plugin://...) are ServiceNow's, not the instance's code.
                    platform: classified.platform || /\bplugin:\/\/[\w.-]+\//.test(clean.message),
                    field: classified.field || null,
                    location: scriptLocation(clean.message),
                    count: 0,
                    copies: 0,
                    first: '',
                    last: '',
                    sources: Object.create(null),
                    users: Object.create(null),
                    links: [],
                    ids: [],
                    table: entry.table || 'syslog',
                    samples: []
                };
            }
            // The exact entries (for "Show the entries"), and a few different full messages.
            if (entry.sys_id && group.ids.length < MAX_GROUP_IDS) group.ids.push(entry.sys_id);
            if (group.samples.length < 3 && group.samples.indexOf(clean.message) < 0 && clean.message !== group.sample) group.samples.push(clean.message);
            if (clean.copy) {
                // Count the listener's copy only when the original is not in the scan.
                group.copies++;
            } else {
                group.count++;
            }
            if (entry.created && (!group.first || entry.created < group.first)) group.first = entry.created;
            if (entry.created && (!group.last || entry.created > group.last)) group.last = entry.created;
            if (clean.source) group.sources[clean.source] = (group.sources[clean.source] || 0) + 1;
            if (entry.user) group.users[entry.user] = (group.users[entry.user] || 0) + 1;
            if (entry.link && group.links.length < 5 && group.links.indexOf(entry.link) < 0) group.links.push(entry.link);
        });
        return Object.keys(groups).map(function(key) {
            var group = groups[key];
            if (!group.count) group.count = group.copies;
            group.sources = topKeys(group.sources, 3);
            group.users = topKeys(group.users, 3);
            return group;
        }).sort(function(a, b) {
            return LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || b.count - a.count || (a.last < b.last ? 1 : -1);
        });
    }

    /** Entries kept per group for its list link (a sys_idIN query stays short enough for a URL). */
    var MAX_GROUP_IDS = 150;

    function topKeys(counts, limit) {
        return Object.keys(counts).sort(function(a, b) { return counts[b] - counts[a]; }).slice(0, limit);
    }

    /* ====================================================================== *
     * 4. field.who: how a script uses a field
     * ====================================================================== */

    var CLIENT_CONTROLS = 'setMandatory|setReadOnly|setReadonly|setDisplay|setVisible|setDisabled|showFieldMsg|hideFieldMsg|addOption|removeOption|clearOptions|flash|addDecoration|removeDecoration';

    /**
     * How a script uses a field: sets its value, controls it on the form, or only reads it.
     * @param {string} code
     * @param {string} field
     * @param {{ kind?: 'server'|'client' }} [options] client: only g_form sets a value
     * @returns {{ use: 'sets'|'controls'|'reads'|null, lines: Array<{ line: number, text: string }> }}
     *   use is null when the field name is only part of another word (no real match)
     */
    function classifyFieldUse(code, field, options) {
        var opts = options || {};
        var masks = maskCode(code);
        var plain = masks.plain;
        var f = escapeRegExp(field);
        var q = '[\'"]' + f + '[\'"]';
        var sets;
        if (opts.kind === 'client') {
            // In the browser only g_form changes a field.
            sets = [new RegExp('g_form\\s*\\.\\s*(?:setValue|clearValue)\\s*\\(\\s*' + q)];
        } else {
            // Records: current, previous, GlideRecord variables of this script, and names like incidentGr.
            var owners = ['current', 'previous', 'gr', 'record'].concat(Object.keys(glideVariables(masks.masked, plain))).map(escapeRegExp).join('|');
            var owner = '(?:(?:^|[^.\\w$])(?:' + owners + ')|\\b[A-Za-z_$][\\w$]*(?:gr|Gr|GR|Record|record))';
            sets = [
                new RegExp(owner + '\\s*\\.\\s*' + f + '\\s*=(?!=)'),
                new RegExp('(?:' + owner + '|g_form)\\s*\\.\\s*(?:setValue|setDisplayValue|clearValue)\\s*\\(\\s*' + q),
                new RegExp(owner + '\\s*\\.\\s*' + f + '\\s*\\.\\s*set[A-Z]\\w*\\s*\\(')
            ];
        }
        var controls = new RegExp('g_form\\s*\\.\\s*(?:' + CLIENT_CONTROLS + ')\\s*\\(\\s*' + q);
        var any = new RegExp('(^|[^\\w$])' + f + '($|[^\\w$])');
        var rank = { reads: 1, controls: 2, sets: 3 };
        var use = null;
        var found = [];
        plain.split('\n').forEach(function(text, index) {
            if (!any.test(text)) return;
            var kind = sets.some(function(re) { return re.test(text); }) ? 'sets' : controls.test(text) ? 'controls' : 'reads';
            if (!use || rank[kind] > rank[use]) use = kind;
            found.push({ line: index + 1, text: text.trim().slice(0, 160), rank: rank[kind] });
        });
        // The lines that show the strongest use first.
        var lines = found.sort(function(a, b) { return b.rank - a.rank || a.line - b.line; }).slice(0, 3).map(function(l) { return { line: l.line, text: l.text }; });
        return { use: use, lines: lines };
    }

    /** Whether an encoded condition (filter_condition, conditions) names the field. */
    function conditionNames(condition, field) {
        return new RegExp('(^|\\^|OR|NQ|\\.)' + escapeRegExp(field) + '(=|!=|IN|NOT|LIKE|STARTSWITH|ENDSWITH|ISEMPTY|ISNOTEMPTY|VALCHANGES|CHANGES|<|>|SAMEAS|NSAMEAS|BETWEEN|DATEPART|DYNAMIC|RELATIVE|MORETHAN|LESSTHAN|GT_|LT_|ON|EMPTYSTRING|ANYTHING|\\.|$|\\^)').test(String(condition || ''));
    }

    /** Whether a template value ("state=2^priority=1") sets the field. */
    function templateSets(template, field) {
        return new RegExp('(^|\\^)' + escapeRegExp(field) + '=').test(String(template || ''));
    }

    /* ====================================================================== *
     * 5. The page
     * ====================================================================== */

    var MUTED_KEY = APP_SCOPE + '.diagnostics.muted';
    var MAX_LOG_ROWS = 3000;
    var MAX_SHOWN_GROUPS = 300;

    /** Error sources besides the system log. Each gives entries for analyzeLogEntries. */
    var ERROR_SOURCES = Object.freeze([
        {
            origin: 'Flows', table: 'sys_flow_context', fields: 'sys_id,name,error_message,sys_created_on,sys_created_by',
            query: function(since) { return 'state=ERROR^sys_created_on>=' + since; },
            entry: function(r) { return { message: 'Flow "' + r.name + '" failed: ' + (r.error_message || 'no message'), level: 'error', created: r.sys_created_on, user: r.sys_created_by, link: '/sys_flow_context.do?sys_id=' + r.sys_id, flow: r.name }; },
            classify: { level: 'high', title: 'Flow failed', cause: 'A flow or subflow stopped with an error.', fixes: ['Open the execution (link below) to see the failing step and its inputs and outputs.', 'Test the flow in Workflow Studio with the same record.'] },
            signature: function(r) { return 'Flow "' + r.name + '" failed: ' + signatureOf(r.error_message); }
        },
        {
            origin: 'Outbound REST', table: 'sys_outbound_http_log', fields: 'sys_id,url,hostname,response_status,method,sys_created_on,user_name',
            query: function(since) { return 'response_status>=400^sys_created_on>=' + since; },
            entry: function(r) { return { message: r.method + ' ' + r.hostname + ' returned HTTP ' + r.response_status, level: Number(r.response_status) >= 500 ? 'error' : 'warning', created: r.sys_created_on, user: r.user_name, link: '/sys_outbound_http_log.do?sys_id=' + r.sys_id }; },
            classify: function(r) {
                var status = Number(r.response_status);
                return status === 401 || status === 403
                    ? { level: 'high', title: 'Integration refused: HTTP ' + status, cause: 'The other system refused the credentials or the rights of the integration user.', fixes: ['Check the credentials or OAuth profile of the REST message.', 'Check the integration user\'s rights on the other system.'] }
                    : status >= 500
                        ? { level: 'high', title: 'Integration error: HTTP ' + status, cause: 'The other system failed to answer the request.', fixes: ['Look at the response body in the log entry.', 'Retry later, and handle errors in the script (check getStatusCode()).'] }
                        : { level: 'medium', title: 'Integration request refused: HTTP ' + status, cause: 'The other system did not accept the request (wrong URL, method, body or missing resource).', fixes: ['Compare the request in the log entry with the other system\'s API documentation.'] };
            }
        },
        {
            origin: 'MID Server / ECC', table: 'ecc_queue', fields: 'sys_id,name,topic,error_string,agent,sys_created_on',
            query: function(since) { return 'state=error^sys_created_on>=' + since; },
            entry: function(r) { return { message: (r.topic || 'ECC') + ' ' + (r.name || '') + ': ' + (r.error_string || 'error'), level: 'error', created: r.sys_created_on, user: r.agent, link: '/ecc_queue.do?sys_id=' + r.sys_id }; },
            classify: { level: 'high', title: 'MID Server job failed', cause: 'A job sent to a MID Server (discovery, integration, script) failed there.', fixes: ['Check that the MID Server is up and validated.', 'Look at the error in the ECC queue record and the MID Server log.'] }
        },
        {
            origin: 'Email', table: 'sys_email', fields: 'sys_id,subject,error_string,recipients,sys_created_on',
            query: function(since) { return 'type=send-failed^sys_created_on>=' + since; },
            entry: function(r) { return { message: 'Email not sent: ' + (r.error_string || 'send failed'), level: 'error', created: r.sys_created_on, link: '/sys_email.do?sys_id=' + r.sys_id }; },
            classify: { level: 'high', title: 'Email not sent', cause: 'The instance could not send these emails.', fixes: ['Check the email account (sys_email_account) and the SMTP settings.', 'Check the recipients of the failed emails.'] }
        },
        {
            origin: 'Imports', table: 'sys_import_set_row', fields: 'sys_id,sys_import_state_comment,sys_target_table,sys_import_set,sys_created_on',
            query: function(since) { return 'sys_import_state=error^sys_created_on>=' + since; },
            entry: function(r) { return { message: 'Import into ' + (r.sys_target_table || 'a table') + ' failed: ' + (r.sys_import_state_comment || 'error'), level: 'error', created: r.sys_created_on, link: '/sys_import_set_row.do?sys_id=' + r.sys_id }; },
            classify: { level: 'medium', title: 'Import rows failed', cause: 'Rows of an import set were not transformed: missing mandatory values, wrong reference values, or a transform script error.', fixes: ['Open the import set row for the comment and the transform map.', 'Check the coalesce fields and the field maps.'] }
        },
        {
            origin: 'ATF', table: 'sys_atf_test_result', fields: 'sys_id,test_name,output,sys_created_on,sys_created_by',
            query: function(since) { return 'statusINfailure,error^sys_created_on>=' + since; },
            entry: function(r) { return { message: 'Test "' + r.test_name + '" failed', level: 'warning', created: r.sys_created_on, user: r.sys_created_by, link: '/sys_atf_test_result.do?sys_id=' + r.sys_id }; },
            classify: { level: 'medium', title: 'Automated tests failed', cause: 'ATF tests failed: either the tested feature broke, or the test needs updating.', fixes: ['Open the test result for the failing step and its screenshot.'] }
        }
    ]);

    /* ---------- Instance access ---------- */

    function token() {
        try { return window.g_ck || (window.parent && window.parent.g_ck) || ''; } catch (e) { return window.g_ck || ''; }
    }

    var SIGNED_OUT = 'Your session has ended. Sign in again and reload this page.';

    /**
     * The JSON body of an answer, or an error with the message to show. The app's REST API wraps
     * its errors ({ result: { error: { message } } }), the platform's do not. After the session
     * ends, a request can also be answered with the login page, as a success.
     */
    function readAnswer(response) {
        if (response.status === 401) return Promise.reject(new Error(SIGNED_OUT));
        return response.json().catch(function(error) {
            if (error && error.name === 'SyntaxError') return null; // not JSON
            throw error;
        }).then(function(body) {
            var failure = body && ((body.result && body.result.error) || body.error);
            if (!response.ok) throw new Error((failure && failure.message) || 'HTTP ' + response.status);
            if (!body && response.status !== 204) throw new Error(SIGNED_OUT);
            return body || {};
        });
    }

    function getJson(url) {
        return fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-UserToken': token() } }).then(function(response) {
            return readAnswer(response).then(function(body) {
                return { result: body.result, total: Number(response.headers.get('X-Total-Count') || 0) };
            });
        });
    }

    function tableUrl(table, query, fields, limit, displayValue) {
        var params = new URLSearchParams({
            sysparm_query: query,
            sysparm_fields: fields,
            sysparm_limit: String(limit || 100),
            sysparm_display_value: displayValue ? 'true' : 'false',
            sysparm_exclude_reference_link: 'true'
        });
        return '/api/now/table/' + table + '?' + params.toString();
    }

    var UNEXPECTED = 'The server gave an unexpected answer. Reload the page; if it stays, check that the app and the page have the same version.';

    /**
     * Whether an answer has what the page needs. A shape is a type name, [a shape for every item]
     * or an object of shapes; a name that ends in "?" may be missing.
     */
    function hasShape(value, shape) {
        if (typeof shape === 'string') return typeof value === shape;
        if (Array.isArray(shape)) return Array.isArray(value) && (!shape.length || value.every(function(item) { return hasShape(item, shape[0]); }));
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        return Object.keys(shape).every(function(key) {
            var name = key.replace('?', '');
            return (name !== key && (value[name] === undefined || value[name] === null)) || hasShape(value[name], shape[key]);
        });
    }

    /** The answer, or an error with one plain message when it is not what the page needs. */
    function checkAnswer(value, shape) {
        if (!hasShape(value, shape)) throw new Error(UNEXPECTED);
        return value;
    }

    function readTable(table, query, fields, limit, displayValue) {
        return getJson(tableUrl(table, query, fields, limit, displayValue)).then(function(r) { return checkAnswer(r.result, [{}]); });
    }

    /** The answer kept under a key, or a new one. A failure is not kept: the next call asks again. */
    function cached(cache, key, ask) {
        if (!cache[key]) {
            cache[key] = ask();
            cache[key].catch(function() { delete cache[key]; });
        }
        return cache[key];
    }

    var hierarchyCache = Object.create(null);
    /** The table and the tables it extends, nearest first. */
    function tableHierarchy(table) {
        return cached(hierarchyCache, table, function() {
            return (function walk(name, out) {
                if (!name || out.length > 10) return Promise.resolve(out);
                return readTable('sys_db_object', 'name=' + name, 'name,super_class.name', 1).then(function(rows) {
                    if (!rows.length) return out;
                    out.push(name);
                    return walk(rows[0]['super_class.name'], out);
                });
            })(table, []);
        });
    }

    var SYSTEM_FIELDS = ['sys_id', 'sys_created_on', 'sys_created_by', 'sys_updated_on', 'sys_updated_by', 'sys_mod_count', 'sys_class_name', 'sys_domain', 'sys_tags'];
    var fieldCache = Object.create(null);
    /** Whether a table (or one it extends) has a field; null when there is no such table. */
    function fieldExists(table, field) {
        return cached(fieldCache, table + '.' + field, function() {
            return tableHierarchy(table).then(function(tables) {
                if (!tables.length) return null;
                if (SYSTEM_FIELDS.indexOf(field) > -1) return true;
                return readTable('sys_dictionary', 'nameIN' + tables.join(',') + '^element=' + field, 'element', 1).then(function(rows) { return rows.length > 0; });
            });
        });
    }

    /* ---------- DOM helpers ---------- */

    /** h('div', { class: 'x' }, child, 'text'...): text is always set as text, never as HTML. */
    function h(tag, attrs) {
        var node = document.createElement(tag);
        var a = attrs || {};
        Object.keys(a).forEach(function(name) {
            var value = a[name];
            if (value === undefined || value === null || value === false) return;
            if (name === 'class') {
                node.className = value;
            } else if (name.indexOf('on') === 0 && typeof value === 'function') {
                node.addEventListener(name.slice(2), value);
            } else {
                node.setAttribute(name, value === true ? '' : String(value));
            }
        });
        for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
        return node;
    }

    function append(node, child) {
        if (child === undefined || child === null || child === false) return;
        if (Array.isArray(child)) { child.forEach(function(c) { append(node, c); }); return; }
        node.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
    }

    function link(text, href) {
        return h('a', { href: href, target: '_blank', rel: 'noopener' }, text);
    }

    /** "ServiceNow docs: A · B", opened in a new tab. */
    function learnMore(refs) {
        if (!refs || !refs.length) return null;
        return h('div', { class: 'iau-d-docs', 'data-iau-d-docs': '' }, h('span', { class: 'iau-d-meta' }, 'ServiceNow docs: '),
            refs.map(function(r, i) { return [i ? ' · ' : '', link(r.title, r.url)]; }));
    }

    function listLink(table, query) {
        return '/' + table + '_list.do?sysparm_query=' + encodeURIComponent(query);
    }

    function recordLink(table, sysId) {
        return '/' + table + '.do?sys_id=' + sysId;
    }

    /*
     * The page uses the palette's look: the instance theme's colors (or the light, dark or
     * system set chosen in the palette's settings), the platform font, pill buttons, rounded
     * sheets and the same motion. The --tn-* names and values are the palette's.
     */
    var LIGHT_COLORS = '--tn-bg:#fff;--tn-bg2:#f6f8fa;--tn-fg:#1d2733;--tn-muted:#5f6b78;--tn-line:#dde3ea;--tn-hi:#e8f1ff;--tn-accent:#1f6feb;--tn-accent-fg:#fff;--tn-error:#c62828;--tn-error-fg:#fff;--tn-ok:#1a7f37;--tn-warn-bg:#fff4e5;--tn-warn:#8a5a00;color-scheme:light;';
    var DARK_COLORS = '--tn-bg:#1c2128;--tn-bg2:#22272e;--tn-fg:#e6edf3;--tn-muted:#8b98a5;--tn-line:#30363d;--tn-hi:#263445;--tn-accent:#58a6ff;--tn-accent-fg:#0d1117;--tn-error:#ff7b72;--tn-error-fg:#0d1117;--tn-ok:#3fb950;--tn-warn-bg:#3a2f17;--tn-warn:#f0c26a;color-scheme:dark;';
    var MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
    var STYLE = [
        'html,body,body[data-formName="ui_page_render"]{margin:0!important;padding:0!important;}',
        '#iau-diagnostics-root{--tn-bg:rgb(var(--now-color_background--primary,255,255,255));--tn-bg2:rgb(var(--now-color_background--secondary,246,248,250));--tn-fg:rgb(var(--now-color_text--primary,29,39,51));--tn-muted:rgb(var(--iau-muted,var(--now-color_text--tertiary,95,107,120)));--tn-line:rgb(var(--now-color_border--secondary,221,227,234));--tn-hi:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.14);--tn-accent:rgb(var(--iau-accent,var(--now-color--primary-1,31,111,235)));--tn-accent-fg:rgb(var(--iau-accent-fg,var(--now-color_background--primary,255,255,255)));--tn-error:rgb(var(--iau-error,var(--now-color_alert--critical-2,198,40,40)));--tn-error-fg:rgb(var(--iau-error-fg,255,255,255));--tn-ok:rgb(var(--iau-ok,26,127,55));color-scheme:var(--iau-scheme,light);--tn-warn-bg:rgba(var(--now-color_alert--warning-1,255,214,102),.28);--tn-warn:rgb(var(--now-color_text--primary,138,90,0));',
        '--tn-ease:cubic-bezier(.32,.72,0,1);--tn-spring:cubic-bezier(.34,1.36,.64,1);--sev-error:var(--tn-error);--sev-warning:#e65100;--sev-medium:#8a6400;--sev-info:#546e7a;',
        'background:var(--tn-bg);color:var(--tn-fg);font:14px/1.45 var(--now-font-family,system-ui,-apple-system,"Segoe UI",sans-serif);min-height:100vh;box-sizing:border-box;padding:24px 28px 48px;}',
        '#iau-diagnostics-root[data-iau-theme="light"],#iau-diagnostics-root[data-iau-theme="system"]{' + LIGHT_COLORS + '}',
        '#iau-diagnostics-root[data-iau-theme="dark"]{' + DARK_COLORS + '}',
        '@media (prefers-color-scheme:dark){#iau-diagnostics-root[data-iau-theme="system"]{' + DARK_COLORS + '}}',
        '#iau-diagnostics-root *{box-sizing:border-box;}',
        '@keyframes iau-view-in{from{opacity:0;transform:translateY(5px)}}',
        '#iau-diagnostics-root [data-iau-d-panel]>div>*{animation:iau-view-in .24s var(--tn-ease) both;}',
        '#iau-diagnostics-root .iau-d-top{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:2px;}',
        '#iau-diagnostics-root .iau-d-top h1{font-size:22px;font-weight:600;margin:0;}',
        '#iau-diagnostics-root .iau-d-sub{color:var(--tn-muted);margin:0 0 16px;font-size:13px;}',
        // Tabs: as the palette's settings groups (rounded, highlighted when selected).
        '#iau-diagnostics-root .iau-d-tabs{display:flex;gap:4px;flex-wrap:wrap;padding:4px;margin-bottom:18px;border:1px solid var(--tn-line);border-radius:12px;width:max-content;max-width:100%;overflow-x:auto;}',
        '#iau-diagnostics-root .iau-d-tab{background:transparent;border:0;border-radius:8px;color:inherit;font:inherit;padding:7px 14px;cursor:pointer;white-space:nowrap;transition:background-color .14s ease-out,transform .16s var(--tn-spring);}',
        '#iau-diagnostics-root .iau-d-tab:hover{background:var(--tn-hi);}',
        '#iau-diagnostics-root .iau-d-tab[aria-selected="true"]{background:var(--tn-hi);color:var(--tn-accent);font-weight:600;}',
        '#iau-diagnostics-root .iau-d-tab:active{transform:scale(.96);}',
        '#iau-diagnostics-root .iau-d-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px;}',
        '#iau-diagnostics-root .iau-d-bar label{display:inline-flex;gap:6px;align-items:center;}',
        '#iau-diagnostics-root input[type=checkbox]{width:16px;height:16px;accent-color:var(--tn-accent);}',
        // Fields and buttons: the palette's.
        '#iau-diagnostics-root .iau-d-bar input[type=text],#iau-diagnostics-root .iau-d-bar select,#iau-diagnostics-root .iau-d-field input,#iau-diagnostics-root .iau-d-field select,#iau-diagnostics-root .iau-d-table select{font:inherit;padding:5px 10px;border:1px solid var(--tn-line);border-radius:8px;background:transparent;color:inherit;transition:border-color .15s;}',
        '#iau-diagnostics-root .iau-d-bar input[type=text],#iau-diagnostics-root .iau-d-bar select{min-width:220px;}',
        '#iau-diagnostics-root option{background:var(--tn-bg);color:var(--tn-fg);}',
        '#iau-diagnostics-root .iau-d-btn{font:inherit;padding:5px 14px;border-radius:980px;border:1px solid var(--tn-line);background:transparent;color:inherit;cursor:pointer;transition:transform .16s var(--tn-spring),background-color .15s,border-color .15s,opacity .15s;}',
        '#iau-diagnostics-root .iau-d-btn:hover{background:var(--tn-hi);}',
        '#iau-diagnostics-root .iau-d-btn:not(:disabled):active,#iau-diagnostics-root .iau-d-chip:active{transform:scale(.96);}',
        '#iau-diagnostics-root .iau-d-btn.primary{background:var(--tn-accent);border-color:var(--tn-accent);color:var(--tn-accent-fg);}',
        '#iau-diagnostics-root .iau-d-btn.primary:hover{opacity:.9;}',
        '#iau-diagnostics-root .iau-d-btn.small{padding:2px 10px;font-size:12px;}',
        '#iau-diagnostics-root .iau-d-btn:disabled{opacity:.5;cursor:default;}',
        '#iau-diagnostics-root :is(button,a,select,input,textarea,summary):focus-visible{outline:2px solid var(--tn-accent);outline-offset:2px;}',
        '#iau-diagnostics-root .iau-d-status{color:var(--tn-muted);margin:8px 0 14px;font-size:13px;}',
        '#iau-diagnostics-root .iau-d-error{color:var(--tn-error);}',
        '#iau-diagnostics-root .iau-d-chips{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;}',
        '#iau-diagnostics-root .iau-d-chip{border:1px solid var(--tn-line);border-radius:980px;padding:4px 12px;background:transparent;cursor:pointer;font:inherit;font-size:13px;color:inherit;transition:transform .16s var(--tn-spring),background-color .15s,opacity .15s;}',
        '#iau-diagnostics-root .iau-d-chip[aria-pressed="true"]{background:var(--tn-hi);border-color:transparent;}',
        '#iau-diagnostics-root .iau-d-chip[aria-pressed="false"]{opacity:.5;}',
        // Cards: the sheets of the palette and the code check panel.
        '#iau-diagnostics-root .iau-d-card{border:1px solid var(--tn-line);border-radius:12px;padding:12px 16px;margin-bottom:12px;background:var(--tn-bg);position:relative;overflow:hidden;}',
        '#iau-diagnostics-root .iau-d-card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--sev-info);}',
        '#iau-diagnostics-root .iau-d-card.critical::before,#iau-diagnostics-root .iau-d-card.error::before{background:var(--sev-error);}',
        '#iau-diagnostics-root .iau-d-card.high::before,#iau-diagnostics-root .iau-d-card.warning::before{background:var(--sev-warning);}',
        '#iau-diagnostics-root .iau-d-card.medium::before{background:var(--sev-medium);}',
        '#iau-diagnostics-root .iau-d-head{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;}',
        '#iau-diagnostics-root .iau-d-head h3{font-size:15px;font-weight:600;margin:0;flex:1 1 300px;}',
        // Severity pills: as in the code check panel.
        '#iau-diagnostics-root .iau-d-pill{display:inline-block;font-size:11px;font-weight:600;padding:0 8px;border-radius:999px;color:#fff;background:var(--sev-info);white-space:nowrap;}',
        '#iau-diagnostics-root .iau-d-pill.critical,#iau-diagnostics-root .iau-d-pill.error{background:var(--sev-error);color:var(--tn-error-fg);}',
        '#iau-diagnostics-root .iau-d-pill.high,#iau-diagnostics-root .iau-d-pill.warning{background:var(--sev-warning);}',
        '#iau-diagnostics-root .iau-d-pill.medium{background:var(--sev-medium);}',
        '#iau-diagnostics-root .iau-d-pill.sets{background:var(--sev-error);color:var(--tn-error-fg);}#iau-diagnostics-root .iau-d-pill.controls{background:var(--sev-warning);}#iau-diagnostics-root .iau-d-pill.reads{background:var(--sev-info);}#iau-diagnostics-root .iau-d-pill.defines{background:var(--tn-accent);color:var(--tn-accent-fg);}',
        '#iau-diagnostics-root .iau-d-meta{color:var(--tn-muted);font-size:12px;}',
        '#iau-diagnostics-root .iau-d-card pre,#iau-diagnostics-root .iau-d-code{font:12px/1.45 ' + MONO + ';background:var(--tn-hi);border:0;border-radius:8px;padding:8px 10px;white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;margin:8px 0;color:inherit;}',
        '#iau-diagnostics-root .iau-d-card h4{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--tn-muted);margin:12px 0 4px;}',
        '#iau-diagnostics-root .iau-d-card ul{margin:2px 0 0;padding-left:20px;}',
        '#iau-diagnostics-root .iau-d-links{display:flex;gap:6px 14px;flex-wrap:wrap;margin-top:10px;}',
        '#iau-diagnostics-root a{color:var(--tn-accent);text-decoration:none;}',
        '#iau-diagnostics-root a:hover{text-decoration:underline;}',
        '#iau-diagnostics-root .iau-d-section{margin:24px 0 8px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--tn-muted);}',
        '#iau-diagnostics-root .iau-d-empty{color:var(--tn-muted);padding:20px 0;}',
        '#iau-diagnostics-root .iau-d-listing{font:12px/1.5 ' + MONO + ';border:1px solid var(--tn-line);border-radius:12px;overflow:auto;max-height:70vh;margin:8px 0;padding:4px 0;}',
        '#iau-diagnostics-root .iau-d-listing div{display:flex;white-space:pre;}',
        '#iau-diagnostics-root .iau-d-listing span.n{flex:0 0 48px;text-align:right;padding-right:10px;color:var(--tn-muted);user-select:none;border-right:1px solid var(--tn-line);margin-right:10px;}',
        '#iau-diagnostics-root .iau-d-listing div.hit{background:rgba(230,81,0,.14);}',
        '#iau-diagnostics-root .iau-d-listing div.hit.error{background:rgba(198,40,40,.16);}',
        '#iau-diagnostics-root .iau-d-table{border-collapse:separate;border-spacing:0;width:100%;margin:6px 0;font-size:13px;border:1px solid var(--tn-line);border-radius:12px;overflow:hidden;}',
        '#iau-diagnostics-root .iau-d-table th,#iau-diagnostics-root .iau-d-table td{text-align:left;border-bottom:1px solid var(--tn-line);padding:8px 10px;vertical-align:top;}',
        '#iau-diagnostics-root .iau-d-table tr:last-child td{border-bottom:0;}',
        '#iau-diagnostics-root .iau-d-table th{color:var(--tn-muted);font-weight:600;font-size:12px;background:var(--tn-hi);}',
        '#iau-diagnostics-root .iau-d-table tr:hover td{background:rgba(127,127,127,.05);}',
        '#iau-diagnostics-root .iau-d-note{color:var(--tn-muted);font-size:12px;margin:6px 0 10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;}',
        '#iau-diagnostics-root details.iau-d-more summary{cursor:pointer;color:var(--tn-accent);font-size:12px;}',
        '#iau-diagnostics-root .iau-d-docs{margin-top:8px;font-size:13px;}',
        '#iau-diagnostics-root .iau-d-snippet{display:block;font:12px/1.45 ' + MONO + ';background:var(--tn-hi);border-radius:6px;padding:2px 8px;margin-top:4px;white-space:pre-wrap;word-break:break-all;}',
        '#iau-diagnostics-root .iau-d-form{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px 18px;margin-bottom:8px;padding:14px 16px;border:1px solid var(--tn-line);border-radius:12px;}',
        '#iau-diagnostics-root .iau-d-field{display:flex;flex-direction:column;gap:4px;font-size:13px;}',
        '#iau-diagnostics-root textarea.iau-d-code{width:100%;resize:vertical;max-height:none;border:1px solid var(--tn-line);background:transparent;}',
        '#iau-diagnostics-root .iau-d-try-row{padding:6px 0;border-bottom:1px solid var(--tn-line);font-size:13px;display:flex;gap:8px;align-items:baseline;}',
        '#iau-diagnostics-root .iau-d-fixed{background:rgba(46,125,50,.12);}',
        '@media (max-width:600px){#iau-diagnostics-root{padding:16px 14px 40px;}#iau-diagnostics-root .iau-d-bar input[type=text],#iau-diagnostics-root .iau-d-bar select{min-width:0;flex:1 1 100%;}}',
        '@media (prefers-reduced-motion:reduce){#iau-diagnostics-root *{animation:none!important;transition:none!important;}}'
    ].join('\n');

    /** The color set chosen in the palette's settings (instance theme, light, dark or system). */
    function paletteTheme() {
        var api;
        try { api = window.InstanceAdminUtilities || (window.parent && window.parent !== window && window.parent.InstanceAdminUtilities) || null; } catch (e) { api = window.InstanceAdminUtilities || null; }
        try {
            var theme = api && api.getState && api.getState().choices.theme;
            return /^(light|dark|system)$/.test(theme) ? theme : 'instance';
        } catch (e) {
            return 'instance';
        }
    }

    function readMuted() {
        try { return JSON.parse(window.localStorage.getItem(MUTED_KEY) || '[]'); } catch (e) { return []; }
    }
    function writeMuted(list) {
        try { window.localStorage.setItem(MUTED_KEY, JSON.stringify(list.slice(-200))); } catch (e) { /* storage blocked: not kept */ }
    }

    /* ---------- Page shell ---------- */

    var TABS = [
        { id: 'errors', label: 'Errors' },
        { id: 'code', label: 'Code' },
        { id: 'field', label: 'Field' },
        { id: 'practices', label: 'Best practices' },
        { id: 'rules', label: 'Rules' }
    ];

    function startPage() {
        var root = document.getElementById('iau-diagnostics-root');
        if (!root || root.getAttribute('data-started')) return;
        root.setAttribute('data-started', '1');
        var style = document.createElement('style');
        style.textContent = STYLE;
        document.head.appendChild(style);
        document.title = 'Diagnostics | Instance Administrator Utilities';
        root.setAttribute('data-iau-theme', paletteTheme());
        // The palette may load after the page: follow its choice once it is there.
        window.setTimeout(function() { root.setAttribute('data-iau-theme', paletteTheme()); }, 1500);

        var params = new URLSearchParams(window.location.search);
        var tab = params.get('tab') || 'errors';
        if (tab === 'record' || tab === 'scope') tab = 'code';
        var panel = h('div', { 'data-iau-d-panel': '' });
        var tabButtons = TABS.map(function(t) {
            return h('button', { class: 'iau-d-tab', type: 'button', role: 'tab', 'aria-selected': String(t.id === tab), 'data-iau-d-tab': t.id, onclick: function() { show(t.id, true); } }, t.label);
        });
        root.appendChild(h('div', { class: 'iau-d-top' }, h('h1', {}, 'Diagnostics'), h('span', { class: 'iau-d-meta' }, 'Instance Administrator Utilities')));
        root.appendChild(h('p', { class: 'iau-d-sub' }, 'Read with your own access. Nothing on the instance is changed, except the settings you save in the Rules tab. Nothing is sent anywhere else.'));
        root.appendChild(h('div', { class: 'iau-d-tabs', role: 'tablist' }, tabButtons));
        root.appendChild(panel);

        function show(id, fromClick) {
            tabButtons.forEach(function(b) { b.setAttribute('aria-selected', String(b.getAttribute('data-iau-d-tab') === id)); });
            // A container of its own per view: an answer that arrives late is drawn in the one that is gone.
            panel.textContent = '';
            var view = h('div', {});
            panel.appendChild(view);
            if (fromClick) {
                var url = new URL(window.location.href);
                url.search = '?tab=' + id;
                window.history.replaceState(null, '', url.toString());
                params = new URLSearchParams();
            }
            if (id === 'errors') {
                renderErrorsTab(view, params);
            } else if (id === 'code') {
                renderCodeTab(view, params);
            } else if (id === 'practices') {
                renderPracticesTab(view, params);
            } else if (id === 'rules') {
                renderRulesTab(view);
            } else {
                renderFieldTab(view, params);
            }
        }
        show(tab, false);
    }

    function statusLine(text, isError) {
        return h('div', { class: 'iau-d-status' + (isError ? ' iau-d-error' : ''), 'data-iau-d-status': '' }, text);
    }

    function setStatus(container, text, isError) {
        var node = container.querySelector('[data-iau-d-status]');
        if (!node) return;
        node.textContent = text;
        node.className = 'iau-d-status' + (isError ? ' iau-d-error' : '');
    }

    /* ---------- Errors tab ---------- */

    var WINDOWS = [
        { hours: 1, label: 'Last hour' },
        { hours: 24, label: 'Last 24 hours' },
        { hours: 72, label: 'Last 3 days' },
        { hours: 168, label: 'Last 7 days' }
    ];

    function renderErrorsTab(panel, params) {
        var wanted = Number(params.get('hours')) || 24;
        var select = h('select', { 'aria-label': 'Period', 'data-iau-d-hours': '' }, WINDOWS.map(function(w) { return h('option', { value: w.hours, selected: w.hours === wanted }, w.label); }));
        if (!WINDOWS.some(function(w) { return w.hours === wanted; })) select.appendChild(h('option', { value: wanted, selected: true }, 'Last ' + wanted + ' hours'));
        var noise = h('input', { type: 'checkbox', 'data-iau-d-noise': '' });
        var warnings = h('input', { type: 'checkbox', checked: true, 'data-iau-d-warnings': '' });
        var scan = h('button', { class: 'iau-d-btn primary', type: 'button', 'data-iau-d-scan': '' }, 'Scan');
        var output = h('div', { 'data-iau-d-results': '' });
        panel.appendChild(h('div', { class: 'iau-d-bar' }, select,
            h('label', {}, warnings, ' Warnings too'),
            h('label', {}, noise, ' Show platform noise'),
            scan));
        panel.appendChild(statusLine(''));
        panel.appendChild(output);
        var groups = [];
        var unreadable = [];
        var scriptRows = Object.create(null); // the scripts named in the errors of this scan
        var shown = { critical: true, high: true, medium: true, low: true };

        function draw() {
            output.textContent = '';
            var muted = readMuted();
            var visible = groups.filter(function(g) { return (noise.checked || !g.platform) && muted.indexOf(g.key) < 0; });
            var hiddenNoise = groups.filter(function(g) { return !noise.checked && g.platform; }).length;
            var hiddenMuted = groups.filter(function(g) { return muted.indexOf(g.key) > -1; }).length;
            var counts = {};
            visible.forEach(function(g) { counts[g.level] = (counts[g.level] || 0) + 1; });
            output.appendChild(h('div', { class: 'iau-d-chips' }, LEVELS.map(function(level) {
                return h('button', {
                    class: 'iau-d-chip', type: 'button', 'aria-pressed': String(shown[level]), 'data-iau-d-level': level,
                    onclick: function() { shown[level] = !shown[level]; draw(); }
                }, LEVEL_LABEL[level] + ': ' + (counts[level] || 0));
            })));
            var notes = [];
            if (hiddenNoise) notes.push(hiddenNoise + ' platform message group' + (hiddenNoise === 1 ? '' : 's') + ' hidden');
            if (hiddenMuted) notes.push(hiddenMuted + ' hidden by you');
            if (notes.length) {
                output.appendChild(h('div', { class: 'iau-d-note' }, notes.join(' · ') + ' ',
                    hiddenMuted ? h('button', { class: 'iau-d-btn small', type: 'button', onclick: function() { writeMuted([]); draw(); } }, 'Show the ones I hid') : null));
            }
            var list = visible.filter(function(g) { return shown[g.level]; });
            if (!list.length) output.appendChild(h('div', { class: 'iau-d-empty', 'data-iau-d-empty': '' }, groups.length ? 'Nothing to show with these filters.' : unreadable.length ? 'Not complete: no errors in what could be read.' : 'No errors in this period.'));
            list.slice(0, MAX_SHOWN_GROUPS).forEach(function(g) { output.appendChild(errorCard(g, draw)); });
            if (list.length > MAX_SHOWN_GROUPS) output.appendChild(h('div', { class: 'iau-d-note' }, (list.length - MAX_SHOWN_GROUPS) + ' more groups. Turn levels off above, or choose a shorter period, to see them.'));
            linkScriptNames(output, list.slice(0, MAX_SHOWN_GROUPS), scriptRows);
        }

        function run() {
            var hours = Number(select.value) || 24;
            scan.disabled = true;
            output.textContent = '';
            setStatus(panel, 'Reading the system log and the other error sources…');
            readErrorSources(hours, warnings.checked).then(function(scanned) {
                groups = scanned.groups;
                unreadable = scanned.unreadable;
                var total = scanned.total;
                setStatus(panel, total + ' log entr' + (total === 1 ? 'y' : 'ies') + (scanned.capped ? ' (the newest ' + MAX_LOG_ROWS + ')' : '') + ' in ' + groups.length + ' group' + (groups.length === 1 ? '' : 's')
                    + ('.' + couldNotRead(unreadable)), unreadable.length > 0);
                scriptRows = Object.create(null);
                draw();
            }).catch(function(error) {
                setStatus(panel, 'Could not read the system log: ' + error.message, true);
            }).then(function() { scan.disabled = false; });
        }

        scan.addEventListener('click', run);
        noise.addEventListener('change', draw);
        run();
    }

    /**
     * Reads the system log (errors, and warnings when asked) and the other error sources of the
     * last hours, and groups them, most critical first.
     * @returns {Promise<{ groups: object[], total: number, capped: boolean, unreadable: string[] }>}
     */
    function readErrorSources(hours, withWarnings) {
        var since = 'javascript:gs.hoursAgoStart(' + hours + ')';
        var levels = withWarnings ? '2,1' : '2';
        var log = readTable('syslog', 'levelIN' + levels + '^sys_created_on>=' + since + '^ORDERBYDESCsys_created_on', 'sys_id,message,source,level,sys_created_on,sys_created_by', MAX_LOG_ROWS)
            .then(function(rows) {
                return {
                    capped: rows.length >= MAX_LOG_ROWS,
                    entries: rows.map(function(r) {
                        return { message: r.message, source: r.source, level: r.level === '2' ? 'error' : 'warning', created: r.sys_created_on, user: r.sys_created_by, origin: 'System log', link: '/syslog.do?sys_id=' + r.sys_id, sys_id: r.sys_id, table: 'syslog' };
                    })
                };
            });
        var others = ERROR_SOURCES.map(function(source) {
            return readTable(source.table, source.query(since) + '^ORDERBYDESCsys_created_on', source.fields, 500)
                .then(function(rows) { return { source: source, rows: rows }; })
                .catch(function() { return { source: source, rows: [], unreadable: true }; });
        });
        return Promise.all([log].concat(others)).then(function(results) {
            var logResult = results[0];
            var groups = analyzeLogEntries(logResult.entries);
            var unreadable = [];
            results.slice(1).forEach(function(res) {
                if (res.unreadable) {
                    unreadable.push(res.source.origin);
                } else {
                    groups = groups.concat(sourceGroups(res.source, res.rows));
                }
            });
            groups.sort(function(a, b) { return LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || b.count - a.count; });
            return { groups: groups, total: logResult.entries.length, capped: logResult.capped, unreadable: unreadable };
        });
    }

    /** Groups for the sources other than the log: one group per kind of failure. */
    function sourceGroups(source, rows) {
        var groups = {};
        rows.forEach(function(row) {
            var entry = source.entry(row);
            var classified = typeof source.classify === 'function' ? source.classify(row) : source.classify;
            var signature = source.signature ? source.signature(row) : signatureOf(entry.message);
            var key = source.origin + '|' + signature;
            var g = groups[key];
            if (!g) {
                g = groups[key] = {
                    key: key, signature: signature, origin: source.origin, sample: entry.message,
                    level: classified.level, rule: source.table, title: classified.title, cause: classified.cause, fixes: classified.fixes,
                    platform: false, field: null, location: null, count: 0, first: '', last: '', sources: [source.origin], users: [], links: [],
                    ids: [], table: source.table, samples: []
                };
            }
            g.count++;
            if (row.sys_id && g.ids.length < MAX_GROUP_IDS) g.ids.push(row.sys_id);
            if (g.samples.length < 3 && entry.message !== g.sample && g.samples.indexOf(entry.message) < 0) g.samples.push(entry.message);
            if (entry.created && (!g.first || entry.created < g.first)) g.first = entry.created;
            if (entry.created && (!g.last || entry.created > g.last)) g.last = entry.created;
            if (entry.user && g.users.indexOf(entry.user) < 0 && g.users.length < 3) g.users.push(entry.user);
            if (g.links.length < 5) g.links.push(entry.link);
        });
        return Object.keys(groups).map(function(k) { return groups[k]; });
    }

    function errorCard(g, redraw) {
        var links = [];
        if (g.location) links.push(h('a', { href: recordLink(g.location.table, g.location.sys_id), target: '_blank', rel: 'noopener', 'data-iau-d-script-link': g.location.table + ':' + g.location.sys_id }, 'Open the script' + (g.location.line ? ' (line ' + g.location.line + ')' : '')));
        if (g.field) links.push(link('Who uses ' + g.field.table + '.' + g.field.field, PAGE_PATH + '?tab=field&table=' + encodeURIComponent(g.field.table) + '&field=' + encodeURIComponent(g.field.field)));
        if (g.location && g.location.table && g.location.sys_id) links.push(link('Check its code', PAGE_PATH + '?tab=code&table=' + g.location.table + '&sys_id=' + g.location.sys_id));
        // The exact entries of this group, by sys_id: always the same records as counted here.
        if (g.ids && g.ids.length) links.push(link(g.ids.length === 1 ? 'Open the entry' : 'Show the ' + g.ids.length + (g.count > g.ids.length ? ' newest' : '') + ' entries', g.ids.length === 1 ? recordLink(g.table, g.ids[0]) : listLink(g.table, 'sys_idIN' + g.ids.join(',') + '^ORDERBYDESCsys_created_on')));
        var meta = [g.count + '×', g.origin];
        if (g.last) meta.push('last ' + g.last);
        if (g.first && g.first !== g.last) meta.push('first ' + g.first);
        if (g.sources.length) meta.push('source ' + g.sources.join(', '));
        if (g.users.length) meta.push('as ' + g.users.join(', '));
        var full = g.sample.length > 1200;
        return h('div', { class: 'iau-d-card ' + g.level, 'data-iau-d-group': g.rule, 'data-iau-d-level': g.level },
            h('div', { class: 'iau-d-head' },
                h('span', { class: 'iau-d-pill ' + g.level }, LEVEL_LABEL[g.level]),
                h('h3', {}, g.title),
                h('button', { class: 'iau-d-btn small', type: 'button', title: 'Hide this error on this browser', onclick: function() { var m = readMuted(); m.push(g.key); writeMuted(m); redraw(); } }, 'Hide')),
            h('div', { class: 'iau-d-meta' }, meta.join(' · ')),
            h('pre', {}, full ? g.sample.slice(0, 1200) + '…' : g.sample),
            full ? h('details', { class: 'iau-d-more' }, h('summary', {}, 'The whole message (' + g.sample.length + ' characters)'), h('pre', {}, g.sample.slice(0, 20000))) : null,
            g.samples && g.samples.length ? h('details', { class: 'iau-d-more' }, h('summary', {}, g.samples.length + ' other example' + (g.samples.length === 1 ? '' : 's') + ' of this group'),
                g.samples.map(function(m) { return h('pre', {}, m.length > 2000 ? m.slice(0, 2000) + '…' : m); })) : null,
            g.location ? h('div', { 'data-iau-d-excerpt': g.location.table + ':' + g.location.sys_id }) : null,
            h('h4', {}, 'Likely cause'), h('div', {}, g.cause),
            h('h4', {}, 'How to fix'), h('ul', {}, g.fixes.map(function(fix) { return h('li', {}, fix); })),
            learnMore(g.refs || docLinks(LOG_REFS[g.rule])),
            h('div', { class: 'iau-d-links', 'data-iau-d-links': '' }, links));
    }

    /**
     * For errors that name a script: the script's name on the link, and its code around the
     * failing line (or a note that the record does not exist here, instead of a dead link).
     * scriptRows keeps the records read, as the cards are drawn again with every filter.
     */
    function linkScriptNames(container, groups, scriptRows) {
        groups.filter(function(g) { return g.location; }).slice(0, 40).forEach(function(g) {
            var loc = g.location;
            var spec = SCRIPT_TABLES[scriptTableOf(loc.table)];
            var label = spec ? spec.label : loc.table;
            var nameField = spec ? spec.name : 'sys_id';
            var codeField = loc.field || (spec && spec.fields[0].field) || 'script';
            var key = loc.table + ':' + loc.sys_id;
            cached(scriptRows, key + ':' + codeField, function() { return readTable(loc.table, 'sys_id=' + loc.sys_id, [nameField, 'sys_scope', codeField].join(','), 1, true); }).then(function(rows) {
                var row = rows[0];
                var anchors = container.querySelectorAll('[data-iau-d-script-link="' + key + '"]');
                var excerpts = container.querySelectorAll('[data-iau-d-excerpt="' + key + '"]');
                for (var i = 0; i < anchors.length; i++) {
                    if (!row) {
                        var gone = h('span', { class: 'iau-d-meta' }, label + ' ' + loc.sys_id + ' is not on this instance (deleted, or not readable with your roles)');
                        anchors[i].parentNode.replaceChild(gone, anchors[i]);
                    } else {
                        anchors[i].textContent = 'Open ' + label + ' "' + (row[nameField] || loc.sys_id) + '"' + (loc.line ? ' at line ' + loc.line : '') + (row.sys_scope ? ' (' + row.sys_scope + ')' : '');
                    }
                }
                if (!row || !row[codeField]) return;
                for (var j = 0; j < excerpts.length; j++) excerpts[j].appendChild(codeExcerpt(row[codeField], loc.line, label + ' "' + (row[nameField] || loc.sys_id) + '"'));
            }).catch(function() { /* not readable: keep the generic link */ });
        });
    }

    /** The lines around a line of a script, the line itself marked. */
    function codeExcerpt(code, line, title) {
        var lines = String(code).split('\n');
        var at = line > 0 && line <= lines.length ? line : 0;
        var from = at ? Math.max(1, at - 4) : 1;
        var to = at ? Math.min(lines.length, at + 4) : Math.min(lines.length, 8);
        var rows = [];
        for (var n = from; n <= to; n++) {
            rows.push(h('div', { class: n === at ? 'hit error' : '' }, h('span', { class: 'n' }, String(n)), lines[n - 1] || ' '));
        }
        return h('div', {}, h('h4', {}, at ? 'The code at line ' + at + ' of ' + title : 'The start of ' + title), h('div', { class: 'iau-d-listing', 'data-iau-d-listing': '' }, rows));
    }

    /* ---------- Code tab ---------- */

    function renderCodeTab(panel, params) {
        var table = params.get('table') || '';
        var sysId = params.get('sys_id') || '';
        var scopeArg = params.get('scope') || '';
        var scopeInput = h('input', { type: 'text', value: scopeArg, placeholder: 'Scope name or x_ prefix (empty: your current scope)', 'aria-label': 'Application scope', 'data-iau-d-scope': '' });
        var days = h('select', { 'aria-label': 'Changed in', 'data-iau-d-days': '' },
            h('option', { value: '0' }, 'Every script'),
            h('option', { value: '7' }, 'Changed in the last 7 days'),
            h('option', { value: '30' }, 'Changed in the last 30 days'),
            h('option', { value: '90' }, 'Changed in the last 90 days'));
        var check = h('button', { class: 'iau-d-btn primary', type: 'button', 'data-iau-d-lint': '' }, 'Check the application');
        var output = h('div', { 'data-iau-d-results': '' });
        panel.appendChild(h('div', { class: 'iau-d-bar' }, scopeInput, days, check));
        panel.appendChild(statusLine(''));
        panel.appendChild(output);
        check.addEventListener('click', function() { lintScope(panel, output, scopeInput.value.trim(), Number(days.value), check); });
        scopeInput.addEventListener('keydown', function(e) { if (e.key === 'Enter') check.click(); });
        if (table && SYS_ID.test(sysId)) {
            lintRecord(panel, output, table, sysId, check);
        } else {
            lintScope(panel, output, scopeArg, 0, check);
        }
    }

    /** Lints every script field of one record and shows the code with the findings. */
    function lintRecord(panel, output, table, sysId, button) {
        var spec = SCRIPT_TABLES[scriptTableOf(table)];
        setStatus(panel, 'Reading the record…');
        output.textContent = '';
        button.disabled = true;
        readTable(table, 'sys_id=' + sysId, '', 1).then(function(rows) {
            var record = rows[0];
            if (!record) { setStatus(panel, 'Record not found, or you cannot read it.', true); return; }
            var fields = spec ? spec.fields.slice() : Object.keys(record).filter(function(f) { return /script/.test(f) && typeof record[f] === 'string' && record[f].length > 20; }).map(function(f) { return { field: f, kind: 'server' }; });
            if (!fields.length) { setStatus(panel, 'This record has no script to check.', true); return; }
            var name = (spec && record[spec.name]) || record.name || sysId;
            return Promise.all([isScoped(record.sys_scope), scriptModes(scriptTableOf(table), [record]), loadLintConfig()]).then(function(parts) {
                var scoped = parts[0], mode = parts[1][record.sys_id] || {}, config = parts[2].effective;
                var results = fields.filter(function(f) { return record[f.field]; }).map(function(f) {
                    var kind = scriptKind(table, f, record.client);
                    var lint = lintScript(record[f.field], { kind: kind, table: scriptTableOf(table), when: record.when, type: record.type, scoped: scoped, ecma: ecmaOf(kind, mode.jsLevel, mode.esLatest), config: config });
                    return { field: f.field, code: record[f.field], lint: lint };
                });
                return checkReferences(results).then(function() {
                    var total = results.reduce(function(n, r) { return n + r.lint.findings.length; }, 0);
                    var server = results.filter(function(r) { return r.lint.ecma; })[0];
                    setStatus(panel, (spec ? spec.label : table) + ' "' + name + '": ' + (total ? total + ' finding' + (total === 1 ? '' : 's') : 'no findings') + '.'
                        + (server ? ' Server code checked as ' + versionLabel(server.lint.ecma) + ' (its JavaScript mode).' : '')
                        + ' The saved version: on the form, the Check code button checks the code being edited.');
                    output.appendChild(h('div', { class: 'iau-d-links' }, link('Open the record', recordLink(table, sysId))));
                    results.forEach(function(r) {
                        output.appendChild(h('h2', { class: 'iau-d-section' }, r.field + (r.lint.findings.length ? ' · ' + r.lint.findings.length : ' · no findings')));
                        r.lint.findings.forEach(function(f) { output.appendChild(findingCard(f, table, sysId)); });
                        output.appendChild(codeListing(r.code, r.lint.findings));
                    });
                });
            });
        }).catch(function(error) { setStatus(panel, 'Could not check the record: ' + error.message, true); }).then(function() { button.disabled = false; });
    }

    var scopeCache = Object.create(null);
    function isScoped(scopeId) {
        if (!scopeId || scopeId === 'global') return Promise.resolve(false);
        return cached(scopeCache, scopeId, function() {
            return readTable('sys_scope', 'sys_id=' + scopeId, 'scope', 1).then(function(rows) { return !!(rows[0] && rows[0].scope !== 'global'); });
        }).catch(function() { return false; });
    }

    /** Checks the tables and fields named in the code against the instance (cached). */
    function checkReferences(results) {
        var jobs = [];
        results.forEach(function(r) {
            var seen = {};
            r.lint.references.forEach(function(ref) {
                var key = ref.table + '.' + (ref.field || '');
                if (seen[key]) return;
                seen[key] = true;
                // fieldExists is null when the table is missing: that is reported once, as the table.
                jobs.push((ref.field ? fieldExists(ref.table, ref.field) : tableHierarchy(ref.table).then(function(t) { return t.length > 0; })).then(function(ok) {
                    if (ok === false) r.lint.findings.push(referenceFinding(ref, ref.field ? 'unknown-field' : 'unknown-table'));
                }).catch(function() { /* not readable: no finding */ }));
            });
        });
        return Promise.all(jobs).then(function() {
            results.forEach(function(r) {
                r.lint.findings.sort(function(a, b) { return a.line - b.line || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]; });
            });
        });
    }

    /**
     * Lints code and checks the tables and fields it names against the instance (the script
     * form helper uses this on the code being edited).
     * @returns {Promise<Array<object>>} the findings, by line
     */
    function checkCode(code, options) {
        var opts = {};
        Object.keys(options || {}).forEach(function(k) { opts[k] = options[k]; });
        // The version: given, or from the live ES12 switch and the application's JavaScript mode.
        var version = opts.ecma !== undefined ? Promise.resolve(opts.ecma)
            : scopeJsLevels([opts.scope || 'global']).then(function(levels) { return ecmaOf(opts.kind || 'server', levels[opts.scope || 'global'], opts.esLatest); });
        var config = opts.config ? Promise.resolve(opts.config) : loadLintConfig().then(function(l) { return l.effective; }).catch(function() { return {}; });
        return Promise.all([version, config]).then(function(parts) {
            opts.ecma = parts[0];
            opts.config = parts[1];
            var result = { lint: lintScript(code, opts) };
            return checkReferences([result]).then(function() {
                var findings = result.lint.findings;
                findings.ecma = result.lint.ecma;
                findings.parsed = result.lint.parsed;
                return findings;
            });
        });
    }

    /* ---------- Code check settings (Rules tab) and JavaScript modes ---------- */

    var LINT_PREFERENCE = 'iau.lint_rules';
    var LINT_PROPERTY = APP_SCOPE + '.lint_rules';
    var LEVEL_CHOICES = ['error', 'warning', 'info', 'off'];
    var SEVERITY_LABEL = { error: 'Error', warning: 'Warning', info: 'Suggestion', off: 'Off' };

    /** Keeps only known rules and levels, and style options of the right type. */
    function cleanLintConfig(value) {
        var out = { rules: {}, style: {} };
        if (!value || typeof value !== 'object') return out;
        var rules = value.rules && typeof value.rules === 'object' ? value.rules : {};
        Object.keys(rules).forEach(function(id) { if (ruleOf(id) && LEVEL_CHOICES.indexOf(rules[id]) > -1) out.rules[id] = rules[id]; });
        var style = value.style && typeof value.style === 'object' ? value.style : {};
        Object.keys(STYLE_DEFAULTS).forEach(function(key) {
            if (style[key] === undefined) return;
            var def = STYLE_DEFAULTS[key];
            if (typeof def === 'number') { var n = Number(style[key]); if (isFinite(n) && n >= 0 && n <= 1000) out.style[key] = Math.round(n); }
            else if (key === 'indent' && /^(auto|tabs|spaces)$/.test(style[key])) out.style[key] = style[key];
            else if (key === 'quotes' && /^(any|single|double)$/.test(style[key])) out.style[key] = style[key];
        });
        return out;
    }

    /** b on top of a. */
    function mergeLintConfig(a, b) {
        var out = { rules: {}, style: {} };
        [a, b].forEach(function(c) {
            if (!c) return;
            Object.keys(c.rules || {}).forEach(function(k) { out.rules[k] = c.rules[k]; });
            Object.keys(c.style || {}).forEach(function(k) { out.style[k] = c.style[k]; });
        });
        return out;
    }

    function currentUserId() {
        try { return (window.g_user && window.g_user.userID) || (window.NOW && window.NOW.user && window.NOW.user.userID) || ''; } catch (e) { return ''; }
    }

    function sendJson(method, url, body) {
        return fetch(url, { method: method, credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-UserToken': token() }, body: JSON.stringify(body) })
            .then(readAnswer)
            .then(function(answer) { return answer.result; });
    }

    var lintConfigCache = null;
    /**
     * The settings in force: built-in, then the team's (property, through the app's config
     * endpoint, readable by every user of the app), then the user's own (preference).
     * A part that cannot be read counts as empty, with the reason in `problem`, and is asked for again.
     * @returns {Promise<{ team: object, own: object, ownId: string, effective: object, problem: string }>}
     */
    function loadLintConfig(force) {
        if (lintConfigCache && !force) return lintConfigCache;
        var userId = currentUserId();
        var problem = '';
        var team = getJson('/api/' + APP_SCOPE + '/iau/config').then(function(r) { return cleanLintConfig(checkAnswer(r.result, { lintRules: {} }).lintRules); }).catch(function(error) { problem = error.message; return cleanLintConfig({}); });
        var own = readTable('sys_user_preference', 'name=' + LINT_PREFERENCE + '^user=' + (userId || 'javascript:gs.getUserID()'), 'sys_id,value', 1).then(function(rows) {
            var parsed;
            try { parsed = rows[0] ? JSON.parse(rows[0].value) : {}; } catch (e) { parsed = {}; }
            return { config: cleanLintConfig(parsed), id: rows[0] ? rows[0].sys_id : '' };
        }).catch(function(error) { problem = error.message; return { config: cleanLintConfig({}), id: '' }; });
        lintConfigCache = Promise.all([team, own]).then(function(parts) {
            if (problem) lintConfigCache = null;
            return { team: parts[0], own: parts[1].config, ownId: parts[1].id, effective: mergeLintConfig(parts[0], parts[1].config), problem: problem };
        });
        return lintConfigCache;
    }

    /** Saves the user's own settings (only what differs from the team's). */
    function saveOwnLintConfig(config, existingId) {
        var value = JSON.stringify(cleanLintConfig(config));
        var request = existingId
            ? sendJson('PATCH', '/api/now/table/sys_user_preference/' + existingId, { value: value })
            : sendJson('POST', '/api/now/table/sys_user_preference', { name: LINT_PREFERENCE, value: value, user: currentUserId(), type: 'string', description: 'Instance Administrator Utilities: my code check settings (Diagnostics, Rules tab)' });
        return request.then(function() { lintConfigCache = null; });
    }

    /** Saves the team's settings in the system property (admins). */
    function saveTeamLintConfig(config) {
        return readTable('sys_properties', 'name=' + LINT_PROPERTY, 'sys_id', 1).then(function(rows) {
            if (!rows[0]) throw new Error('The property ' + LINT_PROPERTY + ' is missing: reinstall the app.');
            return sendJson('PATCH', '/api/now/table/sys_properties/' + rows[0].sys_id, { value: JSON.stringify(cleanLintConfig(config)) });
        }).then(function() { lintConfigCache = null; });
    }

    /**
     * The ECMAScript version of a script, as ServiceNow runs it. Browser code: null (any syntax;
     * the version rules are not used). Server code: the application's JavaScript mode
     * (sys_scope.js_level) when it is ECMAScript 2021, else the script's own ES12 switch
     * (sys_es_latest_script), else ES5 (ES5 Standards and Compatibility modes).
     * @param {string} kind server, mixed, client or browser
     * @param {string} [jsLevel] es_latest, helsinki_es5, traditional or ''
     * @param {boolean} [esLatest] the script's switch, when known
     * @returns {number|null} 5, 2021 or null
     */
    function ecmaOf(kind, jsLevel, esLatest) {
        if (kind !== 'server' && kind !== 'mixed') return null;
        if (jsLevel === 'es_latest' || esLatest === true) return 2021;
        if (esLatest === false || jsLevel === 'helsinki_es5' || jsLevel === 'traditional') return 5;
        return null;
    }

    var jsLevelCache = Object.create(null);
    /** The JavaScript mode of applications: { scope sys_id: js_level }. Global apps use ES5 Standards. */
    function scopeJsLevels(scopeIds) {
        var wanted = scopeIds.filter(function(id, i) { return id && scopeIds.indexOf(id) === i && jsLevelCache[id] === undefined; });
        var job = wanted.length ? readTable('sys_scope', 'sys_idIN' + wanted.join(','), 'sys_id,js_level', wanted.length).then(function(rows) {
            wanted.forEach(function(id) { jsLevelCache[id] = id === 'global' ? 'helsinki_es5' : ''; });
            rows.forEach(function(r) { jsLevelCache[r.sys_id] = r.sys_id === 'global' ? (r.js_level === 'es_latest' ? 'helsinki_es5' : r.js_level || 'helsinki_es5') : r.js_level || ''; });
        }).catch(function() { /* not kept, so the next check asks again; unknown until then */ }) : Promise.resolve();
        return job.then(function() {
            var levels = {};
            scopeIds.forEach(function(id) { if (id) levels[id] = jsLevelCache[id] !== undefined ? jsLevelCache[id] : id === 'global' ? 'helsinki_es5' : ''; });
            return levels;
        });
    }

    /** Each script's ES12 switch: { sys_id: true|false } for the records that have one. */
    function esLatestSwitches(table, ids) {
        var chunks = [];
        for (var i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
        return Promise.all(chunks.map(function(chunk) {
            return readTable('sys_es_latest_script', 'table=' + table + '^idIN' + chunk.join(','), 'id,use_es_latest', chunk.length).catch(function() { return []; });
        })).then(function(parts) {
            var map = {};
            parts.forEach(function(rows) { rows.forEach(function(r) { map[r.id] = r.use_es_latest === 'true'; }); });
            return map;
        });
    }

    /** For rows of a script table (sys_id, sys_scope): { sys_id: { jsLevel, esLatest } }. */
    function scriptModes(table, rows) {
        var ids = rows.map(function(r) { return r.sys_id; }).filter(function(id) { return SYS_ID.test(id); });
        return Promise.all([scopeJsLevels(rows.map(function(r) { return r.sys_scope || 'global'; })), ids.length ? esLatestSwitches(table, ids) : Promise.resolve({})]).then(function(parts) {
            var modes = {};
            rows.forEach(function(r) { modes[r.sys_id] = { jsLevel: parts[0][r.sys_scope || 'global'] || '', esLatest: parts[1][r.sys_id] }; });
            return modes;
        });
    }

    function versionLabel(ecma) {
        return ecma ? ECMA_VERSIONS[ecma].label : 'the browser\'s JavaScript';
    }

    /* ---------- Rules tab ---------- */

    var CATEGORY_LABEL = { servicenow: 'ServiceNow', javascript: 'JavaScript', style: 'Readability' };
    var KIND_LABEL = { server: 'server', client: 'client scripts', browser: 'UI scripts and widgets', mixed: 'UI actions with client code' };

    function renderRulesTab(panel) {
        var output = h('div', { 'data-iau-d-results': '' });
        panel.appendChild(statusLine('Reading the settings…'));
        panel.appendChild(output);
        loadLintConfig(true).then(function(loaded) {
            // Saving on top of settings that were not read would replace them.
            if (loaded.problem) throw new Error(loaded.problem);
            drawRules(panel, output, loaded);
        }).catch(function(error) { setStatus(panel, 'Could not read the settings: ' + error.message, true); });
    }

    function drawRules(panel, output, loaded) {
        output.textContent = '';
        var team = loaded.team;
        var draft = mergeLintConfig(loaded.own, null);
        var tryArea = rulesTryArea(function() { return mergeLintConfig(team, draft); });
        setStatus(panel, 'The code checks of the Code tab, the Best practices tab and the Check code button on script forms use these settings. Yours apply on top of the team\'s.');

        function select(id, rule) {
            var builtIn = rule.off ? 'off' : rule.severity;
            var teamLevel = team.rules[id];
            var s = h('select', { 'aria-label': 'Level of ' + rule.title, 'data-iau-d-rule': id },
                h('option', { value: '' }, 'Default (' + SEVERITY_LABEL[teamLevel || builtIn] + (teamLevel ? ', team' : '') + ')'),
                LEVEL_CHOICES.map(function(l) { return h('option', { value: l }, SEVERITY_LABEL[l]); }));
            s.value = draft.rules[id] || '';
            s.addEventListener('change', function() {
                if (s.value) {
                    draft.rules[id] = s.value;
                } else {
                    delete draft.rules[id];
                }
                dirty();
            });
            return s;
        }
        function styleField(key, label, control) {
            var value = draft.style[key] !== undefined ? draft.style[key] : team.style[key] !== undefined ? team.style[key] : STYLE_DEFAULTS[key];
            control.value = String(value);
            control.setAttribute('data-iau-d-style', key);
            control.addEventListener('change', function() {
                var v = control.type === 'number' ? Number(control.value) : control.value;
                if (String(v) === String(team.style[key] !== undefined ? team.style[key] : STYLE_DEFAULTS[key])) {
                    delete draft.style[key];
                } else {
                    draft.style[key] = v;
                }
                dirty();
            });
            return h('label', { class: 'iau-d-field' }, h('span', {}, label), control);
        }
        var note = h('span', { class: 'iau-d-meta', 'data-iau-d-rules-note': '' }, '');
        function dirty() { note.textContent = 'Not saved yet.'; tryArea.preview(); }
        output.appendChild(rulesActions(panel, output, { loaded: loaded, draft: draft }, note));

        // Readability options.
        output.appendChild(h('h2', { class: 'iau-d-section' }, 'Formatting'));
        output.appendChild(h('div', { class: 'iau-d-form' },
            styleField('indent', 'Indentation', h('select', {}, h('option', { value: 'auto' }, 'Like most lines of each script'), h('option', { value: 'tabs' }, 'Tabs'), h('option', { value: 'spaces' }, 'Spaces'))),
            styleField('indentSize', 'Spaces per level', h('input', { type: 'number', min: '1', max: '8' })),
            styleField('maxLen', 'Longest line (0: no limit)', h('input', { type: 'number', min: '0', max: '400' })),
            styleField('maxDepth', 'Deepest nesting (0: no limit)', h('input', { type: 'number', min: '0', max: '20' })),
            styleField('maxFunctionLines', 'Longest function, in lines (0: no limit)', h('input', { type: 'number', min: '0', max: '1000' })),
            styleField('maxEmptyLines', 'Empty lines in a row', h('input', { type: 'number', min: '0', max: '10' })),
            styleField('quotes', 'Quotes (rule "Quotes")', h('select', {}, h('option', { value: 'any' }, 'Any'), h('option', { value: 'single' }, 'Single \''), h('option', { value: 'double' }, 'Double "')))));

        // The rules, by category.
        var byCategory = {};
        allRules().forEach(function(r) { (byCategory[r.category] = byCategory[r.category] || []).push(r); });
        ['servicenow', 'javascript', 'style'].forEach(function(category) {
            output.appendChild(h('h2', { class: 'iau-d-section', 'data-iau-d-rule-category': category }, CATEGORY_LABEL[category] + ' (' + byCategory[category].length + ')'));
            output.appendChild(ruleTable(byCategory[category], select));
        });

        // Try the settings on some code.
        output.appendChild(h('h2', { class: 'iau-d-section' }, 'Try the rules'));
        output.appendChild(tryArea.node);
        tryArea.preview();
    }

    /**
     * Save for me, Save as the team default, Use the team default and Copy as JSON.
     * @param {{ loaded: object, draft: object }} state the settings read and the ones being edited
     */
    function rulesActions(panel, output, state, note) {
        var saveOwn = h('button', { class: 'iau-d-btn primary', type: 'button', 'data-iau-d-rules-save': '' }, 'Save for me');
        var saveTeam = h('button', { class: 'iau-d-btn', type: 'button', 'data-iau-d-rules-team': '' }, 'Save as the team default');
        var reset = h('button', { class: 'iau-d-btn', type: 'button', 'data-iau-d-rules-reset': '' }, 'Use the team default');
        var copy = h('button', { class: 'iau-d-btn', type: 'button' }, 'Copy as JSON');
        saveOwn.addEventListener('click', function() {
            saveOwn.disabled = true;
            saveOwnLintConfig(state.draft, state.loaded.ownId).then(function() { return loadLintConfig(true); }).then(function(l) { state.loaded = l; note.textContent = 'Saved for you.'; })
                .catch(function(e) { note.textContent = 'Could not save: ' + e.message; }).then(function() { saveOwn.disabled = false; });
        });
        saveTeam.addEventListener('click', function() {
            var merged = mergeLintConfig(state.loaded.team, state.draft);
            if (!window.confirm('Save these settings as the default for everyone (system property ' + LINT_PROPERTY + ')? Each user can still change them for themselves.')) return;
            saveTeam.disabled = true;
            saveTeamLintConfig(merged).then(function() { return saveOwnLintConfig({}, state.loaded.ownId); }).then(function() { return loadLintConfig(true); })
                .then(function(l) { state.loaded = l; drawRules(panel, output, l); })
                .catch(function(e) { note.textContent = 'Could not save the team default (admins only): ' + e.message; saveTeam.disabled = false; });
        });
        reset.addEventListener('click', function() {
            saveOwnLintConfig({}, state.loaded.ownId).then(function() { return loadLintConfig(true); }).then(function(l) { drawRules(panel, output, l); })
                .catch(function(e) { note.textContent = 'Could not reset: ' + e.message; });
        });
        copy.addEventListener('click', function() {
            var text = JSON.stringify(mergeLintConfig(state.loaded.team, state.draft), null, 2);
            (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'))).then(function() { note.textContent = 'Copied: paste it in the property ' + LINT_PROPERTY + ' of another instance.'; }, function() { window.prompt('Settings as JSON', text); });
        });
        return h('div', { class: 'iau-d-bar' }, saveOwn, saveTeam, reset, copy, note);
    }

    /** One category's rules: title, why, the level to choose, where it applies and its references. */
    function ruleTable(rules, select) {
        return h('table', { class: 'iau-d-table' },
            h('tr', {}, h('th', {}, 'Rule'), h('th', { style: 'width:170px' }, 'Level'), h('th', {}, 'Applies to'), h('th', {}, 'References')),
            rules.map(function(r) {
                var rule = r.rule;
                var applies = rule.kinds ? rule.kinds.map(function(k) { return KIND_LABEL[k]; }).join(', ') : 'all scripts';
                if (rule.es) applies += ' · ' + ECMA_VERSIONS[rule.es].label + ' scripts';
                if (rule.fixable) applies += ' · can be fixed in the editor';
                return h('tr', { 'data-iau-d-rule-row': r.id },
                    h('td', {}, h('strong', {}, rule.title), h('div', { class: 'iau-d-meta' }, r.id + ' · ' + rule.why), h('div', { class: 'iau-d-meta' }, 'Instead: ' + rule.fix)),
                    h('td', {}, select(r.id, rule)),
                    h('td', { class: 'iau-d-meta' }, applies),
                    h('td', {}, ruleRefs(r.id, rule.es || 2021).map(function(ref, i) { return [i ? h('br') : '', link(ref.title, ref.url)]; })));
            }));
    }

    /**
     * A sample script checked with the settings being edited, as they change.
     * @param {function(): object} settings the settings to check with (the team's and the draft)
     * @returns {{ node: Element, preview: function }}
     */
    function rulesTryArea(settings) {
        var sample = h('textarea', { class: 'iau-d-code', rows: '8', spellcheck: 'false', 'aria-label': 'Code to try the rules on', 'data-iau-d-try': '' },
            'var gr = new GlideRecord(\'incident\');\ngr.addQuery(\'active\', true);\ngr.query();\nwhile (gr.next()) {\n    if (gr.priority == 1) count = count + 1   \n}\n');
        var kind = h('select', { 'aria-label': 'Where the code runs' }, h('option', { value: 'server:5' }, 'Server, ES5'), h('option', { value: 'server:2021' }, 'Server, ECMAScript 2021 (ES12)'), h('option', { value: 'client:' }, 'Client script'));
        var results = h('div', { 'data-iau-d-try-results': '' });
        function preview() {
            var parts = kind.value.split(':');
            var lint = lintScript(sample.value, { kind: parts[0], ecma: parts[1] ? Number(parts[1]) : null, table: parts[0] === 'client' ? 'sys_script_client' : 'sys_script_include', config: settings() });
            results.textContent = '';
            if (!lint.findings.length) results.appendChild(h('div', { class: 'iau-d-empty' }, 'No findings.'));
            lint.findings.forEach(function(f) {
                results.appendChild(h('div', { class: 'iau-d-try-row' }, h('span', { class: 'iau-d-pill ' + f.severity }, SEVERITY_LABEL[f.severity]), ' line ' + f.line + ' · ' + f.title + (f.detail ? ' · ' + f.detail : '') + (f.edits ? ' · can be fixed' : '')));
            });
        }
        sample.addEventListener('input', preview);
        kind.addEventListener('change', preview);
        return { node: h('div', {}, h('div', { class: 'iau-d-bar' }, kind), sample, results), preview: preview };
    }


    function findingCard(f, table, sysId) {
        return h('div', { class: 'iau-d-card ' + f.severity, 'data-iau-d-finding': f.rule },
            h('div', { class: 'iau-d-head' },
                h('span', { class: 'iau-d-pill ' + f.severity }, f.severity === 'info' ? 'Suggestion' : f.severity === 'error' ? 'Error' : 'Warning'),
                h('h3', {}, f.title),
                h('span', { class: 'iau-d-meta' }, 'line ' + f.line)),
            f.detail ? h('div', { class: 'iau-d-meta' }, f.detail) : null,
            h('div', {}, f.why),
            h('h4', {}, 'Instead'), h('div', {}, f.fix),
            learnMore(f.refs),
            table ? h('div', { class: 'iau-d-links' }, link('Open the record', recordLink(table, sysId))) : null);
    }

    function codeListing(code, findings) {
        var hits = {};
        findings.forEach(function(f) { if (!hits[f.line] || f.severity === 'error') hits[f.line] = f.severity; });
        return h('div', { class: 'iau-d-listing', 'data-iau-d-listing': '' }, String(code).split('\n').map(function(text, i) {
            var severity = hits[i + 1];
            return h('div', { class: severity ? 'hit ' + severity : '', title: severity ? findings.filter(function(f) { return f.line === i + 1; }).map(function(f) { return f.title; }).join('\n') : null },
                h('span', { class: 'n' }, String(i + 1)), text || ' ');
        }));
    }

    /** The current application scope of the user (preference apps.current_app). */
    function currentScope() {
        var userId;
        try { userId = (window.g_user && window.g_user.userID) || (window.NOW && window.NOW.user && window.NOW.user.userID) || ''; } catch (e) { userId = ''; }
        var query = 'name=apps.current_app' + (userId ? '^user=' + userId : '^user=javascript:gs.getUserID()');
        return readTable('sys_user_preference', query, 'value', 1).then(function(rows) { return (rows[0] && rows[0].value) || 'global'; });
    }

    function resolveScope(text) {
        var value = String(text || '').trim();
        if (!value) return currentScope().then(function(id) { return resolveScope(id === 'global' ? 'global' : id); });
        var query = SYS_ID.test(value) ? 'sys_id=' + value : value === 'global' ? 'scope=global' : 'scope=' + value + '^ORname=' + value;
        return readTable('sys_scope', query, 'sys_id,scope,name', 1).then(function(rows) {
            if (!rows.length) throw new Error('No application "' + value + '".');
            return rows[0];
        });
    }

    var LINT_LIMIT_PER_TABLE = 400;

    /** Said with every result that is not the whole one, or ''. */
    function couldNotRead(names) { return names.length ? ' Could not read: ' + names.join(', ') + '.' : ''; }

    /** Lints every script of an application, table by table. */
    function lintScope(panel, output, scopeText, days, button) {
        output.textContent = '';
        button.disabled = true;
        setStatus(panel, 'Finding the application…');
        resolveScope(scopeText).then(function(scope) {
            var isGlobal = scope.scope === 'global';
            if (isGlobal && !days) days = 30;
            var dayFilter = days ? '^sys_updated_on>=javascript:gs.daysAgoStart(' + days + ')' : '';
            setStatus(panel, 'Reading the scripts of ' + scope.name + ' (' + scope.scope + ')' + (days ? ', changed in the last ' + days + ' days' : '') + '…');
            var tables = Object.keys(SCRIPT_TABLES);
            return Promise.all(tables.map(function(table) {
                var spec = SCRIPT_TABLES[table];
                var fields = ['sys_id', spec.name, 'sys_scope', 'sys_updated_on', 'sys_updated_by'].concat(spec.fields.map(function(f) { return f.field; })).concat(spec.extra ? spec.extra.split(',') : []);
                var active = /^(sys_script|sys_script_include|sys_script_client|sys_ui_action|sys_ui_policy|sys_ui_script|sysauto_script|sys_ws_operation|sysevent_script_action|sys_transform_script|sys_processor|sys_security_acl)$/.test(table) ? '^active=true' : '';
                return readTable(table, 'sys_scope=' + scope.sys_id + active + dayFilter + '^ORDERBYDESCsys_updated_on', fields.join(','), LINT_LIMIT_PER_TABLE)
                    .then(function(rows) { return { table: table, rows: rows }; })
                    .catch(function() { return { table: table, rows: [], unreadable: true }; });
            })).then(function(byTable) {
                return Promise.all([Promise.all(byTable.map(function(t) { return scriptModes(t.table, t.rows); })), loadLintConfig()]).then(function(extra) { return { byTable: byTable, modes: extra[0], config: extra[1].effective }; });
            }).then(function(read) {
                var byTable = read.byTable;
                var results = [];
                var scripts = 0;
                var capped = [];
                var libraries = [];
                byTable.forEach(function(t, ti) {
                    var spec = SCRIPT_TABLES[t.table];
                    if (t.rows.length >= LINT_LIMIT_PER_TABLE) capped.push(spec.label);
                    t.rows.forEach(function(row) {
                        var mode = read.modes[ti][row.sys_id] || {};
                        spec.fields.forEach(function(f) {
                            var code = row[f.field];
                            if (!code || !String(code).trim()) return;
                            var reason = leftOutReason(t.table, code);
                            if (reason) {
                                libraries.push(spec.label + ' "' + (row[spec.name] || row.sys_id) + '" (' + reason + ')');
                                return;
                            }
                            scripts++;
                            var kind = scriptKind(t.table, f, row.client);
                            var lint = lintScript(code, { kind: kind, table: t.table, when: row.when, type: row.type, scoped: !isGlobal, ecma: ecmaOf(kind, mode.jsLevel, mode.esLatest), config: read.config });
                            results.push({ table: t.table, label: spec.label, sys_id: row.sys_id, name: row[spec.name] || row.sys_id, field: f.field, code: code, lint: lint, updated: row.sys_updated_on, by: row.sys_updated_by });
                        });
                    });
                });
                return checkReferences(results).then(function() {
                    drawScopeResults(panel, output, scope, results, scripts, { capped: capped, unreadable: byTable.filter(function(t) { return t.unreadable; }).map(function(t) { return SCRIPT_TABLES[t.table].label; }) }, isGlobal, days, libraries);
                });
            });
        }).catch(function(error) {
            setStatus(panel, 'Could not check the application: ' + error.message, true);
        }).then(function() { button.disabled = false; });
    }

    /** @param {{ capped: string[], unreadable: string[] }} missing What was read in part, and not at all. */
    function drawScopeResults(panel, output, scope, results, scripts, missing, isGlobal, days, libraries) {
        var withFindings = results.filter(function(r) { return r.lint.findings.length; });
        var counts = { error: 0, warning: 0, info: 0 };
        var byRule = {};
        // Per rule: its level as configured (the most severe seen) and the version of a script it is in.
        var ruleLevel = {};
        var ruleEcma = {};
        withFindings.forEach(function(r) {
            r.lint.findings.forEach(function(f) {
                counts[f.severity]++;
                byRule[f.rule] = (byRule[f.rule] || 0) + 1;
                if (!ruleLevel[f.rule] || SEVERITY_ORDER[f.severity] < SEVERITY_ORDER[ruleLevel[f.rule]]) ruleLevel[f.rule] = f.severity;
                if (!ruleEcma[f.rule]) ruleEcma[f.rule] = r.lint.ecma;
            });
        });
        setStatus(panel, scope.name + ' (' + scope.scope + '): ' + scripts + ' script' + (scripts === 1 ? '' : 's') + ' checked'
            + (days ? ', changed in the last ' + days + ' days' + (isGlobal ? ' (global: a period is always used)' : '') : '')
            + (missing.capped.length ? '; only the newest ' + LINT_LIMIT_PER_TABLE + ' of: ' + missing.capped.join(', ') : '')
            + (libraries.length ? '. Left out: ' + libraries.slice(0, 5).join(', ') + (libraries.length > 5 ? '…' : '') : '') + '.' + couldNotRead(missing.unreadable), missing.unreadable.length > 0);
        output.appendChild(h('div', { class: 'iau-d-chips' },
            h('span', { class: 'iau-d-chip' }, 'Errors: ' + counts.error),
            h('span', { class: 'iau-d-chip' }, 'Warnings: ' + counts.warning),
            h('span', { class: 'iau-d-chip' }, 'Suggestions: ' + counts.info)));
        if (!withFindings.length) {
            output.appendChild(h('div', { class: 'iau-d-empty', 'data-iau-d-empty': '' }, missing.unreadable.length ? 'Not complete: ' + (scripts ? 'no findings in what could be read.' : 'no scripts in what could be read.') : scripts ? 'No findings.' : 'No scripts found.'));
            return;
        }
        var rules = Object.keys(byRule).sort(function(a, b) { return SEVERITY_ORDER[ruleLevel[a]] - SEVERITY_ORDER[ruleLevel[b]] || byRule[b] - byRule[a]; });
        output.appendChild(h('table', { class: 'iau-d-table', 'data-iau-d-summary': '' },
            h('tr', {}, h('th', {}, 'Finding'), h('th', {}, 'Count'), h('th', {}, 'Instead')),
            rules.map(function(id) {
                var rule = ruleOf(id);
                return h('tr', { 'data-iau-d-summary-rule': id },
                    h('td', {}, h('span', { class: 'iau-d-pill ' + ruleLevel[id] }, SEVERITY_LABEL[ruleLevel[id]]), ' ', rule.title),
                    h('td', {}, String(byRule[id])),
                    h('td', {}, rule.fix, learnMore(ruleRefs(id, ruleEcma[id]))));
            })));
        withFindings.sort(function(a, b) {
            var sa = Math.min.apply(null, a.lint.findings.map(function(f) { return SEVERITY_ORDER[f.severity]; }));
            var sb = Math.min.apply(null, b.lint.findings.map(function(f) { return SEVERITY_ORDER[f.severity]; }));
            return sa - sb || b.lint.findings.length - a.lint.findings.length;
        });
        output.appendChild(h('h2', { class: 'iau-d-section' }, 'Scripts with findings (' + withFindings.length + ')'));
        withFindings.forEach(function(r) {
            var worst = r.lint.findings.reduce(function(w, f) { return SEVERITY_ORDER[f.severity] < SEVERITY_ORDER[w] ? f.severity : w; }, 'info');
            var lines = String(r.code).split('\n');
            output.appendChild(h('div', { class: 'iau-d-card ' + worst, 'data-iau-d-script': r.table + ':' + r.sys_id },
                h('div', { class: 'iau-d-head' },
                    h('span', { class: 'iau-d-pill ' + worst }, worst === 'info' ? 'Suggestion' : worst === 'error' ? 'Error' : 'Warning'),
                    h('h3', {}, r.label + ' "' + r.name + '"' + (r.field !== 'script' ? ' · ' + r.field : '')),
                    h('span', { class: 'iau-d-meta' }, r.lint.findings.length + ' finding' + (r.lint.findings.length === 1 ? '' : 's'))),
                h('div', { class: 'iau-d-meta' }, 'Updated ' + r.updated + (r.by ? ' by ' + r.by : '')),
                h('table', { class: 'iau-d-table' }, r.lint.findings.map(function(f) {
                    return h('tr', {},
                        h('td', { style: 'width:70px' }, 'line ' + f.line),
                        h('td', {}, h('strong', {}, f.title), f.detail ? ' · ' + f.detail : '', h('div', { class: 'iau-d-meta' }, (lines[f.line - 1] || '').trim().slice(0, 160))));
                })),
                h('div', { class: 'iau-d-links' },
                    link('Open', recordLink(r.table, r.sys_id)),
                    link('Details with the code', PAGE_PATH + '?tab=code&table=' + r.table + '&sys_id=' + r.sys_id))));
        });
    }

    /* ---------- Best practices tab ---------- */

    // BEGIN SECURITY_SETTINGS (generated by tools/sync-servicenow-docs.js)
    // [property, recommended, value when not set, risk, docs page, title] from ServiceNow/ServiceNowDocs (brazil)
    var SECURITY_SETTINGS = [
        ["glide.knowman.block_access_with_no_user_criteria","true","false","critical","platform-security/instance-security-hardening-settings/sc-restrict-knowledge-bases-access","Restrict knowledge bases access"],
        ["glide.script.use.sandbox","true","","critical","platform-security/instance-security-hardening-settings/sc-client-generated-scripts-sandbox","Enable script sandbox"],
        ["glide.ui.jelly.js_interpolation.protect","true","","critical","platform-security/instance-security-hardening-settings/sc-enable-jelly-js-interpolation-protection","Enable Jelly JS interpolation protection"],
        ["glide.ui.jelly.js_interpolation.protect_nested_expressions","true","false","critical","platform-security/instance-security-hardening-settings/sc-enable-jelly-js-interpolation-protection-for-nested-expressions","Enable Jelly JS interpolation protection for nested expressions"],
        ["com.glide.communications.httpclient.disable_crl_check","false","false","high","platform-security/instance-security-hardening-settings/sc-enable-crl-based-checking-for-outbound-http-requests","Enable CRL-based certificate revocation checking for outbound HTTP requests"],
        ["com.glide.communications.httpclient.verify_hostname","true","false","high","platform-security/instance-security-hardening-settings/sc-verify-certificate-chain-and-hostname","Verify certificate chain and hostname"],
        ["com.glide.cs.html.sanitizer.enabled","true","true","high","platform-security/instance-security-hardening-settings/sc-enable-html-sanitizer","Enable HTML sanitizer within Virtual Agent"],
        ["com.glide.csp.self_script_src_svg","true","false","high","platform-security/instance-security-hardening-settings/sc-set-safe-content-security-policy-for-svg-files","Set safe content security policy for SVG files"],
        ["com.glide.snap.enable_scan","true","true","high","platform-security/instance-security-hardening-settings/sc-enable-antivirus-scan","Enable antivirus scan"],
        ["glide.authenticate.api.user.reset_password.mandatory","true","false","high","platform-security/instance-security-hardening-settings/sc-enforce-password-reset-on-api-requests","Enforce password reset on API requests"],
        ["glide.authenticate.basic_auth.allow_snc_external","false","true","high","platform-security/instance-security-hardening-settings/sc-restrict-basic-authentication","Restrict basic authentication external role exemption"],
        ["glide.authenticate.basic_auth.restriction.active","true","false","high","platform-security/instance-security-hardening-settings/sc-enable-basic-auth-restriction","Enable basic authentication restriction"],
        ["glide.authenticate.only.allow.active.user.login","true","","high","platform-security/instance-security-hardening-settings/sc-prevent-inactive-users-from-logging-in","Prevent inactive users from logging in"],
        ["glide.basicauth.required.api","true","false","high","platform-security/instance-security-hardening-settings/sc-api-request-authorization","Require authorization for API requests"],
        ["glide.basicauth.required.csv","true","false","high","platform-security/instance-security-hardening-settings/sc-require-authorization-for-csv-requests","Require authorization for csv requests"],
        ["glide.basicauth.required.databrokerrestapiprocessor","true","false","high","platform-security/instance-security-hardening-settings/sc-data-broker-rest-api-authorization","Require authorization for data broker rest API"],
        ["glide.basicauth.required.evtmgmthttpprocessor","true","","high","platform-security/instance-security-hardening-settings/sc-require-authentication-on-event-management-http-processor","Require Authentication on Event Management HTTP Processor"],
        ["glide.basicauth.required.jsonv2","true","false","high","platform-security/instance-security-hardening-settings/sc-jsonv2-request-authorization","Require authorization for JSONv2 request"],
        ["glide.basicauth.required.rss","true","false","high","platform-security/instance-security-hardening-settings/sc-rss-request-authorization","Require authorization for RSS requests"],
        ["glide.basicauth.required.scriptedprocessor","true","false","high","platform-security/instance-security-hardening-settings/sc-script-request-authorization","Require authorization for script requests"],
        ["glide.basicauth.required.unl","true","false","high","platform-security/instance-security-hardening-settings/sc-require-authorization-for-unload-requests","Require authorization for unload requests"],
        ["glide.basicauth.required.xml","true","false","high","platform-security/instance-security-hardening-settings/sc-xml-request-authorization","Require authorization for XML requests"],
        ["glide.basicauth.required.xmloutputprocessor","true","false","high","platform-security/instance-security-hardening-settings/sc-xml-output-authorization","Require authorization for XML output requests"],
        ["glide.cookies.http_only","true","true","high","platform-security/instance-security-hardening-settings/sc-http-only-cookie-flag","Enable HTTP Only Cookie Flag"],
        ["glide.db.allow_unsafe_dbi_execute_sql","false","","high","platform-security/instance-security-hardening-settings/sc-operation-level-access-control-requirements","Disable raw database query execution"],
        ["glide.enable.password_policy","true","false","high","platform-security/instance-security-hardening-settings/sc-enable-password-reset-policy-checks","Enable password reset policy checks"],
        ["glide.html.escape_script","true","","high","platform-security/instance-security-hardening-settings/sc-escape-javascript","Escape JavaScript"],
        ["glide.html.sanitize_all_fields","true","","high","platform-security/instance-security-hardening-settings/sc-html-sanitizer","Enable HTML Sanitizer"],
        ["glide.jquery.legacy","false","true","high","platform-security/instance-security-hardening-settings/sc-legacy-jquery-behavior","Disable legacy JQuery behavior"],
        ["glide.ldap.use.ssl","true","","high","platform-security/instance-security-hardening-settings/sc-enable-ssl-in-ldap-authentication","Enable SSL in LDAP authentication"],
        ["glide.pop3.process_locked_out","false","false","high","platform-security/instance-security-hardening-settings/sc-disable-inbound-emails-locked-out-users","Disable inbound emails for locked out users"],
        ["glide.report.report_view.check_published","true","true","high","platform-security/instance-security-hardening-settings/sc-enable-report-view-acls","Enable report view ACLs"],
        ["glide.sandbox.fields.check_acl","true","","high","platform-security/instance-security-hardening-settings/sc-enforce-field-level-acls-in-gliderecordsandbox","Enforce field level ACLs in GlideRecordSandbox"],
        ["glide.sandbox.usersession.allow_unsanitized_messages","false","true","high","platform-security/instance-security-hardening-settings/sc-access-glidesystemusersession-scriptable-api","Restrict access to GlideSystemUserSession scriptable API"],
        ["glide.script.allow.ajaxevaluate","false","false","high","platform-security/instance-security-hardening-settings/sc-disable-ajaxevaluate","Disable AJAXEvaluate"],
        ["glide.script.ccsi.ispublic","false","false","high","platform-security/instance-security-hardening-settings/sc-privacy-on-client-callable-script-includes","Require authentication by default for client-callable script includes"],
        ["glide.script.secure.ajaxgliderecord","true","true","high","platform-security/instance-security-hardening-settings/sc-enabling-ajaxgliderecord-acl-checking","Require AJAXGlideRecord ACL checking"],
        ["glide.security.allow_unauth_roleless_acl","false","false","high","platform-security/instance-security-hardening-settings/sc-prevent-unauthenticated-roleless-acl-in-scripted-acls","Prevent unauthenticated roleless ACL in scripted ACLs"],
        ["glide.security.header.auto_set_x_content_type_options","true","","high","platform-security/instance-security-hardening-settings/sc-auto-set-content-type-options","Auto set content type options"],
        ["glide.security.strict.updates","true","false","high","platform-security/instance-security-hardening-settings/sc-double-check-inbound-transactions","Double check inbound transactions"],
        ["glide.security.use_csrf_token","true","false","high","platform-security/instance-security-hardening-settings/sc-anti-csrf-token","Enable anti-CSRF token"],
        ["glide.soap.require_content_type_xml","true","false","high","platform-security/instance-security-hardening-settings/sc-soap-content-type-checking","Validate SOAP content type"],
        ["glide.ui.escape_all_script","true","","high","platform-security/instance-security-hardening-settings/sc-escape-jelly","Escape jelly script"],
        ["glide.ui.escape_html_list_field","true","","high","platform-security/instance-security-hardening-settings/sc-escape-html","Escape HTML in list views"],
        ["glide.ui.escape_text","true","false","high","platform-security/instance-security-hardening-settings/sc-escape-xml","Escape XML markup"],
        ["glide.ui.rotate_sessions","true","true","high","platform-security/instance-security-hardening-settings/sc-rotate-http-session-identifiers","Rotate HTTP session identifiers"],
        ["glide.ui.secure_cookies","true","true","high","platform-security/instance-security-hardening-settings/sc-secure-session-cookies","Enforce strict security of session cookies"],
        ["glide.ui.secure.cookies.use_kmf","true","","high","platform-security/instance-security-hardening-settings/sc-enable-usercookie-version-3-1","Enable UserCookie version 3.1"],
        ["glide.ui.security.codetag.allow_script","false","true","high","platform-security/instance-security-hardening-settings/sc-allow-javascript-tags-in-embedded-html","Disable JavaScript tags in embedded HTML"],
        ["glide.ui.url.external.content","false","false","high","platform-security/instance-security-hardening-settings/sc-disable-external-content-url","Disable external content URL"],
        ["angular.jsonp.inclusion_list.enabled","true","","medium","platform-security/instance-security-hardening-settings/sc-restrict-jsonp-requests-to-trusted-urls","Restrict JSONP requests to trusted URLs"],
        ["com.glide.acl_check_all_filter_on_new","true","false","medium","platform-security/instance-security-hardening-settings/sc-enforce-field-level-acls-on","Enforce field-level ACLs on records created from the filtered list view UI query string"],
        ["com.glide.communications.httpclient.ocsp_allow_network_error","false","true","medium","platform-security/instance-security-hardening-settings/sc-enforce-ocsp-check-on-network-error","Enforce OCSP check on network error"],
        ["com.glide.communications.httpclient.verify_revoked_certificate","true","","medium","platform-security/instance-security-hardening-settings/sc-verify-certificate-revocation","Verify certificate revocation"],
        ["com.glide.communications.trustmanager_trust_all","false","","medium","platform-security/instance-security-hardening-settings/sc-certificate-trust","Enforce certificate trust"],
        ["com.glide.hub.code_signing.full.validation.enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-enforce-signature-verification-for-flow-designer-artifacts","Enforce signature verification for Flow Designer artifacts"],
        ["com.glide.import_set_api.insert_multiple_optimize","false","false","medium","platform-security/instance-security-hardening-settings/sc-use-of-secure-insert-multiple-operation-within-import-set-api","Use of secure insert multiple operation within import set API"],
        ["com.glide.one_extend.include_default_roles_for_skill_acl","false","false","medium","platform-security/instance-security-hardening-settings/sc-disable-adding-default-roles-to-skill-acls","Disable adding default roles to skill ACLs"],
        ["com.glide.processors.aprocessor.donot_reuse_api_session","true","false","medium","platform-security/instance-security-hardening-settings/sc-prevent-reuse-of-rest-api-sessions-in-ui-web","Prevent Reuse of REST API Sessions in UI/Web"],
        ["com.glide.script.fencing.cross_scope_access.shared_table_support","true","","medium","platform-security/instance-security-hardening-settings/sc-enable-acls-for-encoded-query-in-simple-list-widget","Enable ACLs for Encoded Query in Simple List Widget"],
        ["com.glide.script.static_analysis.disabled","false","false","medium","platform-security/instance-security-hardening-settings/sc-enable-static-analysis","Enable static analysis"],
        ["com.glide.script.static_analysis.enable_sync","true","false","medium","platform-security/instance-security-hardening-settings/sc-enable-synchronous-mode-for-static-analysis","Enable synchronous mode for static analysis"],
        ["com.glide.script.static_analysis.only_check_unauthenticated_users","false","false","medium","platform-security/instance-security-hardening-settings/sc-apply-static-analysis-to-all-users","Apply static analysis to all users"],
        ["com.glide.security.protected_table.enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-enable-protected-tables-plugin","Enable protected tables plugin"],
        ["com.glide.security.query_acl.enabled.knowledge_quick_links","true","true","medium","platform-security/instance-security-hardening-settings/sc-enforce-query-acls-for-knowledge-quick-links","Enforce Query ACLs for Knowledge Quick Links"],
        ["com.glide.snap.infected_download_allowed","false","false","medium","platform-security/instance-security-hardening-settings/sc-disallow-infected-files-download","Disallow infected file download"],
        ["com.glide.sys.security.delegateddev.block_grant_roles","true","true","medium","platform-security/instance-security-hardening-settings/sc-block-access-for-delegated-developers","Block access for delegated developers"],
        ["com.snc.contextual_search.cxs_new_window.force_relative_link","true","false","medium","platform-security/instance-security-hardening-settings/sc-ensure-contextual-search-do-not-contain-an-unvalidated-redirect","Ensure Contextual Search Do Not Contain An Unvalidated Redirect"],
        ["com.snc.kmf.signature.validation.flag","true","","medium","platform-security/instance-security-hardening-settings/sc-enable-code-signing-for-application-configuration-data-and-scripts","Enable Code Signing for application configuration data and scripts"],
        ["csm_cmdb_model.customer_visible_flag","true","false","medium","platform-security/instance-security-hardening-settings/sc-restrict-permissions-cmdb-model","Restrict permissions for CMDB model"],
        ["glide.apply.password_policy.on_login","false","","medium","platform-security/instance-security-hardening-settings/sc-do-not-apply-password-policy-at-login","Do not apply password policy at login"],
        ["glide.attachment.enable_secure_filename_validation","true","false","medium","platform-security/instance-security-hardening-settings/sc-validate-mime-type-for-multi","Validate MIME type for multi-extension filenames and polyglot files"],
        ["glide.attachment.enforce_security_validation","true","true","medium","platform-security/instance-security-hardening-settings/sc-validate-file-mime-type-in-attachmentcreator","Validate file MIME type in AttachmentCreator web service"],
        ["glide.audit.track_impersonation","true","false","medium","platform-security/instance-security-hardening-settings/sc-track-impersonation-events","Track Impersonation Events"],
        ["glide.authenticate.multisso.debug","false","false","medium","platform-security/instance-security-hardening-settings/sc-disable-multisso-debugging","Disable Multi-SSO debugging"],
        ["glide.authenticate.oauth.post.token.expiration.cookie_auth.disabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-invalidate-session-after-oauth-token-expiration","Invalidate Session After OAuth Token Expiration"],
        ["glide.authenticate.session_access.log_audit_event","true","true","medium","platform-security/instance-security-hardening-settings/sc-log-session-audit-events","Log session audit events"],
        ["glide.authenticate.session_access.mobile.enabled","true","true","medium","platform-security/instance-security-hardening-settings/sc-enable-policy-based-session-access-for-mobile","Enable policy based session access for mobile"],
        ["glide.basicauth.required.importprocessor","true","false","medium","platform-security/instance-security-hardening-settings/sc-import-request-authorization","Require authorization for import requests"],
        ["glide.basicauth.required.schema","true","false","medium","platform-security/instance-security-hardening-settings/sc-schema-request-authorization","Require authorization for SCHEMA requests"],
        ["glide.basicauth.required.wsdl","true","false","medium","platform-security/instance-security-hardening-settings/sc-wsdl-request-authorization","Require authorization for WSDL request"],
        ["glide.basicauth.required.xsd","true","false","medium","platform-security/instance-security-hardening-settings/sc-xsd-request-authorization","Require Authorization for XSD Requests"],
        ["glide.cs.enable_validation_error_messages","false","false","medium","platform-security/instance-security-hardening-settings/sc-restrict-exposure-of-validation-error-details-to-end-users","Restrict exposure of validation error details to end users"],
        ["glide.db.clone.allow_clone_target","false","","medium","platform-security/instance-security-hardening-settings/sc-disallow-target-cloning","Disallow target cloning"],
        ["glide.email.email_with_no_target_visible_to_all","false","false","medium","platform-security/instance-security-hardening-settings/sc-restrict-access-to-emails-with-empty-target-table","Restrict access to emails with empty target table"],
        ["glide.embedded.session.trust.verification.enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-require-jwt-trust-verification-for-guest-embedded-sessions","Require JWT trust verification for guest embedded sessions"],
        ["glide.enforce_security_scope.sn_gsm","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-scope-security-for-public-sector-digital-services","Enforce scope security for public sector digital services"],
        ["glide.enforce_security_scope.sn_gsm_info_req","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-scoped-acl-access-for-information-request-playbooks","Enforce scoped ACL access for information request playbooks"],
        ["glide.enforce_security_scope.sn_hr_core","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-acl-on-hr-core-data","Enforce ACL on HR Core Data"],
        ["glide.enforce_security_scope.sn_hr_le","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-acl-on-hr-lifecycle-events-data","Enforce ACL on HR lifecycle events data"],
        ["glide.enforce_security_scope.sn_hr_va","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-acl-on-hr-virtual-agent-data","Enforce ACL on HR Virtual Agent Data"],
        ["glide.enforce_security_scope.sn_svc_appl_info","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-security-scope-for-service-application-information","Enforce Security Scope for Service Application Information"],
        ["glide.export.query.enforce_field_acl","true","false","medium","platform-security/instance-security-hardening-settings/sc-enforce-field-acls-for-inbound-query-requests","Enforce field ACLs for inbound query requests"],
        ["glide.http.headers_config.enabled","true","true","medium","platform-security/instance-security-hardening-settings/sc-enable-http-response-headers-configuration","Enable HTTP response headers configuration"],
        ["glide.image_provider.security_enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-restrict-unauthenticated-access-attachments","Restrict unauthenticated access to attachments"],
        ["glide.installation.production","true","true","medium","platform-security/instance-security-hardening-settings/sc-production-instance-behavior","Enforce production instance behavior"],
        ["glide.kmf.encrypter.enabled","true","","medium","platform-security/instance-security-hardening-settings/sc-enable-glide-kmf-encrypter","Enable glide KMF encrypter"],
        ["glide.oauth.allow.parameters.in.post.body.only","true","false","medium","platform-security/instance-security-hardening-settings/sc-restrict-oauth-parameters-to-post-body","Restrict oauth parameters to POST body"],
        ["glide.oauth.enforce_restricted_binding_for_ui","true","false","medium","platform-security/instance-security-hardening-settings/sc-restricted-binding-functionality-in-case-bearer-authorization","Restricted Binding functionality in Case Bearer authorization"],
        ["glide.oauth.state.parameter.required","true","false","medium","platform-security/instance-security-hardening-settings/sc-enforce-oauth-state-parameter-validation","Enforce oauth state parameter validation"],
        ["glide.one_extend.mosaic.sync.disable_data_separation_enforcement","false","false","medium","platform-security/instance-security-hardening-settings/sc-prevent-disabling-of-data-separation-enforcement","Prevent disabling of data separation enforcement"],
        ["glide.outbound_http.security.log.allow.all.fields","false","","medium","platform-security/instance-security-hardening-settings/sc-log-all-outbound-http-request-fields","Log all outbound http request fields"],
        ["glide.outbound.sslv3.disabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-disabling-sslv2-sslv3","Disable outbound SSLv2/SSLv3 connections"],
        ["glide.pop3readerjob.create_caller","false","false","medium","platform-security/instance-security-hardening-settings/sc-restrict-emails-by-domain","Disable creating users from incoming emails"],
        ["glide.processors.check_access_before_process","true","true","medium","platform-security/instance-security-hardening-settings/sc-ensure-dashboards-creation-deletion-requires-access-check","Ensure dashboards creation/deletion requires access check"],
        ["glide.record.legacy_cross_scope_access_policy_in_script","false","true","medium","platform-security/instance-security-hardening-settings/sc-enable-gliderecord-scope-fencing-legacy-behavior","Disable GlideRecord scope fencing legacy behavior"],
        ["glide.report.published_reports.enabled","false","true","medium","platform-security/instance-security-hardening-settings/sc-disable-unauthenticated-published-reports","Disable unauthenticated published reports"],
        ["glide.rest.policy.normalize_apply_all_fields","true","false","medium","platform-security/instance-security-hardening-settings/sc-normalise-rest-api-access-policy-key-generation","Normalise REST API access policy key generation"],
        ["glide.sc.request.add_item_write_access","true","false","medium","platform-security/instance-security-hardening-settings/sc-require-write-access-to-access-service-catalog-add-item-page","Require write access to access service catalog add item page"],
        ["glide.script.dot_walk.add_attribute_on_table_create","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-scope-access-controls-on-new-tables","Enforce Scope Access Controls on New Tables"],
        ["glide.script.dot_walk.enforce_cross_scope_access_all_tables","true","false","medium","platform-security/instance-security-hardening-settings/sc-enforce-cross-scope-table-access-when-performing-dot-walk","Enforce cross-scope table access when performing dot-walk"],
        ["glide.script.dot_walk.log_and_allow_violations","false","false","medium","platform-security/instance-security-hardening-settings/sc-disable-log-and-allow-cross-scope-dot-walk-access","Disable log-and-allow mode for cross-scope dot-walk access"],
        ["glide.secure_cookie.debug","false","false","medium","platform-security/instance-security-hardening-settings/sc-disable-secure-cookie-debugging","Disable secure cookie debugging"],
        ["glide.security.3des.static_keys_usable","false","true","medium","platform-security/instance-security-hardening-settings/sc-prevent-usage-of-3des-keys","Prevent usage of 3DES keys"],
        ["glide.security.acl_with_invalid_roles_strict_deny","true","false","medium","platform-security/instance-security-hardening-settings/sc-enforce-deny-acls-referencing-deleted-roles","Enforce strict deny for ACLs referencing only deleted or non-existent roles"],
        ["glide.security.csrf_previous.allow","false","true","medium","platform-security/instance-security-hardening-settings/sc-block-expired-csrf-tokens","Block Expired Anti-CSRF Tokens"],
        ["glide.security.csrf.rest.public_csrf.enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-csrf-enforcement-for-session-authenticated-rest-apis","CSRF enforcement for session-authenticated REST APIs"],
        ["glide.security.diag_txns_acl","true","true","medium","platform-security/instance-security-hardening-settings/sc-performance-monitoring-acl","Restrict performance monitoring access"],
        ["glide.security.empty_acl.popup_window.enabled","true","","medium","platform-security/instance-security-hardening-settings/sc-prevent-empty-acl-creation","Prevent empty ACL creation"],
        ["glide.security.explicit_roles.enable_internal_user_blacklist","true","false","medium","platform-security/instance-security-hardening-settings/sc-enable-explicit-roles-internal-denylist","Deny internal access to explicit external roles"],
        ["glide.security.file.mime_type.validation","true","false","medium","platform-security/instance-security-hardening-settings/sc-upload-mime-type-restriction","Restrict uploaded MIME types"],
        ["glide.security.strict_elevate_privilege","true","true","medium","platform-security/instance-security-hardening-settings/sc-enforce-strict-elevate-privilege","Enforce strict elevate privilege"],
        ["glide.security.userpref_csrf_check.enable","true","false","medium","platform-security/instance-security-hardening-settings/sc-enable-anti-csrf-token-for-userperf","Enable Anti-CSRF Token for Userperf"],
        ["glide.set_x_frame_options","true","false","medium","platform-security/instance-security-hardening-settings/sc-x-frame-options-sameorigin","Implement the x-frame-options: SAMEORIGIN security header"],
        ["glide.sg.allow_rooted_jailbroken_device","false","false","medium","platform-security/instance-security-hardening-settings/sc-block-rooted-or-jailbroken-mobile-devices","Block rooted or jailbroken mobile devices"],
        ["glide.sg.device_encryption_enabled","true","","medium","platform-security/instance-security-hardening-settings/sc-enforce-device-encryption-and-passcode-requirements","Enforce device encryption and passcode requirements"],
        ["glide.soap.strict_security","true","true","medium","platform-security/instance-security-hardening-settings/sc-soap-request-strict-security","Enforce SOAP request strict security"],
        ["glide.soapfault.display_stack_trace","false","false","medium","platform-security/instance-security-hardening-settings/sc-disable-soap-fault-stack-trace-display","Disable soap fault stack trace display"],
        ["glide.soaprequest.unescape_xml_response","false","","medium","platform-security/instance-security-hardening-settings/sc-escape-xml-response","Escape xml response"],
        ["glide.sso.acr.enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-account-recovery","Enable account recovery"],
        ["glide.sys.log_impersonation","true","false","medium","platform-security/instance-security-hardening-settings/sc-log-user-impersonation","Log user impersonation"],
        ["glide.sys.permissive.impersonate","false","false","medium","platform-security/instance-security-hardening-settings/sc-restrict-impersonation-to-admin","Restrict Impersonation to Admin"],
        ["glide.translated_html.sanitize_all_fields","true","false","medium","platform-security/instance-security-hardening-settings/sc-sanitize-all-translated-html-fields","Sanitize All Translated HTML Fields"],
        ["glide.ui.attachment.download_mime_types","true","false","medium","platform-security/instance-security-hardening-settings/sc-downloadable-mime-type-denylist","Restrict downloadable MIME types"],
        ["glide.ui.concourse.onmessage_enforce_same_origin","true","false","medium","platform-security/instance-security-hardening-settings/sc-enable-url-allowlist-for-cross-origin-iframe-communication","Restrict allowed domains for cross-origin iframe communication"],
        ["glide.ui.escape_scratchpad","true","true","medium","platform-security/instance-security-hardening-settings/sc-escape-scratchpad","Escape scripts in scratchpad"],
        ["glide.ui.magellan.favorites.allow_public","false","false","medium","platform-security/instance-security-hardening-settings/sc-public-access-to-favorites","Disable public access to favorites"],
        ["glide.update_set.remote.check_host","true","true","medium","platform-security/instance-security-hardening-settings/sc-validate-remote-host","Validate remote host"],
        ["identity.agent.role_masking.enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-enable-role-masking-for-agents","Enable Role Masking for Agents"],
        ["identity.impersonation.history.enabled","true","true","medium","platform-security/instance-security-hardening-settings/sc-log-impersonation-history","Log Impersonation History"],
        ["mid.inactivity.timeout.enabled","true","true","medium","platform-security/instance-security-hardening-settings/sc-enable-mid-server-governance-checks","Enable MID Server governance checks"],
        ["password_reset.captcha.ignore","false","false","medium","platform-security/instance-security-hardening-settings/sc-enable-captcha-in-password-reset","Enable CAPTCHA in password reset"],
        ["sn_ai_security.bedrock_priviledge.permission_policy","false","false","medium","platform-security/instance-security-hardening-settings/sc-enable-multiple-permission","Enable IAM and boundary checks for Amazon Bedrock access"],
        ["sn_aia.external_agent_guardian_check","true","true","medium","platform-security/instance-security-hardening-settings/sc-enable-guardian-for-external-agents","Enable Guardian for External Agents"],
        ["sn_cse.com.snc.csf.vault_audit_enabled","true","false","medium","platform-security/instance-security-hardening-settings/sc-capture-audit-records-for-code-signing","Capture audit records for Code Signing-protected records"],
        ["sn_fsm.use_query_rules","false","","medium","platform-security/instance-security-hardening-settings/sc-enable-work-order-management-query-rules","Enable work order management query rules for service organizations"],
        ["sn_itsm_aia.office_365_group_member_approval.required","true","true","medium","platform-security/instance-security-hardening-settings/sc-require-approval-for-agent-based-office-365-group-membership-changes","Require approval for agent-based Office 365 group membership changes"],
        ["com.glide.communications.httpclient.fail_on_non_pass_crl_status","true","true","low","platform-security/instance-security-hardening-settings/sc-enforce-certificate-revocation-check","Enforce CRL certificate revocation checking for outbound HTTP requests"],
        ["com.glide.cs.voice.chat.disable.guest.impersonate","true","true","low","platform-security/instance-security-hardening-settings/sc-disable-voice-chat-guest-impersonation","Disable Voice Chat Guest Impersonation"],
        ["com.snc.platform.security.oauth.mcp.aig_scope_support","true","false","low","platform-security/instance-security-hardening-settings/sc-enforce-least-privilege-in-scoped-outbound-tokens","Enforce least privilege on scoped MCP OAuth tokens"],
        ["com.snc.process_flow.reporting.require_flow_access","true","true","low","platform-security/instance-security-hardening-settings/sc-restrict-flow-context-read-access","Restrict flow context read access"],
        ["glide.ais.ingestion.ignore_catalog_variables_read_roles","false","","low","platform-security/instance-security-hardening-settings/sc-enforce-read-roles-for-catalog-variable-search","Enforce Read Roles for Catalog Variable Search"],
        ["glide.authenticate.limit.concurrent.sessions.across.all.nodes","true","true","low","platform-security/instance-security-hardening-settings/sc-limit-concurrent-sessions-across-all-nodes","Limit concurrent sessions across all nodes"],
        ["glide.authenticate.multifactor.email.otp.enabled","false","","low","platform-security/instance-security-hardening-settings/sc-enable-email-otp-for-multi-factor-authentication","Disable email OTP for multi-factor authentication"],
        ["glide.cms.catalog_uri_relative","true","false","low","platform-security/instance-security-hardening-settings/sc-enforce-relative-links","Enforce relative links"],
        ["glide.cms.dashboards.sharing_with_secure_search","true","false","low","platform-security/instance-security-hardening-settings/sc-enforce-security-rules-to-sharing-dashboards","Enforce security rules to sharing dashboards"],
        ["glide.cs.sanitize_inbound_messages.enabled","true","false","low","platform-security/instance-security-hardening-settings/sc-enable-sanitization-of-inbound-virtual-agent-chat-messages","Enable sanitization of inbound virtual agent chat messages"],
        ["glide.db.loguser","false","true","low","platform-security/instance-security-hardening-settings/sc-disabling-sql-error-messages","Disable SQL error messages"],
        ["glide.enforce_security_scope.sn_gsm_lic_prmt","true","","low","platform-security/instance-security-hardening-settings/sc-enforce-security-scope-license-and-permit-playbook","Enforce security scope license and permit playbook"],
        ["glide.enforce_security_scope.sn_hr_agent_ws","true","","low","platform-security/instance-security-hardening-settings/sc-enforce-security-scope-for-agent-workspace-hr-case","Enforce Security Scope for Agent Workspace for HR Case Management"],
        ["glide.html_sanitize.discarded_log.enable","true","","low","platform-security/instance-security-hardening-settings/sc-log-html-sanitization","Log html sanitization"],
        ["glide.import.error_message.generic","true","false","low","platform-security/instance-security-hardening-settings/sc-turn-off-verbose-sql-error-messages-for-import-processor","Turn off verbose SQL error messages for import processor"],
        ["glide.jquery_ui.legacy","false","true","low","platform-security/instance-security-hardening-settings/sc-disable-legacy-jquery-ui-usage","Disable legacy JQuery UI usage"],
        ["glide.oauth.inbound.ropc.grant_type.disabled","true","false","low","platform-security/instance-security-hardening-settings/sc-disable-resource-owner-password-credentials-ropc-in-oauth-2-token-grants","Disable resource owner password credentials (ROPC) in OAuth 2 token grants"],
        ["glide.rest.table_api.admin_only_sys_fields","true","false","low","platform-security/instance-security-hardening-settings/sc-restrict-write-access-on-system-fields-to-admin-users","Restrict write access on system fields to admin users"],
        ["glide.security.admin.override.accessterm","true","false","low","platform-security/instance-security-hardening-settings/sc-honor-admin-override-acls","Honor admin override ACLs"],
        ["glide.security.csrf.strict.validation.mode","true","false","low","platform-security/instance-security-hardening-settings/sc-prevent-users-from-accepting-warning-to-bypass-csrf-validation","Prevent users from accepting warning to bypass CSRF validation"],
        ["glide.security.enable_archive_table_acls","true","true","low","platform-security/instance-security-hardening-settings/sc-ensure-archive-table-acls-are-checked","Ensure archive table ACLs are checked"],
        ["glide.security.explain.write.locks","false","false","low","platform-security/instance-security-hardening-settings/sc-disable-locked-form-elements-debugging","Disable locked form elements debugging"],
        ["glide.security.file.mime_type.validation.inbound_email","true","false","low","platform-security/instance-security-hardening-settings/sc-validate-mime-type-of-attachments-from-inbound-emails","Validate MIME Type of Attachments from Inbound Emails"],
        ["glide.security.groupby_acl_check","true","","low","platform-security/instance-security-hardening-settings/sc-enforce-groupby-acls","Enforce GroupBy ACLs"],
        ["glide.security.sandbox_no_logging","true","false","low","platform-security/instance-security-hardening-settings/sc-glide-security-logger-no-loggining-for-sandbox","Disable logger for low privilege users in script sandbox"],
        ["glide.security.scoped_administration.honor_global_acl","true","false","low","platform-security/instance-security-hardening-settings/sc-administer-scoped-admin-application-acls","Enable scoped admin application ACLs"],
        ["glide.security.scripting_governance.enabled","true","true","low","platform-security/instance-security-hardening-settings/sc-restrict-script-authorship-to-authorized-users","Restrict script authorship to authorized users only"],
        ["glide.security.strict.actions","true","true","low","platform-security/instance-security-hardening-settings/sc-check-ui-action-conditions-before-execution","Check UI action conditions before execution"],
        ["glide.security.strict.user_image_upload","true","true","low","platform-security/instance-security-hardening-settings/sc-enforce-strict-user-image-upload","Enforce strict user image upload"],
        ["glide.service_portal.enforce_cross_scope_check_in_form","true","","low","platform-security/instance-security-hardening-settings/sc-enable-cross-scope-privilege-checks-on-service-portal-form","Enable Cross Scope Privilege Checks on Service Portal Form"],
        ["glide.sg.blur_ui_when_backgrounded","true","","low","platform-security/instance-security-hardening-settings/sc-mobile-app-ui-obfuscation","Require obfuscation of mobile app UI"],
        ["glide.sg.clear_pasteboard_when_backgrounded","true","true","low","platform-security/instance-security-hardening-settings/sc-require-clearing-pasteboard-when-backgrounding-mobile-application","Clear pasteboard when app backgrounds"],
        ["glide.ui.forgetme","true","true","low","platform-security/instance-security-hardening-settings/sc-remove-remember-me","Remove remember me"],
        ["glide.ui.query_string.enforce_valid_choice_on_create","false","true","low","platform-security/instance-security-hardening-settings/sc-enforce-valid-query-string-choice","Enforce valid query string choice"],
        ["glide.voice.authenticate.allow_kba_as_only_factor","false","false","low","platform-security/instance-security-hardening-settings/sc-prohibit-use-of-kba-as-single-factor-for-ai-voice","Prohibit Use of KBA as Single Factor for AI Voice"],
        ["glide.voice.authenticate.mfa_mandatory","true","true","low","platform-security/instance-security-hardening-settings/sc-require-multi-factor-authentication-for-ai-voice-agent","Require Multi-Factor Authentication for AI Voice Agent"],
        ["password_reset.sms.use_notify","true","true","low","platform-security/instance-security-hardening-settings/sc-sms-code-notification-for-enrollment-and-verification","Enable SMS code notification for enrollment and verification"],
        ["sn_customerservice.captchaEnabled","true","true","low","platform-security/instance-security-hardening-settings/sc-enable-captcha-for-customer-registration","Enable CAPTCHA for customer registration"],
        ["sn_ext_usr_reg.captchaEnabled","true","true","low","platform-security/instance-security-hardening-settings/sc-enable-captcha-external-user-registration","Enable CAPTCHA for external user registration"],
        ["sn_g_app_creator.allow_global","false","false","low","platform-security/instance-security-hardening-settings/sc-restrict-global-app-development-by-role","Restrict Global App Development by Role"],
        ["sn_guest_walkup_cs.captcha.enabled","true","true","low","platform-security/instance-security-hardening-settings/sc-require-captcha-for-guest","Require CAPTCHA for guest walk-up experience in customer service application"],
        ["sn_hr_core.impersonateCheck","true","","low","platform-security/instance-security-hardening-settings/sc-check-impersonation-on-acl","Check impersonation on ACL evaluation in HR App"],
        ["sn_hr_core.restrict_guest_email","true","true","low","platform-security/instance-security-hardening-settings/sc-restrict-hr-case-updates-from","Restrict HR case updates from personal emails"]
    ];
    // END SECURITY_SETTINGS

    /**
     * Compares the instance's system properties with ServiceNow's recommended values.
     * @param {Array} settings SECURITY_SETTINGS rows
     * @param {Object<string, {value: string, sys_id: string}>} stored the properties found on the instance, by name
     * @returns {Array<{prop, recommended, actual, set: boolean, level, title, url, sys_id}>} the settings that differ
     */
    function evaluateSecuritySettings(settings, stored) {
        var out = [];
        settings.forEach(function(s) {
            var prop = s[0], recommended = s[1], fallback = s[2];
            var row = stored[prop];
            var actual;
            if (row) {
                actual = String(row.value === undefined || row.value === null ? '' : row.value).trim().toLowerCase();
            } else if (fallback && /^(glide|com\.glide)\./.test(prop)) {
                // Not set: only platform properties have a known built-in value; others may belong to a plugin that is not installed.
                actual = fallback;
            } else {
                return;
            }
            if (!row && actual === '') return;
            if (actual === recommended) return;
            out.push({ prop: prop, recommended: recommended, actual: actual, set: !!row, level: s[3], title: s[5], url: DOCS_BASE + s[4] + '.html', sys_id: row ? row.sys_id : '' });
        });
        return out.sort(function(a, b) { return LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || (a.prop < b.prop ? -1 : 1); });
    }

    /** "1970-01-01 00:01:00" (a glide_duration) in seconds; NaN when not a duration. */
    function durationSeconds(value) {
        var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(value || '').trim());
        if (!m) return NaN;
        return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - Date.UTC(1970, 0, 1)) / 1000);
    }

    /** Records of yours: global records not installed by a plugin, and x_ / u_ applications. */
    var OWN_RECORDS = 'sys_package=global^ORsys_scope.scopeSTARTSWITHx_^ORsys_scope.scopeSTARTSWITHu_';
    var PRACTICE_LIMIT = 500;

    var PRACTICE_AREAS = [
        { id: 'security', label: 'Security' },
        { id: 'logic', label: 'Server logic' },
        { id: 'client', label: 'Forms and the browser' },
        { id: 'performance', label: 'Performance' },
        { id: 'data', label: 'Data and integrations' },
        { id: 'delivery', label: 'Development process' },
        { id: 'code', label: 'Code' }
    ];

    /** One item per record of a query: name, link, and an optional detail. */
    function recordItems(table, rows, nameField, detail) {
        return rows.map(function(row) {
            return { label: row[nameField] || row.name || row.sys_id, href: recordLink(table, row.sys_id), detail: detail ? detail(row) : '' };
        });
    }

    /**
     * Each check: what it looks for, why it matters, what to do, the docs, and run(ctx) that
     * returns { items, listHref }. fields: table fields the check depends on (checked first:
     * a query on an unknown field returns every record).
     */
    var PRACTICE_CHECKS = [
        {
            id: 'security-settings', area: 'security', level: 'high',
            title: 'Security settings that differ from ServiceNow\'s recommendation',
            why: 'Each of these system properties is in ServiceNow\'s instance security hardening guide. The value on this instance is not the recommended one.',
            fix: 'Read the linked page for each setting (some need testing before a change, some cannot be undone), then change the property in System Properties.',
            refs: [],
            run: function() {
                var names = SECURITY_SETTINGS.map(function(s) { return s[0]; });
                var chunks = [];
                for (var i = 0; i < names.length; i += 60) chunks.push(names.slice(i, i + 60));
                return Promise.all(chunks.map(function(chunk) { return readTable('sys_properties', 'nameIN' + chunk.join(','), 'sys_id,name,value', 100); })).then(function(parts) {
                    var stored = {};
                    parts.forEach(function(rows) { rows.forEach(function(r) { stored[r.name] = r; }); });
                    return {
                        items: evaluateSecuritySettings(SECURITY_SETTINGS, stored).map(function(d) {
                            return {
                                label: d.title + (d.set ? '' : ' (create the property)'), level: d.level,
                                // Not set: a new property, filled with the name and the recommended value, to review and save.
                                href: d.set ? recordLink('sys_properties', d.sys_id) : '/sys_properties.do?sys_id=-1&sysparm_query=' + encodeURIComponent('name=' + d.prop + '^value=' + d.recommended + '^type=' + (/^(true|false)$/.test(d.recommended) ? 'boolean' : 'string')),
                                detail: d.prop + (d.set ? ' is ' + (d.actual || 'empty') : ' is not set, so the platform uses ' + d.actual) + '; recommended: ' + d.recommended + '. Read the page first: some settings need testing.',
                                refs: [{ title: 'Why and how', url: d.url }]
                            };
                        }),
                        note: Object.keys(stored).length ? '' : 'No system property could be read: this check needs the admin role.'
                    };
                });
            }
        },
        {
            id: 'acl-open', area: 'security', level: 'high', fields: { sys_security_acl: ['advanced', 'condition', 'script'] },
            title: 'ACLs that let every signed-in user in',
            why: 'An active ACL with no role, no condition and no script grants its operation to everyone who can sign in.',
            fix: 'Add the roles that need the access, or a condition or script that limits it. If everyone should have it, say so in the description.',
            refs: ['acl'],
            run: function(ctx) {
                // Newer releases can limit an ACL with a security attribute instead of roles or a script.
                return fieldExists('sys_security_acl', 'security_attribute').then(function(hasAttribute) {
                var query = 'active=true^conditionISEMPTY^advanced=false^ORscriptISEMPTY^decision_type!=deny^ORdecision_typeISEMPTY' + (hasAttribute ? '^security_attributeISEMPTY' : '') + ctx.own;
                return readTable('sys_security_acl', query, 'sys_id,name,operation,type', PRACTICE_LIMIT).then(function(acls) {
                    if (!acls.length) return { items: [] };
                    var ids = acls.map(function(a) { return a.sys_id; });
                    var chunks = [];
                    for (var i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
                    return Promise.all(chunks.map(function(chunk) { return readTable('sys_security_acl_role', 'sys_security_aclIN' + chunk.join(','), 'sys_security_acl', 1000); })).then(function(parts) {
                        var withRoles = {};
                        parts.forEach(function(rows) { rows.forEach(function(r) { withRoles[r.sys_security_acl] = true; }); });
                        return { items: recordItems('sys_security_acl', acls.filter(function(a) { return !withRoles[a.sys_id]; }), 'name', function(a) { return a.type + ' · ' + a.operation + ' · no role, condition or script'; }) };
                    });
                });
                });
            }
        },
        {
            id: 'rest-no-auth', area: 'security', level: 'high', fields: { sys_ws_operation: ['requires_authentication'] },
            title: 'Scripted REST resources that do not require signing in',
            why: 'Anyone on the internet can call them.',
            fix: 'Turn on "Requires authentication" (and "Requires ACL authorization"), unless the resource is meant to be public and returns nothing sensitive.',
            refs: ['scriptedRest'],
            run: function(ctx) {
                var query = 'active=true^requires_authentication=false' + ctx.own;
                return readTable('sys_ws_operation', query, 'sys_id,name,http_method,operation_uri', PRACTICE_LIMIT, true).then(function(rows) {
                    return { items: recordItems('sys_ws_operation', rows, 'name', function(r) { return r.http_method + ' ' + r.operation_uri; }), listHref: listLink('sys_ws_operation', query) };
                });
            }
        },
        {
            id: 'admins', area: 'security', level: 'medium',
            title: 'Many active users with the admin role',
            why: 'Every admin can change anything, including security. ServiceNow recommends few admins and narrower roles for the rest.',
            fix: 'Give people the narrower roles they need (for example itil_admin, catalog_admin, the application roles), and keep admin for a small group.',
            refs: ['systemRoles', 'elevatedRoles'],
            run: function() {
                var query = 'role.name=admin^user.active=true';
                return readTable('sys_user_has_role', query, 'user', 2000).then(function(rows) {
                    var users = {};
                    rows.forEach(function(r) { users[r.user] = true; });
                    var count = Object.keys(users).length;
                    return { items: count > 10 ? [{ label: count + ' active users have admin', href: listLink('sys_user_has_role', query), detail: 'More than 10' }] : [] };
                });
            }
        },
        {
            id: 'br-global', area: 'logic', level: 'high', fields: { sys_script: ['collection'] },
            title: 'Business rules on the Global table',
            why: 'A business rule on Global runs for every table, on every matching operation: a cost on the whole instance.',
            fix: 'Put the rule on the table it is for. Code that many rules share belongs in a script include.',
            refs: ['businessRules', 'scriptIncludes'],
            run: function(ctx) {
                var query = 'active=true^collection=global' + ctx.own;
                return readTable('sys_script', query, 'sys_id,name,when', PRACTICE_LIMIT).then(function(rows) {
                    return { items: recordItems('sys_script', rows, 'name', function(r) { return r.when; }), listHref: listLink('sys_script', query) };
                });
            }
        },
        {
            id: 'br-query', area: 'performance', level: 'medium', fields: { sys_script: ['action_query'] },
            title: 'Query business rules',
            why: 'They run before every read of the table, for lists, forms, reports and scripts. Slow code there slows everything.',
            fix: 'Keep them small and fast (a condition and an addQuery), and check that an ACL would not do the job.',
            refs: ['businessRules', 'acl'],
            run: function(ctx) {
                var query = 'active=true^action_query=true' + ctx.own;
                return readTable('sys_script', query, 'sys_id,name,collection', PRACTICE_LIMIT).then(function(rows) {
                    return { items: recordItems('sys_script', rows, 'name', function(r) { return 'on ' + r.collection; }), listHref: listLink('sys_script', query) };
                });
            }
        },
        {
            id: 'scheduled-frequent', area: 'performance', level: 'medium', fields: { sysauto_script: ['run_type', 'run_period'] },
            title: 'Scheduled scripts that run every few minutes',
            why: 'Each run takes a worker thread. Several jobs every minute or so delay the other jobs and events.',
            fix: 'Run them less often, or react to the change instead (a business rule that queues an event, a flow).',
            refs: ['scheduledJobs'],
            run: function(ctx) {
                var query = 'active=true^run_type=periodically' + ctx.own;
                return readTable('sysauto_script', query, 'sys_id,name,run_period', PRACTICE_LIMIT).then(function(rows) {
                    var frequent = rows.filter(function(r) { var s = durationSeconds(r.run_period); return s > 0 && s < 300; });
                    return { items: recordItems('sysauto_script', frequent, 'name', function(r) { return 'every ' + durationSeconds(r.run_period) + ' s'; }) };
                });
            }
        },
        {
            id: 'cs-global', area: 'client', level: 'medium', fields: { sys_script_client: ['table'] },
            title: 'Client scripts on the Global table',
            why: 'They load on every form of every table.',
            fix: 'Put the script on the table it is for, or use a UI script only if every form needs it.',
            refs: ['clientScripts'],
            run: function(ctx) {
                var query = 'active=true^table=global' + ctx.own;
                return readTable('sys_script_client', query, 'sys_id,name,type', PRACTICE_LIMIT).then(function(rows) {
                    return { items: recordItems('sys_script_client', rows, 'name', function(r) { return r.type; }), listHref: listLink('sys_script_client', query) };
                });
            }
        },
        {
            id: 'cs-isolate', area: 'client', level: 'low', fields: { sys_script_client: ['isolate_script'] },
            title: 'Client scripts with "Isolate script" off',
            why: 'Without isolation the script can reach the page (DOM, window, jQuery), which breaks with upgrades and does not exist in Workspaces.',
            fix: 'Use the g_form API and turn "Isolate script" back on.',
            refs: ['clientScripts', 'glideForm'],
            run: function(ctx) {
                var query = 'active=true^isolate_script=false' + ctx.own;
                return readTable('sys_script_client', query, 'sys_id,name,table', PRACTICE_LIMIT).then(function(rows) {
                    return { items: recordItems('sys_script_client', rows, 'name', function(r) { return 'on ' + r.table; }), listHref: listLink('sys_script_client', query) };
                });
            }
        },
        {
            id: 'ui-script-global', area: 'client', level: 'low', fields: { sys_ui_script: ['global'] },
            title: 'Global UI scripts',
            why: 'A global UI script loads on every page of the classic UI, for every user.',
            fix: 'Keep only what every page needs. Load the rest where it is used (g:requires in a UI page, or a form\'s client script).',
            refs: ['uiScripts'],
            run: function(ctx) {
                var query = 'active=true^global=true' + ctx.own;
                return readTable('sys_ui_script', query, 'sys_id,name', PRACTICE_LIMIT).then(function(rows) {
                    return { items: recordItems('sys_ui_script', rows, 'name'), listHref: listLink('sys_ui_script', query) };
                });
            }
        },
        {
            id: 'transform-no-coalesce', area: 'data', level: 'medium', fields: { sys_transform_entry: ['coalesce', 'map'] },
            title: 'Transform maps with no coalesce field',
            why: 'Without a coalesce field every import inserts new records: importing the same file twice creates duplicates.',
            fix: 'Mark the field (or fields) that identify a record as Coalesce in the field map. If the map must always insert, say so in its description.',
            refs: ['coalesce'],
            run: function(ctx) {
                return readTable('sys_transform_map', 'active=true' + ctx.own, 'sys_id,name,target_table', PRACTICE_LIMIT).then(function(maps) {
                    if (!maps.length) return { items: [] };
                    return readTable('sys_transform_entry', 'coalesce=true^mapIN' + maps.map(function(m) { return m.sys_id; }).join(','), 'map', 2000).then(function(entries) {
                        var coalesced = {};
                        entries.forEach(function(e) { coalesced[e.map] = true; });
                        return { items: recordItems('sys_transform_map', maps.filter(function(m) { return !coalesced[m.sys_id]; }), 'name', function(m) { return 'into ' + m.target_table; }) };
                    });
                });
            }
        },
        {
            id: 'update-sets-open', area: 'delivery', level: 'low',
            title: 'Update sets in progress for more than 30 days',
            why: 'Old open update sets collect unrelated changes and are hard to move or review.',
            fix: 'Complete them (and move them on), merge them, or set them to Ignore if their changes are not needed.',
            refs: ['updateSets'],
            run: function() {
                var query = 'state=in progress^is_default=false^sys_updated_on<javascript:gs.daysAgoStart(30)';
                return readTable('sys_update_set', query, 'sys_id,name,sys_updated_on', PRACTICE_LIMIT).then(function(rows) {
                    return { items: recordItems('sys_update_set', rows, 'name', function(r) { return 'last change ' + r.sys_updated_on; }), listHref: listLink('sys_update_set', query) };
                });
            }
        },
        {
            id: 'default-update-set', area: 'delivery', level: 'low', fields: { sys_update_set: ['is_default'] },
            title: 'Changes saved in a Default update set',
            why: 'Changes in Default are not meant to be moved: they are easily lost or moved by accident with something else.',
            fix: 'Work in a named update set (or an application). Move the changes you need out of Default.',
            refs: ['updateSets'],
            run: function() {
                var query = 'update_set.is_default=true^sys_created_on>=javascript:gs.daysAgoStart(30)';
                return getJson(tableUrl('sys_update_xml', query, 'sys_id', 1)).then(function(r) {
                    checkAnswer(r.result, [{}]);
                    return { items: r.total ? [{ label: r.total + ' change' + (r.total === 1 ? '' : 's') + ' in the last 30 days', href: listLink('sys_update_xml', query + '^ORDERBYDESCsys_created_on') }] : [] };
                });
            }
        },
        {
            id: 'code', area: 'code', level: 'medium',
            title: 'Script checks',
            why: 'The same checks as the Code tab, on your scripts changed in the last 90 days.',
            fix: 'Open each script for the details, the code and what to do instead.',
            refs: [],
            run: function(ctx) { return codePractices(ctx); }
        }
    ];

    /**
     * Lints the scripts of yours changed in the last 90 days, each with its JavaScript mode and the
     * code check settings: one item per script and rule, with the lines and the first line's code.
     */
    function codePractices(ctx) {
        var tables = Object.keys(SCRIPT_TABLES);
        return Promise.all(tables.map(function(table) {
            var spec = SCRIPT_TABLES[table];
            var fields = ['sys_id', spec.name, 'sys_scope', 'sys_updated_on', 'sys_updated_by'].concat(spec.fields.map(function(f) { return f.field; })).concat(spec.extra ? spec.extra.split(',') : []);
            return readTable(table, 'sys_updated_on>=javascript:gs.daysAgoStart(90)' + ctx.own + '^ORDERBYDESCsys_updated_on', fields.join(','), 200)
                .then(function(rows) { return scriptModes(table, rows).then(function(modes) { return { table: table, rows: rows, modes: modes }; }); })
                .catch(function() { return { table: table, rows: [], modes: {}, unreadable: true }; });
        }).concat([loadLintConfig()])).then(function(parts) {
            var config = parts.pop().effective;
            var items = [];
            parts.forEach(function(t) {
                var spec = SCRIPT_TABLES[t.table];
                t.rows.forEach(function(row) {
                    var mode = t.modes[row.sys_id] || {};
                    var byRule = {};
                    spec.fields.forEach(function(f) {
                        if (!row[f.field] || leftOutReason(t.table, row[f.field])) return;
                        var kind = scriptKind(t.table, f, row.client);
                        var lines = String(row[f.field]).split('\n');
                        lintScript(row[f.field], { kind: kind, table: t.table, when: row.when, type: row.type, scoped: row.sys_scope && row.sys_scope !== 'global', ecma: ecmaOf(kind, mode.jsLevel, mode.esLatest), config: config }).findings.forEach(function(finding) {
                            var entry = byRule[finding.rule] = byRule[finding.rule] || { finding: finding, field: f.field, lines: [], code: (lines[finding.line - 1] || '').trim() };
                            entry.lines.push(finding.line);
                            if (SEVERITY_ORDER[finding.severity] < SEVERITY_ORDER[entry.finding.severity]) entry.finding = finding;
                        });
                    });
                    Object.keys(byRule).forEach(function(rule) {
                        var e = byRule[rule];
                        var severity = e.finding.severity;
                        var shownLines = e.lines.slice(0, 6).join(', ') + (e.lines.length > 6 ? '…' : '');
                        items.push({
                            label: spec.label + ' "' + (row[spec.name] || row.sys_id) + '"',
                            level: severity === 'error' ? 'high' : severity === 'warning' ? 'medium' : 'low',
                            rule: rule,
                            href: PAGE_PATH + '?tab=code&table=' + t.table + '&sys_id=' + row.sys_id,
                            detail: e.finding.title + ' · ' + (e.field !== 'script' ? e.field + ' ' : '') + 'line' + (e.lines.length > 1 ? 's ' : ' ') + shownLines
                                + (e.finding.detail ? ' · ' + e.finding.detail : '') + ' · updated ' + row.sys_updated_on + (row.sys_updated_by ? ' by ' + row.sys_updated_by : ''),
                            code: e.code.slice(0, 160),
                            refs: e.finding.refs
                        });
                    });
                });
            });
            return {
                items: items.sort(function(a, b) { return LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level); }),
                unreadable: parts.filter(function(t) { return t.unreadable; }).map(function(t) { return SCRIPT_TABLES[t.table].label; })
            };
        });
    }

    function renderPracticesTab(panel, params) {
        var who = h('select', { 'aria-label': 'Records', 'data-iau-d-who-records': '' },
            h('option', { value: 'own' }, 'Yours (global records you made, x_ and u_ applications)'),
            h('option', { value: 'all' }, 'Everything, ServiceNow\'s too'));
        if (params.get('records') === 'all') who.value = 'all';
        var run = h('button', { class: 'iau-d-btn primary', type: 'button', 'data-iau-d-practices-run': '' }, 'Check');
        var output = h('div', { 'data-iau-d-results': '' });
        panel.appendChild(h('div', { class: 'iau-d-bar' }, who, run));
        panel.appendChild(statusLine(''));
        panel.appendChild(output);
        run.addEventListener('click', function() { checkPractices(panel, output, who.value, run); });
        checkPractices(panel, output, who.value, run);
    }

    /** Runs every check (missing fields first), then draws the areas. */
    function checkPractices(panel, output, who, button) {
        var ctx = { own: who === 'all' ? '' : '^' + OWN_RECORDS };
        output.textContent = '';
        button.disabled = true;
        var done = 0;
        setStatus(panel, 'Checking…');
        Promise.all(PRACTICE_CHECKS.map(function(check) {
            var needs = [];
            Object.keys(check.fields || {}).forEach(function(table) { check.fields[table].forEach(function(f) { needs.push(fieldExists(table, f)); }); });
            return Promise.all(needs).then(function(found) {
                if (found.some(function(ok) { return ok !== true; })) return { check: check, skipped: 'not available on this instance' };
                return check.run(ctx).then(function(result) { return { check: check, result: result }; });
            }).catch(function(error) {
                return { check: check, skipped: error.message, failed: true };
            }).then(function(r) {
                done++;
                setStatus(panel, 'Checking… ' + done + ' of ' + PRACTICE_CHECKS.length);
                return r;
            });
        })).then(function(results) {
            drawPractices(panel, output, results, who);
        }).then(function() { button.disabled = false; }, function(error) {
            setStatus(panel, 'Could not run the checks: ' + error.message, true);
            button.disabled = false;
        });
    }

    var PRACTICE_SHOWN = 25;

    function drawPractices(panel, output, results, who) {
        var counts = { critical: 0, high: 0, medium: 0, low: 0 };
        var found = results.filter(function(r) { return r.result && r.result.items.length; });
        found.forEach(function(r) { r.result.items.forEach(function(item) { counts[item.level || r.check.level]++; }); });
        var skipped = results.filter(function(r) { return r.skipped; });
        var unreadable = results.reduce(function(names, r) { return names.concat((r.result && r.result.unreadable) || []); }, []);
        var isPartial = function(r) { return r.failed || (r.result && (r.result.unreadable || []).length > 0); };
        setStatus(panel, results.length - skipped.length + ' checks run on ' + (who === 'all' ? 'every record' : 'your records') + ': ' + found.length + ' with something to look at.'
            + (skipped.length ? ' Not run: ' + skipped.map(function(r) { return r.check.title + ' (' + r.skipped + ')'; }).join('; ') + '.' : '') + couldNotRead(unreadable), unreadable.length > 0 || results.some(isPartial));
        output.appendChild(h('div', { class: 'iau-d-chips' }, LEVELS.map(function(l) {
            return h('span', { class: 'iau-d-chip', 'data-iau-d-level': l }, LEVEL_LABEL[l] + ': ' + counts[l]);
        })));
        PRACTICE_AREAS.forEach(function(area) {
            var all = results.filter(function(r) { return r.check.area === area.id; });
            var inArea = all.filter(function(r) { return !r.skipped; });
            var partial = all.some(isPartial);
            if (!inArea.length && !partial) return;
            var withItems = inArea.filter(function(r) { return r.result.items.length; });
            output.appendChild(h('h2', { class: 'iau-d-section', 'data-iau-d-area': area.id }, area.label + (partial ? ' · not complete' : withItems.length ? '' : ' · nothing found')));
            withItems.forEach(function(r) { output.appendChild(practiceCard(r.check, r.result)); });
            inArea.filter(function(r) { return r.result.note; }).forEach(function(r) { output.appendChild(h('div', { class: 'iau-d-note' }, r.result.note)); });
            var clean = inArea.filter(function(r) { return !r.result.items.length && !isPartial(r); }).map(function(r) { return r.check.title; });
            if (clean.length && (withItems.length || partial)) output.appendChild(h('div', { class: 'iau-d-note' }, 'Nothing found: ' + clean.join('; ') + '.'));
        });
    }

    function practiceCard(check, result) {
        var items = result.items;
        var worst = items.reduce(function(w, item) { var l = item.level || check.level; return LEVELS.indexOf(l) < LEVELS.indexOf(w) ? l : w; }, 'low');
        var row = function(item) {
            return h('tr', { 'data-iau-d-item': '' },
                item.level ? h('td', { style: 'width:80px' }, h('span', { class: 'iau-d-pill ' + item.level }, LEVEL_LABEL[item.level])) : null,
                h('td', {}, link(item.label, item.href), item.detail ? h('div', { class: 'iau-d-meta' }, item.detail) : null, item.code ? h('code', { class: 'iau-d-snippet' }, item.code) : null),
                h('td', {}, (item.refs || []).map(function(ref, i) { return [i ? ' · ' : '', link(ref.title, ref.url)]; })));
        };
        var shown = items.slice(0, PRACTICE_SHOWN);
        var rest = items.slice(PRACTICE_SHOWN);
        return h('div', { class: 'iau-d-card ' + worst, 'data-iau-d-practice': check.id, 'data-iau-d-level': worst },
            h('div', { class: 'iau-d-head' },
                h('span', { class: 'iau-d-pill ' + worst }, LEVEL_LABEL[worst]),
                h('h3', {}, check.title),
                h('span', { class: 'iau-d-meta' }, items.length + (items.length >= PRACTICE_LIMIT ? '+' : ''))),
            h('div', {}, check.why),
            h('h4', {}, 'What to do'), h('div', {}, check.fix),
            learnMore(docLinks(check.refs)),
            h('table', { class: 'iau-d-table' }, shown.map(row)),
            rest.length ? h('details', { class: 'iau-d-more' }, h('summary', {}, 'And ' + rest.length + ' more'), h('table', { class: 'iau-d-table' }, rest.map(row))) : null,
            result.listHref ? h('div', { class: 'iau-d-links' }, link('Show them in a list', result.listHref)) : null);
    }

    /* ---------- Field tab ---------- */

    function renderFieldTab(panel, params) {
        var table = params.get('table') || '';
        var field = params.get('field') || '';
        if (!table && field.indexOf('.') > 0) { table = field.split('.')[0]; field = field.split('.').slice(1).join('.'); }
        var input = h('input', { type: 'text', value: table && field ? table + '.' + field : '', placeholder: 'table.field, for example incident.state', 'aria-label': 'Field', 'data-iau-d-field': '' });
        var search = h('button', { class: 'iau-d-btn primary', type: 'button', 'data-iau-d-who': '' }, 'Find');
        var output = h('div', { 'data-iau-d-results': '' });
        panel.appendChild(h('div', { class: 'iau-d-bar' }, input, search));
        panel.appendChild(statusLine(''));
        panel.appendChild(output);
        function run() {
            var value = input.value.trim();
            var dot = value.indexOf('.');
            if (dot < 1 || !IDENTIFIER.test(value.slice(0, dot)) || !IDENTIFIER.test(value.slice(dot + 1))) {
                setStatus(panel, 'Type a table and a field: incident.state.', true);
                return;
            }
            whoUsesField(panel, output, value.slice(0, dot), value.slice(dot + 1), search);
        }
        search.addEventListener('click', run);
        input.addEventListener('keydown', function(e) { if (e.key === 'Enter') run(); });
        if (table && field) {
            run();
        } else {
            setStatus(panel, 'Everything that sets, controls or reads a field: business rules, client scripts, UI policies, data policies, UI actions, ACLs, templates, imports and script includes.');
        }
    }

    var WHO_LIMIT = 200;

    /** Searches everything that can set, control or read table.field. */
    function whoUsesField(panel, output, table, field, button) {
        output.textContent = '';
        button.disabled = true;
        setStatus(panel, 'Searching…');
        tableHierarchy(table).then(function(tables) {
            if (!tables.length) throw new Error('No table "' + table + '".');
            var inTables = tables.join(',');
            var acls = tables.map(function(t) { return t + '.' + field; }).concat(tables.map(function(t) { return t + '.*'; })).join(',');
            var like = 'LIKE' + field;
            var searches = [
                { id: 'dictionary', label: 'Definition', table: 'sys_dictionary', query: 'nameIN' + inTables + '^element=' + field, fields: 'sys_id,name,column_label,internal_type,max_length,default_value,virtual,calculation,reference,reference_qual,dependent,mandatory,read_only,active' },
                { id: 'override', label: 'Dictionary overrides', table: 'sys_dictionary_override', query: 'element=' + field + '^nameIN' + inTables, fields: 'sys_id,name,default_value_override,default_value,calculation_override,mandatory_override,mandatory,read_only_override,read_only,reference_qual_override' },
                { id: 'br', label: 'Business rules', table: 'sys_script', query: 'collectionIN' + inTables + '^script' + like + '^ORfilter_condition' + like + '^ORtemplate' + like + '^ORcondition' + like, fields: 'sys_id,name,collection,when,order,active,action_insert,action_update,action_delete,action_query,script,template,filter_condition,condition' },
                { id: 'cs', label: 'Client scripts', table: 'sys_script_client', query: 'tableIN' + inTables + '^field=' + field + '^ORscript' + like, fields: 'sys_id,name,table,type,field,active,script,ui_type' },
                { id: 'uipa', label: 'UI policy actions', table: 'sys_ui_policy_action', query: 'tableIN' + inTables + '^field=' + field, fields: 'sys_id,ui_policy,ui_policy.short_description,ui_policy.active,ui_policy.conditions,visible,mandatory,disabled,cleared,value_action,value' },
                { id: 'uip', label: 'UI policies', table: 'sys_ui_policy', query: 'tableIN' + inTables + '^conditions' + like + '^ORscript_true' + like + '^ORscript_false' + like, fields: 'sys_id,short_description,active,conditions,script_true,script_false,run_scripts' },
                { id: 'dp', label: 'Data policies', table: 'sys_data_policy_rule', query: 'tableIN' + inTables + '^field=' + field, fields: 'sys_id,sys_data_policy,sys_data_policy.short_description,mandatory,disabled' },
                { id: 'uia', label: 'UI actions', table: 'sys_ui_action', query: 'tableIN' + inTables + '^script' + like + '^ORcondition' + like + '^ORclient_script_v2' + like, fields: 'sys_id,name,table,active,script,condition,client_script_v2' },
                { id: 'acl', label: 'ACLs', table: 'sys_security_acl', query: 'nameIN' + acls, fields: 'sys_id,name,operation,active,advanced,condition,script' },
                { id: 'template', label: 'Templates', table: 'sys_template', query: 'tableIN' + inTables + '^template' + like, fields: 'sys_id,name,table,active,template' },
                { id: 'transform', label: 'Import field maps', table: 'sys_transform_entry', query: 'target_tableIN' + inTables + '^target_field=' + field, fields: 'sys_id,map,map.name,source_field,source_script,use_source_script,coalesce' },
                { id: 'transform_script', label: 'Transform scripts', table: 'sys_transform_script', query: 'map.target_tableIN' + inTables + '^script' + like, fields: 'sys_id,map,map.name,when,script' },
                { id: 'si', label: 'Script includes that query the table', table: 'sys_script_include', query: 'active=true^script' + like + '^script' + 'LIKE' + table, fields: 'sys_id,name,api_name,script' },
                { id: 'notification', label: 'Notifications', table: 'sysevent_email_action', query: 'collectionIN' + inTables + '^condition' + like, fields: 'sys_id,name,active,condition' }
            ];
            return Promise.all(searches.map(function(s) {
                return readTable(s.table, s.query, s.fields, WHO_LIMIT, false)
                    .then(function(rows) { return { search: s, rows: rows }; })
                    .catch(function() { return { search: s, rows: [], unreadable: true }; });
            })).then(function(results) { drawFieldUses(panel, output, table, field, tables, results); });
        }).catch(function(error) {
            setStatus(panel, error.message, true);
        }).then(function() { button.disabled = false; });
    }

    /** One row per use: what it is, how it uses the field, when it runs, and where. */
    function describeUse(search, row, field, tables) {
        var d = {
            row: row, field: field, tables: tables, use: null, lines: [], when: '',
            name: row.name || row.short_description || row.sys_id, inactive: row.active === 'false'
        };
        // The strongest use found in a script: sets, then controls, then reads.
        d.fromCode = function(code, kind) {
            var c = classifyFieldUse(code || '', field, { kind: kind });
            if (!c.use) return;
            if (!d.use || c.use === 'sets' || (c.use === 'controls' && d.use === 'reads')) d.use = c.use;
            d.lines = d.lines.concat(c.lines);
        };
        var describe = USE_DESCRIBERS[search.id];
        if (describe && describe(d) === false) return null;
        return d.use ? { use: d.use, name: d.name, when: d.when, lines: d.lines, inactive: d.inactive, table: search.table, sys_id: row.sys_id, label: search.label } : null;
    }

    /** True when the field's name is in the text as a word. */
    function namesField(text, field) {
        return new RegExp('\\b' + field + '\\b').test(text || '');
    }

    /** How each kind of record uses the field: fills in d.use, d.when, d.name and d.lines; false drops the row. */
    var USE_DESCRIBERS = {
        dictionary: function(d) {
            var row = d.row;
            var parts = [row.internal_type + (row.max_length ? ' (' + row.max_length + ')' : '')];
            if (row.reference) parts.push('reference to ' + row.reference);
            if (row.default_value) parts.push('default: ' + row.default_value);
            if (row.virtual === 'true' && row.calculation) parts.push('calculated');
            if (row.mandatory === 'true') parts.push('mandatory');
            if (row.read_only === 'true') parts.push('read-only');
            if (row.dependent) parts.push('depends on ' + row.dependent);
            if (row.reference_qual) parts.push('qualifier: ' + row.reference_qual);
            d.when = parts.join(' · ');
            d.name = row.column_label + ' on ' + row.name;
            d.use = row.default_value || (row.virtual === 'true' && row.calculation) ? 'sets' : 'defines';
        },
        override: function(d) {
            var row = d.row;
            d.use = row.default_value_override === 'true' || row.calculation_override === 'true' ? 'sets' : 'controls';
            d.name = 'Override on ' + row.name;
            d.when = [
                row.default_value_override === 'true' ? 'default: ' + row.default_value : '',
                row.mandatory_override === 'true' ? 'mandatory: ' + row.mandatory : '',
                row.read_only_override === 'true' ? 'read-only: ' + row.read_only : '',
                row.reference_qual_override === 'true' ? 'qualifier' : ''
            ].filter(Boolean).join(' · ');
        },
        br: function(d) {
            var row = d.row;
            if (templateSets(row.template, d.field)) {
                d.use = 'sets';
                d.lines.push({ line: 0, text: 'Set field values: ' + row.template });
            }
            d.fromCode(row.script);
            var inCondition = conditionNames(row.filter_condition, d.field) || namesField(row.condition, d.field);
            if (!d.use && inCondition) d.use = 'reads';
            if (inCondition) d.lines.push({ line: 0, text: 'Condition: ' + (row.filter_condition || row.condition) });
            var ops = [row.action_insert === 'true' ? 'insert' : '', row.action_update === 'true' ? 'update' : '', row.action_delete === 'true' ? 'delete' : '', row.action_query === 'true' ? 'query' : ''].filter(Boolean).join('/');
            d.when = row.when + (ops ? ' ' + ops : '') + ' · order ' + row.order + ' · on ' + row.collection;
        },
        cs: function(d) {
            var row = d.row;
            d.fromCode(row.script, 'client');
            if (row.type === 'onChange' && row.field === d.field) {
                if (!d.use) d.use = 'reads';
                d.lines.unshift({ line: 0, text: 'Runs when ' + d.field + ' changes' });
            }
            d.when = row.type + (row.field ? ' of ' + row.field : '') + ' · on ' + row.table + (row.ui_type === '1' ? ' · mobile' : row.ui_type === '10' ? ' · all' : '');
        },
        uipa: function(d) {
            var row = d.row;
            d.name = row['ui_policy.short_description'] || row.ui_policy;
            d.inactive = row['ui_policy.active'] === 'false';
            var effects = [];
            if (row.mandatory && row.mandatory !== 'ignore') effects.push('mandatory ' + row.mandatory);
            if (row.visible && row.visible !== 'ignore') effects.push('visible ' + row.visible);
            if (row.disabled && row.disabled !== 'ignore') effects.push('read-only ' + row.disabled);
            if (row.cleared === 'true') effects.push('cleared');
            if (row.value_action === 'set_value') effects.push('value set to ' + row.value);
            d.use = row.value_action === 'set_value' || row.cleared === 'true' ? 'sets' : 'controls';
            d.when = effects.join(' · ') + (row['ui_policy.conditions'] ? ' · when ' + row['ui_policy.conditions'] : '');
        },
        uip: function(d) {
            var row = d.row;
            d.fromCode(row.script_true, 'client');
            d.fromCode(row.script_false, 'client');
            if (conditionNames(row.conditions, d.field)) {
                if (!d.use) d.use = 'reads';
                d.lines.push({ line: 0, text: 'Condition: ' + row.conditions });
            }
        },
        dp: function(d) {
            var row = d.row;
            d.name = row['sys_data_policy.short_description'] || row.sys_data_policy;
            d.use = 'controls';
            d.when = [row.mandatory && row.mandatory !== 'ignore' ? 'mandatory ' + row.mandatory : '', row.disabled && row.disabled !== 'ignore' ? 'read-only ' + row.disabled : ''].filter(Boolean).join(' · ')
                + ' · also on imports, web services and the server';
        },
        uia: function(d) {
            var row = d.row;
            d.fromCode(row.script);
            d.fromCode(row.client_script_v2, 'client');
            if (!d.use && namesField(row.condition, d.field)) {
                d.use = 'reads';
                d.lines.push({ line: 0, text: 'Condition: ' + row.condition });
            }
            d.when = 'on ' + row.table;
        },
        acl: function(d) {
            d.use = 'controls';
            d.when = d.row.operation + (d.row.advanced === 'true' ? ' · script' : '') + (d.row.condition ? ' · condition' : '');
        },
        template: function(d) {
            if (templateSets(d.row.template, d.field)) d.use = 'sets';
            d.when = 'on ' + d.row.table;
        },
        transform: function(d) {
            var row = d.row;
            d.use = 'sets';
            d.name = row['map.name'] || row.map;
            d.when = row.use_source_script === 'true' ? 'from a source script' : 'from ' + row.source_field + (row.coalesce === 'true' ? ' · coalesce' : '');
        },
        transform_script: function(d) {
            d.fromCode(d.row.script);
            d.name = (d.row['map.name'] || d.row.map) + ' (' + d.row.when + ')';
        },
        si: function(d) {
            // Only script includes that open a GlideRecord on the table or a parent.
            if (!new RegExp('Glide(?:Record|RecordSecure|Aggregate)\\s*\\(\\s*[\'"](?:' + d.tables.join('|') + ')[\'"]').test(d.row.script || '')) return false;
            d.fromCode(d.row.script);
            d.when = d.row.api_name || '';
            return true;
        },
        notification: function(d) {
            if (conditionNames(d.row.condition, d.field)) d.use = 'reads';
            d.when = 'condition';
        }
    };

    var USE_ORDER = ['sets', 'controls', 'reads', 'defines'];
    var USE_LABEL = { sets: 'Sets the value', controls: 'Controls it (mandatory, visible, read-only, access)', reads: 'Reads it or reacts to it', defines: 'Definition' };
    var USE_PILL = { sets: 'Sets', controls: 'Controls', reads: 'Reads', defines: 'Defines' };

    function drawFieldUses(panel, output, table, field, tables, results) {
        var uses = [];
        var unreadable = [];
        var capped = [];
        results.forEach(function(r) {
            if (r.unreadable) { unreadable.push(r.search.label); return; }
            if (r.rows.length >= WHO_LIMIT) capped.push(r.search.label);
            r.rows.forEach(function(row) {
                var use = describeUse(r.search, row, field, tables);
                if (use) uses.push(use);
            });
        });
        var definition = uses.filter(function(u) { return u.table === 'sys_dictionary'; });
        setStatus(panel, table + '.' + field + (tables.length > 1 ? ' (with ' + tables.slice(1).join(', ') + ')' : '') + ': ' + uses.length + ' place' + (uses.length === 1 ? '' : 's')
            + (definition.length ? '' : '. No such field in the dictionary of these tables')
            + (capped.length ? '. Only the first ' + WHO_LIMIT + ' of: ' + capped.join(', ') : '') + '. Flows are not searched.' + couldNotRead(unreadable), !definition.length || unreadable.length > 0);
        if (!uses.length) { output.appendChild(h('div', { class: 'iau-d-empty', 'data-iau-d-empty': '' }, unreadable.length ? 'Not complete: nothing found in what could be read.' : 'Nothing found.')); return; }
        USE_ORDER.forEach(function(kind) {
            var list = uses.filter(function(u) { return u.use === kind; });
            if (!list.length) return;
            list.sort(function(a, b) { return (a.inactive ? 1 : 0) - (b.inactive ? 1 : 0) || a.label.localeCompare(b.label) || String(a.name).localeCompare(String(b.name)); });
            output.appendChild(h('h2', { class: 'iau-d-section', 'data-iau-d-use': kind }, USE_LABEL[kind] + ' (' + list.length + ')'));
            output.appendChild(h('table', { class: 'iau-d-table' },
                h('tr', {}, h('th', {}, 'What'), h('th', {}, 'Name'), h('th', {}, 'When and how'), h('th', {}, 'Where in the code')),
                list.map(function(u) {
                    return h('tr', { 'data-iau-d-row': u.table, style: u.inactive ? 'opacity:.55' : null },
                        h('td', {}, h('span', { class: 'iau-d-pill ' + u.use }, USE_PILL[u.use]), ' ', u.label, u.inactive ? ' (inactive)' : ''),
                        h('td', {}, link(String(u.name), recordLink(u.table, u.sys_id))),
                        h('td', {}, u.when || ''),
                        h('td', {}, u.lines.map(function(l) { return h('div', { class: 'iau-d-meta' }, (l.line ? 'line ' + l.line + ': ' : '') + l.text); })));
                })));
        });
    }

    return {
        maskCode: maskCode,
        lintScript: lintScript,
        LINT_RULES: LINT_RULES,
        SCRIPT_TABLES: SCRIPT_TABLES,
        LOG_RULES: LOG_RULES,
        signatureOf: signatureOf,
        classifyMessage: classifyMessage,
        JS_RULES: JS_RULES,
        STYLE_DEFAULTS: STYLE_DEFAULTS,
        ECMA_VERSIONS: ECMA_VERSIONS,
        allRules: allRules,
        isThirdPartyLibrary: isThirdPartyLibrary,
        leftOutReason: leftOutReason,
        cleanLintConfig: cleanLintConfig,
        mergeLintConfig: mergeLintConfig,
        ecmaOf: ecmaOf,
        ruleOf: ruleOf,
        applyEdits: applyEdits,
        analyzeLogEntries: analyzeLogEntries,
        scriptLocation: scriptLocation,
        classifyFieldUse: classifyFieldUse,
        conditionNames: conditionNames,
        templateSets: templateSets,
        DOC_REFS: DOC_REFS,
        LINT_REFS: LINT_REFS,
        LOG_REFS: LOG_REFS,
        docLinks: docLinks,
        SECURITY_SETTINGS: SECURITY_SETTINGS,
        evaluateSecuritySettings: evaluateSecuritySettings,
        durationSeconds: durationSeconds,
        PRACTICE_CHECKS: PRACTICE_CHECKS,
        checkCode: checkCode,
        scriptTableOf: scriptTableOf,
        scriptKind: scriptKind,
        /** Shared with the Releases page (iau_releases.js), so both look and work alike. */
        ui: { h: h, link: link, recordLink: recordLink, checkAnswer: checkAnswer, getJson: getJson, sendJson: sendJson, readTable: readTable, paletteTheme: paletteTheme, STYLE: STYLE },
        startPage: startPage
    };
});
