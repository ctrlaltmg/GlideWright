/**
 * x_iau_app_UpdateSets (Global Script Include, accessible from all application scopes)
 *
 * The writes to update sets that Instance Administrator Utilities needs. ServiceNow allows
 * GlideUpdateManager2, and any write to sys_update_set, only in the global scope, so this part
 * ships next to the global loader:
 *   - addRecords()        records into the caller's current update set (command us.add)
 *   - createRelease(), getRelease(), saveRelease(), setReleaseMember()   a release: its parent
 *                         batch update set, whose description holds the state of the release
 *   - manage()            create, rename, complete and move for the update set manager
 *
 * Any scope may call a global Script Include, so every method checks the caller itself: us.add
 * and manage() need admin and x_iau_app.power; the release methods need the release roles, only
 * allow the steps in TRANSITIONS, write the caller's own name on each step, and refuse an approval
 * by somebody the release names, and submitting or approving while impersonating, unless an
 * administrator turned separation of duties off.
 */
var x_iau_app_UpdateSets = Class.create();

x_iau_app_UpdateSets.POWER_ROLE = 'x_iau_app.power';
x_iau_app_UpdateSets.MANAGER_ROLE = 'x_iau_app.release_manager';
x_iau_app_UpdateSets.APPROVER_ROLE = 'x_iau_app.release_approver';
x_iau_app_UpdateSets.MAX_RECORDS = 100;
x_iau_app_UpdateSets.MAX_DESCRIPTION = 4000;
/** The line in the description of a parent set that holds its release. */
x_iau_app_UpdateSets.RELEASE = /\[IAU-RELEASE v1 (\{.*\})\]\s*$/;
/** Who may move a release from one state to the next. Anything else is refused. */
x_iau_app_UpdateSets.TRANSITIONS = {
    'open>open': [x_iau_app_UpdateSets.POWER_ROLE, x_iau_app_UpdateSets.MANAGER_ROLE],
    'open>frozen': [x_iau_app_UpdateSets.MANAGER_ROLE],
    'frozen>open': [x_iau_app_UpdateSets.MANAGER_ROLE, x_iau_app_UpdateSets.APPROVER_ROLE],
    'approved>open': [x_iau_app_UpdateSets.MANAGER_ROLE, x_iau_app_UpdateSets.APPROVER_ROLE],
    'frozen>approved': [x_iau_app_UpdateSets.APPROVER_ROLE],
    'approved>deployed': [x_iau_app_UpdateSets.MANAGER_ROLE],
    'open>cancelled': [x_iau_app_UpdateSets.MANAGER_ROLE],
    'frozen>cancelled': [x_iau_app_UpdateSets.MANAGER_ROLE],
    'approved>cancelled': [x_iau_app_UpdateSets.MANAGER_ROLE]
};
/** What the caller may set in each step; everything else stays as it is stored. */
x_iau_app_UpdateSets.EDITABLE = ['name', 'description', 'targetDate', 'change'];
x_iau_app_UpdateSets.TAKES = {
    'open>open': ['name', 'description', 'targetDate', 'change', 'note', 'added'],
    'open>frozen': ['hash', 'hashFormat', 'setCount', 'updateCount', 'submittedOn', 'note'],
    'frozen>approved': ['approvedOn', 'note'],
    'approved>deployed': ['deployedOn', 'note']
};
/** Who did a step: always the caller, whatever the caller says. */
x_iau_app_UpdateSets.STAMPS = { 'open>frozen': 'submittedBy', 'frozen>approved': 'approvedBy', 'approved>deployed': 'deployedBy' };
/** Gone when a release goes back to open. */
x_iau_app_UpdateSets.UNTIL_REOPENED = ['hash', 'hashFormat', 'setCount', 'updateCount', 'submittedBy', 'submittedOn', 'approvedBy', 'approvedOn'];
/** The state of the parent update set in each state of the release. */
x_iau_app_UpdateSets.SET_STATE = { open: 'in progress', frozen: 'in progress', approved: 'complete', deployed: 'complete', cancelled: 'ignore' };
x_iau_app_UpdateSets.STATE_TEXT = { open: 'open, not approved', frozen: 'waiting for approval', approved: 'approved: retrieve and commit this batch as one', deployed: 'deployed', cancelled: 'cancelled' };

