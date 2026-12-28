'use strict';
/**
 * The Diagnostics and Releases pages in a small stand-in for a browser (test/lib/dom.js), with
 * made-up answers of the server: what they show, and that late or failed answers do no harm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { openPage, reply, later, settle } = require('./lib/dom');

const DIAGNOSTICS = require.resolve('../src/client/iau_diagnostics.js');
const RELEASES = require.resolve('../src/client/iau_releases.js');
const LOGIN_PAGE = '<html><body>Log in</body></html>';
const SIGN_IN = /session has ended\. Sign in again/;
const id = (letter) => letter.repeat(32);

/** The page's script, loaded again, so nothing is remembered from the test before. */
function load(file) {
    delete require.cache[DIAGNOSTICS];
    delete require.cache[RELEASES];
    return require(file);
}

const roles = { releaseManager: true, releaseApprover: true, auditor: true, admin: true };
const config = (more) => ({ result: { roles, hasPowerRole: true, policy: { requireReason: false, requireChange: false, regulated: false }, ...more } });

/** Opens the Releases page. routes: { 'path?query': answer or function(body) }, paths after /iau. */
async function releases(t, search, routes) {
    const page = openPage(t, {
        rootId: 'iau-releases-root', search,
        answer: (url, options) => {
            const path = url.replace('/api/x_iau_app/iau', '');
            const answer = path === '/config' && !routes['/config'] ? reply(200, config()) : routes[path];
            if (!answer) throw new Error('no answer for ' + path);
            return typeof answer === 'function' ? answer(options.body ? JSON.parse(options.body) : undefined) : answer.clone ? answer.clone() : answer;
        }
    });
    load(RELEASES).startPage();
    await settle();
    page.status = () => page.find('[data-iau-d-status]').textContent;
    page.tab = (name) => page.find('[data-iau-r-tab="' + name + '"]').click();
    page.press = async (name) => { page.find('[data-iau-r="' + name + '"]').click(); await settle(); };
    return page;
}

/* ---------- Answers of the server ---------- */

test('errors of the server are shown with their own message, whatever their shape', async (t) => {
    openPage(t, { rootId: 'x', answer: (url) => answers[url]() });
    const { ui } = load(DIAGNOSTICS);
    const answers = {
        wrapped: () => reply(409, { result: { error: { message: 'Submit it again.' } } }),
        plain: () => reply(400, { error: { message: 'Invalid table' } }),
        page: () => reply(500, '<html>'),
        empty: () => reply(403, {}),
        ended: () => reply(401, { error: { message: 'User Not Authenticated' } }),
        login: () => reply(200, LOGIN_PAGE),
        cut: () => ({ ok: true, status: 200, headers: new Headers(), json: async () => { throw new TypeError('network error'); } }),
        nothing: () => reply(204),
        fine: () => reply(200, { result: [1] })
    };
    const expected = { wrapped: /^Submit it again\.$/, plain: /^Invalid table$/, page: /^HTTP 500$/, empty: /^HTTP 403$/, ended: SIGN_IN, login: SIGN_IN, cut: /^network error$/ };
    for (const [url, message] of Object.entries(expected)) {
        await assert.rejects(ui.getJson(url), { message }, 'getJson ' + url);
        await assert.rejects(ui.sendJson('POST', url, {}), { message }, 'sendJson ' + url);
    }
    assert.equal((await ui.getJson('nothing')).result, undefined);
    assert.deepEqual((await ui.getJson('fine')).result, [1]);
    assert.deepEqual(await ui.sendJson('POST', 'fine', {}), [1]);
});

test('after the session ended both pages say so', async (t) => {
    const page = await releases(t, '', { '/config': reply(200, LOGIN_PAGE) });
    assert.match(page.status(), SIGN_IN);
    const diagnostics = openPage(t, { rootId: 'iau-diagnostics-root', answer: () => reply(200, LOGIN_PAGE) });
    for (const search of ['?tab=errors', '?tab=code&scope=x_acme_app', '?tab=code&table=sys_script&sys_id=' + id('a'), '?tab=field&field=incident.state', '?tab=rules']) {
        diagnostics.root.textContent = '';
        diagnostics.root.attributes.delete('data-started');
        diagnostics.window.location.search = search;
        load(DIAGNOSTICS).startPage();
        await settle();
        assert.match(diagnostics.find('[data-iau-d-status]').textContent, SIGN_IN, search);
        assert.ok(!diagnostics.all('button').some((button) => button.disabled), search + ': can be tried again');
    }
});

