/**
 * IAUReleases (Script Include, scope x_iau_app, not client callable)
 *
 * Releases made of a parent batch update set, kept in the test instance:
 *
 *   open       The release manager created the release, and with it the parent update set.
 *              Power users add update sets that were committed here.
 *   frozen     Submitted for approval: the contents are fixed and fingerprinted (SHA-256).
 *   approved   Somebody who had no part in it approved. The parent set is complete, so
 *              production retrieves the whole batch and commits it as one.
 *   deployed   Marked by the release manager once production has it.
 *   cancelled  The update sets are free again; the parent is ignored.
 *
 * There is no table for releases: the parent update set is the release. Its description holds the
 * state, the people, the fingerprint and who added which update set (one line of JSON), so the
 * approval lasts as long as the update set and travels with it: in production, incoming() compares
 * the fingerprint with what was retrieved. An update set is in a release when its parent is that set.
 *
 * Whoever may edit update sets can also edit that description, as ServiceNow allows it. Approval
 * therefore never trusts the description alone: the contents are read again and compared with the
 * fingerprint, and the fingerprint and the people with the entries in the application log. In
 * production there is no such log: there the comparison says whether the batch still has the
 * fingerprint it carries, not who wrote it. Each method checks the role, the state and the policy,
 * writes the audit entry first, and stops when that entry cannot be written.
 */
var IAUReleases = Class.create();

IAUReleases.ROLE = { USER: 'x_iau_app.user', POWER: 'x_iau_app.power', MANAGER: 'x_iau_app.release_manager', APPROVER: 'x_iau_app.release_approver' };
IAUReleases.HELPER = 'x_iau_app_UpdateSets';
IAUReleases.LIMITS = { updates: 5000, sets: 200, members: 75, chunk: 100, references: 2000, outside: 2000, perFinding: 20, name: 80, text: 300 };
/** Finds the parent sets of releases; the helper reads the line itself. */
IAUReleases.MARKER = '[IAU-RELEASE v1 ';
IAUReleases.ACTIVE = ['open', 'frozen', 'approved'];
/** How the fingerprint is made. 1: names, actions and payloads. 2: also which of several versions of a record is the newest. */
IAUReleases.HASH_FORMAT = 2;
/** The release rules of the global helper this version needs (releaseRules in iau_update_sets.js). */
IAUReleases.HELPER_RULES = 3;
IAUReleases.LEVELS = ['error', 'warning', 'info'];
/** Records that change who may do what: a security reviewer should see them. */
IAUReleases.SECURITY_TABLES = ['sys_security_acl', 'sys_security_acl_role', 'sys_user_role', 'sys_user_role_contains', 'sys_group_has_role', 'sys_user_has_role', 'user_criteria', 'sys_scope_privilege', 'oauth_entity', 'sys_auth_profile_basic', 'sys_properties', 'sys_public', 'sys_ws_definition', 'sys_ws_operation'];
/** Records that belong to one instance and should not travel. */
IAUReleases.INSTANCE_TABLES = ['sys_user', 'sys_user_has_role', 'sys_user_grmember', 'sys_update_set_source', 'sys_email_account', 'ecc_agent', 'ldap_server_config', 'sys_auth_profile_basic', 'basic_auth_credentials', 'oauth_credential', 'discovery_credentials', 'sys_certificate'];