x_iau_app_UpdateSets.prototype = {
    /** The app asks for these release rules: a helper of an older version must not be used with it. */
    releaseRules: 3,

    initialize: function() {},

    /**
     * @param {string} table
     * @param {string[]} sysIds
     * @returns {{ok: boolean, status: number, message?: string, added?: Array, skipped?: Array}}
     */
    addRecords: function(table, sysIds) {
        if (!gs.hasRole('admin') || !gs.hasRole(x_iau_app_UpdateSets.POWER_ROLE)) {
            return { ok: false, status: 403, message: 'Adding records to an update set needs the admin and ' + x_iau_app_UpdateSets.POWER_ROLE + ' roles.' };
        }
        if (!/^[a-z0-9_]{1,80}$/i.test(String(table || '')) || !new GlideRecord(table).isValid()) {
            return { ok: false, status: 400, message: 'There is no table ' + table + '.' };
        }
        if (!Array.isArray(sysIds) || !sysIds.length || sysIds.length > x_iau_app_UpdateSets.MAX_RECORDS) {
            return { ok: false, status: 400, message: 'Give 1 to ' + x_iau_app_UpdateSets.MAX_RECORDS + ' sys_ids.' };
        }
        var added = [];
        var skipped = [];
        var wanted = [];
        for (var i = 0; i < sysIds.length; i++) {
            var id = String(sysIds[i]);
            if (/^[0-9a-f]{32}$/i.test(id)) {
                wanted.push(id.toLowerCase());
            } else {
                skipped.push({ sysId: id, reason: 'not a sys_id' });
            }
        }
        if (!wanted.length) return { ok: true, status: 200, added: added, skipped: skipped };

        // One query for every record (GlideRecordSecure: only the ones the user may read).
        var found = {};
        var record = new GlideRecordSecure(table);
        record.addQuery('sys_id', 'IN', wanted.join(','));
        record.query();
        var manager = new GlideUpdateManager2();
        while (record.next()) {
            var sysId = record.getUniqueValue();
            manager.saveRecord(record);
            var updateName = record.isValidField('sys_update_name') && record.getValue('sys_update_name')
                ? record.getValue('sys_update_name')
                : record.getRecordClassName() + '_' + sysId;
            found[sysId] = { sysId: sysId, display: record.getDisplayValue(), table: record.getRecordClassName(), updateName: updateName };
        }
        var updateSets = this._updateSetsOf(Object.keys(found).map(function(key) { return found[key].updateName; }));
        // Keep the order the user gave.
        for (var j = 0; j < wanted.length; j++) {
            var item = found[wanted[j]];
            if (!item) {
                skipped.push({ sysId: wanted[j], reason: 'not found, or you may not read it' });
                continue;
            }
            added.push({ sysId: item.sysId, display: item.display, table: item.table, updateSet: updateSets[item.updateName] || null });
            delete found[wanted[j]];
        }
        return { ok: true, status: 200, added: added, skipped: skipped };
    },

    /* ---------- Releases: the parent batch update set ---------- */

    _refuse: function(status, message) {
        return { ok: false, status: status, message: message };
    },

    /**
     * The release kept in the description of its parent set, or null.
     * A set that was committed from another instance carries the description of the release it
     * came from; that release belongs to the other instance, so it is not one here. The same goes
     * for a set whose description was copied by hand.
     * @param {GlideRecord} set A row of sys_update_set.
     */
    releaseFrom: function(set) {
        if (set.getValue('remote_sys_id')) return null;
        var release = this.parseRelease(set.getValue('description'));
        if (!release || release.set !== set.getUniqueValue()) return null;
        // saveRelease() refuses to write over a release that somebody changed meanwhile. The record's
        // own counter will not do: ServiceNow raises it whenever an update set joins the batch.
        release.version = set.getValue('description');
        return release;
    },

    /** The release written in a description (of a local or a retrieved set), or null. */
    parseRelease: function(description) {
        var found = String(description || '').match(x_iau_app_UpdateSets.RELEASE);
        if (!found) return null;
        try {
            var release = JSON.parse(found[1]);
            return this._isRelease(release) ? release : null;
        } catch (e) {
            return null;
        }
    },

    /** Anyone who may edit an update set can write this line, so nothing in it is taken for granted. */
    _isRelease: function(release) {
        if (!release || typeof release !== 'object' || Array.isArray(release)) return false;
        if (typeof release.number !== 'string' || typeof release.name !== 'string') return false;
        if (Object.keys(x_iau_app_UpdateSets.SET_STATE).indexOf(release.state) < 0) return false;
        var added = release.added;
        if (!added || typeof added !== 'object' || Array.isArray(added)) return false;
        var listsOnly = Object.keys(added).every(function(user) { return /^[0-9a-f]{32}(,[0-9a-f]{32})*$/.test(added[user]) && typeof added[user] === 'string'; });
        if (!listsOnly) return false;
        if (release.editedBy !== undefined && !(Array.isArray(release.editedBy) && release.editedBy.every(function(user) { return typeof user === 'string'; }))) return false;
        return Object.keys(release).every(function(key) {
            if (key === 'added' || key === 'editedBy') return true;
            return typeof release[key] === 'string' || (['setCount', 'updateCount', 'hashFormat'].indexOf(key) > -1 && typeof release[key] === 'number');
        });
    },

    /** The release with this parent set, or null. */
    getRelease: function(setId) {
        var set = new GlideRecord('sys_update_set');
        return /^[0-9a-f]{32}$/.test(String(setId || '')) && set.get(String(setId)) ? this.releaseFrom(set) : null;
    },

    _describe: function(release) {
        var stored = {};
        Object.keys(release).forEach(function(key) { if (key !== 'version' && release[key] !== '') stored[key] = release[key]; });
        return 'Release ' + release.number + ' (' + release.name + '), ' + x_iau_app_UpdateSets.STATE_TEXT[release.state] + '. Managed on the Releases page of Instance Administrator Utilities: do not edit the line below.\n[IAU-RELEASE v1 ' + JSON.stringify(stored) + ']';
    },

    /**
     * A new release: an open, global update set that will be the parent of its update sets.
     * @param {string} setName
     * @param {Object} release number, name and the other values of the release. set: the sys_id the
     *        parent should get, so that the audit entry written before this names it.
     */
    createRelease: function(setName, release) {
        if (!gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) return this._refuse(403, 'The ' + x_iau_app_UpdateSets.MANAGER_ROLE + ' role is required.');
        var clean = String(setName || '').replace(/\s+/g, ' ').trim().substring(0, 80);
        if (!clean) return this._refuse(400, 'The update set needs a name.');
        var set = new GlideRecord('sys_update_set');
        set.initialize();
        if (/^[0-9a-f]{32}$/.test(String(release.set || ''))) set.setNewGuidValue(release.set);
        set.setValue('name', clean);
        set.setValue('application', 'global');
        set.setValue('state', 'in progress');
        var sysId = String(set.insert() || '');
        if (!sysId || !set.get(sysId)) return this._refuse(500, 'The parent update set could not be created.');
        var made = {};
        ['number', 'name', 'description', 'targetDate', 'change', 'createdOn'].forEach(function(key) { made[key] = String(release[key] || ''); });
        made.createdBy = gs.getUserName();
        made.set = sysId;
        made.state = 'open';
        made.added = {};
        set.setValue('description', this._describe(made));
        if (!set.update() || !this.getRelease(sysId)) {
            set.deleteRecord();
            return this._refuse(500, 'The release could not be saved.');
        }
        return { ok: true, status: 201, sysId: sysId };
    },

    /**
     * Saves a release and brings its parent set to the state that goes with it.
     * @param {Object} release As releaseFrom() returned it, with the new values.
     * @param {string} [setName] A new name for the parent set.
     */
    saveRelease: function(release, setName) {
        // Not "this": a caller could have replaced the checks on its own copy.
        var own = new x_iau_app_UpdateSets();
        var set = new GlideRecord('sys_update_set');
        if (!release || !set.get(String(release.set))) return own._refuse(404, 'The parent update set is gone.');
        var stored = own.releaseFrom(set);
        if (!stored) return own._refuse(404, 'That update set is not the parent of a release.');
        if (stored.version !== release.version) return own._refuse(409, 'Somebody else changed the release meanwhile. Reload the page and try again.');
        var roles = x_iau_app_UpdateSets.TRANSITIONS[stored.state + '>' + release.state];
        if (!roles) return own._refuse(409, 'A release cannot go from ' + stored.state + ' to ' + release.state + '.');
        if (!roles.some(function(role) { return gs.hasRole(role); })) return own._refuse(403, 'You need the role ' + roles.join(' or ') + '.');
        var step = stored.state + '>' + release.state;
        var next = own._nextRelease(stored, release, step);
        if (next.ok === false) return next;
        var description = own._describe(next);
        if (description.length > x_iau_app_UpdateSets.MAX_DESCRIPTION) return own._refuse(409, 'The release holds more than fits in its update set. Shorten the description or the reason, or group update sets in a batch of their own first.');
        set.setValue('description', description);
        set.setValue('state', x_iau_app_UpdateSets.SET_STATE[release.state]);
        if (setName && gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) set.setValue('name', String(setName).substring(0, 80));
        if (!set.update()) return own._refuse(500, 'The release could not be saved.');
        // Business rules can refuse the change without an error: read it back.
        var saved = own.getRelease(release.set);
        var check = new GlideRecord('sys_update_set');
        check.get(release.set);
        if (!saved || saved.state !== release.state || check.getValue('state') !== x_iau_app_UpdateSets.SET_STATE[release.state]) return own._refuse(500, 'ServiceNow did not keep the change to the parent update set.');
        return { ok: true, status: 200 };
    },

    /** The stored release with what this step may change, or why the step is refused. */
    _nextRelease: function(stored, wanted, step) {
        var me = gs.getUserName();
        var next = {};
        Object.keys(stored).forEach(function(key) { if (key !== 'version') next[key] = stored[key]; });
        next.state = wanted.state;
        if (step === 'open>frozen' && !/^[0-9a-f]{64}$/.test(String(wanted.hash || ''))) return this._refuse(400, 'A release is submitted with the fingerprint of its contents.');
        if ((step === 'open>frozen' || step === 'frozen>approved') && this._dutiesApply() && (this.realUser() !== '' || this._impersonates())) {
            return this._refuse(403, 'This session impersonates another user, so it cannot submit or approve a release. End the impersonation and sign in as yourself.');
        }
        if (step === 'frozen>approved') {
            var duty = this._ownRelease(stored, me);
            if (duty) return this._refuse(403, duty);
        }
        if (step === 'open>open') {
            var problem = this._openProblem(stored, wanted, me);
            if (problem) return problem;
            if (this._isEdited(stored, wanted) || this._droppedFrom(stored, wanted).length) {
                var editors = stored.editedBy || [];
                next.editedBy = editors.indexOf(me) < 0 ? editors.concat(me) : editors;
            }
        }
        (x_iau_app_UpdateSets.TAKES[step] || ['note']).forEach(function(key) { next[key] = wanted[key] === undefined ? '' : wanted[key]; });
        if (wanted.state === 'open' && step !== 'open>open') x_iau_app_UpdateSets.UNTIL_REOPENED.forEach(function(key) { delete next[key]; });
        if (x_iau_app_UpdateSets.STAMPS[step]) next[x_iau_app_UpdateSets.STAMPS[step]] = me;
        if (!this._isRelease(next)) return this._refuse(400, 'The values of the release are not valid.');
        return next;
    },

    _isEdited: function(stored, wanted) {
        return x_iau_app_UpdateSets.EDITABLE.some(function(key) { return (stored[key] || '') !== (wanted[key] || ''); });
    },

    /** The people of whom an update set was taken out of the list. */
    _droppedFrom: function(stored, wanted) {
        var added = wanted.added || {};
        return Object.keys(stored.added).filter(function(user) {
            var left = String(Object.prototype.hasOwnProperty.call(added, user) ? added[user] : '').split(',');
            return stored.added[user].split(',').some(function(id) { return left.indexOf(id) < 0; });
        });
    },

    /** Only a manager edits a release, and nobody adds an update set in somebody else's name. */
    _openProblem: function(stored, wanted, me) {
        if (this._isEdited(stored, wanted) && !gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) return this._refuse(403, 'The ' + x_iau_app_UpdateSets.MANAGER_ROLE + ' role is required.');
        var othersLost = this._droppedFrom(stored, wanted).some(function(user) { return user !== me; });
        if (othersLost && !gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) return this._refuse(403, 'Only the person who added it, or a release manager, can remove it.');
        var added = wanted.added || {};
        var adderOf = {};
        Object.keys(stored.added).forEach(function(user) { stored.added[user].split(',').forEach(function(id) { adderOf[id] = user; }); });
        // New ones are the caller's, and one that is already there stays with who added it.
        var forged = Object.keys(added).some(function(user) {
            return String(added[user]).split(',').some(function(id) { return (adderOf[id] || me) !== user; });
        });
        return forged ? this._refuse(403, 'An update set can only be added in your own name.') : null;
    },

    /** Whether separation of duties is on: always, unless an administrator turned it off outside regulated mode. */
    _dutiesApply: function() {
        var flag = function(name) { return String(gs.getProperty(name, '') || '').trim().toLowerCase(); };
        var regulated = flag('x_iau_app.policy.regulated');
        return (regulated !== '' && regulated !== 'false') || flag('x_iau_app.release.separation_of_duties') !== 'false';
    },

    /**
     * Who really acts while a user is impersonated: '' when ServiceNow names nobody, 'unknown' when
     * the call fails. Each scope can ask only one of two questions: isImpersonating() throws a
     * SecurityException in global scripts, and the name is not available to scoped apps. So the
     * app asks the first one itself, and treats '' as 'unknown' when the answer is yes.
     */
    realUser: function() {
        try {
            return String(gs.getImpersonatingUserName() || '');
        } catch (e) {
            return 'unknown';
        }
    },

    /**
     * Whether the session impersonates somebody, also when ServiceNow does not say who (seen in
     * scheduled test runs). Only a clear no from the app counts as no.
     */
    _impersonates: function() {
        try {
            return new x_iau_app.IAUSession().isImpersonating() !== false;
        } catch (e) {
            return true;
        }
    },

    /**
     * Separation of duties for what the release itself says. The app checks more before it asks:
     * who changed the contents, and what the application log says.
     */
    _ownRelease: function(release, me) {
        if (!this._dutiesApply()) return '';
        if (release.createdBy === me) return 'You created this release, so somebody else must approve it.';
        if (release.submittedBy === me) return 'You submitted this release, so somebody else must approve it.';
        if (Object.keys(release.added).indexOf(me) > -1) return 'You added an update set to this release, so somebody else must approve it.';
        if ((release.editedBy || []).indexOf(me) > -1) return 'You edited this release, so somebody else must approve it.';
        return '';
    },

    /**
     * Puts a completed update set under a release's parent, or takes it out.
     * @param {string} setId
     * @param {string} parentId The release's parent set.
     * @param {boolean} member true to add, false to remove.
     */
    setReleaseMember: function(setId, parentId, member) {
        // Not "this": a caller could have replaced the checks on its own copy.
        var own = new x_iau_app_UpdateSets();
        if (!gs.hasRole(x_iau_app_UpdateSets.POWER_ROLE) && !gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) {
            return own._refuse(403, 'The ' + x_iau_app_UpdateSets.POWER_ROLE + ' role is required.');
        }
        var owner = own.getRelease(parentId);
        if (!owner) return own._refuse(404, 'That update set is not the parent of a release.');
        if (member && owner.state !== 'open') return own._refuse(409, 'The release is not open.');
        if (!member && ['open', 'cancelled'].indexOf(owner.state) < 0) return own._refuse(409, 'The release can no longer change.');
        if (!member && !gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) {
            var me = gs.getUserName();
            var others = Object.keys(owner.added).some(function(user) { return user !== me && owner.added[user].split(',').indexOf(String(setId)) > -1; });
            if (others) return own._refuse(403, 'Only the person who added it, or a release manager, can remove it.');
        }
        var set = new GlideRecord('sys_update_set');
        if (!/^[0-9a-f]{32}$/.test(String(setId || '')) || !set.get(String(setId))) return own._refuse(404, 'There is no such update set.');
        var parent = set.getValue('parent') || '';
        if (member) {
            var problem = own.joinProblem(set, parentId);
            if (problem) return problem;
            if (parent === String(parentId)) return { ok: true, status: 200, changed: false };
            set.setValue('parent', String(parentId));
        } else {
            if (parent !== String(parentId)) return { ok: true, status: 200, changed: false };
            set.setValue('parent', '');
        }
        if (!set.update()) return own._refuse(500, 'The update set could not be changed.');
        var check = new GlideRecord('sys_update_set');
        var saved = check.get(String(setId)) ? check.getValue('parent') || '' : null;
        if (saved !== (member ? String(parentId) : '')) return own._refuse(500, 'ServiceNow did not keep the change to the update set.');
        return { ok: true, status: 200, changed: true };
    },

    /**
     * Why an update set cannot join a release, or null. The app asks before it writes its audit entry.
     * @param {GlideRecord} set A row of sys_update_set.
     * @param {string} parentId The release's parent set.
     */
    joinProblem: function(set, parentId) {
        var parent = set.getValue('parent') || '';
        if (this.releaseFrom(set)) return this._refuse(400, 'A release cannot contain a release.');
        if (set.getValue('state') !== 'complete') return this._refuse(409, 'The update set "' + set.getValue('name') + '" is not complete.');
        if (set.getValue('is_default') === '1') return this._refuse(409, 'A default update set cannot be released.');
        return parent && parent !== String(parentId) ? this._refuse(409, this._batchText(parent)) : null;
    },

    _batchText: function(parentId) {
        var other = this.getRelease(parentId);
        return other ? 'It is already in release ' + other.number + '.' : 'It already belongs to another batch.';
    },

    /* ---------- The update set manager ---------- */

    /**
     * @param {string} action create, rename, complete, reopen or move.
     * @param {{sysId?: string, name?: string, description?: string, application?: string, updates?: string[]}} input
     */
    manage: function(action, input) {
        if (!gs.hasRole('admin') || !gs.hasRole(x_iau_app_UpdateSets.POWER_ROLE)) {
            return this._refuse(403, 'Managing update sets needs the admin and ' + x_iau_app_UpdateSets.POWER_ROLE + ' roles.');
        }
        var data = input || {};
        if (['name', 'description', 'application', 'sysId'].some(function(key) { return data[key] && typeof data[key] === 'object'; })) return this._refuse(400, 'The values must be text.');
        var name = String(data.name || '').replace(/\s+/g, ' ').trim().substring(0, 80);
        var set = new GlideRecord('sys_update_set');
        if (action === 'create') {
            if (!name) return this._refuse(400, 'The update set needs a name.');
            var application = String(data.application || 'global');
            if (application !== 'global' && !(/^[0-9a-f]{32}$/.test(application) && new GlideRecord('sys_scope').get(application))) return this._refuse(400, 'Unknown application.');
            set.initialize();
            set.setValue('name', name);
            set.setValue('description', String(data.description || '').substring(0, 4000));
            set.setValue('application', application);
            set.setValue('state', 'in progress');
            var created = set.insert();
            return created ? { ok: true, status: 201, sysId: String(created), name: name } : this._refuse(500, 'The update set could not be created.');
        }
        if (!/^[0-9a-f]{32}$/.test(String(data.sysId || '')) || !set.get(String(data.sysId))) return this._refuse(404, 'There is no such update set.');
        if (this.releaseFrom(set) || this.getRelease(set.getValue('parent'))) {
            return this._refuse(409, 'This update set belongs to a release. Change it on the release.');
        }
        if (action === 'move') return this._moveUpdates(set, data.updates);
        if (set.getValue('is_default') === '1') return this._refuse(409, 'A default update set cannot be changed here.');
        if (action === 'rename') {
            if (!name) return this._refuse(400, 'The update set needs a name.');
            if (set.getValue('state') !== 'in progress') return this._refuse(409, 'Only an update set in progress can be renamed.');
            set.setValue('name', name);
        } else if (action === 'complete') {
            if (set.getValue('state') !== 'in progress') return this._refuse(409, 'The update set is not in progress.');
            set.setValue('state', 'complete');
        } else if (action === 'reopen') {
            if (set.getValue('state') !== 'complete') return this._refuse(409, 'The update set is not complete.');
            // A committed set is the record of what was installed: reopening it would rewrite history.
            if (set.getValue('remote_sys_id')) return this._refuse(409, 'This update set was committed from another instance and cannot be reopened.');
            set.setValue('state', 'in progress');
        } else {
            return this._refuse(400, 'Unknown action.');
        }
        return set.update() ? { ok: true, status: 200, sysId: set.getUniqueValue(), name: set.getValue('name') } : this._refuse(500, 'The update set could not be changed.');
    },

    /**
     * Moves captured updates into an update set in progress of their application. That is the
     * application of the change itself, as ServiceNow requires, not the one of the set it is in:
     * a change can be in a set of another application, and this is how it gets to the right one.
     */
    _moveUpdates: function(target, updateIds) {
        if (target.getValue('state') !== 'in progress') return this._refuse(409, 'The target update set is not in progress.');
        if (!Array.isArray(updateIds) || !updateIds.length || updateIds.length > x_iau_app_UpdateSets.MAX_RECORDS) {
            return this._refuse(400, 'Give 1 to ' + x_iau_app_UpdateSets.MAX_RECORDS + ' updates.');
        }
        var ids = updateIds.filter(function(id) { return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id); });
        var moved = [];
        var movedIds = [];
        var skipped = updateIds.length - ids.length > 0 ? [{ name: '', reason: (updateIds.length - ids.length) + ' not a sys_id' }] : [];
        if (!ids.length) return { ok: true, status: 200, moved: moved, movedIds: movedIds, skipped: skipped };
        var update = new GlideRecord('sys_update_xml');
        update.addQuery('sys_id', 'IN', ids.join(','));
        update.query();
        while (update.next()) {
            var name = update.getValue('name');
            var source = update.update_set;
            if (update.getValue('update_set') === target.getUniqueValue()) skipped.push({ name: name, reason: 'already there' });
            else if (!update.getValue('update_set') || String(source.state) !== 'in progress') skipped.push({ name: name, reason: 'its update set is not in progress' });
            else if ((update.getValue('application') || 'global') !== target.getValue('application')) skipped.push({ name: name, reason: 'another application' });
            else if (this._hasUpdate(target.getUniqueValue(), name)) skipped.push({ name: name, reason: 'the target already has this record' });
            else {
                update.setValue('update_set', target.getUniqueValue());
                if (update.update()) {
                    moved.push(name);
                    movedIds.push(update.getUniqueValue());
                } else {
                    skipped.push({ name: name, reason: 'could not be saved' });
                }
            }
        }
        return { ok: true, status: 200, moved: moved, movedIds: movedIds, skipped: skipped };
    },

    _hasUpdate: function(setId, name) {
        var existing = new GlideRecord('sys_update_xml');
        existing.addQuery('update_set', setId);
        existing.addQuery('name', name);
        existing.setLimit(1);
        existing.query();
        return existing.hasNext();
    },

    /** The update set of the newest customer update of each name, in one query. @returns {Object} by update name */
    _updateSetsOf: function(updateNames) {
        var result = {};
        if (!updateNames.length) return result;
        var update = new GlideRecord('sys_update_xml');
        update.addQuery('name', 'IN', updateNames.join(','));
        update.orderByDesc('sys_updated_on');
        update.query();
        while (update.next()) {
            var name = update.getValue('name');
            if (result[name]) continue; // newest first: the first one is the current one
            result[name] = {
                sysId: update.getValue('update_set'),
                name: update.update_set.getDisplayValue(),
                application: update.update_set.application.getDisplayValue(),
                isDefault: update.update_set.is_default.toString() === 'true' || update.update_set.name.toString() === 'Default'
            };
        }
        return result;
    },

    type: 'x_iau_app_UpdateSets'
};
