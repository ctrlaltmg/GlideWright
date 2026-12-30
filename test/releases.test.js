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
    /** The first retrieved batch, compared. */
    app.compared = () => app.releases.incoming(app.releases.incoming().result.batches[0].sysId).result.batch;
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
    assert.match(app.releases.submit(id).message, /closed or cancelled/);
    app.db.change_request[0].active = '1';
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

test('a log entry that appears late does not stop a step', () => {
    const app = instance({ lateLog: 3 });
    app.asManager();
    const created = app.releases.create({ name: 'Late' });
    assert.equal(created.status, 200);
    assert.deepEqual(app.audit().map((e) => [e.action, e.outcome]), [['release.create', 'done']]);
    assert.deepEqual(app.log, [], 'nothing is reported as not written');
});

test('a log that goes silent while sets are added is waited for once, and every set is taken out again', () => {
    let entries = Infinity;
    const app = instance({ onUpdate: (table) => table !== 'syslog_app_scope' || --entries >= 0 });
    const sets = Array.from({ length: 12 }, (_, i) => app.addSet('Set ' + i));
    const id = app.open(app.addSet('First'));
    app.sandbox.IAUGovernance.READ_BACK_MS = 150;
    entries = 11;
    app.asDeveloper();
    const from = Date.now();
    assert.equal(app.releases.addSets(id, sets.map((set) => set.sys_id)).status, 500);
    const took = Date.now() - from;
    assert.ok(took >= 150 && took < 600, 'one wait, not one for each entry: ' + took + ' ms');
    assert.ok(sets.every((set) => !app.set(set.sys_id).parent));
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
    assert.equal(app.releases.create({ name: 'A', targetDate: '0001-01-01' }).status, 400);
    assert.equal(app.releases.create({ name: { toString: 1 } }).status, 400);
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
    let batch = app.compared();
    assert.equal(batch.matches, true, JSON.stringify(batch));
    assert.equal(batch.number, app.releases.get(id).result.number);
    assert.equal(batch.approvedBy, 'ann');
    app.db.sys_update_xml.at(-1).payload += ' ';
    batch = app.compared();
    assert.equal(batch.matches, false);
    app.db.sys_update_xml.pop();
    batch = app.compared();
    assert.equal(batch.matches, false);
    assert.equal(batch.updates, 1);
    assert.equal(batch.expectedUpdates, 2);
    remote.description = remote.description.replace('"state":"approved"', '"state":"open"');
    assert.match(app.compared().problem, /not approved/);
    remote.description = '[IAU-RELEASE v1 {damaged]';
    assert.match(app.compared().problem, /damaged/);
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
    assert.match(app.audit()[0].details, /\.\.\. \(cut\)$/);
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
    assert.equal(helper.saveRelease({ ...helper.getRelease(parent), state: 'frozen' }).status, 400, 'no fingerprint');
    assert.equal(helper.saveRelease({ ...helper.getRelease(parent), state: 'frozen', hash: 'a'.repeat(64), submittedBy: 'bob' }).ok, true);
    assert.equal(app.stored(id).submittedBy, 'root', 'the helper writes who did it');
    app.as('dev.two', USER, POWER);
    assert.equal(helper.saveRelease({ ...helper.getRelease(parent), state: 'approved' }).status, 403);
    assert.equal(app.helper.setReleaseMember(two.sys_id, parent, true).status, 409);
    assert.equal(app.helper.setReleaseMember(one.sys_id, parent, false).status, 409);
});

/* ---------- Findings of the security audit ---------- */

/** A submitted release with one committed set. */
function submitted(app, ...sets) {
    const id = app.open(...(sets.length ? sets : [app.addSet('One')]));
    app.asManager();
    const outcome = app.releases.submit(id, 'Ready for the approver');
    assert.equal(outcome.status, 200, outcome.message);
    return id;
}
const approveAs = (app, id, name = 'ann', ...roles) => { app.as(name, USER, APPROVER, ...roles); return app.releases.approve(id, 'Checked against the plan'); };

