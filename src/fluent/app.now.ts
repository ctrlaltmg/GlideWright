/**
 * The application around the scripts: roles, properties, the menu and its modules.
 *
 * Scope names use the neutral build scope x_iau_app. No instance installs it as it is: npm run
 * setup and npm run retarget rewrite the scope (to x_<vendor prefix>_iau) and the sys_ids in a
 * copy of the project, so nothing here needs to change for that.
 */
import { ApplicationMenu, Property, Record, Role } from '@servicenow/sdk/core'

/* ---------- Roles ---------- */

export const userRole = Role({
    name: 'x_iau_app.user',
    description: 'Use the Instance Administrator Utilities command palette and technical names. Admins have it implicitly.',
    federatedId: 'x5CkzbQBoDoxCZ//3TcLZJd2hp/zMeK1a1K3guih0d0=',
})

export const powerRole = Role({
    name: 'x_iau_app.power',
    description:
        'Use impersonation and the background-script runner in Instance Administrator Utilities. Contains x_iau_app.user.',
    federatedId: 'aj2fWsG19DvZPdts5OmNbxpehJclRGIu3YlNK21O0m8=',
    containsRoles: [userRole],
})

// The roles in the embedded help (sys_embedded_help_role).
Record({
    $id: Now.ID['help_role_user'],
    table: 'sys_embedded_help_role',
    data: { order: '1000', role: '33eecb06c3b013104a75fe3d05013128' },
})

Record({
    $id: Now.ID['help_role_power'],
    table: 'sys_embedded_help_role',
    data: { order: '1000', role: '0cfe0f06c3b013104a75fe3d05013116' },
})

/* ---------- Properties ---------- */

Property({
    $id: Now.ID['prop_script_runner_enabled'],
    name: 'x_iau_app.script_runner.enabled',
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    value: 'false',
    type: 'boolean',
    // Private: an update set never carries it, so the runner cannot be turned on by moving one.
    isPrivate: true,
    roles: { write: ['admin'] },
    description:
        'Allow users with x_iau_app.power to run background scripts from the palette. Every run is written to the system log as a warning (source x_iau_app).',
})

Property({
    $id: Now.ID['prop_sysid_extra_tables'],
    name: 'x_iau_app.sysid_search.extra_tables',
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    roles: { write: ['admin'] },
    value: '',
    description: 'Comma-separated tables to check in the quick sys_id lookup, after application files and the common tables.',
})

Property({
    $id: Now.ID['prop_shared_commands'],
    name: 'x_iau_app.shared_commands',
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    roles: { write: ['admin'] },
    value: '[]',
    description:
        "Team commands for the Instance Administrator Utilities palette: a JSON array in the same format as personal custom commands. Merged after the built-in commands and before each user's own commands.",
})

Property({
    $id: Now.ID['prop_lint_rules'],
    name: 'x_iau_app.lint_rules',
    // Read only with gs.getProperty: a change need not flush every other cache of the instance.
    ignoreCache: true,
    roles: { write: ['admin'] },
    value: '{}',
    description:
        'Team settings of the code checks (Diagnostics, Rules tab): JSON { "rules": { "<rule>": "off|error|warning|info" }, "style": { "indent": "auto|tabs|spaces", "indentSize": 4, "maxLen": 120, ... } }. Each user can change them for themselves on top.',
})

/* ---------- Menu ---------- */

ApplicationMenu({
    $id: Now.ID['menu'],
    title: 'Instance Administrator Utilities',
    category: '',
    hint: 'Technical names, command palette and admin tools',
    roles: [userRole],
})

// The menu's modules. application is the menu's sys_id.
Record({
    $id: Now.ID['module_documentation'],
    table: 'sys_app_module',
    data: {
        title: 'Documentation',
        order: 100,
        link_type: 'DIRECT',
        query: 'x_iau_app_docs.do',
        hint: 'Guide, command list, setup check and JSON checker',
        roles: [userRole],
        application: 'd8b2d30ec3b013104a75fe3d050131c7',
        active: true,
        mobile_title: 'Documentation',
        mobile_view_name: 'Mobile',
        override_menu_roles: false,
        require_confirmation: true,
        uncancelable: false,
        sys_domain: 'global',
    },
})

