/**
 * Releases, the audit trail and the policy: roles, properties and menu.
 *
 * There are no tables: a release is its parent update set (src/global/iau_update_sets.js), and
 * audit entries are in ServiceNow's application log (src/server/IAUGovernance.js).
 */
import { Property, Record, Role } from '@servicenow/sdk/core'
import { userRole } from './app.now'

/* ---------- Roles ---------- */

export const managerRole = Role({
    name: 'x_iau_app.release_manager',
    description: 'Create releases and their parent update set, submit them for approval, reopen, cancel and mark them deployed. Contains x_iau_app.user.',
    containsRoles: [userRole],
})

export const approverRole = Role({
    name: 'x_iau_app.release_approver',
    description: 'Approve or return releases. With separation of duties, never a release the person had a part in. Contains x_iau_app.user.',
    containsRoles: [userRole],
})

export const auditorRole = Role({
    name: 'x_iau_app.auditor',
    description: 'Read the audit entries of Instance Administrator Utilities. Contains x_iau_app.user.',
    containsRoles: [userRole],
})

/* ---------- Policy (only admins change it) ---------- */

Property({
    $id: Now.ID['prop_policy_regulated'],
    name: 'x_iau_app.policy.regulated',
    // Private: each instance has its own policy, and no update set can carry another one in.
    isPrivate: true,
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    value: 'false',
    type: 'boolean',
    roles: { write: ['admin'] },
    description:
        'Regulated mode. Turns off the script runner, impersonation, test data and changing the rules of an open form, and makes separation of duties, an approved change request and a reason mandatory for releases, whatever the other properties say.',
})

Property({
    $id: Now.ID['prop_policy_disabled_commands'],
    name: 'x_iau_app.policy.disabled_commands',
    // Private: each instance has its own policy, and no update set can carry another one in.
    isPrivate: true,
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    value: '',
    roles: { write: ['admin'] },
    description: 'Commands nobody can use, comma-separated (for example: list.copy,imp). They are also off as team and personal shortcuts.',
})

Property({
    $id: Now.ID['prop_release_sod'],
    name: 'x_iau_app.release.separation_of_duties',
    // Private: each instance has its own policy, and no update set can carry another one in.
    isPrivate: true,
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    value: 'true',
    type: 'boolean',
    roles: { write: ['admin'] },
    description: 'A release cannot be approved by a person who created, edited or submitted it, added an update set to it, or made a change in it, nor submitted or approved while impersonating. On unless the value is false; always on in regulated mode.',
})

Property({
    $id: Now.ID['prop_release_require_change'],
    name: 'x_iau_app.release.require_change',
    // Private: each instance has its own policy, and no update set can carry another one in.
    isPrivate: true,
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    value: 'false',
    type: 'boolean',
    roles: { write: ['admin'] },
    description: 'A release needs the number of an approved change request on this instance. Always on in regulated mode.',
})

Property({
    $id: Now.ID['prop_release_allow_local'],
    name: 'x_iau_app.release.allow_local_sets',
    // Private: each instance has its own policy, and no update set can carry another one in.
    isPrivate: true,
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    value: 'false',
    type: 'boolean',
    roles: { write: ['admin'] },
    description: 'Releases may also take completed update sets made on this instance, not only the ones committed from another instance. Always off in regulated mode.',
})

Property({
    $id: Now.ID['prop_release_name_template'],
    name: 'x_iau_app.release.name_template',
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    value: '{number} {name}',
    roles: { write: ['admin'] },
    description: 'The name of the parent update set of a release. Placeholders: {number}, {name}, {date}, {change}.',
})

/* ---------- Menu ---------- */

Record({
    $id: Now.ID['module_releases'],
    table: 'sys_app_module',
    data: {
        title: 'Releases', order: 120, link_type: 'DIRECT', query: 'x_iau_app_releases.do', hint: 'Release batches, approvals, update sets and the audit log',
        roles: [userRole], application: 'd8b2d30ec3b013104a75fe3d050131c7', active: true, mobile_title: 'Releases', mobile_view_name: 'Mobile',
        override_menu_roles: false, require_confirmation: true, uncancelable: false, sys_domain: 'global',
    },
})

Record({
    $id: Now.ID['module_audit'],
    table: 'sys_app_module',
    data: {
        title: 'Audit Log', order: 420, link_type: 'DIRECT', query: 'x_iau_app_releases.do?tab=audit', hint: 'What was done with the app, by whom',
        roles: [auditorRole], application: 'd8b2d30ec3b013104a75fe3d050131c7', active: true, mobile_title: 'Audit Log', mobile_view_name: 'Mobile',
        override_menu_roles: false, require_confirmation: true, uncancelable: false, sys_domain: 'global',
    },
})
