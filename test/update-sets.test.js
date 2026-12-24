'use strict';
/**
 * The global helper x_iau_app_UpdateSets (src/global/iau_update_sets.js) with the Glide APIs
 * replaced by small fakes: role checks, input checks, one query for all records, records the
 * caller may not read, and the update set of each record.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../src/global/iau_update_sets.js'), 'utf8');
const ID = (n) => String(n).padStart(32, 'a');

/** Loads the script include in a sandbox with fake tables. */
function load({ roles = ['admin', 'x_iau_app.power'], records = {}, readable = null, updates = [] } = {}) {
    const calls = { queries: [], saved: [] };
    class FakeRecord {
        constructor(table) { this.table = table; this.filters = []; this.rows = []; this.i = -1; }
        isValid() { return this.table === 'incident' || this.table === 'sys_update_xml'; }
        addQuery(field, op, value) { this.filters.push(value === undefined ? [field, '=', op] : [field, op, value]); }
        orderByDesc(field) { this.order = field; }
        setLimit(n) { this.limit = n; }
        query() {
            calls.queries.push({ table: this.table, filters: this.filters, secure: this.secure === true });
            const [, , value] = this.filters[0] || [];
            const wanted = String(value || '').split(',');
            if (this.table === 'sys_update_xml') this.rows = updates.filter((u) => wanted.includes(u.name));
            else this.rows = Object.keys(records).filter((id) => wanted.includes(id) && (!this.secure || !readable || readable.includes(id))).map((id) => ({ sys_id: id, ...records[id] }));
        }
        next() { this.i += 1; return this.i < this.rows.length; }
        get row() { return this.rows[this.i]; }
        getValue(field) { return this.row[field] === undefined ? null : this.row[field]; }
        getUniqueValue() { return this.row.sys_id; }
        isValidField(field) { return field in this.row; }
        getDisplayValue() { return this.row.number || this.row.name; }
        getRecordClassName() { return this.table; }
        get update_set() {
            const set = this.row.set;
            const el = (v) => ({ getDisplayValue: () => v, toString: () => String(v) });
            return { getDisplayValue: () => set.name, application: el(set.app), is_default: el(set.isDefault), name: el(set.name) };
        }
    }
    class FakeSecure extends FakeRecord { constructor(t) { super(t); this.secure = true; } }
    const sandbox = {
        gs: { hasRole: (r) => roles.includes(r) },
        GlideRecord: FakeRecord,
        GlideRecordSecure: FakeSecure,
        GlideUpdateManager2: class { saveRecord(r) { calls.saved.push(r.getUniqueValue()); } },
        Class: { create: () => function Klass() { if (this.initialize) this.initialize.apply(this, arguments); } }
    };
    vm.runInNewContext(SOURCE + '\nthis.Helper = x_iau_app_UpdateSets;', sandbox);
    // Results come from another realm: copy them so deepEqual compares plain values.
    const helper = new sandbox.Helper();
    return { helper: { addRecords: (...args) => JSON.parse(JSON.stringify(helper.addRecords(...args))) }, calls };
}

test('refuses callers without admin and the power role', () => {
    const { helper, calls } = load({ roles: ['admin'] });
    const result = helper.addRecords('incident', [ID(1)]);
    assert.equal(result.status, 403);
    assert.equal(calls.queries.length, 0);
});

test('refuses unknown tables and bad lists', () => {
    const { helper } = load();
    assert.equal(helper.addRecords('no_such_table', [ID(1)]).status, 400);
    assert.equal(helper.addRecords('incident; drop', [ID(1)]).status, 400);
    assert.equal(helper.addRecords('incident', []).status, 400);
    assert.equal(helper.addRecords('incident', 'abc').status, 400);
    assert.equal(helper.addRecords('incident', new Array(101).fill(ID(1))).status, 400);
});

test('adds every readable record with one query, keeps the order given, skips the rest', () => {
    const records = { [ID(1)]: { number: 'INC1' }, [ID(2)]: { number: 'INC2' }, [ID(3)]: { number: 'INC3' } };
    const updates = [
        { name: 'incident_' + ID(2), update_set: 's2', set: { name: 'My set', app: 'Global', isDefault: false } },
        { name: 'incident_' + ID(1), update_set: 's1', set: { name: 'Default', app: 'Global', isDefault: true } }
    ];
    const { helper, calls } = load({ records, readable: [ID(1), ID(2)], updates });
    const result = helper.addRecords('incident', [ID(2), 'not-an-id', ID(1).toUpperCase(), ID(3), ID(9)]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.added.map((a) => a.display), ['INC2', 'INC1']);
    assert.deepEqual(result.added.map((a) => a.updateSet && a.updateSet.name), ['My set', 'Default']);
    assert.equal(result.added[1].updateSet.isDefault, true);
    assert.deepEqual(result.skipped.map((s) => s.reason), ['not a sys_id', 'not found, or you may not read it', 'not found, or you may not read it']);
    assert.deepEqual(calls.saved.sort(), [ID(1), ID(2)]);
    // No query per record: one read of the records (secure) and one of the updates.
    assert.deepEqual(calls.queries.map((q) => q.table + (q.secure ? ' (secure)' : '')), ['incident (secure)', 'sys_update_xml']);
    assert.deepEqual(calls.queries[0].filters[0].slice(0, 2), ['sys_id', 'IN']);
});

test('uses sys_update_name when the record has one, and the newest update wins', () => {
    const records = { [ID(1)]: { name: 'My rule', sys_update_name: 'sys_script_' + ID(1) } };
    const updates = [
        { name: 'sys_script_' + ID(1), update_set: 'new', set: { name: 'Newest', app: 'Global', isDefault: false } },
        { name: 'sys_script_' + ID(1), update_set: 'old', set: { name: 'Older', app: 'Global', isDefault: false } }
    ];
    const { helper } = load({ records, updates });
    const result = helper.addRecords('incident', [ID(1)]);
    assert.equal(result.added[0].updateSet.name, 'Newest');
});

test('only invalid sys_ids: nothing is queried', () => {
    const { helper, calls } = load();
    const result = helper.addRecords('incident', ['x', 'y']);
    assert.equal(result.added.length, 0);
    assert.equal(result.skipped.length, 2);
    assert.equal(calls.queries.length, 0);
});