test('duties: the last person who changed an update cannot approve it, whoever captured it first', () => {
    for (const change of [{ sys_updated_by: 'ann' }, { payload: '<x><sys_updated_by>ann</sys_updated_by></x>' }]) {
        const app = instance();
        const id = submitted(app, app.addSet('One', [['sys_script', '', { fields: change }]]));
        app.asApprover();
        assert.match(app.releases.get(id).result.may.approveProblem, /made changes/);
        assert.equal(approveAs(app, id).status, 403);
        assert.equal(approveAs(app, id, 'olga').status, 200);
    }
    const app = instance();
    const id = submitted(app, app.addSet('One', [['sys_script', '', { fields: { payload: '<x><sys_updated_by>a&amp;b</sys_updated_by></x>' } }]]));
    assert.equal(approveAs(app, id, 'a&b').status, 403);
});

test('duties: whoever edited the release cannot approve it', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.as('ann', USER, MANAGER, APPROVER);
    assert.equal(app.releases.update(id, { name: 'Other', change: 'CHG1' }).status, 200);
    assert.deepEqual(app.stored(id).editedBy, ['ann']);
    app.asManager();
    app.releases.submit(id);
    assert.match(approveAs(app, id).message, /edited this release/);
    assert.equal(approveAs(app, id, 'olga').status, 200);
});

test('duties: no submitting or approving while impersonating, and the log names the real person', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.as('root', 'admin');
    app.impersonate('rita', USER, MANAGER);
    assert.match(app.releases.submit(id).message, /impersonates/);
    app.asManager();
    app.releases.submit(id);
    app.impersonate('ann', USER, APPROVER);
    assert.match(app.releases.get(id).result.may.approveProblem, /impersonates/);
    assert.equal(app.releases.approve(id, 'Approved as somebody else').status, 403);
    const entry = app.audit().at(-1);
    assert.deepEqual([entry.action, entry.outcome, entry.realUser], ['release.approve', 'refused', 'rita']);
    assert.equal(app.stored(id).state, 'frozen');
});

test('duties: an impersonation check that fails counts as impersonating', () => {
    const app = instance();
    const id = submitted(app);
    for (const getSession of [undefined, () => ({}), () => ({ isImpersonating: () => { throw new Error('not allowed'); } }), () => ({ isImpersonating: () => null })]) {
        app.sandbox.gs.getSession = getSession;
        assert.equal(approveAs(app, id).status, 403);
    }
    app.sandbox.gs.getSession = () => ({ isImpersonating: () => false });
    assert.equal(approveAs(app, id).status, 200);
});

test('without separation of duties impersonating is allowed, and logged', () => {
    const app = instance({ properties: { 'x_iau_app.release.separation_of_duties': 'false' } });
    const id = submitted(app);
    app.impersonate('ann', USER, APPROVER);
    assert.equal(app.releases.approve(id, 'ok').status, 200);
    assert.equal(app.audit().at(-1).realUser, 'rita');
    app.as('olga', USER, AUDITOR);
    assert.equal(app.governance.entries().result.entries[0].realUser, 'rita');
});

test('what a person did while impersonating counts as theirs', () => {
    const app = instance();
    app.as('ann', USER, MANAGER, APPROVER);
    app.impersonate('bob', USER, MANAGER);
    const id = app.releases.create({ name: 'Mine' }).result.sysId;
    app.asDeveloper();
    app.releases.addSets(id, [app.addSet('One').sys_id]);
    app.asManager();
    assert.equal(app.releases.submit(id).status, 200);
    assert.match(approveAs(app, id).message, /application log/);
    assert.equal(approveAs(app, id, 'olga').status, 200);
});

test('local changes cannot travel inside a committed batch or in the parent', () => {
    for (const regulated of ['true', 'false']) {
        const app = instance({ properties: { 'x_iau_app.policy.regulated': regulated } });
        const base = app.addSet('Base');
        app.addSet('Local child', [['sys_script']], { parent: base.sys_id, remote_sys_id: '' });
        const id = app.open(base);
        app.asManager();
        const finding = app.releases.check(id).result.check.findings.find((f) => f.rule === 'local');
        assert.deepEqual([finding.level, finding.records], ['error', ['Local child']]);
        assert.equal(app.releases.submit(id).status, 409);
    }
    const allowed = instance({ properties: { 'x_iau_app.release.allow_local_sets': 'true' } });
    assert.ok(submitted(allowed, allowed.addSet('Local', [['sys_script']], { remote_sys_id: '' })));
    const app = instance();
    const id = app.open(app.addSet('One'));
    app.db.sys_update_xml.push({ ...app.db.sys_update_xml[0], sys_id: newId(), name: 'sys_script_' + newId(), update_set: id, target_name: 'Slipped in' });
    app.asManager();
    const rules = app.releases.check(id).result.check.findings.map((f) => f.rule);
    assert.deepEqual(rules, ['in_parent'], 'and the parent does not collide with itself');
    assert.equal(app.releases.submit(id).status, 409);
});