test('what could not be read is asked for again, not remembered as missing', async (t) => {
    let broken = true;
    const asked = [];
    openPage(t, {
        rootId: 'x', answer: (url) => {
            asked.push(url);
            if (broken) return reply(500, {});
            return reply(200, { result: url.includes('sys_db_object') ? [{ name: 'incident', 'super_class.name': '' }] : [] });
        }
    });
    const { checkCode } = load(DIAGNOSTICS);
    const code = "var gr = new GlideRecord('incident');\ngr.addQuery('no_such_field', 1);\ngr.query();";
    const found = async () => (await checkCode(code, { kind: 'server', ecma: 5, config: {} })).filter((f) => f.rule === 'unknown-field').length;
    assert.equal(await found(), 0, 'unknown while the instance does not answer');
    broken = false;
    assert.equal(await found(), 1);
    const before = asked.length;
    assert.equal(await found(), 1);
    assert.equal(asked.length, before, 'an answer is kept');
});

/* ---------- Diagnostics ---------- */

test('Errors: the names of the scripts stay when a filter draws the list again', async (t) => {
    const script = id('b');
    let reads = 0;
    const page = openPage(t, {
        rootId: 'iau-diagnostics-root', search: '?tab=errors',
        answer: (url) => {
            if (url.includes('/table/syslog?')) return reply(200, { result: [{ sys_id: id('1'), level: '2', source: 'x', message: '"Foo" is not defined, sys_script.' + script + '.script; Line(2)', sys_created_on: '2026-01-01 00:00:00' }] });
            if (url.includes('/table/sys_script?')) { reads++; return reply(200, { result: [{ name: 'My rule', sys_scope: 'Global', script: 'one\ntwo\nthree' }] }); }
            return reply(200, { result: [] });
        }
    });
    load(DIAGNOSTICS).startPage();
    await settle();
    const shown = () => [page.find('[data-iau-d-script-link]').textContent, page.all('[data-iau-d-listing]').length];
    assert.match(shown()[0], /"My rule" at line 2/);
    const chip = page.all('.iau-d-chip').find((button) => button.getAttribute('data-iau-d-level') === 'low');
    chip.click();
    await settle();
    assert.match(shown()[0], /"My rule" at line 2/);
    assert.equal(shown()[1], 1);
    assert.equal(reads, 1, 'the script is read once');
});

test('Diagnostics: a late answer of the tab that was left is not drawn', async (t) => {
    const log = later();
    const page = openPage(t, { rootId: 'iau-diagnostics-root', search: '?tab=errors', answer: (url) => (url.includes('/table/syslog?') ? log.promise : reply(200, { result: [] })) });
    load(DIAGNOSTICS).startPage();
    page.find('[data-iau-d-tab="field"]').click();
    const before = page.find('[data-iau-d-panel]').textContent;
    log.resolve(reply(200, { result: [{ sys_id: id('1'), level: '2', message: 'Something failed', source: 'x' }] }));
    await settle();
    assert.equal(page.find('[data-iau-d-panel]').textContent, before);
});

test('Code: no second check while a record is checked', async (t) => {
    const record = later();
    const page = openPage(t, { rootId: 'iau-diagnostics-root', search: '?tab=code&table=sys_script&sys_id=' + id('c'), answer: (url) => (url.includes('/table/sys_script?') ? record.promise : reply(200, { result: [] })) });
    load(DIAGNOSTICS).startPage();
    await settle();
    const check = page.find('[data-iau-d-lint]');
    assert.equal(check.disabled, true);
    page.find('[data-iau-d-scope]').fire('keydown', { key: 'Enter' });
    record.resolve(reply(200, { result: [{ sys_id: id('c'), name: 'Rule', script: 'gs.info(1);', when: 'before', sys_scope: 'global' }] }));
    await settle();
    assert.equal(check.disabled, false);
    assert.match(page.find('[data-iau-d-status]').textContent, /Business rule "Rule"/);
    assert.ok(!page.requests.some((request) => request.url.includes('sys_ui_policy')), 'the application was not checked');
});

/* ---------- Releases ---------- */

