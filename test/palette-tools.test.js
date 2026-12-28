'use strict';
/** The palette's list filters, policy, record copy, field log and edit warning, without a page. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'client', 'iau_command_palette.js'), 'utf8');
function cut(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start > -1 && end > start, 'not found in the palette: ' + from);
    return source.slice(start, end);
}

function filters({ scope = 'a'.repeat(32), tables = {} } = {}) {
    const asked = [];
    const api = new Function('state', 'window', 'queryTable', 'tableHierarchy', [
        "const CURRENT_USER_NAME = 'javascript:gs.getUserName()'; const TABLE_NAME_PATTERN = /^[a-z0-9_]+$/i;",
        cut('    const sanitizeArgument', '    /**\n     * Value for one placeholder'),
        cut('    const TIME_FILTER_PATTERN', '    /** Commands that open a list'),
        cut('    /* ---------- Field filters and switches', '    /**\n     * Opens a relative URL. Commands open'),
        cut('    function parseInput', '    /** Palette-only entries'),
        'return { splitTimeFilters, withTimeFilters, addToListUrl, filteredFields, unknownFields, parseInput };'
    ].join('\n'))({ currentScopeId: scope }, { location: { origin: 'https://x.example' } }, async (table, query) => {
        asked.push(table);
        if (table === 'sys_db_object') return tables[query.replace('name=', '')] ? [{ name: 'x' }] : [];
        const [, names, element] = /^nameIN(.*)\^element=(.*)$/.exec(query);
        return names.split(',').some((name) => tables[name]?.includes(element)) ? [{ element }] : [];
    }, async (table) => (table === 'incident' ? ['incident', 'task'] : [table]));
    return { ...api, asked };
}
const { splitTimeFilters, withTimeFilters, addToListUrl, parseInput, filteredFields } = filters();
const conditions = (line) => splitTimeFilters(parseInput('inc ' + line).args);

test('field filters become encoded conditions', () => {
    const cases = {
        '-priority:1': 'priority=1', '-priority:1,2': 'priorityIN1,2', '-state:!6': 'state!=6', '-state:!6,7': 'stateNOT IN6,7',
        '-assigned_to:empty': 'assigned_toISEMPTY', '-assigned_to:!empty': 'assigned_toISNOTEMPTY',
        '-name:*mail*': 'nameLIKEmail', '-name:!*mail*': 'nameNOT LIKEmail', '-name:mail*': 'nameSTARTSWITHmail', '-name:*mail': 'nameENDSWITHmail',
        '-reassignment_count:>3': 'reassignment_count>3', '-reassignment_count:<=3': 'reassignment_count<=3',
        '-caller_id.email:a@b.c': 'caller_id.email=a@b.c', '-short_description:"printer jam"': 'short_description=printer jam', '-short_description:"*printer jam*"': 'short_descriptionLIKEprinter jam'
    };
    for (const [typed, expected] of Object.entries(cases)) {
        const result = conditions(typed);
        assert.deepEqual(result.filters, [expected], typed);
        assert.equal(result.problem, null, typed);
        assert.deepEqual(result.args, [], typed);
    }
});

test('a typed value cannot add conditions of its own', () => {
    assert.deepEqual(conditions('-state:1^ORactive=false').filters, ['state=1 ORactive=false']);
});

test('what is not a filter stays text, and a broken filter is refused', () => {
    assert.deepEqual(conditions('printer -c3d jam -urgent').args, ['printer', 'jam', '-urgent']);
    for (const typed of ['-state:!', '-name:*', '-count:!>3', '-name:!mail*', '-rl:incident', '-o:a^b']) assert.ok(conditions(typed).problem, typed);
});

test('switches: active, mine, my application; the last needs the application', () => {
    assert.deepEqual(conditions('-a -m -s').filters, ['active=true', 'sys_updated_by=javascript:gs.getUserName()', 'sys_scope=' + 'a'.repeat(32)]);
    assert.match(filters({ scope: '' }).splitTimeFilters(['-s']).problem, /not known yet/);
});

test('sorting replaces the order of the command, grouping is added, filters go before both', () => {
    const { filters: f, sort } = conditions('-priority:1 -od:sys_created_on -g:state');
    assert.equal(withTimeFilters('active=true^ORDERBYnumber', f, sort), 'active=true^priority=1^ORDERBYDESCsys_created_on^GROUPBYstate');
    assert.equal(withTimeFilters('active=true^ORDERBYnumber', ['a=1']), 'active=true^a=1^ORDERBYnumber');
    assert.equal(withTimeFilters('active=true^ORDERBYnumber', []), 'active=true^ORDERBYnumber');
    assert.equal(new URL(addToListUrl('/x_list.do', f, sort), 'https://x').searchParams.get('sysparm_query'), 'priority=1^ORDERBYDESCsys_created_on^GROUPBYstate');
});

test('related records', () => {
    assert.deepEqual(conditions('-rl:incident.caller_id').filters, ['RLQUERYincident.caller_id,>=1^ENDRLQUERY']);
    assert.deepEqual(conditions('-rl:incident.caller_id:0').filters, ['RLQUERYincident.caller_id,=0^ENDRLQUERY']);
    assert.deepEqual(conditions('-rl:incident.caller_id:>5').filters, ['RLQUERYincident.caller_id,>5^ENDRLQUERY']);
});

test('fields that do not exist are found, also inherited and related ones; unknown tables are left alone', async () => {
    const f = filters({ tables: { incident: ['caller_id'], task: ['priority'] } });
    const items = f.filteredFields('/incident_list.do?sysparm_query=x', ['-priority:1', '-caller_id.nope:x', '-prioritty:1', '-rl:incident.wrong', '-sys_created_by:me', '-rl:secret.x']);
    assert.deepEqual(await f.unknownFields(items), ['incident.prioritty', 'incident.wrong']);
    assert.deepEqual(filteredFields('/some/page.do', ['-a']), []);
});

/* ---------- Policy ---------- */