test('a description that was edited does not get past the application log', () => {
    const app = instance();
    const id = submitted(app);
    app.set(id).description = app.set(id).description.replaceAll('"rita"', '"bob"');
    assert.match(approveAs(app, id, 'rita').message, /created this release/);
    assert.equal(app.stored(id).state, 'frozen');

    const other = submitted(app, app.addSet('Two'));
    app.db.sys_update_xml.at(-1).payload = '<evil/>';
    const row = app.db.sys_update_xml.at(-1);
    const sha = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
    app.set(other).description = app.set(other).description.replace(app.stored(other).hash, sha(row.name + '|' + row.action + '|' + sha(row.payload)));
    assert.match(approveAs(app, other).message, /not the one that was submitted/);
    assert.equal(app.audit().at(-1).outcome, 'refused');
});

test('an adder or submitter who removes their name from the description is found in the log', () => {
    const app = instance();
    const id = submitted(app);
    app.set(id).description = app.set(id).description.replace('"dev.two"', '"bob"');
    for (const set of app.db.sys_update_set) set.sys_updated_by = 'bob';
    assert.match(approveAs(app, id, 'dev.two').message, /application log/);
});

test('without the submit entry in the log the release has to be submitted again', () => {
    const app = instance();
    const id = submitted(app);
    app.db.syslog_app_scope.length = 0;
    const outcome = approveAs(app, id);
    assert.equal(outcome.status, 409);
    assert.match(outcome.message, /submit it again/);
    app.releases.reopen(id, 'The log was rotated');
    app.asManager();
    app.releases.submit(id);
    assert.equal(approveAs(app, id).status, 200);
});

test('entries that any user can write do not block or fake an approval', () => {
    const app = instance();
    const id = submitted(app);
    app.sandbox.IAUGovernance.LIMITS.trail = 20;
    app.as('mallory', USER);
    for (let i = 0; i < 30; i++) {
        app.governance.recordClientEvent({ action: 'list.copy', table: 'sys_update_set', id, details: '"source":"server" "outcome":"done"' });
        assert.equal(app.releases.approve(id).status, 403);
    }
    assert.equal(app.audit().at(-1).outcome, 'refused');
    assert.equal(approveAs(app, id).status, 200);
    app.sandbox.IAUGovernance.LIMITS.trail = 2;
    const other = submitted(app, app.addSet('Two'));
    assert.match(approveAs(app, other).message, /too many entries/);
});

test('the global helper refuses an own approval and never takes a name from the caller', () => {
    const app = instance({ properties: { 'x_iau_app.policy.regulated': 'true', 'x_iau_app.release.separation_of_duties': 'false' } });
    const id = app.open(app.addSet('One'));
    const helper = new app.sandbox.x_iau_app_UpdateSets();
    const hash = 'a'.repeat(64);
    app.as('rita', USER, MANAGER, APPROVER);
    assert.equal(helper.saveRelease({ ...helper.getRelease(id), state: 'frozen', hash }).ok, true);
    assert.match(helper.saveRelease({ ...helper.getRelease(id), state: 'approved', createdBy: 'x', submittedBy: 'x' }).message, /created this release/);
    app.as('dev.two', USER, APPROVER);
    assert.match(helper.saveRelease({ ...helper.getRelease(id), state: 'approved' }).message, /added an update set/);
    app.asApprover();
    assert.equal(helper.saveRelease({ ...helper.getRelease(id), state: 'approved', approvedBy: 'olga', hash: '0'.repeat(64), added: {}, name: 'X' }).ok, true);
    const line = app.stored(id);
    assert.deepEqual([line.approvedBy, line.hash, line.name, Object.keys(line.added)], ['ann', hash, 'January', ['dev.two']]);
});