const release = (more) => ({ sysId: id('a'), number: 'REL1', name: 'Spring', state: 'frozen', items: [{ updateSet: id('d'), name: 'Set', addedBy: 'ann' }], createdBy: 'ann', createdOn: '2026-01-01 00:00:00', may: { remove: [], approve: true, check: true }, ...more });

test('a release that cannot be read leaves the message and no "Loading..."', async (t) => {
    for (const search of ['?tab=releases', '?tab=releases&id=' + id('a')]) {
        const failed = () => reply(500, { result: { error: { message: 'The helper is missing.' } } });
        const page = await releases(t, search, { '/releases': failed, ['/releases/' + id('a')]: failed });
        assert.equal(page.status(), 'The helper is missing.');
        assert.ok(!page.root.textContent.includes('Loading'), search);
    }
});

test('a refusal to approve is shown word for word, and the release stays as it was', async (t) => {
    for (const [status, message] of [[409, 'The application log no longer shows who submitted this release. Reopen the release and submit it again.'], [403, 'This session impersonates another user, so it cannot submit or approve a release.'], [501, 'The global helper x_iau_app_UpdateSets is missing or too old. Run the installer again.']]) {
        const page = await releases(t, '?tab=releases&id=' + id('a'), { ['/releases/' + id('a')]: reply(200, { result: release() }), ['/releases/' + id('a') + '/approve']: reply(status, { result: { error: { message } } }) });
        await page.press('approve');
        await page.press('reason-ok');
        assert.equal(page.status(), message);
        assert.ok(page.find('[data-iau-r-state="frozen"]'));
        assert.equal(page.find('[data-iau-r="reason-ok"]').disabled, false, 'can be tried again');
    }
});

test('who edited a release, and every finding rule of the check, also one from a newer server', async (t) => {
    const rules = [['error', 'local'], ['error', 'in_parent'], ['warning', 'change_reused'], ['info', 'not_all_compared'], ['blocker', 'from_the_future']];
    const findings = rules.map(([level, rule]) => ({ level, rule, title: 'About ' + rule, fix: 'Do this.', count: 1, records: ['<b>record</b>'] }));
    const page = await releases(t, '?tab=releases&id=' + id('a'), { ['/releases/' + id('a')]: reply(200, { result: release({ editedBy: ['bob', 'cid'], check: { counts: { error: 2, warning: 1, info: 2 }, updates: 3, sets: 1, findings } }) }) });
    assert.match(page.root.textContent, /Edited bybob, cid/);
    for (const [, rule] of rules) assert.match(page.find('[data-iau-r-finding="' + rule + '"]').textContent, new RegExp('About ' + rule + '.*<b>record</b>'), rule);
    const without = await releases(t, '?tab=releases&id=' + id('a'), { ['/releases/' + id('a')]: reply(200, { result: release() }) });
    assert.ok(!without.root.textContent.includes('Edited by'));
});

test('the audit log shows who was impersonating', async (t) => {
    const entry = { sysId: id('e'), time: '2026-01-01 00:00:00', action: 'release.check', outcome: 'done', source: 'server', label: 'REL1', details: '' };
    const page = await releases(t, '?tab=audit', { '/audit?page=0': reply(200, { result: { entries: [{ ...entry, user: 'abel' }, { ...entry, user: 'abel', realUser: 'ann' }], more: false } }) });
    const real = page.all('[data-iau-r="real-user"]');
    assert.deepEqual(real.map((node) => node.textContent), ['impersonated by ann']);
});

