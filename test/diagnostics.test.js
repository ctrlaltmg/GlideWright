'use strict';
/**
 * The Diagnostics page's rules, without an instance: the linter, the log grouping and the
 * field-use classification (src/client/iau_diagnostics.js also works as a CommonJS module).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const D = require('../src/client/iau_diagnostics.js');

/** The ServiceNow rules found (the JavaScript and readability rules are tested on their own). */
const rules = (code, options) => D.lintScript(code, options).findings.filter((f) => f.category === 'servicenow').map((f) => f.rule);
/** Every rule found, with its line: "rule:line". */
const all = (code, options) => D.lintScript(code, options).findings.map((f) => f.rule + ':' + f.line);
const fixed = (code, options) => D.applyEdits(code, D.lintScript(code, options).findings.filter((f) => f.edits).flatMap((f) => f.edits));

test('comments, strings and regular expressions are masked, positions kept', () => {
    const code = "var a = 'gs.log(1)'; // current.update()\n/* eval(x) */ var r = /new GlideRecord\\(/; b = 4 / 2;";
    const { masked, plain } = D.maskCode(code);
    assert.equal(masked.length, code.length);
    assert.equal(masked.split('\n').length, 2);
    assert.ok(!masked.includes('gs.log') && !masked.includes('current.update') && !masked.includes('eval') && !masked.includes('GlideRecord'));
    assert.ok(plain.includes("'gs.log(1)'") && !plain.includes('current.update'));
    assert.ok(masked.includes('4 / 2'));
    assert.deepEqual(rules(code), []);
});

test('current.update() in a before business rule is an error, in an after rule a warning', () => {
    const code = "current.state = 2;\ncurrent.update();";
    const before = D.lintScript(code, { table: 'sys_script', when: 'before' }).findings;
    assert.equal(before[0].rule, 'current-update');
    assert.equal(before[0].severity, 'error');
    assert.equal(before[0].line, 2);
    assert.equal(D.lintScript(code, { table: 'sys_script', when: 'after' }).findings[0].severity, 'warning');
    assert.deepEqual(rules(code, { table: 'sys_script', when: 'display' }), []);
    assert.deepEqual(rules(code, { table: 'sys_ui_action' }), [], 'UI actions save with current.update()');
});

test('queries inside loops, but not do-while tails or code after a loop', () => {
    const loop = "var gr = new GlideRecord('incident');\ngr.addActiveQuery();\ngr.query();\nwhile (gr.next()) {\n  var u = new GlideRecord('sys_user');\n  u.get(gr.getValue('caller_id'));\n}";
    assert.ok(rules(loop).includes('query-in-loop'));
    const each = "ids.forEach(function(id) { var g = new GlideRecord('task'); g.get(id); });";
    assert.ok(rules(each).includes('query-in-loop'));
    const after = "if (x) { y(); }\nwhile (i < 3) i++;\nvar g = new GlideRecord('task');\ng.addQuery('active', true);\ng.query();";
    assert.ok(!rules(after).includes('query-in-loop'));
    const doWhile = "do { i++; } while (i < 3);\nvar g = new GlideRecord('task'); g.setLimit(1); g.query();";
    assert.ok(!rules(doWhile).includes('query-in-loop'));
});

test('GlideElement pitfalls: pushing a field object, comparing it with ===', () => {
    const code = "var ids = [];\nvar gr = new GlideRecord('incident');\ngr.addActiveQuery();\ngr.query();\nwhile (gr.next()) {\n  ids.push(gr.sys_id);\n  if (gr.state === '2') {}\n  ids.push(gr.getValue('sys_id'));\n}";
    const found = D.lintScript(code).findings;
    assert.deepEqual(found.filter((f) => f.rule === 'glide-element-copy').map((f) => f.line), [6]);
    assert.deepEqual(found.filter((f) => f.rule === 'glide-element-strict').map((f) => f.line), [7]);
    assert.ok(rules("if (current.priority === '1') {}").includes('glide-element-strict'));
    assert.deepEqual(rules("if (current.getValue('priority') === '1') {}"), []);
});

test('query rules: unfiltered, single row, getRowCount, unchecked get, deleteMultiple', () => {
    assert.ok(rules("var gr = new GlideRecord('incident'); gr.query(); while (gr.next()) {}").includes('unfiltered-query'));
    assert.ok(!rules("var gr = new GlideRecord('incident'); gr.addQuery('active', true); gr.query();").includes('unfiltered-query'));
    assert.ok(rules("var gr = new GlideRecord('incident'); gr.addQuery('number', n); gr.query(); if (gr.next()) {}").includes('single-row-no-limit'));
    assert.ok(!rules("var gr = new GlideRecord('incident'); gr.addQuery('number', n); gr.setLimit(1); gr.query(); if (gr.next()) {}").includes('single-row-no-limit'));
    assert.ok(rules("var gr = new GlideRecord('incident'); gr.addActiveQuery(); gr.query(); var n = gr.getRowCount();").includes('get-row-count'));
    assert.ok(rules("var gr = new GlideRecord('incident');\ngr.get(id);\ngr.setValue('state', 2);").includes('get-unchecked'));
    assert.ok(!rules("var gr = new GlideRecord('incident');\nif (gr.get(id)) gr.update();").includes('get-unchecked'));
    const wipe = rules("var gr = new GlideRecord('sys_user_has_role');\ngr.deleteMultiple();");
    assert.ok(wipe.includes('multiple-unfiltered'));
    assert.ok(!rules("var gr = new GlideRecord('x'); gr.addQuery('a', 1); gr.deleteMultiple();").includes('multiple-unfiltered'));
});

test('literals, eval, logging and empty catch blocks', () => {
    const found = rules("var id = '9d385017c611228701d22104cc95c371';\nvar u = 'https://acme.service-now.com/x';\neval(s);\ntry { a(); } catch (e) {}\ngs.log('x');\ngs.sleep(1000);\ngr.setWorkflow(false);\ndebugger;\nconsole.log(1);", { scoped: true });
    for (const rule of ['hardcoded-sys-id', 'hardcoded-instance-url', 'eval', 'empty-catch', 'gs-log', 'gs-sleep', 'set-workflow-false', 'debugger', 'console-server']) {
        assert.ok(found.includes(rule), rule);
    }
    assert.equal(D.lintScript("gs.log('x');", { scoped: true }).findings[0].severity, 'error');
    // gs.log is a valid API in the global scope: nothing to report there.
    assert.deepEqual(rules("gs.log('x');", { scoped: false }), []);
    assert.equal(fixed("gs.log('x', 'Src');", { scoped: true }), "gs.info(('Src') + \": \" + ('x'));");
});

test('client script rules', () => {
    const code = "function onChange(control, oldValue, newValue, isLoadingX) {\n  var gr = new GlideRecord('sys_user');\n  var c = g_form.getReference('caller_id');\n  document.getElementById('x').style.display = 'none';\n  alert('hi');\n  gs.info('x');\n  ga.getXMLWait();\n}";
    const found = rules(code, { kind: 'client', type: 'onChange' });
    for (const rule of ['client-glide-record', 'get-reference-sync', 'client-dom', 'client-alert', 'client-gs', 'get-xml-wait', 'onchange-is-loading']) {
        assert.ok(found.includes(rule), rule);
    }
    const good = "function onChange(control, oldValue, newValue, isLoading) {\n  if (isLoading || newValue === '') return;\n  g_form.getReference('caller_id', function(u) { g_form.setValue('location', u.location); });\n}";
    assert.deepEqual(rules(good, { kind: 'client', type: 'onChange' }), []);
    assert.ok(!rules("var gr = new GlideRecord('x'); gr.addQuery('a', 1); gr.query();").includes('client-glide-record'), 'server code may use GlideRecord');
});

