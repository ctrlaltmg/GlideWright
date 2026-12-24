'use strict';
/** Releases, the audit log and the policy: the real Script Includes on an in-memory instance. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInstance, newId } = require('./lib/glide');

const USER = 'x_iau_app.user', POWER = 'x_iau_app.power', MANAGER = 'x_iau_app.release_manager', APPROVER = 'x_iau_app.release_approver', AUDITOR = 'x_iau_app.auditor';
const payload = (table, id, body = '') => '<?xml version="1.0"?><record_update table="' + table + '"><' + table + ' action="INSERT_OR_UPDATE"><sys_id>' + id + '</sys_id>' + body + '</' + table + '></record_update>';
let counter = 0;

function instance(options = {}) {
    const app = createInstance({
        ...options,
        tables: { change_request: [], ...options.tables }
    });
    /** A committed update set with one change per [table, body] pair. */
    app.addSet = (name, changes = [['sys_script', '']], extra = {}) => {
        const set = { sys_id: newId(), name, state: 'complete', is_default: '0', application: 'global', remote_sys_id: newId(), sys_created_by: 'installer', ...extra };
        app.db.sys_update_set.push(set);
        for (const [table, body = '', more = {}] of changes) {
            const id = more.id || newId();
            app.db.sys_update_xml.push({ sys_id: newId(), update_set: set.sys_id, name: table + '_' + id, type: 'Business Rule', target_name: name + ' change', action: 'INSERT_OR_UPDATE', application: set.application, payload: payload(table, id, body), sys_created_by: 'dev.one', sys_recorded_at: (0x1000 + (++counter)).toString(16), ...more.fields });
        }
        return set;
    };
    app.asManager = () => app.as('rita', USER, MANAGER);
    app.asDeveloper = () => app.as('dev.two', USER, POWER);
    app.asApprover = () => app.as('ann', USER, APPROVER);
    /** An open release with the given sets, added by the developer. */
    app.open = (...sets) => {
        app.asManager();
        const made = app.releases.create({ name: 'January' });
        assert.equal(made.status, 200, made.message);
        app.asDeveloper();
        if (sets.length) {
            const added = app.releases.addSets(made.result.sysId, sets.map((s) => s.sys_id));
            assert.deepEqual(added.result.skipped, []);
        }
        return made.result.sysId;
    };
    app.set = (id) => app.db.sys_update_set.find((s) => s.sys_id === id);
    /** The audit entries, oldest first. */
    app.audit = () => app.db.syslog_app_scope.map((row) => JSON.parse(row.message.replace('[Instance Admin Utilities audit] ', '')));
    /** The release line in the description of its parent set. */
    app.stored = (id) => JSON.parse(app.set(id).description.match(/\[IAU-RELEASE v1 (.*)\]$/)[1]);
    return app;
}

test('the whole life of a release: create, add, submit, approve, deploy', () => {
    const app = instance();
    const one = app.addSet('Feature one'), two = app.addSet('Feature two');
    const id = app.open(one, two);
    const parent = id;
    const number = app.releases.get(id).result.number;
    assert.match(number, /^REL2027\d{4}-[0-9A-F]{4}$/);
    assert.equal(app.set(one.sys_id).parent, parent);
    assert.equal(app.set(parent).state, 'in progress');
    assert.equal(app.set(parent).name, number + ' January');

    app.asManager();
    const submitted = app.releases.submit(id, '');
    assert.equal(submitted.status, 200, submitted.message);
    assert.equal(submitted.result.state, 'frozen');
    assert.match(submitted.result.hash, /^[0-9a-f]{64}$/);

    app.asApprover();
    const approved = app.releases.approve(id, 'Reviewed with the board');
    assert.equal(approved.status, 200, approved.message);
    assert.equal(app.set(parent).state, 'complete');
    const line = app.stored(id);
    assert.deepEqual([line.setCount, line.updateCount, line.hash, line.approvedBy, line.submittedBy], [2, 2, submitted.result.hash, 'ann', 'rita']);

    app.asManager();
    assert.equal(app.releases.deploy(id, '').result.state, 'deployed');
    for (const action of ['cancel', 'reopen']) assert.equal(app.releases[action](id, 'A good long reason').status, 409);
    assert.deepEqual(app.audit().map((e) => e.action), ['release.create', 'release.add_set', 'release.add_set', 'release.submit', 'release.approve', 'release.deploy']);
});

