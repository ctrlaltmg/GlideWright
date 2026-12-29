/**
 * IAUService (Script Include, scope x_iau_app, not client callable)
 *
 * Server-side logic behind the Instance Administrator Utilities REST API:
 *   - getConfig()        team commands, feature flags and the caller's access
 *   - validateCommands() the same rules the palette applies to custom commands
 *   - findSysId()        which table a sys_id belongs to (respects ACLs)
 *   - logScriptRun()     system log entry for every script-runner execution
 *   - checkAccess()      the ACLs and query business rules behind a user's access to a table, record or field
 *   - addToUpdateSet()   records into the current update set (through the global helper)
 *
 * Used by the REST handlers (src/server/modules/rest.js), the documentation page and the ATF suite.
 */
var IAUService = Class.create();

IAUService.SCOPE = 'x_iau_app';
IAUService.VERSION = '1.1.0';
IAUService.USER_ROLE = 'x_iau_app.user';
IAUService.POWER_ROLE = 'x_iau_app.power';
IAUService.PROPERTY = {
    SHARED_COMMANDS: 'x_iau_app.shared_commands',
    SCRIPT_RUNNER_ENABLED: 'x_iau_app.script_runner.enabled',
    SYSID_EXTRA_TABLES: 'x_iau_app.sysid_search.extra_tables',
    LINT_RULES: 'x_iau_app.lint_rules'
};
/** Every script-runner run is written to the application log with this prefix. */
IAUService.SCRIPT_RUN_LOG_PREFIX = '[Instance Admin Utilities] Script run';
IAUService.LIMITS = { commandName: 30, title: 80, query: 1000, hint: 40, script: 60000, updateSetRecords: 100, acls: 200, scanMs: 10000, scanTables: 10000 };
/** Base tables the deep search leaves out: views, text search indexes and rollback data. */
IAUService.SCAN_SKIP = /^(v_|ts_|sys_rollback)/;
/** Operations the access check knows. */
IAUService.ACCESS_OPERATIONS = ['read', 'write', 'create', 'delete'];
/**
 * The Global Script Include that adds records to update sets. ServiceNow allows its API
 * (GlideUpdateManager2) only in the global scope, so it ships with the global loader.
 */
IAUService.UPDATE_SET_HELPER = 'x_iau_app_UpdateSets';
IAUService.NAME_PATTERN = /^[a-z0-9_]{1,80}$/i;
IAUService.SYS_ID_PATTERN = /^[0-9a-f]{32}$/i;

/** Tables checked for a sys_id after sys_metadata (sys_id lookups are index hits). */
IAUService.SYSID_TABLES = [
    'task', 'cmdb_ci', 'sys_user', 'sys_user_group', 'sys_user_role', 'sys_user_grmember', 'sys_user_has_role',
    'sys_user_preference', 'sys_attachment', 'sys_journal_field', 'sys_email', 'sys_update_set', 'sys_update_xml',
    'sys_remote_update_set', 'sysapproval_approver', 'sc_item_option', 'sc_cart_item',
    'kb_knowledge', 'alm_asset', 'ast_contract', 'cmn_location', 'cmn_department', 'core_company', 'cmn_schedule',
    'sys_flow_context', 'sys_import_set', 'sys_import_set_run', 'ecc_queue', 'sys_trigger', 'sys_choice',
    'sys_dictionary', 'sys_documentation', 'sys_ui_message', 'sys_audit_delete', 'sys_atf_test_result'
];