IAUReleases.prototype = {
    initialize: function() {
        this.governance = new IAUGovernance();
    },

    /* ---------- Reading ---------- */

    /** Every release, newest first. */
    list: function() {
        if (!gs.hasRole(IAUReleases.ROLE.USER)) return this._no(403, 'The ' + IAUReleases.ROLE.USER + ' role is required.');
        const helper = this._helper();
        if (!helper) return this._noHelper();
        const rows = this._all(helper).map(this._summary, this);
        return this._ok({ releases: rows, policy: this.governance.getPolicy() });
    },

    /** The releases of this instance, newest first. */
    _all: function(helper) {
        const releases = [];
        const set = new GlideRecord('sys_update_set');
        set.addQuery('description', 'CONTAINS', IAUReleases.MARKER);
        set.addNullQuery('remote_sys_id');
        set.orderByDesc('sys_created_on');
        set.setLimit(IAUReleases.LIMITS.sets);
        set.query();
        while (set.next()) {
            const release = helper.releaseFrom(set);
            if (release) releases.push(release);
        }
        return releases;
    },

    /** One release with its update sets and what the caller may do. */
    get: function(sysId) {
        if (!gs.hasRole(IAUReleases.ROLE.USER)) return this._no(403, 'The ' + IAUReleases.ROLE.USER + ' role is required.');
        const helper = this._helper();
        if (!helper) return this._noHelper();
        const release = helper.getRelease(sysId);
        if (!release) return this._no(404, 'There is no such release.');
        const row = this._summary(release);
        row.items = this._items(release);
        row.may = this._may(release, row.items);
        return this._ok(row);
    },

    _summary: function(release) {
        const row = { sysId: release.set, updateSet: release.set, number: release.number, name: release.name, state: release.state, sets: this._memberIds(release).length };
        ['description', 'targetDate', 'change', 'hash', 'createdBy', 'createdOn', 'submittedBy', 'submittedOn', 'approvedBy', 'approvedOn', 'deployedBy', 'deployedOn', 'note'].forEach(function(name) { row[name] = release[name] || ''; });
        row.editedBy = release.editedBy || [];
        return row;
    },

    /** release.added is { "user name": "sys_id,sys_id" }: short, because a description holds 4000 characters. */
    _memberIds: function(release) {
        return Object.keys(release.added).reduce(function(ids, user) { return ids.concat(release.added[user].split(',').filter(Boolean)); }, []);
    },

    _adderOf: function(release, setId) {
        return Object.keys(release.added).find(function(user) { return release.added[user].split(',').indexOf(setId) > -1; }) || '';
    },

    _setMembers: function(release, setIds, user) {
        const mine = Object.prototype.hasOwnProperty.call(release.added, user) ? release.added[user] : '';
        const ids = mine.split(',').filter(Boolean).concat(setIds);
        release.added[user] = ids.join(',');
    },

    _dropMember: function(release, setId) {
        const user = this._adderOf(release, setId);
        const left = release.added[user].split(',').filter(function(id) { return id !== setId; });
        if (left.length) release.added[user] = left.join(',');
        else delete release.added[user];
    },

    /** The update sets that were added on the page, whether or not they are still in the batch. */
    _items: function(release) {
        const ids = this._memberIds(release);
        const names = {};
        if (ids.length) {
            const set = new GlideRecord('sys_update_set');
            set.addQuery('sys_id', 'IN', ids.join(','));
            set.query();
            while (set.next()) names[set.getUniqueValue()] = set.getValue('name');
        }
        const self = this;
        return ids.map(function(id) { return { updateSet: id, name: names[id] || 'Deleted update set ' + id, addedBy: self._adderOf(release, id) }; });
    },

    _may: function(release, items) {
        const state = release.state;
        const manager = gs.hasRole(IAUReleases.ROLE.MANAGER);
        const approver = gs.hasRole(IAUReleases.ROLE.APPROVER);
        const power = gs.hasRole(IAUReleases.ROLE.POWER);
        const me = gs.getUserName();
        const active = IAUReleases.ACTIVE.indexOf(state) > -1;
        const removable = items.filter(function(i) { return manager || (power && i.addedBy === me); });
        return {
            edit: manager && state === 'open',
            add: state === 'open' && (power || manager),
            remove: state === 'open' ? removable.map(function(i) { return i.updateSet; }) : [],
            check: active && (power || manager || approver),
            submit: manager && state === 'open' && items.length > 0,
            approve: state === 'frozen' && approver,
            approveProblem: state === 'frozen' && approver ? this._dutyProblem(release, this._workedOnQuery(release.set)) || this._impersonationProblem() : '',
            reopen: (state === 'frozen' || state === 'approved') && (manager || approver),
            deploy: manager && state === 'approved',
            cancel: manager && active
        };
    },

    /**
     * Update sets that can join a release: complete, not a default, in no batch and, unless the
     * policy allows local ones, committed here from another instance.
     */
    candidates: function(text) {
        if (!gs.hasRole(IAUReleases.ROLE.POWER) && !gs.hasRole(IAUReleases.ROLE.MANAGER)) return this._no(403, 'The ' + IAUReleases.ROLE.POWER + ' role is required.');
        const helper = this._helper();
        if (!helper) return this._noHelper();
        const local = this.governance.getPolicy().allowLocalSets;
        const set = new GlideRecord('sys_update_set');
        set.addQuery('state', 'complete');
        set.addQuery('is_default', false);
        set.addNullQuery('parent');
        if (!local) set.addNotNullQuery('remote_sys_id');
        const term = String(text || '').trim().substring(0, 80);
        if (term) set.addQuery('name', 'CONTAINS', term);
        set.orderByDesc('sys_updated_on');
        set.setLimit(IAUReleases.LIMITS.sets);
        set.query();
        const sets = [];
        while (set.next()) {
            if (helper.releaseFrom(set)) continue;
            sets.push({
                sysId: set.getUniqueValue(), name: set.getValue('name'), application: set.getDisplayValue('application'), description: (set.getValue('description') || '').substring(0, 200),
                committed: !!set.getValue('remote_sys_id'), by: set.getValue('sys_created_by'), on: set.getValue('install_date') || set.getValue('sys_updated_on')
            });
        }
        return this._ok({ sets: sets, localAllowed: local });
    },

    /* ---------- Changing ---------- */

    create: function(input) {
        const data = this._fields(input);
        if (!gs.hasRole(IAUReleases.ROLE.MANAGER)) return this._no(403, 'Only a release manager can create a release (role ' + IAUReleases.ROLE.MANAGER + ').');
        if (data.problem) return this._no(400, data.problem);
        const helper = this._helper();
        if (!helper) return this._noHelper();
        const now = this._now();
        const release = Object.assign({ number: this._newNumber(now), createdBy: gs.getUserName(), createdOn: now, set: String(gs.generateGUID()) }, data);
        delete release.problem;
        if (!this._audit('release.create', release, { targetDate: data.targetDate, change: data.change })) return this._noAudit();
        const entry = this.governance.lastEntry;
        const made = helper.createRelease(this._setName(release), release);
        return made.ok ? this.get(made.sysId) : this._failed('release.create', release, made, entry);
    },

    /** The day and four random characters: unique without a counter, which would need a table. */
    _newNumber: function(now) {
        return 'REL' + now.substring(0, 10).replace(/-/g, '') + '-' + String(gs.generateGUID()).substring(0, 4).toUpperCase();
    },

    _now: function() {
        return String(new GlideDateTime().getValue());
    },

    update: function(sysId, input) {
        const at = this._open(sysId, [IAUReleases.ROLE.MANAGER], ['open']);
        if (at.problem) return at.problem;
        const data = this._fields(input);
        if (data.problem) return this._no(400, data.problem);
        delete data.problem;
        return this._change('release.update', at, data, { name: data.name, targetDate: data.targetDate, change: data.change }, true);
    },

    /** Adds committed update sets. Each one succeeds or fails on its own. */
    addSets: function(sysId, setIds) {
        const at = this._open(sysId, [IAUReleases.ROLE.POWER, IAUReleases.ROLE.MANAGER], ['open']);
        if (at.problem) return at.problem;
        const release = at.release;
        const ids = (Array.isArray(setIds) ? setIds : []).filter(function(id, i, all) { return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) && all.indexOf(id) === i; });
        if (!ids.length || ids.length > IAUReleases.LIMITS.members) return this._no(400, 'Choose 1 to ' + IAUReleases.LIMITS.members + ' update sets.');
        const members = this._memberIds(release);
        if (members.length + ids.length > IAUReleases.LIMITS.members) return this._no(400, 'A release holds at most ' + IAUReleases.LIMITS.members + ' update sets. Group some in a batch of their own first.');
        const local = this.governance.getPolicy().allowLocalSets;
        const added = [];
        const skipped = [];
        for (let i = 0; i < ids.length; i++) {
            const set = new GlideRecord('sys_update_set');
            if (!set.get(ids[i])) {
                skipped.push({ name: ids[i], reason: 'There is no such update set.' });
                continue;
            }
            const name = set.getValue('name');
            if (members.indexOf(ids[i]) > -1) {
                skipped.push({ name: name, reason: 'It is already in this release.' });
                continue;
            }
            if (!local && !set.getValue('remote_sys_id')) {
                skipped.push({ name: name, reason: 'It was not committed from another instance.' });
                continue;
            }
            // Before the audit entry: one for a set that cannot join would count as a part in the release.
            const unfit = at.helper.joinProblem(set, release.set);
            if (unfit) {
                skipped.push({ name: name, reason: unfit.message });
                continue;
            }
            if (!this._audit('release.add_set', release, { updateSet: ids[i], name: name })) {
                return this._undone(this._noAudit(), at, added);
            }
            const entry = this.governance.lastEntry;
            const moved = at.helper.setReleaseMember(ids[i], release.set, true);
            if (!moved.ok) {
                this._audit('release.add_set', release, { updateSet: ids[i], reason: moved.message }, 'failed', entry);
                skipped.push({ name: name, reason: moved.message });
                continue;
            }
            added.push({ sysId: ids[i], name: name, entry: entry });
        }
        if (added.length) {
            this._setMembers(release, added.map(function(s) { return s.sysId; }), gs.getUserName());
            const saved = at.helper.saveRelease(release);
            if (!saved.ok) {
                return this._undone(this._no(saved.status || 500, saved.message), at, added);
            }
        }
        const outcome = this.get(sysId);
        outcome.result.added = added.map(function(s) { return s.name; });
        outcome.result.skipped = skipped;
        return outcome;
    },

    /** Undoes an addition that could not be finished, and says so when an update set stays behind. */
    _undone: function(outcome, at, sets) {
        // One entry for each: every addition has its own entry that says it was done.
        sets.forEach(function(s) { this._audit('release.add_set', at.release, { updateSet: s.sysId, reason: outcome.message }, 'failed', s.entry); }, this);
        const stuck = sets.filter(function(s) { return !at.helper.setReleaseMember(s.sysId, at.release.set, false).ok; }).map(function(s) { return s.name; });
        if (stuck.length) {
            this._audit('release.add_set', at.release, { stillInBatch: stuck }, 'partial');
            outcome.message += ' These update sets are still in the batch and need a look by hand: ' + stuck.join(', ') + '.';
        }
        return outcome;
    },

    removeSet: function(sysId, setId, reason) {
        const at = this._open(sysId, [IAUReleases.ROLE.POWER, IAUReleases.ROLE.MANAGER], ['open']);
        const problem = at.problem || this._needReason(reason, false);
        if (problem) return problem;
        const release = at.release;
        const id = this._text(setId);
        const item = this._items(release).find(function(i) { return i.updateSet === id; });
        if (!item) return this._no(404, 'That update set is not in this release.');
        if (!gs.hasRole(IAUReleases.ROLE.MANAGER) && item.addedBy !== gs.getUserName()) return this._no(403, 'Only the person who added it, or a release manager, can remove it.');
        if (!this._audit('release.remove_set', release, { updateSet: id, name: item.name, reason: this._text(reason) })) return this._noAudit();
        const entry = this.governance.lastEntry;
        const moved = at.helper.setReleaseMember(id, release.set, false);
        // A set that was deleted meanwhile can still leave the release.
        if (!moved.ok && moved.status !== 404) return this._failed('release.remove_set', release, moved, entry);
        this._dropMember(release, id);
        const saved = at.helper.saveRelease(release);
        return saved.ok ? this.get(sysId) : this._failed('release.remove_set', release, saved, entry);
    },

    /** One release with the result of its check. */
    check: function(sysId) {
        const at = this._open(sysId, [IAUReleases.ROLE.POWER, IAUReleases.ROLE.MANAGER, IAUReleases.ROLE.APPROVER], IAUReleases.ACTIVE);
        if (at.problem) return at.problem;
        const result = this._checkRelease(at.release, this._contents(at.release.set));
        if (result.problem) return this._no(409, result.problem);
        const outcome = this.get(sysId);
        outcome.result.check = result.check;
        return outcome;
    },

    _checkRelease: function(release, contents) {
        if (contents.problem) return { problem: contents.problem };
        const listed = this._items(release);
        const findings = this._findings(contents, release.set);
        // The batch is an ordinary parent link that anyone with access to update sets can change.
        const inBatch = contents.sets.filter(function(s) { return s.direct; }).map(function(s) { return s.sysId; });
        const inList = listed.map(function(i) { return i.updateSet; });
        const extra = contents.sets.filter(function(s) { return s.direct && inList.indexOf(s.sysId) < 0; }).map(function(s) { return s.name; });
        const missing = listed.filter(function(i) { return inBatch.indexOf(i.updateSet) < 0; }).map(function(i) { return i.name; });
        if (extra.length) findings.unshift(this._finding('error', 'outside', 'Update sets were put in the batch outside this page', 'Take them out of the parent update set, or add them here.', extra));
        if (missing.length) findings.unshift(this._finding('error', 'missing', 'Update sets of this release are no longer in the batch', 'Remove them here and add them again.', missing));
        const inParent = contents.updates.filter(function(u) { return u.set === release.set; }).map(function(u) { return u.label; });
        if (inParent.length) findings.unshift(this._finding('error', 'in_parent', 'Changes captured in the parent update set itself', 'Somebody had it as their current update set. Move the changes to an update set of their own.', inParent));
        if (!this.governance.getPolicy().allowLocalSets) {
            const local = contents.sets.filter(function(s) { return !s.committed; }).map(function(s) { return s.name; });
            if (local.length) findings.unshift(this._finding('error', 'local', 'Update sets that were made on this instance, not committed from another one', 'The policy does not allow them, also not inside another batch. Take them out.', local));
        }
        const reused = this._sameChange(release);
        if (reused.length) findings.push(this._finding('warning', 'change_reused', 'The change request is also on another active release', 'Make sure that its approval covers both.', reused));
        return {
            check: {
                on: this._now(), by: gs.getUserName(), hash: contents.hash, sets: contents.sets.length, updates: contents.updates.length,
                counts: this._countLevels(findings), findings: findings
            }
        };
    },

    /** Submits for approval: the contents are fixed and fingerprinted. Errors block. */
    submit: function(sysId, reason) {
        const at = this._open(sysId, [IAUReleases.ROLE.MANAGER], ['open']);
        if (at.problem) return at.problem;
        const other = this._impersonationProblem();
        if (other) return this._refused('release.submit', at.release, 403, other);
        const change = this._changeProblem(at.release);
        if (change) return this._no(409, change);
        const result = this._checkRelease(at.release, this._contents(at.release.set));
        if (result.problem) return this._no(409, result.problem);
        const errors = result.check.counts.error;
        if (errors) return this._no(409, 'The release check found ' + errors + ' error' + (errors === 1 ? '' : 's') + '. Run the check to see them, fix them or take the update set out, then submit again.');
        if (!result.check.updates) return this._no(409, 'The release has no changes in it.');
        const contents = { hash: result.check.hash, hashFormat: IAUReleases.HASH_FORMAT, setCount: result.check.sets, updateCount: result.check.updates };
        return this._change('release.submit', at, Object.assign({ state: 'frozen', submittedBy: gs.getUserName(), submittedOn: this._now(), note: this._text(reason) }, contents),
            Object.assign({ warnings: result.check.counts.warning, reason: this._text(reason) }, contents));
    },

    /** Approves the exact contents that were submitted, and completes the parent set. */
    approve: function(sysId, reason) {
        if (!gs.hasRole(IAUReleases.ROLE.APPROVER)) {
            const id = /^[0-9a-f]{32}$/.test(String(sysId || '')) ? String(sysId) : '';
            return this._refused('release.approve', { set: id, number: '', name: '' }, 403, 'You need the role ' + IAUReleases.ROLE.APPROVER + '.');
        }
        const at = this._open(sysId, [IAUReleases.ROLE.APPROVER], ['frozen']);
        const problem = at.problem || this._needReason(reason, false);
        if (problem) return problem;
        const release = at.release;
        const contents = this._contents(release.set);
        if (contents.problem) return this._refused('release.approve', release, 409, contents.problem);
        const duty = this._impersonationProblem() || this._dutyProblem(release, this._workedOn(contents));
        if (duty) return this._refused('release.approve', release, 403, duty);
        const trail = this._trailProblem(release);
        if (trail) return this._refused('release.approve', release, trail.status, trail.message);
        const change = this._changeProblem(release);
        if (change) return this._refused('release.approve', release, 409, change);
        const result = this._checkRelease(release, contents);
        if (result.check.hash !== release.hash) {
            this._audit('release.approve', release, { expected: release.hash, found: result.check.hash }, 'refused');
            return this._no(409, 'The contents changed after the release was submitted. Reopen it and submit it again.');
        }
        if (result.check.counts.error) return this._refused('release.approve', release, 409, 'The release check now finds errors. Reopen the release to fix them.');
        return this._change('release.approve', at, { state: 'approved', approvedBy: gs.getUserName(), approvedOn: this._now(), note: this._text(reason) },
            { hash: result.check.hash, hashFormat: IAUReleases.HASH_FORMAT, sets: result.check.sets, updates: result.check.updates, reason: this._text(reason) });
    },

    /** Back to open: a rejection by the approver, or a change of mind of the manager. */
    reopen: function(sysId, reason) {
        const at = this._open(sysId, [IAUReleases.ROLE.MANAGER, IAUReleases.ROLE.APPROVER], ['frozen', 'approved']);
        const problem = at.problem || this._needReason(reason, true);
        if (problem) return problem;
        return this._change('release.reopen', at, { state: 'open', hash: '', hashFormat: '', setCount: '', updateCount: '', submittedBy: '', submittedOn: '', approvedBy: '', approvedOn: '', note: this._text(reason) },
            { from: at.release.state, reason: this._text(reason) });
    },

    /** Production has it. Nothing can change afterwards, so what is marked must still be what was approved. */
    deploy: function(sysId, reason) {
        const at = this._open(sysId, [IAUReleases.ROLE.MANAGER], ['approved']);
        const problem = at.problem || this._needReason(reason, false);
        if (problem) return problem;
        const approval = this._approvalInLog(at.release);
        if (approval.problem) return this._refused('release.deploy', at.release, 409, approval.problem);
        const contents = this._contents(at.release.set);
        if (contents.problem) return this._no(409, contents.problem);
        const found = this._hashOf(contents, approval.hashFormat || at.release.hashFormat);
        if (found !== at.release.hash) {
            this._audit('release.deploy', at.release, { expected: at.release.hash, found: found }, 'refused');
            return this._no(409, 'The contents changed after the release was approved. Compare them with what production has, then reopen the release and submit it again.');
        }
        const outcome = this._change('release.deploy', at, { state: 'deployed', deployedBy: gs.getUserName(), deployedOn: this._now(), note: this._text(reason) }, { hash: at.release.hash, approvalInLog: !approval.gone, reason: this._text(reason) });
        if (approval.gone && outcome.status === 200) outcome.result.warning = 'Marked as deployed. The application log no longer holds the approval (ServiceNow removes old entries), so it was only compared with what the update set says.';
        return outcome;
    },

    /**
     * Whether the last thing the log knows about the release is its approval, with this fingerprint.
     * Entries leave the log oldest first: as long as there is any, the newest one decides.
     * @returns {{problem?: string, gone?: boolean, hashFormat?: number}}
     */
    _approvalInLog: function(release) {
        const trail = this.governance.releaseTrail(release.set);
        if (!trail) return { problem: 'The application log has too many entries about this release to check them, or one that cannot be read. Cancel the release and create a new one.' };
        if (!trail.length) return { gone: true };
        if (trail[0].action !== 'release.approve') return { problem: 'According to the application log this release was not approved after its last change. Reopen it and submit it again.' };
        if (this._detail(trail[0], 'hash') !== release.hash) return { problem: 'The fingerprint in the update set is not the one that was approved, according to the application log. Reopen the release and submit it again.' };
        // Version 1.0.0 did not write a format.
        return { hashFormat: this._detail(trail[0], 'hashFormat') || 1 };
    },

    /** Frees the update sets and ignores the parent. The list of what was in it stays. */
    cancel: function(sysId, reason) {
        const at = this._open(sysId, [IAUReleases.ROLE.MANAGER], IAUReleases.ACTIVE);
        const problem = at.problem || this._needReason(reason, true);
        if (problem) return problem;
        const release = at.release;
        const before = release.state;
        // First the state: the helper frees update sets only from a release that is open or cancelled.
        const outcome = this._change('release.cancel', at, { state: 'cancelled', note: this._text(reason) }, { from: before, reason: this._text(reason) });
        if (outcome.status !== 200) return outcome;
        const stuck = this._items(release).filter(function(item) {
            const freed = at.helper.setReleaseMember(item.updateSet, release.set, false);
            return !freed.ok && freed.status !== 404;
        }).map(function(item) { return item.name; });
        if (stuck.length) {
            this._audit('release.cancel', release, { from: before, stillInBatch: stuck }, 'partial');
            outcome.result.warning = 'The release is cancelled, but these are still in its batch and need a look by hand: ' + stuck.join(', ') + '.';
        }
        return outcome;
    },

    /** The release and the helper for an action, or the reason why it is not possible now. */
    _open: function(sysId, roles, states) {
        if (!roles.some(function(role) { return gs.hasRole(role); })) return { problem: this._no(403, 'You need the role ' + roles.join(' or ') + '.') };
        const helper = this._helper();
        if (!helper) return { problem: this._noHelper() };
        const release = helper.getRelease(sysId);
        if (!release) return { problem: this._no(404, 'There is no such release.') };
        if (states.indexOf(release.state) < 0) return { problem: this._no(409, 'The release is ' + release.state + ', so this is not possible now.') };
        return { release: release, helper: helper };
    },

    /** Audits a change of a release, saves it, and returns the release. */
    _change: function(action, at, values, details, rename) {
        if (!this._audit(action, at.release, details)) return this._noAudit();
        Object.assign(at.release, values);
        const entry = this.governance.lastEntry;
        const saved = at.helper.saveRelease(at.release, rename ? this._setName(at.release) : '');
        return saved.ok ? this.get(at.release.set) : this._failed(action, at.release, saved, entry);
    },

    /* ---------- Production: what arrived ---------- */

    /**
     * Release batches retrieved from test: the list, or one of them compared with the fingerprint it
     * carries. The comparison reads every payload of the batch, so it is one batch per request.
     * It finds changes, losses and additions after the approval. It does not prove who approved:
     * whoever may edit the update set on the source instance can write another fingerprint and
     * name there.
     * @param {string} [batchId] The batch to compare; without it, the list.
     */
    incoming: function(batchId) {
        if (!gs.hasRole(IAUReleases.ROLE.MANAGER) && !gs.hasRole(IAUReleases.ROLE.APPROVER)) return this._no(403, 'A release manager or approver role is required.');
        if (batchId && !/^[0-9a-f]{32}$/.test(String(batchId))) return this._no(400, 'A sys_id has 32 hexadecimal characters.');
        const helper = this._helper();
        if (!helper) return this._noHelper();
        const batch = new GlideRecord('sys_remote_update_set');
        batch.addQuery('description', 'CONTAINS', IAUReleases.MARKER);
        if (batchId) batch.addQuery('sys_id', String(batchId));
        batch.orderByDesc('sys_created_on');
        batch.setLimit(batchId ? 1 : 20);
        batch.query();
        const proves = 'A match means that the batch has the contents of the fingerprint in its own description. Compare the number, the approver and the fingerprint with the release on the source instance to know that this is the approved one.';
        if (batchId) return batch.next() ? this._ok({ batch: this._compared(this._batchRow(batch, helper)), proves: proves }) : this._no(404, 'There is no such retrieved release batch.');
        const batches = [];
        while (batch.next()) {
            const row = this._batchRow(batch, helper);
            delete row.format;
            batches.push(row);
        }
        return this._ok({ batches: batches, proves: proves });
    },

    /** What the description of a retrieved batch says. Nothing is compared yet, so there is no "matches". */
    _batchRow: function(batch, helper) {
        const release = helper.parseRelease(batch.getValue('description'));
        const said = release || {};
        return {
            sysId: batch.getUniqueValue(), name: batch.getValue('name'), state: batch.getValue('state'), stateLabel: batch.getDisplayValue('state'), retrievedOn: batch.getValue('sys_created_on'),
            number: said.number || '', approvedBy: said.approvedBy || '', approvedOn: said.approvedOn || '',
            expectedSets: said.setCount, expectedUpdates: said.updateCount, expectedHash: said.hash || '', format: said.hashFormat || 1,
            problem: !release ? 'The release line in the description is damaged.' : ['approved', 'deployed'].indexOf(release.state) < 0 ? 'The release is not approved.'
                : (release.hashFormat || 1) > IAUReleases.HASH_FORMAT ? 'The fingerprint is from a newer version of this app. Update the app here first.' : ''
        };
    },

    _compared: function(row) {
        const contents = row.problem ? { problem: row.problem } : this._contents(row.sysId, true);
        row.problem = contents.problem || '';
        if (!contents.problem) {
            row.sets = contents.sets.length;
            row.updates = contents.updates.length;
            row.hash = this._hashOf(contents, row.format);
        }
        row.matches = !row.problem && row.hash === row.expectedHash;
        delete row.format;
        return row;
    },

    /* ---------- Contents and fingerprint ---------- */

    /**
     * Every update set under a parent (at any depth) and every update in them.
     * @param {string} parentId
     * @param {boolean} [retrieved] true for a batch retrieved from another instance.
     */
    _contents: function(parentId, retrieved) {
        const sets = this._setsUnder(parentId, retrieved);
        // The parent itself may hold updates too: they would travel with the batch.
        return sets.problem ? sets : this._withUpdates(sets, [String(parentId)].concat(sets.map(function(s) { return s.sysId; })), retrieved ? 'remote_update_set' : 'update_set');
    },

    _setsUnder: function(parentId, retrieved) {
        const sets = [];
        const seen = {};
        let level = [String(parentId || '')];
        seen[level[0]] = true;
        while (level.length && level[0]) {
            const next = [];
            const set = new GlideRecord(retrieved ? 'sys_remote_update_set' : 'sys_update_set');
            set.addQuery('parent', 'IN', level.join(','));
            set.orderBy('name');
            set.query();
            while (set.next()) {
                const id = set.getUniqueValue();
                if (seen[id]) continue;
                seen[id] = true;
                next.push(id);
                sets.push({ sysId: id, name: set.getValue('name'), application: set.getValue('application') || '', state: set.getValue('state'), createdBy: set.getValue('sys_created_by') || '', updatedBy: set.getValue('sys_updated_by') || '', parentId: set.getValue('parent') || '', direct: set.getValue('parent') === String(parentId), committed: !!set.getValue('remote_sys_id') });
                if (sets.length > IAUReleases.LIMITS.sets) return { problem: 'The batch has more than ' + IAUReleases.LIMITS.sets + ' update sets. Split the release.' };
            }
            level = next;
        }
        return sets;
    },

    _withUpdates: function(sets, ids, link) {
        const updates = [];
        const update = new GlideRecord('sys_update_xml');
        update.addQuery(link, 'IN', ids.join(','));
        update.setLimit(IAUReleases.LIMITS.updates + 1);
        update.query();
        while (update.next()) {
            if (updates.length >= IAUReleases.LIMITS.updates) return { problem: 'The batch has more than ' + IAUReleases.LIMITS.updates + ' changes. Split the release.' };
            const payload = update.getValue('payload') || '';
            const row = {
                sysId: update.getUniqueValue(), set: update.getValue(link), name: update.getValue('name') || '', action: update.getValue('action') || '', type: update.getValue('type') || '',
                target: update.getValue('target_name') || '', application: update.getValue('application') || '', recorded: update.getValue('sys_recorded_at') || '',
                // One row per record and update set: a second person's edit only shows in sys_updated_by.
                people: [update.getValue('sys_created_by') || '', update.getValue('sys_updated_by') || ''].concat(this._editorsIn(payload)),
                facts: this._readPayload(payload), sha: String(new GlideDigest().getSHA256Hex(payload)).toLowerCase()
            };
            row.label = (row.type ? row.type + ': ' : '') + (row.target || row.name);
            updates.push(row);
        }
        const contents = { sets: sets, updates: updates };
        contents.hash = this._hashOf(contents, IAUReleases.HASH_FORMAT);
        return contents;
    },

    /** Who last changed the records in a payload, on the instance where that was done. */
    _editorsIn: function(payload) {
        const self = this;
        return (payload.match(/<sys_updated_by>[^<]*<\/sys_updated_by>/g) || []).map(function(tag) { return self._unescape(tag.replace(/<[^>]*>/g, '')); });
    },

    _unescape: function(text) {
        return text.replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    },

    /**
     * The fingerprint of the contents. Releases from before format 2 have no hashFormat and are
     * still compared the old way. The times themselves are not in it, only the order they give.
     */
    _hashOf: function(contents, format) {
        const later = this._isLater;
        const byName = Object.create(null);
        contents.updates.forEach(function(u) { (byName[u.name] = byName[u.name] || []).push(u); });
        const lines = contents.updates.map(function(u) {
            const line = u.name + '|' + u.action + '|' + u.sha;
            const versions = byName[u.name];
            if (format !== 2 || versions.length < 2) return line;
            return line + '|' + versions.filter(function(other) { return later(u.recorded, other.recorded); }).length;
        });
        return String(new GlideDigest().getSHA256Hex(lines.sort().join('\n'))).toLowerCase();
    },

    /** sys_recorded_at is a counter written in hexadecimal: longer is larger. */
    _isLater: function(a, b) {
        const x = String(a || '').toLowerCase();
        const y = String(b || '').toLowerCase();
        return x.length !== y.length ? x.length > y.length : x > y;
    },

    /**
     * What the check needs from one update's XML. Only facts are kept, never the matched text of a
     * possible secret.
     * @param {string} payload
     */
    _readPayload: function(payload) {
        const text = String(payload || '');
        const table = (text.match(/<record_update[^>]*\btable="([a-z0-9_]+)"/i) || text.match(/<([a-z0-9_]+) action="/i) || [])[1] || '';
        const references = [];
        const pattern = />([0-9a-f]{32})<\//g;
        let match = pattern.exec(text);
        while (match) {
            if (references.indexOf(match[1]) < 0 && references.length < 200) references.push(match[1]);
            match = pattern.exec(text);
        }
        const own = (text.match(/<sys_id>([0-9a-f]{32})<\/sys_id>/) || [])[1] || '';
        // Quotes are escaped in the XML of some fields.
        const plain = this._unescape(text);
        return {
            table: table,
            own: own,
            references: references.filter(function(id) { return id !== own; }),
            instanceUrl: /https?:\/\/[a-z0-9-]+\.service-now(?:gov)?\.com/i.test(plain),
            secret: /\b(?:password|passwd|secret|api[_-]?key|client[_-]?secret|access[_-]?token)\b["']?\s*[:=]\s*(["'])(?!\s*\1)[^"'\s]{8,}\1/i.test(plain) || /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(plain)
        };
    },

    /* ---------- The release check ---------- */

    /** The check for one update set, open or complete (command us.check and the manager). */
    checkUpdateSet: function(setId) {
        if (!gs.hasRole(IAUReleases.ROLE.POWER) && !gs.hasRole(IAUReleases.ROLE.MANAGER)) return this._no(403, 'The ' + IAUReleases.ROLE.POWER + ' role is required.');
        // The caller chooses the update set, so ServiceNow's access rules decide whether they may see it.
        const set = new GlideRecordSecure('sys_update_set');
        if (!/^[0-9a-f]{32}$/.test(String(setId || '')) || !set.get(String(setId))) return this._no(404, 'There is no such update set, or you may not read it.');
        const contents = this._contents(set.getUniqueValue());
        if (contents.problem) return this._no(409, contents.problem);
        contents.sets.unshift({ sysId: set.getUniqueValue(), name: set.getValue('name'), application: set.getValue('application') || '', state: set.getValue('state'), createdBy: set.getValue('sys_created_by') || '', direct: true, top: true });
        const findings = this._findings(contents, '');
        return this._ok({ sysId: set.getUniqueValue(), name: set.getValue('name'), state: set.getValue('state'), sets: contents.sets.length, updates: contents.updates.length, counts: this._countLevels(findings), findings: findings });
    },

    _finding: function(level, rule, title, fix, records) {
        const unique = Array.from(new Set(records.filter(Boolean)));
        return { level: level, rule: rule, title: title, fix: fix, count: unique.length, records: unique.slice(0, IAUReleases.LIMITS.perFinding) };
    },

    _countLevels: function(findings) {
        const counts = { error: 0, warning: 0, info: 0 };
        findings.forEach(function(f) { counts[f.level]++; });
        return counts;
    },

    _findings: function(contents, releaseId) {
        const self = this;
        const findings = [];
        const updates = contents.updates;
        const setById = {};
        contents.sets.forEach(function(s) { setById[s.sysId] = s; });
        const label = function(u) { return u.label; };
        // The parent of a release belongs to it as much as the sets under it.
        const own = contents.sets.map(function(s) { return s.sysId; }).concat(releaseId || []);
        const add = function(level, rule, title, fix, rows) {
            if (rows.length) findings.push(self._finding(level, rule, title, fix, rows.map(function(r) { return typeof r === 'string' ? r : label(r); })));
        };
        const inTables = function(list) { return updates.filter(function(u) { return u.action !== 'DELETE' && list.indexOf(u.facts.table) > -1; }); };

        // Of the same record in several sets, the newest wins; the others are superseded.
        const byName = Object.create(null);
        updates.forEach(function(u) { (byName[u.name] = byName[u.name] || []).push(u); });
        const names = Object.keys(byName);

        add('error', 'open_set', 'Update sets that are not complete', 'Complete them first: ServiceNow does not send an update set that is still in progress.', contents.sets.filter(function(s) { return !s.top && s.state !== 'complete'; }).map(function(s) { return s.name; }));
        add('error', 'scope_mix', 'Changes of another application than their update set', 'Move them to an update set of their own application. ServiceNow can refuse them when the set is committed.', updates.filter(function(u) {
            const set = setById[u.set];
            return set && u.application && set.application && u.application !== set.application;
        }));
        add('warning', 'secret', 'What looks like a password, key or token written in a script or field', 'If it is one, use a credential record or a password property instead, and change it: anyone who can read this update set can read it.', updates.filter(function(u) { return u.facts.secret; }));
        add('error', 'delete_schema', 'Tables or fields that are deleted, with their data', 'Check that production no longer needs the data. Take the change out if you are not sure.', updates.filter(function(u) { return u.action === 'DELETE' && /^(sys_db_object|sys_dictionary)_/.test(u.name); }));
        add('warning', 'delete', 'Records that are deleted', 'Make sure that nothing in production uses them.', updates.filter(function(u) { return u.action === 'DELETE' && !/^(sys_db_object|sys_dictionary)_/.test(u.name); }));
        add('warning', 'instance_data', 'Records that belong to one instance, such as users, credentials or connections', 'Usually these are set up in each instance, not moved.', inTables(IAUReleases.INSTANCE_TABLES));
        add('warning', 'instance_url', 'The address of an instance written in a script or field', 'Use gs.getProperty(\'glide.servlet.uri\') or a property, so that production does not call test.', updates.filter(function(u) { return u.facts.instanceUrl; }));

        const outside = this._outsideUpdates(names, own);
        add('warning', 'collision', 'Records that are also being changed in another open update set', 'Agree who goes first: the later commit overwrites the earlier one.', outside.open);
        add('warning', 'newer', 'Records with a newer change that is not in here', 'Add the update set with the newer change, or production gets an older version than this instance has.', this._newerOutside(byName, outside));
        if (releaseId) add('warning', 'other_release', 'Records that are also in another active release', 'Check the order of the releases.', this._otherReleases(names, releaseId));
        const dependencies = this._openDependencies(updates, own);
        add('warning', 'dependency', 'Records this uses that are only in an open update set', 'Add that update set too, or production will miss them.', dependencies.open);
        if (outside.cut || dependencies.cut) add('info', 'not_all_compared', 'These records have too many changes on this instance to look at all of them', 'Collisions and dependencies may be missing above. Check a smaller update set for a full answer.', ['More than ' + IAUReleases.LIMITS.outside + ' changes']);

        add('info', 'security', 'Changes to access: roles, ACLs, properties, REST resources', 'Have a security reviewer look at them.', inTables(IAUReleases.SECURITY_TABLES));
        add('info', 'same_record', 'The same record in more than one update set', 'Production ends with the newest version. Nothing to do if that is what you want.', names.filter(function(n) { return byName[n].length > 1; }).map(function(n) { return label(byName[n][0]); }));
        add('info', 'empty', 'Update sets without changes', 'Take them out, unless they are only there as a parent.', contents.sets.filter(function(s) { return !s.top && !updates.some(function(u) { return u.set === s.sysId; }) && !contents.sets.some(function(c) { return c !== s && c.parentId === s.sysId; }); }).map(function(s) { return s.name; }));
        return findings;
    },

    /** Runs a query in parts, so that the list of values never makes it too long. */
    _inChunks: function(values, run) {
        for (let i = 0; i < values.length; i += IAUReleases.LIMITS.chunk) run(values.slice(i, i + IAUReleases.LIMITS.chunk));
    },

    /** Updates of the same records in update sets that are not part of this. */
    _outsideUpdates: function(names, ownSets) {
        const own = new Set(ownSets);
        const open = [];
        const newest = Object.create(null);
        let cut = false;
        this._inChunks(names, function(part) {
            const update = new GlideRecord('sys_update_xml');
            update.addQuery('name', 'IN', part.join(','));
            update.addNotNullQuery('update_set');
            update.addQuery('update_set.state', '!=', 'ignore');
            update.orderByDesc('sys_recorded_at');
            update.setLimit(IAUReleases.LIMITS.outside);
            update.query();
            let read = 0;
            while (update.next()) {
                read++;
                if (own.has(update.getValue('update_set'))) continue;
                const name = update.getValue('name');
                const set = update.update_set;
                const isOpen = String(set.state) === 'in progress';
                const text = (update.getValue('type') ? update.getValue('type') + ': ' : '') + (update.getValue('target_name') || name) + ' (' + set.getDisplayValue() + ', ' + update.getValue('sys_created_by') + ')';
                if (isOpen && String(set.is_default) !== 'true') open.push(text);
                if (!newest[name]) newest[name] = { recorded: update.getValue('sys_recorded_at') || '', updated: update.getValue('sys_updated_on') || '', text: text };
            }
            if (read >= IAUReleases.LIMITS.outside) cut = true;
        });
        return { open: open, newest: newest, cut: cut };
    },

    _newerOutside: function(byName, outside) {
        const later = this._isLater;
        return Object.keys(byName).filter(function(name) {
            const other = outside.newest[name];
            return other && other.recorded && byName[name].every(function(u) { return u.recorded && later(other.recorded, u.recorded); });
        }).map(function(name) { return outside.newest[name].text; });
    },

    _otherReleases: function(names, releaseId) {
        const found = [];
        const helper = this._helper();
        const releaseOfSet = {};
        this._all(helper).filter(function(r) { return r.set !== releaseId && IAUReleases.ACTIVE.indexOf(r.state) > -1; }).forEach(function(r) {
            this._memberIds(r).forEach(function(id) { releaseOfSet[id] = r.number; });
        }, this);
        const ids = Object.keys(releaseOfSet);
        if (!ids.length) return found;
        const self = this;
        this._inChunks(names, function(part) {
            self._inChunks(ids, function(sets) {
                const update = new GlideRecord('sys_update_xml');
                update.addQuery('update_set', 'IN', sets.join(','));
                update.addQuery('name', 'IN', part.join(','));
                update.setLimit(IAUReleases.LIMITS.chunk);
                update.query();
                while (update.next()) found.push((update.getValue('target_name') || update.getValue('name')) + ' (' + releaseOfSet[update.getValue('update_set')] + ')');
            });
        });
        return found;
    },

    /**
     * Records that these updates point to, that were made here and whose only capture is in an
     * update set still in progress. Records that came with ServiceNow, or were released before,
     * have no such update and are not reported.
     */
    _openDependencies: function(updates, ownSets) {
        const own = new Set(ownSets);
        let cut = false;
        const inside = {};
        updates.forEach(function(u) { if (u.facts.own) inside[u.facts.own] = true; });
        const wanted = new Set();
        updates.forEach(function(u) {
            if (u.action === 'DELETE') return;
            u.facts.references.forEach(function(id) { if (!inside[id] && wanted.size < IAUReleases.LIMITS.references) wanted.add(id); });
        });
        const byUpdateName = {};
        this._inChunks(Array.from(wanted), function(part) {
            const file = new GlideRecord('sys_metadata');
            file.addQuery('sys_id', 'IN', part.join(','));
            file.query();
            while (file.next()) {
                if (file.getValue('sys_update_name')) byUpdateName[file.getValue('sys_update_name')] = file.getValue('sys_name') || file.getValue('sys_update_name');
            }
        });
        const open = {};
        const settled = {};
        this._inChunks(Object.keys(byUpdateName), function(part) {
            const update = new GlideRecord('sys_update_xml');
            update.addQuery('name', 'IN', part.join(','));
            update.addNotNullQuery('update_set');
            update.orderByDesc('sys_recorded_at');
            update.setLimit(IAUReleases.LIMITS.outside);
            update.query();
            let read = 0;
            while (update.next()) {
                read++;
                const name = update.getValue('name');
                const state = String(update.update_set.state);
                if (own.has(update.getValue('update_set')) || state === 'complete') settled[name] = true;
                else if (state === 'in progress') open[name] = (update.getValue('type') ? update.getValue('type') + ': ' : '') + byUpdateName[name] + ' (' + update.update_set.getDisplayValue() + ')';
            }
            if (read >= IAUReleases.LIMITS.outside) cut = true;
        });
        return { open: Object.keys(open).filter(function(name) { return !settled[name]; }).map(function(name) { return open[name]; }), cut: cut };
    },

    /* ---------- The update set manager ---------- */

    /** Open update sets, the caller's own first, with the number of changes in each. */
    updateSets: function(everybody) {
        if (!gs.hasRole('admin') || !gs.hasRole(IAUReleases.ROLE.POWER)) return this._no(403, 'Managing update sets needs the admin and ' + IAUReleases.ROLE.POWER + ' roles.');
        const helper = this._helper();
        if (!helper) return this._noHelper();
        const set = new GlideRecord('sys_update_set');
        set.addQuery('state', 'in progress');
        if (!everybody) set.addQuery('sys_created_by', gs.getUserName()).addOrCondition('is_default', true);
        set.orderByDesc('sys_updated_on');
        set.setLimit(IAUReleases.LIMITS.sets);
        set.query();
        const sets = [];
        while (set.next()) {
            if (helper.releaseFrom(set)) continue;
            sets.push({ sysId: set.getUniqueValue(), name: set.getValue('name'), application: set.getDisplayValue('application'), applicationId: set.getValue('application'), isDefault: set.getValue('is_default') === '1', by: set.getValue('sys_created_by'), on: set.getValue('sys_updated_on'), parent: set.getDisplayValue('parent') || '', changes: 0 });
        }
        const ids = sets.map(function(s) { return s.sysId; });
        const counts = {};
        this._inChunks(ids, function(part) {
            const count = new GlideAggregate('sys_update_xml');
            count.addQuery('update_set', 'IN', part.join(','));
            count.addAggregate('COUNT');
            count.groupBy('update_set');
            count.query();
            while (count.next()) counts[count.getValue('update_set')] = parseInt(count.getAggregate('COUNT'), 10);
        });
        sets.forEach(function(s) { s.changes = counts[s.sysId] || 0; });
        // A default set with nothing in it is only noise.
        return this._ok({ sets: sets.filter(function(s) { return !s.isDefault || s.changes > 0; }) });
    },

    /** The changes in one update set. */
    updatesOf: function(setId) {
        if (!gs.hasRole('admin') || !gs.hasRole(IAUReleases.ROLE.POWER)) return this._no(403, 'Managing update sets needs the admin and ' + IAUReleases.ROLE.POWER + ' roles.');
        const update = new GlideRecord('sys_update_xml');
        update.addQuery('update_set', /^[0-9a-f]{32}$/.test(String(setId || '')) ? String(setId) : 'none');
        update.orderByDesc('sys_recorded_at');
        update.setLimit(500);
        update.query();
        const updates = [];
        while (update.next()) updates.push({ sysId: update.getUniqueValue(), name: update.getValue('name'), type: update.getValue('type') || '', target: update.getValue('target_name') || '', action: update.getValue('action') || '', application: update.getValue('application') || 'global', by: update.getValue('sys_updated_by'), on: update.getValue('sys_updated_on') });
        return this._ok({ updates: updates, limit: 500 });
    },

    manageUpdateSet: function(action, input) {
        if (!gs.hasRole('admin') || !gs.hasRole(IAUReleases.ROLE.POWER)) return this._no(403, 'Managing update sets needs the admin and ' + IAUReleases.ROLE.POWER + ' roles.');
        const allowed = ['create', 'rename', 'complete', 'reopen', 'move'];
        if (allowed.indexOf(String(action)) < 0) return this._no(400, 'Unknown action.');
        const helper = this._helper();
        if (!helper) return this._noHelper();
        const data = input || {};
        const move = String(action) === 'move';
        // Only what the helper will use: anything else could push the real ids out of the entry.
        const ids = (Array.isArray(data.updates) ? data.updates : []).filter(function(id) { return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id); }).slice(0, 100);
        const about = { table: 'sys_update_set', id: typeof data.sysId === 'string' ? data.sysId : '', label: move ? '' : this._text(data.name) };
        const name = 'update_set.' + action;
        if (!this.governance.record(name, Object.assign({ details: move ? ids.join(',') : '' }, about))) return this._noAudit();
        const outcome = helper.manage(String(action), data);
        if (!outcome.ok) {
            this.governance.record(name, Object.assign({ outcome: 'failed', details: outcome.message }, about));
            return this._no(outcome.status, outcome.message);
        }
        if (move && outcome.movedIds.length < ids.length) {
            const left = ids.filter(function(id) { return outcome.movedIds.indexOf(id) < 0; });
            this.governance.record(name, Object.assign({ outcome: 'partial', details: 'Not moved: ' + left.join(',') }, about));
        }
        return this._ok(outcome);
    },

    /* ---------- Rules ---------- */

    /**
     * '' when the caller had no part in the release, otherwise why they cannot approve it.
     * @param {boolean} workedOn whether the caller made changes that are in it.
     */
    _dutyProblem: function(release, workedOn) {
        if (!this.governance.getPolicy().separationOfDuties) return '';
        const me = gs.getUserName();
        const parts = [
            [release.createdBy === me, 'You created this release'], [release.submittedBy === me, 'You submitted this release'],
            [Object.keys(release.added).indexOf(me) > -1, 'You added an update set to this release'], [(release.editedBy || []).indexOf(me) > -1, 'You edited this release'],
            [workedOn, 'You made changes that are in this release']
        ];
        const part = parts.find(function(p) { return p[0]; });
        return part ? part[1] + ', so somebody else must approve it.' : '';
    },

    /** Whether the caller made an update set or a change of these contents, here or on the instance it came from. */
    _workedOn: function(contents) {
        const me = gs.getUserName().toLowerCase();
        const isMe = function(name) { return String(name).toLowerCase() === me; };
        return contents.sets.some(function(s) { return isMe(s.createdBy) || isMe(s.updatedBy); }) || contents.updates.some(function(u) { return u.people.some(isMe); });
    },

    /** The same for the page, without reading every payload. approve() always looks at the contents. */
    _workedOnQuery: function(setId) {
        const me = gs.getUserName();
        const sets = this._setsUnder(setId);
        if (sets.problem) return false;
        if (sets.some(function(s) { return s.createdBy === me || s.updatedBy === me; })) return true;
        const update = new GlideRecord('sys_update_xml');
        update.addQuery('update_set', 'IN', [setId].concat(sets.map(function(s) { return s.sysId; })).join(','));
        const text = me.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        update.addQuery('sys_created_by', me).addOrCondition('sys_updated_by', me).addOrCondition('payload', 'CONTAINS', '<sys_updated_by>' + text + '</sys_updated_by>');
        update.setLimit(1);
        update.query();
        return update.hasNext();
    },

    /**
     * Whether somebody acts as another user. When ServiceNow does not say, the answer is yes.
     * The global helper asks again before it saves, so replacing this method gains nothing.
     */
    _isImpersonating: function() {
        try {
            return String(gs.getSession().isImpersonating()) !== 'false';
        } catch (e) {
            return true;
        }
    },

    _impersonationProblem: function() {
        if (!this.governance.getPolicy().separationOfDuties || !this._isImpersonating()) return '';
        return 'This session impersonates another user, so it cannot submit or approve a release. End the impersonation and sign in as yourself.';
    },

    /**
     * The description of the update set can be edited, the log cannot: the fingerprint must be the
     * one that was submitted, and nobody who took part according to the log may approve.
     * @returns {{status: number, message: string}|null}
     */
    _trailProblem: function(release) {
        const trail = this.governance.releaseTrail(release.set);
        if (!trail) return this._no(409, 'The application log has too many entries about this release to check them, or one that cannot be read. Cancel the release and create a new one.');
        if (!trail.length) return this._no(409, 'The application log no longer shows who submitted this release and with which contents (ServiceNow removes old entries). Reopen the release and submit it again.');
        // While a release waits for approval nothing else can happen to it.
        if (trail[0].action !== 'release.submit') return this._no(409, 'According to the application log this release was changed after it was submitted. Reopen the release and submit it again.');
        if (this._detail(trail[0], 'hash') !== release.hash) return this._no(409, 'The fingerprint in the update set is not the one that was submitted, according to the application log. Reopen the release and submit it again.');
        if (!this.governance.getPolicy().separationOfDuties) return null;
        const me = gs.getUserName();
        // ServiceNow's own field: createdBy in the description can be edited.
        const parent = new GlideRecord('sys_update_set');
        if (parent.get(release.set) && parent.getValue('sys_created_by') === me) return this._no(403, 'You created this release, so somebody else must approve it.');
        const members = this._memberIds(release);
        const self = this;
        const parts = trail.filter(function(e) {
            if (e.action !== 'release.add_set') return ['release.create', 'release.update', 'release.remove_set', 'release.submit'].indexOf(e.action) > -1;
            // An addition that was taken out again does not count; one that cannot be read does.
            const added = self._detail(e, 'updateSet');
            return !added || members.indexOf(added) > -1;
        });
        if (parts.some(function(e) { return e.realUser === IAUGovernance.UNKNOWN; })) return this._no(409, 'A step of this release was done while impersonating, and the application log does not know by whom. Cancel the release and create a new one.');
        const mine = parts.some(function(e) { return e.user === me || e.realUser === me; });
        return mine ? this._no(403, 'According to the application log you created, edited or submitted this release, or added an update set to it or took one out, so somebody else must approve it.') : null;
    },

    /** One value from the details of an audit entry. */
    _detail: function(entry, name) {
        try {
            return JSON.parse(entry.details)[name] || '';
        } catch (e) {
            return '';
        }
    },

    /** Other active releases with the same change request. */
    _sameChange: function(release) {
        const helper = this._helper();
        if (!release.change || !helper) return [];
        return this._all(helper).filter(function(r) { return r.set !== release.set && r.change === release.change && IAUReleases.ACTIVE.indexOf(r.state) > -1; }).map(function(r) { return r.number + ' ' + r.name; });
    },

    _changeProblem: function(release) {
        if (!this.governance.getPolicy().requireChange) return '';
        const number = release.change || '';
        if (!number) return 'The policy requires an approved change request. Add its number to the release.';
        const change = new GlideRecord('change_request');
        if (!change.isValid()) return 'The policy requires a change request, but this instance has no change_request table.';
        change.addQuery('number', number);
        change.setLimit(1);
        change.query();
        if (!change.next()) return 'There is no change request ' + number + ' here.';
        if (change.getValue('approval') !== 'approved') return 'The change request ' + number + ' is not approved.';
        return change.getValue('active') === '1' ? '' : 'The change request ' + number + ' is closed or cancelled.';
    },

    _fields: function(input) {
        const data = input || {};
        const name = this._text(data.name).substring(0, IAUReleases.LIMITS.name).trim();
        const targetDate = this._text(data.targetDate);
        const change = this._text(data.change).toUpperCase();
        let problem = '';
        if (!name) problem = 'Give the release a name.';
        else if (targetDate && !this._isDate(targetDate)) problem = 'The date must be a real date from the year 2000 on, as YYYY-MM-DD.';
        else if (change && !/^[A-Z0-9_-]{1,40}$/.test(change)) problem = 'The change request number is not valid.';
        return { name: name, description: this._text(data.description), targetDate: targetDate, change: change, problem: problem };
    },

    _isDate: function(text) {
        const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
        if (!parts || Number(parts[1]) < 2000) return false;
        const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
        return date.getUTCMonth() === Number(parts[2]) - 1 && date.getUTCDate() === Number(parts[3]);
    },

    _text: function(value) {
        return (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().substring(0, IAUReleases.LIMITS.text);
    },

    /** The name of the parent set, from the template the administrator set. */
    _setName: function(release) {
        const template = String(gs.getProperty(IAUGovernance.PROPERTY.NAME_TEMPLATE, '') || '') || '{number} {name}';
        const values = { number: release.number, name: release.name, date: release.targetDate, change: release.change };
        return template.replace(/\{(number|name|date|change)\}/g, function(all, key) { return values[key] || ''; }).replace(/\s+/g, ' ').trim().substring(0, IAUReleases.LIMITS.name) || release.name;
    },

    _needReason: function(reason, always) {
        const problem = this.governance.reasonProblem(reason, always);
        return problem ? this._no(400, problem) : null;
    },

    /** @param {string} [of] for a step that failed: governance.lastEntry after its first entry. */
    _audit: function(action, release, details, outcome, of) {
        return this.governance.record(action, { of: of, table: 'sys_update_set', id: release.set, label: release.number + ' ' + release.name, details: details, outcome: outcome });
    },

    _helper: function() {
        try {
            const Helper = global[IAUReleases.HELPER];
            const helper = typeof Helper === 'function' ? new Helper() : null;
            return helper && helper.releaseRules >= IAUReleases.HELPER_RULES ? helper : null;
        } catch (e) {
            return null;
        }
    },

    _ok: function(result) { return { status: 200, result: result }; },
    _no: function(status, message) { return { status: status, message: message }; },
    _noHelper: function() { return this._no(501, 'The global helper ' + IAUReleases.HELPER + ' is missing or too old. Run the installer again.'); },
    _noAudit: function() { return this._no(500, 'The audit entry could not be written, so nothing was changed.'); },
    _refused: function(action, release, status, message) {
        this._audit(action, release, message, 'refused');
        return this._no(status, message);
    },
    _failed: function(action, release, outcome, of) {
        this._audit(action, release, outcome.message, 'failed', of);
        return this._no(outcome.status || 500, outcome.message);
    },

    type: 'IAUReleases'
};