test('every step refuses the wrong role', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.asDeveloper();
    assert.equal(app.releases.create({ name: 'X' }).status, 403);
    for (const action of ['submit', 'approve', 'reopen', 'deploy', 'cancel']) assert.equal(app.releases[action](id, 'A good long reason').status, 403, action);
    app.as('nobody');
    for (const action of ['get', 'check', 'submit', 'approve']) assert.equal(app.releases[action](id).status, 403, action);
    assert.equal(app.releases.list().status, 403);
    assert.equal(app.releases.candidates('').status, 403);
    assert.equal(app.releases.incoming().status, 403);
    assert.equal(app.governance.entries().status, 403);
    app.asApprover();
    assert.equal(app.releases.addSets(id, [newId()]).status, 403);
});

test('separation of duties holds for the creator, the adder, the author and for admins', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.asManager();
    app.releases.submit(id);
    app.as('rita', USER, MANAGER, APPROVER);
    assert.match(app.releases.approve(id, 'ok, looks good').message, /created this release/);
    app.as('dev.two', 'admin');
    assert.match(app.releases.approve(id, 'ok, looks good').message, /added an update set/);
    app.as('dev.one', 'admin');
    assert.match(app.releases.approve(id, 'ok, looks good').message, /made changes/);
    app.as('installer', USER, APPROVER);
    assert.match(app.releases.approve(id, 'ok, looks good').message, /made changes/);
    app.asApprover();
    assert.equal(app.releases.approve(id).status, 200);
});

test('contents that change after submitting cannot be approved', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.asManager();
    app.releases.submit(id);
    app.db.sys_update_xml[0].payload += '<!-- later -->';
    app.asApprover();
    const outcome = app.releases.approve(id);
    assert.equal(outcome.status, 409);
    assert.match(outcome.message, /changed after/);
    assert.equal(app.set(id).state, 'in progress');
    assert.equal(app.audit().at(-1).outcome, 'refused');
});

test('update sets slipped into or out of the batch outside the page block the release', () => {
    const app = instance();
    const one = app.addSet('One'), stray = app.addSet('Stray');
    const id = app.open(one);
    app.set(stray.sys_id).parent = id;
    app.asManager();
    let outcome = app.releases.submit(id);
    assert.equal(outcome.status, 409);
    assert.ok(app.releases.check(id).result.check.findings.some((f) => f.rule === 'outside' && f.records[0] === 'Stray'));
    app.set(stray.sys_id).parent = '';
    app.set(one.sys_id).parent = '';
    outcome = app.releases.submit(id);
    assert.ok(app.releases.check(id).result.check.findings.some((f) => f.rule === 'missing'));
    assert.equal(outcome.status, 409);
});

test('only complete, committed, free update sets can be added', () => {
    const app = instance();
    const id = app.open();
    const sets = [app.addSet('Open', undefined, { state: 'in progress' }), app.addSet('Default', undefined, { is_default: '1' }), app.addSet('Local', undefined, { remote_sys_id: '' }), app.addSet('Batched', undefined, { parent: newId() })];
    app.asDeveloper();
    const outcome = app.releases.addSets(id, sets.map((s) => s.sys_id).concat(newId()));
    assert.deepEqual(outcome.result.added, []);
    assert.equal(outcome.result.skipped.length, 5);
    const good = app.addSet('Good');
    assert.deepEqual(app.releases.candidates('').result.sets.map((s) => s.name), ['Good']);
    app.releases.addSets(id, [good.sys_id]);
    assert.deepEqual(app.releases.candidates('').result.sets, []);
    assert.match(app.releases.addSets(app.open(), [good.sys_id]).result.skipped[0].reason, /already in release/);
    assert.equal(app.releases.addSets(id, []).status, 400);
    assert.equal(app.releases.addSets(id, 'x').status, 400);
});