IAUService.prototype = {
    initialize: function() {},

    /** @returns {boolean} true for the app user role (admins always pass). */
    hasUserAccess: function() {
        return gs.hasRole(IAUService.USER_ROLE);
    },

    /** @returns {boolean} true for the power role (admins always pass). */
    hasPowerAccess: function() {
        return gs.hasRole(IAUService.POWER_ROLE);
    },

    /**
     * Configuration returned by GET /api/x_iau_app/iau/config.
     * @returns {{version: string, sharedCommands: Array, sharedCommandErrors: Array, scriptRunnerEnabled: boolean, hasPowerRole: boolean, updateSetHelper: boolean, platformBuild: string}}
     */
    getConfig: function() {
        let parsed = [];
        const errors = [];
        const raw = gs.getProperty(IAUService.PROPERTY.SHARED_COMMANDS, '[]') || '[]';
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            errors.push('The property ' + IAUService.PROPERTY.SHARED_COMMANDS + ' is not valid JSON.');
        }
        const result = errors.length ? { valid: [], errors: errors } : this.validateCommands(parsed);
        return {
            version: IAUService.VERSION,
            sharedCommands: result.valid,
            sharedCommandErrors: result.errors,
            scriptRunnerEnabled: this.isScriptRunnerEnabled(),
            hasPowerRole: this.hasPowerAccess(),
            impersonating: this._isImpersonating(),
            updateSetHelper: this.hasUpdateSetHelper(),
            platformBuild: this.getPlatformBuild(),
            lintRules: this.getLintRules(),
            policy: new IAUGovernance().getPolicy(),
            roles: {
                admin: gs.hasRole('admin'),
                releaseManager: gs.hasRole(IAUService.SCOPE + '.release_manager'),
                releaseApprover: gs.hasRole(IAUService.SCOPE + '.release_approver'),
                auditor: gs.hasRole(IAUService.SCOPE + '.auditor')
            }
        };
    },

    /** @returns {boolean|null} null when ServiceNow does not say. */
    _isImpersonating: function() {
        try {
            const answer = String(gs.getSession().isImpersonating());
            return answer === 'true' ? true : answer === 'false' ? false : null;
        } catch (e) {
            return null;
        }
    },

    /**
     * The team's code check settings (Diagnostics, Rules tab): { rules: { id: level }, style: {...} }.
     * Not valid JSON, or not an object: the built-in settings ({}).
     * @returns {Object}
     */
    getLintRules: function() {
        const raw = gs.getProperty(IAUService.PROPERTY.LINT_RULES, '{}') || '{}';
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
            return {
                rules: parsed.rules && typeof parsed.rules === 'object' && !Array.isArray(parsed.rules) ? parsed.rules : {},
                style: parsed.style && typeof parsed.style === 'object' && !Array.isArray(parsed.style) ? parsed.style : {}
            };
        } catch (e) {
            gs.warn('The property ' + IAUService.PROPERTY.LINT_RULES + ' is not valid JSON; the built-in code check settings are used.');
            return {};
        }
    },

    /**
     * The platform build for the report command (for example glide-brazil-...), or '' when the
     * property cannot be read from this scope. No instance name or URL.
     * @returns {string}
     */
    getPlatformBuild: function() {
        const names = ['glide.buildtag', 'glide.buildname', 'glide.war'];
        for (let i = 0; i < names.length; i++) {
            try {
                const value = String(gs.getProperty(names[i], '') || '').trim();
                if (value) return value.substring(0, 120);
            } catch (e) { /* not readable from this scope */ }
        }
        return '';
    },

    /**
     * Cache key for a UI Script of the app: a fingerprint of its script, so it changes whenever the
     * script changes, however it was saved (a form, an update set, an SDK install, which keeps the
     * record's update time). Browsers cache .jsdbx files for a year, so the URL must change.
     * @param {string} [scriptName] Defaults to the palette script.
     * @returns {string} "<version>-<first 16 hex of the script's MD5>", or the app version if not found.
     */
    getCacheKey: function(scriptName) {
        const script = new GlideRecord('sys_ui_script');
        if (!script.get('name', scriptName || IAUService.SCOPE + '.iau_command_palette')) return IAUService.VERSION;
        const text = script.getValue('script') || '';
        let fingerprint;
        try {
            fingerprint = new GlideDigest().getMD5Hex(text).toLowerCase().substring(0, 16);
        } catch (e) {
            // Without GlideDigest: the length and the update time still change with most edits.
            fingerprint = text.length + '-' + new GlideDateTime(script.getValue('sys_updated_on')).getNumericValue();
        }
        return IAUService.VERSION + '-' + fingerprint;
    },

    /** @returns {boolean} */
    isScriptRunnerEnabled: function() {
        // Off unless the property says otherwise, also when it is missing.
        // The administrator's policy (regulated mode, commands turned off) wins over the property.
        return gs.getProperty(IAUService.PROPERTY.SCRIPT_RUNNER_ENABLED, 'false') === 'true' && new IAUGovernance().isAllowed('script');
    },

    /**
     * Same rules as validateCustomCommands() in the UI Script.
     * @param {*} items Parsed JSON.
     * @returns {{valid: Array, errors: Array}}
     */
    validateCommands: function(items) {
        const limits = IAUService.LIMITS;
        const valid = [];
        const errors = [];
        if (!Array.isArray(items)) return { valid: valid, errors: ['The JSON must be an array of command objects.'] };

        const commandPattern = new RegExp('^[a-z0-9._-]{1,' + limits.commandName + '}$', 'i');
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const prefix = 'Item ' + (i + 1) + ': ';
            if (!item || typeof item !== 'object') { errors.push(prefix + 'must be an object.'); continue; }
            if (typeof item.cmd !== 'string' || !commandPattern.test(item.cmd)) { errors.push(prefix + '"cmd" is required (letters, digits, . _ -, max ' + limits.commandName + ').'); continue; }
            const hasUrl = typeof item.url === 'string' && item.url.length > 0;
            const hasTable = typeof item.table === 'string' && item.table.length > 0;
            if (hasUrl === hasTable) { errors.push(prefix + 'provide either "url" or "table" (not both).'); continue; }
            if (hasUrl && !this._isSafeRelativeUrl(item.url)) {
                errors.push(prefix + '"url" must be a relative path on this instance, starting with a single "/" and not followed by another address, without "\\" or line breaks.');
                continue;
            }
            if (hasTable && !/^[a-z0-9_]+$/i.test(item.table)) { errors.push(prefix + '"table" is not a valid table name.'); continue; }
            if (item.query !== undefined && (typeof item.query !== 'string' || item.query.length > limits.query)) {
                errors.push(prefix + '"query" must be a string under ' + limits.query + ' characters.');
                continue;
            }
            const command = { cmd: item.cmd.toLowerCase(), title: String(item.title || item.cmd).substring(0, limits.title) };
            if (hasUrl) command.url = item.url;
            if (hasTable) command.table = item.table;
            if (item.query) command.query = item.query;
            if (item.isNew === true) command.isNew = true;
            if (item.hint) command.hint = String(item.hint).substring(0, limits.hint);
            valid.push(command);
        }
        return { valid: valid, errors: errors };
    },

    /**
     * The rule of isSafeRelativeUrl() in the UI Script. There is no URL parser here, so "." and ".."
     * are resolved as a browser does it: "/.//other.site" would end as "//other.site".
     * The palette hands the URL to the classic frame without its first "/", so what follows that
     * may not be an address of its own, such as "https://other.site" or "javascript:...".
     */
    _isSafeRelativeUrl: function(url) {
        // eslint-disable-next-line no-control-regex -- control characters are what this refuses
        if (!/^\/(?!\/)/.test(url) || /[\u0000-\u001f\u007f\\]/.test(url)) return false;
        const ownAddress = /^(?:[a-z][a-z0-9+.-]*:|[\s/])/i;
        if (ownAddress.test(url.substring(1))) return false;
        const path = [];
        url.split(/[?#]/)[0].split('/').slice(1).forEach(function(part, i, all) {
            const name = part.replace(/%2e/gi, '.');
            if (name === '..') path.pop();
            else if (name !== '.') path.push(part);
            if ((name === '.' || name === '..') && i === all.length - 1) path.push('');
        });
        return !ownAddress.test(path.join('/'));
    },

    /**
     * Finds the record a sys_id belongs to. Uses GlideRecordSecure, so callers only
     * see records they are allowed to read.
     * @param {string} sysId
     * @param {boolean} deep Also scan every base table (slower).
     * @returns {{matches: Array<{table: string, tableLabel: string, display: string, source: string}>, searchedTables: number, incomplete: boolean}}
     *        incomplete: the deep search stopped at its time limit before the last table.
     */
    findSysId: function(sysId, deep) {
        const matches = [];
        let searched = 0;
        let incomplete = false;
        if (!/^[0-9a-f]{32}$/i.test(sysId || '')) return { matches: matches, searchedTables: 0, incomplete: false };
        const seen = {};
        const self = this;

        function check(table, source) {
            if (!table || seen[table]) return;
            seen[table] = true;
            searched++;
            try {
                const record = new GlideRecordSecure(table);
                if (!record.isValid()) return;
                // Some tables have no sys_id of their own (pa_scores_l1): get() then gives any record.
                if (!record.get(sysId) || String(record.getUniqueValue()).toLowerCase() !== sysId.toLowerCase()) return;
                const actualTable = record.getValue('sys_class_name') || table;
                matches.push({
                    table: actualTable,
                    tableLabel: self._tableLabel(actualTable),
                    display: record.getDisplayValue() || '',
                    source: source
                });
            } catch (e) {
                // Tables that this scope may not read are skipped.
            }
        }

        check('sys_metadata', 'application file');
        if (matches.length) return { matches: matches, searchedTables: searched, incomplete: incomplete };

        const tables = IAUService.SYSID_TABLES.concat(this._extraTables());
        for (let i = 0; i < tables.length && !matches.length; i++) check(tables[i], 'common table');

        if (!matches.length && deep) {
            const started = new Date().getTime();
            const base = new GlideRecord('sys_db_object');
            base.addNullQuery('super_class');
            base.orderBy('name');
            base.setLimit(IAUService.LIMITS.scanTables);
            base.query();
            let read = 0;
            while (!matches.length && !incomplete && base.next()) {
                read++;
                const name = base.getValue('name');
                if (!name || IAUService.SCAN_SKIP.test(name)) continue;
                // Tables closed to other applications: reading them only shows the user an error message.
                if (base.getValue('read_access') === '0' || base.getValue('caller_access') === '2' || base.getValue('access') === 'package_private') continue;
                if (new Date().getTime() - started > IAUService.LIMITS.scanMs) incomplete = true;
                else check(name, 'base table scan');
            }
            if (!matches.length && read >= IAUService.LIMITS.scanTables) incomplete = true;
        }
        return { matches: matches, searchedTables: searched, incomplete: incomplete };
    },

    /**
     * Checks a script-runner request and writes it to the system log before it runs.
     * The entries (System Logs > All, source x_iau_app) hold the user, the scope and the whole
     * script, in parts when it is long, so no custom table is needed.
     * @param {string} script
     * @param {string} scopeName "global" or an application scope such as "x_acme_app".
     * @returns {{ok: boolean, status: number, message?: string, scopeSysId?: string}}
     */
    logScriptRun: function(script, scopeName) {
        if (!this.hasPowerAccess()) return { ok: false, status: 403, message: 'The ' + IAUService.POWER_ROLE + ' role is required.' };
        if (!this.isScriptRunnerEnabled()) return { ok: false, status: 403, message: 'The script runner is turned off.' };
        if (!script || typeof script !== 'string') return { ok: false, status: 400, message: 'A script is required.' };
        if (script.length > IAUService.LIMITS.script) return { ok: false, status: 400, message: 'The script is longer than ' + IAUService.LIMITS.script + ' characters.' };

        if (scopeName && typeof scopeName !== 'string') return { ok: false, status: 400, message: 'The scope must be text.' };
        const scope = String(scopeName || 'global');
        let scopeSysId = 'global';
        if (scope !== 'global' && !IAUService.NAME_PATTERN.test(scope)) return { ok: false, status: 400, message: 'The scope name is not valid.' };
        if (scope !== 'global') {
            const scopeRecord = new GlideRecord('sys_scope');
            scopeRecord.addQuery('scope', scope);
            scopeRecord.setLimit(1);
            scopeRecord.query();
            if (!scopeRecord.next()) return { ok: false, status: 400, message: 'Unknown scope "' + scope + '".' };
            scopeSysId = scopeRecord.getUniqueValue();
        }

        // The audit entry comes first: a run that cannot be recorded does not start.
        const recorded = new IAUGovernance().record('script.run', {
            label: 'Scope ' + scope,
            details: { characters: script.length, sha256: String(new GlideDigest().getSHA256Hex(script)).toLowerCase() }
        });
        if (!recorded) return { ok: false, status: 500, message: 'The audit entry could not be written, so the script was not run.' };

        if (!this._logScript(script, scope)) return { ok: false, status: 500, message: 'The script could not be written to the log, so it was not run.' };
        return { ok: true, status: 201, scopeSysId: scopeSysId };
    },

    /**
     * The whole script in the log, in as many entries as it takes.
     * @returns {boolean} whether the log has every entry, with the text that was written.
     */
    _logScript: function(script, scope) {
        const run = String(gs.generateGUID());
        const messages = this._scriptMessages(script, scope, run);
        messages.forEach(function(message) { gs.warn(message); });
        // Line ends and spaces at the end may be stored differently; everything else must be the same.
        const plain = function(text) { return String(text).replace(/\r\n?/g, '\n').replace(/\s+$/, ''); };
        return new IAUGovernance().appears(function() {
            const log = new GlideRecord(IAUGovernance.LOG_TABLE);
            log.addQuery('sys_created_on', '>=', gs.minutesAgoStart(1));
            log.addQuery('source', IAUService.SCOPE);
            log.addQuery('message', 'STARTSWITH', IAUService.SCRIPT_RUN_LOG_PREFIX);
            log.addQuery('message', 'CONTAINS', '(run ' + run + ',');
            log.query();
            const found = new Set();
            while (log.next()) found.add(plain(log.getValue('message')));
            return messages.every(function(message) { return found.has(plain(message)); });
        });
    },

    /** The log messages of a script: each one, with everything around the text, fits in the log. */
    _scriptMessages: function(script, scope, run) {
        const governance = new IAUGovernance();
        const user = gs.getUserName();
        const wrap = function(text, part, parts, left) {
            return IAUService.SCRIPT_RUN_LOG_PREFIX + ' by ' + user + ' in scope ' + scope + ': (run ' + run + ', part ' + part + ' of ' + parts + ')\n'
                + text + (left ? '\n... (' + left + ' more characters)' : '');
        };
        // The room for text is what the longest frame leaves.
        const room = IAUGovernance.LIMITS.message - wrap('', 999, 999, IAUService.LIMITS.script).length;
        const texts = [];
        for (let rest = script; rest; rest = rest.substring(texts[texts.length - 1].length)) texts.push(governance.cut(rest, room));
        let left = script.length;
        return texts.map(function(text, i) {
            left -= text.length;
            return wrap(text, i + 1, texts.length, left);
        });
    },

    /**
     * Which ACLs decide whether a user may read, write, create or delete a table, a record or a
     * field, how each one fares for that user, and which query business rules can hide records.
     *
     * Everything is read with GlideRecordSecure, so only callers who may read ACLs (admin,
     * security_admin) get an answer. Roles, "applies to" and conditions are checked here; scripts
     * are not run (they need the user's session): impersonate and use Debug Security for those.
     * For the caller themself, the platform's own answer (canRead and so on) is included.
     *
     * @param {{table: string, operation?: string, sysId?: string, field?: string, user?: string}} input
     *        user: a sys_id or user name; empty for the caller.
     * @returns {{status: number, message?: string, result?: Object}}
     */
    checkAccess: function(input) {
        input = input || {};
        const table = String(input.table || '');
        const operation = String(input.operation || 'read').toLowerCase();
        const sysId = String(input.sysId || '');
        const field = String(input.field || '');
        if (!IAUService.NAME_PATTERN.test(table)) return { status: 400, message: 'A table name is required.' };
        if (IAUService.ACCESS_OPERATIONS.indexOf(operation) < 0) return { status: 400, message: 'The operation must be one of ' + IAUService.ACCESS_OPERATIONS.join(', ') + '.' };
        if (sysId && !IAUService.SYS_ID_PATTERN.test(sysId)) return { status: 400, message: 'A sys_id has 32 hexadecimal characters.' };
        if (field && !IAUService.NAME_PATTERN.test(field)) return { status: 400, message: 'The field name is not valid.' };
        // Before anything is said about tables or fields: the answer would tell whether they exist.
        if (!new GlideRecordSecure('sys_security_acl').canRead()) return { status: 403, message: 'Reading ACLs needs the admin or security_admin role.' };
        const probe = new GlideRecord(table);
        if (!probe.isValid()) return { status: 404, message: 'There is no table ' + table + '.' };
        if (field && !probe.isValidField(field)) return { status: 404, message: table + ' has no field ' + field + '.' };

        const user = this._accessUser(String(input.user || ''));
        if (!user) return { status: 404, message: 'No user ' + input.user + ' that you may read.' };
        const roles = this._userRoles(user.sysId);
        const isAdmin = roles.indexOf('admin') > -1;

        let record = null;
        if (sysId) {
            record = new GlideRecordSecure(table);
            if (!record.get(sysId)) record = null;
        }
        const tables = new GlideTableHierarchy(table).getTables();
        const recordNames = tables.concat(['*']);
        const fieldNames = [];
        if (field) {
            tables.forEach(function(name) { fieldNames.push(name + '.' + field); });
            fieldNames.push('*.' + field);
            tables.forEach(function(name) { fieldNames.push(name + '.*'); });
            fieldNames.push('*.*');
        }
        const order = recordNames.concat(fieldNames);
        const acls = this._acls(order, operation);
        const cut = acls.length > IAUService.LIMITS.acls;
        if (cut) acls.pop();
        const notes = [];
        if (cut) notes.push('More than ' + IAUService.LIMITS.acls + ' ACLs match. Only ' + IAUService.LIMITS.acls + ' were read, so the result can be wrong.');
        if (operation === 'read') notes.push('ACLs for queries (query_match and query_range) are not checked here. They can refuse a filter or a sort on a field that may be read.');
        // Record ACLs first, then field ACLs, each from the most specific name; deny-unless first.
        acls.sort(function(a, b) {
            return (order.indexOf(a.name) - order.indexOf(b.name)) || ((a.decision === 'deny' ? 0 : 1) - (b.decision === 'deny' ? 0 : 1)) || (a.name < b.name ? -1 : 1);
        });
        const self = this;
        const isCaller = user.sysId === gs.getUserID();
        acls.forEach(function(acl) { self._judgeAcl(acl, { roles: roles, isAdmin: isAdmin, record: record, isCaller: isCaller }); });

        const result = {
            table: table,
            tables: tables,
            operation: operation,
            sysId: sysId,
            recordFound: !!record,
            recordDisplay: record ? record.getDisplayValue() : '',
            field: field,
            user: user,
            userIsAdmin: isAdmin,
            record: this._decide(acls, recordNames),
            field_level: field ? this._decide(acls, fieldNames) : null,
            acls: acls,
            aclsCut: cut,
            notes: notes,
            queryRules: this._queryRules(tables),
            actual: null
        };
        // The platform's own answer, for the caller only (it evaluates scripts too).
        if (user.sysId === gs.getUserID()) result.actual = this._actualAccess(table, record, field, operation);
        return { status: 200, result: result };
    },

    /**
     * Adds records to the caller's current update set, through the global helper.
     * @param {string} table
     * @param {string[]} sysIds At most LIMITS.updateSetRecords.
     * @returns {{status: number, message?: string, result?: Object}}
     */
    addToUpdateSet: function(table, sysIds) {
        if (!this.hasPowerAccess() || !gs.hasRole('admin')) return { status: 403, message: 'Adding records to an update set needs the admin and ' + IAUService.POWER_ROLE + ' roles.' };
        if (typeof table !== 'string' || !IAUService.NAME_PATTERN.test(table)) return { status: 400, message: 'A table name is required.' };
        if (!Array.isArray(sysIds) || !sysIds.length) return { status: 400, message: 'At least one sys_id is required.' };
        if (sysIds.length > IAUService.LIMITS.updateSetRecords) return { status: 400, message: 'At most ' + IAUService.LIMITS.updateSetRecords + ' records at a time.' };
        for (let i = 0; i < sysIds.length; i++) {
            if (typeof sysIds[i] !== 'string' || !IAUService.SYS_ID_PATTERN.test(sysIds[i])) return { status: 400, message: 'Item ' + (i + 1) + ' is not a sys_id.' };
        }
        const helper = this._updateSetHelper();
        if (!helper) {
            return { status: 501, message: 'The global helper ' + IAUService.UPDATE_SET_HELPER + ' is not installed. Run the installer again, or use Setup check on the documentation page.' };
        }
        if (!new IAUGovernance().record('update_set.add_records', { table: String(table), label: sysIds.length + ' records', details: sysIds.slice(0, 100).join(',') })) {
            return { status: 500, message: 'The audit entry could not be written, so nothing was added.' };
        }
        const outcome = helper.addRecords(String(table), sysIds.map(String));
        return { status: outcome.status || 200, message: outcome.message, result: outcome.ok ? outcome : undefined };
    },

    /** @returns {boolean} true when the global helper is installed and active. */
    hasUpdateSetHelper: function() {
        return !!this._updateSetHelper();
    },

    _updateSetHelper: function() {
        try {
            const Helper = global[IAUService.UPDATE_SET_HELPER];
            return typeof Helper === 'function' ? new Helper() : null;
        } catch (e) {
            return null;
        }
    },

    _accessUser: function(value) {
        const user = new GlideRecordSecure('sys_user');
        const found = !value ? user.get(gs.getUserID())
            : IAUService.SYS_ID_PATTERN.test(value) ? user.get(value)
                : user.get('user_name', value);
        if (!found) return null;
        return { sysId: user.getUniqueValue(), userName: user.getValue('user_name'), name: user.getDisplayValue() };
    },

    /** Every role the user has, inherited ones included (sys_user_has_role lists both). */
    _userRoles: function(userSysId) {
        const roles = [];
        const has = new GlideRecordSecure('sys_user_has_role');
        has.addQuery('user', userSysId);
        has.addQuery('state', 'active').addOrCondition('state', '');
        has.query();
        while (has.next()) {
            const name = has.getElement('role.name').toString();
            if (name && roles.indexOf(name) < 0) roles.push(name);
        }
        return roles;
    },

    _acls: function(names, operation) {
        const acls = [];
        const byId = {};
        const acl = new GlideRecordSecure('sys_security_acl');
        acl.addQuery('name', 'IN', names.join(','));
        acl.addQuery('operation.name', operation);
        acl.addQuery('type.name', 'record');
        acl.addActiveQuery();
        // One more than is used, to know that there are more.
        acl.setLimit(IAUService.LIMITS.acls + 1);
        acl.query();
        const hasDecision = acl.isValidField('decision_type');
        const hasAppliesTo = acl.isValidField('applies_to');
        while (acl.next()) {
            const item = {
                sysId: acl.getUniqueValue(),
                name: acl.getValue('name'),
                description: acl.getValue('description') || '',
                decision: hasDecision ? (acl.getValue('decision_type') || 'allow') : 'allow',
                adminOverrides: acl.getValue('admin_overrides') === '1',
                condition: acl.getValue('condition') || '',
                appliesTo: hasAppliesTo ? (acl.getValue('applies_to') || '') : '',
                hasScript: acl.getValue('advanced') === '1' && !!(acl.getValue('script') || '').trim(),
                roles: []
            };
            byId[item.sysId] = item;
            acls.push(item);
        }
        if (acls.length) {
            const role = new GlideRecordSecure('sys_security_acl_role');
            role.addQuery('sys_security_acl', 'IN', Object.keys(byId).join(','));
            role.query();
            while (role.next()) {
                const owner = byId[role.getValue('sys_security_acl')];
                if (owner) owner.roles.push(role.getElement('sys_user_role.name').toString());
            }
        }
        return acls;
    },

    /** Roles, "applies to" and condition for one ACL; scripts are reported, not run. */
    _judgeAcl: function(acl, who) {
        const dynamic = function(text) { return /javascript:|DYNAMIC|gs\.getUser/i.test(text); };
        acl.checks = {};
        if (acl.appliesTo) {
            acl.checks.appliesTo = !who.record ? 'unknown' : (GlideFilter.checkRecord(who.record, acl.appliesTo) ? 'pass' : 'fail');
        }
        if (acl.checks.appliesTo === 'fail') {
            acl.result = 'does not apply';
            return;
        }
        const adminPass = acl.adminOverrides && who.isAdmin;
        acl.checks.roles = !acl.roles.length ? 'none'
            : (adminPass || acl.roles.some(function(name) { return name === 'public' || who.roles.indexOf(name) > -1; })) ? 'pass' : 'fail';
        if (acl.condition) {
            // A condition that uses the user (javascript:gs.getUserID(), dynamic filters) is
            // evaluated here as the caller, so for anyone else it is only known in their session.
            if (dynamic(acl.condition)) acl.checks.conditionDependsOnUser = true;
            acl.checks.condition = !who.record ? 'unknown'
                : (acl.checks.conditionDependsOnUser && !who.isCaller) ? 'unknown'
                    : (GlideFilter.checkRecord(who.record, acl.condition) ? 'pass' : 'fail');
        }
        if (acl.hasScript) acl.checks.script = adminPass ? 'skipped (admin overrides)' : 'not run';
        const values = [acl.checks.roles, acl.checks.condition];
        if (adminPass) {
            acl.result = 'passes';
        } else if (values.indexOf('fail') > -1) {
            acl.result = 'fails';
        } else if (acl.hasScript || values.indexOf('unknown') > -1 || acl.checks.conditionDependsOnUser) {
            acl.result = 'depends';
        } else {
            acl.result = 'passes';
        }
    },

    /**
     * How the platform combines the ACLs: the first name in order (most specific table first)
     * that has allow ACLs decides, and the user needs one of them to pass; every deny-unless ACL
     * that matches must pass too.
     */
    _decide: function(acls, names) {
        let decidedBy = '';
        let allow = [];
        for (let i = 0; i < names.length && !decidedBy; i++) {
            allow = acls.filter(function(acl) { return acl.name === names[i] && acl.decision !== 'deny' && acl.result !== 'does not apply'; });
            if (allow.length) decidedBy = names[i];
        }
        const deny = acls.filter(function(acl) { return names.indexOf(acl.name) > -1 && acl.decision === 'deny' && acl.result !== 'does not apply'; });
        const allowResult = !decidedBy ? 'none'
            : allow.some(function(acl) { return acl.result === 'passes'; }) ? 'passes'
                : allow.some(function(acl) { return acl.result === 'depends'; }) ? 'depends' : 'fails';
        const denyResult = deny.some(function(acl) { return acl.result === 'fails'; }) ? 'fails'
            : deny.some(function(acl) { return acl.result === 'depends'; }) ? 'depends' : 'passes';
        const verdict = allowResult === 'none' ? 'no ACL'
            : (allowResult === 'fails' || denyResult === 'fails') ? 'denied'
                : (allowResult === 'depends' || denyResult === 'depends') ? 'depends' : 'granted';
        return { verdict: verdict, decidedBy: decidedBy, allowAcls: allow.map(function(acl) { return acl.sysId; }), denyAcls: deny.map(function(acl) { return acl.sysId; }) };
    },

    _queryRules: function(tables) {
        const rules = [];
        const rule = new GlideRecordSecure('sys_script');
        rule.addQuery('collection', 'IN', tables.join(','));
        rule.addQuery('when', 'before');
        rule.addQuery('action_query', true);
        rule.addActiveQuery();
        rule.orderBy('order');
        rule.setLimit(50);
        rule.query();
        while (rule.next()) rules.push({ sysId: rule.getUniqueValue(), name: rule.getValue('name'), table: rule.getValue('collection'), condition: rule.getValue('condition') || '' });
        return rules;
    },

    _actualAccess: function(table, record, field, operation) {
        const target = record || new GlideRecordSecure(table);
        const method = { read: 'canRead', write: 'canWrite', create: 'canCreate', delete: 'canDelete' }[operation];
        const out = { record: !!target[method]() };
        if (field && (operation === 'read' || operation === 'write')) {
            // A GlideElement of an empty field is falsy, so test for null, not truthiness.
            const element = target.getElement(field);
            const check = element === null || element === undefined ? null : element[operation === 'read' ? 'canRead' : 'canWrite'];
            out.field = typeof check === 'function' ? !!check.call(element) : null;
        }
        return out;
    },

    _extraTables: function() {
        const raw = gs.getProperty(IAUService.PROPERTY.SYSID_EXTRA_TABLES, '') || '';
        return raw.split(',').map(function(name) { return name.trim(); }).filter(function(name) { return /^[a-z0-9_]+$/i.test(name); });
    },

    _tableLabel: function(table) {
        const descriptor = new GlideRecord('sys_db_object');
        if (descriptor.get('name', table)) return descriptor.getValue('label') || table;
        return table;
    },

    type: 'IAUService'
};