Record({
    $id: Now.ID['module_diagnostics'],
    table: 'sys_app_module',
    data: {
        title: 'Diagnostics',
        order: 150,
        link_type: 'DIRECT',
        query: 'x_iau_app_diagnostics.do',
        hint: 'Errors in the logs with causes and fixes, script checks, who uses a field',
        roles: [userRole],
        application: 'd8b2d30ec3b013104a75fe3d050131c7',
        active: true,
        mobile_title: 'Diagnostics',
        mobile_view_name: 'Mobile',
        override_menu_roles: false,
        require_confirmation: true,
        uncancelable: false,
        sys_domain: 'global',
    },
})

Record({
    $id: Now.ID['module_team_commands'],
    table: 'sys_app_module',
    data: {
        title: 'Team Commands',
        order: 200,
        link_type: 'DIRECT',
        query: 'sys_properties.do?sysparm_query=name%3Dx_iau_app.shared_commands',
        hint: 'Edit the JSON of the commands shared with every user',
        roles: ['admin'],
        application: 'd8b2d30ec3b013104a75fe3d050131c7',
        active: true,
        mobile_title: 'Team Commands',
        mobile_view_name: 'Mobile',
        override_menu_roles: false,
        require_confirmation: true,
        uncancelable: false,
        sys_domain: 'global',
    },
})

Record({
    $id: Now.ID['module_properties'],
    table: 'sys_app_module',
    data: {
        title: 'Properties',
        order: 300,
        link_type: 'LIST',
        name: 'sys_properties',
        filter: 'nameSTARTSWITHx_iau_app.',
        roles: ['admin'],
        application: 'd8b2d30ec3b013104a75fe3d050131c7',
        active: true,
        mobile_title: 'Properties',
        mobile_view_name: 'Mobile',
        override_menu_roles: false,
        require_confirmation: true,
        uncancelable: false,
        sys_domain: 'global',
    },
})

Record({
    $id: Now.ID['module_script_run_log'],
    table: 'sys_app_module',
    data: {
        title: 'Script Run Log',
        order: 400,
        hint: 'Every background script run from the palette, from the system log',
        link_type: 'LIST',
        name: 'syslog',
        filter: 'source=x_iau_app^messageSTARTSWITH[Instance Admin Utilities] Script run^ORDERBYDESCsys_created_on',
        roles: ['admin'],
        application: 'd8b2d30ec3b013104a75fe3d050131c7',
        active: true,
        mobile_title: 'Script Run Log',
        mobile_view_name: 'Mobile',
        override_menu_roles: false,
        require_confirmation: true,
        uncancelable: false,
        sys_domain: 'global',
    },
})

Record({
    $id: Now.ID['module_atf_tests'],
    table: 'sys_app_module',
    data: {
        title: 'ATF Tests',
        order: 500,
        link_type: 'LIST',
        name: 'sys_atf_test',
        filter: 'nameSTARTSWITHIAU',
        roles: ['admin'],
        application: 'd8b2d30ec3b013104a75fe3d050131c7',
        active: true,
        mobile_title: 'ATF Tests',
        mobile_view_name: 'Mobile',
        override_menu_roles: false,
        require_confirmation: true,
        uncancelable: false,
        sys_domain: 'global',
    },
})

Record({
    $id: Now.ID['module_ui_scripts'],
    table: 'sys_app_module',
    data: {
        title: 'UI Scripts',
        order: 600,
        link_type: 'LIST',
        name: 'sys_ui_script',
        filter: 'nameSTARTSWITHx_iau_app^ORname=iau_loader',
        roles: ['admin'],
        application: 'd8b2d30ec3b013104a75fe3d050131c7',
        active: true,
        mobile_title: 'UI Scripts',
        mobile_view_name: 'Mobile',
        override_menu_roles: false,
        require_confirmation: true,
        uncancelable: false,
        sys_domain: 'global',
    },
})