function policy(server, answer = async () => ({})) {
    const said = [];
    const api = new Function('state', 'requestJson', 'log', 'showToast', 'CONFIG', cut('    const GUARDED_COMMANDS', '    /* ---------- Releases page (releases') + 'return { policyProblem, audited, GUARDED_COMMANDS };')(
        { server }, answer, { warn: () => said.push('warn') }, (text) => said.push(text), { restBase: '/api' });
    return { ...api, said };
}
const strict = { loaded: true, policy: { regulated: true, disabledCommands: ['script', 'br'] } };
const open = { loaded: true, policy: { regulated: false, disabledCommands: [] } };

test('a command the administrator turned off does not run; guarded ones wait for the policy', () => {
    assert.match(policy(strict).policyProblem('script'), /regulated mode/);
    assert.equal(policy(strict).policyProblem('inc'), null);
    assert.equal(policy(open).policyProblem('script'), null);
    const waiting = policy({ loaded: false, policy: open.policy });
    assert.match(waiting.policyProblem('imp'), /waits for the policy/);
    for (const cmd of ['list.copy', 'attach.paste', 'domain', 'tx.cancel']) {
        assert.match(waiting.policyProblem(cmd), /waits for the policy/);
        assert.equal(policy(strict).policyProblem(cmd), null);
    }
    assert.equal(waiting.policyProblem('inc'), null);
});

