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
 * and manage() need admin and x_iau_app.power; the release methods need the release roles and
 * only allow the steps in TRANSITIONS.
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
/** The state of the parent update set in each state of the release. */
x_iau_app_UpdateSets.SET_STATE = { open: 'in progress', frozen: 'in progress', approved: 'complete', deployed: 'complete', cancelled: 'ignore' };
x_iau_app_UpdateSets.STATE_TEXT = { open: 'open, not approved', frozen: 'waiting for approval', approved: 'approved: retrieve and commit this batch as one', deployed: 'deployed', cancelled: 'cancelled' };

x_iau_app_UpdateSets.prototype = {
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
            var valid = release && typeof release.number === 'string' && Object.keys(x_iau_app_UpdateSets.SET_STATE).indexOf(release.state) > -1 && release.added && typeof release.added === 'object';
            return valid ? release : null;
        } catch (e) {
            return null;
        }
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
     * @param {Object} release number, name and the other values of the release.
     */
    createRelease: function(setName, release) {
        if (!gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) return this._refuse(403, 'The ' + x_iau_app_UpdateSets.MANAGER_ROLE + ' role is required.');
        var clean = String(setName || '').replace(/\s+/g, ' ').trim().substring(0, 80);
        if (!clean) return this._refuse(400, 'The update set needs a name.');
        var set = new GlideRecord('sys_update_set');
        set.initialize();
        set.setValue('name', clean);
        set.setValue('application', 'global');
        set.setValue('state', 'in progress');
        var sysId = String(set.insert() || '');
        if (!sysId || !set.get(sysId)) return this._refuse(500, 'The parent update set could not be created.');
        var made = {};
        Object.keys(release).forEach(function(key) { made[key] = release[key]; });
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
        var set = new GlideRecord('sys_update_set');
        if (!release || !set.get(String(release.set))) return this._refuse(404, 'The parent update set is gone.');
        var stored = this.releaseFrom(set);
        if (!stored) return this._refuse(404, 'That update set is not the parent of a release.');
        var roles = x_iau_app_UpdateSets.TRANSITIONS[stored.state + '>' + release.state];
        if (!roles) return this._refuse(409, 'A release cannot go from ' + stored.state + ' to ' + release.state + '.');
        if (!roles.some(function(role) { return gs.hasRole(role); })) return this._refuse(403, 'You need the role ' + roles.join(' or ') + '.');
        if (stored.version !== release.version) return this._refuse(409, 'Somebody else changed the release meanwhile. Reload the page and try again.');
        // Who made it, and its number, never change.
        release.number = stored.number;
        release.createdBy = stored.createdBy;
        var description = this._describe(release);
        if (description.length > x_iau_app_UpdateSets.MAX_DESCRIPTION) return this._refuse(409, 'The release holds more than fits in its update set. Shorten the description or the reason, or group update sets in a batch of their own first.');
        set.setValue('description', description);
        set.setValue('state', x_iau_app_UpdateSets.SET_STATE[release.state]);
        if (setName) set.setValue('name', String(setName).substring(0, 80));
        if (!set.update()) return this._refuse(500, 'The release could not be saved.');
        // Business rules can refuse the change without an error: read it back.
        var saved = this.getRelease(release.set);
        var check = new GlideRecord('sys_update_set');
        check.get(release.set);
        if (!saved || saved.state !== release.state || check.getValue('state') !== x_iau_app_UpdateSets.SET_STATE[release.state]) return this._refuse(500, 'ServiceNow did not keep the change to the parent update set.');
        return { ok: true, status: 200 };
    },

    /**
     * Puts a completed update set under a release's parent, or takes it out.
     * @param {string} setId
     * @param {string} parentId The release's parent set.
     * @param {boolean} member true to add, false to remove.
     */
    setReleaseMember: function(setId, parentId, member) {
        if (!gs.hasRole(x_iau_app_UpdateSets.POWER_ROLE) && !gs.hasRole(x_iau_app_UpdateSets.MANAGER_ROLE)) {
            return this._refuse(403, 'The ' + x_iau_app_UpdateSets.POWER_ROLE + ' role is required.');
        }
        var owner = this.getRelease(parentId);
        if (!owner) return this._refuse(404, 'That update set is not the parent of a release.');
        if (member && owner.state !== 'open') return this._refuse(409, 'The release is not open.');
        if (!member && ['open', 'cancelled'].indexOf(owner.state) < 0) return this._refuse(409, 'The release can no longer change.');
        var set = new GlideRecord('sys_update_set');
        if (!/^[0-9a-f]{32}$/.test(String(setId || '')) || !set.get(String(setId))) return this._refuse(404, 'There is no such update set.');
        var parent = set.getValue('parent') || '';
        if (member) {
            if (this.releaseFrom(set)) return this._refuse(400, 'A release cannot contain a release.');
            if (set.getValue('state') !== 'complete') return this._refuse(409, 'The update set "' + set.getValue('name') + '" is not complete.');
            if (set.getValue('is_default') === '1') return this._refuse(409, 'A default update set cannot be released.');
            if (parent === String(parentId)) return { ok: true, status: 200, changed: false };
            if (parent) return this._refuse(409, this._batchText(parent));
            set.setValue('parent', String(parentId));
        } else {
            if (parent !== String(parentId)) return { ok: true, status: 200, changed: false };
            set.setValue('parent', '');
        }
        if (!set.update()) return this._refuse(500, 'The update set could not be changed.');
        var check = new GlideRecord('sys_update_set');
        var saved = check.get(String(setId)) ? check.getValue('parent') || '' : null;
        if (saved !== (member ? String(parentId) : '')) return this._refuse(500, 'ServiceNow did not keep the change to the update set.');
        return { ok: true, status: 200, changed: true };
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
        var ids = updateIds.map(String).filter(function(id) { return /^[0-9a-f]{32}$/.test(id); });
        var moved = [];
        var skipped = updateIds.length - ids.length > 0 ? [{ name: '', reason: (updateIds.length - ids.length) + ' not a sys_id' }] : [];
        if (!ids.length) return { ok: true, status: 200, moved: moved, skipped: skipped };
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
                } else {
                    skipped.push({ name: name, reason: 'could not be saved' });
                }
            }
        }
        return { ok: true, status: 200, moved: moved, skipped: skipped };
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
