/**
 * IAUGovernance (Script Include, scope x_iau_app, not client callable)
 *
 * What a regulated organization needs from an admin tool:
 *   - getPolicy()    the administrator's rules: regulated mode, commands turned off, release rules
 *   - isAllowed()    whether a command may run under that policy (checked on the server too)
 *   - record()       an audit entry in ServiceNow's application log (syslog_app_scope)
 *   - entries()      those entries, for auditors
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
IAUGovernance.LIMITS = { message: 3900, label: 200, page: 100, reason: 10 };

IAUGovernance.prototype = {
    initialize: function() {},

    /**
     * The policy in force. Regulated mode turns the strict value of every rule on, whatever the
     * single properties say, so one switch is enough and none of them can be left behind.
     * @returns {{regulated: boolean, disabledCommands: string[], separationOfDuties: boolean, requireChange: boolean, allowLocalSets: boolean, requireReason: boolean}}
     */
    getPolicy: function() {
        const names = IAUGovernance.PROPERTY;
        const regulated = this._flag(names.REGULATED, false);
        const listed = String(gs.getProperty(names.DISABLED_COMMANDS, '') || '').split(',')
            .map(function(name) { return name.trim().toLowerCase(); })
            .filter(function(name) { return /^[a-z0-9:._-]{1,40}$/.test(name); });
        const disabled = regulated ? listed.concat(IAUGovernance.REGULATED_DISABLED) : listed;
        return {
            regulated: regulated,
            disabledCommands: disabled.filter(function(name, i) { return disabled.indexOf(name) === i; }).sort(),
            separationOfDuties: regulated || this._flag(names.SEPARATION_OF_DUTIES, true),
            requireChange: regulated || this._flag(names.REQUIRE_CHANGE, false),
            allowLocalSets: !regulated && this._flag(names.ALLOW_LOCAL_SETS, false),
            requireReason: regulated
        };
    },

    _flag: function(name, fallback) {
        return String(gs.getProperty(name, String(fallback))) === 'true';
    },

    /** @returns {boolean} false when the administrator turned the command off. */
    isAllowed: function(command) {
        return this.getPolicy().disabledCommands.indexOf(String(command || '').toLowerCase()) < 0;
    },

    /**
     * Writes one audit entry and reads it back: logging does not say whether it worked, and the
     * property x_iau_app.logging.verbosity can turn it off.
     * @param {string} action For example "release.approve".
     * @param {{table?: string, id?: string, label?: string, details?: *, outcome?: string, source?: string}} [entry]
     * @returns {boolean} false when nothing was written: the caller must then stop.
     */
    record: function(action, entry) {
        const e = entry || {};
        const row = {
            entry: String(gs.generateGUID()),
            action: String(action || '').substring(0, 60),
            outcome: String(e.outcome || 'done').substring(0, 20),
            source: e.source === 'browser' ? 'browser' : 'server',
            table: String(e.table || '').substring(0, 80),
            id: String(e.id || '').substring(0, 32),
            label: this._oneLine(e.label).substring(0, IAUGovernance.LIMITS.label).trim(),
            details: this._details(e.details)
        };
        // The log cuts a long message, and cut JSON cannot be read: shorten the details instead.
        while (this._message(row).length > IAUGovernance.LIMITS.message) row.details = row.details.substring(0, Math.floor(row.details.length * 0.9) - 3) + '...';
        gs.info(this._message(row));
        const written = this._log();
        written.addQuery('sys_created_on', '>=', gs.minutesAgoStart(1));
        written.addQuery('message', 'CONTAINS', row.entry);
        written.setLimit(1);
        written.query();
        if (written.hasNext()) return true;
        gs.error('[Instance Admin Utilities] The audit entry for ' + row.action + ' could not be written.');
        return false;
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

    /** The user and the time are the platform's own, not what the message says. */
    _read: function(log) {
        let row = {};
        try {
            row = JSON.parse(log.getValue('message').substring(IAUGovernance.LOG_PREFIX.length)) || {};
        } catch (e) {
            row = { action: 'unreadable', outcome: 'damaged' };
        }
        const text = function(name) { return typeof row[name] === 'string' ? row[name] : ''; };
        return {
            sysId: log.getUniqueValue(), time: log.getValue('sys_created_on'), user: log.getValue('sys_created_by'),
            action: text('action'), outcome: text('outcome'), source: text('source'), table: text('table'), id: text('id'), label: text('label'), details: text('details')
        };
    },

    /** An action the platform did in the browser, reported by the palette. */
    recordClientEvent: function(input) {
        const event = input || {};
        const action = String(event.action || '');
        if (IAUGovernance.CLIENT_EVENTS.indexOf(action) < 0) return { status: 400, message: 'Unknown event "' + this._oneLine(action).substring(0, 40) + '".' };
        const table = String(event.table || '');
        const id = String(event.id || '');
        const written = this.record(action, {
            table: /^[a-z0-9_]{1,80}$/i.test(table) ? table : '',
            id: /^[0-9a-f]{32}$/i.test(id) ? id : '',
            label: event.label,
            details: this._oneLine(event.details).substring(0, 500),
            source: 'browser'
        });
        return written ? { status: 201, result: { ok: true } } : { status: 500, message: 'The audit entry could not be written.' };
    },

    /** '' when the reason is good enough for the policy, otherwise what is missing. */
    reasonProblem: function(reason, always) {
        const text = this._oneLine(reason);
        if (!always && !this.getPolicy().requireReason) return '';
        return text.length >= IAUGovernance.LIMITS.reason ? '' : 'Give a reason of at least ' + IAUGovernance.LIMITS.reason + ' characters. It is kept in the audit log.';
    },

    type: 'IAUGovernance'
};