test('tables and fields named in queries are reported for the instance check', () => {
    const { references } = D.lintScript("var gr = new GlideRecord('incident');\ngr.addQuery('caused_by', x);\ngr.addQuery('caller_id.name', y);\ngr.orderByDesc('sys_created_on');\ngr.query();");
    assert.deepEqual(references.map((r) => r.table + '.' + (r.field || '') + '@' + r.line), ['incident.@1', 'incident.caused_by@2', 'incident.caller_id@3', 'incident.sys_created_on@4']);
});

test('log entries: grouped by error, copies from the servlet listener folded in, ranked', () => {
    const groups = D.analyzeLogEntries([
        { message: 'Invalid query detected, please check logs for details [Unknown field caused_by in table incident]', source: 'QueryEventLogger', level: 'warning', created: '2026-12-20 10:00:00' },
        { message: 'Invalid query detected, please check logs for details [Unknown field caused_by in table incident]', source: 'QueryEventLogger', level: 'warning', created: '2026-12-20 11:00:00' },
        { message: 'com.glide.script.RhinoEcmaError: "KMOpenPromptUtils" is not defined.\n   sysauto_script.0123456789abcdef0123456789abcdef.script : Line(3) column(0)', source: 'Evaluator', level: 'warning', created: '2026-12-20 09:00:00' },
        { message: 'UADownloader-ua_blocking: Download request failed due to possible credential error, status code = 401: no thrown error', source: 'com.glide.ui.ServletErrorListener', level: 'error' },
        { message: 'Download request failed due to possible credential error, status code = 401', source: 'UADownloader-ua_blocking', level: 'error' },
        { message: 'Something nobody knows 42', source: 'x', level: 'error' }
    ]);
    assert.deepEqual(groups.map((g) => g.rule), ['script-not-defined', 'invalid-query', 'other-error', 'platform-usage-analytics']);
    const script = groups[0];
    assert.equal(script.level, 'critical');
    assert.equal(script.title, 'Script error: KMOpenPromptUtils is not defined');
    assert.deepEqual(script.location, { table: 'sysauto_script', sys_id: '0123456789abcdef0123456789abcdef', field: 'script', line: 3 });
    const query = groups[1];
    assert.equal(query.count, 2);
    assert.equal(query.first, '2026-12-20 10:00:00');
    assert.equal(query.last, '2026-12-20 11:00:00');
    assert.deepEqual(query.field, { table: 'incident', field: 'caused_by' });
    assert.equal(groups[3].count, 1, 'the listener copy is folded into the original');
    assert.equal(groups[3].platform, true);
});

test('signatures ignore ids, numbers, times and emails', () => {
    assert.equal(D.signatureOf('INC0012345 for a@b.com at 2026-12-20 10:00:00 id 0123456789abcdef0123456789abcdef'),
        D.signatureOf('INC0099999 for c@d.org at 2025-01-01 00:00:01 id fedcba9876543210fedcba9876543210'));
    assert.equal(D.scriptLocation('getEventTarget() called with invalid record reference: incident.0123456789abcdef0123456789abcdef for event'), null, 'only script records are locations');
});

test('field use: sets, controls, reads, or no real match', () => {
    assert.equal(D.classifyFieldUse("current.state = 6;", 'state').use, 'sets');
    assert.equal(D.classifyFieldUse("gr.setValue('state', 6);", 'state').use, 'sets');
    assert.equal(D.classifyFieldUse("g_form.setMandatory('state', true);", 'state').use, 'controls');
    assert.equal(D.classifyFieldUse("if (current.state == 6) x();", 'state').use, 'reads');
    assert.equal(D.classifyFieldUse("var statement = 1; // state = 2", 'state').use, null);
    const both = D.classifyFieldUse("if (current.state == 6)\n  current.state = 7;", 'state');
    assert.equal(both.use, 'sets');
    assert.equal(both.lines[0].line, 2, 'the line that sets it comes first');
    assert.ok(D.conditionNames('active=true^state=6^EQ', 'state'));
    assert.ok(!D.conditionNames('active=true^substate=6', 'state'));
    assert.ok(D.templateSets('priority=1^state=2', 'state'));
    assert.ok(!D.templateSets('substate=2', 'state'));
});

test('specific rules win over the generic script error; copies that differ deep inside are one group', () => {
    assert.equal(D.classifyMessage('com.glide.script.RhinoEcmaError: "sn_atf_tg" is not defined.').rule, 'missing-servicenow-app');
    assert.equal(D.classifyMessage('com.glide.script.RhinoEcmaError: "sn_atf_tg" is not defined.').platform, true);
    assert.equal(D.classifyMessage('FAILED TRYING TO EXECUTE ON CONNECTION glide.2 (connpid=1): INSERT INTO sys_metadata ... at org.mozilla.javascript').rule, 'database');
    assert.equal(D.classifyMessage('org.mozilla.javascript.JavaScriptException: java.util.ConcurrentModificationException').rule, 'java-exception');
    const head = 'JavaScript evaluation error on:\nsc_req_item_stageGetChoices()\n Stack trace:\n\tat sys_script.8a88819bc611227800af8eaaa932544e:65 (sc_req_item_stageGetChoices)\n\tat <refname>:1\nRoot cause of JavaScriptException: java.util.ConcurrentModificationException \n: java.util.ConcurrentModificationException: ';
    const groups = D.analyzeLogEntries([{ message: head + 'java.base/java.util.ArrayList$Arr...', level: 'error' }, { message: head + 'java.base/java.util.ArrayList.sort...', level: 'error' }]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].count, 2);
    assert.deepEqual(groups[0].location, { table: 'sys_script', sys_id: '8a88819bc611227800af8eaaa932544e', field: '', line: 65 });
});

test('field use: plain objects and client code do not count as setting the field; commented catch blocks are fine', () => {
    assert.equal(D.classifyFieldUse("var result = {}; result.state = 'x';", 'state').use, 'reads');
    assert.equal(D.classifyFieldUse("var inc = new GlideRecord('incident'); inc.state = 6;", 'state').use, 'sets');
    assert.equal(D.classifyFieldUse("incidentGr.state = 6;", 'state').use, 'sets');
    assert.equal(D.classifyFieldUse("values.state = g_form.getChoice('state', '7');", 'state', { kind: 'client' }).use, 'reads');
    assert.equal(D.classifyFieldUse("g_form.setValue('state', 6);", 'state', { kind: 'client' }).use, 'sets');
    assert.deepEqual(rules("try { a(); } catch (e) { /* not readable here */ }"), []);
    assert.deepEqual(rules("var user = new GlideRecord('sys_user');\nuser.get(id);\nfunction f() { var user = { sysId: 1 }; return user.sysId === 1; }").filter((r) => r === 'glide-element-strict'), []);
});