test('the global helper: a developer cannot edit, forge an adder or take out a set of somebody else', () => {
    const app = instance();
    const one = app.addSet('One');
    const id = app.open(one);
    const helper = new app.sandbox.x_iau_app_UpdateSets();
    app.as('eve', USER, POWER);
    assert.equal(helper.saveRelease({ ...helper.getRelease(id), name: 'Eve' }).status, 403);
    assert.equal(helper.saveRelease({ ...helper.getRelease(id), added: { bob: newId() } }).status, 403);
    assert.equal(helper.saveRelease(helper.getRelease(id), 'Eve was here').ok, true);
    assert.match(app.set(id).name, /January$/, 'and cannot rename the parent either');
    assert.equal(helper.setReleaseMember(one.sys_id, id, false).status, 403);
    assert.equal(app.set(one.sys_id).parent, id);
});

test('an older global helper is not used', () => {
    const app = instance();
    app.sandbox.x_iau_app_UpdateSets.prototype.releaseRules = undefined;
    app.asManager();
    assert.equal(app.releases.create({ name: 'X' }).status, 501);
});

test('the fingerprint notices which of two versions of a record is the newest', () => {
    const app = instance();
    const record = newId();
    const change = (recorded, body) => [['sys_script', body, { id: record, fields: { sys_recorded_at: recorded } }]];
    const id = submitted(app, app.addSet('Old', change('9ff', '<a/>')), app.addSet('New', change('1000', '<b/>')));
    const rows = app.db.sys_update_xml;
    rows[0].sys_recorded_at = '1001';
    assert.match(approveAs(app, id).message, /contents changed/);
    rows[0].sys_recorded_at = 'a00';
    assert.equal(approveAs(app, id).status, 200, 'the same order is the same contents');
});

test('releases approved with the first fingerprint format still verify', () => {
    const app = instance();
    const record = newId();
    const id = submitted(app, app.addSet('A', [['sys_script', '<a/>', { id: record }]]), app.addSet('B', [['sys_script', '<b/>', { id: record }]]));
    assert.equal(approveAs(app, id).status, 200);
    // What version 1.0.0 wrote: no format, and the hash of name, action and payload only.
    const sha = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
    const old = sha(app.db.sys_update_xml.map((u) => u.name + '|' + u.action + '|' + sha(u.payload)).sort().join('\n'));
    const now = app.stored(id).hash;
    assert.notEqual(old, now);
    app.set(id).description = app.set(id).description.replace(now, old).replace('"hashFormat":2,', '');
    app.db.sys_remote_update_set.push({ sys_id: 'e'.repeat(32), name: 'R', description: app.set(id).description, state: 'loaded' });
    for (const row of [...app.db.sys_update_xml]) app.db.sys_update_xml.push({ ...row, sys_id: newId(), update_set: '', remote_update_set: 'e'.repeat(32) });
    app.asManager();
    assert.equal(app.compared().matches, true);
    assert.match(app.releases.incoming().result.proves, /source instance/);
    app.db.sys_remote_update_set[0].description = app.set(id).description.replace('"hash"', '"hashFormat":3,"hash"');
    assert.match(app.compared().problem, /newer version/);
    // The log of version 1.0.0: no format there either, and no "of", "at" or "entry" order.
    for (const row of app.db.syslog_app_scope) row.message = row.message.replace(now, old).replace(/\\"hashFormat\\":2,/, '').replace(/"at":\d+,/, '');
    assert.equal(app.releases.deploy(id).status, 200);
});

test('one damaged release line does not break the others', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    for (const damage of [{ added: { bob: 1 } }, { added: [] }, { added: { bob: 'x' } }, { added: {}, name: 5 }, { added: {}, change: {} }, { added: {}, editedBy: 'bob' }]) {
        const set = app.addSet('Bad', [], { remote_sys_id: '' });
        set.description = '[IAU-RELEASE v1 ' + JSON.stringify({ number: 'X', name: 'X', set: set.sys_id, state: 'open', ...damage }) + ']';
    }
    app.asManager();
    assert.deepEqual(app.releases.list().result.releases.map((r) => r.sysId), [id]);
    assert.equal(app.releases.submit(id).status, 200);
});

test('contents that changed after the approval cannot be marked as deployed', () => {
    const app = instance();
    const id = submitted(app);
    approveAs(app, id);
    app.db.sys_update_xml[0].payload += ' ';
    app.asManager();
    assert.equal(app.releases.deploy(id).status, 409);
    assert.deepEqual([app.audit().at(-1).action, app.audit().at(-1).outcome], ['release.deploy', 'refused']);
});

