/**
 * iau_releases (UI Script, scope x_iau_app, not global)
 *
 * The Releases page (UI Page x_iau_app_releases.do), opened with the commands "releases",
 * "us.manage", "us.check" and "audit.log":
 *   Releases      release batches kept in the test instance: contents, check, approval
 *   Update sets   open update sets across applications: create, rename, complete, move changes
 *   Production    batches retrieved here, compared with the fingerprint each one carries
 *   Audit log     what was done with the app, for auditors
 *
 * The server (IAUReleases, IAUGovernance) decides everything; this page only shows it. The look
 * and the helpers are the Diagnostics page's (iau_diagnostics, loaded first), so both stay alike.
 *
 * Two things ServiceNow breaks in UI Scripts are avoided on purpose: a dollar sign followed by a
 * brace (expanded by the .jsdbx processor) and a literal script tag (escaped on save).
 */
(function iauReleases(root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./iau_diagnostics'));
        return;
    }
    root.IAUReleasesPage = factory(root.IAUDiagnostics);
    function mount() { if (document.getElementById('iau-releases-root')) root.IAUReleasesPage.startPage(); }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mount);
    } else {
        mount();
    }
})(typeof window !== 'undefined' ? window : this, function releasesFactory(diagnostics) {
    'use strict';

    var ui = diagnostics.ui;
    var h = ui.h;
    var API = '/api/x_iau_app/iau';
    var ROOT_ID = 'iau-releases-root';
    var SYS_ID = /^[0-9a-f]{32}$/;

    var STATES = {
        open: { label: 'Open', pill: 'reads' },
        frozen: { label: 'Waiting for approval', pill: 'warning' },
        approved: { label: 'Approved', pill: 'ok' },
        deployed: { label: 'Deployed', pill: 'ok' },
        cancelled: { label: 'Cancelled', pill: 'reads' }
    };
    var STEPS = [['open', 'Open'], ['frozen', 'Submitted'], ['approved', 'Approved'], ['deployed', 'Deployed']];
    var LEVELS = { error: { label: 'Error', order: 0 }, warning: { label: 'Warning', order: 1 }, info: { label: 'For review', order: 2 } };

    var EXTRA_STYLE = [
        '#iau-releases-root .iau-d-pill.ok{background:var(--tn-ok);color:var(--tn-bg);}',
        '#iau-releases-root .iau-d-card.plain::before{display:none;}',
        '#iau-releases-root .iau-r-steps{display:flex;gap:6px;flex-wrap:wrap;list-style:none;margin:14px 0;padding:0;font-size:13px;}',
        '#iau-releases-root .iau-r-steps li{padding:4px 14px;border:1px solid var(--tn-line);border-radius:980px;color:var(--tn-muted);}',
        '#iau-releases-root .iau-r-steps li.done{background:var(--tn-hi);color:inherit;border-color:transparent;}',
        '#iau-releases-root .iau-r-steps li[aria-current]{border-color:var(--tn-accent);color:var(--tn-accent);font-weight:600;}',
        '#iau-releases-root .iau-r-facts{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0 0 14px;font-size:13px;}',
        '#iau-releases-root .iau-r-facts dt{color:var(--tn-muted);}',
        '#iau-releases-root .iau-r-facts dd{margin:0;overflow-wrap:anywhere;}',
        '#iau-releases-root .iau-r-hash{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;}',
        '#iau-releases-root .iau-r-ask{border:1px solid var(--tn-accent);border-radius:12px;padding:14px 16px;margin:0 0 14px;}',
        '#iau-releases-root .iau-r-ask label,#iau-releases-root .iau-r-new label{display:flex;flex-direction:column;gap:4px;font-size:13px;margin-bottom:10px;}',
        '#iau-releases-root :is(.iau-r-ask,.iau-r-new) :is(input[type=text],input[type=date],textarea){font:inherit;padding:6px 10px;border:1px solid var(--tn-line);border-radius:8px;background:transparent;color:inherit;width:100%;max-width:640px;}',
        '#iau-releases-root .iau-r-link{background:none;border:0;padding:0;font:inherit;color:var(--tn-accent);cursor:pointer;text-align:left;}',
        '#iau-releases-root .iau-r-link:hover{text-decoration:underline;}',
        '#iau-releases-root .iau-r-scroll{overflow-x:auto;}',
        '#iau-releases-root td.num,#iau-releases-root th.num{text-align:right;}'
    ].join('\n');

    /* ---------- Pure helpers (tested in node) ---------- */

    function plural(count, one, many) { return count + ' ' + (count === 1 ? one : many || one + 's'); }

    /** "2 errors, 1 warning" or "No problems found". */
    function countText(counts) {
        var parts = [];
        if (counts.error) parts.push(plural(counts.error, 'error'));
        if (counts.warning) parts.push(plural(counts.warning, 'warning'));
        if (counts.info) parts.push(counts.info + ' for review');
        return parts.length ? parts.join(', ') : 'No problems found';
    }

    function sortFindings(findings) {
        return findings.slice().sort(function(a, b) { return levelOf(a).order - levelOf(b).order; });
    }

    /** A level this version of the page does not know is shown for review. */
    function levelOf(finding) { return LEVELS[finding.level] || LEVELS.info; }

    /** A move takes this many changes at most (the server ignores the rest). */
    var MAX_MOVED = 100;
    /**
     * What a move did: how many of the chosen changes ({ sysId, name }) moved, and which did not.
     * A change the server gives no reason for was not found by it, or not open to the user.
     */
    function moveText(chosen, result) {
        var left = chosen.slice(0, MAX_MOVED).filter(function(u) { return result.movedIds.indexOf(u.sysId) < 0; });
        var named = left.slice(0, 10).map(function(u) {
            var skipped = result.skipped.filter(function(s) { return s.name === u.name; })[0];
            return u.name + ' (' + (skipped ? skipped.reason : 'not found, or you may not change it') + ')';
        });
        return result.movedIds.length + ' of ' + plural(chosen.length, 'chosen change') + ' moved.'
            + (left.length ? ' Not moved: ' + named.join(', ') + (left.length > named.length ? ' and ' + (left.length - named.length) + ' more' : '') + '.' : '')
            + (chosen.length > MAX_MOVED ? ' Only the first ' + MAX_MOVED + ' were sent; repeat for the rest.' : '');
    }

    /**
     * What a retrieved batch means for the person about to commit it. The fingerprint is in the
     * batch itself, so a match shows that the contents are complete, not who approved them.
     */
    function incomingVerdict(batch) {
        if (batch.problem) return { level: 'error', label: 'Not checked', text: 'Cannot be checked: ' + batch.problem };
        if (batch.matches) {
            return {
                level: 'ok', label: 'Matches',
                text: 'The contents match the fingerprint in the batch. ' + (batch.state === 'committed' ? 'It is committed.' : 'Compare the number, the approver and the fingerprint with the release on the source instance, then preview and commit the batch as one.')
            };
        }
        var counts = batch.sets !== batch.expectedSets || batch.updates !== batch.expectedUpdates;
        return {
            level: 'error', label: 'Differs',
            text: 'The contents do not match the fingerprint in the batch' + (counts ? ': ' + plural(batch.updates, 'change') + ' in ' + plural(batch.sets, 'update set') + ', submitted were ' + batch.expectedUpdates + ' in ' + batch.expectedSets : ': a change has different contents')
                + '. Do not commit it. Delete the retrieved batch and retrieve it again; if it still differs, tell the release manager.'
        };
    }

    /**
     * The scripts in an update's XML, or null when it cannot be read, with what the code check needs to know about them (when a
     * business rule runs, the type of a client script). The parser is given, so node can test this.
     */
    function scriptsOfPayload(payload, parse) {
        var doc = String(payload || '').trim() ? parse(payload) : null;
        // A browser reports broken XML inside the document, next to what it could still read.
        if (!doc || !doc.documentElement || doc.querySelector('parsererror')) return null;
        var record = doc.querySelector('record_update > *');
        var table = record ? diagnostics.scriptTableOf(record.nodeName) : '';
        var definition = diagnostics.SCRIPT_TABLES[table];
        if (!definition || record.getAttribute('action') === 'DELETE') return [];
        var valueOf = function(field) {
            var node = Array.prototype.find.call(record.children, function(c) { return c.nodeName === field; });
            return node ? node.textContent : '';
        };
        return definition.fields.map(function(f) {
            return { table: table, kind: diagnostics.scriptKind(table, f, valueOf('client')), field: f.field, code: valueOf(f.field), when: valueOf('when'), type: valueOf('type') };
        }).filter(function(s) { return s.code.trim(); });
    }

    /* ---------- Server ---------- */

    /**
     * Settles only while the view that asked is still shown. What waits for an answer in a view
     * that was left just stops: it draws nothing and says nothing over the new view.
     */
    function whileShown(promise) {
        var view = page.view;
        return new Promise(function(resolve, reject) {
            promise.then(function(value) { if (view === page.view) resolve(value); }, function(error) { if (view === page.view) reject(error); });
        });
    }

    /** shape: what the page needs of the answer, see checkAnswer in the Diagnostics script. */
    function get(path, shape) { return whileShown(ui.getJson(API + path).then(function(r) { return ui.checkAnswer(r.result, shape); })); }
    var CHECK = { counts: { error: 'number', warning: 'number', info: 'number' }, updates: 'number', sets: 'number', findings: [{ title: 'string', records: [] }] };
    var RELEASE = { sysId: 'string', number: 'string', name: 'string', state: 'string', createdBy: 'string', createdOn: 'string', 'editedBy?': [], items: [{ updateSet: 'string' }], may: { remove: [] }, 'check?': CHECK };
    var UPDATE_SETS = { sets: [{ sysId: 'string', name: 'string' }] };
    var BATCH = { sysId: 'string', name: 'string', stateLabel: 'string', retrievedOn: 'string' };

    /** RELEASE with more fields. */
    function releaseWith(more) {
        var shape = {};
        [RELEASE, more].forEach(function(part) { Object.keys(part).forEach(function(k) { shape[k] = part[k]; }); });
        return shape;
    }

    /** Not tied to the view: a change that was made or refused is told wherever the reader is. */
    function post(path, body, shape) { return ui.sendJson('POST', API + path, body || {}).then(function(result) { return ui.checkAnswer(result, shape); }); }

    /* ---------- Page ---------- */

    /** view: the container of what is shown now, a new one each time. */
    var page = { config: null, panel: null, view: null, live: null, show: null };

    function say(text, isError) {
        if (!page.live) return;
        page.live.textContent = text || '';
        page.live.className = 'iau-d-status' + (isError ? ' iau-d-error' : '');
    }

    /** Runs a server call with the button off, and shows what went wrong. */
    function run(button, busyText, job) {
        if (button) button.disabled = true;
        say(busyText);
        return job().catch(function(error) {
            say(error.message, true);
        }).then(function(result) {
            if (button && button.isConnected) button.disabled = false;
            return result;
        });
    }

    /** Reads something and draws it in place of "Loading...", which also goes when reading fails. */
    function loadInto(output, path, shape, draw) {
        output.appendChild(h('div', { class: 'iau-d-empty' }, 'Loading...'));
        return run(null, '', function() {
            return get(path, shape).then(function(result) {
                output.textContent = '';
                draw(result);
            }, function(error) {
                output.textContent = '';
                throw error;
            });
        });
    }

    function button(label, onclick, options) {
        var o = options || {};
        return h('button', { type: 'button', class: 'iau-d-btn' + (o.primary ? ' primary' : '') + (o.small ? ' small' : ''), disabled: o.disabled, title: o.title, 'data-iau-r': o.id, onclick: onclick }, label);
    }

    function linkButton(label, onclick, id) {
        return h('button', { type: 'button', class: 'iau-r-link', 'data-iau-r': id, onclick: onclick }, label);
    }

    function statePill(state) {
        var s = STATES[state] || { label: state, pill: 'reads' };
        return h('span', { class: 'iau-d-pill ' + s.pill, 'data-iau-r-state': state }, s.label);
    }

    /** @param {Element} [body] A table body to fill later, instead of rows. */
    function table(headers, rows, body) {
        return h('div', { class: 'iau-r-scroll' }, h('table', { class: 'iau-d-table' },
            h('thead', {}, h('tr', {}, headers.map(function(t) { return h('th', { scope: 'col' }, t); }))),
            body || h('tbody', {}, rows)));
    }

    function facts(pairs) {
        return h('dl', { class: 'iau-r-facts' }, pairs.filter(function(p) { return p[1]; }).map(function(p) { return [h('dt', {}, p[0]), h('dd', {}, p[1])]; }));
    }

    /** Puts a node in the ask area: one question at a time, focus inside, Escape closes it. */
    function ask(area, content, focus) {
        area.textContent = '';
        area.appendChild(content);
        content.addEventListener('keydown', function(event) {
            if (event.key === 'Escape') { event.stopPropagation(); area.textContent = ''; }
        });
        if (focus) focus.focus();
    }

    /** Asks for a reason, then runs the action. */
    function askReason(area, options, job) {
        var input = h('textarea', { rows: '2', maxlength: '300', required: options.required, 'data-iau-r': 'reason' });
        var go = button(options.confirm, function() {
            if (options.required && input.value.trim().length < 10) {
                say('Give a reason of at least 10 characters. It is kept in the audit log.', true);
                input.focus();
                return;
            }
            job(input.value.trim(), go);
        }, { primary: true, id: 'reason-ok' });
        ask(area, h('div', { class: 'iau-r-ask', role: 'group', 'aria-label': options.title },
            h('h3', { style: 'margin:0 0 6px;font-size:15px;' }, options.title),
            options.text ? h('p', { style: 'margin:0 0 10px;' }, options.text) : null,
            h('label', {}, options.required ? 'Reason' : 'Reason (optional)', input),
            h('div', { class: 'iau-d-bar', style: 'margin:0;' }, go, button('Close', function() { area.textContent = ''; }))), input);
    }

    /* ---------- Releases ---------- */

    function renderReleases(panel, params) {
        var id = params.get('id');
        if (SYS_ID.test(id || '')) { openRelease(panel, id); return; }
        var roles = page.config.roles;
        var form = h('div', {});
        var output = h('div', {});
        panel.appendChild(h('div', { class: 'iau-d-bar' },
            roles.releaseManager ? button('New release', function() { releaseForm(form, null); }, { primary: true, id: 'new' }) : h('span', { class: 'iau-d-meta' }, 'A release manager creates releases (role x_iau_app.release_manager).')));
        panel.appendChild(form);
        panel.appendChild(output);
        loadInto(output, '/releases', { releases: [{ sysId: 'string', number: 'string', name: 'string', state: 'string' }] }, function(result) {
            if (!result.releases.length) {
                output.appendChild(h('div', { class: 'iau-d-empty', 'data-iau-r': 'empty' }, 'No releases yet. A release is a parent update set: add the update sets you committed here, have it approved, then retrieve and commit it in production as one.'));
                return;
            }
            output.appendChild(table(['Release', 'State', 'Update sets', 'Planned for', 'Change', 'Created by'], result.releases.map(function(r) {
                return h('tr', { 'data-iau-r-release': r.sysId },
                    h('td', {}, linkButton(r.number + ' ' + r.name, function() { go('releases', { id: r.sysId }); })),
                    h('td', {}, statePill(r.state)), h('td', {}, String(r.sets)), h('td', {}, r.targetDate), h('td', {}, r.change), h('td', {}, r.createdBy));
            })));
        });
    }

    function releaseForm(area, release, done) {
        var name = h('input', { type: 'text', maxlength: '80', required: true, value: release ? release.name : '', 'data-iau-r': 'name' });
        var date = h('input', { type: 'date', value: release ? release.targetDate : '', 'data-iau-r': 'date' });
        var change = h('input', { type: 'text', maxlength: '40', value: release ? release.change : '', placeholder: 'CHG0000001', 'data-iau-r': 'change' });
        var text = h('textarea', { rows: '3', maxlength: '300', 'data-iau-r': 'description' });
        text.value = release ? release.description : '';
        var save = button(release ? 'Save' : 'Create release', function() {
            run(save, 'Saving...', function() {
                var body = { name: name.value, targetDate: date.value, change: change.value, description: text.value };
                return post(release ? '/releases/' + release.sysId + '/update' : '/releases', body, RELEASE).then(function(saved) {
                    area.textContent = '';
                    say(release ? 'Saved.' : saved.number + ' was created, with its parent update set.');
                    if (done) {
                        done(saved);
                    } else if (area.isConnected) {
                        go('releases', { id: saved.sysId }, true);
                    }
                });
            });
        }, { primary: true, id: 'save' });
        ask(area, h('div', { class: 'iau-d-card plain iau-r-new' },
            h('label', {}, 'Name', name), h('label', {}, 'Planned for', date),
            h('label', {}, 'Change request' + (page.config.policy.requireChange ? ' (required, approved)' : ''), change),
            h('label', {}, 'Description', text),
            h('div', { class: 'iau-d-bar', style: 'margin:0;' }, save, button('Close', function() { area.textContent = ''; }))), name);
    }

    function openRelease(panel, id) {
        var output = h('div', {});
        panel.appendChild(h('div', { class: 'iau-d-bar' }, linkButton('‹ All releases', function() { go('releases'); }, 'back')));
        panel.appendChild(output);
        loadInto(output, '/releases/' + id, RELEASE, function(r) { drawRelease(output, r); });
    }

    function drawRelease(output, r) {
        output.textContent = '';
        var area = h('div', {});
        var redraw = function(next) { drawRelease(output, next); };
        /** Sends an action and draws the release it returns. */
        var act = function(action, body, busy, doneText) {
            return function(reason, trigger) {
                return run(trigger, busy, function() {
                    var send = {};
                    Object.keys(body || {}).forEach(function(k) { send[k] = body[k]; });
                    send.reason = reason || '';
                    return post('/releases/' + r.sysId + '/' + action, send, action === 'check' ? releaseWith({ check: CHECK }) : RELEASE).then(function(next) {
                        redraw(next);
                        say(next.warning || (typeof doneText === 'function' ? doneText(next) : doneText), !!next.warning);
                    });
                });
            };
        };
        var may = r.may;
        var strict = page.config.policy.requireReason;

        output.appendChild(h('div', { class: 'iau-d-head' }, h('h2', { style: 'font-size:18px;margin:0;' }, r.number + ' ' + r.name), statePill(r.state)));
        if (r.state !== 'cancelled') {
            var at = STEPS.map(function(s) { return s[0]; }).indexOf(r.state);
            output.appendChild(h('ol', { class: 'iau-r-steps', 'aria-label': 'Progress' }, STEPS.map(function(s, i) {
                return h('li', { class: i < at ? 'done' : '', 'aria-current': i === at ? 'step' : null }, s[1]);
            })));
        }
        output.appendChild(facts([
            ['Description', r.description], ['Planned for', r.targetDate], ['Change request', r.change],
            ['Parent update set', r.updateSet ? ui.link('Open the batch', ui.recordLink('sys_update_set', r.updateSet)) : ''],
            ['Created', r.createdBy + ', ' + r.createdOn + ' UTC'],
            ['Edited by', (r.editedBy || []).join(', ')],
            ['Submitted', r.submittedBy ? r.submittedBy + ', ' + r.submittedOn + ' UTC' : ''],
            ['Approved', r.approvedBy ? r.approvedBy + ', ' + r.approvedOn + ' UTC' : ''],
            ['Deployed', r.deployedBy ? r.deployedBy + ', ' + r.deployedOn + ' UTC' : ''],
            ['Last reason', r.note], ['Fingerprint', r.hash ? h('span', { class: 'iau-r-hash', 'data-iau-r': 'hash' }, r.hash) : '']
        ]));

        output.appendChild(h('div', { class: 'iau-d-bar', 'data-iau-r': 'actions' },
            may.add ? button('Add update sets', function() { pickSets(area, r, redraw); }, { primary: !r.items.length, id: 'add' }) : null,
            may.check ? button('Run the check', function(event) { act('check', {}, 'Checking the contents...', function(next) { return 'Check done. ' + countText(next.check.counts) + '.'; })('', event.currentTarget); }, { id: 'check' }) : null,
            r.items.length && may.check ? button('Check the code', function(event) { checkCodeOf(event.currentTarget, codeOutput, r.items.map(function(i) { return i.updateSet; })); }, { id: 'code' }) : null,
            may.submit ? button('Submit for approval', function() {
                askReason(area, { title: 'Submit ' + r.number + ' for approval', text: 'The contents are checked and fixed. Nobody can add or remove an update set until it is returned.', confirm: 'Submit' }, act('submit', {}, 'Checking and submitting...', 'Submitted. Somebody who had no part in it can approve it now.'));
            }, { primary: true, id: 'submit' }) : null,
            may.approve ? button('Approve', function() {
                askReason(area, { title: 'Approve ' + r.number, text: 'You approve exactly these ' + plural(r.items.length, 'update set') + '. The parent is completed, so production can retrieve the batch.', confirm: 'Approve', required: strict }, act('approve', {}, 'Comparing the contents and approving...', 'Approved. In production: retrieve completed update sets from this instance, then open the Production tab there.'));
            }, { primary: true, id: 'approve', disabled: !!may.approveProblem, title: may.approveProblem }) : null,
            may.deploy ? button('Mark as deployed', function() {
                askReason(area, { title: 'Mark ' + r.number + ' as deployed', text: 'Do this once production committed the batch. It cannot be undone.', confirm: 'Mark as deployed', required: strict }, act('deploy', {}, 'Saving...', 'Marked as deployed.'));
            }, { primary: true, id: 'deploy' }) : null,
            may.edit ? button('Edit', function() { releaseForm(area, r, redraw); }, { id: 'edit' }) : null,
            may.reopen ? button('Return to open', function() {
                askReason(area, { title: 'Return ' + r.number + ' to open', text: 'The approval, if any, is withdrawn and the contents can change again.', confirm: 'Return to open', required: true }, act('reopen', {}, 'Returning...', 'The release is open again.'));
            }, { id: 'reopen' }) : null,
            may.cancel ? button('Cancel the release', function() {
                askReason(area, { title: 'Cancel ' + r.number, text: 'Its update sets become free for another release, and the parent update set is ignored. It cannot be undone.', confirm: 'Cancel the release', required: true }, act('cancel', {}, 'Cancelling...', 'The release is cancelled.'));
            }, { id: 'cancel' }) : null));
        if (may.approveProblem) output.appendChild(h('p', { class: 'iau-d-note', 'data-iau-r': 'duty' }, may.approveProblem));
        output.appendChild(area);

        if (r.state === 'approved') {
            output.appendChild(h('div', { class: 'iau-d-card plain', 'data-iau-r': 'next' }, h('h4', { style: 'margin-top:0;' }, 'In production'),
                h('ol', { style: 'margin:0;padding-left:20px;' },
                    h('li', {}, 'Open the update source of this instance and select Retrieve Completed Update Sets.'),
                    h('li', {}, 'Open this page there, Production tab: it compares the batch with the fingerprint in it. Check that the number, the approver and the fingerprint are the ones shown here.'),
                    h('li', {}, 'Open the batch, preview it, solve the problems it shows, and commit the batch.'),
                    h('li', {}, 'Come back here and mark the release as deployed.'))));
        }

        output.appendChild(h('h2', { class: 'iau-d-section' }, 'Update sets (' + r.items.length + ')'));
        output.appendChild(r.items.length ? table(['Update set', 'Added by', ''], r.items.map(function(i) {
            return h('tr', { 'data-iau-r-item': i.updateSet },
                h('td', {}, ui.link(i.name, ui.recordLink('sys_update_set', i.updateSet))), h('td', {}, i.addedBy),
                h('td', {}, may.remove.indexOf(i.updateSet) > -1 ? button('Remove', function(event) {
                    var remove = act('remove', { updateSet: i.updateSet }, 'Removing...', i.name + ' was removed.');
                    if (strict) {
                        askReason(area, { title: 'Remove ' + i.name, confirm: 'Remove', required: true }, remove);
                    } else {
                        remove('', event.currentTarget);
                    }
                }, { small: true, title: 'Take ' + i.name + ' out of the release' }) : null));
        })) : h('div', { class: 'iau-d-empty' }, 'Nothing yet. Add the update sets that were committed on this instance.'));

        if (r.check) drawCheck(output, r.check, r.hash);
        var codeOutput = h('div', { 'data-iau-r': 'code-output' });
        output.appendChild(codeOutput);
    }

    function drawCheck(output, check, approvedHash) {
        output.appendChild(h('h2', { class: 'iau-d-section', 'data-iau-r': 'check-title' }, 'Release check: ' + countText(check.counts)));
        output.appendChild(h('p', { class: 'iau-d-note' }, plural(check.updates, 'change') + ' in ' + plural(check.sets, 'update set') + (check.on ? ', checked by ' + check.by + ' on ' + check.on + ' UTC' : '') + '.'));
        if (approvedHash && check.hash && check.hash !== approvedHash) output.appendChild(h('p', { class: 'iau-d-status iau-d-error' }, 'The contents are no longer the ones that were submitted.'));
        sortFindings(check.findings).forEach(function(f) { output.appendChild(findingCard(f)); });
    }

    function findingCard(f) {
        return h('div', { class: 'iau-d-card ' + f.level, 'data-iau-r-finding': f.rule },
            h('div', { class: 'iau-d-head' }, h('span', { class: 'iau-d-pill ' + f.level }, levelOf(f).label), h('h3', {}, f.title), f.rule === 'not_all_compared' ? null : h('span', { class: 'iau-d-meta' }, String(f.count))), // its count is not a number of records
            h('div', {}, f.fix),
            h('ul', {}, f.records.map(function(r) { return h('li', {}, r); }), f.count > f.records.length ? h('li', { class: 'iau-d-meta' }, 'and ' + (f.count - f.records.length) + ' more') : null));
    }

    /** The list of update sets that can join, with a filter and check boxes. */
    function pickSets(area, r, redraw) {
        var filter = h('input', { type: 'text', 'aria-label': 'Filter by name', placeholder: 'Filter by name', 'data-iau-r': 'filter' });
        var list = h('div', {});
        var chosen = {};
        var add = button('Add', function() {
            run(add, 'Adding...', function() {
                return post('/releases/' + r.sysId + '/add', { updateSets: Object.keys(chosen) }, releaseWith({ added: [], skipped: [{}] })).then(function(next) {
                    redraw(next);
                    say((next.added.length ? 'Added ' + next.added.join(', ') + '.' : 'Nothing was added.') + (next.skipped.length ? ' Left out: ' + next.skipped.map(function(s) { return s.name + ' (' + s.reason + ')'; }).join(' ') : ''), next.skipped.length > 0);
                });
            });
        }, { primary: true, disabled: true, id: 'add-ok' });
        var refresh = function() {
            var count = Object.keys(chosen).length;
            add.disabled = !count;
            add.textContent = count ? 'Add ' + plural(count, 'update set') : 'Add';
        };
        var latest = 0;
        var load = function() {
            var mine = ++latest;
            run(null, 'Looking for update sets...', function() {
                return get('/release_candidates?text=' + encodeURIComponent(filter.value.trim()), UPDATE_SETS).then(function(result) {
                    if (mine !== latest) return; // a newer search is on its way
                    say('');
                    list.textContent = '';
                    if (!result.sets.length) {
                        list.appendChild(h('div', { class: 'iau-d-empty' }, result.localAllowed ? 'No free, completed update sets.' : 'No free update sets that were committed here from another instance.'));
                        return;
                    }
                    list.appendChild(table(['', 'Update set', 'Application', 'By', 'On (UTC)'], result.sets.map(function(s) {
                        var box = h('input', { type: 'checkbox', 'aria-label': 'Add ' + s.name, 'data-iau-r-candidate': s.sysId });
                        box.checked = !!chosen[s.sysId];
                        box.addEventListener('change', function() {
                            if (box.checked) {
                                chosen[s.sysId] = true;
                            } else {
                                delete chosen[s.sysId];
                            }
                            refresh();
                        });
                        return h('tr', {}, h('td', {}, box), h('td', {}, s.name, s.committed ? null : h('span', { class: 'iau-d-meta' }, ' made here'), s.description ? h('div', { class: 'iau-d-meta' }, s.description) : null), h('td', {}, s.application), h('td', {}, s.by), h('td', {}, s.on));
                    })));
                });
            });
        };
        var timer = 0;
        filter.addEventListener('input', function() { window.clearTimeout(timer); timer = window.setTimeout(load, 250); });
        ask(area, h('div', { class: 'iau-r-ask', role: 'group', 'aria-label': 'Add update sets' }, h('div', { class: 'iau-d-bar' }, filter, add, button('Close', function() { area.textContent = ''; })), list), filter);
        load();
    }

    var MAX_CODE_CHANGES = 1000;
    /** The Diagnostics code check on every script of these update sets, with the reader's own access. */
    function checkCodeOf(trigger, output, setIds) {
        output.textContent = '';
        run(trigger, 'Reading the scripts...', function() {
            return whileShown(ui.readTable('sys_update_xml', 'update_setIN' + setIds.join(','), 'name,target_name,type,payload,application', MAX_CODE_CHANGES)).then(function(rows) {
                var scripts = [];
                var leftOut = 0;
                var unread = 0;
                rows.forEach(function(row) {
                    var found = scriptsOfPayload(row.payload, function(xml) { return new DOMParser().parseFromString(xml, 'text/xml'); });
                    if (!found) { unread++; return; }
                    found.forEach(function(s) {
                        if (diagnostics.leftOutReason(s.table, s.code)) { leftOut++; return; }
                        s.name = (row.type ? row.type + ': ' : '') + (row.target_name || row.name);
                        s.scope = row.application || 'global';
                        scripts.push(s);
                    });
                });
                var results = [];
                // One at a time: a release can hold hundreds of scripts, and the page must stay usable.
                return scripts.reduce(function(before, s, i) {
                    return before.then(function() {
                        if (i % 10 === 0) say('Checking script ' + (i + 1) + ' of ' + scripts.length + '...');
                        return whileShown(diagnostics.checkCode(s.code, { kind: s.kind, table: s.table, when: s.when, type: s.type, scope: s.scope, scoped: s.scope !== 'global' })).then(function(findings) {
                            var kept = findings.filter(function(f) { return f.severity !== 'info'; });
                            if (kept.length) results.push({ script: s, findings: kept });
                        });
                    });
                }, Promise.resolve()).then(function() {
                    var gaps = [];
                    if (!rows.length) gaps.push('No changes could be read: reading them needs access to customer updates.');
                    if (unread) gaps.push(unread + ' of ' + plural(rows.length, 'change') + ' could not be read.');
                    if (rows.length >= MAX_CODE_CHANGES) gaps.push('Only the first ' + MAX_CODE_CHANGES + ' changes were read.');
                    var errors = results.reduce(function(n, r) { return n + r.findings.filter(function(f) { return f.severity === 'error'; }).length; }, 0);
                    var all = results.reduce(function(n, r) { return n + r.findings.length; }, 0);
                    output.appendChild(h('h2', { class: 'iau-d-section' }, 'Code check: ' + (gaps.length ? 'not complete' + (all ? ', ' : '') : '') + (all ? countText({ error: errors, warning: all - errors }) : gaps.length ? '' : 'No problems found')));
                    if (gaps.length) output.appendChild(h('p', { class: 'iau-d-note', 'data-iau-r': 'code-gaps' }, gaps.join(' ')));
                    results.forEach(function(r) {
                        output.appendChild(h('details', { class: 'iau-d-more', open: r.findings.some(function(f) { return f.severity === 'error'; }) }, h('summary', {}, r.script.name + ' (' + r.script.field + '): ' + r.findings.length),
                            r.findings.map(function(f) {
                                return h('div', { class: 'iau-d-card ' + f.severity }, h('div', { class: 'iau-d-head' }, h('span', { class: 'iau-d-pill ' + f.severity }, f.severity === 'error' ? 'Error' : 'Warning'), h('h3', {}, f.title), h('span', { class: 'iau-d-meta' }, 'line ' + f.line)), h('div', {}, f.fix));
                            })));
                    });
                    say(plural(scripts.length, 'script') + ' checked.' + (leftOut ? ' Left out: ' + leftOut + ' bundled or generated.' : '') + (gaps.length ? ' Not complete: ' + gaps.join(' ') : ''), gaps.length > 0);
                });
            });
        });
    }

    /* ---------- Update sets ---------- */

    function renderUpdateSets(panel, params) {
        var checkId = params.get('check');
        if (SYS_ID.test(checkId || '')) { renderSetCheck(panel, checkId); return; }
        var everybody = h('input', { type: 'checkbox', 'data-iau-r': 'everybody' });
        everybody.checked = params.get('all') === 'true';
        var area = h('div', {});
        var output = h('div', {});
        var manager = page.config.roles.admin && page.config.hasPowerRole;
        if (!manager) {
            panel.appendChild(h('div', { class: 'iau-d-empty' }, 'Managing update sets needs the admin and x_iau_app.power roles.'));
            return;
        }
        var latest = 0;
        var load = function() {
            var mine = ++latest;
            return run(null, 'Loading...', function() {
                return get('/update_sets' + (everybody.checked ? '?all=true' : ''), UPDATE_SETS).then(function(result) {
                    if (mine !== latest) return; // the box changed again: that list is on its way
                    say('');
                    drawSets(output, area, result.sets, load);
                });
            });
        };
        everybody.addEventListener('change', load);
        panel.appendChild(h('div', { class: 'iau-d-bar' }, button('New update set', function() { newSet(area, load); }, { primary: true, id: 'set-new' }), h('label', {}, everybody, 'Everybody\'s')));
        panel.appendChild(area);
        panel.appendChild(output);
        load();
    }

    /** What the answers to the changes of an update set must have, where a message needs it. */
    var CHANGED_SET = { create: { name: 'string' }, move: { movedIds: ['string'], skipped: [{}] } };
    /** Sends a change, reloads the list, then shows the message (the reload clears the line). */
    function changeSet(trigger, action, body, text, load) {
        return run(trigger, 'Saving...', function() {
            return post('/update_sets/' + action, body, CHANGED_SET[action] || {}).then(function(result) {
                return load().then(function() { say(typeof text === 'function' ? text(result) : text); return result; });
            });
        });
    }

    function newSet(area, load) {
        var name = h('input', { type: 'text', maxlength: '80', 'data-iau-r': 'set-name' });
        var scope = h('select', { 'data-iau-r': 'set-scope' }, h('option', { value: 'global' }, 'Global'));
        ui.readTable('sys_scope', 'active=true^scope!=global^sys_class_name=sys_app^ORDERBYname', 'sys_id,name', 300).then(function(rows) {
            rows.forEach(function(r) { scope.appendChild(h('option', { value: r.sys_id }, r.name)); });
        }, function() { /* only Global can be chosen */ });
        var save = button('Create', function() {
            changeSet(save, 'create', { name: name.value, application: scope.value }, function(result) { return '"' + result.name + '" was created.'; }, load).then(function(result) { if (result) area.textContent = ''; });
        }, { primary: true, id: 'set-save' });
        ask(area, h('div', { class: 'iau-r-ask' }, h('label', {}, 'Name', name), h('label', {}, 'Application', h('span', { class: 'iau-d-field' }, scope)), h('div', { class: 'iau-d-bar', style: 'margin:0;' }, save, button('Close', function() { area.textContent = ''; }))), name);
    }

    function drawSets(output, area, sets, load) {
        output.textContent = '';
        if (!sets.length) { output.appendChild(h('div', { class: 'iau-d-empty' }, 'No open update sets.')); return; }
        output.appendChild(table(['Update set', 'Application', 'Changes', 'By', 'Updated (UTC)', ''], sets.map(function(s) {
            return h('tr', { 'data-iau-r-set': s.sysId },
                h('td', {}, linkButton(s.name, function() { showUpdates(area, s, sets, load); }), s.isDefault ? h('span', { class: 'iau-d-pill warning', style: 'margin-left:6px;' }, 'Default') : null, s.parent ? h('div', { class: 'iau-d-meta' }, 'in ' + s.parent) : null),
                h('td', {}, s.application), h('td', {}, String(s.changes)), h('td', {}, s.by), h('td', {}, s.on),
                h('td', {}, h('div', { class: 'iau-d-bar', style: 'margin:0;flex-wrap:nowrap;' },
                    button('Check', function() { go('sets', { check: s.sysId }); }, { small: true, id: 'set-check' }),
                    s.isDefault ? null : button('Rename', function() {
                        var name = h('input', { type: 'text', maxlength: '80', value: s.name, 'data-iau-r': 'set-rename' });
                        var save = button('Rename', function() { changeSet(save, 'rename', { sysId: s.sysId, name: name.value }, 'Renamed.', load).then(function(result) { if (result) area.textContent = ''; }); }, { primary: true, id: 'set-rename-ok' });
                        ask(area, h('div', { class: 'iau-r-ask' }, h('label', {}, 'New name of "' + s.name + '"', name), h('div', { class: 'iau-d-bar', style: 'margin:0;' }, save, button('Close', function() { area.textContent = ''; }))), name);
                    }, { small: true, id: 'set-rename-open' }),
                    s.isDefault ? null : button('Complete', function() {
                        var yes = button('Complete it', function() { changeSet(yes, 'complete', { sysId: s.sysId }, '"' + s.name + '" is complete.', load).then(function(result) { if (result) area.textContent = ''; }); }, { primary: true, id: 'set-complete-ok' });
                        ask(area, h('div', { class: 'iau-r-ask' }, h('p', { style: 'margin:0 0 10px;' }, 'Complete "' + s.name + '" with ' + plural(s.changes, 'change') + '? Other instances can retrieve it then. Run the check first if you have not.'), h('div', { class: 'iau-d-bar', style: 'margin:0;' }, yes, button('Close', function() { area.textContent = ''; }))), yes);
                    }, { small: true, id: 'set-complete' }))));
        })));
    }

    /** The changes of a set, to move them to another one of their application (not always the one of the set). */
    function showUpdates(area, set, sets, load) {
        run(null, 'Loading the changes...', function() {
            return get('/update_sets?updates=' + set.sysId, { updates: [{ sysId: 'string' }] }).then(function(result) {
                say('');
                var applications = result.updates.map(function(u) { return u.application; });
                var targets = sets.filter(function(s) { return s.sysId !== set.sysId && applications.indexOf(s.applicationId) > -1; });
                var target = h('select', { 'aria-label': 'Move to', 'data-iau-r': 'move-to' }, targets.map(function(t) { return h('option', { value: t.sysId }, t.name + (t.applicationId === set.applicationId ? '' : ' (' + t.application + ')')); }));
                var boxes = [];
                var move = button('Move the selected changes', function() {
                    var chosen = result.updates.filter(function(u, i) { return boxes[i].checked; });
                    if (!chosen.length) { say('Select the changes to move.', true); return; }
                    changeSet(move, 'move', { sysId: target.value, updates: chosen.slice(0, MAX_MOVED).map(function(u) { return u.sysId; }) }, function(moved) {
                        return moveText(chosen, moved);
                    }, load).then(function(r) { if (r) area.textContent = ''; });
                }, { primary: true, id: 'move-ok' });
                var all = h('input', { type: 'checkbox', 'aria-label': 'Select every change' });
                all.addEventListener('change', function() { boxes.forEach(function(b) { b.checked = all.checked; }); });
                ask(area, h('div', { class: 'iau-r-ask', role: 'group', 'aria-label': 'Changes of ' + set.name },
                    h('div', { class: 'iau-d-bar' }, h('strong', {}, set.name + ': ' + plural(result.updates.length, 'change') + (result.updates.length >= result.limit ? ' (the newest ' + result.limit + ')' : '')),
                        targets.length ? [h('label', {}, 'Move to', target), move] : h('span', { class: 'iau-d-meta' }, 'No other open update set of their application to move them to.'),
                        button('Close', function() { area.textContent = ''; })),
                    result.updates.length ? table([targets.length ? all : '', 'Type', 'Name', 'Action', 'By', 'On (UTC)'], result.updates.map(function(u) {
                        var box = targets.length ? h('input', { type: 'checkbox', value: u.sysId, 'aria-label': 'Select ' + (u.target || u.name) }) : null;
                        if (box) boxes.push(box);
                        return h('tr', {}, h('td', {}, box), h('td', {}, u.type), h('td', {}, ui.link(u.target || u.name, ui.recordLink('sys_update_xml', u.sysId))), h('td', {}, u.action === 'DELETE' ? 'Delete' : 'Update'), h('td', {}, u.by), h('td', {}, u.on));
                    })) : h('div', { class: 'iau-d-empty' }, 'No changes.')), null);
                area.scrollIntoView({ block: 'nearest' });
            });
        });
    }

    function renderSetCheck(panel, id) {
        var output = h('div', {});
        var code = h('div', {});
        panel.appendChild(h('div', { class: 'iau-d-bar' }, linkButton('‹ Update sets', function() { go('sets'); }, 'back'),
            button('Check the code', function(event) { checkCodeOf(event.currentTarget, code, [id]); }, { id: 'code' })));
        panel.appendChild(output);
        panel.appendChild(code);
        run(null, 'Checking the update set...', function() {
            return get('/update_sets?check=' + id, CHECK).then(function(r) {
                say('');
                output.appendChild(h('h2', { style: 'font-size:18px;margin:0;' }, ui.link(r.name, ui.recordLink('sys_update_set', r.sysId)), ' ', h('span', { class: 'iau-d-meta' }, r.state)));
                drawCheck(output, r);
            });
        });
    }

    /* ---------- Production ---------- */

    /** The list at once, then the batches compared one after another: each one reads all its contents. */
    function renderProduction(panel) {
        var output = h('div', {});
        panel.appendChild(h('p', { class: 'iau-d-note' }, 'On the instance that receives a release: retrieve completed update sets from the source first. Each batch is compared, change by change, with the fingerprint in its description.'));
        panel.appendChild(output);
        run(null, 'Reading the retrieved batches...', function() {
            return get('/release_incoming', { batches: [BATCH] }).then(function(result) {
                say('');
                if (!result.batches.length) { output.appendChild(h('div', { class: 'iau-d-empty', 'data-iau-r': 'no-batches' }, 'No approved release was retrieved here.')); return; }
                if (result.proves) output.appendChild(h('p', { class: 'iau-d-note', 'data-iau-r': 'proves' }, result.proves));
                var cards = result.batches.map(function(batch) {
                    var card = h('div', {});
                    // The list already names what cannot be compared.
                    drawBatch(card, batch, batch.problem ? incomingVerdict(batch) : { level: 'reads', label: 'Comparing...', text: 'Comparing the contents with the fingerprint...', mark: 'comparing' });
                    output.appendChild(card);
                    return card;
                });
                return result.batches.reduce(function(before, batch, i) {
                    return batch.problem ? before : before.then(function() { return compareBatch(cards[i], batch); });
                }, Promise.resolve());
            });
        });
    }

    /** Compares one batch and shows the outcome, or why it failed, on its own card. */
    function compareBatch(card, batch) {
        return get('/release_incoming?batch=' + encodeURIComponent(batch.sysId), { batch: BATCH }).then(function(result) {
            drawBatch(card, result.batch, incomingVerdict(result.batch));
        }).catch(function(error) {
            drawBatch(card, batch, { level: 'error', label: 'Not compared', text: 'Could not compare it: ' + error.message, mark: 'failed' });
        });
    }

    /** @param {{ level: string, label: string, text: string, mark?: string }} verdict */
    function drawBatch(card, b, verdict) {
        card.textContent = '';
        card.className = 'iau-d-card ' + (verdict.level === 'error' ? 'error' : 'plain');
        card.setAttribute('data-iau-r-batch', verdict.mark || (b.matches ? 'match' : 'differs'));
        [
            h('div', { class: 'iau-d-head' }, h('span', { class: 'iau-d-pill ' + verdict.level }, verdict.label), h('h3', {}, b.name), h('span', { class: 'iau-d-meta' }, b.stateLabel + ', retrieved ' + b.retrievedOn + ' UTC')),
            h('div', {}, verdict.text),
            facts([
                ['Release', b.number],
                ['Approved', b.approvedBy ? b.approvedBy + (b.approvedOn ? ', ' + b.approvedOn + ' UTC' : '') : ''],
                ['Fingerprint', b.expectedHash ? h('span', { class: 'iau-r-hash' }, b.expectedHash) : '']
            ]),
            h('div', { class: 'iau-d-links' }, ui.link('Open the batch', ui.recordLink('sys_remote_update_set', b.sysId)))
        ].forEach(function(part) { card.appendChild(part); });
    }

    /* ---------- Audit log ---------- */

    function renderAudit(panel) {
        var body = h('tbody', {});
        var next = 0;
        var more = button('Older entries', function() { load(); }, { id: 'audit-more' });
        function load() {
            run(more, 'Loading...', function() {
                return get('/audit?page=' + next, { entries: [{ sysId: 'string', time: 'string' }] }).then(function(result) {
                    say(result.entries.length || next ? '' : 'No entries yet.');
                    next += 1;
                    result.entries.forEach(function(e) { body.appendChild(auditRow(e)); });
                    more.hidden = !result.more;
                });
            });
        }
        panel.appendChild(h('p', { class: 'iau-d-note' }, 'What was done with this app, from ServiceNow\'s application log. Nobody can edit or delete a log entry in ServiceNow, but the log is rotated: send it to your own archive if you must keep it longer.'));
        panel.appendChild(table(['Time (UTC)', 'User', 'Action', 'Name', 'Details'], [], body));
        panel.appendChild(more);
        load();
    }

    function auditRow(e) {
        return h('tr', { 'data-iau-r-entry': e.sysId },
            h('td', {}, ui.link(e.time, ui.recordLink('syslog_app_scope', e.sysId))), h('td', {}, e.user,
                e.realUser ? h('div', { class: 'iau-d-meta', 'data-iau-r': 'real-user' }, 'impersonated by ' + e.realUser) : null),
            h('td', {}, e.action,
                e.outcome !== 'done' ? h('span', { class: 'iau-d-pill error', style: 'margin-left:6px;' }, e.outcome) : null,
                e.source === 'browser' ? h('div', { class: 'iau-d-meta' }, 'reported by the browser') : null),
            h('td', {}, e.label), h('td', {}, h('span', { class: 'iau-d-meta', style: 'overflow-wrap:anywhere;' }, e.details)));
    }

    /* ---------- Shell ---------- */

    var TABS = [
        { id: 'releases', label: 'Releases', render: renderReleases },
        { id: 'sets', label: 'Update sets', render: renderUpdateSets },
        { id: 'production', label: 'Production', render: renderProduction, needs: function(r) { return r.releaseManager || r.releaseApprover; } },
        { id: 'audit', label: 'Audit log', render: renderAudit, needs: function(r) { return r.auditor; } }
    ];

    /** Shows a tab and puts it in the address, so a reload or a shared link opens the same view. */
    function go(tab, values, keepMessage) {
        var params = new URLSearchParams(values || {});
        params.set('tab', tab);
        window.history.pushState(null, '', window.location.pathname + '?' + params.toString());
        page.show(params, keepMessage);
    }

    function startPage() {
        var root = document.getElementById(ROOT_ID);
        if (!root || root.getAttribute('data-started')) return;
        root.setAttribute('data-started', '1');
        document.head.appendChild(h('style', {}, ui.STYLE.split('#iau-diagnostics-root').join('#' + ROOT_ID) + '\n' + EXTRA_STYLE));
        document.title = 'Releases | Instance Administrator Utilities';
        var theme = function() { root.setAttribute('data-iau-theme', ui.paletteTheme()); };
        theme();
        window.setTimeout(theme, 1500);

        var tablist = h('div', { class: 'iau-d-tabs', role: 'tablist', 'aria-label': 'Releases' });
        page.panel = h('div', { 'data-iau-d-panel': '', role: 'tabpanel', id: 'iau-r-panel' });
        page.live = h('div', { class: 'iau-d-status', role: 'status', 'aria-live': 'polite', 'data-iau-d-status': '' });
        root.appendChild(h('div', { class: 'iau-d-top' }, h('h1', {}, 'Releases'), h('span', { class: 'iau-d-meta' }, 'Instance Administrator Utilities')));
        root.appendChild(h('p', { class: 'iau-d-sub' }, 'Group committed update sets into one release, have it checked and approved, and commit it in production as one batch.'));
        root.appendChild(tablist);
        root.appendChild(page.live);
        root.appendChild(page.panel);

        run(null, 'Loading...', function() {
            return get('/config', { roles: {}, policy: {} }).then(function(config) {
                page.config = config;
                say('');
                if (config.policy.regulated) root.querySelector('.iau-d-top').appendChild(h('span', { class: 'iau-d-pill defines', 'data-iau-r': 'regulated' }, 'Regulated mode'));
                var tabs = TABS.filter(function(t) { return !t.needs || t.needs(config.roles); });
                var buttons = tabs.map(function(t) {
                    return h('button', { class: 'iau-d-tab', type: 'button', role: 'tab', 'aria-controls': 'iau-r-panel', 'data-iau-r-tab': t.id, onclick: function() { go(t.id); } }, t.label);
                });
                buttons.forEach(function(b) { tablist.appendChild(b); });
                tablist.addEventListener('keydown', function(event) {
                    var step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                    if (!step) return;
                    event.preventDefault();
                    var next = buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length];
                    next.focus();
                    next.click();
                });
                page.show = function(params, keepMessage) {
                    var wanted = tabs.filter(function(t) { return t.id === params.get('tab'); })[0] || tabs[0];
                    buttons.forEach(function(b) {
                        var on = b.getAttribute('data-iau-r-tab') === wanted.id;
                        b.setAttribute('aria-selected', String(on));
                        b.tabIndex = on ? 0 : -1;
                    });
                    var message = page.live.textContent;
                    page.panel.textContent = '';
                    page.view = h('div', {});
                    page.panel.appendChild(page.view);
                    say('');
                    wanted.render(page.view, params);
                    if (keepMessage) say(message);
                };
                window.addEventListener('popstate', function() { page.show(new URLSearchParams(window.location.search)); });
                page.show(new URLSearchParams(window.location.search));
            });
        });
    }

    return { startPage: startPage, countText: countText, sortFindings: sortFindings, incomingVerdict: incomingVerdict, moveText: moveText, scriptsOfPayload: scriptsOfPayload, plural: plural };
});