test('local sets only when the policy allows them, never in regulated mode', () => {
    const app = instance({ properties: { 'x_iau_app.release.allow_local_sets': 'true' } });
    app.addSet('Local', undefined, { remote_sys_id: '' });
    app.asDeveloper();
    assert.equal(app.releases.candidates('').result.sets.length, 1);
    app.properties['x_iau_app.policy.regulated'] = 'true';
    assert.equal(app.releases.candidates('').result.sets.length, 0);
});

test('a developer removes only their own update sets; a manager any', () => {
    const app = instance();
    const one = app.addSet('One'), two = app.addSet('Two');
    const id = app.open(one, two);
    app.as('dev.three', USER, POWER);
    assert.equal(app.releases.removeSet(id, one.sys_id).status, 403);
    app.asDeveloper();
    assert.equal(app.releases.removeSet(id, one.sys_id).status, 200);
    assert.equal(app.set(one.sys_id).parent, '');
    app.asManager();
    assert.equal(app.releases.removeSet(id, two.sys_id).result.sets, 0);
    assert.equal(app.releases.removeSet(id, two.sys_id).status, 404);
    assert.match(app.releases.submit(id).message, /no changes/);
});

test('reopen and cancel need a reason and put the update sets back', () => {
    const app = instance();
    const one = app.addSet('One');
    const id = app.open(one);
    app.asManager();
    app.releases.submit(id);
    app.asApprover();
    app.releases.approve(id);
    assert.equal(app.releases.reopen(id, 'no').status, 400);
    const open = app.releases.reopen(id, 'Wrong version of the rule');
    assert.equal(open.result.state, 'open');
    assert.equal(open.result.hash, '');
    assert.equal(app.set(id).state, 'in progress');
    assert.equal(app.stored(id).hash, undefined);
    app.asManager();
    const cancelled = app.releases.cancel(id, 'Not needed any more');
    assert.equal(cancelled.result.state, 'cancelled');
    assert.equal(cancelled.result.warning, undefined);
    assert.equal(app.set(one.sys_id).parent, '');
    assert.equal(app.set(id).state, 'ignore');
    app.asDeveloper();
    assert.equal(app.releases.candidates('').result.sets.length, 1);
});

test('regulated mode needs an approved change and a reason', () => {
    const app = instance({ properties: { 'x_iau_app.policy.regulated': 'true', 'x_iau_app.release.separation_of_duties': 'false' } });
    const id = app.open(app.addSet('One'));
    app.asManager();
    assert.match(app.releases.submit(id).message, /requires an approved change/);
    app.releases.update(id, { name: 'January', change: 'chg0001' });
    assert.match(app.releases.submit(id).message, /no change request CHG0001/);
    app.db.change_request.push({ sys_id: newId(), number: 'CHG0001', approval: 'requested' });
    assert.match(app.releases.submit(id).message, /not approved/);
    app.db.change_request[0].approval = 'approved';
    assert.equal(app.releases.submit(id).status, 200);
    app.asApprover();
    assert.match(app.releases.approve(id, 'ok').message, /reason/);
    assert.equal(app.releases.approve(id, 'Checked against the plan').status, 200);
    app.as('x', 'admin');
    const policy = app.governance.getPolicy();
    assert.equal(policy.separationOfDuties, true);
    for (const command of ['script', 'imp', 'form.edit', 'fill']) assert.equal(app.governance.isAllowed(command), false);
    assert.equal(app.governance.isAllowed('inc'), true);
});

test('nothing changes when the audit entry cannot be written', () => {
    let broken = false;
    const app = instance({ onUpdate: (table) => !(broken && table === 'syslog_app_scope') });
    const one = app.addSet('One'), two = app.addSet('Two');
    const id = app.open(one);
    broken = true;
    app.asDeveloper();
    assert.equal(app.releases.addSets(id, [two.sys_id]).status, 500);
    assert.ok(!app.set(two.sys_id).parent);
    app.asManager();
    assert.equal(app.releases.create({ name: 'Y' }).status, 500);
    assert.equal(app.releases.list().result.releases.length, 1);
    assert.equal(app.releases.submit(id).status, 500);
    assert.equal(app.stored(id).state, 'open');
    assert.ok(app.log.length > 0);
});