test('refused approvals are in the log', () => {
    const app = instance();
    const id = submitted(app);
    assert.equal(approveAs(app, id, 'rita').status, 403);
    app.asDeveloper();
    assert.equal(app.releases.approve(id).status, 403);
    const refused = app.audit().slice(-2);
    assert.deepEqual(refused.map((e) => [e.action, e.outcome, e.id]), [['release.approve', 'refused', id], ['release.approve', 'refused', id]]);
});

test('the create entry in the log names the update set of the release', () => {
    const app = instance();
    app.asManager();
    const id = app.releases.create({ name: 'X' }).result.sysId;
    assert.equal(app.audit()[0].id, id);
});

test('the log of a move names every change, also with junk in the list, and what stayed', () => {
    const app = instance();
    const source = app.addSet('S', Array.from({ length: 99 }, () => ['sys_script']), { state: 'in progress', remote_sys_id: '' });
    const target = app.addSet('T', [], { state: 'in progress', remote_sys_id: '' });
    const ids = app.db.sys_update_xml.filter((u) => u.update_set === source.sys_id).map((u) => u.sys_id);
    app.as('root', 'admin');
    const gone = newId();
    assert.equal(app.releases.manageUpdateSet('move', { sysId: target.sys_id, name: 'n'.repeat(300), updates: [...ids, gone] }).result.moved.length, 99);
    const [asked, left] = app.audit();
    assert.deepEqual(asked.details.split(','), [...ids, gone]);
    assert.deepEqual([left.outcome, left.details], ['partial', 'Not moved: ' + gone]);
    const back = app.addSet('Back', [], { state: 'in progress', remote_sys_id: '' });
    app.releases.manageUpdateSet('move', { sysId: back.sys_id, updates: ['x'.repeat(5000), { a: 1 }, ids[0]] });
    assert.equal(app.audit().at(-1).details, ids[0]);
});

test('checking an update set needs read access to it', () => {
    const app = instance({ unreadable: ['sys_update_set'] });
    const set = app.addSet('Not yours');
    app.asDeveloper();
    assert.equal(app.releases.checkUpdateSet(set.sys_id).status, 404);
});

test('a change request on two active releases gives a warning', () => {
    const app = instance();
    app.asManager();
    app.releases.create({ name: 'First', change: 'CHG7' });
    const id = app.releases.create({ name: 'Second', change: 'CHG7' }).result.sysId;
    const finding = app.releases.check(id).result.check.findings.find((f) => f.rule === 'change_reused');
    assert.match(finding.records[0], /First$/);
});

test('an addition that stays behind when a submit comes in between is reported', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    const two = app.addSet('Two');
    const proto = app.sandbox.x_iau_app_UpdateSets.prototype;
    const save = proto.saveRelease;
    proto.saveRelease = function(release, name) {
        proto.saveRelease = save;
        app.asManager();
        assert.equal(this.saveRelease({ ...this.getRelease(id), state: 'frozen', hash: 'a'.repeat(64) }).ok, true);
        app.asDeveloper();
        return this.saveRelease(release, name);
    };
    const outcome = app.releases.addSets(id, [two.sys_id]);
    assert.equal(outcome.status, 409);
    assert.match(outcome.message, /still in the batch.*Two/);
    assert.equal(app.audit().at(-1).outcome, 'partial');
});

test('approving, checking and showing a release read each payload once at most', () => {
    const app = instance();
    const id = submitted(app);
    let digests = 0;
    const original = app.sandbox.GlideDigest;
    app.sandbox.GlideDigest = class extends original { getSHA256Hex(value) { digests++; return super.getSHA256Hex(value); } };
    app.asApprover();
    app.releases.get(id);
    assert.equal(digests, 0);
    app.releases.check(id);
    assert.equal(digests, 2, 'one payload and the fingerprint');
    app.releases.approve(id);
    assert.equal(digests, 4);
});

test('a very long history is cut, and the check says so', () => {
    const app = instance();
    const record = newId();
    const id = app.open(app.addSet('One', [['sys_script', '', { id: record }]]));
    app.addSet('Other', Array.from({ length: 5 }, () => ['sys_script', '', { id: record }]), { state: 'in progress' });
    app.sandbox.IAUReleases.LIMITS.outside = 3;
    const findings = app.releases.check(id).result.check.findings;
    assert.ok(findings.some((f) => f.rule === 'not_all_compared' && f.level === 'info'));
    assert.ok(findings.some((f) => f.rule === 'collision'));
});

