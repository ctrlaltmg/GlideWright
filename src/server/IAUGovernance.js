/**
 * IAUGovernance (Script Include, scope x_iau_app, not client callable)
 *
 * What a regulated organization needs from an admin tool:
 *   - getPolicy()    the administrator's rules: regulated mode, commands turned off, release rules
 *   - isAllowed()    whether a command may run under that policy (checked on the server too)
 *   - record()       an audit entry in ServiceNow's application log (syslog_app_scope)
 *   - entries()      those entries, for auditors
 *   - releaseTrail() the entries about one release, which an approval is checked against
 *
 * The app has no table of its own. ServiceNow writes the user, the time and the source (this
 * app's scope) of a log entry itself, and its access rules let nobody edit or delete one, admins
 * included. The log is rotated, so entries are gone after some weeks: an organization that must
 * keep them longer sends the log to its own archive or SIEM.
 */
var IAUGovernance = Class.create();

IAUGovernance.LOG_TABLE = 'syslog_app_scope';
/** Starts every audit entry; the rest of the message is JSON. */
IAUGovernance.LOG_PREFIX = '[Instance Admin Utilities audit] ';
IAUGovernance.SCOPE = 'x_iau_app';
IAUGovernance.HELPER = 'x_iau_app_UpdateSets';
IAUGovernance.UNKNOWN = 'unknown';
IAUGovernance.AUDITOR_ROLE = 'x_iau_app.auditor';
IAUGovernance.PROPERTY = {
    REGULATED: 'x_iau_app.policy.regulated',
    DISABLED_COMMANDS: 'x_iau_app.policy.disabled_commands',
    SEPARATION_OF_DUTIES: 'x_iau_app.release.separation_of_duties',
    REQUIRE_CHANGE: 'x_iau_app.release.require_change',
    ALLOW_LOCAL_SETS: 'x_iau_app.release.allow_local_sets',
    NAME_TEMPLATE: 'x_iau_app.release.name_template'
};
/** Off in regulated mode: they act as somebody else, run code, or go around a form's controls. */
IAUGovernance.REGULATED_DISABLED = ['script', 'imp', 'imp.group', 'fill', 'form.show', 'form.edit', 'form.nomand', 'form.set', 'elevate'];
/** What the browser may report (the platform does these itself, so the app can only note them). */
IAUGovernance.CLIENT_EVENTS = ['impersonate.start', 'impersonate.end', 'list.copy', 'form.debug', 'form.field_edit', 'attachment.paste', 'transaction.cancel', 'session.domain', 'session.elevate'];
/** message: ServiceNow cuts a log message at 4000 characters, without a word. */
IAUGovernance.LIMITS = { message: 3900, label: 200, page: 100, reason: 10, trail: 1000 };
/** Ends a text that did not fit in the log. */
IAUGovernance.CUT = '... (cut)';
/** How long a new entry may take to appear in the log before a step is refused. */
IAUGovernance.READ_BACK_MS = 2000;
/** The steps that decide who had a part in a release and what was approved. */
IAUGovernance.RELEASE_STEPS = ['release.create', 'release.update', 'release.add_set', 'release.remove_set', 'release.submit', 'release.approve', 'release.reopen'];