test('a parent set that cannot be created leaves no release behind', () => {
    const app = instance({ onUpdate: (table) => table !== 'sys_update_set' });
    app.asManager();
    assert.equal(app.releases.create({ name: 'Y' }).status, 500);
    assert.equal(app.db.sys_update_set.length, 0);
    const without = instance({ helper: false });
    without.asManager();
    assert.equal(without.releases.create({ name: 'Y' }).status, 501);
});

test('the input of a release is checked', () => {
    const app = instance();
    app.asManager();
    assert.equal(app.releases.create({}).status, 400);
    assert.equal(app.releases.create({ name: 'A', targetDate: '2027-02-30' }).status, 400);
    assert.equal(app.releases.create({ name: 'A', targetDate: '2027-02-28', change: 'CHG 1' }).status, 400);
    assert.equal(app.releases.create({ name: '  A \n b ', targetDate: '2028-02-29' }).result.name, 'A b');
    assert.equal(app.releases.get("x' OR 1").status, 404);
});

test('the check finds each kind of problem, and says nothing about clean sets', () => {
    const app = instance();
    const clean = app.open(app.addSet('Clean'));
    assert.deepEqual(app.releases.check(clean).result.check.findings, []);

    const shared = newId(), dependency = newId();
    app.db.sys_metadata.push({ sys_id: dependency, sys_update_name: 'sys_script_include_' + dependency, sys_name: 'Helper' });
    const risky = app.addSet('Risky', [
        ['sys_script', '<script>var password = "hunter2hunter2"; var u = "https://acmetest.service-now.com/x";</script>'],
        ['sys_script', '<ref>' + dependency + '</ref>', { id: shared }],
        ['sys_security_acl'], ['sys_user'],
        ['sys_script', '', { fields: { action: 'DELETE' } }],
        ['sys_dictionary', '', { fields: { action: 'DELETE' } }],
        ['sys_script', '', { fields: { application: 'b'.repeat(32) } }]
    ]);
    const mine = app.addSet('Mine', [['sys_script', '', { id: shared }], ['sys_script_include', '', { id: dependency }]], { state: 'in progress', remote_sys_id: '' });
    const id = app.open(risky);
    const check = app.releases.check(id).result.check;
    const rules = Object.fromEntries(check.findings.map((f) => [f.rule, f]));
    assert.deepEqual(Object.keys(rules).sort(), ['collision', 'delete', 'delete_schema', 'dependency', 'instance_data', 'instance_url', 'newer', 'scope_mix', 'secret', 'security']);
    assert.match(rules.dependency.records[0], /Helper \(Mine\)/);
    assert.equal(rules.scope_mix.level, 'error');
    assert.ok(!JSON.stringify(check).includes('hunter2'), 'the secret itself is never shown or stored');
    app.asManager();
    assert.equal(app.releases.submit(id).status, 409);
    // Released before: no longer a missing dependency.
    app.set(mine.sys_id).state = 'complete';
    assert.ok(!app.releases.check(id).result.check.findings.some((f) => f.rule === 'dependency' || f.rule === 'collision'));
});

test('look-alikes of secrets are not reported', () => {
    const app = instance();
    const id = app.open(app.addSet('S', [['sys_script', '<script>var password = gs.getProperty("x.password"); var secret = ""; var token = "short"; // password: see "vault"</script>']]));
    assert.deepEqual(app.releases.check(id).result.check.findings, []);
});

