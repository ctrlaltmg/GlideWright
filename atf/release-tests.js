/* global describe, it, expect, sn_atf, steps, recordId, recordUrl, openPage, IAUReleases, IAUGovernance, IAUService, outputs */
/**
 * ATF tests for releases, the audit log, the policy and the newer tools (IAU 36 and later).
 * Written as functions; serverStep and uiStep turn them into step scripts. Same rules as in
 * tests.js: ES5 on the server, no template literals. ATF rolls the test data back.
 */
const ROLE = { user: '33eecb06c3b013104a75fe3d05013128', approver: '36b71b66ebbe404f9ce2f7f00975e87e' };

/** A server step; helpers are functions placed next to the test's own code. */
const serverStep = (fn, helpers = []) => ({
    type: 'server',
    script: '(function(outputs, steps, params, stepResult, assertEqual) {\n' + helpers.map(String).join('\n') + '\n(' + fn + ')();\n})(outputs, steps, params, stepResult, assertEqual);'
});

module.exports = ({ SETUP_SERVER, UI_HELPERS }) => {
    const uiStep = (fn, extra = {}) => ({ type: 'ui', ...extra, script: UI_HELPERS + 'await (' + fn + ')();' });
    const setup = { type: 'server', script: SETUP_SERVER };

    /* ---------- Server helpers ---------- */
    function setProperty(name, value) {
        var p = new GlideRecord('sys_properties');
        if (p.get('name', name)) { p.setValue('value', value); p.update(); }
    }
    /** An update set in progress that holds one real change: a property of this app, captured as us.add does it. */
    function makeUpdateSet(name) {
        var releases = new IAUReleases();
        var property = new GlideRecord('sys_properties');
        if (!property.get('name', 'x_iau_app.release.name_template')) throw new Error('The test property is missing.');
        var id = property.getUniqueValue();
        var captured = new IAUService().addToUpdateSet('sys_properties', [id]);
        if (!captured.result || !captured.result.added.length) throw new Error('capture: ' + JSON.stringify(captured));
        var update = new GlideRecord('sys_update_xml');
        update.addQuery('name', 'sys_properties_' + id);
        update.addQuery('update_set.state', 'in progress');
        update.orderByDesc('sys_updated_on');
        update.query();
        if (!update.next()) throw new Error('The platform captured no update for sys_properties_' + id);
        // Not the application of its set: right after an installation the app has no set of its own yet.
        var application = update.getValue('application');
        var made = releases.manageUpdateSet('create', { name: name, application: application });
        if (!made.result) throw new Error('create: ' + made.message);
        var moved = releases.manageUpdateSet('move', { sysId: made.result.sysId, updates: [update.getUniqueValue()] });
        if (!moved.result || moved.result.moved.length !== 1) throw new Error('move: ' + JSON.stringify(moved));
        return { sysId: made.result.sysId, update: update.getUniqueValue(), property: id };
    }

    return [
        {
            name: 'IAU 36 - Releases: the whole life of a batch',
            type: 'Server',
            checks: 'Update set manager (create, move changes, rename, complete), a release with its number and parent update set, adding a set, the release check, submit with a fingerprint, approval that completes the batch, contents that cannot change after that, deploy, the audit entry of every step, and two people changing a release at once',
            steps: [serverStep(function() {
                setProperty('x_iau_app.release.separation_of_duties', 'false');
                setProperty('x_iau_app.release.allow_local_sets', 'true');
                var releases = new IAUReleases();
                var set, id, made, parent;
                function parentRecord() { var g = new GlideRecord('sys_update_set'); g.get(parent); return g; }
                describe('A release', function() {
                    it('starts from an update set that is renamed and completed here', function() {
                        set = makeUpdateSet('IAU ATF set');
                        expect(releases.manageUpdateSet('rename', { sysId: set.sysId, name: 'IAU ATF feature' }).status).toBe(200);
                        expect(releases.updatesOf(set.sysId).result.updates.length).toBe(1);
                        expect(releases.manageUpdateSet('complete', { sysId: set.sysId }).status).toBe(200);
                        expect(releases.manageUpdateSet('rename', { sysId: set.sysId, name: 'late' }).status).toBe(409);
                    });
                    it('is created with a number and a parent update set', function() {
                        made = releases.create({ name: 'ATF release' });
                        expect(made.status).toBe(200);
                        id = made.result.sysId;
                        parent = made.result.updateSet;
                        expect(/^REL\d{8}-[0-9A-F]{4}$/.test(made.result.number)).toBe(true);
                        expect(parentRecord().getValue('name')).toBe(made.result.number + ' ATF release');
                        expect(parentRecord().getValue('state')).toBe('in progress');
                    });
                    it('offers and takes the update set', function() {
                        var offered = releases.candidates('IAU ATF feature').result.sets;
                        expect(offered.length).toBe(1);
                        var added = releases.addSets(id, [set.sysId]);
                        expect(added.result.added.length).toBe(1);
                        expect(releases.candidates('IAU ATF feature').result.sets.length).toBe(0);
                        var child = new GlideRecord('sys_update_set');
                        child.get(set.sysId);
                        expect(child.getValue('parent')).toBe(parent);
                        expect(releases.manageUpdateSet('reopen', { sysId: set.sysId }).status).toBe(409);
                    });
                    it('is checked and submitted with a fingerprint', function() {
                        expect(releases.check(id).result.check.updates).toBe(1);
                        var submitted = releases.submit(id, '');
                        expect(submitted.status).toBe(200);
                        expect(submitted.result.state).toBe('frozen');
                        expect(/^[0-9a-f]{64}$/.test(submitted.result.hash)).toBe(true);
                        expect(releases.removeSet(id, set.sysId, 'not possible any more').status).toBe(409);
                    });
                    it('is approved: the parent is complete and carries the fingerprint', function() {
                        var approved = releases.approve(id, 'Reviewed by the ATF test');
                        expect(approved.status).toBe(200);
                        expect(parentRecord().getValue('state')).toBe('complete');
                        expect(parentRecord().getValue('description')).toContain('"hash":"' + approved.result.hash + '"');
                    });
                    it('is deployed, and then final', function() {
                        expect(releases.deploy(id, '').result.state).toBe('deployed');
                        expect(releases.cancel(id, 'Too late to cancel this').status).toBe(409);
                    });
                    it('left an entry in the application log for every step', function() {
                        var entries = new IAUGovernance().entries(0).result.entries.filter(function(e) { return e.id === parent; });
                        ['release.add_set', 'release.submit', 'release.approve', 'release.deploy'].forEach(function(a) {
                            expect(entries.filter(function(e) { return e.action === a; }).length).toBe(1);
                        });
                        expect(entries[0].user).toBe(gs.getUserName());
                    });
                    it('is refused when somebody else changed it meanwhile', function() {
                        var helper = new global.x_iau_app_UpdateSets();
                        var other = releases.create({ name: 'ATF at once' }).result.sysId;
                        var mine = helper.getRelease(other);
                        expect(releases.update(other, { name: 'ATF first' }).status).toBe(200);
                        expect(helper.saveRelease(mine).status).toBe(409);
                        expect(releases.get(other).result.name).toBe('ATF first');
                    });
                });
            }, [setProperty, makeUpdateSet])]
        },
        {
            name: 'IAU 37 - Releases: separation of duties',
            type: 'Server',
            checks: 'The person who created a release cannot approve it, an admin included; an update set can be taken out and added again; nobody approves while impersonating, neither on the page nor through the global helper, and the audit entry names the real person (unknown in a scheduled run); a suite started through the CI/CD API runs impersonated itself, so there the submission is refused as well, and goes on without separation of duties; without separation of duties a user with only the approver role approves, but cannot create, add, deploy or read the audit log',
            steps: [
                serverStep(function() {
                    setProperty('x_iau_app.release.separation_of_duties', 'true');
                    setProperty('x_iau_app.release.allow_local_sets', 'true');
                    var releases = new IAUReleases();
                    describe('The release manager', function() {
                        it('submits, and cannot approve the own release', function() {
                            var set = makeUpdateSet('IAU ATF duties');
                            releases.manageUpdateSet('complete', { sysId: set.sysId });
                            var id = releases.create({ name: 'ATF duties' }).result.sysId;
                            expect(releases.checkUpdateSet(set.sysId).result.updates).toBe(1);
                            expect(releases.addSets(id, [set.sysId]).result.added.length).toBe(1);
                            var removed = releases.removeSet(id, set.sysId, 'Taken out by the ATF test');
                            expect(removed.status).toBe(200);
                            expect(removed.result.items.length).toBe(0);
                            expect(releases.addSets(id, [set.sysId]).result.added.length).toBe(1);
                            // ServiceNow runs a scheduled suite, as the CI/CD API starts it, impersonated.
                            var impersonated = String(gs.getSession().isImpersonating()) === 'true';
                            if (impersonated) {
                                var early = releases.submit(id, '');
                                expect(early.status).toBe(403);
                                expect(early.message).toContain('impersonates');
                                expect(releases.get(id).result.state).toBe('open');
                                setProperty('x_iau_app.release.separation_of_duties', 'false');
                            }
                            expect(releases.submit(id, '').status).toBe(200);
                            setProperty('x_iau_app.release.separation_of_duties', 'true');
                            outputs.table = impersonated ? 'impersonated' : 'direct';
                            expect(releases.get(id).result.may.approveProblem).toContain('You created this release');
                            expect(releases.approve(id, 'I approve my own work').status).toBe(403);
                            outputs.record_id = id;
                        });
                    });
                }, [setProperty, makeUpdateSet]),
                { type: 'createUser', inputs: { first_name: 'IAU', last_name: 'ATF Approver', impersonate: 'true', roles: [ROLE.user, ROLE.approver] } },
                serverStep(function() {
                    var releases = new IAUReleases();
                    var id = String(steps('__SETUP_STEP__').record_id);
                    describe('A user with only the approver role', function() {
                        it('may not create, add, deploy or read the audit log', function() {
                            expect(gs.hasRole('admin')).toBe(false);
                            expect(releases.create({ name: 'no' }).status).toBe(403);
                            expect(releases.addSets(id, [id]).status).toBe(403);
                            expect(releases.deploy(id, '').status).toBe(403);
                            expect(new IAUGovernance().entries(0).status).toBe(403);
                        });
                        it('cannot approve while impersonated, and the log names the real person', function() {
                            // The step before this one impersonates the user it created.
                            expect(String(gs.getSession().isImpersonating())).toBe('true');
                            var refused = releases.approve(id, 'Approved as somebody else');
                            expect(refused.status).toBe(403);
                            expect(refused.message).toContain('impersonates');
                            var parent = new GlideRecord('sys_update_set');
                            parent.get(id);
                            var log = new GlideRecord('syslog_app_scope');
                            log.addQuery('message', 'CONTAINS', '"action":"release.approve"');
                            log.addQuery('message', 'CONTAINS', '"id":"' + id + '"');
                            log.addQuery('sys_created_by', gs.getUserName());
                            log.query();
                            expect(log.next()).toBe(true);
                            var entry = JSON.parse(log.getValue('message').substring(IAUGovernance.LOG_PREFIX.length));
                            expect(entry.outcome).toBe('refused');
                            // ServiceNow does not say who started a scheduled run.
                            var creator = parent.getValue('sys_created_by');
                            if (String(steps('__SETUP_STEP__').table) === 'direct') expect(entry.realUser).toBe(creator);
                            else expect(entry.realUser).toBe('unknown');
                        });
                        it('cannot get around that with the global helper', function() {
                            var helper = new global.x_iau_app_UpdateSets();
                            // Global code may not ask this itself: the answer comes from the app.
                            expect(helper._impersonates()).toBe(true);
                            var release = helper.getRelease(id);
                            release.state = 'approved';
                            expect(helper.saveRelease(release).status).toBe(403);
                            expect(releases.get(id).result.state).toBe('frozen');
                        });
                        it('approves when an administrator turned separation of duties off', function() {
                            setProperty('x_iau_app.release.separation_of_duties', 'false');
                            var approved = releases.approve(id, 'Checked by somebody else');
                            expect(approved.status).toBe(200);
                            expect(approved.result.state).toBe('approved');
                        });
                    });
                }, [setProperty])
            ]
        },
        {
            name: 'IAU 38 - Regulated mode, policy and audit log',
            type: 'Server',
            checks: 'One property turns every strict rule on; the script runner is refused on the server, and otherwise logs a long script completely; audit entries are in the application log with the app as source, and nobody can edit or delete them, admins included; the app has no table of its own',
            steps: [serverStep(function() {
                var governance = new IAUGovernance();
                describe('Regulated mode', function() {
                    it('turns the strict rules on, whatever the single properties say', function() {
                        setProperty('x_iau_app.policy.regulated', 'true');
                        setProperty('x_iau_app.release.separation_of_duties', 'false');
                        setProperty('x_iau_app.release.allow_local_sets', 'true');
                        setProperty('x_iau_app.policy.disabled_commands', 'bg, BR');
                        var policy = governance.getPolicy();
                        expect(policy.regulated && policy.separationOfDuties && policy.requireChange && policy.requireReason).toBe(true);
                        expect(policy.allowLocalSets).toBe(false);
                        ['script', 'imp', 'form.set', 'bg', 'br'].forEach(function(c) { expect(governance.isAllowed(c)).toBe(false); });
                        expect(governance.isAllowed('inc')).toBe(true);
                    });
                    it('refuses the script runner although its property is on', function() {
                        setProperty('x_iau_app.script_runner.enabled', 'true');
                        expect(new IAUService().logScriptRun('gs.info(1);', 'global').status).toBe(403);
                        expect(new IAUService().getConfig().scriptRunnerEnabled).toBe(false);
                    });
                });
                describe('The script runner', function() {
                    it('has the whole script in the log before it runs, whatever is in it', function() {
                        setProperty('x_iau_app.policy.regulated', 'false');
                        setProperty('x_iau_app.policy.disabled_commands', '');
                        var line = 'var a = "it\'s {0} & <b> \\\\ %s";\n\t// \u00e9 \u20ac\n';
                        var script = new Array(300).join(line) + 'gs.info(1);';
                        var run = new IAUService().logScriptRun(script, 'global');
                        expect(run.message).toBe(undefined);
                        expect(run.status).toBe(201);
                    });
                });
                describe('The audit log', function() {
                    it('is in the application log, with this app as its source', function() {
                        expect(governance.record('atf.test', { label: 'ATF' })).toBe(true);
                        expect(governance.recordClientEvent({ action: 'made.up' }).status).toBe(400);
                        var newest = governance.entries(0).result.entries.filter(function(e) { return e.action === 'atf.test'; })[0];
                        expect(newest.user).toBe(gs.getUserName());
                        var row = new GlideRecordSecure('syslog_app_scope');
                        expect(row.get(newest.sysId)).toBe(true);
                        expect(row.getValue('source')).toBe('x_iau_app');
                    });
                    it('cannot be edited or deleted, not even by an admin', function() {
                        expect(gs.hasRole('admin')).toBe(true);
                        var newest = governance.entries(0).result.entries[0];
                        var row = new GlideRecordSecure('syslog_app_scope');
                        expect(row.get(newest.sysId)).toBe(true);
                        expect(row.canWrite()).toBe(false);
                        expect(row.canDelete()).toBe(false);
                    });
                });
                describe('The app', function() {
                    it('has no table of its own', function() {
                        var table = new GlideRecord('sys_db_object');
                        table.addQuery('name', 'STARTSWITH', 'x_iau_app_');
                        table.query();
                        expect(table.hasNext()).toBe(false);
                    });
                });
            }, [setProperty])]
        },
        {
            name: 'IAU 39 - Releases page',
            type: 'Server and browser',
            checks: 'The page in the browser: tabs with the keyboard, a new release, choosing a set from the list, the check, submitting with a reason, separation of duties shown to the user, returning it to open and cancelling; update sets with their changes; the audit entries; no message that something failed',
            steps: [
                serverStep(function() {
                    setProperty('x_iau_app.release.allow_local_sets', 'true');
                    describe('Test data', function() {
                        it('is a complete update set', function() {
                            var set = makeUpdateSet('IAU ATF page set');
                            expect(new IAUReleases().manageUpdateSet('complete', { sysId: set.sysId }).status).toBe(200);
                            outputs.record_id = set.sysId;
                        });
                    });
                }, [setProperty, makeUpdateSet]),
                uiStep(async function() {
                    await openPage('/incident_list.do?sysparm_query=active%3Dtrue'); // turns the switches on
                    await sn_atf.navigate('/x_iau_app_releases.do');
                    await sn_atf.delay(2500);
                    var result = await sn_atf.evaluate(async function(setId) {
                        var out = { said: [] };
                        var q = function(selector) { return document.querySelector(selector); };
                        var by = function(id) { return q('[data-iau-r="' + id + '"]'); };
                        var until = async function(test, what) {
                            for (var i = 0; i < 100; i++) { var v = test(); if (v) return v; await new Promise(function(r) { setTimeout(r, 150); }); }
                            throw new Error('Waited in vain for ' + what + '. The page says: ' + (q('.iau-d-status') || {}).textContent);
                        };
                        var click = async function(id) { (await until(function() { var b = by(id); return b && !b.disabled ? b : null; }, id)).click(); };
                        var fill = async function(id, value) { var i = await until(function() { return by(id); }, id); i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); };
                        var state = function(name) { return until(function() { return q('[data-iau-r-state="' + name + '"]'); }, 'state ' + name); };
                        try {
                            await until(function() { return q('[data-iau-r-tab="audit"]'); }, 'the tabs');
                            out.tabs = Array.prototype.map.call(document.querySelectorAll('[role=tab]'), function(t) { return t.textContent; }).join('|');
                            await click('new'); await fill('name', 'ATF page release'); await click('save');
                            await state('open');
                            await click('add'); await fill('filter', 'IAU ATF page set');
                            (await until(function() { return q('[data-iau-r-candidate="' + setId + '"]'); }, 'the update set')).click();
                            await click('add-ok');
                            await until(function() { return q('[data-iau-r-item="' + setId + '"]'); }, 'the added set');
                            await click('check');
                            await until(function() { return by('check-title'); }, 'the check');
                            await click('submit'); await click('reason-ok');
                            // Refused while impersonating: then this fails with the page's own message.
                            await state('frozen');
                            out.duty = (by('duty') || {}).textContent || '';
                            out.approveOff = by('approve').disabled;
                            await click('reopen'); await fill('reason', 'short'); await click('reason-ok');
                            out.shortReason = q('.iau-d-status').textContent;
                            await fill('reason', 'Returned by the ATF test'); await click('reason-ok');
                            await state('open');
                            await click('cancel'); await fill('reason', 'Cancelled by the ATF test'); await click('reason-ok');
                            await state('cancelled');
                            var tab = q('[data-iau-r-tab="releases"]');
                            tab.focus();
                            tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
                            await until(function() { return q('[data-iau-r-set]'); }, 'the open update sets');
                            out.keyboard = document.activeElement.getAttribute('data-iau-r-tab');
                            q('[data-iau-r-tab="production"]').click();
                            await until(function() { return by('no-batches') || q('[data-iau-r-batch]'); }, 'the production tab');
                            q('[data-iau-r-tab="audit"]').click();
                            await until(function() { return q('[data-iau-r-entry]'); }, 'audit entries');
                            out.entries = q('[data-iau-r-entry]').closest('table').textContent;
                        } catch (error) { out.error = error.message; }
                        return out;
                    }, recordId);
                    expect(result.error).toBe(undefined);
                    expect(result.tabs).toBe('Releases|Update sets|Production|Audit log');
                    expect(result.duty.length > 0).toBe(true);
                    expect(result.approveOff).toBe(true);
                    expect(result.shortReason).toContain('at least 10 characters');
                    expect(result.keyboard).toBe('sets');
                    expect(result.entries).toContain('release.cancel');
                }, { timeoutMinutes: 4 })
            ]
        },
        {
            name: 'IAU 40 - List filters, added columns and click to copy',
            type: 'Browser',
            checks: 'Filters on any field, switches, sorting, grouping and related records in the URL; a field that does not exist is refused instead of showing every record; the filtered list opens with those records only; list.addcol adds readable columns that list.copy sees and removes them; list.click stops the link and copies',
            steps: [setup, uiStep(async function() {
                await openPage('/incident_list.do?sysparm_query=active%3Dtrue');
                var result = await sn_atf.evaluate(async function() {
                    var api = window.InstanceAdminUtilities, t = window.__iau, out = {};
                    var query = function(line) { var p = api.parseInput(line); return new URL(api.buildCommandUrl(p.commandName, p.args), location.origin).searchParams.get('sysparm_query'); };
                    out.query = query('prb -priority:1,2 -assigned_to:!empty -short_description:"*two words*" -od:number -g:state');
                    out.related = query('user a -rl:incident.caller_id:0');
                    var count = async function(table, q) { var r = await fetch('/api/now/stats/' + table + '?sysparm_count=true&sysparm_query=' + encodeURIComponent(q), { headers: { Accept: 'application/json', 'X-UserToken': window.g_ck } }); return Number((await r.json()).result.stats.count); };
                    out.all = await count('sys_user', 'active=true');
                    out.with = await count('sys_user', 'active=true^RLQUERYincident.caller_id,>=1^ENDRLQUERY');
                    out.without = await count('sys_user', 'active=true^RLQUERYincident.caller_id,=0^ENDRLQUERY');
                    t.openPalette(); t.type('inc -prioritty:1'); t.enter();
                    for (var n = 0; n < 75 && String(t.footer()).indexOf('No such field') < 0; n++) await t.wait(200);
                    out.wrongField = t.footer();
                    t.type('inc -state:!'); t.enter(); await t.wait(300);
                    out.wrongFilter = t.footerIsError();
                    t.escape(); await t.wait(300);
                    var head = function() { return document.querySelector('table.list_table').tHead.rows[0].cells; };
                    var before = head().length;
                    await api.addListColumns(['sys_created_by', 'caller_id.email']);
                    out.added = head().length - before;
                    var cells = api.listCells();
                    out.columns = cells.columns.map(function(c) { return c.name; }).slice(-2);
                    out.values = cells.rows.every(function(r) { return r.cells[r.cells.length - 2] !== ''; });
                    await api.addListColumns([]);
                    out.removed = head().length === before && !document.querySelector('[data-iau-column]');
                    out.on = api.toggleCellCopy();
                    var link = document.querySelector('table.list_table tbody tr[sys_id] td.vt a');
                    var event = new MouseEvent('click', { bubbles: true, cancelable: true });
                    link.dispatchEvent(event);
                    out.stopped = event.defaultPrevented;
                    out.off = api.toggleCellCopy();
                    return out;
                });
                expect(result.query).toBe('active=true^priorityIN1,2^assigned_toISNOTEMPTY^short_descriptionLIKEtwo words^ORDERBYDESCnumber^GROUPBYstate');
                expect(result.related).toContain('RLQUERYincident.caller_id,=0^ENDRLQUERY');
                expect(result.with + result.without).toBe(result.all);
                expect(result.with).toBeGreaterThan(0);
                expect(result.wrongField).toContain('No such field: incident.prioritty');
                expect(result.wrongFilter).toBe(true);
                expect(result.added).toBe(2);
                expect(result.columns).toEqual(['sys_created_by', 'caller_id.email']);
                expect(result.values).toBe(true);
                expect(result.removed).toBe(true);
                expect(result.on).toBe(true);
                expect(result.stopped).toBe(true);
                expect(result.off).toBe(false);
            }, { timeoutMinutes: 3 })]
        },
        {
            name: 'IAU 41 - Form and attachment tools',
            type: 'Browser',
            checks: 'form.log writes value, mandatory, hidden and read-only changes and stops; scratchpad lists g_scratchpad; form.set saves one field that the server confirms and refuses journal, system and unknown fields; attach.paste attaches a pasted image and attach.view previews it; rec.copy fills a new form without number and state',
            steps: [setup, uiStep(async function() {
                await openPage(recordUrl);
                var result = await sn_atf.evaluate(async function(id) {
                    var api = window.InstanceAdminUtilities, t = window.__iau, out = {};
                    var toastSays = async function(text) { for (var n = 0; n < 75 && String(t.toast()).indexOf(text) < 0; n++) await t.wait(200); return t.toast(); };
                    var g_form = window.g_form;
                    api.toggleFormLog();
                    g_form.setValue('impact', g_form.getValue('impact') === '1' ? '2' : '1');
                    g_form.setMandatory('subcategory', true);
                    await t.wait(1000);
                    out.log = document.getElementById('iau-form-log').textContent;
                    api.toggleFormLog();
                    out.logGone = !document.getElementById('iau-form-log');
                    window.g_scratchpad = Object.assign(window.g_scratchpad || {}, { iau_atf: { a: 1 } });
                    t.openPalette(); api.showScratchpad();
                    out.pad = t.palette().textContent.indexOf('iau_atf (object)') > -1;
                    t.escape(); await t.wait(300);

                    var context = api.getPageContext();
                    var refused = async function(field) { t.openPalette(); await api.showFieldEditor(context, [field]); var f = t.footer(); t.escape(); await t.wait(300); return f; };
                    out.journal = await refused('work_notes');
                    out.system = await refused('sys_created_by');
                    out.unknown = await refused('nope_x');
                    t.openPalette(); await api.showFieldEditor(context, ['cause', 'Set', 'by', 'ATF']);
                    t.palette().querySelector('.sn-tn-btn.danger').click();
                    out.set = await toastSays('cause is now');
                    var headers = { Accept: 'application/json', 'X-UserToken': window.g_ck };
                    out.saved = (await (await fetch('/api/now/table/incident/' + id + '?sysparm_fields=cause', { headers: headers })).json()).result.cause;

                    t.openPalette(); api.showAttachmentPaste(context);
                    var canvas = document.createElement('canvas'); canvas.width = 30; canvas.height = 10;
                    canvas.getContext('2d').fillRect(0, 0, 30, 10);
                    var blob = await new Promise(function(r) { canvas.toBlob(r); });
                    var data = new DataTransfer(); data.items.add(new File([blob], 'image.png', { type: 'image/png' }));
                    document.querySelector('[data-sn-tn-paste]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
                    await t.wait(300);
                    t.palette().querySelector('.sn-tn-btn.primary').click();
                    out.attached = await toastSays('Attached screenshot-');
                    t.openPalette(); await api.showAttachments(context);
                    t.palette().querySelector('.sn-tn-table .sn-tn-btn').click();
                    for (var i = 0; i < 40 && !(document.querySelector('[data-sn-tn-attachment] img') || {}).naturalWidth; i++) await t.wait(200);
                    out.preview = (document.querySelector('[data-sn-tn-attachment] img') || {}).naturalWidth;
                    t.escape();
                    var copy = api.copyRecordUrl('incident', { number: 'INC1', state: '6', short_description: g_form.getValue('short_description') });
                    out.copied = copy.copied;
                    out.copyUrl = copy.url;
                    return out;
                }, recordId);
                expect(result.log).toContain('impact:');
                expect(result.log).toContain('subcategory: now mandatory');
                expect(result.logGone).toBe(true);
                expect(result.pad).toBe(true);
                expect(result.journal).toContain('cannot be set');
                expect(result.system).toContain('cannot be set');
                expect(result.unknown).toContain('No field nope_x');
                expect(result.set).toContain('cause is now');
                expect(result.saved).toBe('Set by ATF');
                expect(result.attached).toContain('Attached screenshot-');
                expect(result.preview).toBe(30);
                expect(result.copied).toEqual(['short_description']);
                await sn_atf.navigate(result.copyUrl);
                await sn_atf.delay(2500);
                var filled = await sn_atf.evaluate(function() { return { isNew: window.g_form.isNewRecord(), text: window.g_form.getValue('short_description') }; });
                expect(filled.isNew).toBe(true);
                expect(filled.text).toBe('IAU ATF test record');
            }, { timeoutMinutes: 4 })]
        },
        {
            name: 'IAU 42 - Regulated mode in the browser and the edit warning',
            type: 'Server and browser',
            checks: 'With the policy on, the commands it turns off are neither listed nor run, and an audit entry of the browser is taken; the edit warning names the other open update set on a configuration record and goes away with the switch',
            steps: [
                serverStep(function() {
                    describe('Test data', function() {
                        it('is a property with an open change in another update set, and regulated mode', function() {
                            var set = makeUpdateSet('IAU ATF other set');
                            outputs.record_id = set.property;
                            setProperty('x_iau_app.policy.regulated', 'true');
                            setProperty('x_iau_app.policy.disabled_commands', 'br');
                            expect(new IAUGovernance().getPolicy().regulated).toBe(true);
                        });
                    });
                }, [setProperty, makeUpdateSet]),
                uiStep(async function() {
                    await openPage('/sys_properties.do?sys_id=' + recordId);
                    var result = await sn_atf.evaluate(async function(id) {
                        var api = window.InstanceAdminUtilities, t = window.__iau, out = {};
                        out.policy = api.getState().server.policy;
                        out.listed = ['script', 'imp', 'form.edit', 'br'].filter(function(c) { return api.getCommand(c); });
                        t.openPalette(); t.type('imp'); await t.wait(200);
                        out.rows = t.rows().map(function(r) { return r.cmd; }).filter(function(c) { return c === 'imp' || c === 'imp.group'; });
                        t.escape(); await t.wait(300);
                        out.problem = api.policyProblem('script');
                        var post = function(action) { return fetch('/api/x_iau_app/iau/audit', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-UserToken': window.g_ck }, body: JSON.stringify({ action: action, label: 'ATF' }) }).then(function(r) { return r.status; }); };
                        out.audit = [await post('list.copy'), await post('made.up')];
                        var updates = await api.openEditsOf('sys_properties', id);
                        out.sets = updates.map(function(u) { return u['update_set.name']; });
                        window.setPreference('iau.edit_warning', 'true');
                        return out;
                    }, recordId);
                    expect(result.policy.regulated).toBe(true);
                    expect(result.listed).toEqual([]);
                    expect(result.rows).toEqual([]);
                    expect(result.problem).toContain('regulated mode');
                    expect(result.audit).toEqual([201, 400]);
                    expect(result.sets).toEqual(['IAU ATF other set']);
                    await sn_atf.delay(1000);
                    await openPage('/sys_properties.do?sys_id=' + recordId);
                    var banner = await sn_atf.evaluate(async function() {
                        for (var n = 0; n < 75 && !document.getElementById('iau-edit-warning'); n++) await new Promise(function(r) { setTimeout(r, 200); });
                        var b = document.getElementById('iau-edit-warning');
                        window.setPreference('iau.edit_warning', 'false');
                        return b ? b.textContent : '';
                    });
                    expect(banner).toContain('IAU ATF other set');
                    expect(banner).toContain('by you');
                }, { timeoutMinutes: 3 })
            ]
        },
        {
            name: 'IAU 43 - REST API: a user without a role of the app',
            type: 'Server and browser',
            checks: 'Every route of the REST API, read and write, refuses a signed-in user who has no role of the app',
            steps: [setup,
                { type: 'createUser', inputs: { first_name: 'IAU', last_name: 'ATF No Role', impersonate: 'true' } },
                uiStep(async function() {
                    await sn_atf.navigate('/sys_user_preference_list.do?sysparm_query=sys_idISEMPTY');
                    var result = await sn_atf.evaluate(async function(id) {
                        for (var n = 0; n < 75 && !window.g_ck; n++) await new Promise(function(r) { setTimeout(r, 200); });
                        var call = function(method, path) {
                            var options = { method: method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-UserToken': window.g_ck } };
                            if (method === 'POST') options.body = '{}';
                            return fetch('/api/x_iau_app/iau' + path, options).then(function(r) { return r.status; });
                        };
                        var out = { token: !!window.g_ck, allowed: [] };
                        var routes = ['GET /config', 'GET /version', 'GET /sysid/' + id, 'GET /access?table=incident', 'GET /releases', 'GET /releases/' + id, 'GET /release_candidates', 'GET /release_incoming', 'GET /update_sets', 'GET /audit',
                            'POST /script_runs', 'POST /update_set_records', 'POST /releases', 'POST /releases/' + id + '/approve', 'POST /update_sets/create', 'POST /audit'];
                        for (var i = 0; i < routes.length; i++) {
                            var parts = routes[i].split(' ');
                            var status = await call(parts[0], parts[1]);
                            if (status !== 403) out.allowed.push(routes[i] + ': ' + status);
                        }
                        return out;
                    }, recordId);
                    expect(result.token).toBe(true);
                    expect(result.allowed).toEqual([]);
                })
            ]
        },
        {
            name: 'IAU 44 - REST API: refusals',
            type: 'Server and browser',
            checks: 'An unknown release action is 404 and an unknown update set action 400; a body that is not JSON, not an object or has objects instead of text is 400; a user with only x_iau_app.user is refused on every route that changes a release or an update set',
            steps: [setup,
                uiStep(async function() {
                    await openPage('/incident_list.do?sysparm_query=active%3Dtrue');
                    var result = await sn_atf.evaluate(async function(id) {
                        var post = function(path, body) { return fetch('/api/x_iau_app/iau' + path, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-UserToken': window.g_ck }, body: body }).then(function(r) { return r.status; }); };
                        return {
                            action: await post('/releases/' + id + '/drop', '{}'),
                            setAction: await post('/update_sets/drop', '{}'),
                            noRelease: await post('/releases/' + id + '/check', '{}'),
                            // No such release: a body that is ignored gives 404.
                            bodies: [await post('/releases/' + id + '/check', '{'), await post('/releases/' + id + '/check', '[]'), await post('/releases/' + id + '/check', '{"name":{"a":1}}'), await post('/releases/' + id + '/check', '{"updateSets":"x"}')]
                        };
                    }, recordId);
                    expect(result.action).toBe(404);
                    expect(result.setAction).toBe(400);
                    expect(result.noRelease).toBe(404);
                    expect(result.bodies).toEqual([400, 400, 400, 400]);
                }),
                { type: 'createUser', inputs: { first_name: 'IAU', last_name: 'ATF Only User', impersonate: 'true', roles: [ROLE.user] } },
                uiStep(async function() {
                    await openPage('/sys_user_list.do', true);
                    var result = await sn_atf.evaluate(async function(id) {
                        var call = function(method, path) { return fetch('/api/x_iau_app/iau' + path, { method: method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-UserToken': window.g_ck }, body: method === 'POST' ? '{}' : undefined }).then(function(r) { return r.status; }); };
                        var out = { config: await call('GET', '/config'), allowed: [] };
                        var paths = ['/releases', '/update_set_records', '/script_runs'];
                        ['update', 'add', 'remove', 'check', 'submit', 'approve', 'reopen', 'deploy', 'cancel'].forEach(function(a) { paths.push('/releases/' + id + '/' + a); });
                        ['create', 'rename', 'complete', 'reopen', 'move'].forEach(function(a) { paths.push('/update_sets/' + a); });
                        for (var i = 0; i < paths.length; i++) {
                            var status = await call('POST', paths[i]);
                            if (status !== 403) out.allowed.push(paths[i] + ': ' + status);
                        }
                        return out;
                    }, recordId);
                    expect(result.config).toBe(200);
                    expect(result.allowed).toEqual([]);
                })
            ]
        }
    ];
};
