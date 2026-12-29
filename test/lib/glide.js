'use strict';
/**
 * A small in-memory stand-in for the server side of ServiceNow, so the app's real Script Includes
 * run in node: GlideRecord with queries and dot-walks, GlideAggregate counts, GlideDigest, gs.
 * GlideRecordSecure hides the tables in unreadable. The REST handlers run too (rest()).
 * Only what the app uses is here; an unknown query operator throws instead of passing silently.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const newId = () => crypto.randomBytes(16).toString('hex');

/**
 * @param {{ tables?: object, properties?: object, user?: { id: string, name: string, roles: string[] }, helper?: boolean, unique?: object, onUpdate?: Function }} options
 *        unique: { table: ['field', ...] }; onUpdate(table, row): return false to refuse a write;
 *        lateLog: how many looks at the log miss a new entry, with the app's real waiting time.
 */
function createInstance({ tables = {}, properties = {}, user, helper = true, unique = {}, references = {}, defaults = {}, unreadable = [], onUpdate = () => true, lateLog = 0 } = {}) {
    const db = { sys_update_set: [], sys_update_xml: [], sys_remote_update_set: [], sys_metadata: [], sys_scope: [], sys_properties: [], syslog_app_scope: [], ...tables };
    const session = { impersonatedBy: '', user: user || { id: 'a'.repeat(32), name: 'admin', roles: ['admin'] } };
    const log = [];
    /** Log entries that are written, but not visible yet. */
    const arriving = [];
    let clock = Date.UTC(2027, 0, 1);
    const now = () => { clock += 1000; return new Date(clock).toISOString().slice(0, 19).replace('T', ' '); };
    const LINKS = {
        sys_user_has_role: { user: 'sys_user', role: 'sys_user_role' },
        sys_security_acl: { operation: 'sys_security_operation', type: 'sys_security_type' },
        sys_security_acl_role: { sys_user_role: 'sys_user_role' },
        sys_update_xml: { update_set: 'sys_update_set', remote_update_set: 'sys_remote_update_set' },
        sys_update_set: { parent: 'sys_update_set', application: 'sys_scope' },
        ...references
    };

    const text = (value) => (value === undefined || value === null ? '' : value === true ? '1' : value === false ? '0' : String(value));
    const rowOf = (table, id) => (db[table] || []).find((row) => row.sys_id === id);
    function read(table, row, field) {
        const [first, ...rest] = field.split('.');
        if (!rest.length) return text(row[first]);
        const target = LINKS[table]?.[first];
        const next = target && rowOf(target, text(row[first]));
        return next ? read(target, next, rest.join('.')) : '';
    }
    const boolean = (value) => (value === 'true' ? '1' : value === 'false' ? '0' : value);
    function matches(table, row, [field, operator, wanted]) {
        const value = read(table, row, field);
        const want = boolean(text(wanted));
        switch (operator) {
            case '=': return value === want || (want === '0' && value === '');
            case '!=': return value !== want;
            case 'IN': return want.split(',').includes(value);
            case 'CONTAINS': return value.toLowerCase().includes(want.toLowerCase());
            case 'STARTSWITH': return value.toLowerCase().startsWith(want.toLowerCase());
            case '>=': return value >= want;
            case '>': return Number(value) > Number(want);
            case '<': return Number(value) < Number(want);
            case 'EMPTY': return value === '';
            case 'NOTEMPTY': return value !== '';
            default: throw new Error('The fake GlideRecord does not know the operator ' + operator);
        }
    }

    class GlideRecord {
        constructor(table) {
            this._table = table; this._where = []; this._order = []; this._rows = []; this._at = -1; this._row = null; this._limit = 0; this._window = null; this._group = ''; this._new = false;
            return new Proxy(this, { get: (target, name) => (name in target || typeof name === 'symbol' ? target[name] : target._element(name)) });
        }
        _element(field) {
            const self = this;
            const value = () => (self._row ? read(self._table, self._row, field) : '');
            return new Proxy({ toString: value, getDisplayValue: () => self.getDisplayValue(field) }, {
                get: (target, name) => (name in target ? target[name] : name === Symbol.toPrimitive ? value : typeof name === 'symbol' ? undefined : self._element(field + '.' + name))
            });
        }
        isValid() { return !!db[this._table]; }
        isValidField(field) { return (db[this._table] || []).some((row) => field in row); }
        initialize() { this._row = {}; this._new = true; }
        setNewGuidValue(id) { this._row.sys_id = id; }
        addActiveQuery() { this._where.push([['active', '=', '1']]); }
        getRecordClassName() { return this._table; }
        getElement(field) { return this._element(field); }
        newRecord() { this._row = { sys_id: newId(), ...(defaults[this._table]?.(db) || {}) }; this._new = true; }
        addQuery(field, operator, value) {
            const term = value === undefined ? [field, '=', operator] : [field, operator, value];
            const any = [term];
            this._where.push(any);
            const or = { addOrCondition: (f, o, v) => { any.push(v === undefined ? [f, '=', o] : [f, o, v]); return or; } };
            return or;
        }
        addNullQuery(field) { this._where.push([[field, 'EMPTY']]); }
        addNotNullQuery(field) { this._where.push([[field, 'NOTEMPTY']]); }
        orderBy(field) { this._order.push([field, 1]); }
        orderByDesc(field) { this._order.push([field, -1]); }
        setLimit(n) { this._limit = n; }
        chooseWindow(from, to) { this._window = [from, to]; }
        query() {
            if (!db[this._table]) throw new Error('No table ' + this._table);
            if (this._table === 'syslog_app_scope' && arriving.length && arriving[0].misses-- <= 0) db.syslog_app_scope.push(...arriving.splice(0).map((entry) => entry.row));
            let rows = db[this._table].filter((row) => this._where.every((any) => any.some((term) => matches(this._table, row, term))));
            for (const [field, direction] of [...this._order].reverse()) {
                rows = [...rows].sort((a, b) => {
                    const x = read(this._table, a, field); const y = read(this._table, b, field);
                    const order = x !== '' && y !== '' && !isNaN(x) && !isNaN(y) ? Number(x) - Number(y) : x < y ? -1 : x > y ? 1 : 0;
                    return order * direction;
                });
            }
            this._rows = this._window ? rows.slice(...this._window) : this._limit ? rows.slice(0, this._limit) : rows;
            this._at = -1;
        }
        hasNext() { return this._at + 1 < this._rows.length; }
        next() {
            if (!this.hasNext()) return false;
            this._at += 1;
            this._row = { ...this._rows[this._at] };
            this._new = false;
            return true;
        }
        get(field, value) {
            const row = (db[this._table] || []).find((r) => (value === undefined ? r.sys_id === field : text(r[field]) === value));
            if (!row) return false;
            this._row = { ...row };
            this._new = false;
            return true;
        }
        getValue(field) { const value = this._row ? text(this._row[field]) : ''; return value === '' ? null : value; }
        setValue(field, value) { this._row[field] = text(value); }
        getUniqueValue() { return this._row ? this._row.sys_id || null : null; }
        getDisplayValue(field) {
            if (!field) return text(this._row.name || this._row.number);
            const value = read(this._table, this._row, field);
            const target = !field.includes('.') && LINKS[this._table]?.[field];
            const linked = target && rowOf(target, value);
            return linked ? text(linked.name) : value;
        }
        _refused(row) {
            const fields = unique[this._table];
            return fields && db[this._table].some((other) => other.sys_id !== row.sys_id && fields.every((f) => text(other[f]) === text(row[f])));
        }
        insert() {
            const row = { ...(defaults[this._table]?.(db) || {}), ...this._row };
            row.sys_id = row.sys_id || newId();
            if (this._refused(row) || onUpdate(this._table, row, 'insert') === false) return null;
            row.sys_created_on = row.sys_updated_on = now();
            row.sys_created_by = row.sys_created_by || session.user.name;
            db[this._table].push(row);
            this._row = { ...row };
            return row.sys_id;
        }
        update() {
            const at = db[this._table].findIndex((r) => r.sys_id === this._row.sys_id);
            if (at < 0 || onUpdate(this._table, this._row, 'update') === false) return null;
            // ServiceNow refuses a change in a set of another application.
            if (this._table === 'sys_update_xml' && this._row.update_set !== db[this._table][at].update_set) {
                const set = db.sys_update_set.find((r) => r.sys_id === this._row.update_set);
                if (set.application !== (this._row.application || 'global')) return null;
            }
            // ServiceNow saves the parent of an update set when a child joins or leaves it.
            const touched = this._table === 'sys_update_set' && [db[this._table][at].parent, this._row.parent];
            for (const row of db[this._table]) if (touched && row.sys_id && touched.includes(row.sys_id)) row.sys_mod_count = String(Number(row.sys_mod_count || 0) + 1);
            db[this._table][at] = { ...this._row, sys_updated_on: now(), sys_updated_by: session.user.name, sys_mod_count: String(Number(db[this._table][at].sys_mod_count || 0) + 1) };
            return this._row.sys_id;
        }
        deleteRecord() {
            const at = db[this._table].findIndex((r) => r.sys_id === this._row.sys_id);
            if (at < 0) return false;
            db[this._table].splice(at, 1);
            return true;
        }
    }

    class GlideAggregate extends GlideRecord {
        addAggregate() {}
        groupBy(field) { this._group = field; }
        query() {
            super.query();
            if (!this._group) { this._rows = [{ __count: this._rows.length }]; return; }
            const groups = new Map();
            for (const row of this._rows) groups.set(text(row[this._group]), (groups.get(text(row[this._group])) || 0) + 1);
            this._rows = [...groups].map(([value, count]) => ({ [this._group]: value, __count: count }));
        }
        getAggregate() { return String(this._row.__count); }
    }

    /** With the access rules of the instance: nothing in an unreadable table can be found. */
    class GlideRecordSecure extends GlideRecord {
        canRead() { return !unreadable.includes(this._table); }
        canWrite() { return this.canRead(); }
        query() { super.query(); if (!this.canRead()) this._rows = []; }
        get(...args) { return this.canRead() && super.get(...args); }
    }
    /** An entry of the application log: ServiceNow writes the source, the user and the time itself, and cuts the message at 4000 characters. */
    function logRow(level, message) {
        const row = { sys_id: newId(), message: String(message).slice(0, 4000), source: 'x_iau_app', level, sequence: String(db.syslog_app_scope.length).padStart(8, '0'), sys_created_on: now(), sys_created_by: session.user.name };
        if (onUpdate('syslog_app_scope', row, 'insert') === false) return;
        if (lateLog) arriving.push({ row, misses: lateLog });
        else db.syslog_app_scope.push(row);
    }

    const sandbox = {
        GlideRecord, GlideAggregate, GlideRecordSecure,
        GlideDateTime: class { constructor() { this.value = now(); } getValue() { return this.value; } },
        GlideTableHierarchy: class { constructor(table) { this.table = table; } getTables() { return [this.table]; } },
        GlideFilter: { checkRecord: () => true },
        GlideDigest: class { getMD5Hex(value) { return crypto.createHash('md5').update(String(value)).digest('hex').toUpperCase(); } getSHA256Hex(value) { return crypto.createHash('sha256').update(String(value)).digest('hex').toUpperCase(); } },
        GlideUpdateManager2: class { saveRecord() {} },
        gs: {
            hasRole: (role) => session.user.roles.includes('admin') || session.user.roles.includes(role),
            getSession: () => ({ isImpersonating: () => session.impersonatedBy !== '' }),
            getUserID: () => session.user.id,
            getUserName: () => session.user.name,
            getProperty: (name, fallback) => (name in properties ? properties[name] : fallback === undefined ? null : fallback),
            generateGUID: () => newId(),
            minutesAgoStart: () => new Date(clock - 120000).toISOString().slice(0, 19).replace('T', ' '),
            info: (message) => logRow('0', message),
            warn: (message) => logRow('1', message),
            debug() {},
            error: (message) => log.push(message)
        },
        Class: { create: () => function Klass(...args) { if (this.initialize) this.initialize(...args); } }
    };
    vm.createContext(sandbox);
    const load = (file) => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
    // The global scope has methods that a scoped app does not get; everything else is the same gs.
    // The other way round, isImpersonating() works in a scoped app only (seen on the Brazil release).
    const globalGs = Object.assign(Object.create(sandbox.gs), {
        getImpersonatingUserName: () => session.impersonatedBy || null,
        getSession: () => ({ isImpersonating: () => { throw new Error('java.lang.SecurityException: Illegal access to method isImpersonating() in class com.glide.sys.GlideSession'); } })
    });
    if (helper) {
        const source = fs.readFileSync(path.join(root, 'src/global/iau_update_sets.js'), 'utf8');
        sandbox.x_iau_app_UpdateSets = vm.runInContext('(function(gs) {' + source + '\nreturn x_iau_app_UpdateSets; })', sandbox, { filename: 'iau_update_sets.js' })(globalGs);
    }
    sandbox.global = helper ? { x_iau_app_UpdateSets: sandbox.x_iau_app_UpdateSets } : {};
    load('src/server/IAUSession.js');
    sandbox.x_iau_app = { IAUSession: vm.runInContext('IAUSession', sandbox) };
    load('src/server/IAUGovernance.js');
    // Tests of a log that stays empty need not wait as long as the app does.
    if (!lateLog) vm.runInContext('IAUGovernance.READ_BACK_MS = 20', sandbox);
    load('src/server/IAUReleases.js');
    load('src/server/IAUService.js');
    // Results come from another realm: copy them, so deepEqual compares plain values.
    const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
    const wrap = (name) => new Proxy({}, { get: (_, method) => (...args) => plain(new sandbox[name]()[method](...args)) });
    /**
     * Calls a handler of src/server/modules/rest.js. A module cannot run in this sandbox as it is:
     * its import becomes the sandbox's own Script Includes, and its exports plain functions.
     */
    let handlers;
    function rest(handler, { path: pathParams = {}, query: queryParams = {}, body, malformed = false } = {}) {
        if (!handlers) {
            const source = fs.readFileSync(path.join(root, 'src/server/modules/rest.js'), 'utf8').replace(/^import .*$/m, '');
            const names = [...source.matchAll(/^export function (\w+)/gm)].map((m) => m[1]);
            handlers = vm.runInContext('(function() {' + source.replace(/^export /gm, '') + '\nreturn { ' + names.join(', ') + ' }; })()', sandbox, { filename: 'rest.js' });
        }
        const sent = {};
        const request = { pathParams, queryParams, body: { get data() { if (malformed) throw new Error('Unexpected token'); return body === undefined ? undefined : vm.runInContext('(' + JSON.stringify(body) + ')', sandbox); } } };
        handlers[handler](request, { setStatus: (status) => { sent.status = status; }, setBody: (value) => { sent.body = plain(value); } });
        return sent;
    }
    rest.names = () => [...fs.readFileSync(path.join(root, 'src/server/modules/rest.js'), 'utf8').matchAll(/^export function (\w+)/gm)].map((m) => m[1]);
    return {
        db, properties, log, sandbox, globalGs,
        releases: wrap('IAUReleases'),
        governance: wrap('IAUGovernance'),
        service: wrap('IAUService'),
        rest,
        helper: helper ? wrap('x_iau_app_UpdateSets') : null,
        /** Acts as somebody else, as ServiceNow's impersonation does. */
        impersonate(name, ...roles) { const by = session.user.name; this.as(name, ...roles); session.impersonatedBy = by; },
        as(name, ...roles) { session.impersonatedBy = ''; session.user = { id: crypto.createHash('md5').update(name).digest('hex'), name, roles }; }
    };
}

module.exports = { createInstance, newId };