test('nested batches, records in two sets and other releases', () => {
    const app = instance();
    const record = newId();
    const base = app.addSet('Base', []), child = app.addSet('Child', [['sys_script', '', { id: record }]], { parent: base.sys_id });
    const id = app.open(base);
    let check = app.releases.check(id).result.check;
    assert.equal(check.sets, 2);
    assert.equal(check.updates, 1);
    assert.deepEqual(check.findings, []);
    app.open(app.addSet('Elsewhere', [['sys_script', '', { id: record }]]));
    check = app.releases.check(id).result.check;
    assert.ok(check.findings.some((f) => f.rule === 'other_release'));
    assert.ok(child);
});

test('production sees whether a retrieved batch is what was approved', () => {
    const app = instance();
    const one = app.addSet('One'), two = app.addSet('Two');
    const id = app.open(one, two);
    app.asManager();
    app.releases.submit(id);
    app.asApprover();
    app.releases.approve(id);
    // What retrieving does: the same sets, names and payloads as remote records.
    const parent = app.set(id);
    const remote = { sys_id: newId(), name: parent.name, description: parent.description, state: 'loaded', sys_created_on: '2027-01-02 00:00:00' };
    app.db.sys_remote_update_set.push(remote);
    for (const set of [one, two]) {
        const copy = { sys_id: newId(), name: set.name, parent: remote.sys_id, state: 'in_hierarchy' };
        app.db.sys_remote_update_set.push(copy);
        for (const update of app.db.sys_update_xml.filter((u) => u.update_set === set.sys_id)) app.db.sys_update_xml.push({ ...update, sys_id: newId(), update_set: '', remote_update_set: copy.sys_id });
    }
    let batch = app.releases.incoming().result.batches[0];
    assert.equal(batch.matches, true, JSON.stringify(batch));
    assert.equal(batch.number, app.releases.get(id).result.number);
    assert.equal(batch.approvedBy, 'ann');
    app.db.sys_update_xml.at(-1).payload += ' ';
    batch = app.releases.incoming().result.batches[0];
    assert.equal(batch.matches, false);
    app.db.sys_update_xml.pop();
    batch = app.releases.incoming().result.batches[0];
    assert.equal(batch.matches, false);
    assert.equal(batch.updates, 1);
    assert.equal(batch.expectedUpdates, 2);
    remote.description = remote.description.replace('"state":"approved"', '"state":"open"');
    assert.match(app.releases.incoming().result.batches[0].problem, /not approved/);
    remote.description = '[IAU-RELEASE v1 {damaged]';
    assert.match(app.releases.incoming().result.batches[0].problem, /damaged/);
});

test('a batch committed in production is not a release there', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.db.sys_update_set.push({ ...app.set(id), sys_id: newId(), remote_sys_id: newId() });
    // The same description copied by hand into another set.
    app.db.sys_update_set.push({ ...app.set(id), sys_id: newId() });
    assert.deepEqual(app.releases.list().result.releases.map((r) => r.sysId), [id]);
});

test('two people changing a release at once: the second is refused, nothing is lost', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.asManager();
    const helper = new app.sandbox.x_iau_app_UpdateSets();
    const mine = helper.getRelease(id), theirs = helper.getRelease(id);
    theirs.name = 'Theirs';
    assert.equal(helper.saveRelease(theirs).ok, true);
    mine.name = 'Mine';
    const late = helper.saveRelease(mine);
    assert.equal(late.status, 409);
    assert.match(late.message, /meanwhile/);
    assert.equal(app.stored(id).name, 'Theirs');
});

test('an addition that cannot be saved is undone', () => {
    let full = false;
    const app = instance({ onUpdate: (table, row) => !(full && table === 'sys_update_set' && /IAU-RELEASE/.test(row.description || '')) });
    const one = app.addSet('One');
    const id = app.open();
    full = true;
    assert.equal(app.releases.addSets(id, [one.sys_id]).status, 500);
    assert.ok(!app.set(one.sys_id).parent);
});