/* ---------- Findings of the review of those fixes ---------- */

const edit = (app, id, from, to) => { app.set(id).description = app.set(id).description.replace(from, to); };

test('duties: whoever put an update set under a member of the release cannot approve it', () => {
    const app = instance();
    const one = app.addSet('One');
    app.addSet('Below', [['sys_script']], { parent: one.sys_id, sys_updated_by: 'ann' });
    const id = submitted(app, one);
    app.asApprover();
    assert.match(app.releases.get(id).result.may.approveProblem, /made changes/);
    assert.equal(approveAs(app, id).status, 403);
    assert.equal(approveAs(app, id, 'olga').status, 200);
});

test('duties: taking an update set out is a part in the release', () => {
    const app = instance();
    const one = app.addSet('One'), two = app.addSet('Two');
    const id = app.open(one, two);
    app.as('ann', USER, MANAGER, APPROVER);
    assert.equal(app.releases.removeSet(id, two.sys_id, '').status, 200);
    assert.deepEqual(app.stored(id).editedBy, ['ann']);
    app.asManager();
    app.releases.submit(id);
    assert.match(approveAs(app, id).message, /edited/);
    edit(app, id, '"editedBy":["ann"],', '');
    assert.ok(!app.stored(id).editedBy);
    assert.match(approveAs(app, id).message, /took one out/);
    // The helper on its own: nobody takes over what somebody else added.
    const other = app.open(app.addSet('Three'));
    const helper = new app.sandbox.x_iau_app_UpdateSets();
    app.as('eve', USER, POWER);
    const release = helper.getRelease(other);
    assert.equal(helper.saveRelease({ ...release, added: {} }).status, 403);
    app.asManager();
    assert.equal(helper.saveRelease({ ...release, added: { rita: release.added['dev.two'] } }).status, 403);
});

test('deploying needs the approval in the log, as long as the log has the release', () => {
    const app = instance();
    const id = submitted(app);
    const forge = () => { edit(app, id, '"state":"frozen"', '"state":"approved"'); app.asManager(); };
    forge();
    assert.match(app.releases.deploy(id).message, /not approved after its last change/);
    assert.equal(app.audit().at(-1).outcome, 'refused');
    edit(app, id, '"state":"approved"', '"state":"frozen"');
    approveAs(app, id);
    app.asManager();
    const hash = app.stored(id).hash;
    edit(app, id, hash, 'b'.repeat(64));
    assert.match(app.releases.deploy(id).message, /not the one that was approved/);
    edit(app, id, 'b'.repeat(64), hash);
    app.db.syslog_app_scope[0].message = app.db.syslog_app_scope[0].message.slice(0, -5);
    assert.match(app.releases.deploy(id).message, /cannot be read/);
    app.db.syslog_app_scope.length = 0;
    const deployed = app.releases.deploy(id);
    assert.equal(deployed.status, 200);
    assert.match(deployed.result.warning, /no longer holds the approval/);
    assert.equal(JSON.parse(app.audit().at(-1).details).approvalInLog, false);
});

test('an approval that could not be saved is not an approval', () => {
    let broken = false;
    const app = instance({ onUpdate: (table) => !(broken && table === 'sys_update_set') });
    const id = submitted(app);
    broken = true;
    assert.equal(approveAs(app, id).status, 500);
    broken = false;
    edit(app, id, '"state":"frozen"', '"state":"approved"');
    app.asManager();
    assert.equal(app.releases.deploy(id).status, 409);
    edit(app, id, '"state":"approved"', '"state":"frozen"');
    assert.equal(approveAs(app, id).status, 200);
    app.asManager();
    const done = app.releases.deploy(id);
    assert.deepEqual([done.status, done.result.warning], [200, undefined]);
});

test('a release whose log shows the second format is never compared the first way', () => {
    const app = instance();
    const record = newId();
    const id = submitted(app, app.addSet('A', [['sys_script', '<a/>', { id: record }]]), app.addSet('B', [['sys_script', '<b/>', { id: record }]]));
    approveAs(app, id);
    edit(app, id, '"hashFormat":2,', '');
    app.asManager();
    assert.equal(app.releases.deploy(id).status, 200, 'the log says how to compare');
});