test('docs links: every rule points to known pages, and every page is a docs path', () => {
    Object.keys(D.LINT_RULES).forEach((id) => assert.ok(D.LINT_REFS[id] && D.LINT_REFS[id].length, 'lint rule without docs: ' + id));
    const keys = Object.keys(D.DOC_REFS);
    Object.values(D.LINT_REFS).concat(Object.values(D.LOG_REFS)).flat().forEach((k) => assert.ok(keys.includes(k), 'unknown docs key ' + k));
    Object.values(D.DOC_REFS).forEach(([title, path]) => {
        assert.ok(title);
        assert.match(path, /^[a-z][\w-]*(\/[\w.-]+)+$/);
    });
    const finding = D.lintScript("var gr = new GlideRecord('incident'); gr.query(); while (gr.next()) { var c = new GlideRecord('task'); c.query(); }", { kind: 'server' }).findings.find((f) => f.rule === 'query-in-loop');
    assert.equal(finding.refs[0].url, 'https://www.servicenow.com/docs/r/api-reference/scripts/c_UsingGlideRecordToQueryTables.html');
    assert.ok(D.classifyMessage('com.glide.script.RhinoEcmaError: "Foo" is not defined.').refs.length > 0);
});

test('security settings: generated from the docs, compared with the instance values and the built-in values', () => {
    assert.ok(D.SECURITY_SETTINGS.length > 100);
    D.SECURITY_SETTINGS.forEach((s) => {
        assert.match(s[0], /^[\w.-]+$/);
        assert.ok(['true', 'false'].includes(s[1]));
        assert.ok(['critical', 'high', 'medium', 'low'].includes(s[3]));
    });
    const settings = [
        ['glide.a', 'true', 'true', 'high', 'p/a', 'A'],
        ['glide.b', 'true', 'false', 'medium', 'p/b', 'B'],
        ['glide.c', 'false', '', 'critical', 'p/c', 'C'],
        ['sn_plugin.d', 'true', 'false', 'low', 'p/d', 'D']
    ];
    const out = D.evaluateSecuritySettings(settings, { 'glide.a': { value: 'TRUE ', sys_id: '1' }, 'glide.c': { value: 'true', sys_id: '3' } });
    // a: set as recommended; b: not set, built-in value differs; c: set to the wrong value; d: plugin property, not set: skipped.
    assert.deepEqual(out.map((d) => [d.prop, d.actual, d.set]), [['glide.c', 'true', true], ['glide.b', 'false', false]]);
    assert.equal(out[0].url, 'https://www.servicenow.com/docs/r/p/c.html');
});

test('best practices: durations and checks', () => {
    assert.equal(D.durationSeconds('1970-01-01 00:01:00'), 60);
    assert.equal(D.durationSeconds('1970-01-02 00:00:10'), 86410);
    assert.ok(Number.isNaN(D.durationSeconds('')));
    const ids = D.PRACTICE_CHECKS.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    D.PRACTICE_CHECKS.forEach((c) => {
        assert.ok(c.title && c.why && c.fix && typeof c.run === 'function', c.id);
        (c.refs || []).forEach((k) => assert.ok(D.DOC_REFS[k], c.id + ': ' + k));
    });
});

test('the palette offers the code check on every table the linter knows', () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'client', 'iau_command_palette.js'), 'utf8');
    const block = source.slice(source.indexOf('const CHECKABLE_TABLES'), source.indexOf(']);', source.indexOf('const CHECKABLE_TABLES')));
    const tables = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    Object.keys(D.SCRIPT_TABLES).forEach((t) => assert.ok(tables.includes(t), 'missing ' + t));
});

test('the app\'s own script-run audit lines are recognised, not reported as unknown warnings', () => {
    const c = D.classifyMessage('[Instance Admin Utilities] Script run by admin in scope global:\ngs.info(1);', '1');
    assert.equal(c.rule, 'iau-script-run-audit');
    assert.equal(c.platform, true);
    assert.equal(c.level, 'low');
    assert.match(c.title, /audit trail/);
});

test('every log rule and every lint rule links to at least one ServiceNow docs page', () => {
    for (const [key, ref] of Object.entries(D.DOC_REFS)) assert.ok(ref[0] && ref[1] && !ref[1].startsWith('/'), key);
    for (const keys of Object.values(D.LINT_REFS)) for (const k of keys) assert.ok(D.DOC_REFS[k], k);
    for (const keys of Object.values(D.LOG_REFS)) for (const k of keys) assert.ok(D.DOC_REFS[k], k);
});

test('DOM access is reported in form client scripts, not in UI scripts or widgets', () => {
    const code = "var el = document.getElementById('x');";
    assert.deepEqual(rules(code, { kind: 'client', table: 'sys_script_client' }), ['client-dom']);
    assert.deepEqual(rules(code, { kind: 'client', table: 'sys_ui_script' }), []);
    assert.deepEqual(rules(code, { kind: 'client', table: 'sp_widget' }), []);
});

/* ---------- JavaScript and readability rules (parsed with acorn) ---------- */

test('ES5 scripts: newer syntax is reported with the feature and the setting that allows it', () => {
    const f = D.lintScript('var a = 1;\nconst b = () => a;', { ecma: 5 }).findings;
    assert.deepEqual(f.map((x) => x.rule), ['es-version']);
    assert.equal(f[0].line, 2);
    assert.match(f[0].detail, /const/);
    assert.ok(f[0].refs.some((r) => r.url.includes('set-es12-mode-scripts')));
    assert.deepEqual(D.lintScript('const b = () => 1;', { ecma: 2021 }).findings.filter((x) => x.rule === 'es-version'), []);
    const broken = D.lintScript('var a = ;', { ecma: 2021 }).findings;
    assert.equal(broken[0].rule, 'syntax-error');
    assert.match(broken[0].detail, /Unexpected token/);
});