test('the most a release can hold fits in its description, and more is refused', () => {
    const app = instance();
    app.asManager();
    const id = app.releases.create({ name: 'N'.repeat(80), description: 'd'.repeat(300), change: 'CHG' + '1'.repeat(37), targetDate: '2027-01-31' }).result.sysId;
    app.asDeveloper();
    const sets = Array.from({ length: 76 }, (_, i) => app.addSet('S' + i).sys_id);
    assert.equal(app.releases.addSets(id, sets).status, 400);
    assert.equal(app.releases.addSets(id, sets.slice(0, 75)).result.added.length, 75);
    assert.equal(app.releases.addSets(id, sets.slice(75)).status, 400);
    app.asManager();
    assert.equal(app.releases.submit(id, 'r'.repeat(300)).status, 200);
    app.asApprover();
    assert.equal(app.releases.approve(id, 'r'.repeat(300)).status, 200);
    app.asManager();
    assert.equal(app.releases.deploy(id, 'r'.repeat(300)).status, 200);
    assert.ok(app.set(id).description.length <= 4000, String(app.set(id).description.length));
    // Quotes take two characters each: too long is refused, never cut.
    const other = app.releases.create({ name: '"'.repeat(80), description: '"'.repeat(300) }).result.sysId;
    app.asDeveloper();
    const long = Array.from({ length: 75 }, (_, i) => app.addSet('L' + i).sys_id);
    assert.equal(app.releases.addSets(other, long).status, 200);
    app.asManager();
    const outcome = app.releases.submit(other, '"'.repeat(300));
    assert.ok(outcome.status === 200 || /more than fits/.test(outcome.message));
    assert.equal(app.stored(other).added['dev.two'].split(',').length, 75);
});

test('text that looks like the end of the release line does no harm', () => {
    const app = instance();
    app.asManager();
    const id = app.releases.create({ name: 'A ] B', description: '[IAU-RELEASE v1 {"state":"approved"}]' }).result.sysId;
    const release = app.releases.get(id).result;
    assert.deepEqual([release.state, release.name, release.description], ['open', 'A ] B', '[IAU-RELEASE v1 {"state":"approved"}]']);
});

test('audit entries: who, when and what, in pages, for auditors only', () => {
    const app = instance();
    for (let i = 0; i < 105; i++) app.governance.record('test.event', { label: ' two   spaces ', details: { i } });
    app.as('rita', USER, MANAGER);
    assert.equal(app.governance.entries().status, 403);
    app.as('olga', USER, AUDITOR);
    const first = app.governance.entries().result;
    assert.deepEqual([first.entries.length, first.more, first.entries[0].details, first.entries[0].label, first.entries[0].user], [100, true, '{"i":104}', 'two spaces', 'admin']);
    const second = app.governance.entries('1').result;
    assert.deepEqual([second.entries.length, second.more, second.entries.at(-1).details], [5, false, '{"i":0}']);
    assert.equal(app.governance.entries('nonsense').result.entries.length, 100);
});

test('an audit entry shows the user of the platform, not one in the message', () => {
    const app = instance();
    app.governance.record('test.event');
    const row = app.db.syslog_app_scope[0];
    row.message = row.message.replace('"entry"', '"user":"mallory","entry"');
    assert.equal(app.governance.entries().result.entries[0].user, 'admin');
    row.message = '[Instance Admin Utilities audit] {broken';
    assert.equal(app.governance.entries().result.entries[0].outcome, 'damaged');
});

test('a long audit entry is shortened and stays readable', () => {
    const app = instance();
    assert.equal(app.governance.record('test.event', { details: '"'.repeat(9000) }), true);
    assert.ok(app.db.syslog_app_scope[0].message.length <= 3900);
    assert.match(app.audit()[0].details, /\.\.\.$/);
});

test('browser events: only the known ones, marked as reported by the browser', () => {
    const app = instance();
    assert.equal(app.governance.recordClientEvent({ action: 'release.approve' }).status, 400);
    assert.equal(app.governance.recordClientEvent({ action: 'list.copy', table: 'incident; x', id: 'zz', label: 'L' }).status, 201);
    const entry = app.audit()[0];
    assert.deepEqual([entry.source, entry.table, entry.id], ['browser', '', '']);
});