test('steps in the same second keep their order', () => {
    const app = instance();
    const id = submitted(app);
    approveAs(app, id);
    // People need longer than a millisecond between two steps; this test does not.
    const rows = app.db.syslog_app_scope;
    rows.forEach((row, i) => Object.assign(row, { message: row.message.replace(/"at":\d+/, '"at":' + (1000 + i)), sys_created_on: '2027-01-01 00:00:00', sequence: '' }));
    app.asManager();
    assert.equal(app.releases.deploy(id).status, 200);
});

test('the global helper refuses to submit and approve while impersonating, also when its checks are replaced', () => {
    const app = instance();
    const id = app.open(app.addSet('One'));
    const helper = new app.sandbox.x_iau_app_UpdateSets();
    helper.realUser = () => '';
    helper._ownRelease = () => '';
    helper._dutiesApply = () => false;
    const step = (state) => helper.saveRelease({ ...new app.sandbox.x_iau_app_UpdateSets().getRelease(id), state, hash: 'a'.repeat(64) });
    app.as('root', 'admin');
    app.impersonate('mia', USER, MANAGER);
    assert.match(step('frozen').message, /impersonates/);
    app.asManager();
    assert.equal(step('frozen').ok, true);
    app.impersonate('ann', USER, APPROVER);
    assert.match(step('approved').message, /impersonates/);
    const name = app.globalGs.getImpersonatingUserName;
    app.globalGs.getImpersonatingUserName = () => { throw new Error('not allowed'); };
    app.asApprover();
    assert.equal(step('approved').status, 403);
    app.globalGs.getImpersonatingUserName = name;
    // Impersonating, but ServiceNow does not say who: a scheduled test run is like that.
    app.impersonate('ann', USER, APPROVER);
    app.globalGs.getImpersonatingUserName = () => null;
    assert.match(step('approved').message, /impersonates/);
    app.globalGs.getImpersonatingUserName = name;
    app.asApprover();
    // Without the app's answer the helper refuses.
    const session = app.sandbox.x_iau_app;
    app.sandbox.x_iau_app = undefined;
    assert.equal(step('approved').status, 403);
    app.sandbox.x_iau_app = session;
    assert.equal(step('approved').ok, true);
    // An administrator can allow it.
    const relaxed = instance({ properties: { 'x_iau_app.release.separation_of_duties': 'false' } });
    const other = submitted(relaxed);
    relaxed.impersonate('ann', USER, APPROVER);
    const own = new relaxed.sandbox.x_iau_app_UpdateSets();
    assert.equal(own.saveRelease({ ...own.getRelease(other), state: 'approved' }).ok, true);
});

test('a step by an unknown impersonator blocks the approval', () => {
    for (const name of [undefined, () => null, () => 'system', () => { throw new Error('no such method'); }]) {
        const app = instance();
        app.asManager();
        app.impersonate('bob', USER, MANAGER);
        const working = app.globalGs.getImpersonatingUserName;
        app.globalGs.getImpersonatingUserName = name;
        const id = app.releases.create({ name: 'X' }).result.sysId;
        app.globalGs.getImpersonatingUserName = working;
        assert.equal(app.audit()[0].realUser, 'unknown');
        app.asDeveloper();
        app.releases.addSets(id, [app.addSet('One').sys_id]);
        app.asManager();
        app.releases.submit(id);
        const outcome = approveAs(app, id);
        assert.equal(outcome.status, 409);
        assert.match(outcome.message, /does not know by whom/);
    }
});

test('an addition that is refused or fails is no part in the release', () => {
    let broken = false;
    const app = instance({ onUpdate: (table, row) => !(broken && table === 'sys_update_set' && row.name === 'Two') });
    const one = app.addSet('One'), two = app.addSet('Two'), open = app.addSet('Open', [], { state: 'in progress' });
    const id = app.open(one);
    app.as('ann', USER, POWER);
    const before = app.audit().length;
    assert.match(app.releases.addSets(id, [open.sys_id]).result.skipped[0].reason, /not complete/);
    assert.equal(app.audit().length, before, 'nothing was done, so nothing is logged as done');
    broken = true;
    assert.equal(app.releases.addSets(id, [two.sys_id]).result.skipped.length, 1);
    broken = false;
    two.sys_updated_by = '';
    app.asDeveloper();
    assert.equal(app.releases.addSets(id, [two.sys_id]).result.added.length, 1);
    app.asManager();
    app.releases.submit(id);
    assert.equal(approveAs(app, id).status, 200);
});