test('version rules only when the version is known: var and let in ES2021, inner functions in ES5', () => {
    assert.ok(!all('var a = 1; a++;').some((r) => r.startsWith('no-var')));
    assert.ok(all('var a = 1; a++;', { ecma: 2021 }).includes('no-var:1'));
    assert.ok(all('let a = 1; gs.info(a);', { ecma: 2021 }).includes('prefer-const:1'));
    assert.ok(!all('let a = 1; a = 2; gs.info(a);', { ecma: 2021 }).some((r) => r.startsWith('prefer-const')));
    assert.equal(fixed('let a = 1;\ngs.info(a);', { ecma: 2021 }), 'const a = 1;\ngs.info(a);');
    assert.ok(all('if (x) {\n  function f() {}\n  f();\n}', { ecma: 5 }).includes('no-inner-declarations:2'));
    // The spec reference follows the version.
    const eq = (v) => D.lintScript('if (a == 1) {}', { ecma: v }).findings.find((x) => x.rule === 'eqeqeq').refs.map((r) => r.url).join(' ');
    assert.match(eq(5), /262\.ecma-international\.org\/5\.1\/#sec-11\.9\.6/);
    assert.match(eq(2021), /262\.ecma-international\.org\/12\.0\/#sec-strict-equality-comparison/);
});

test('== is fixed to === only when both sides always have the same type; == null is allowed', () => {
    assert.equal(fixed("if (typeof a == 'string') {}", {}), "if (typeof a === 'string') {}");
    assert.equal(fixed('if (a == 1) {}', {}), 'if (a == 1) {}', 'a may be "1"');
    const glide = D.lintScript("if (gr.state == '2') { x(); }").findings.find((x) => x.rule === 'eqeqeq');
    assert.equal(glide.edits, null);
    assert.match(glide.detail, /GlideRecord field/);
    assert.ok(!all('if (a == null) {}').some((r) => r.startsWith('eqeqeq')));
});

test('correctness rules from the parsed code', () => {
    const code = [
        'var o = { a: 1, a: 2 };',              // 1 no-dupe-keys
        'if (x = 1) { y(); }',                  // 2 no-cond-assign
        'if (n === NaN) { y(); }',              // 3 use-isnan
        'if (typeof s === "strng") { y(); }',   // 4 valid-typeof
        'var p = parseInt(t);',                 // 5 radix
        'var w = new String(t);',               // 6 no-new-wrappers
        'throw "failed";'                       // 7 no-throw-literal
    ].join('\n');
    const found = all(code);
    for (const r of ['no-dupe-keys:1', 'no-cond-assign:2', 'use-isnan:3', 'valid-typeof:4', 'radix:5', 'no-new-wrappers:6', 'no-throw-literal:7']) assert.ok(found.includes(r), r);
    assert.ok(!all('while ((m = re.exec(t))) { y(); }').some((r) => r.startsWith('no-cond-assign')), 'extra parentheses mean the assignment is meant');
    assert.equal(fixed('var p = parseInt(t);'), 'var p = parseInt(t, 10);');
    assert.equal(fixed('if (n !== NaN) { y(); }'), 'if (!isNaN(n)) { y(); }');
    assert.equal(fixed('var w = new String(t);'), 'var w = String(t);');
});

test('switch, unreachable code, empty blocks and constant conditions', () => {
    const code = 'function f(v) {\n  switch (v) {\n    case 1:\n      a();\n    case 2:\n      b();\n      break;\n    case 1:\n      c();\n  }\n  return 1;\n  d();\n}\nf(1);\nif (true) { e(); }\nif (v) {}';
    const found = all(code);
    for (const r of ['no-fallthrough:5', 'no-duplicate-case:8', 'no-unreachable:12', 'no-constant-condition:15', 'no-empty:16']) assert.ok(found.includes(r), r + ' in ' + found.join(' '));
    assert.ok(!all('switch (v) {\n  case 1:\n    a();\n    // falls through\n  case 2:\n    b();\n}').some((r) => r.startsWith('no-fallthrough')));
    assert.ok(!all('while (true) { if (x()) break; }').some((r) => r.startsWith('no-constant-condition')));
    assert.ok(!all('if (v) {\n  // nothing to do yet\n}').some((r) => r.startsWith('no-empty')));
});

test('scope rules: implicit globals, unused names, redeclared vars; platform names are allowed', () => {
    const found = all('function f() {\n  total = 1;\n  var unused = 2;\n  var a = 1;\n  var a = 2;\n  return a;\n}\nf();');
    for (const r of ['no-implicit-global:2', 'no-unused-vars:3', 'no-redeclare:5']) assert.ok(found.includes(r), r + ' in ' + found.join(' '));
    // answer (conditions, ACLs) and data (widgets) are read by the platform after the script.
    assert.ok(!all('answer = true;\ndata.x = 1;').some((r) => r.startsWith('no-implicit-global')));
    // Top-level names are entry points (onLoad, onChange, script includes): not unused.
    assert.ok(!all('function onLoad() {}\nvar MyUtil = Class.create();').some((r) => r.startsWith('no-unused-vars')));
    // Parameters may be unused (the platform passes them all).
    assert.ok(!all('function onChange(control, oldValue, newValue, isLoading) { if (isLoading) return; }').some((r) => r.startsWith('no-unused-vars')));
});

test('business rules: code outside the executeRule function is reported, the template is not', () => {
    assert.ok(all('var x = 1;\nfunction run() {}\nrun();', { table: 'sys_script' }).includes('br-global-scope:1'));
    assert.ok(!all('(function executeRule(current, previous) {\n  var x = 1;\n  gs.info(x);\n})(current, previous);', { table: 'sys_script' }).some((r) => r.startsWith('br-global-scope')));
});

test('readability: trailing spaces, mixed and inconsistent indentation, long lines, empty lines, semicolons', () => {
    const code = 'function f() {\n    var a = 1;  \n \tvar b = 2;\n\tvar c = 3;\n    return a + b + c\n}\n\n\n\nf();';
    const found = all(code);
    for (const r of ['no-trailing-spaces:2', 'no-mixed-spaces-and-tabs:3', 'indent-style:4', 'semi:5', 'no-multiple-empty-lines:9']) assert.ok(found.includes(r), r + ' in ' + found.join(' '));
    assert.equal(fixed(code), 'function f() {\n    var a = 1;\n    var b = 2;\n    var c = 3;\n    return a + b + c;\n}\n\n\nf();');
    // Tabs followed by spaces are alignment, not a mix.
    assert.ok(!all('function f() {\n\tvar s = a +\n\t    b;\n\treturn s;\n}\nf();').some((r) => r.startsWith('no-mixed')));
    // The style can be set: 2 spaces wanted, a tab line is reported.
    assert.ok(all('if (a) {\n\tb();\n}', { config: { style: { indent: 'spaces', indentSize: 2 } } }).includes('indent-style:2'));
    assert.ok(all('var s = "' + 'x'.repeat(130) + '";').includes('max-len:1'));
    assert.ok(!all('var s = "' + 'x'.repeat(130) + '";', { config: { style: { maxLen: 200 } } }).some((r) => r.startsWith('max-len')));
});

test('special spaces in code are reported and fixed; inside strings they are left alone', () => {
    assert.ok(all('var a\u00a0= 1;').includes('no-irregular-whitespace:1'));
    assert.equal(fixed('var a\u00a0= 1;'), 'var a = 1;');
    assert.ok(!all('var a = "x\u00a0y";').some((r) => r.startsWith('no-irregular')));
});

test('rule settings: off, another severity, and rules that are off until turned on', () => {
    assert.ok(!all('var a = 1\n', { config: { rules: { semi: 'off' } } }).some((r) => r.startsWith('semi')));
    assert.equal(D.lintScript('var a = 1\n', { config: { rules: { semi: 'error' } } }).findings.find((f) => f.rule === 'semi').severity, 'error');
    assert.ok(!all("var a = 'x';").some((r) => r.startsWith('quotes')));
    assert.equal(fixed("var a = 'x';", { config: { rules: { quotes: 'info' }, style: { quotes: 'double' } } }), 'var a = "x";');
    assert.equal(D.lintScript("var gr = new GlideRecord('incident'); gr.query();", { config: { rules: { 'unfiltered-query': 'off' } } }).findings.filter((f) => f.rule === 'unfiltered-query').length, 0);
});

test('every rule has a title, a reason, what to do, references, and a category', () => {
    for (const { id, category, rule } of D.allRules()) {
        assert.ok(rule.title && rule.why && rule.fix, id);
        assert.ok(['servicenow', 'javascript', 'style'].includes(category), id);
        const refs = category === 'servicenow' ? D.LINT_REFS[id] : rule.refs;
        assert.ok(refs && refs.length, id + ' has references');
    }
});

test('applyEdits applies from the end and skips an edit that overlaps one already applied', () => {
    assert.equal(D.applyEdits('abcdef', [{ start: 0, end: 1, text: 'X' }, { start: 4, end: 6, text: 'YZ' }]), 'XbcdYZ');
    assert.equal(D.applyEdits('abcdef', [{ start: 1, end: 4, text: '-' }, { start: 2, end: 3, text: '+' }]), 'ab+def');
});

test('JavaScript version: the app mode, then the script switch; ES5 in global; none for browser code', () => {
    assert.equal(D.ecmaOf('server', 'es_latest'), 2021);
    assert.equal(D.ecmaOf('server', 'helsinki_es5', true), 2021, 'the ES12 switch of the script');
    assert.equal(D.ecmaOf('server', 'helsinki_es5', false), 5);
    assert.equal(D.ecmaOf('server', 'traditional'), 5, 'Compatibility mode');
    assert.equal(D.ecmaOf('mixed', 'helsinki_es5'), 5);
    assert.equal(D.ecmaOf('server', ''), null, 'unknown: the version rules are not used');
    assert.equal(D.ecmaOf('client', 'es_latest'), null);
    assert.equal(D.ecmaOf('browser', 'es_latest', true), null);
});

test('gs.log in a global script is fine; in a scoped one it is an error with a fix', () => {
    const code = "gs.log('done', 'MyJob');";
    assert.ok(!rules(code, { kind: 'server', scoped: false }).includes('gs-log'));
    const finding = D.lintScript(code, { kind: 'server', scoped: true }).findings.find((f) => f.rule === 'gs-log');
    assert.equal(finding.severity, 'error');
    assert.equal(D.applyEdits(code, finding.edits), "gs.info(('MyJob') + \": \" + ('done'));");
});

test('let and const are an error in an ES5 script and fine in ES2021, where var is a suggestion', () => {
    const code = 'let a = 1;\nconst b = a;\n';
    assert.ok(all(code, { kind: 'server', ecma: 5 }).includes('es-version:1'));
    assert.ok(!all(code, { kind: 'server', ecma: 2021 }).some((r) => r.startsWith('es-version')));
    assert.ok(all('var a = 1;\na = 2;\n', { kind: 'server', ecma: 2021 }).includes('no-var:1'));
    assert.ok(!all('var a = 1;\n', { kind: 'server', ecma: 5 }).some((r) => r.startsWith('no-var')));
});

test('settings: unknown rules and levels are dropped, numbers kept in range, the user\'s win over the team\'s', () => {
    const clean = D.cleanLintConfig({ rules: { semi: 'off', nope: 'error', eqeqeq: 'loud' }, style: { maxLen: '100', indent: 'tabs', quotes: 'backtick', maxDepth: -3, extra: 1 } });
    assert.deepEqual(clean, { rules: { semi: 'off' }, style: { maxLen: 100, indent: 'tabs' } });
    assert.deepEqual(D.cleanLintConfig(null), { rules: {}, style: {} });
    assert.deepEqual(D.cleanLintConfig('{"rules":{}}'), { rules: {}, style: {} }, 'a string is not parsed');
    const merged = D.mergeLintConfig({ rules: { semi: 'off', curly: 'error' }, style: { maxLen: 100 } }, { rules: { semi: 'warning' }, style: { indentSize: 2 } });
    assert.deepEqual(merged, { rules: { semi: 'warning', curly: 'error' }, style: { maxLen: 100, indentSize: 2 } });
});

test('bundled libraries are recognised (license header or minified), app code is not', () => {
    assert.ok(D.isThirdPartyLibrary('/*! lib v1 | @license MIT */\nvar a=1;'));
    assert.ok(D.isThirdPartyLibrary('/*\n * MIT License\n * Permission is hereby granted, free of charge, to any person\n */\n(function(){})();'));
    assert.ok(D.isThirdPartyLibrary('var a=1;'.repeat(1000)), 'minified: very long lines');
    assert.ok(!D.isThirdPartyLibrary("var gr = new GlideRecord('incident');\ngr.query();\n".repeat(200)));
});

test('the scheduled job the platform makes to run ATF suites is left out; other jobs with a sys_id are checked', () => {
    const job = "new global.ScheduledTestProcessor().executeScheduledSuites('0123456789abcdef0123456789abcdef');";
    assert.match(D.leftOutReason('sysauto_script', job), /ATF/);
    assert.equal(D.leftOutReason('sys_script_include', job), '', 'only scheduled scripts');
    const own = job + "\ngs.info('done');";
    assert.equal(D.leftOutReason('sysauto_script', own), '', 'more code than the platform writes: checked');
    assert.ok(D.lintScript(own, { kind: 'server', ecma: 2021 }).findings.some((f) => f.rule === 'hardcoded-sys-id'));
    assert.match(D.leftOutReason('sys_ui_script', '/*! lib | @license MIT */\nvar a=1;'), /bundled/);
});

test('ES12 script include: the top-level var that names it is not flagged, other var is', () => {
    const code = "var Helper = Class.create();\nHelper.prototype = {\n    run: function() {\n        var count = 1;\n        return count;\n    },\n    type: 'Helper'\n};\n";
    const include = D.lintScript(code, { kind: 'server', table: 'sys_script_include', ecma: 2021 }).findings.filter((f) => f.rule === 'no-var');
    assert.deepEqual(include.map((f) => f.line), [4]);
    const rule = D.lintScript(code, { kind: 'server', table: 'sys_script', ecma: 2021 }).findings.filter((f) => f.rule === 'no-var');
    assert.deepEqual(rule.map((f) => f.line), [1, 4], 'elsewhere the top-level var counts too');
});

test('masking: regular expressions with / in a class, escaped quotes and divisions keep the code readable', () => {
    const masked = D.maskCode("var re = /a[/]b\\//g; var s = 'it\\'s // not a comment'; var x = a / b / c; // note");
    assert.ok(!/not a comment/.test(masked.masked), 'string contents blanked');
    assert.ok(/'it\\'s \/\/ not a comment'/.test(masked.plain), 'plain keeps the string');
    assert.ok(/a \/ b \/ c;/.test(masked.masked), 'divisions are not regular expressions');
    assert.ok(!/note/.test(masked.plain), 'comments blanked in both');
    assert.equal(masked.masked.length, masked.plain.length);
});

test('log groups keep their exact entries, other examples, and errors in plugin files count as platform noise', () => {
    const entries = [
        { sys_id: 'a'.repeat(32), message: 'Evaluator: ReferenceError: "Foo" is not defined.\n   script : Line(3)', level: 'error', origin: 'System log' },
        { sys_id: 'b'.repeat(32), message: 'Evaluator: ReferenceError: "Foo" is not defined.\n   script : Line(9)', level: 'error', origin: 'System log' },
        { sys_id: 'c'.repeat(32), message: 'com.glide.script.RhinoEcmaError: syntax error\n   Phase 2 Jelly: plugin://com.glide.dev-studio/ui.jtemplates/x.xml.3 : Line(5)', level: 'error', origin: 'System log' }
    ];
    const groups = D.analyzeLogEntries(entries);
    const foo = groups.find((g) => /Foo/.test(g.sample));
    assert.deepEqual(foo.ids, ['a'.repeat(32), 'b'.repeat(32)]);
    assert.equal(foo.table, 'syslog');
    assert.equal(foo.samples.length, 1, 'the second message is kept as another example');
    assert.equal(foo.platform, false);
    assert.equal(groups.find((g) => /plugin:/.test(g.sample)).platform, true);
});

test('the ECMAScript links point to the section of the version the script runs as', () => {
    const urls = (ecma) => D.lintScript('if (a == 1) {}', { kind: 'server', ecma }).findings.find((f) => f.rule === 'eqeqeq').refs.map((r) => r.url).join(' ');
    assert.match(urls(5), /262\.ecma-international\.org\/5\.1\/#sec-11\.9\.6/);
    assert.match(urls(2021), /262\.ecma-international\.org\/12\.0\/#sec-strict-equality-comparison/);
});

/* ---------- Quick fixes keep what the code does ---------- */

/** Runs code and gives what it returned or threw, and what it logged, as text to compare. */
function outcome(code, values = {}) {
    const logged = [];
    const gs = { info: (message) => logged.push(String(message)), log: (...args) => logged.push(args.length < 2 ? String(args[0]) : args[1] + ': ' + args[0]) };
    let result;
    // Errors come from the sandbox, so they are named, not compared by class.
    try { result = vm.runInNewContext('(function() {' + code + '\n})()', { gs, ...values }); } catch (error) { result = 'throws ' + error.name; }
    return JSON.stringify([typeof result, String(result), logged]);
}
/** Applies every quick fix, as often as the page would offer one. */
function fixAll(code, options) {
    let now = code;
    for (let round = 0; round < 6; round++) {
        const next = fixed(now, options);
        if (next === now) return now;
        now = next;
    }
    assert.fail('the fixes do not come to an end: ' + JSON.stringify(code));
}

test('the == fix never changes a result, whatever the values', () => {
    const sides = ['a', 'b', '1', '"1"', '0', '""', 'true', 'false', '"true"', 'undefined', 'null', 'typeof a', '(typeof b)', '"string"', '"number"', '/x/', '("1")', '-1', '1n', 'a.length'];
    const values = [undefined, null, 0, 1, '0', '1', '', 'true', true, false, NaN, [], [1], { length: 1 }, 'string'];
    let changed = 0;
    for (const left of sides) {
        for (const right of sides) {
            for (const operator of ['==', '!=']) {
                const code = 'return ' + left + ' ' + operator + ' ' + right + ';';
                const after = fixAll(code, { ecma: 2021 });
                if (after === code) continue;
                changed++;
                for (const a of values) for (const b of [1, '1', null]) assert.equal(outcome(after, { a, b }), outcome(code, { a, b }), code);
            }
        }
    }
    assert.ok(changed > 20, 'the fix is still offered: ' + changed);
});

test('the gs.log fix writes the same line, also when the arguments have operators', () => {
    const parts = ["'x'", 'a', 'a + b', 'a - b', 'a ? b : 1', 'a || b', 'a && b', 'a ?? b', 'a, b', '1 + 1', 'a == b', '[a, b].join("-")', '`t`', '() => 1'];
    let changed = 0;
    for (const message of parts.filter((part) => part !== 'a, b')) {
        for (const source of parts.filter((part) => part !== 'a, b')) {
            const code = 'gs.log(' + message + ', ' + source + ');';
            const after = fixAll(code, { scoped: true, ecma: 2021, config: { rules: { eqeqeq: 'off' } } });
            if (after === code) continue;
            changed++;
            assert.ok(!after.includes('gs.log'), after);
            for (const [a, b] of [[5, 2], ['p', 'q'], [null, 'q'], [0, undefined]]) assert.equal(outcome(after, { a, b }), outcome(code, { a, b }), code);
        }
    }
    assert.ok(changed > 80, String(changed));
    // The source is put first: a source that does something would do it too early.
    for (const source of ['next()', 'i++', 'a = 2']) assert.equal(fixAll('gs.log(next(), ' + source + ');', { scoped: true }), 'gs.log(next(), ' + source + ');');
});

test('let becomes const only when nothing writes to it', () => {
    const writes = ['x = 2', 'x += 1', 'x++', '--x', '[x] = [2]', '[[x]] = [[2]]', '[...x] = [2]', '({ x } = { x: 2 })', '({ a: x } = { a: 2 })', '({ x = 3 } = {})', '({ a: { b: x } } = { a: { b: 2 } })', '({ ...x } = { b: 2 })', '(x) = 2', '[x = 5] = []',
        'for (x of [1, 2]) {}', 'for (x in { a: 1 }) {}', 'for ([x] of [[1]]) {}', '(() => { x = 4; })()'];
    for (const write of writes) {
        const code = 'let x = 1;\n' + write + ';\nreturn String(x);';
        const after = fixAll(code, { ecma: 2021 });
        assert.match(after, /^let x/, write);
        assert.equal(outcome(after), outcome(code), write);
    }
    for (const read of ['y = x', '[y] = [x]', '({ a: y = x } = {})', 'y = { x }', 'y = [x]', 'for (y of [x]) {}', 'y[x] = 1', '({ [x]: y } = {})']) {
        const code = 'var y = [];\nlet x = 1;\n' + read + ';\nreturn JSON.stringify(y);';
        const after = fixAll(code, { ecma: 2021 });
        assert.match(after, /const x/, read);
        assert.equal(outcome(after), outcome(code), read);
    }
});

test('formatting fixes leave texts alone and come to an end', () => {
    const tick = '`';
    const texts = [
        'return ' + tick + 'a  \n\t b\n\n\n\n\n  c\u00a0' + tick + ';',
        'return ' + tick + 'a $' + '{' + tick + 'b  \n\t\n\n\n\n c' + tick + '}  \n\tq' + tick + ';',
        "return 'a  \\\n\t b\\\n   c';",
        'if (true) {\n\treturn ' + tick + '\n\n\n\n\tx  \n' + tick + ';  \n}'
    ];
    const styles = [{}, { indent: 'tabs' }, { indent: 'spaces', indentSize: 2 }, { indent: 'spaces', indentSize: 4, maxEmptyLines: 0 }];
    for (const code of texts) {
        for (const style of styles) {
            const after = fixAll(code, { ecma: 2021, config: { style } });
            assert.equal(outcome(after), outcome(code), JSON.stringify(code));
            // Also while the code does not compile, when there is no parser to ask.
            const broken = 'var = ;\n' + code;
            assert.ok(fixAll(broken, { ecma: 2021, config: { style } }).includes(code.includes("'a") ? "a  \\\n\t b" : 'a  \n\t b') || !code.includes('a  \n\t b'), 'broken: ' + JSON.stringify(code));
        }
    }
    const blanks = ['', '\n', '  \n', '\t\n'];
    for (const a of blanks) for (const b of blanks) for (const c of blanks) for (const end of ['', '\n', '  ', 'f();']) for (const style of styles) fixAll('f();\n' + a + b + c + '\n' + end, { config: { style } });
    for (const lead of ['  ', '   ', '    ', '\t', ' \t', '\t  ', '     ']) for (const style of styles) fixAll('if (a) {\n' + lead + 'b();\n}\n', { config: { style } });
});

test('other fixes: only where the result is the same', () => {
    for (const code of ['return typeof new String;', 'return new String("a") + 1;', 'return new Number("4") + 1;', 'return parseInt("08");', 'return parseInt("12px") + 1;', 'return parseInt(...["11", 2]);', 'var o = { a: 1 };; return o.a;', 'function f() {};(function() {})(); return typeof f;']) {
        const after = fixAll(code, { ecma: 2021 });
        assert.equal(outcome(after), outcome(code), code);
    }
    assert.equal(fixed('var w = new String;'), 'var w = new String;');
    assert.equal(fixed('var n = parseInt(...parts);', { ecma: 2021, config: { rules: { 'no-var': 'off' } } }), 'var n = parseInt(...parts);');
});

test('empty lines: none allowed works, and the end of the file is no empty line', () => {
    const zero = { config: { style: { maxEmptyLines: 0 } } };
    assert.ok(all('a();\n\nb();', zero).includes('no-multiple-empty-lines:2'));
    assert.equal(fixed('a();\n\nb();', zero), 'a();\nb();');
    assert.ok(!all('a();\nb();\n', zero).some((r) => r.startsWith('no-multiple')));
    assert.ok(!all('a();\n\n\n').some((r) => r.startsWith('no-multiple')));
    assert.equal(fixed('a();\n\n\n\n'), 'a();\n\n\n');
});

/* ---------- Missed cases and false alarms ---------- */

test('a query on a record made before the loop is a query in the loop', () => {
    const start = "var u = new GlideRecord('sys_user');\n";
    assert.ok(all(start + 'while (gr.next()) {\n  if (u.get(gr.getValue("a"))) x();\n}').includes('query-in-loop:3'));
    assert.ok(all(start + 'ids.forEach(function(id) {\n  u.query();\n});').includes('query-in-loop:3'));
    assert.ok(!rules(start + 'u.query();\nwhile (u.next()) {\n  list.push(u.getValue("a"));\n}').includes('query-in-loop'));
    assert.equal(rules("while (x()) {\n  var g = new GlideRecord('task');\n  g.setLimit(1);\n  g.query();\n}").filter((r) => r === 'query-in-loop').length, 1, 'reported once');
});

test('field objects: stored in an object, dot-walked, and the cases that are fine', () => {
    const gr = "var gr = new GlideRecord('incident');\n";
    for (const code of ['out.push({ id: gr.sys_id });', "out.push({ 'id': 1, name: gr.caller_id.name, x: 2 });", 'out.push(gr.caller_id.name);']) assert.ok(rules(gr + code).includes('glide-element-copy'), code);
    for (const code of ['out.push({ id: gr.getValue("sys_id") });', 'out.push({ id: String(gr.sys_id) });', 'out.push({ id: gr.sys_id.toString() });', 'out.push({ gr: 1 });']) assert.ok(!rules(gr + code).includes('glide-element-copy'), code);
    for (const code of ['if (gr.state === "2") x();', 'if ("2" === gr.state) x();', 'if (gr.caller_id.name === "x") y();', 'if (gr.state !== null) y();']) assert.ok(rules(gr + code).includes('glide-element-strict'), code);
    for (const code of ['if (gr.state === undefined) x();', 'if (undefined !== gr.state) x();', 'if (typeof gr.state === "string") x();', 'if (typeof (gr.state) === "string") x();', 'if (n === gr.number.toString()) x();', 'if (gr.number.toString() === n) x();', 'if (n === gr.getValue("a")) x();']) {
        assert.ok(!rules(gr + code).includes('glide-element-strict'), code);
    }
});

test('encoded queries: template literals with a value in them', () => {
    const gr = "var gr = new GlideRecord('incident');\n";
    assert.ok(rules(gr + 'gr.addEncodedQuery(`active=true^number=$' + '{n}`);', { ecma: 2021 }).includes('encoded-query-concat'));
    assert.ok(!rules(gr + 'gr.addEncodedQuery(`active=true`);', { ecma: 2021 }).includes('encoded-query-concat'));
    assert.ok(!rules(gr + "gr.addEncodedQuery('a=$" + "{n}');").includes('encoded-query-concat'), 'plain text');
});

test('current.update with a reason, new Function, and catch without a name', () => {
    assert.ok(rules("current.update('reason');", { table: 'sys_script', when: 'before' }).includes('current-update'));
    assert.ok(rules("var f = new Function('a', 'return a');").includes('eval'));
    assert.ok(rules('try { a(); } catch {}', { ecma: 2021 }).includes('empty-catch'));
    assert.ok(!rules('try { a(); } catch { /* fine */ }', { ecma: 2021 }).includes('empty-catch'));
    assert.ok(!rules('p.catch({});').includes('empty-catch'));
});

test('APIs that scoped applications do not have', () => {
    const lines = ['gs.nowDateTime();', "gs.print('x');", 'var s = Packages.java.lang.String;'];
    for (const code of lines) {
        assert.ok(rules(code, { scoped: true }).includes('global-only-api'), code);
        assert.ok(!rules(code, { scoped: false }).includes('global-only-api'), code);
        assert.ok(!rules(code, { scoped: true, kind: 'client' }).includes('global-only-api'), code);
    }
    for (const code of ['my.gs.print(1);', 'x.Packages.y();', 'gs.printer();']) assert.ok(!rules(code, { scoped: true }).includes('global-only-api'), code);
});

test('an unchecked get(): not when it is validated or assigned over two lines', () => {
    const gr = "var gr = new GlideRecord('incident');\n";
    for (const code of ['gr.get(id);\nx();', 'if (a) {\n  gr.get(id);\n}', 'x()\ngr.get(id)', 'gr.get(a);\ngr.get(b);\nif (gr.isValidRecord()) x();']) assert.ok(rules(gr + code).includes('get-unchecked'), code);
    for (const code of ['gr.get(id);\nif (gr.isValidRecord()) x();', 'gr.get(id);\nif (!gr.isValidRecord()) return;', 'var ok =\n  gr.get(id);', 'var ok = a &&\n  gr.get(id);', 'x(\n  gr.get(id));']) assert.ok(!rules(gr + code).includes('get-unchecked'), code);
});

test('onChange: isLoading has to be used, being a parameter is not enough', () => {
    const script = (body, parameters = 'control, oldValue, newValue, isLoading, isTemplate') => 'function onChange(' + parameters + ') {\n' + body + '\n}';
    const found = (code) => rules(code, { kind: 'client', type: 'onChange' }).includes('onchange-is-loading');
    assert.ok(found(script('g_form.setValue("a", newValue);')));
    assert.ok(found(script('x.isLoading = 1;')));
    assert.ok(!found(script('if (isLoading || newValue === "") return;')));
    assert.ok(!found(script('if (loading) return;', 'c, o, n, loading')));
    assert.ok(found(script('if (isLoading) return;', 'c, o, n, loading')));
});

test('one variable for several tables: each field belongs to the table it held then', () => {
    const code = "var gr = new GlideRecord('incident');\ngr.addQuery('caller_id', u);\ngr = new GlideRecord('sys_user');\ngr.addQuery('user_name', n);\ngr = new GlideRecord(t);\ngr.addQuery('anything', 1);";
    assert.deepEqual(D.lintScript(code).references.map((r) => r.table + '.' + (r.field || '') + ':' + r.line), ['incident.:1', 'sys_user.:3', 'incident.caller_id:2', 'sys_user.user_name:4']);
    const catalog = "var gr = new GlideRecord('sc_req_item');\ngr.addQuery('variables.color', 1);\ngr.addQuery('ref_incident.number', 1);";
    assert.deepEqual(D.lintScript(catalog).references.map((r) => r.field), [undefined]);
});

test('fall through: every way out of a case counts, also inside if, try and blocks', () => {
    const inCase = (body) => all('function f(v) {\n  switch (v) {\n    case 1:\n' + body + '\n    case 2:\n      b();\n  }\n}\nf(1);').some((r) => r.startsWith('no-fallthrough'));
    for (const body of ['if (a) return 1; else return 2;', 'if (a) { break; } else { throw x; }', 'try { return a(); } catch (e) { return 1; }', 'try { a(); } finally { return 1; }', '{ { a(); break; } }', 'return 1; function g() {}']) assert.ok(!inCase(body), body);
    for (const body of ['if (a) return 1;', 'try { return a(); } catch (e) { c(e); }', 'for (;;) { break; }', 'a();']) assert.ok(inCase(body), body);
});

test('names that every object has are names like any other', () => {
    const names = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];
    for (const name of names) {
        assert.ok(!all('var o = { ' + name + ': 1 };').some((r) => r.startsWith('no-dupe-keys')), name);
        assert.ok(!all('switch (v) { case ' + name + ': a(); break; }').some((r) => r.startsWith('no-duplicate-case')), name);
        assert.ok(all('function f() { ' + name + ' = 1; }').some((r) => r.startsWith('no-implicit-global')), name);
        assert.doesNotThrow(() => D.lintScript('var ' + name + " = new GlideRecord('task'); " + name + ".addQuery('a', 1);"));
    }
});

test('field conditions: the operators of related and dynamic filters', () => {
    for (const operator of ['DYNAMIC90d1921e5f510100a9ad2572f2b477fe', 'RELATIVEGT@day@ago@1', 'MORETHANopened_at@day@after@1', 'LESSTHANopened_at@day@after@1', 'GT_FIELDopened_at', '=1', '']) assert.ok(D.conditionNames('active=true^state' + operator, 'state'), operator);
    for (const condition of ['stateful=1', 'my_state=1', '']) assert.ok(!D.conditionNames(condition, 'state'), condition);
});

/* ---------- Long and strange text ---------- */

test('401 is a refused login only as a number of its own', () => {
    const rule = (message) => D.analyzeLogEntries([{ message, level: 'error' }])[0].rule;
    assert.equal(rule('Method failed: HTTP 401'), 'auth');
    assert.notEqual(rule('Order 84013 was not found'), 'auth');
    assert.notEqual(rule('Took 1401 rows'), 'auth');
});

test('the error is still recognised at the end of a long message', () => {
    const [group] = D.analyzeLogEntries([{ message: 'x '.repeat(20000) + 'java.sql.SQLException: Duplicate entry', level: 'error' }]);
    assert.equal(group.rule, 'database');
    const [named] = D.analyzeLogEntries([{ message: 'Error: "MyUtil" is not defined', level: 'error' }]);
    assert.match(named.title, /MyUtil/);
    assert.equal(D.analyzeLogEntries([{ message: 'sn_app.Util is not defined', level: 'error' }])[0].rule, 'missing-servicenow-app');
});

/** Time that grows with the square of the text takes minutes here; the limit leaves a slow computer plenty. */
test('long text is searched in a time that grows with its length', () => {
    const start = process.hrtime.bigint();
    for (const part of ['a', 'a.', 'a-', 'a@', 'AB', 'sn_a.', '"', 'ACL [', 'exceeded ', '1', 'Cannot read property ']) {
        const entries = Array.from({ length: 50 }, (_, i) => ({ message: String.fromCharCode(65 + i % 26, 97 + i % 25) + part.repeat(Math.ceil(8000 / part.length)), source: 'com.glide.ui.ServletErrorListener', level: 'error' }));
        D.analyzeLogEntries(entries);
    }
    for (const part of ['a', '$', '_', '1', ' ', '\n', '\t', '`', '(', '{', 'a.', 'a=', 'for(', 'function(', 'gr', '.push(', "'", '/']) {
        for (const before of ['', "var gr = new GlideRecord('x');\n"]) D.lintScript(before + part.repeat(Math.ceil(64000 / part.length)), { scoped: true, table: 'sys_script', ecma: 2021 });
    }
    for (const code of ['try { a(); } catch (', 'x = new Function', 'gr.get', 'function onChange']) {
        for (const gap of [' ', '\n', '/**/']) for (const end of ['', '#', 'e) {}']) D.lintScript(code + gap.repeat(Math.ceil(64000 / gap.length)) + end, { scoped: true, ecma: 2021 });
    }
    // The parser quotes a broken expression in its message.
    const [broken] = D.lintScript('var r = /a' + ' '.repeat(128000) + '(/;', { ecma: 2021 }).findings.filter((f) => f.rule === 'syntax-error');
    assert.ok(broken.detail.length < 400);
    D.lintScript(Array.from({ length: 2000 }, (_, i) => 'var g' + i + " = new GlideRecord('x');").join('\n'), { ecma: 2021 });
    assert.ok(Number(process.hrtime.bigint() - start) / 1e9 < 20);
});

test('code nested too deep to parse is said to be that, not a syntax error', () => {
    for (const code of ['current' + '.a'.repeat(32000) + ';', 'x = ' + '('.repeat(30000) + '1' + ')'.repeat(30000) + ';', 'x = ' + '['.repeat(30000) + ']'.repeat(30000) + ';']) {
        for (const ecma of [5, 2021]) {
            const found = rulesOf(code, ecma);
            assert.ok(found.includes('too-deep'), found.join());
            assert.ok(!found.includes('syntax-error') && !found.includes('es-version'), found.join());
        }
    }
});
function rulesOf(code, ecma) { return D.lintScript(code, { ecma }).findings.map((f) => f.rule); }

/* ---------- Texts ---------- */

test('what the rules say about setWorkflow(false) and sys_ids', () => {
    assert.match(D.LINT_RULES['set-workflow-false'].why, /sys_updated fields still change/);
    assert.match(D.LINT_RULES['hardcoded-sys-id'].title, /looks like/);
});

test('a comment of 200,000 characters inside catch ( ) is no problem', () => {
    const code = 'try { a(); } catch (/*' + 'x'.repeat(200000) + '*/';
    const start = process.hrtime.bigint();
    D.lintScript(code + 'e', { ecma: 2021 });
    assert.ok(Number(process.hrtime.bigint() - start) / 1e9 < 3, 'took over 15 seconds before');
    for (const empty of ['catch(e){}', 'catch ( e ) { }', 'catch {}', 'catch () {}']) assert.ok(rules('try { a(); } ' + empty, { ecma: 2021 }).includes('empty-catch'), empty);
});