IAUGovernance.prototype = {
    initialize: function() {},

    /**
     * The policy in force. Regulated mode turns the strict value of every rule on, whatever the
     * single properties say, so one switch is enough and none of them can be left behind.
     * @returns {{regulated: boolean, disabledCommands: string[], separationOfDuties: boolean, requireChange: boolean, allowLocalSets: boolean, requireReason: boolean}}
     */
    getPolicy: function() {
        const names = IAUGovernance.PROPERTY;
        const regulated = this._isStrict(names.REGULATED);
        const listed = String(gs.getProperty(names.DISABLED_COMMANDS, '') || '').split(',')
            .map(function(name) { return name.trim().toLowerCase(); })
            .filter(function(name) { return /^[a-z0-9:._-]{1,40}$/.test(name); });
        const disabled = regulated ? listed.concat(IAUGovernance.REGULATED_DISABLED) : listed;
        return {
            regulated: regulated,
            disabledCommands: disabled.filter(function(name, i) { return disabled.indexOf(name) === i; }).sort(),
            separationOfDuties: regulated || this._setting(names.SEPARATION_OF_DUTIES) !== 'false',
            requireChange: regulated || this._isStrict(names.REQUIRE_CHANGE),
            allowLocalSets: !regulated && this._setting(names.ALLOW_LOCAL_SETS) === 'true',
            requireReason: regulated
        };
    },

    _setting: function(name) {
        return String(gs.getProperty(name, '') || '').trim().toLowerCase();
    },

    /** A rule that is off by default. Any value but "false" turns it on: a typing error must not turn a control off. */
    _isStrict: function(name) {
        return ['', 'false'].indexOf(this._setting(name)) < 0;
    },

    /** @returns {boolean} false when the administrator turned the command off. */
    isAllowed: function(command) {
        return this.getPolicy().disabledCommands.indexOf(String(command || '').toLowerCase()) < 0;
    },

    /**
     * Writes one audit entry and reads it back: logging does not say whether it worked, and the
     * property x_iau_app.logging.verbosity can turn it off.
     * @param {string} action For example "release.approve".
     * @param {{table?: string, id?: string, label?: string, details?: *, outcome?: string, source?: string, of?: string}} [entry]
     *        of: for a step that failed, the lastEntry of the entry written before it.
     * @returns {boolean} false when nothing was written: the caller must then stop.
     */
    record: function(action, entry) {
        const e = entry || {};
        const row = {
            entry: String(gs.generateGUID()),
            // The log counts in seconds; two steps can be in the same one.
            at: Date.now(),
            action: String(action || '').substring(0, 60),
            outcome: String(e.outcome || 'done').substring(0, 20),
            source: e.source === 'browser' ? 'browser' : 'server',
            table: String(e.table || '').substring(0, 80),
            id: String(e.id || '').substring(0, 32),
            label: this.cut(this._oneLine(e.label), IAUGovernance.LIMITS.label).trim(),
            details: this._details(e.details)
        };
        const realUser = this._realUser();
        if (realUser) row.realUser = realUser;
        if (e.of) row.of = String(e.of).substring(0, 32);
        this.lastEntry = row.entry;
        // Cut JSON cannot be read: shorten the longest value of the details instead, and say so.
        let details = e.details;
        while (this._message(row).length > IAUGovernance.LIMITS.message && row.details !== IAUGovernance.CUT) {
            details = this._shorter(details);
            row.details = this._details(details);
        }
        gs.info(this._message(row));
        const self = this;
        const written = this.appears(function() {
            const log = self._log();
            log.addQuery('sys_created_on', '>=', gs.minutesAgoStart(1));
            log.addQuery('message', 'CONTAINS', row.entry);
            log.setLimit(1);
            log.query();
            return log.hasNext();
        });
        if (written) return true;
        gs.error('[Instance Admin Utilities] The audit entry for ' + row.action + ' could not be written.');
        return false;
    },

    /**
     * Looks again until the log shows what was written: rarely, a new entry is not there at the
     * first look. Scoped scripts cannot sleep, so the queries themselves are the wait. After one wait
     * in vain the log is silent: later entries get one look, or undoing many changes takes minutes.
     * @param {function(): boolean} look
     * @returns {boolean} false when it did not appear in time.
     */
    appears: function(look) {
        const end = Date.now() + (this._silent ? 0 : IAUGovernance.READ_BACK_MS);
        do {
            if (look()) return true;
        } while (Date.now() < end);
        this._silent = true;
        return false;
    },

    /** The first characters of a text, never with half of a character that takes two. */
    cut: function(text, length) {
        if (text.length <= length) return text;
        return text.substring(0, /[\ud800-\udbff]/.test(text.charAt(length - 1)) ? length - 1 : length);
    },

    /** Details with their longest value a fifth shorter, and a mark where something is missing. */
    _shorter: function(value) {
        const mark = IAUGovernance.CUT;
        if (typeof value === 'string') {
            const text = value.endsWith(mark) ? value.slice(0, -mark.length) : value;
            return this.cut(text, Math.floor(text.length * 0.8)) + mark;
        }
        if (Array.isArray(value)) {
            const items = value.filter(function(item) { return item !== mark; });
            return items.slice(0, Math.floor(items.length * 0.8)).concat(mark);
        }
        if (!value || typeof value !== 'object') return mark;
        const size = function(name) { return typeof value[name] === 'string' || Array.isArray(value[name]) ? JSON.stringify(value[name]).length : 0; };
        const longest = Object.keys(value).sort(function(a, b) { return size(b) - size(a); })[0];
        // Nothing left to shorten.
        if (!longest || size(longest) <= mark.length + 4) return mark;
        return Object.assign({}, value, { [longest]: this._shorter(value[longest]) });
    },

    /**
     * While a user is impersonated the platform logs the impersonated one: the person who really
     * acts, 'unknown' when ServiceNow does not say who or whether, '' when nobody impersonates.
     */
    _realUser: function() {
        try {
            if (String(gs.getSession().isImpersonating()) === 'false') return '';
            // The name is not available to scoped apps, so the global helper asks for it.
            const name = String(new global[IAUGovernance.HELPER]().realUser() || IAUGovernance.UNKNOWN).substring(0, 80);
            // Behind a scheduled run is the scheduler's account, which hides who started it.
            return name === 'system' ? IAUGovernance.UNKNOWN : name;
        } catch (e) {
            return IAUGovernance.UNKNOWN;
        }
    },

    _message: function(row) {
        return IAUGovernance.LOG_PREFIX + JSON.stringify(row);
    },

    /** A query on the audit entries of this app. */
    _log: function() {
        const log = new GlideRecord(IAUGovernance.LOG_TABLE);
        log.addQuery('source', IAUGovernance.SCOPE);
        log.addQuery('message', 'STARTSWITH', IAUGovernance.LOG_PREFIX);
        return log;
    },

    _oneLine: function(value) {
        return String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim();
    },

    _details: function(value) {
        if (value === undefined || value === null || value === '') return '';
        return this._oneLine(typeof value === 'string' ? value : JSON.stringify(value));
    },

    /**
     * The entries that are still in the log, newest first, for auditors.
     * @param {number|string} [page] 0 for the newest hundred, 1 for the hundred before...
     */
    entries: function(page) {
        if (!gs.hasRole(IAUGovernance.AUDITOR_ROLE)) return { status: 403, message: 'The ' + IAUGovernance.AUDITOR_ROLE + ' role is required.' };
        const size = IAUGovernance.LIMITS.page;
        const from = Math.max(0, parseInt(page, 10) || 0) * size;
        const log = this._log();
        log.orderByDesc('sys_created_on');
        log.orderByDesc('sequence');
        // One more than a page, to know whether there are older ones.
        log.chooseWindow(from, from + size + 1);
        log.query();
        const rows = [];
        while (log.next()) rows.push(this._read(log));
        return { status: 200, result: { entries: rows.slice(0, size), more: rows.length > size } };
    },

    /**
     * What was done to one release according to the log, newest first, whatever its update set says
     * now. Only the steps that count and that were finished: refused ones and what a browser
     * reports can be written by any user of the app, and a step with a later "failed" entry did
     * not happen.
     * @param {string} setId The parent update set.
     * @returns {Array|null} null when there are more entries than are read here, or an unreadable one.
     */
    releaseTrail: function(setId) {
        const log = this._log();
        const oneOf = function(name, values) {
            const terms = values.map(function(value) { return '"' + name + '":"' + value + '"'; });
            const any = log.addQuery('message', 'CONTAINS', terms[0]);
            terms.slice(1).forEach(function(term) { any.addOrCondition('message', 'CONTAINS', term); });
        };
        oneOf('id', [setId]);
        oneOf('source', ['server']);
        oneOf('outcome', ['done', 'failed']);
        oneOf('action', IAUGovernance.RELEASE_STEPS);
        log.orderByDesc('sys_created_on');
        log.orderByDesc('sequence');
        log.setLimit(IAUGovernance.LIMITS.trail + 1);
        log.query();
        const rows = [];
        while (log.next()) rows.push(this._read(log, true));
        if (rows.length > IAUGovernance.LIMITS.trail || rows.some(function(row) { return row.outcome === 'damaged'; })) return null;
        const undone = rows.filter(function(row) { return row.outcome === 'failed'; }).map(function(row) { return row.of; });
        return rows.filter(function(row) { return row.id === setId && row.outcome === 'done' && (!row.entry || undone.indexOf(row.entry) < 0); })
            .sort(function(a, b) { return a.time === b.time ? b.at - a.at : a.time < b.time ? 1 : -1; });
    },

    /** The user and the time are the platform's own, not what the message says. */
    _read: function(log, internal) {
        let row = {};
        try {
            row = JSON.parse(log.getValue('message').substring(IAUGovernance.LOG_PREFIX.length)) || {};
        } catch (e) {
            row = { action: 'unreadable', outcome: 'damaged' };
        }
        const text = function(name) { return typeof row[name] === 'string' ? row[name] : ''; };
        const entry = {
            sysId: log.getUniqueValue(), time: log.getValue('sys_created_on'), user: log.getValue('sys_created_by'),
            action: text('action'), outcome: text('outcome'), source: text('source'), table: text('table'), id: text('id'), label: text('label'), details: text('details'), realUser: text('realUser')
        };
        return internal ? Object.assign(entry, { entry: text('entry'), of: text('of'), at: Number(row.at) || 0 }) : entry;
    },

    /** An action the platform did in the browser, reported by the palette. */
    recordClientEvent: function(input) {
        const event = input || {};
        const action = typeof event.action === 'string' ? event.action : '';
        if (IAUGovernance.CLIENT_EVENTS.indexOf(action) < 0) return { status: 400, message: 'Unknown event "' + this._oneLine(action).substring(0, 40) + '".' };
        const table = typeof event.table === 'string' ? event.table : '';
        const id = typeof event.id === 'string' ? event.id : '';
        const written = this.record(action, {
            table: /^[a-z0-9_]{1,80}$/i.test(table) ? table : '',
            id: /^[0-9a-f]{32}$/i.test(id) ? id : '',
            label: typeof event.label === 'object' ? '' : event.label,
            details: this._oneLine(typeof event.details === 'object' ? '' : event.details).substring(0, 500),
            source: 'browser'
        });
        return written ? { status: 201, result: { ok: true } } : { status: 500, message: 'The audit entry could not be written.' };
    },

    /** '' when the reason is good enough for the policy, otherwise what is missing. */
    reasonProblem: function(reason, always) {
        const text = typeof reason === 'string' ? this._oneLine(reason) : '';
        if (!always && !this.getPolicy().requireReason) return '';
        return text.length >= IAUGovernance.LIMITS.reason ? '' : 'Give a reason of at least ' + IAUGovernance.LIMITS.reason + ' characters. It is kept in the audit log.';
    },

    type: 'IAUGovernance'
};