test('an approval refused for the change request or for errors in the check is in the log', () => {
    const app = instance({ properties: { 'x_iau_app.release.require_change': 'true' } });
    app.db.change_request.push({ sys_id: newId(), number: 'CHG1', approval: 'approved', active: '1' });
    const id = app.open(app.addSet('One'));
    app.asManager();
    app.releases.update(id, { name: 'January', change: 'CHG1' });
    assert.equal(app.releases.submit(id).status, 200);
    app.db.change_request[0].active = '0';
    assert.equal(approveAs(app, id).status, 409);
    assert.match(app.audit().at(-1).details, /closed or cancelled/);
    app.db.change_request[0].active = '1';
    app.db.sys_update_set.find((s) => s.name === 'One').state = 'in progress';
    assert.equal(approveAs(app, id).status, 409);
    assert.deepEqual([app.audit().at(-1).outcome, /finds errors/.test(app.audit().at(-1).details)], ['refused', true]);
});

test('no audit entry of a release is ever cut by the log, whatever the texts hold', () => {
    const app = instance();
    const nasty = '"\\\u0001'.repeat(100);
    app.asManager();
    const id = app.releases.create({ name: '\u0001'.repeat(80), description: 'd' }).result.sysId;
    app.asDeveloper();
    const sets = Array.from({ length: 30 }, (_, i) => app.addSet('\u0001'.repeat(70) + i));
    app.releases.addSets(id, sets.map((s) => s.sys_id));
    app.releases.removeSet(id, sets[0].sys_id, nasty);
    app.asManager();
    assert.equal(app.releases.submit(id, nasty).status, 200);
    app.governance.record('test.list', { label: nasty, details: { stillInBatch: sets.map((s) => s.name), hash: 'a'.repeat(64) } });
    app.governance.record('test.numbers', { label: nasty, details: Object.fromEntries(Array.from({ length: 900 }, (_, i) => ['n' + i, i])) });
    for (const row of app.db.syslog_app_scope) assert.ok(row.message.length <= 3900, String(row.message.length));
    const [list, numbers] = app.audit().slice(-2);
    const details = JSON.parse(list.details);
    assert.equal(details.hash, 'a'.repeat(64), 'the longest value is shortened, not the others');
    assert.equal(details.stillInBatch.at(-1), '... (cut)');
    assert.equal(numbers.details, '... (cut)');
    assert.equal(approveAs(app, id).status, 200, 'the entry of the submit can still be read');
});

test('a move of 100 changes while impersonating keeps every id in the log', () => {
    const app = instance();
    const target = app.addSet('T', [], { state: 'in progress', remote_sys_id: '' });
    app.impersonate('a'.repeat(40), 'admin');
    const ids = Array.from({ length: 100 }, () => newId());
    app.releases.manageUpdateSet('move', { sysId: target.sys_id, updates: ids });
    assert.deepEqual(app.audit()[0].details.split(','), ids);
});

test('the list of retrieved batches reads no payloads; one batch is compared at a time', () => {
    const app = instance();
    const id = submitted(app);
    approveAs(app, id);
    app.db.sys_remote_update_set.push({ sys_id: 'e'.repeat(32), name: 'R', description: app.set(id).description, state: 'loaded' }, { sys_id: 'f'.repeat(32), name: 'Not a release', state: 'loaded' });
    const Real = app.sandbox.GlideRecord;
    const read = [];
    app.sandbox.GlideRecord = class extends Real { constructor(table) { super(table); read.push(table); } };
    app.asManager();
    const [row] = app.releases.incoming().result.batches;
    assert.ok(!read.includes('sys_update_xml'));
    assert.deepEqual([row.number.slice(0, 3), row.approvedBy, row.problem, 'matches' in row, row.expectedUpdates], ['REL', 'ann', '', false, 1]);
    const one = app.releases.incoming(row.sysId).result.batch;
    assert.deepEqual([one.matches, one.updates, one.sysId], [false, 0, row.sysId]);
    assert.deepEqual(['x', "' OR 1", 'E'.repeat(32), 'f'.repeat(32), newId()].map((b) => app.releases.incoming(b).status), [400, 400, 400, 404, 404]);
});