test('the browser and the server guard the same commands', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server', 'IAUGovernance.js'), 'utf8');
    const listed = JSON.parse(/REGULATED_DISABLED = (\[.*?\]);/.exec(server)[1].replace(/'/g, '"'));
    assert.deepEqual([...policy(open).GUARDED_COMMANDS].sort(), listed.sort());
    for (const cmd of listed) assert.ok(source.includes("toolCommand('" + cmd + "'"), 'no such command: ' + cmd);
});

test('regulated: no audit entry, no action. Otherwise the action goes on with a warning', async () => {
    const fail = async () => { throw new Error('HTTP 500'); };
    const regulated = policy(strict, fail);
    assert.equal(await regulated.audited('list.copy'), false);
    assert.match(regulated.said[0], /Stopped/);
    const normal = policy(open, fail);
    assert.equal(await normal.audited('list.copy'), true);
    assert.deepEqual(normal.said, ['warn']);
    assert.equal(await policy(strict).audited('list.copy'), true);
    assert.equal(await policy({ loaded: false, policy: open.policy }, fail).audited('list.copy'), false, 'an unknown policy counts as the strict one');
});

test('every event the palette reports is one the server accepts', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server', 'IAUGovernance.js'), 'utf8');
    const accepted = JSON.parse(/CLIENT_EVENTS = (\[.*?\]);/.exec(server)[1].replace(/'/g, '"'));
    const sent = [...source.matchAll(/audited\('([a-z._]+)'/g)].map((match) => match[1]);
    assert.ok(sent.length >= 5);
    for (const action of sent) assert.ok(accepted.includes(action), action);
});

/* ---------- Record copy, field log, edit warning, attachments ---------- */

const pure = new Function([
    cut('    const COPY_URL_LIMIT', '    async function copyRecordToNew'),
    'const formFieldNames = (form) => form.names;',
    'const shortText = (text) => text;',
    cut('    /** Value and state (hidden', '    let formLogTimer'),
    cut('    const otherOpenEdits', '    /** @returns {Promise<object[]>} the open changes'),
    cut('    const ATTACHMENT_PREVIEW_BYTES', '    function showAttachmentPaste'),
    'return { copyRecordUrl, formSnapshot, snapshotChanges, otherOpenEdits, previewKind, pastedFileName, sizeText };'
].join('\n'))();

test('a copied record leaves out its number, system fields and what a URL cannot carry', () => {
    const { url, copied, left } = pure.copyRecordUrl('incident', { number: 'INC1', sys_id: 'x', sys_created_on: 'x', opened_at: 'x', comments: 'x', state: '6', urgency: '1', short_description: 'a & b = c', impact: '', description: 'one\ntwo', cause: 'a^b' });
    assert.deepEqual(copied, ['urgency', 'short_description']);
    assert.deepEqual(left, ['description', 'cause']);
    assert.equal(new URL(url, 'https://x').searchParams.get('sysparm_query'), 'urgency=1^short_description=a & b = c');
});

test('a copied record drops the longest values first when the URL gets too long', () => {
    const { url, copied, left } = pure.copyRecordUrl('incident', { a: 'x'.repeat(5000), b: 'y'.repeat(3000), c: '1' });
    assert.ok(url.length <= 6000);
    assert.deepEqual([copied, left], [['b', 'c'], ['a']]);
});

test('the field log names each change once', () => {
    const form = { names: ['state', 'cause'], values: { state: '1', cause: '' }, must: {}, shown: { state: true, cause: true }, off: {},
        getValue(n) { return this.values[n]; }, isMandatory(n) { return !!this.must[n]; }, isVisible(n) { return this.shown[n]; }, isDisabled(n) { return !!this.off[n]; } };
    const before = pure.formSnapshot(form);
    assert.deepEqual(pure.snapshotChanges(before, pure.formSnapshot(form)), []);
    form.values.state = '6'; form.must.cause = true; form.shown.state = false; form.off.state = true;
    assert.deepEqual(pure.snapshotChanges(before, pure.formSnapshot(form)), ['state: 1 -> 6', 'state: now hidden', 'state: now read-only', 'cause: now mandatory']);
});

test('the edit warning: others in any open set, and my own change in another set', () => {
    const updates = [{ sys_updated_by: 'me', update_set: 'A' }, { sys_updated_by: 'me', update_set: 'B' }, { sys_updated_by: 'you', update_set: 'A' }];
    assert.deepEqual(pure.otherOpenEdits(updates, 'me', 'A'), [updates[1], updates[2]]);
});

test('attachments: only pictures and text are previewed, never pages', () => {
    assert.equal(pure.previewKind('image/png', 10), 'image');
    assert.equal(pure.previewKind('text/html; charset=utf-8', 10), 'text');
    for (const type of ['image/svg+xml', 'application/pdf', '', undefined]) assert.equal(pure.previewKind(type, 10), null, String(type));
    assert.equal(pure.previewKind('image/png', 6 * 1024 * 1024), null);
    assert.equal(pure.pastedFileName('image/jpeg', new Date(2026, 0, 31, 9, 5, 7)), 'screenshot-20260131-090507.jpg');
    assert.equal(pure.sizeText(2048), '2 KB');
});