test('the update set manager: rights, states and moving changes', () => {
    const app = instance();
    app.asDeveloper();
    assert.equal(app.releases.manageUpdateSet('create', { name: 'X' }).status, 403);
    app.as('root', 'admin');
    const made = app.releases.manageUpdateSet('create', { name: ' New  set ' }).result;
    assert.equal(made.name, 'New set');
    assert.equal(app.releases.manageUpdateSet('drop', {}).status, 400);
    assert.equal(app.releases.manageUpdateSet('create', { name: 'X', application: 'nope' }).status, 400);
    const source = app.addSet('Source', [['sys_script'], ['sys_script', '', { fields: { application: 'c'.repeat(32) } }]], { state: 'in progress', remote_sys_id: '' });
    const other = app.addSet('Other app', [['sys_script']], { state: 'in progress', application: 'c'.repeat(32) });
    const done = app.addSet('Done', [['sys_script']]);
    const ids = app.db.sys_update_xml.filter((u) => [source.sys_id, other.sys_id, done.sys_id].includes(u.update_set)).map((u) => u.sys_id);
    const moved = app.releases.manageUpdateSet('move', { sysId: made.sysId, updates: ids }).result;
    assert.equal(moved.moved.length, 1);
    assert.deepEqual(moved.skipped.map((s) => s.reason).sort(), ['another application', 'another application', 'its update set is not in progress']);
    // The change of the other application, captured in a global set, can go to a set of its own application.
    const stray = app.releases.updatesOf(source.sys_id).result.updates;
    assert.deepEqual(stray.map((u) => u.application), ['c'.repeat(32)]);
    assert.equal(app.releases.manageUpdateSet('move', { sysId: other.sys_id, updates: [stray[0].sysId] }).result.moved.length, 1);
    assert.equal(app.releases.manageUpdateSet('rename', { sysId: made.sysId, name: 'Renamed' }).status, 200);
    assert.equal(app.releases.manageUpdateSet('complete', { sysId: made.sysId }).status, 200);
    assert.equal(app.releases.manageUpdateSet('rename', { sysId: made.sysId, name: 'Late' }).status, 409);
    assert.equal(app.releases.manageUpdateSet('reopen', { sysId: made.sysId }).status, 200);
    assert.equal(app.releases.manageUpdateSet('reopen', { sysId: done.sys_id }).status, 409);
});

test('the manager cannot touch the sets of a release', () => {
    const app = instance();
    const one = app.addSet('One');
    const id = app.open(one);
    app.as('root', 'admin');
    for (const set of [one.sys_id, id]) assert.match(app.releases.manageUpdateSet('rename', { sysId: set, name: 'Z' }).message, /belongs to a release/);
});

test('the global helper guards itself against direct calls', () => {
    const app = instance();
    const one = app.addSet('One'), two = app.addSet('Two');
    const id = app.open(one);
    const parent = id;
    app.as('nobody', USER);
    assert.equal(app.helper.setReleaseMember(two.sys_id, parent, true).status, 403);
    assert.equal(app.helper.createRelease('X', {}).status, 403);
    app.as('root', 'admin');
    assert.equal(app.helper.setReleaseMember(two.sys_id, one.sys_id, true).status, 404);
    const helper = new app.sandbox.x_iau_app_UpdateSets();
    const stored = helper.getRelease(parent);
    for (const state of ['approved', 'deployed', 'made up']) assert.equal(helper.saveRelease({ ...stored, state }).status, 409);
    assert.equal(helper.saveRelease({ ...stored, createdBy: 'somebody', number: 'X' }).ok, true);
    assert.deepEqual([app.stored(id).createdBy, app.stored(id).number], ['rita', stored.number]);
    assert.equal(helper.saveRelease({ ...helper.getRelease(parent), state: 'frozen' }).ok, true);
    app.as('dev.two', USER, POWER);
    assert.equal(helper.saveRelease({ ...helper.getRelease(parent), state: 'approved' }).status, 403);
    assert.equal(app.helper.setReleaseMember(two.sys_id, parent, true).status, 409);
    assert.equal(app.helper.setReleaseMember(one.sys_id, parent, false).status, 409);
});