test('every body sent holds only text and lists of text, as the server demands', async (t) => {
    const path = '/releases/' + id('a');
    const open = release({ state: 'open', may: { remove: [id('d')], add: true, edit: true, check: true, submit: true, cancel: true, reopen: true, deploy: true } });
    const page = await releases(t, '?tab=releases&id=' + id('a'), Object.fromEntries([
        [path, reply(200, { result: open })],
        ['/release_candidates?text=', reply(200, { result: { sets: [{ sysId: id('f'), name: 'Other', committed: true }] } })],
        ...['update', 'add', 'remove', 'check', 'submit', 'cancel', 'reopen', 'deploy'].map((action) => [path + '/' + action, reply(200, { result: { ...open, added: ['Other'], skipped: [], check: { counts: { error: 0, warning: 0, info: 0 }, updates: 0, sets: 0, findings: [] } } })])
    ]));
    for (const action of ['submit', 'cancel', 'reopen', 'deploy']) {
        await page.press(action);
        page.find('[data-iau-r="reason"]').value = 'a long enough reason';
        await page.press('reason-ok');
    }
    await page.press('check');
    await page.press('edit');
    await page.press('save');
    await page.press('add');
    const box = page.find('[data-iau-r-candidate]');
    box.checked = true;
    box.fire('change');
    await page.press('add-ok');
    page.find('[title="Take Set out of the release"]').click();
    await settle();
    const sent = page.requests.filter((request) => request.method === 'POST');
    assert.deepEqual(sent.map((request) => request.url.split('/').pop()), ['submit', 'cancel', 'reopen', 'deploy', 'check', 'update', 'add', 'remove']);
    for (const { url, body } of sent) {
        for (const [key, value] of Object.entries(body)) assert.ok(typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string')), url + ' ' + key);
    }
});

test('Update sets: the list of the last choice wins, whatever arrives first', async (t) => {
    const mine = later();
    const set = (name) => ({ sysId: id('d'), name, application: 'Global', changes: 1, by: 'ann', on: '' });
    const page = await releases(t, '?tab=sets', { '/update_sets': () => mine.promise, '/update_sets?all=true': reply(200, { result: { sets: [set('everybody')] } }) });
    const box = page.find('[data-iau-r="everybody"]');
    box.checked = true;
    box.fire('change');
    await settle();
    mine.resolve(reply(200, { result: { sets: [set('mine')] } }));
    await settle();
    assert.match(page.find('[data-iau-r-set]').textContent, /everybody/);
});

test('Releases: a late answer or error of the tab that was left changes nothing', async (t) => {
    for (const end of [(wait) => wait.resolve(reply(200, { result: { releases: [] } })), (wait) => wait.resolve(reply(500, {})), (wait) => wait.reject(new Error('gone'))]) {
        const wait = later();
        const page = await releases(t, '?tab=releases', { '/releases': () => wait.promise, '/audit?page=0': reply(200, { result: { entries: [], more: false } }) });
        page.tab('audit');
        await settle();
        const before = page.root.textContent;
        end(wait);
        await settle();
        assert.equal(page.root.textContent, before);
        assert.equal(page.status(), 'No entries yet.');
    }
});

test('a release created after leaving the form does not take the reader back', async (t) => {
    const saved = later();
    const page = await releases(t, '?tab=releases', { '/releases': (body) => (body ? saved.promise : reply(200, { result: { releases: [] } })), '/audit?page=0': reply(200, { result: { entries: [], more: false } }) });
    await page.press('new');
    await page.press('save');
    page.tab('audit');
    await settle();
    saved.resolve(reply(200, { result: release({ number: 'REL2' }) }));
    await settle();
    assert.equal(page.window.location.search, '?tab=audit');
    assert.match(page.status(), /REL2 was created/);
});

/* ---------- Production: the list, then one comparison after another ---------- */

const batch = (letter, more) => ({ sysId: id(letter), name: 'Batch ' + letter, state: 'loaded', stateLabel: 'Loaded', retrievedOn: '2026-01-01 00:00:00', number: 'REL-' + letter, approvedBy: 'cid', approvedOn: '2026-01-01 00:00:00', expectedSets: 1, expectedUpdates: 2, expectedHash: 'hash-' + letter, problem: '', ...more });
const compared = (letter, more) => reply(200, { result: { batch: batch(letter, { sets: 1, updates: 2, hash: 'hash-' + letter, matches: true, ...more }), proves: 'P' } });
const marks = (page) => page.all('[data-iau-r-batch]').map((card) => card.getAttribute('data-iau-r-batch'));
const comparisons = (page) => page.requests.filter((request) => request.url.includes('?batch=')).map((request) => request.url.slice(-1));

test('Production: the list is there at once, the batches are compared one after another', async (t) => {
    const waits = { a: later(), b: later(), c: later() };
    const page = await releases(t, '?tab=production', {
        '/release_incoming': reply(200, { result: { batches: [batch('a'), batch('b'), batch('d', { problem: 'The release is not approved.' }), batch('c')], proves: 'What a match proves.' } }),
        ...Object.fromEntries(Object.entries(waits).map(([letter, wait]) => ['/release_incoming?batch=' + id(letter), () => wait.promise]))
    });
    assert.deepEqual(marks(page), ['comparing', 'comparing', 'differs', 'comparing']);
    assert.match(page.root.textContent, /Comparing\.\.\./);
    assert.equal(page.find('[data-iau-r="proves"]').textContent, 'What a match proves.');
    assert.match(page.root.textContent, /REL-a.*cid.*hash-a/, 'what to compare with the source instance');
    assert.deepEqual(comparisons(page), ['a'], 'one at a time');

    waits.a.resolve(compared('a'));
    await settle();
    assert.deepEqual(marks(page), ['match', 'comparing', 'differs', 'comparing']);
    assert.deepEqual(comparisons(page), ['a', 'b']);

    waits.b.resolve(reply(500, { result: { error: { message: 'Too large.' } } }));
    await settle();
    assert.deepEqual(marks(page), ['match', 'failed', 'differs', 'comparing'], 'an error stays on its own row');
    assert.match(page.all('[data-iau-r-batch]')[1].textContent, /Could not compare it: Too large\./);

    waits.c.resolve(compared('c', { matches: false, updates: 3 }));
    await settle();
    assert.deepEqual(marks(page), ['match', 'failed', 'differs', 'differs']);
    assert.deepEqual(comparisons(page), ['a', 'b', 'c'], 'a batch with a known problem is not asked for');
});

test('Production: leaving or reloading the tab stops the comparisons', async (t) => {
    for (const [next, expected] of [['audit', ['a']], ['production', ['a', 'a']]]) {
        const first = later();
        let asked = 0;
        const page = await releases(t, '?tab=production', {
            '/release_incoming': reply(200, { result: { batches: [batch('a'), batch('b')], proves: '' } }),
            ['/release_incoming?batch=' + id('a')]: () => (asked++ ? later().promise : first.promise),
            ['/release_incoming?batch=' + id('b')]: () => compared('b'),
            '/audit?page=0': reply(200, { result: { entries: [], more: false } })
        });
        page.tab(next);
        await settle();
        const before = page.root.textContent;
        first.resolve(compared('a'));
        await settle();
        assert.deepEqual(comparisons(page), expected, next);
        assert.equal(page.root.textContent, before, next);
    }
});

test('Production: nothing retrieved', async (t) => {
    const page = await releases(t, '?tab=production', { '/release_incoming': reply(200, { result: { batches: [], proves: 'P' } }) });
    assert.ok(page.find('[data-iau-r="no-batches"]'));
    assert.equal(page.status(), '');
});

test('moving changes: the chosen ones are sent, and what stayed behind is named', async (t) => {
    const set = (letter, name) => ({ sysId: id(letter), name, application: 'Global', applicationId: 'global', changes: 3, by: 'ann', on: '' });
    const update = (letter) => ({ sysId: id(letter), name: 'sys_script_' + letter, target: 'Rule ' + letter, type: 'Business Rule', action: 'INSERT_OR_UPDATE', application: 'global', by: 'ann', on: '' });
    const page = await releases(t, '?tab=sets', {
        '/update_sets': reply(200, { result: { sets: [set('a', 'From'), set('b', 'To')] } }),
        ['/update_sets?updates=' + id('a')]: reply(200, { result: { updates: ['1', '2', '3'].map(update), limit: 500 } }),
        '/update_sets/move': reply(200, { result: { moved: ['sys_script_1'], movedIds: [id('1')], skipped: [{ name: 'sys_script_3', reason: 'the target already has this record' }] } })
    });
    page.all('button').find((button) => button.textContent === 'From').click();
    await settle();
    for (const letter of ['1', '3']) page.all('input').find((box) => box.value === id(letter)).checked = true;
    await page.press('move-ok');
    assert.deepEqual(page.requests.find((request) => request.method === 'POST').body, { sysId: id('b'), updates: [id('1'), id('3')] });
    assert.equal(page.status(), '1 of 2 chosen changes moved. Not moved: sys_script_3 (the target already has this record).');
});

/* ---------- A result that is not the whole one is never called clean ---------- */

/** Opens a Diagnostics tab. fails: tables that answer with an error; rows: { table: [records] }. */
async function diagnostics(t, search, { fails = [], rows = {}, answer } = {}) {
    const page = openPage(t, {
        rootId: 'iau-diagnostics-root', search,
        answer: answer || ((url) => {
            if (url.endsWith('/config')) return reply(200, { result: { lintRules: {} } });
            const table = /\/table\/(\w+)/.exec(url)[1];
            if (fails.includes(table)) return reply(403, { error: { message: 'No access' } });
            return reply(200, { result: rows[table] || [] });
        })
    });
    load(DIAGNOSTICS).startPage();
    await settle();
    page.status = () => page.find('[data-iau-d-status]').textContent;
    return page;
}
const scope = { sys_id: id('9'), scope: 'x_acme_app', name: 'Acme' };

test('Code: an application whose tables could not all be read is not without findings', async (t) => {
    const rows = { sys_scope: [scope], sys_script: [{ sys_id: id('1'), name: 'Fine', script: 'gs.info(1);\n', when: 'before' }] };
    const partial = await diagnostics(t, '?tab=code&scope=x_acme_app', { rows, fails: ['sys_script_include', 'sys_ui_action'] });
    assert.match(partial.status(), /Could not read: Script Include, UI Action\./i);
    assert.match(partial.find('[data-iau-d-empty]').textContent, /^Not complete/);
    assert.ok(!partial.root.textContent.includes('No findings.'));
    const whole = await diagnostics(t, '?tab=code&scope=x_acme_app', { rows });
    assert.equal(whole.find('[data-iau-d-empty]').textContent, 'No findings.');
    assert.ok(!whole.status().includes('Could not read'));
});

test('Best practices: an area with a failed read is not complete, the others are', async (t) => {
    const found = (table, field) => ({ [table]: [{ name: table, element: field, 'super_class.name': '' }] });
    const rows = { ...found('sys_db_object', ''), sys_dictionary: [{ element: 'x' }] };
    const code = (page) => page.find('[data-iau-d-area="code"]').textContent;
    const partial = await diagnostics(t, '?tab=practices', { rows, fails: ['sys_script_include'] });
    assert.match(partial.status(), /Could not read: Script Include\./i);
    assert.match(code(partial), /not complete$/);
    assert.ok(!/Nothing found:[^.]*Script checks/.test(partial.root.textContent));
    assert.match(code(await diagnostics(t, '?tab=practices', { rows })), /nothing found$/);
});

test('Errors and Field: what could not be read is no empty result', async (t) => {
    const errors = await diagnostics(t, '?tab=errors', { fails: ['ecc_queue', 'sys_email'] });
    assert.match(errors.status(), /Could not read: MID Server \/ ECC, Email\./);
    assert.match(errors.find('[data-iau-d-empty]').textContent, /^Not complete/);
    assert.equal((await diagnostics(t, '?tab=errors')).find('[data-iau-d-empty]').textContent, 'No errors in this period.');
    const every = Object.keys(load(DIAGNOSTICS).SCRIPT_TABLES);
    const field = await diagnostics(t, '?tab=field&field=incident.state', { fails: every, rows: { sys_db_object: [{ name: 'incident', 'super_class.name': '' }] } });
    assert.match(field.status(), /Could not read: /);
    assert.match(field.find('[data-iau-d-empty]').textContent, /^Not complete/);
});

test('Releases: a code check that did not see every change says "not complete" with the counts', async (t) => {
    globalThis.DOMParser = class { parseFromString(xml) { return { documentElement: {}, querySelector: (selector) => (selector === 'parsererror') === xml.startsWith('broken') ? { nodeName: 'incident', getAttribute: () => '', children: [] } : null }; } };
    t.after(() => { delete globalThis.DOMParser; });
    const change = (payload) => ({ name: 'n', payload });
    const cases = [
        [[], /not complete/, /No changes could be read/],
        [[change('<ok>'), change(''), change('broken <x')], /not complete/, /2 of 3 changes could not be read\./],
        [Array.from({ length: 1000 }, () => change('<ok>')), /not complete/, /Only the first 1000 changes/],
        [[change('<ok>')], /Code check: No problems found/, null]
    ];
    for (const [rows, title, gap] of cases) {
        const page = openPage(t, { rootId: 'iau-releases-root', search: '?tab=releases&id=' + id('a'), answer: (url) => (url.endsWith('/config') ? reply(200, config()) : reply(200, { result: url.includes('sys_update_xml') ? rows : release() })) });
        load(RELEASES).startPage();
        await settle();
        page.find('[data-iau-r="code"]').click();
        await settle();
        const output = page.find('[data-iau-r="code-output"]').textContent;
        assert.match(output, title);
        assert.equal(output.includes('No problems found'), !gap);
        if (gap) for (const text of [output, page.find('[data-iau-d-status]').textContent]) assert.match(text, gap);
    }
});

/* ---------- Answers of another version ---------- */

const ODD = [null, {}, [], 'text', 5, [null], { releases: {}, sets: {}, entries: {}, batches: {} }, { releases: [null], sets: [null], entries: [null], batches: [null] }, { releases: [{}], sets: [{}], entries: [{}], batches: [{}] }];
const NONSENSE = /Cannot read|undefined|\[object|is not a function|NaN/;
const RELOAD = /The server gave an unexpected answer\. Reload the page/;

test('every tab: an answer of another shape gives one plain message', async (t) => {
    for (const odd of ODD) {
        const what = JSON.stringify(odd);
        const answer = () => reply(200, { result: odd });
        const start = await releases(t, '', { '/config': answer });
        assert.match(start.status(), RELOAD, 'config ' + what);
        assert.doesNotMatch(start.root.textContent, NONSENSE);
        const tabs = { '?tab=releases': '/releases', ['?tab=releases&id=' + id('a')]: '/releases/' + id('a'), '?tab=sets': '/update_sets', ['?tab=sets&check=' + id('a')]: '/update_sets?check=' + id('a'), '?tab=production': '/release_incoming', '?tab=audit': '/audit?page=0' };
        for (const [search, path] of Object.entries(tabs)) {
            const page = await releases(t, search, { [path]: answer });
            assert.match(page.status(), RELOAD, search + ' ' + what);
            assert.doesNotMatch(page.root.textContent, NONSENSE, search + ' ' + what);
            assert.ok(!page.root.textContent.includes('Loading'), search);
        }
        const empty = Array.isArray(odd) && !odd.length;
        for (const search of ['?tab=errors', '?tab=code&scope=x_acme_app', '?tab=code&table=sys_script&sys_id=' + id('a'), '?tab=practices', '?tab=rules', '?tab=field&field=incident.state']) {
            const page = await diagnostics(t, search, { answer });
            assert.doesNotMatch(page.root.textContent, NONSENSE, search + ' ' + what);
            // An empty list is a good answer of the Table API: nothing there.
            if (!empty || search === '?tab=rules') assert.match(page.status() + page.root.textContent, /unexpected answer|Could not read/, search + ' ' + what);
        }
    }
});

test('every action: an answer of another shape gives the plain message too', async (t) => {
    const path = '/releases/' + id('a');
    const open = release({ state: 'open', may: { remove: [id('d')], add: true, edit: true, check: true, submit: true } });
    for (const odd of ODD) {
        const answer = () => reply(200, { result: odd });
        const routes = { [path]: reply(200, { result: open }), '/release_candidates?text=': answer };
        for (const action of ['submit', 'check', 'update', 'remove']) routes[path + '/' + action] = answer;
        const page = await releases(t, '?tab=releases&id=' + id('a'), routes);
        const steps = [['add'], ['check'], ['submit', 'reason-ok'], ['edit', 'save']];
        for (const step of steps) {
            for (const name of step) await page.press(name);
            assert.match(page.status(), RELOAD, step + ' ' + JSON.stringify(odd));
            assert.doesNotMatch(page.root.textContent, NONSENSE, step + ' ' + JSON.stringify(odd));
        }
    }
});

test('Production: an odd answer for one batch stays on its row', async (t) => {
    for (const odd of [null, {}, [], { batch: null }, { batch: {} }]) {
        const page = await releases(t, '?tab=production', { '/release_incoming': reply(200, { result: { batches: [batch('a'), batch('b')], proves: '' } }), ['/release_incoming?batch=' + id('a')]: reply(200, { result: odd }), ['/release_incoming?batch=' + id('b')]: () => compared('b') });
        assert.deepEqual(marks(page), ['failed', 'match']);
        assert.match(page.root.textContent, RELOAD);
        assert.doesNotMatch(page.root.textContent, NONSENSE);
    }
});
