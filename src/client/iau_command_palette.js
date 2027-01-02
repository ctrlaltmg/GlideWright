/**
 * @file Instance Administrator Utilities: technical names + command palette
 * @version 1.1.1
 * @scope x_iau_app (Instance Administrator Utilities)
 *
 * Global UI Script shipped inside the "Instance Administrator Utilities" scoped app.
 *
 * Features
 * ---------------------------------------------------------------------------
 *  Technical names (Classic UI)
 *    - Field names after form labels, stored values after choice options,
 *      column names after list headers, table links next to form and list titles.
 *    - Applied while the page is still being parsed (switches are cached per user), so
 *      labels never change after the page is shown. Lists refreshed in place are decorated again.
 *    - Double-click a form label to see field details and dictionary links.
 *    - "tn" turns the decoration on or off without a reload.
 *
 *  Next Experience (header and Workspaces)
 *    - Workspaces do not load Global UI Scripts. When a classic page runs inside the Next
 *      Experience shell, this script also loads itself once into the shell's top window.
 *      That window stays when you move into a Workspace (the shell is a single-page app).
 *    - Technical names on Workspace forms: field names after labels, stored values after choices.
 *    - The current application scope and update set shown in the header, right of the search
 *      field, in place of the globe button (click either to switch).
 *
 *  Command palette (Classic UI and Workspaces): Ctrl, Cmd or Option/Alt + "/" on any keyboard
 *  layout (Shift + 7 types "/" on many European layouts: Ctrl + Shift + 7 works), or
 *  Option/Alt + K. Safari keeps Cmd + / for its status bar.
 *    - 120+ built-in commands, team commands (system property) and personal
 *      commands (user preference), merged in that order.
 *    - Context placeholders: {table} {sys_id} {query} {url}, and {0|table}
 *      ("argument 0, or the current table") so commands work on the page you are on.
 *    - Copy tools, record tools (XML, versions, audit), sys_id lookup, code search,
 *      update set and application scope switching, impersonation, cache flush,
 *      a background-script runner, recent commands and fuzzy matching.
 *
 * Access
 * ---------------------------------------------------------------------------
 *  - Everything needs the role x_iau_app.user (admin passes automatically).
 *  - Impersonation and the script runner also need x_iau_app.power. Every script run is
 *    written to the system log (warning, source x_iau_app) before it runs.
 *  - Per-user settings (sys_user_preference), read in one request and cached in localStorage
 *    so the next page can start without waiting for the server:
 *       iau.enabled           -> master switch ("false" = the standard ServiceNow experience).
 *                                On by default. With it on, the palette is always available,
 *                                Classic UI and Workspaces.
 *       iau.classic_fields    -> technical names in the Classic UI
 *       iau.workspace_fields  -> technical names in Workspaces
 *       iau.header_context    -> scope and update set in the header
 *       iau.theme, iau.palette_shortcut -> colors and shortcut choices
 *       (all named iau.*)
 *    Ctrl/Cmd/Option + ; (with Shift where the layout needs it) or Option/Alt + Shift + K
 *    opens the settings at any time, even with the master switch off.
 *
 * Coding rule: no template literals. ServiceNow's .jsdbx processor evaluates
 * dollar-brace expressions (a dollar sign followed by an opening brace) in UI Scripts before the browser sees them, which breaks them.
 * Use string concatenation instead.
 *
 * The script runs inside an IIFE. The only global it creates is the frozen,
 * read-only `window.InstanceAdminUtilities`, used by the ATF test suite.
 */
(() => {
    'use strict';

    if (window.InstanceAdminUtilities || window.__iauPaletteLoaded) return; // loaded twice on the same page

    /* ====================================================================== *
     * 1. Configuration
     * ====================================================================== */

    const APP_SCOPE = 'x_iau_app';

    /** Settings that control the script. Change these, not the code below. */
    const CONFIG = Object.freeze({
        version: '1.1.1',
        appScope: APP_SCOPE,
        /** Needed for anything to run. Admins always pass hasRole(). */
        userRole: (APP_SCOPE + '.user'),
        /** Needed for impersonation and the script runner. */
        powerRole: (APP_SCOPE + '.power'),
        /** Scripted REST API of the app. */
        restBase: ('/api/' + APP_SCOPE + '/iau'),
        classicPreference: 'iau.classic_fields',
        /** The master switch: "false" turns the whole app off (the standard ServiceNow experience). */
        appPreference: 'iau.enabled',
        workspaceFieldsPreference: 'iau.workspace_fields',
        headerContextPreference: 'iau.header_context',
        portalNamesPreference: 'iau.portal_names',
        /** "true" shows a link to the widget editor on each portal widget (off by default). */
        portalWidgetsPreference: 'iau.portal_widgets',
        portalItemLinksPreference: 'iau.portal_item_links',
        /** "false" hides the instance label (badge and tab-title prefix) for this user. */
        instanceLabelPreference: 'iau.instance_label',
        /** This user's label for the instance, such as PROD (at most 40 characters); empty: none. */
        instanceLabelTextPreference: 'iau.instance_label_text',
        /** This user's color for the label: red, orange, amber, green, blue (default), purple or gray. */
        instanceLabelColorPreference: 'iau.instance_label_color',
        /** "true" lists every command, also those that need a form, list or record the page does not have. */
        allCommandsPreference: 'iau.all_commands',
        /** "true" shows a small link to the UI action next to every action button. */
        uiActionLinksPreference: 'iau.ui_action_links',
        /** "instance" (default), "system", "light" or "dark". */
        themePreference: 'iau.theme',
        /** "slash" (default), "mod-k", "alt-k", or recorded keys such as "keys:ctrl+shift+KeyP". */
        shortcutPreference: 'iau.palette_shortcut',
        customCommandsPreference: 'iau.custom_commands',
        /** "true" hides email addresses in what the palette shows and in "report" (screenshots, demos). */
        privacyPreference: 'iau.privacy',
        /** "true" warns on a form when the record has a change in another open update set. */
        editWarningPreference: 'iau.edit_warning',
        /** JSON: { "keys:ctrl+shift+KeyI": "inc.my", ... }, keys that run a command directly. */
        commandShortcutsPreference: 'iau.command_shortcuts',
        maxCommandShortcuts: 20,
        maxPreferenceLength: 4000,
        limits: Object.freeze({ commandName: 30, title: 80, query: 1000, hint: 40 }),
        /** localStorage keys (per browser, per user; the impersonator key is one for the browser). */
        storage: Object.freeze({
            history: (APP_SCOPE + '.history'),
            scripts: (APP_SCOPE + '.scripts'),
            impersonator: (APP_SCOPE + '.impersonator'),
            /** Cached switches, so a page can decorate before the server answers. */
            switches: (APP_SCOPE + '.preferences'),
            /** Written after a scope or update set switch; other windows refresh the header. */
            contextChanged: (APP_SCOPE + '.context_changed'),
            /** The scope and update set a window saw last; a new value tells the others to load it. */
            contextSeen: (APP_SCOPE + '.context_seen')
        }),
        maxRecentCommands: 8,
        maxStoredScripts: 10,
        paletteElementId: 'sn-tn-palette',
        toastElementId: 'sn-tn-toast',
        styleElementId: 'sn-tn-style',
        decoratedMarker: 'data-sn-tn',
        separator: ' | ',
        logPrefix: '[Instance Admin Utilities]',
        /** Debounce for re-decorating lists after an AJAX refresh. */
        redecorateDelayMs: 300,
        /** Debounce for picker searches (code search, users, update sets). */
        pickerSearchDelayMs: 250,
        /** How often Workspace forms are checked for new fields (one pass takes about 2 ms). */
        workspaceRefreshMs: 700,
        /** How often the header scope and update set are refreshed while the tab is visible. */
        headerRefreshMs: 15000,
        headerElementId: 'iau-header-context'
    });

    /** Encoded-query fragments reused by the built-in commands. */
    const QUERY = Object.freeze({
        CURRENT_USER: 'javascript:gs.getUserID()',
        CURRENT_USER_NAME: 'javascript:gs.getUserName()',
        MY_GROUPS: 'javascript:getMyGroups()',
        START_OF_TODAY: 'javascript:gs.beginningOfToday()',
        SEVEN_DAYS_AGO: 'javascript:gs.daysAgoStart(7)',
        ORDER_BY_NEWEST: '^ORDERBYDESCsys_created_on',
        ORDER_BY_UPDATED: '^ORDERBYDESCsys_updated_on'
    });

    /** Category labels shown on the right of every palette row. */
    const CATEGORY = Object.freeze({
        INCIDENT: 'Incident',
        PROBLEM_CHANGE: 'Problem/Change',
        REQUEST: 'Request',
        TASK: 'Task',
        KNOWLEDGE_CATALOG: 'Knowledge/Catalog',
        USERS: 'Users',
        DEVELOPMENT: 'Development',
        DATA_MODEL: 'Data model',
        UPDATE_SETS: 'Update sets',
        INTEGRATION: 'Integration',
        LOGS: 'Logs',
        CMDB: 'CMDB',
        PLATFORM: 'Platform',
        CURRENT_RECORD: 'Current record',
        FORM: 'Form',
        LIST: 'List',
        DEBUG: 'Debug',
        COPY: 'Copy',
        TOOLS: 'Tools',
        PALETTE: 'Palette',
        SHARED: 'Team',
        CUSTOM: 'Custom'
    });

    /* ====================================================================== *
     * 2. Type definitions (JSDoc only)
     * ====================================================================== */

    /**
     * @typedef {Object} CommandDefinition
     * @property {string}  cmd        Name typed in the palette, e.g. "inc.my".
     * @property {string}  title      Human readable description.
     * @property {string}  category   Group shown on the right of the row.
     * @property {string}  [table]    Table whose list (or new form) is opened.
     * @property {string}  [query]    Encoded query used with `table`; may contain placeholders.
     * @property {string}  [url]      Relative URL template; may contain placeholders.
     * @property {boolean} [isNew]    With `table`: open a new record form.
     * @property {string}  [action]   Name of an entry in TOOL_ACTIONS instead of a URL.
     * @property {string}  [hint]     Argument hint, e.g. "<table>".
     * @property {string}  [confirm]  Ask before running; the text is the question.
     * @property {'built-in'|'shared'|'custom'|'palette'} [source]
     */

    /**
     * Context of the page the palette was opened from.
     * @typedef {Object} PageContext
     * @property {string} table   Current table, or "".
     * @property {string} sys_id  Current record sys_id, or "" (new records count as none).
     * @property {string} query   Encoded query of the current list, or "".
     * @property {string} url     Relative URL of the current page.
     */

    /**
     * A row in a picker view (code search results, users, update sets...).
     * @typedef {Object} PickerItem
     * @property {string} label
     * @property {string} [detail]
     * @property {string} [tag]
     * @property {(options: { inNewTab: boolean }) => void} run
     */

    /* ====================================================================== *
     * 3. Built-in commands
     * ====================================================================== */

    /** A command that opens a filtered list. */
    const listCommand = (cmd, title, category, table, query = '', extra = {}) =>
        ({ cmd, title, category, table, query, ...extra });
    /** A command that opens a new record form. */
    const newRecordCommand = (cmd, title, category, table) =>
        ({ cmd, title, category, table, isNew: true });
    /** A command that opens a relative URL. */
    const urlCommand = (cmd, title, category, url, extra = {}) =>
        ({ cmd, title, category, url, ...extra });
    /** A command that runs one of the TOOL_ACTIONS. */
    const toolCommand = (cmd, title, category, action, extra = {}) =>
        ({ cmd, title, category, action, ...extra });

    /** "<table>" commands also work with no argument on a form or list: {0|table}. */
    const TABLE_HINT = Object.freeze({ hint: '[table]' });
    const { CURRENT_USER, CURRENT_USER_NAME, MY_GROUPS, START_OF_TODAY, SEVEN_DAYS_AGO, ORDER_BY_NEWEST, ORDER_BY_UPDATED } = QUERY;
    const NEWEST_ONLY = ORDER_BY_NEWEST.slice(1);
    const UPDATED_ONLY = ORDER_BY_UPDATED.slice(1);

    /** @type {ReadonlyArray<CommandDefinition>} */
    const BUILT_IN_COMMANDS = Object.freeze([
        // Incident (10)
        listCommand('inc', 'Open incidents', CATEGORY.INCIDENT, 'incident', ('active=true' + ORDER_BY_UPDATED)),
        listCommand('inc.my', 'My open incidents', CATEGORY.INCIDENT, 'incident', ('active=true^assigned_to=' + CURRENT_USER)),
        listCommand('inc.p1', 'Open P1 incidents', CATEGORY.INCIDENT, 'incident', 'active=true^priority=1'),
        listCommand('inc.unassigned', 'Unassigned open incidents', CATEGORY.INCIDENT, 'incident', 'active=true^assigned_toISEMPTY'),
        listCommand('inc.today', 'Incidents created today', CATEGORY.INCIDENT, 'incident', ('sys_created_on>=' + START_OF_TODAY)),
        listCommand('inc.stale', 'Open incidents not updated in 7 days', CATEGORY.INCIDENT, 'incident', ('active=true^sys_updated_on<' + SEVEN_DAYS_AGO)),
        listCommand('inc.mygroup', 'Open incidents of my groups', CATEGORY.INCIDENT, 'incident', ('active=true^assignment_groupIN' + MY_GROUPS)),
        newRecordCommand('inc.new', 'New incident', CATEGORY.INCIDENT, 'incident'),
        listCommand('inc.find', 'Find incident by number / short description', CATEGORY.INCIDENT, 'incident', 'numberLIKE{arg}^ORshort_descriptionLIKE{arg}'),
        listCommand('inc.caller', 'Incidents by caller name', CATEGORY.INCIDENT, 'incident', 'caller_id.nameLIKE{arg}'),

        // Problem / Change (8)
        listCommand('prb', 'Open problems', CATEGORY.PROBLEM_CHANGE, 'problem', ('active=true' + ORDER_BY_UPDATED)),
        listCommand('prb.my', 'My open problems', CATEGORY.PROBLEM_CHANGE, 'problem', ('active=true^assigned_to=' + CURRENT_USER)),
        newRecordCommand('prb.new', 'New problem', CATEGORY.PROBLEM_CHANGE, 'problem'),
        listCommand('chg', 'Open changes', CATEGORY.PROBLEM_CHANGE, 'change_request', ('active=true' + ORDER_BY_UPDATED)),
        listCommand('chg.my', 'My open changes', CATEGORY.PROBLEM_CHANGE, 'change_request', ('active=true^assigned_to=' + CURRENT_USER)),
        listCommand('chg.emergency', 'Open emergency changes', CATEGORY.PROBLEM_CHANGE, 'change_request', 'active=true^type=emergency'),
        newRecordCommand('chg.new', 'New change request', CATEGORY.PROBLEM_CHANGE, 'change_request'),
        listCommand('chg.find', 'Find change by number / short description', CATEGORY.PROBLEM_CHANGE, 'change_request', 'numberLIKE{arg}^ORshort_descriptionLIKE{arg}'),

        // Requests, approvals, tasks (10)
        listCommand('req', 'Open requests', CATEGORY.REQUEST, 'sc_request', ('active=true' + ORDER_BY_UPDATED)),
        listCommand('ritm', 'Open requested items', CATEGORY.REQUEST, 'sc_req_item', ('active=true' + ORDER_BY_UPDATED)),
        listCommand('ritm.my', 'My open requested items', CATEGORY.REQUEST, 'sc_req_item', ('active=true^assigned_to=' + CURRENT_USER)),
        listCommand('ritm.find', 'Find RITM by number / catalog item', CATEGORY.REQUEST, 'sc_req_item', 'numberLIKE{arg}^ORcat_item.nameLIKE{arg}'),
        listCommand('sctask', 'Open catalog tasks', CATEGORY.REQUEST, 'sc_task', ('active=true' + ORDER_BY_UPDATED)),
        listCommand('sctask.my', 'My open catalog tasks', CATEGORY.REQUEST, 'sc_task', ('active=true^assigned_to=' + CURRENT_USER)),
        listCommand('apr.my', 'My pending approvals', CATEGORY.REQUEST, 'sysapproval_approver', ('state=requested^approver=' + CURRENT_USER)),
        listCommand('task.my', 'My open tasks (all types)', CATEGORY.TASK, 'task', ('active=true^assigned_to=' + CURRENT_USER)),
        listCommand('task.group', 'Open tasks of my groups', CATEGORY.TASK, 'task', ('active=true^assignment_groupIN' + MY_GROUPS)),
        listCommand('task.find', 'Find task by number / short description', CATEGORY.TASK, 'task', 'numberLIKE{arg}^ORshort_descriptionLIKE{arg}'),

        // Knowledge & catalog (5)
        listCommand('kb', 'Published knowledge articles', CATEGORY.KNOWLEDGE_CATALOG, 'kb_knowledge', ('workflow_state=published' + ORDER_BY_UPDATED)),
        listCommand('kb.draft', 'Draft knowledge articles', CATEGORY.KNOWLEDGE_CATALOG, 'kb_knowledge', 'workflow_state=draft'),
        listCommand('kb.find', 'Find knowledge article', CATEGORY.KNOWLEDGE_CATALOG, 'kb_knowledge', 'short_descriptionLIKE{arg}^ORnumberLIKE{arg}'),
        listCommand('cat.find', 'Find catalog item', CATEGORY.KNOWLEDGE_CATALOG, 'sc_cat_item', 'nameLIKE{arg}^ORshort_descriptionLIKE{arg}'),
        toolCommand('cat.info', 'This catalog item: variables, variable sets, catalog client scripts and UI policies, with links (portal or definition)', CATEGORY.KNOWLEDGE_CATALOG, 'catalogItemInfo', { pages: ['record'] }),
        listCommand('catvar', 'Variables of a catalog item', CATEGORY.KNOWLEDGE_CATALOG, 'item_option_new', 'cat_item.nameLIKE{arg}'),

        // Users, groups, roles (9)
        listCommand('user', 'Find user (name, user id, email)', CATEGORY.USERS, 'sys_user', 'nameLIKE{arg}^ORuser_nameLIKE{arg}^ORemailLIKE{arg}'),
        listCommand('user.locked', 'Locked out users', CATEGORY.USERS, 'sys_user', 'locked_out=true'),
        listCommand('user.inactive', 'Inactive users', CATEGORY.USERS, 'sys_user', 'active=false'),
        listCommand('user.admins', 'Active users with admin role', CATEGORY.USERS, 'sys_user_has_role', 'role.name=admin^user.active=true'),
        newRecordCommand('user.new', 'New user', CATEGORY.USERS, 'sys_user'),
        listCommand('group', 'Find group', CATEGORY.USERS, 'sys_user_group', 'nameLIKE{arg}'),
        listCommand('grp.members', 'Members of a group', CATEGORY.USERS, 'sys_user_grmember', 'group.nameLIKE{arg}'),
        listCommand('role', 'Find role', CATEGORY.USERS, 'sys_user_role', 'nameLIKE{arg}'),
        listCommand('role.user', 'Roles of a user', CATEGORY.USERS, 'sys_user_has_role', 'user.nameLIKE{arg}^ORuser.user_nameLIKE{arg}'),

        // Development (15)
        listCommand('br', 'Find business rule by name', CATEGORY.DEVELOPMENT, 'sys_script', ('nameLIKE{arg}' + ORDER_BY_UPDATED)),
        listCommand('br.table', 'Business rules of a table', CATEGORY.DEVELOPMENT, 'sys_script', 'collection={0|table}', TABLE_HINT),
        listCommand('cs', 'Client scripts of a table', CATEGORY.DEVELOPMENT, 'sys_script_client', 'table={0|table}', TABLE_HINT),
        listCommand('si', 'Find script include', CATEGORY.DEVELOPMENT, 'sys_script_include', 'nameLIKE{arg}'),
        listCommand('uis', 'Find UI script', CATEGORY.DEVELOPMENT, 'sys_ui_script', 'nameLIKE{arg}'),
        listCommand('ui.page', 'Find UI page', CATEGORY.DEVELOPMENT, 'sys_ui_page', 'nameLIKE{arg}'),
        listCommand('uip', 'UI policies of a table', CATEGORY.DEVELOPMENT, 'sys_ui_policy', 'table={0|table}', TABLE_HINT),
        listCommand('uia', 'UI actions of a table', CATEGORY.DEVELOPMENT, 'sys_ui_action', 'table={0|table}', TABLE_HINT),
        listCommand('acl', 'ACLs of a table', CATEGORY.DEVELOPMENT, 'sys_security_acl', 'name={0|table}^ORnameSTARTSWITH{0|table}.', TABLE_HINT),
        listCommand('dp', 'Data policies of a table', CATEGORY.DEVELOPMENT, 'sys_data_policy2', 'model_table={0|table}', TABLE_HINT),
        listCommand('fix', 'Fix scripts', CATEGORY.DEVELOPMENT, 'sys_script_fix', UPDATED_ONLY),
        listCommand('job', 'Active scheduled jobs', CATEGORY.DEVELOPMENT, 'sysauto_script', 'active=true'),
        listCommand('flow', 'Find flow', CATEGORY.DEVELOPMENT, 'sys_hub_flow', 'nameLIKE{arg}'),
        listCommand('flow.ctx', 'Latest flow executions', CATEGORY.DEVELOPMENT, 'sys_flow_context', NEWEST_ONLY),
        listCommand('ws', 'Find scripted REST API', CATEGORY.DEVELOPMENT, 'sys_ws_definition', 'nameLIKE{arg}'),

        // Data model (9)
        listCommand('table', 'Find table (name or label)', CATEGORY.DATA_MODEL, 'sys_db_object', 'nameLIKE{arg}^ORlabelLIKE{arg}'),
        listCommand('dict', 'Dictionary entries of a table', CATEGORY.DATA_MODEL, 'sys_dictionary', 'name={0|table}^elementISNOTEMPTY', TABLE_HINT),
        listCommand('field', 'Find field by name / label', CATEGORY.DATA_MODEL, 'sys_dictionary', 'elementLIKE{arg}^ORcolumn_labelLIKE{arg}'),
        listCommand('choice', 'Choices of a table', CATEGORY.DATA_MODEL, 'sys_choice', 'name={0|table}', TABLE_HINT),
        listCommand('dictov', 'Dictionary overrides of a table', CATEGORY.DATA_MODEL, 'sys_dictionary_override', 'name={0|table}^ORbase_table={0|table}', TABLE_HINT),
        listCommand('sysnum', 'Number maintenance', CATEGORY.DATA_MODEL, 'sys_number'),
        urlCommand('list', 'Open list of any table', CATEGORY.DATA_MODEL, '/{0|table}_list.do', TABLE_HINT),
        urlCommand('form', 'New record form of any table', CATEGORY.DATA_MODEL, '/{0|table}.do?sys_id=-1', TABLE_HINT),
        urlCommand('rec', 'Open record by table and sys_id', CATEGORY.DATA_MODEL, '/{0}.do?sys_id={1}', { hint: '<table> <sys_id>' }),

        // Update sets (5)
        listCommand('us', 'Update sets in progress', CATEGORY.UPDATE_SETS, 'sys_update_set', ('state=in progress' + ORDER_BY_UPDATED)),
        listCommand('us.find', 'Find update set', CATEGORY.UPDATE_SETS, 'sys_update_set', 'nameLIKE{arg}'),
        listCommand('us.mine', 'My update sets in progress', CATEGORY.UPDATE_SETS, 'sys_update_set', ('state=in progress^sys_created_by=' + CURRENT_USER_NAME)),
        listCommand('upd', 'Find customer updates by name', CATEGORY.UPDATE_SETS, 'sys_update_xml', ('nameLIKE{arg}' + ORDER_BY_NEWEST)),
        listCommand('remote', 'Retrieved update sets', CATEGORY.UPDATE_SETS, 'sys_remote_update_set', NEWEST_ONLY),

        toolCommand('releases', 'Releases: group committed update sets into one batch, check it, have it approved, and compare it in production', CATEGORY.UPDATE_SETS, 'openReleases', { releases: { tab: 'releases' } }),
        toolCommand('us.manage', 'Manage open update sets: create, rename, complete, check, and move changes between them', CATEGORY.UPDATE_SETS, 'openReleases', { releases: { tab: 'sets' }, role: 'power' }),
        toolCommand('us.check', 'Release check of this update set (or the current one): collisions, missing records, deletions, possible secrets', CATEGORY.UPDATE_SETS, 'openReleases', { releases: { tab: 'sets', check: true }, role: 'power' }),
        toolCommand('us.warn', 'Turn the edit warning on or off (saved): a message when a record also has a change in another open update set', CATEGORY.UPDATE_SETS, 'toggleEditWarning'),

        // Integration (8)
        listCommand('rest', 'Find REST message', CATEGORY.INTEGRATION, 'sys_rest_message', 'nameLIKE{arg}'),
        listCommand('ecc', 'Latest ECC queue entries', CATEGORY.INTEGRATION, 'ecc_queue', NEWEST_ONLY),
        listCommand('ecc.err', 'ECC queue errors', CATEGORY.INTEGRATION, 'ecc_queue', ('state=error' + ORDER_BY_NEWEST)),
        listCommand('mid', 'MID servers', CATEGORY.INTEGRATION, 'ecc_agent'),
        listCommand('transform', 'Find transform map', CATEGORY.INTEGRATION, 'sys_transform_map', 'nameLIKE{arg}'),
        listCommand('ims', 'Latest import sets', CATEGORY.INTEGRATION, 'sys_import_set', NEWEST_ONLY),
        listCommand('ds', 'Find data source', CATEGORY.INTEGRATION, 'sys_data_source', 'nameLIKE{arg}'),
        listCommand('oauth', 'Find OAuth application registry entry', CATEGORY.INTEGRATION, 'oauth_entity', 'nameLIKE{arg}'),

        // Logs & diagnostics (11)
        listCommand('log', 'Search system log', CATEGORY.LOGS, 'syslog', ('messageLIKE{arg}' + ORDER_BY_NEWEST)),
        listCommand('log.err', 'System log errors', CATEGORY.LOGS, 'syslog', ('level=2' + ORDER_BY_NEWEST)),
        listCommand('log.today', 'System log from today', CATEGORY.LOGS, 'syslog', ('sys_created_on>=' + START_OF_TODAY + ORDER_BY_NEWEST)),
        listCommand('tx', 'Transactions by URL', CATEGORY.LOGS, 'syslog_transaction', ('urlLIKE{arg}' + ORDER_BY_NEWEST)),
        listCommand('tx.slow', 'Transactions slower than 5s', CATEGORY.LOGS, 'syslog_transaction', ('response_time>5000' + ORDER_BY_NEWEST)),
        listCommand('email', 'Search emails (subject / recipients)', CATEGORY.LOGS, 'sys_email', ('subjectLIKE{arg}^ORrecipientsLIKE{arg}' + ORDER_BY_NEWEST)),
        listCommand('email.err', 'Failed emails', CATEGORY.LOGS, 'sys_email', ('type=send-failed' + ORDER_BY_NEWEST)),
        listCommand('evt', 'Search events by name', CATEGORY.LOGS, 'sysevent', ('nameLIKE{arg}' + ORDER_BY_NEWEST)),
        listCommand('evt.err', 'Events in error', CATEGORY.LOGS, 'sysevent', ('state=error' + ORDER_BY_NEWEST)),
        listCommand('notif', 'Find notification', CATEGORY.LOGS, 'sysevent_email_action', 'nameLIKE{arg}'),
        listCommand('audit', 'Audit history of a table', CATEGORY.LOGS, 'sys_audit', ('tablename={0|table}' + ORDER_BY_NEWEST), TABLE_HINT),

        toolCommand('audit.log', "What was done with this app: releases, impersonation, scripts and more, from the application log", CATEGORY.LOGS, 'openReleases', { releases: { tab: 'audit' }, role: 'auditor' }),

        // CMDB & assets (3)
        listCommand('ci', 'Find configuration item', CATEGORY.CMDB, 'cmdb_ci', 'nameLIKE{arg}'),
        listCommand('srv', 'Find server (name / IP)', CATEGORY.CMDB, 'cmdb_ci_server', 'nameLIKE{arg}^ORip_addressLIKE{arg}'),
        listCommand('asset', 'Find asset (name / tag)', CATEGORY.CMDB, 'alm_asset', 'display_nameLIKE{arg}^ORasset_tagLIKE{arg}'),

        // Platform tools (15)
        listCommand('prop', 'Find system property', CATEGORY.PLATFORM, 'sys_properties', 'nameLIKE{arg}'),
        listCommand('plugin', 'Find plugin', CATEGORY.PLATFORM, 'v_plugin', 'nameLIKE{arg}^ORidLIKE{arg}'),
        listCommand('app', 'Find application scope', CATEGORY.PLATFORM, 'sys_scope', 'nameLIKE{arg}^ORscopeLIKE{arg}'),
        listCommand('pref', 'Find user preference', CATEGORY.PLATFORM, 'sys_user_preference', 'nameLIKE{arg}'),
        urlCommand('stats', 'Instance statistics', CATEGORY.PLATFORM, '/stats.do'),
        urlCommand('bg', 'Scripts - Background', CATEGORY.PLATFORM, '/sys.scripts.do'),
        urlCommand('studio', 'Studio', CATEGORY.PLATFORM, '/$studio.do'),
        urlCommand('threads', 'Active threads', CATEGORY.PLATFORM, '/threads.do'),
        listCommand('sessions', 'Logged in users', CATEGORY.PLATFORM, 'v_user_session'),
        listCommand('nodes', 'Cluster nodes', CATEGORY.PLATFORM, 'sys_cluster_state'),
        listCommand('upgrades', 'Upgrade history', CATEGORY.PLATFORM, 'sys_upgrade_history', UPDATED_ONLY),
        listCommand('imp.log', 'Impersonation log', CATEGORY.PLATFORM, 'sysevent', ('name=impersonation.start' + ORDER_BY_NEWEST)),
        urlCommand('cache', 'Flush the system cache (cache.do)', CATEGORY.PLATFORM, '/cache.do', {
            confirm: 'Flush the system cache? The instance will be slower for a few minutes while caches rebuild.'
        }),
        toolCommand('env', 'Set your label and color for this instance, shown in every tab (your own setting)', CATEGORY.PLATFORM, 'editInstanceLabel'),
        // Always in this tab: logging out from a new tab would leave this one on an ended session.
        urlCommand('logout', 'Log out', CATEGORY.PLATFORM, '/logout.do', { confirm: 'Log out of this instance?', sameTab: true }),

        // Current record (7) – need a form or list behind the palette
        urlCommand('xml', 'XML of the current record', CATEGORY.CURRENT_RECORD, '/{table}.do?XML&sys_id={sys_id}'),
        listCommand('versions', 'Versions of the current record', CATEGORY.CURRENT_RECORD, 'sys_update_version', 'name={table}_{sys_id}^ORDERBYDESCsys_recorded_at'),
        listCommand('history', 'Audit history of the current record', CATEGORY.CURRENT_RECORD, 'sys_audit', ('documentkey={sys_id}' + ORDER_BY_NEWEST)),
        listCommand('attach', 'Attachments of the current record', CATEGORY.CURRENT_RECORD, 'sys_attachment', 'table_name={table}^table_sys_id={sys_id}'),
        urlCommand('list.this', 'List of the current table with the current filter', CATEGORY.CURRENT_RECORD, '/{table}_list.do?sysparm_query={query}'),
        listCommand('refs', 'Fields that reference the current table', CATEGORY.CURRENT_RECORD, 'sys_dictionary', 'reference={0|table}', TABLE_HINT),
        toolCommand('format', 'Format every script field of this form (or the one named) with the editor\'s Format Document; not saved', CATEGORY.FORM, 'formatScripts', { hint: '[field]', pages: ['classic-form'] }),
        toolCommand('rl', 'Related lists of this form with their record counts (also on the tabs)', CATEGORY.CURRENT_RECORD, 'relatedListCounts', { pages: ['classic-form'] }),
        toolCommand('rec.info', 'Record details: sys_id, created, updated, scope, update name (Classic UI, Workspace or portal)', CATEGORY.CURRENT_RECORD, 'recordInfo', { pages: ['record'] }),

        // Form (4): change the open classic form until it reloads, for testing and debugging
        toolCommand('form.show', 'Show the hidden fields of this form (until it reloads)', CATEGORY.FORM, 'formDebug', { formChange: 'show', pages: ['classic-form', 'workspace-form'] }),
        toolCommand('form.edit', 'Make the read-only fields of this form editable (until it reloads)', CATEGORY.FORM, 'formDebug', { formChange: 'edit', pages: ['classic-form', 'workspace-form'] }),
        toolCommand('form.nomand', 'Turn off mandatory on every field of this form (until it reloads)', CATEGORY.FORM, 'formDebug', { formChange: 'nomand', pages: ['classic-form', 'workspace-form'] }),
        toolCommand('form.values', 'Every field of this form with its value and display value', CATEGORY.FORM, 'formValues', { pages: ['classic-form', 'workspace-form'] }),

        toolCommand('form.set', 'Set one field of this record, also when it is not on the form (saves at once, with your access)', CATEGORY.FORM, 'setField', { hint: '<field> [value]', minArgs: 1, pages: ['record'] }),
        toolCommand('form.log', 'Live log of field changes on this form: values, mandatory, hidden and read-only', CATEGORY.FORM, 'formLog', { pages: ['classic-form', 'workspace-form'] }),
        toolCommand('scratchpad', 'The values of g_scratchpad on this form', CATEGORY.FORM, 'scratchpad', { pages: ['classic-form'] }),
        toolCommand('rec.copy', 'A new form with the values of this record filled in (nothing is saved)', CATEGORY.CURRENT_RECORD, 'copyRecordToNew', { pages: ['record'] }),
        toolCommand('attach.paste', 'Paste a screenshot or a file from the clipboard as an attachment of this record', CATEGORY.CURRENT_RECORD, 'pasteAttachment', { pages: ['record'] }),
        toolCommand('attach.view', 'Attachments of this record, with a preview of images and text files', CATEGORY.CURRENT_RECORD, 'viewAttachments', { pages: ['record'] }),

        // List (5)
        toolCommand('list.addcol', 'Show more fields on this list, on this page only (without fields: remove them)', CATEGORY.LIST, 'addListColumns', { hint: '[fields]', pages: ['classic-list'] }),
        toolCommand('list.click', 'Turn click to copy on or off: a click on a cell copies its text', CATEGORY.LIST, 'cellCopy', { pages: ['classic-list'] }),
        toolCommand('list.sysids', 'Copy the sys_ids of the selected rows (or of every row on the page)', CATEGORY.LIST, 'listSysIds', { pages: ['classic-list'] }),
        toolCommand('list.sysidcol', 'Show or hide a sys_id column on this list (click a sys_id to copy it)', CATEGORY.LIST, 'listWithSysIdColumn', { pages: ['classic-list'] }),
        toolCommand('list.copy', 'Copy the rows of this list (the selected rows, or with "all" every record of its filter) as TSV, CSV or Markdown', CATEGORY.LIST, 'copyListCells', { hint: '[all] [csv|md] [labels] [id] [fields]', pages: ['classic-list'] }),
        toolCommand('query', 'Edit the encoded query of this list, with its meaning in words (or explain a query you type)', CATEGORY.LIST, 'queryEditor', { hint: '[encoded query]' }),
        toolCommand('list.count', 'Count the records that match this list\'s filter', CATEGORY.LIST, 'listCount', { pages: ['classic-list'] }),

        // Debug (6): the platform's session debug, written to the debugger window's session log
        toolCommand('debug.all', 'Session debug: turn on every kind', CATEGORY.DEBUG, 'sessionDebug', { debugType: 'all' }),
        toolCommand('debug.br', 'Session debug: business rules', CATEGORY.DEBUG, 'sessionDebug', { debugType: 'business_rule' }),
        toolCommand('debug.security', 'Session debug: security (ACLs)', CATEGORY.DEBUG, 'sessionDebug', { debugType: 'security' }),
        toolCommand('debug.sql', 'Session debug: SQL', CATEGORY.DEBUG, 'sessionDebug', { debugType: 'sql' }),
        toolCommand('debug.log', 'Session debug: log statements', CATEGORY.DEBUG, 'sessionDebug', { debugType: 'log' }),
        toolCommand('debug.off', 'Turn off session debugging', CATEGORY.DEBUG, 'sessionDebug', { debugType: 'all', debugOff: true }),

        // Copy (6)
        toolCommand('copy.sysid', 'Copy the sys_id of the current record', CATEGORY.COPY, 'copySysId', { pages: ['record'] }),
        toolCommand('copy.url', 'Copy a link to the current record or list', CATEGORY.COPY, 'copyUrl'),
        toolCommand('copy.table', 'Copy the current table name', CATEGORY.COPY, 'copyTable', { pages: ['table'] }),
        toolCommand('copy.query', 'Copy the encoded query of the current list', CATEGORY.COPY, 'copyQuery', { pages: ['classic-list'] }),
        toolCommand('copy.record', 'Copy table and sys_id ("incident:9d38...")', CATEGORY.COPY, 'copyRecord', { pages: ['record'] }),
        toolCommand('copy.gr', 'Copy a GlideRecord snippet for the current record or list', CATEGORY.COPY, 'copyGlideRecord', { pages: ['table'] }),

        // Tools (20)
        toolCommand('tn', 'Show or hide technical names on this page (Classic UI, Workspace or portal)', CATEGORY.TOOLS, 'toggleTechnicalNames'),
        toolCommand('tn.ws', 'Turn technical names in Workspaces on or off (saved)', CATEGORY.TOOLS, 'toggleWorkspaceNamesSwitch'),
        toolCommand('tn.widgets', 'Turn the links to the widget editor on portal widgets on or off (saved)', CATEGORY.TOOLS, 'togglePortalWidgetsSwitch'),
        toolCommand('tn.items', 'Turn the links to the catalog item record on portal pages on or off (saved)', CATEGORY.TOOLS, 'togglePortalItemLinksSwitch'),
        toolCommand('tn.portal', 'Turn technical names in portals on or off (saved)', CATEGORY.TOOLS, 'togglePortalNamesSwitch'),
        toolCommand('ws.link', 'Copy a link that opens this Workspace page with the app loaded (to share or keep)', CATEGORY.TOOLS, 'copyWorkspaceLink', { pages: ['workspace'] }),
        toolCommand('report', 'Copy a problem report: versions, browser, page kind, settings and the perf numbers; no names, URLs or record data', CATEGORY.TOOLS, 'problemReport'),
        toolCommand('health', 'Instance health: Instance Scan findings, slow queries and transactions, skipped upgrade changes', CATEGORY.TOOLS, 'instanceHealth'),
        toolCommand('perf', "The app's own work on this page: time per job and requests (heavy forms and lists)", CATEGORY.TOOLS, 'performance'),
        toolCommand('ua', 'Turn the links to UI actions next to buttons on or off (saved)', CATEGORY.TOOLS, 'toggleUiActionLinksSwitch'),
        toolCommand('header', 'Show or hide the scope and update set in the header (saved)', CATEGORY.TOOLS, 'toggleHeaderContextSwitch'),
        toolCommand('sysid', 'Find the record a sys_id belongs to', CATEGORY.TOOLS, 'findSysId', { hint: '<sys_id>', minArgs: 1 }),
        toolCommand('code', 'Code search across all scopes', CATEGORY.TOOLS, 'codeSearch', { hint: '[text]' }),
        toolCommand('us.switch', 'Switch the current update set', CATEGORY.TOOLS, 'switchUpdateSet', { hint: '[name]' }),
        toolCommand('scope.switch', 'Switch the current application scope', CATEGORY.TOOLS, 'switchScope', { hint: '[name]' }),
        toolCommand('elevate', "Elevate a role with ServiceNow's own dialog (security_admin and others)", CATEGORY.TOOLS, 'elevateRole'),
        toolCommand('domain', 'Switch the domain of your session', CATEGORY.TOOLS, 'switchDomain', { hint: '[name]' }),
        toolCommand('lang', 'Switch your language', CATEGORY.TOOLS, 'switchLanguage', { hint: '[name]' }),
        toolCommand('tx.cancel', 'Cancel the transactions your session is running now', CATEGORY.TOOLS, 'cancelTransactions'),
        toolCommand('status', 'Show the current update set and application scope', CATEGORY.TOOLS, 'showStatus'),
        toolCommand('access', 'Access check: the ACLs and query rules that decide if a user can read or change this table, record or field', CATEGORY.TOOLS, 'accessCheck', { hint: '[user] [field]', pages: ['table'] }),
        toolCommand('us.add', 'Add this record, or the selected rows of this list, to the current update set', CATEGORY.UPDATE_SETS, 'addToUpdateSet', { pages: ['table'], role: 'power' }),
        toolCommand('diff', 'Compare this record with its earlier versions, field by field', CATEGORY.CURRENT_RECORD, 'compareVersions', { pages: ['record'] }),
        toolCommand('imp', 'Impersonate a user', CATEGORY.TOOLS, 'impersonate', { hint: '[name]', role: 'power' }),
        toolCommand('imp.group', 'Impersonate a member of a group', CATEGORY.TOOLS, 'impersonateGroupMember', { hint: '[group]', role: 'power' }),
        // No role: the user acted as rarely has the power role, and this only goes back to who started it.
        toolCommand('unimp', 'End impersonation', CATEGORY.TOOLS, 'endImpersonation'),
        toolCommand('script', 'Run a background script', CATEGORY.TOOLS, 'scriptRunner', { role: 'power' }),
        toolCommand('field.info', 'Field details on the current form (also: double-click a label)', CATEGORY.TOOLS, 'fieldInfo', { hint: '<field>', minArgs: 1, pages: ['form'] }),
        toolCommand('field.who', 'Everything that sets, controls or reads a field: business rules, client scripts, UI and data policies, ACLs, imports...', CATEGORY.TOOLS, 'openDiagnostics', { diagnostics: 'field', hint: '<[table.]field>', minArgs: 1 }),

        // Diagnostics page (5 more): errors in the logs, script checks, best practices, rules
        toolCommand('log.scan', 'Scan the logs: errors grouped and ranked by criticality, with likely causes and fixes', CATEGORY.LOGS, 'openDiagnostics', { diagnostics: 'errors', hint: '[hours]' }),
        toolCommand('lint', 'Check the scripts of this record for common mistakes, with what to do instead', CATEGORY.DEVELOPMENT, 'openDiagnostics', { diagnostics: 'record', pages: ['record'] }),
        toolCommand('lint.app', 'Check every script of an application for common mistakes (your current scope, or the one named)', CATEGORY.DEVELOPMENT, 'openDiagnostics', { diagnostics: 'scope', hint: '[scope]' }),
        toolCommand('lint.rules', 'Choose the code check rules: their levels, tabs or spaces, line length, quotes', CATEGORY.DEVELOPMENT, 'openDiagnostics', { diagnostics: 'rules' }),
        toolCommand('practices', 'Best practices of the instance: security settings, risky ACLs, slow rules, your recent scripts', CATEGORY.DEVELOPMENT, 'openDiagnostics', { diagnostics: 'practices' }),
        toolCommand('fill', 'Fill the empty mandatory fields of this form or catalog item with test data: Classic UI, Workspace or portal (does not save or submit)', CATEGORY.TOOLS, 'fillMandatory', { pages: ['form'] })
    ].map((command) => ({ ...command, source: 'built-in' })));

    /* ====================================================================== *
     * 4. Runtime state
     * ====================================================================== */

    const state = {
        /** @type {CommandDefinition[]} */ sharedCommands: [],
        /** @type {CommandDefinition[]} */ customCommands: [],
        /** @type {Map<string, CommandDefinition>} */ commandsByName: new Map(),
        /** Entries currently shown in the active list view. */ visibleEntries: [],
        selectedIndex: 0,
        /** Open palette nodes, or null. */ palette: null,
        /** The settings group last shown. */ settingsTab: 'general',
        /** app is the master switch (on unless turned off); the others need it on. */
        enabled: { app: true, classic: false, workspaceFields: false, headerContext: false, portal: false, portalWidgets: false, portalItemLinks: false, uiActionLinks: false, instanceLabel: true, allCommands: false, privacy: false, editWarning: false },
        /** Choices with more than two values: colors and the palette shortcut. */
        choices: { theme: 'instance', shortcut: 'slash', labelColor: 'blue', labelText: '' },
        /** Values returned by GET {restBase}/config. */
        server: { loaded: false, scriptRunnerEnabled: false, hasPowerRole: false, updateSetHelper: null, impersonating: null, version: '', platformBuild: '', policy: { regulated: false, disabledCommands: [] }, roles: {} },
        /** The current application's sys_id, once the header or the palette read it (for "-s"). */
        currentScopeId: '',
        /** The last warnings the app logged (for "report"); messages only, no details. */
        warnings: [],
        /** Keeps the instance label in front of the tab title. */
        instanceTitleObserver: null,
        /** The label in front of the tab title: the one wanted and the one the app put there. */
        titlePrefix: { wanted: '', shown: '' },
        /** Undo functions for every decoration applied to the page. */
        decorationUndo: [],
        decorationsActive: false,
        /** Set by "tn": keeps the page undecorated even when the switch is on. */
        decorationsHiddenByUser: false,
        pageObserver: null,
        doubleClickBound: false,
        timing: { decoratedAt: null, decoratedBeforeLoad: null },
        /** Timings of the app's own jobs and the requests it sends (see "perf"). */
        perf: { jobs: new Map(), requests: 0, paths: [] },
        /** Technical names on Workspace forms (top window only). */
        workspaceNames: { active: false, override: null, timer: 0, elements: new Set(), fieldLabels: new Set(), listLabels: new Set(), listStyles: new Set() },
        /** Technical names on portal forms: the fields changed, so they can be restored. */
        portalNames: { active: false, override: null, timer: 0, fields: [], labels: new Set() },
        uiActionLinks: { timer: 0 },
        /** @type {Map<string, string>} action sys_id -> its table */
        uiActionTables: new Map(),
        /** @type {Map<string, Promise<void>>} action sys_id -> the request that reads its table */
        uiActionTableRequests: new Map(),
        workspaceLinksBound: false,
        /** The double-click for portal field details is bound once. */
        portalFieldInfoBound: false,
        /** The ticker of the widget links on portal pages, or 0. */
        portalWidgetsTimer: 0,
        portalItemsTimer: 0,
        /** @type {Map<string, string>} recorded keys -> the command line they run */
        commandShortcuts: new Map(),
        /** True while the settings record a new palette shortcut. */
        recordingShortcut: false,
        /** Scope and update set in the header (top window only). */
        header: { data: null, loading: null, loadedAt: 0, timer: 0, reloadQueued: false, warned: false, element: null },
        /** Set after a 401: no more requests from this page. */
        sessionEnded: false
    };

    /* ====================================================================== *
     * 5. Environment helpers
     * ====================================================================== */

    /**
     * Warnings only for real problems. Once the session has ended (401), nothing is logged:
     * the page is about to show the login screen and every request would fail.
     */
    const WARNINGS_KEPT = 15;
    const log = {
        warn: (message, ...details) => {
            if (state.sessionEnded || details.some((detail) => detail?.sessionEnded)) return;
            console.warn(('' + CONFIG.logPrefix + ' ' + message), ...details);
            state.warnings.push(new Date().toISOString().slice(11, 19) + ' ' + String(message).slice(0, 200));
            if (state.warnings.length > WARNINGS_KEPT) state.warnings.shift();
        }
    };

    /** The session expired or the user logged out: stop every background request. */
    function endSession() {
        if (state.sessionEnded) return;
        state.sessionEnded = true;
        stopTicker(state.header.timer);
        state.header.timer = 0;
    }

    /**
     * Workspaces live under /now/...; the classic shell (/now/nav/ui/...) still hosts classic pages.
     * @returns {'classic'|'workspace'}
     */
    function detectUiContext() {
        if (isPortalPage()) return 'portal';
        const path = window.location.pathname ?? '';
        return path.startsWith('/now/') && !path.startsWith('/now/nav/ui/') ? 'workspace' : 'classic';
    }

    /**
     * A Service Portal page (Service Portal, Employee Center and other portals): an AngularJS
     * app with NOW.portal_id, and no g_user.
     */
    const isPortalPage = () => Boolean(window.NOW?.portal_id) && typeof window.angular?.element === 'function';

    /** Checked on every use: the Next Experience top window changes pages without reloading. */
    const uiContext = () => detectUiContext();

    /** @returns {boolean} true when this window is the Next Experience classic shell. */
    const isClassicShell = () => (window.location.pathname ?? '').startsWith('/now/nav/ui/');

    /**
     * The Next Experience top window (classic shell or a Workspace). It hosts the header and,
     * in Workspaces, the forms. Global UI Scripts never run here; classic pages load this script into it.
     */
    const IS_NEXT_TOP = window === window.top && (window.location.pathname ?? '').startsWith('/now/');

    const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform ?? '');

    /** This script's own URL, used to load the same version into the top window. */
    const OWN_SCRIPT_URL = document.currentScript?.src
        ?? Array.from(document.scripts).map((script) => script.src).find((src) => src.includes('iau_command_palette.jsdbx'))
        ?? '';

    /**
     * Client-side role check (a convenience: ACLs and the REST API enforce access).
     * hasRole() is true for admins, so admins never need the app roles.
     * @param {string} role
     * @returns {boolean}
     */
    function currentUserHasRole(role) {
        try {
            if (typeof g_user !== 'undefined' && typeof g_user.hasRole === 'function') return g_user.hasRole(role);
        } catch { /* fall through to NOW.user */ }
        const roles = String(window.NOW?.user?.roles ?? '').split(',');
        return roles.includes(role) || roles.includes('admin');
    }

    /** @returns {string|null} The logged-in user's sys_id. */
    function currentUserSysId() {
        try {
            if (typeof g_user !== 'undefined' && g_user.userID) return g_user.userID;
        } catch { /* fall through */ }
        return window.NOW?.user?.userID ?? window.NOW?.user_id ?? null;
    }

    /** @returns {string} The CSRF token for same-origin REST calls. */
    function sessionToken() {
        if (window.g_ck) return window.g_ck;
        try {
            return window.top.g_ck ?? '';
        } catch {
            return ''; // the instance is shown in a frame of another site
        }
    }

    /* ---------- Page context ---------- */

    /** The iframes of the classic shell: window.frames leaves out those inside a shadow root. */
    const FRAME_SCAN_MS = 1000;
    const shellFrames = { at: 0, elements: [] };
    function classicShellFrames() {
        if (!isClassicShell()) return [];
        const { at, elements } = shellFrames;
        // form.log asks several times a second: the page is searched at most once a second.
        if (Date.now() - at > FRAME_SCAN_MS || elements.some((element) => !element.isConnected)) {
            shellFrames.at = Date.now();
            shellFrames.elements = [];
            forEachDeep(document, (element) => { if (element.tagName === 'IFRAME') shellFrames.elements.push(element); });
        }
        return shellFrames.elements.map((element) => element.contentWindow).filter(Boolean);
    }

    /**
     * Same-origin windows that may hold the classic form or list:
     * this window first, then its frames (the classic shell hosts pages in an iframe).
     * @returns {Window[]}
     */
    function candidateWindows() {
        const frames = Array.from({ length: window.frames.length }, (_, index) => window.frames[index]);
        const windows = [window];
        for (const frame of new Set([...frames, ...classicShellFrames()])) {
            try {
                if (frame.location.origin === window.location.origin) windows.push(frame);
            } catch { /* cross-origin frame */ }
        }
        return windows;
    }

    /** A new form can already have the sys_id its record will get: it is no record yet. */
    function isNewRecordForm(form) {
        try {
            return typeof form.isNewRecord === 'function' && form.isNewRecord() === true;
        } catch {
            return false;
        }
    }

    /**
     * Portals: the record of the page (?table=...&sys_id=..., ticket and form pages), the catalog
     * item, or the record of a form widget on the page.
     * @param {PageContext} context
     * @returns {PageContext}
     */
    function portalPageContext(context) {
        context.kind = 'portal';
        try { context.hasForm = portalForms().length > 0; } catch { /* no forms */ }
        const params = new URLSearchParams(window.location.search);
        const id = params.get('sys_id') ?? '';
        const page = params.get('id') ?? '';
        if (TABLE_NAME_PATTERN.test(params.get('table') ?? '') && SYS_ID_PATTERN.test(id)) {
            context.table = params.get('table');
            context.sys_id = id;
            return context;
        }
        if (/^sc_cat_item/.test(page) && SYS_ID_PATTERN.test(id)) {
            context.table = 'sc_cat_item';
            context.sys_id = id;
            return context;
        }
        for (const form of portalForms()) {
            try {
                const table = form.getTableName();
                const recordId = form.getUniqueValue();
                if (table && SYS_ID_PATTERN.test(recordId ?? '')) {
                    context.table = table;
                    context.sys_id = recordId;
                    return context;
                }
            } catch { /* next form */ }
        }
        return context;
    }

    /**
     * Reads table, sys_id, list query and URL from the page behind the palette.
     * @returns {PageContext}
     */
    function getPageContext() {
        const context = { table: '', sys_id: '', query: '', url: window.location.pathname + window.location.search, kind: 'page', hasForm: false };

        for (const win of candidateWindows()) {
            try {
                const form = win.g_form;
                if (form && typeof form.getTableName === 'function' && form.getTableName()) {
                    context.table = form.getTableName();
                    const id = typeof form.getUniqueValue === 'function' ? form.getUniqueValue() : '';
                    context.sys_id = id && id !== '-1' && !isNewRecordForm(form) ? id : '';
                    context.url = win.location.pathname + win.location.search;
                    context.kind = 'classic-form';
                    context.hasForm = true;
                    return context;
                }
                const lists = win.GlideLists2 ? Object.values(win.GlideLists2).filter(Boolean) : [];
                if (lists.length) {
                    const list = lists[0];
                    context.table = (typeof list.getTableName === 'function' ? list.getTableName() : list.tableName) ?? '';
                    context.query = (typeof list.getQuery === 'function' ? list.getQuery() : list.query) ?? '';
                    context.url = win.location.pathname + win.location.search;
                    context.kind = 'classic-list';
                    return context;
                }
            } catch { /* try the next window */ }
        }

        if (isPortalPage()) return portalPageContext(context);

        // Workspaces: /now/<workspace>/record/<table>/<sys_id>
        if (uiContext() === 'workspace') context.kind = 'workspace';
        const workspaceRecord = window.location.pathname.match(/\/record\/([a-z0-9_]+)\/([0-9a-f]{32}|-1)/i);
        if (workspaceRecord) {
            context.kind = 'workspace';
            context.hasForm = true;
            if (workspaceRecord[2] === '-1') {
                context.table = workspaceRecord[1];
                return context;
            }
            [, context.table, context.sys_id] = workspaceRecord;
            return context;
        }
        // Plain classic URLs: /incident.do?sys_id=..., /incident_list.do
        const classicUrl = window.location.pathname.match(/^\/([a-z0-9_]+?)(_list)?\.do$/i);
        if (classicUrl) {
            context.table = classicUrl[1];
            context.kind = classicUrl[2] ? 'classic-list' : 'classic-form';
            const params = new URLSearchParams(window.location.search);
            const id = params.get('sys_id') ?? '';
            context.sys_id = /^[0-9a-f]{32}$/i.test(id) ? id : '';
            context.query = params.get('sysparm_query') ?? '';
        }
        return context;
    }

    /* ---------- Browser storage (per user) ---------- */

    const storageKey = (key) => ('' + key + '.' + (currentUserSysId() ?? 'anonymous'));

    /** @returns {*} Parsed value or the fallback. Never throws. */
    function readStorage(key, fallback) {
        try {
            const raw = window.localStorage.getItem(storageKey(key));
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    }

    function writeStorage(key, value) {
        try {
            window.localStorage.setItem(storageKey(key), JSON.stringify(value));
        } catch { /* storage full or blocked: non-essential */ }
    }

    /* ====================================================================== *
     * 6. Server communication (preferences, app REST API, platform endpoints)
     * ====================================================================== */

    /**
     * Same-origin JSON request with the session token.
     * @param {string} path
     * @param {{ method?: string, body?: unknown, contentType?: string }} [options] contentType: the body is sent as it is (a file)
     * @returns {Promise<any>} The parsed `result`, or the whole body when there is none.
     */
    async function requestJson(path, { method = 'GET', body, contentType } = {}) {
        if (state.sessionEnded) throw Object.assign(new Error('The session has ended.'), { sessionEnded: true });
        const headers = { Accept: 'application/json' };
        if (body !== undefined) headers['Content-Type'] = contentType ?? 'application/json';
        const token = sessionToken();
        if (token) headers['X-UserToken'] = token;
        recordRequest(path);

        const response = await fetch(path, {
            method,
            headers,
            credentials: 'same-origin',
            body: body === undefined || contentType ? body : JSON.stringify(body)
        });
        if (response.status === 401) {
            endSession();
            throw Object.assign(new Error('The session has ended.'), { sessionEnded: true });
        }
        const text = await response.text();
        let parsed = {};
        try {
            parsed = text ? JSON.parse(text) : {};
        } catch {
            // An HTML page instead of JSON (a login or error page): report the status, not a parse error.
            if (response.ok) throw new Error(('Unexpected response from ' + path));
        }
        if (!response.ok) {
            // Scripted REST errors arrive as { result: { error } }, platform errors as { error }.
            const message = parsed?.error?.message ?? parsed?.result?.error?.message ?? ('HTTP ' + response.status);
            throw new Error(message);
        }
        return parsed?.result ?? parsed;
    }

    /** An answer that should be a list. Some releases answer {"result":null} where there is none. */
    const asList = (answer) => (Array.isArray(answer) ? answer : []);

    /** Table API helper: always an array of records (display values unless raw). */
    async function queryTable(table, query, fields, limit = 20, raw = false) {
        const params = new URLSearchParams({
            sysparm_query: query,
            sysparm_fields: fields,
            sysparm_limit: String(limit),
            sysparm_display_value: raw ? 'false' : 'true',
            sysparm_exclude_reference_link: 'true'
        });
        return asList(await requestJson(('/api/now/table/' + table + '?' + params)));
    }

    async function findPreferenceRecord(name) {
        const user = currentUserSysId() ?? QUERY.CURRENT_USER;
        const params = new URLSearchParams({
            sysparm_limit: '1',
            sysparm_fields: 'sys_id,value',
            sysparm_query: ('name=' + name + '^user=' + user)
        });
        const result = await requestJson(('/api/now/table/sys_user_preference?' + params));
        return result?.[0] ?? null;
    }

    /**
     * Choices: the preference, the allowed values (first is the default) and their labels.
     * Shown as drop-downs in the settings and stored with the switches in the browser cache.
     */
    const CHOICE_PREFERENCES = Object.freeze({
        theme: {
            name: CONFIG.themePreference,
            label: 'Colors',
            description: 'Palette and documentation colors',
            options: [['instance', 'Instance theme (its colors and light or dark mode)'], ['system', 'Follow the system (light or dark)'], ['light', 'Light'], ['dark', 'Dark']]
        },
        shortcut: {
            name: CONFIG.shortcutPreference,
            label: 'Palette shortcut',
            description: 'Option/Alt + K always works too. Record keys to use your own',
            options: [['slash', 'Ctrl, Cmd or Option + /'], ['mod-k', 'Ctrl or Cmd + K'], ['alt-k', 'Option/Alt + K only']]
        },
        labelColor: {
            name: CONFIG.instanceLabelColorPreference,
            label: 'Instance label color',
            description: 'Your color for the label above',
            options: [['blue', 'Blue'], ['red', 'Red'], ['orange', 'Orange'], ['amber', 'Amber'], ['green', 'Green'], ['purple', 'Purple'], ['gray', 'Gray']]
        }
    });

    /** The instance label as stored: one line, no brackets (they mark it in the tab title), at most 40 characters. */
    // eslint-disable-next-line no-control-regex -- control characters are what this removes
    const cleanLabelText = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

    /** A stored value, or the default when it is missing or unknown. */
    const choiceValue = (key, value) => (CHOICE_PREFERENCES[key].options.some(([option]) => option === value) || (key === 'shortcut' && isRecordedShortcut(value))
        ? value
        : CHOICE_PREFERENCES[key].options[0][0]);

    /** Switch keys and the user preference behind each one. */
    const SWITCH_PREFERENCES = Object.freeze({
        classic: CONFIG.classicPreference,
        app: CONFIG.appPreference,
        workspaceFields: CONFIG.workspaceFieldsPreference,
        headerContext: CONFIG.headerContextPreference,
        portal: CONFIG.portalNamesPreference,
        portalWidgets: CONFIG.portalWidgetsPreference,
        portalItemLinks: CONFIG.portalItemLinksPreference,
        uiActionLinks: CONFIG.uiActionLinksPreference,
        instanceLabel: CONFIG.instanceLabelPreference,
        allCommands: CONFIG.allCommandsPreference,
        privacy: CONFIG.privacyPreference,
        editWarning: CONFIG.editWarningPreference
    });

    /** Switches that are on unless turned off; the others are off unless turned on. */
    const SWITCHES_ON_BY_DEFAULT = Object.freeze(['app', 'instanceLabel']);
    const switchValue = (key, value) => (SWITCHES_ON_BY_DEFAULT.includes(key) ? value !== false && value !== 'false' : value === true || value === 'true');

    /**
     * Reads every preference the app uses in one asynchronous request.
     * (The classic getPreference() makes a blocking request for each preference that the
     * platform did not preload, which held up every page.)
     * @returns {Promise<{ switches: Record<string, boolean>, customCommands: string }>}
     */
    async function fetchPreferences() {
        const names = [...Object.values(SWITCH_PREFERENCES), ...Object.values(CHOICE_PREFERENCES).map((choice) => choice.name), CONFIG.instanceLabelTextPreference, CONFIG.customCommandsPreference, CONFIG.commandShortcutsPreference];
        const params = new URLSearchParams({
            sysparm_fields: 'name,value',
            sysparm_limit: '40',
            sysparm_query: ('user=' + (currentUserSysId() ?? QUERY.CURRENT_USER) + '^nameIN' + names.join(','))
        });
        const rows = asList(await requestJson(('/api/now/table/sys_user_preference?' + params)));
        const values = new Map(rows.map((row) => [row.name, row.value]));
        const switches = {};
        for (const [key, name] of Object.entries(SWITCH_PREFERENCES)) switches[key] = switchValue(key, values.get(name));
        for (const [key, { name }] of Object.entries(CHOICE_PREFERENCES)) switches[key] = values.get(name) ?? '';
        switches.labelText = cleanLabelText(values.get(CONFIG.instanceLabelTextPreference));
        return { switches, customCommands: values.get(CONFIG.customCommandsPreference) ?? '', commandShortcuts: values.get(CONFIG.commandShortcutsPreference) ?? '' };
    }

    /** Caches the switches; the 'storage' event passes them to the other windows of this browser. */
    const rememberSwitches = () => writeStorage(CONFIG.storage.switches, { ...state.enabled, ...state.choices });

    /** Saves a user preference. @returns {Promise<boolean>} */
    async function writePreference(name, value) {
        try {
            if (typeof setPreference === 'function') {
                setPreference(name, value);
                return true;
            }
        } catch { /* fall through */ }
        try {
            const existing = await findPreferenceRecord(name);
            if (existing) {
                await requestJson(('/api/now/table/sys_user_preference/' + existing.sys_id), { method: 'PATCH', body: { value } });
            } else {
                const user = currentUserSysId();
                if (!user) throw new Error('Unknown user sys_id');
                await requestJson('/api/now/table/sys_user_preference', { method: 'POST', body: { name, value, user, type: 'string' } });
            }
            return true;
        } catch (error) {
            log.warn(('Could not save preference ' + name), error);
            return false;
        }
    }

    /** Platform endpoints used by the Next Experience header. */
    const PLATFORM_API = Object.freeze({
        updateSet: '/api/now/ui/concoursepicker/updateset',
        /** Current scope and update set in one small response. */
        current: '/api/now/ui/concoursepicker/current',
        application: '/api/now/ui/concoursepicker/application',
        impersonate: (userSysId) => ('/api/now/ui/impersonate/' + encodeURIComponent(userSysId)),
        codeSearch: '/api/sn_codesearch/code_search/search',
        domain: '/api/now/ui/concoursepicker/domain',
        language: '/api/now/ui/concoursepicker/language',
        cancelTransactions: '/cancel_my_transaction.do?sysparm_output=json'
    });

    /**
     * Loads team commands and feature flags from the app's REST API.
     * @param {{ quiet?: boolean }} [options] quiet: a refusal is expected (access check), log nothing.
     */
    async function loadServerConfig({ quiet = false } = {}) {
        state.server.impersonating = null; // never decided by an old answer
        try {
            const config = await requestJson((CONFIG.restBase + '/config'));
            state.sharedCommands = validateCustomCommands(config.sharedCommands ?? [], CATEGORY.SHARED)
                .valid.map((command) => ({ ...command, source: 'shared' }));
            state.server = {
                loaded: true,
                scriptRunnerEnabled: config.scriptRunnerEnabled === true,
                hasPowerRole: config.hasPowerRole === true,
                updateSetHelper: config.updateSetHelper === true,
                impersonating: typeof config.impersonating === 'boolean' ? config.impersonating : null,
                version: typeof config.version === 'string' ? config.version : '',
                platformBuild: typeof config.platformBuild === 'string' ? config.platformBuild : '',
                policy: {
                    regulated: config.policy?.regulated === true,
                    disabledCommands: Array.isArray(config.policy?.disabledCommands) ? config.policy.disabledCommands.map(String) : []
                },
                roles: { ...config.roles }
            };
            // Ended elsewhere: the entry must not be used later, by whoever signs in as that user.
            if (state.server.impersonating === false) saveImpersonation(null);
            applyInstanceLabel();
        } catch (error) {
            if (!quiet) log.warn('Could not load the app configuration; team commands are unavailable.', error);
        }
    }

    /** Asks for the configuration again when a command waits for it: the first request failed, or the app was off. */
    let configRetry = null;
    function retryServerConfig() {
        if (state.server.loaded || configRetry) return;
        configRetry = loadServerConfig().then(rebuildCommandIndex).finally(() => { configRetry = null; });
    }

    /* ====================================================================== *
     * 7. Command resolution (placeholders, readiness, URLs)
     * ====================================================================== */

    const TABLE_NAME_PATTERN = /^[a-z0-9_]+$/i;
    const SYS_ID_PATTERN = /^[0-9a-f]{32}$/i;
    const COMMAND_NAME_PATTERN = new RegExp(('^[a-z0-9._-]{1,' + CONFIG.limits.commandName + '}$'), 'i');
    /**
     * {arg}  {0}  {1}  {table}  {sys_id}  {query}  {url}
     * and fallbacks: {0|table} = argument 0, or the current table when none is typed.
     */
    const PLACEHOLDER_PATTERN = /\{(arg|\d+|table|sys_id|query|url)(?:\|(table|sys_id|query))?\}/g;
    const CONTEXT_KEYS = new Set(['table', 'sys_id', 'query', 'url']);

    /** Human names for context values in error messages. */
    const CONTEXT_LABEL = Object.freeze({
        table: 'a form or list', sys_id: 'a saved record', query: 'a list', url: 'a page'
    });

    const templatesOf = (command) => ('' + (command.url ?? '') + ' ' + (command.query ?? ''));

    /** @returns {Array<{ key: string, fallback?: string }>} Every placeholder a command uses. */
    function placeholdersOf(command) {
        return [...templatesOf(command).matchAll(PLACEHOLDER_PATTERN)].map(([, key, fallback]) => ({ key, fallback }));
    }

    /**
     * Number of arguments that must be typed (placeholders with a fallback are optional).
     * @param {CommandDefinition} command
     * @returns {number}
     */
    function requiredArgumentCount(command) {
        if (command.action) return command.minArgs ?? 0;
        let required = 0;
        for (const { key, fallback } of placeholdersOf(command)) {
            if (key === 'arg') required = Math.max(required, 1);
            else if (/^\d+$/.test(key) && !fallback) required = Math.max(required, Number(key) + 1);
        }
        return required;
    }

    /** Hint shown next to a command: "<text>", "[table]", "<arg1> <arg2>" or "". */
    function argumentHint(command) {
        if (command.hint) return command.hint;
        const required = requiredArgumentCount(command);
        if (!required) return '';
        if (templatesOf(command).includes('{arg}')) return '<text>';
        return Array.from({ length: required }, (_, index) => ('<arg' + (index + 1) + '>')).join(' ');
    }

    /** Removes "^" from typed values so they cannot add encoded-query conditions. */
    const sanitizeArgument = (value) => String(value ?? '').replace(/\^/g, ' ').trim();

    /**
     * Value for one placeholder, or "" when unavailable.
     * @param {{ key: string, fallback?: string }} placeholder
     * @param {string[]} args
     * @param {PageContext} context
     */
    function placeholderValue({ key, fallback }, args, context) {
        // Context values are used as they are (they come from the page): a query keeps its "^".
        if (CONTEXT_KEYS.has(key)) return String(context[key] ?? '');
        const typed = sanitizeArgument(key === 'arg' ? args.join(' ') : args[Number(key)]);
        return typed || (fallback ? String(context[fallback] ?? '') : '');
    }

    /**
     * Checks whether a command can run with these arguments on this page.
     * @param {CommandDefinition} command
     * @param {string[]} args
     * @param {PageContext} context
     * @returns {string|null} A message saying what is missing, or null when ready.
     */
    function readinessProblem(command, allArgs, context) {
        const options = opensList(command) ? splitTimeFilters(allArgs) : { args: allArgs };
        const { args } = options;
        if (options.problem) return options.problem;
        if (command.role === 'auditor' && state.server.loaded && !state.server.roles.auditor) return ('Needs the ' + APP_SCOPE + '.auditor role.');
        if (command.role === 'power' && !hasPowerAccess()) {
            return ('Needs the ' + CONFIG.powerRole + ' role.');
        }
        if (args.length < requiredArgumentCount(command)) {
            return ('Needs: ' + command.cmd + ' ' + argumentHint(command));
        }
        for (const placeholder of placeholdersOf(command)) {
            if (placeholderValue(placeholder, args, context)) continue;
            if (placeholder.key === 'query' && context.kind === 'classic-list') continue; // a list without a filter
            if (CONTEXT_KEYS.has(placeholder.key)) return ('Open ' + CONTEXT_LABEL[placeholder.key] + ' first.');
            if (placeholder.fallback) return ('Type ' + argumentHint(command) + ' or open ' + CONTEXT_LABEL[placeholder.fallback] + ' first.');
            return ('Needs: ' + command.cmd + ' ' + argumentHint(command));
        }
        return null;
    }

    /**
     * Replaces placeholders in a template.
     * @param {string} template
     * @param {string[]} args
     * @param {PageContext} context
     * @param {(value: string) => string} encode
     */
    function fillPlaceholders(template, args, context, encode) {
        return template.replace(PLACEHOLDER_PATTERN, (_, key, fallback) => encode(placeholderValue({ key, fallback }, args, context)));
    }

    /**
     * Builds the relative URL a navigation command opens.
     * @param {CommandDefinition} command
     * @param {string[]} args
     * @param {PageContext} [context]
     * @returns {string}
     */
    function buildCommandUrl(command, allArgs, context = getPageContext()) {
        const { args, filters, sort = [] } = opensList(command) ? splitTimeFilters(allArgs) : { args: allArgs, filters: [] };
        if (command.url) {
            const url = fillPlaceholders(command.url, args, context, encodeURIComponent);
            return filters.length || sort.length ? addToListUrl(url, filters, sort) : url;
        }
        if (command.isNew) return ('/' + command.table + '.do?sys_id=-1');
        const query = withTimeFilters(fillPlaceholders(command.query ?? '', args, context, (value) => value), filters, sort);
        return ('/' + command.table + '_list.do' + (query ? ('?sysparm_query=' + encodeURIComponent(query)) : ''));
    }

    /* ---------- Time filters on list commands ("inc -c3d", "log.err -u15m") ----------
     * -c<n><unit> keeps records created in the last n units, -u<n><unit> those updated;
     * units m (minutes), h (hours), d (days), w (weeks). Several can be combined.
     */
    const TIME_FILTER_PATTERN = /^-([cu])(\d{1,4})([mhdw])$/i;
    const TIME_FILTER_FIELD = Object.freeze({ c: 'sys_created_on', u: 'sys_updated_on' });

    /** Commands that open a list: table commands, and URL commands that open a _list.do page. */
    const opensList = (command) => Boolean(command && !command.isNew && !command.action && (command.table || /_list\.do(\?|$)/.test(command.url ?? '')));

    /* ---------- Field filters and switches on list commands ----------
     * -field:value        equals; several values with commas; !value negates; empty and !empty
     * -field:*text*       contains; text* starts with; *text ends with; >5, <=5 compare
     * -field:"two words"  a value with spaces
     * -a, -m, -s          active; last updated by me; in my current application
     * -o:field -od:field  sort by a field, ascending or descending (replaces the command's order)
     * -g:field            group by a field
     * -rl:table.field:n   records that n records of another table point to (default at least 1)
     */
    const FIELD_FILTER_PATTERN = /^-([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*):(.+)$/i;
    const RELATED_FILTER_PATTERN = /^([a-z0-9_]+)\.([a-z0-9_]+)(?::(>=|<=|=|>|<)?(\d{1,6}))?$/i;
    const FIELD_NAME_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/i;

    /** One "-field:value" as an encoded condition, or null when it cannot be one. */
    function fieldCondition(field, typed) {
        const value = sanitizeArgument(typed.replace(/^(!?)"(.*)"$/, '$1$2'));
        const not = value.startsWith('!');
        const text = not ? value.slice(1) : value;
        if (!text) return null;
        if (/^empty$/i.test(text)) return field + (not ? 'ISNOTEMPTY' : 'ISEMPTY');
        const compared = /^(>=|<=|>|<)(.+)$/.exec(text);
        if (compared) return not ? null : field + compared[1] + compared[2];
        const starts = text.startsWith('*');
        const ends = text.endsWith('*');
        const bare = text.replace(/^\*/, '').replace(/\*$/, '');
        if (starts || ends) {
            if (!bare) return null;
            if (starts && ends) return field + (not ? 'NOT LIKE' : 'LIKE') + bare;
            return not ? null : field + (ends ? 'STARTSWITH' : 'ENDSWITH') + bare;
        }
        if (text.includes(',')) return field + (not ? 'NOT IN' : 'IN') + text.split(',').map((part) => part.trim()).filter(Boolean).join(',');
        return field + (not ? '!=' : '=') + text;
    }

    /**
     * Splits what was typed after a list command into its arguments and the filters.
     * @param {string[]} args
     * @returns {{ args: string[], filters: string[], sort: string[], fields: { table?: string, field: string }[], problem: string|null }}
     *     sort: ORDERBY and GROUPBY parts; fields: the fields named, to check that they exist
     */
    function splitTimeFilters(args = []) {
        const result = { args: [], filters: [], sort: [], fields: [], problem: null };
        for (const arg of args) {
            const match = TIME_FILTER_PATTERN.exec(arg);
            if (match) {
                const amount = Number(match[2]);
                const unit = match[3].toLowerCase();
                const since = unit === 'm' ? ('gs.minutesAgoStart(' + amount + ')')
                    : unit === 'h' ? ('gs.hoursAgoStart(' + amount + ')')
                    : ('gs.daysAgoStart(' + (unit === 'w' ? amount * 7 : amount) + ')');
                result.filters.push(TIME_FILTER_FIELD[match[1].toLowerCase()] + '>=javascript:' + since);
            } else if (/^-[ams]$/i.test(arg)) {
                const key = arg[1].toLowerCase();
                if (key === 's' && !state.currentScopeId) result.problem ??= 'The current application is not known yet. Try again in a moment.';
                result.filters.push(key === 'a' ? 'active=true' : key === 'm' ? 'sys_updated_by=' + CURRENT_USER_NAME : 'sys_scope=' + state.currentScopeId);
                if (key !== 'm') result.fields.push({ field: key === 'a' ? 'active' : 'sys_scope' });
            } else {
                addFieldFilter(arg, result);
            }
        }
        return result;
    }

    /** The "-name:value" part of splitTimeFilters; anything else stays an argument. */
    function addFieldFilter(arg, result) {
        const match = FIELD_FILTER_PATTERN.exec(arg);
        if (!match) { result.args.push(arg); return; }
        const name = match[1].toLowerCase();
        const value = match[2];
        if (name === 'rl') {
            const related = RELATED_FILTER_PATTERN.exec(value);
            if (!related) { result.problem ??= 'Write a related filter as -rl:table.field, or -rl:table.field:0 for none.'; return; }
            const [, table, field, operator, count] = related;
            result.filters.push('RLQUERY' + table + '.' + field + ',' + (count === undefined ? '>=1' : (operator ?? '=') + count) + '^ENDRLQUERY');
            result.fields.push({ table: table.toLowerCase(), field: field.toLowerCase() });
        } else if (name === 'o' || name === 'od' || name === 'g') {
            if (!FIELD_NAME_PATTERN.test(value)) { result.problem ??= 'Write a field after -' + name + ':, for example -' + name + ':priority.'; return; }
            result.sort.push((name === 'g' ? 'GROUPBY' : name === 'od' ? 'ORDERBYDESC' : 'ORDERBY') + value);
            result.fields.push({ field: value.toLowerCase() });
        } else {
            const condition = fieldCondition(name, value);
            if (!condition) { result.problem ??= 'Not a filter: ' + arg + '. Examples: -priority:1,2  -state:!6  -name:*text*  -assigned_to:empty'; return; }
            result.filters.push(condition);
            result.fields.push({ field: name });
        }
    }

    /** The fields a list command's filters name, with the table the URL opens. */
    function filteredFields(url, args) {
        const table = new URL(url, window.location.origin).pathname.replace(/^\//, '').replace(/_list\.do$/, '');
        if (!TABLE_NAME_PATTERN.test(table)) return [];
        return splitTimeFilters(args).fields.map((item) => ({ table: item.table ?? table, field: item.field }));
    }

    const SYSTEM_FIELD_PATTERN = /^(sys_(id|created_on|created_by|updated_on|updated_by|mod_count)|ref_.+)$/;
    const fieldsKnown = new Map();

    /**
     * The fields that do not exist on their table (only the first part of a dot-walked one is
     * checked). None when the tables cannot be read: then nothing can be said.
     * @param {{ table: string, field: string }[]} items
     * @returns {Promise<string[]>}
     */
    async function unknownFields(items) {
        const unknown = [];
        for (const { table, field } of items) {
            const name = field.split('.')[0];
            if (SYSTEM_FIELD_PATTERN.test(name)) continue;
            const key = table + '.' + name;
            if (!fieldsKnown.has(key)) {
                const [known] = await queryTable('sys_db_object', 'name=' + table, 'name', 1);
                if (!known) continue;
                const chain = await tableHierarchy(table);
                const rows = await queryTable('sys_dictionary', 'nameIN' + chain.join(',') + '^element=' + name, 'element', 1);
                fieldsKnown.set(key, rows.length > 0);
            }
            if (!fieldsKnown.get(key)) unknown.push(key);
        }
        return unknown;
    }

    /** The parts of an encoded query. "^^" is a caret inside a value, not a separator. */
    const splitQuery = (query) => String(query ?? '').match(/(?:\^\^|[^^])+/g) ?? [];

    /**
     * Adds conditions to an encoded query, before its order; sort replaces that order. "^NQ"
     * starts another query whose records are added, so each of them gets the conditions.
     */
    function withTimeFilters(query, filters, sort = []) {
        if (!filters.length && !sort.length) return query;
        const isOrder = (part) => /^(ORDERBY|GROUPBY)/.test(part);
        const parts = splitQuery(query);
        const conditions = [];
        for (const part of parts.filter((item) => !isOrder(item))) {
            if (part.startsWith('NQ') && conditions.length) conditions.push(...filters);
            conditions.push(part);
        }
        const replacesOrder = sort.some((part) => part.startsWith('ORDERBY'));
        const order = parts.filter((part) => isOrder(part) && !(replacesOrder && part.startsWith('ORDERBY')));
        return [...conditions, ...filters, ...order, ...sort].join('^');
    }

    /** Adds conditions to the sysparm_query of a relative list URL. */
    function addToListUrl(url, filters, sort = []) {
        const parsed = new URL(url, window.location.origin);
        parsed.searchParams.set('sysparm_query', withTimeFilters(parsed.searchParams.get('sysparm_query') ?? '', filters, sort));
        // "/.//host/a_list.do" has the path "//host/a_list.do", which alone would name another host.
        return parsed.pathname.replace(/^\/{2,}/, '/') + parsed.search;
    }

    /** What a browser reads as an address of its own, not as a path: "https:", "javascript:", "//host", " //host". */
    const OWN_ADDRESS_PATTERN = /^(?:[a-z][a-z0-9+.-]*:|[\s/])/i;

    /**
     * The one check for every URL the app opens: a path on this instance and nothing else.
     * The server has the same rule for team commands (IAUService._isSafeRelativeUrl).
     * The browser drops tabs and line breaks and reads "\" as "/", so "/\t/host" would leave the
     * instance; the path is looked at again after the browser's own reading of it.
     * @returns {boolean}
     */
    function isSafeRelativeUrl(url) {
        // eslint-disable-next-line no-control-regex -- control characters are what this refuses
        if (typeof url !== 'string' || !/^\/(?!\/)/.test(url) || /[\u0000-\u001f\u007f\\]/.test(url)) return false;
        try {
            const parsed = new URL(url, window.location.origin);
            // The classic shell gets the address without its first slash: "/https://..." must not become one of another site.
            return parsed.origin === window.location.origin && ![url, parsed.pathname].some((path) => OWN_ADDRESS_PATTERN.test(path.slice(1)));
        } catch {
            return false;
        }
    }

    const BLOCKED_TAB_MESSAGE = 'The browser blocked the new tab. Allow pop-ups for this instance, or press Shift + Enter to open it in this tab.';

    /**
     * Opens a same-origin page in a new tab and says so when the browser blocks it. Not opened with
     * "noopener", which makes window.open return null even when the tab opens; the new tab's link
     * back to this one is cut right after instead.
     * @returns {boolean} false when the browser blocked the new tab
     */
    function openInNewTab(url) {
        const win = window.open(url, '_blank');
        if (!win) {
            showToast(BLOCKED_TAB_MESSAGE);
            return false;
        }
        try { win.opener = null; } catch { /* already navigated away */ }
        return true;
    }

    /**
     * Opens a relative URL. Commands open a new tab by default (Enter); Shift + Enter opens
     * them in this tab instead, on classic pages only. Workspaces always use a new tab.
     * In the classic shell, this tab keeps the Next Experience header.
     * @param {string} url
     * @param {{ inNewTab?: boolean }} [options]
     */
    function navigateTo(url, { inNewTab = false } = {}) {
        if (!isSafeRelativeUrl(url)) {
            showToast('Not opened: the address is not a page of this instance.');
            return;
        }
        if (inNewTab || uiContext() === 'workspace') {
            // A Workspace in a new tab goes through the launcher, so the app is there from its first page.
            if (isOwnShellTarget(url)) {
                if (!openWithApp(url)) showToast(BLOCKED_TAB_MESSAGE);
            } else {
                openInNewTab(isWorkspaceTarget(url) ? workspaceLauncherUrl(url) : url);
            }
        } else if (isClassicShell()) {
            window.location.assign(('/now/nav/ui/classic/params/target/' + encodeURIComponent(url.replace(/^\//, ''))));
        } else {
            window.location.assign(url);
        }
    }

    /* ====================================================================== *
     * 8. Custom and team commands
     * ====================================================================== */

    /**
     * Validates user-supplied command objects (personal JSON or the team property).
     * @param {unknown} items
     * @param {string} [category]
     * @returns {{ valid: CommandDefinition[], errors: string[] }}
     */
    function validateCustomCommands(items, category = CATEGORY.CUSTOM) {
        if (!Array.isArray(items)) return { valid: [], errors: ['The JSON must be an array of command objects.'] };

        const { limits } = CONFIG;
        const valid = [];
        const errors = [];
        items.forEach((item, index) => {
            const prefix = ('Item ' + (index + 1) + ': ');
            if (!item || typeof item !== 'object') return errors.push((prefix + 'must be an object.'));
            if (typeof item.cmd !== 'string' || !COMMAND_NAME_PATTERN.test(item.cmd)) {
                return errors.push(('' + prefix + '"cmd" is required (letters, digits, . _ -, max ' + limits.commandName + ').'));
            }
            const hasUrl = typeof item.url === 'string' && item.url.length > 0;
            const hasTable = typeof item.table === 'string' && item.table.length > 0;
            if (hasUrl === hasTable) return errors.push((prefix + 'provide either "url" or "table" (not both).'));
            if (hasUrl && !isSafeRelativeUrl(item.url)) return errors.push((prefix + '"url" must be a relative path on this instance, starting with a single "/", without "\\" or line breaks.'));
            if (hasTable && !TABLE_NAME_PATTERN.test(item.table)) return errors.push((prefix + '"table" is not a valid table name.'));
            if (item.query !== undefined && (typeof item.query !== 'string' || item.query.length > limits.query)) {
                return errors.push(('' + prefix + '"query" must be a string under ' + limits.query + ' characters.'));
            }
            valid.push({
                cmd: item.cmd.toLowerCase(),
                title: String(item.title || item.cmd).slice(0, limits.title),
                category,
                url: hasUrl ? item.url : undefined,
                table: hasTable ? item.table : undefined,
                query: item.query ?? '',
                isNew: item.isNew === true,
                hint: item.hint ? String(item.hint).slice(0, limits.hint) : undefined
            });
        });
        return { valid, errors };
    }

    /** Reduces a command to the fields a user writes in JSON. */
    function toEditableJson({ cmd, title, url, table, query, isNew, hint }) {
        return { cmd, title, ...(url && { url }), ...(table && { table }), ...(query && { query }), ...(isNew && { isNew: true }), ...(hint && { hint }) };
    }

    /** @param {string} raw The JSON stored in the custom commands preference. */
    function loadCustomCommands(raw) {
        state.customCommands = [];
        if (!raw) return;
        try {
            state.customCommands = validateCustomCommands(JSON.parse(raw)).valid.map((command) => ({ ...command, source: 'custom' }));
        } catch {
            log.warn(('Invalid custom command JSON in preference ' + CONFIG.customCommandsPreference));
        }
    }

    /** Built-in < team < personal: later sources replace earlier ones with the same name. */
    function rebuildCommandIndex() {
        state.commandsByName = new Map(
            [...BUILT_IN_COMMANDS, ...state.sharedCommands, ...state.customCommands]
                .filter((command) => !state.server.policy.disabledCommands.includes(command.cmd))
                .map((command) => [command.cmd, command])
        );
    }

    /* ====================================================================== *
     * 9. Search, fuzzy matching and recent commands
     * ====================================================================== */

    function parseInput(text) {
        // A filter value may hold spaces in quotes: -short_description:"printer jam"
        const [first = '', ...args] = String(text).match(/-[a-z0-9_.]+:!?"[^"]*"|\S+/gi) ?? [];
        return { commandName: first.toLowerCase(), args };
    }

    /** Palette-only entries. */
    const PALETTE_ACTIONS = Object.freeze([
        { cmd: ':settings', title: 'Switches and choices: Classic UI, Workspaces, portals, header scope and update set, colors, palette shortcut', category: CATEGORY.PALETTE, source: 'palette', run: () => showSettingsView() },
        { cmd: ':export', title: 'Copy your own settings (switches, colors, instance label, shortcuts, custom commands and :keys) to paste on another instance. System properties are not copied', category: CATEGORY.PALETTE, source: 'palette', run: () => copySettings() },
        { cmd: ':import', title: 'Paste settings copied from another instance', category: CATEGORY.PALETTE, source: 'palette', run: () => showSettingsImport() },
        { cmd: ':custom', title: 'Manage your custom commands (JSON)', category: CATEGORY.PALETTE, source: 'palette', run: () => showCustomCommandEditor() },
        { cmd: ':reset', title: 'Delete all your custom commands', category: CATEGORY.PALETTE, source: 'palette', run: () => confirmDeleteCustomCommands() },
        { cmd: ':keys', title: 'Keyboard shortcuts for commands: press keys to run a command directly', category: CATEGORY.PALETTE, source: 'palette', run: () => showCommandShortcuts() },
        { cmd: ':history', title: 'Clear recent commands', category: CATEGORY.PALETTE, source: 'palette', run: () => clearHistory() },
        { cmd: ':docs', title: 'Open the documentation', category: CATEGORY.PALETTE, source: 'palette', run: () => { closePalette(); navigateTo(('/' + APP_SCOPE + '_docs.do'), { inNewTab: true }); } }
    ]);

    const MATCH_RANK = Object.freeze({ EXACT: 0, PREFIX: 1, CONTAINS: 2, DESCRIPTION: 3, FUZZY: 4 });

    /**
     * True when every character of `needle` appears in `haystack` in order ("incmy" ~ "inc.my").
     * @param {string} needle
     * @param {string} haystack
     */
    function fuzzyMatches(needle, haystack) {
        let position = 0;
        for (const character of needle) {
            position = haystack.indexOf(character, position);
            if (position === -1) return false;
            position += 1;
        }
        return needle.length > 1;
    }

    /* ---------- Recent commands (frecency) ---------- */

    /** @returns {Record<string, { count: number, last: number }>} */
    const readHistory = () => readStorage(CONFIG.storage.history, {});

    function recordCommandUse(cmd) {
        const history = readHistory();
        const entry = history[cmd] ?? { count: 0, last: 0 };
        history[cmd] = { count: entry.count + 1, last: Date.now() };
        // Keep the 50 most recent entries.
        const trimmed = Object.fromEntries(Object.entries(history).sort((a, b) => b[1].last - a[1].last).slice(0, 50));
        writeStorage(CONFIG.storage.history, trimmed);
    }

    /** Frequency weighted by recency: recent and frequent commands score higher. */
    function frecencyScore(cmd, history = readHistory()) {
        const entry = history[cmd];
        if (!entry) return 0;
        const ageInDays = (Date.now() - entry.last) / 86_400_000;
        return entry.count / (1 + ageInDays);
    }

    function clearHistory() {
        writeStorage(CONFIG.storage.history, {});
        showToast('Recent commands cleared.');
        closePalette();
    }

    /**
     * Ranks commands against the typed text. Empty input: recent commands first,
     * then team and personal commands, then everything else.
     * @param {string} text
     */
    function searchEntries(text, context = state.palette?.context ?? getPageContext()) {
        const { commandName, args } = parseInput(text);
        const history = readHistory();
        const every = [...state.commandsByName.values()];
        const commands = featureOn('allCommands') ? every : every.filter((command) => commandFitsPage(command, context));

        if (!commandName) {
            const recent = Object.entries(history)
                .sort((a, b) => b[1].last - a[1].last)
                .map(([cmd]) => state.commandsByName.get(cmd))
                .filter((command) => command && commands.includes(command))
                .slice(0, CONFIG.maxRecentCommands)
                .map((command) => ({ ...command, recent: true }));
            const recentNames = new Set(recent.map((command) => command.cmd));
            const sourceOrder = { custom: 0, shared: 1, 'built-in': 2 };
            const rest = commands
                .filter((command) => !recentNames.has(command.cmd))
                .sort((a, b) => (sourceOrder[a.source] ?? 3) - (sourceOrder[b.source] ?? 3));
            const shown = [...recent, ...rest];
            shown.hiddenForPage = commands === every ? [] : every.filter((command) => !commands.includes(command));
            return shown;
        }

        const rankOf = (entry) => {
            if (entry.cmd === commandName) return MATCH_RANK.EXACT;
            if (entry.cmd.startsWith(commandName)) return MATCH_RANK.PREFIX;
            if (entry.cmd.includes(commandName)) return MATCH_RANK.CONTAINS;
            if (!args.length && ('' + entry.title + ' ' + entry.category).toLowerCase().includes(commandName)) return MATCH_RANK.DESCRIPTION;
            if (fuzzyMatches(commandName, entry.cmd)) return MATCH_RANK.FUZZY;
            return -1;
        };

        const found = [...commands, ...PALETTE_ACTIONS.filter((entry) => !state.server.policy.disabledCommands.includes(entry.cmd))]
            .map((entry) => ({ entry, rank: rankOf(entry), score: frecencyScore(entry.cmd, history) }))
            .filter(({ rank }) => rank > -1)
            .sort((a, b) => a.rank - b.rank || b.score - a.score || a.entry.cmd.localeCompare(b.entry.cmd))
            .map(({ entry }) => entry);
        // Matches left out because they need another page: listed greyed out below the others.
        found.hiddenForPage = commands === every ? [] : every
            .filter((command) => !commands.includes(command))
            .map((entry) => ({ entry, rank: rankOf(entry), score: frecencyScore(entry.cmd, history) }))
            .filter(({ rank }) => rank > -1)
            .sort((a, b) => a.rank - b.rank || b.score - a.score || a.entry.cmd.localeCompare(b.entry.cmd))
            .map(({ entry }) => entry);
        return found;
    }

    /** Human names for the pages a command needs. */
    const PAGE_NAMES = Object.freeze({ record: 'a record', table: 'a form or list', form: 'a form', 'classic-form': 'a classic form', 'workspace-form': 'a Workspace form', 'classic-list': 'a classic list' });

    /**
     * Whether a command works on this page: one that needs a record, a list or a form is listed only
     * where there is one. Tool commands say so in `pages`; URL commands through their placeholders
     * ({sys_id}, {table}, {query}; a placeholder with a fallback, {0|table}, can be typed instead).
     */
    function commandFitsPage(command, context) {
        const fits = (page) => {
            if (page === 'record') return !!(context.table && context.sys_id);
            if (page === 'table') return !!context.table;
            if (page === 'form') return !!context.hasForm;
            if (page === 'workspace-form') return context.kind === 'workspace' && !!context.hasForm;
            return context.kind === page;
        };
        if (command.pages) return command.pages.some(fits);
        for (const { key, fallback } of placeholdersOf(command)) {
            if (fallback) continue;
            if (key === 'sys_id' && !fits('record')) return false;
            if (key === 'table' && !fits('table')) return false;
            if (key === 'query' && !(context.kind === 'classic-list' || context.query)) return false;
        }
        return true;
    }

    const unavailableMessage = (entry) => (entry.cmd + ' needs ' + pageNeeded(entry) + '. Open one, or turn on Settings > Commands for every page.');

    /** What a hidden command needs, for the footer. */
    function pageNeeded(command) {
        if (command.pages) return command.pages.map((page) => PAGE_NAMES[page]).join(' or ');
        const keys = placeholdersOf(command).filter(({ fallback }) => !fallback).map(({ key }) => key);
        return keys.includes('sys_id') ? PAGE_NAMES.record : keys.includes('query') ? 'a list' : PAGE_NAMES.table;
    }
    /* ====================================================================== *
     * 10. DOM helpers, styles, toast, clipboard
     * ====================================================================== */

    /** Creates an element; text is always set with textContent. */
    function createElement(tagName, attributes = {}, text) {
        const node = document.createElement(tagName);
        for (const [name, value] of Object.entries(attributes)) {
            if (value === undefined || value === null) continue;
            if (name === 'class') {
                node.className = value;
            } else {
                node.setAttribute(name, name === 'title' || name === 'aria-label' ? shownText(value) : value);
            }
        }
        if (text !== undefined) node.textContent = shownText(text);
        return node;
    }

    /**
     * Privacy mode: "jane.doe@acme.com" -> "j***@acme.com", also written as jane.doe%40acme.com in
     * a URL. A match starts only where the name starts and the name has a limit, so a long text
     * without an address costs one pass. The quote is part of o'brien@, but not of 'bob@acme.com'.
     */
    const EMAIL_PATTERN = /(?<![\p{L}\p{N}\p{M}._%+-]|[\p{L}\p{N}\p{M}._%+-]')([\p{L}\p{N}\p{M}._%+-])[\p{L}\p{N}\p{M}._%+'-]{0,254}(@|%40)((?:[\p{L}\p{N}\p{M}-]+\.)+\p{L}[\p{L}\p{N}\p{M}-]+)/giu;
    const maskPrivate = (text) => {
        const plain = String(text);
        return /@|%40/.test(plain) ? plain.replace(EMAIL_PATTERN, '$1***$2$3') : plain;
    };
    /** A text as the palette shows it: masked in privacy mode. For every text not set by createElement. */
    const shownText = (text) => (state.enabled.privacy ? maskPrivate(text) : String(text));
    /** The start of a long text. Masked before the cut: half an address is not recognised as one. */
    const shortText = (text, max, end = '...') => {
        const shown = shownText(text);
        return shown.length > max ? shown.slice(0, max) + end : shown;
    };

    const LIGHT_COLORS = '--tn-bg:#fff;--tn-fg:#1d2733;--tn-muted:#5f6b78;--tn-line:#dde3ea;--tn-hi:#e8f1ff;--tn-accent:#1f6feb;--tn-accent-fg:#fff;--tn-error:#c62828;--tn-error-fg:#fff;--tn-ok:#1a7f37;--tn-warn-bg:#fff4e5;--tn-warn:#8a5a00;color-scheme:light';
    const DARK_COLORS = '--tn-bg:#1c2128;--tn-fg:#e6edf3;--tn-muted:#8b98a5;--tn-line:#30363d;--tn-hi:#263445;--tn-accent:#58a6ff;--tn-accent-fg:#0d1117;--tn-error:#ff7b72;--tn-error-fg:#0d1117;--tn-ok:#3fb950;--tn-warn-bg:#3a2f17;--tn-warn:#f0c26a;color-scheme:dark';

    /** Applies the color choice to everything of the app that is open now. */
    function applyThemeChoice() {
        for (const id of [CONFIG.paletteElementId, CONFIG.toastElementId, CODE_CHECK_PANEL_ID, DIAGNOSTICS_ROOT_ID]) {
            document.getElementById(id)?.setAttribute('data-iau-theme', state.choices.theme);
        }
    }
    const DIAGNOSTICS_ROOT_ID = 'iau-diagnostics-root';

    /* Instance themes: the colors are taken from the theme, then moved until they can be read. A
     * dark variant keeps the brand color of the light one, which is too dark for text and buttons
     * on a dark background. */

    /** @returns {number[]|null} [r, g, b] of a theme variable ("0,128,163"). */
    function parseTriplet(text) {
        const parts = String(text ?? '').trim().split(/\s*,\s*/).map(Number);
        return parts.length === 3 && parts.every((part) => part >= 0 && part <= 255) && String(text).trim() ? parts : null;
    }

    /** WCAG relative luminance. */
    function luminance(rgb) {
        const [red, green, blue] = rgb.map((part) => {
            const value = part / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    }

    /** WCAG contrast ratio, 1 to 21. */
    function contrastRatio(one, other) {
        const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b);
        return (light + 0.05) / (dark + 0.05);
    }

    const mixColors = (from, to, share) => from.map((part, index) => Math.round(part + (to[index] - part) * share));
    const READABLE = 4.5; // WCAG AA for text

    /** The color, moved towards white or black until it reads on the background and on its own tint of it. */
    function readableOn(color, background, tint = 0.14) {
        const goal = luminance(background) < 0.18 ? [255, 255, 255] : [0, 0, 0];
        for (let share = 0; share < 1; share += 0.05) {
            const candidate = mixColors(color, goal, share);
            if (Math.min(contrastRatio(candidate, background), contrastRatio(candidate, mixColors(background, candidate, tint))) >= READABLE) return candidate;
        }
        return goal;
    }

    /** Text on a filled button: the background color of the theme when it reads, else white or black. */
    function textOn(fill, preferred) {
        if (contrastRatio(preferred, fill) >= READABLE) return preferred;
        return contrastRatio([255, 255, 255], fill) >= contrastRatio([0, 0, 0], fill) ? [255, 255, 255] : [0, 0, 0];
    }

    /**
     * The app's color variables for a theme.
     * @param {(name: string) => string} read Reads a theme variable.
     * @returns {Record<string, string>|null} null where no theme is loaded (UI16, portals).
     */
    function themeColors(read) {
        const background = parseTriplet(read('--now-color_background--primary'));
        if (!background) return null;
        const color = (name, fallback) => parseTriplet(read(name)) ?? fallback;
        const accent = readableOn(color('--now-color--primary-1', [31, 111, 235]), background);
        const error = readableOn(color('--now-color_alert--critical-2', [198, 40, 40]), background, 0);
        const values = {
            accent,
            'accent-fg': textOn(accent, background),
            pill: readableOn(color('--now-color--primary-2', [24, 86, 184]), background),
            muted: readableOn(color('--now-color_text--tertiary', [95, 107, 120]), background, 0),
            error,
            'error-fg': textOn(error, background),
            ok: readableOn([26, 127, 55], background, 0)
        };
        const variables = Object.fromEntries(Object.entries(values).map(([name, rgb]) => ['--iau-' + name, rgb.join(',')]));
        variables['--iau-scheme'] = luminance(background) < 0.18 ? 'dark' : 'light';
        return variables;
    }

    const THEME_STYLE_ID = 'iau-theme-colors';

    /** Writes the variables of the page's theme for every part of the app; does nothing when they are the same. */
    function updateThemeColors() {
        if (!document.head || !document.documentElement) return;
        const computed = getComputedStyle(document.documentElement);
        const variables = themeColors((name) => computed.getPropertyValue(name));
        const css = variables ? ':root{' + Object.entries(variables).map(([name, value]) => name + ':' + value).join(';') + '}' : '';
        let style = document.getElementById(THEME_STYLE_ID);
        if ((style?.textContent ?? '') === css) return;
        if (!style) {
            style = createElement('style', { id: THEME_STYLE_ID });
            document.head.append(style);
        }
        style.textContent = css;
    }

    /** Follows a theme that changes, or loads, while the page is open. */
    function watchTheme() {
        updateThemeColors();
        if (typeof MutationObserver !== 'function') return;
        let timer = 0;
        const later = () => {
            if (timer) return;
            timer = window.setTimeout(() => { timer = 0; updateThemeColors(); }, 300);
        };
        const observer = new MutationObserver(later);
        observer.observe(document.documentElement, { attributes: true });
        if (document.head) observer.observe(document.head, { childList: true });
        window.addEventListener('load', later, { once: true });
    }

    /** The palette's style sheet: dialogs, lists, buttons, toasts and the pills on forms and lists. */
    const PALETTE_CSS = [
        '',
        // Colors come from the instance theme (Next Experience / Polaris CSS variables, "r,g,b"
        // triplets), so the palette follows its colors and its light or dark mode. The values
        // after the variable names are used where no theme is loaded (UI16).
        '.sn-tn-overlay,.sn-tn-toast{',
        '--tn-bg:rgb(var(--now-color_background--primary,255,255,255));',
        '--tn-fg:rgb(var(--now-color_text--primary,29,39,51));',
        '--tn-muted:rgb(var(--iau-muted,var(--now-color_text--tertiary,95,107,120)));',
        '--tn-line:rgb(var(--now-color_border--secondary,221,227,234));',
        '--tn-hi:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.14);',
        '--tn-accent:rgb(var(--iau-accent,var(--now-color--primary-1,31,111,235)));',
        '--tn-accent-fg:rgb(var(--iau-accent-fg,var(--now-color_background--primary,255,255,255)));',
        '--tn-error:rgb(var(--iau-error,var(--now-color_alert--critical-2,198,40,40)));--tn-error-fg:rgb(var(--iau-error-fg,255,255,255));--tn-ok:rgb(var(--iau-ok,26,127,55));color-scheme:var(--iau-scheme,light);',
        '--tn-warn-bg:rgba(var(--now-color_alert--warning-1,255,214,102),.28);',
        '--tn-warn:rgb(var(--now-color_text--primary,138,90,0));',
        'font-family:var(--now-font-family,system-ui,sans-serif);',
        // Motion: the sheet curve and a light spring, as on Apple platforms. Colors stay the theme's.
        '--tn-ease:cubic-bezier(.32,.72,0,1);--tn-spring:cubic-bezier(.34,1.36,.64,1)}',
        '@keyframes iau-fade{from{opacity:0}}',
        '@keyframes iau-sheet-in{from{opacity:0;transform:translateY(-12px) scale(.965)}}',
        '@keyframes iau-sheet-out{to{opacity:0;transform:translateY(-6px) scale(.98)}}',
        '@keyframes iau-view-in{from{opacity:0;transform:translateY(5px)}}',
        '@keyframes iau-toast-in{from{opacity:0;transform:translate(-50%,18px) scale(.94)}}',
        '@keyframes iau-toast-out{to{opacity:0;transform:translate(-50%,8px) scale(.97)}}',
        '@keyframes iau-pill-in{from{opacity:0;transform:translate(-100%,7px) scale(.9)}}',
        // The other color choices: fixed light and dark sets, and the system setting.
        '.sn-tn-overlay[data-iau-theme="light"],.sn-tn-toast[data-iau-theme="light"],.sn-tn-overlay[data-iau-theme="system"],.sn-tn-toast[data-iau-theme="system"]{' + LIGHT_COLORS + '}',
        '.sn-tn-overlay[data-iau-theme="dark"],.sn-tn-toast[data-iau-theme="dark"]{' + DARK_COLORS + '}',
        '@media (prefers-color-scheme:dark){.sn-tn-overlay[data-iau-theme="system"],.sn-tn-toast[data-iau-theme="system"]{' + DARK_COLORS + '}}',
        // Technical names as pills. The " | " before each pill stays in the text (copying,
        // screen readers and g_form.getLabelOf() read "Label | name") but is not shown.
        '.sn-tn-sep{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
        '.sn-tn-pill{display:inline-block;margin-left:6px;padding:0 7px;border-radius:999px;vertical-align:baseline;white-space:nowrap;',
        'font:500 11px/17px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:0;text-transform:none;',
        'color:rgb(var(--iau-pill,var(--now-color--primary-2,24,86,184)));background:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.10);',
        'border:1px solid rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.28)}',
        'a.sn-tn-pill{text-decoration:none}a.sn-tn-pill:hover,button.sn-tn-pill:hover{background:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.18);text-decoration:none}',
        'button.sn-tn-pill{cursor:pointer;vertical-align:middle}button.sn-tn-pill:focus-visible{outline:2px solid rgb(var(--iau-accent,var(--now-color--primary-1,31,111,235)));outline-offset:2px}',
        'th .sn-tn-pill{margin-left:5px;font-size:10.5px;line-height:16px}',
        '.iau-hover-pill[hidden]{display:none!important}.sn-tn-pill.iau-hover-pill{position:absolute;transform:translate(-100%,2px);margin:0;font-size:10.5px;line-height:16px;pointer-events:auto;opacity:.85;box-shadow:0 1px 3px rgba(0,0,0,.2);animation:iau-pill-in .26s var(--tn-spring,ease-out);transition:opacity .15s}.sn-tn-pill.iau-hover-pill:hover{opacity:1}',
        // Next to a large portal heading: the size and color of every other pill.
        '.sn-tn-pill.iau-item-pill{vertical-align:middle;margin-left:10px}',
        '.sn-tn-tablelink{white-space:nowrap}',
        '[data-sn-tn-label]{cursor:help}',
        '.sn-tn-overlay{position:fixed;inset:0;background:rgba(0,0,0,.38);-webkit-backdrop-filter:blur(8px) saturate(1.2);backdrop-filter:blur(8px) saturate(1.2);z-index:100000;display:flex;justify-content:center;align-items:flex-start;padding:10vh 0 6vh;box-sizing:border-box;overflow-y:auto;overscroll-behavior:contain;animation:iau-fade .24s ease-out}',
        // A view taller than the window (many versions in diff, long access checks) scrolls with the overlay.
        '.sn-tn-dialog{flex:none}.sn-tn-dialog:focus{outline:none}',
        '.sn-tn-overlay.sn-tn-closing{animation:iau-fade .18s ease-in reverse forwards;pointer-events:none}.sn-tn-closing .sn-tn-dialog{animation:iau-sheet-out .18s ease-in forwards}',
        '.sn-tn-dialog.sn-tn-view-in>*{animation:iau-view-in .24s var(--tn-ease) both}',
        '.sn-tn-dialog{animation:iau-sheet-in .36s var(--tn-ease);background:var(--tn-bg);color:var(--tn-fg);width:min(720px,94vw);border-radius:16px;border:1px solid var(--tn-line);box-shadow:0 24px 64px rgba(0,0,0,.32);font-size:14px;line-height:1.4;font-family:inherit;overflow:hidden}',
        '.sn-tn-input{width:100%;box-sizing:border-box;border:0;border-bottom:1px solid var(--tn-line);padding:14px 16px;font-size:16px;background:transparent;color:inherit;outline:none}',
        '.sn-tn-list{list-style:none;margin:0;padding:4px 0;max-height:46vh;overflow:auto}',
        '.sn-tn-item{display:flex;gap:10px;align-items:baseline;padding:7px 16px;cursor:pointer;transition:background-color .14s ease-out}',
        '.sn-tn-item[aria-selected="true"]{background:var(--tn-hi)}',
        '.sn-tn-item.unavailable{opacity:.5}.sn-tn-item.unavailable .sn-tn-cmd{text-decoration:none}',
        '.sn-tn-divider{list-style:none;margin-top:4px;padding:6px 16px 3px;border-top:1px solid var(--tn-line);color:var(--tn-muted);font-size:11px;letter-spacing:.02em;cursor:default}',
        '.sn-tn-cmd{font-family:ui-monospace,Menlo,monospace;font-weight:600;min-width:110px;overflow-wrap:anywhere}',
        '.sn-tn-title{flex:1;min-width:0;overflow-wrap:anywhere}.sn-tn-tag{font-size:11px;color:var(--tn-muted);white-space:nowrap}',
        '.sn-tn-open{flex:none;align-self:center;display:inline-flex;padding:4px;margin:-4px 0;border-radius:6px;color:var(--tn-muted)}.sn-tn-open:hover{color:var(--tn-accent);background:var(--tn-line)}',
        '.sn-tn-hint{color:var(--tn-muted);font-size:12px;font-family:ui-monospace,Menlo,monospace}',
        '.sn-tn-detail{display:block;color:var(--tn-muted);font-size:12px;font-family:ui-monospace,Menlo,monospace;overflow-wrap:anywhere}',
        '.sn-tn-foot{border-top:1px solid var(--tn-line);padding:8px 16px;color:var(--tn-muted);font-size:12px;min-height:18px;word-break:break-all}',
        '.sn-tn-foot.err{color:var(--tn-error)}',
        '.sn-tn-loglinks{display:inline-flex;flex-wrap:wrap;gap:4px;margin-left:6px}.sn-tn-loglinks a{text-decoration:none}',
        '.sn-tn-preview{display:flex;flex-wrap:wrap;gap:4px 14px;padding:6px 16px 8px;font-size:12px;color:var(--tn-muted)}.sn-tn-preview a{color:var(--tn-accent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:46%}',
        '.sn-tn-subhead{margin:12px 0 4px;font-weight:600;font-size:12px;color:var(--tn-muted)}',
        '.sn-tn-status{padding:6px 16px;font-size:12px;color:var(--tn-muted);border-bottom:1px solid var(--tn-line)}',
        '.sn-tn-editor{display:block;width:100%;box-sizing:border-box;height:40vh;border:0;padding:12px 16px;font:12px/1.5 ui-monospace,Menlo,monospace;background:transparent;color:inherit;outline:none;resize:none}',
        '.sn-tn-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 16px;border-top:1px solid var(--tn-line)}',
        // Under the dialog's class, to outrank the platform's button:not(.btn) rules on classic pages.
        '.sn-tn-dialog .sn-tn-btn{border:1px solid var(--tn-line);background:transparent;color:inherit;border-radius:980px;padding:5px 14px;cursor:pointer;font:inherit;transition:transform .16s var(--tn-spring),background-color .15s,border-color .15s,opacity .15s}',
        '.sn-tn-btn:not(:disabled):active{transform:scale(.96)}',
        '.sn-tn-btn:focus-visible,.sn-tn-switch input:focus-visible,.sn-tn-field:focus-visible{outline:2px solid var(--tn-accent);outline-offset:2px}',
        '.sn-tn-dialog .sn-tn-btn.primary{background:var(--tn-accent);border-color:var(--tn-accent);color:var(--tn-accent-fg)}',
        '.sn-tn-dialog .sn-tn-btn.danger{background:var(--tn-error);border-color:var(--tn-error);color:var(--tn-error-fg)}',
        '.sn-tn-dialog .sn-tn-btn:disabled{opacity:.5;cursor:default}',
        '.sn-tn-head{padding:14px 16px;font-weight:600;border-bottom:1px solid var(--tn-line)}',
        '.sn-tn-body{padding:12px 16px}',
        '.sn-tn-warning{margin:0;padding:10px 16px;background:var(--tn-warn-bg);color:var(--tn-warn);font-size:13px}',
        '.sn-tn-switch{display:flex;align-items:center;gap:12px;padding:12px 16px;cursor:pointer}',
        // Settings: groups as tabs (as in ServiceNow's Preferences). The dialog keeps one height
        // that fits the window; only the open group scrolls. Two classes, to outrank the
        // platform's button:not(.btn) rule.
        '.sn-tn-settings-dialog{display:flex;flex-direction:column;height:min(560px,84vh);max-height:84vh}',
        '.sn-tn-settings{display:flex;flex:1;min-height:0}',
        '.sn-tn-switch>input[type=checkbox]{flex:none;width:16px;height:16px}',
        '.sn-tn-tabs{flex:none;width:190px;padding:8px;border-right:1px solid var(--tn-line);display:flex;flex-direction:column;gap:2px;overflow-y:auto}',
        '.sn-tn-tabs .sn-tn-tab{display:block;width:100%;text-align:left;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;padding:8px 12px;cursor:pointer;transition:background-color .14s ease-out}',
        '.sn-tn-tabs .sn-tn-tab:hover{background:var(--tn-hi)}.sn-tn-tabs .sn-tn-tab[aria-selected="true"]{background:var(--tn-hi);color:var(--tn-accent);font-weight:600}',
        '.sn-tn-tabs .sn-tn-tab:focus-visible{outline:2px solid var(--tn-accent);outline-offset:-2px}',
        '.sn-tn-panels{flex:1;min-width:0;overflow-y:auto;overscroll-behavior:contain}',
        '.sn-tn-panel[hidden]{display:none}.sn-tn-panel-title{padding:14px 16px 2px;font-weight:600;font-size:15px}',
        '.sn-tn-settings-dialog>.sn-tn-foot,.sn-tn-settings-dialog>.sn-tn-bar,.sn-tn-settings-dialog>.sn-tn-head{flex:none}',
        '@media (max-width:600px){.sn-tn-settings{flex-direction:column}.sn-tn-tabs{width:auto;flex-direction:row;border-right:0;border-bottom:1px solid var(--tn-line);overflow-x:auto}.sn-tn-tabs .sn-tn-tab{width:auto;white-space:nowrap}.sn-tn-panel-title{display:none}}',
        '.sn-tn-switch input{width:18px;height:18px;accent-color:var(--tn-accent)}',
        '.sn-tn-choice{justify-content:space-between}.sn-tn-choice select{max-width:55%}.sn-tn-switch input.sn-tn-field[type=text]{width:14em;max-width:55%;height:auto;flex:none}',
        '.sn-tn-controls{display:flex;gap:6px;align-items:center;max-width:62%}.sn-tn-controls select{max-width:none;min-width:0;flex:1}.sn-tn-controls .sn-tn-btn{white-space:nowrap}',
        '.sn-tn-dialog .sn-tn-btn.recording{border-color:var(--tn-accent);color:var(--tn-accent)}',
        '.sn-tn-switch.sn-tn-off{opacity:.5;cursor:default}',
        '.sn-tn-switch small,.sn-tn-muted{display:block;color:var(--tn-muted)}',
        '.sn-tn-field{transition:border-color .15s;border:1px solid var(--tn-line);border-radius:8px;padding:4px 8px;background:transparent;color:inherit;font:inherit}',
        '.sn-tn-field option{background:var(--tn-bg);color:var(--tn-fg)}',
        '.sn-tn-form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:10px 16px;border-bottom:1px solid var(--tn-line)}.sn-tn-form .sn-tn-field{flex:1 1 120px;min-width:0}',
        '.sn-tn-verdict{font-family:inherit;font-weight:600}.sn-tn-verdict.granted{color:var(--tn-ok)}.sn-tn-verdict.denied{color:var(--tn-error)}.sn-tn-verdict.depends{color:var(--tn-warn)}',
        '.sn-tn-table tr.sn-tn-unused{opacity:.55}.sn-tn-table tr.sn-tn-picked{background:var(--tn-hi)}.sn-tn-table tr[data-sn-tn-version]{cursor:pointer}',
        '.sn-tn-diff{margin:2px 0 0;padding:6px 8px;max-height:160px;overflow:auto;white-space:pre-wrap;border-radius:4px;font-size:12px;background:var(--tn-hi)}',
        '.sn-tn-table tr[data-sn-tn-field]{cursor:pointer}.sn-tn-table tr[data-sn-tn-field]:hover,.sn-tn-table tr[data-sn-tn-field]:focus{background:var(--tn-hi);outline:none}',
        '.sn-tn-table{width:100%;border-collapse:collapse;font-size:13px}.sn-tn-table th{text-align:left;color:var(--tn-muted);font-weight:500;padding:4px 12px 4px 0;white-space:nowrap;vertical-align:top}.sn-tn-table td{padding:4px 0;font-family:ui-monospace,Menlo,monospace;overflow-wrap:anywhere}',
        '.sn-tn-links{display:flex;flex-wrap:wrap;gap:12px;padding:8px 16px;border-top:1px solid var(--tn-line)}.sn-tn-links a{color:var(--tn-accent)}',
        '.sn-tn-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:100001;background:var(--tn-fg);color:var(--tn-bg);padding:9px 16px;border-radius:980px;font-size:13px;box-shadow:0 8px 28px rgba(0,0,0,.22);animation:iau-toast-in .42s var(--tn-spring)}',
        '.sn-tn-toast.sn-tn-closing{animation:iau-toast-out .2s ease-in forwards;pointer-events:none}',
        '#iau-edit-warning{margin:8px 12px;padding:8px 12px;border-radius:10px;border:1px solid rgba(var(--now-color_alert--warning-1,255,214,102),.9);background:rgba(var(--now-color_alert--warning-1,255,214,102),.22);color:rgb(var(--now-color_text--primary,29,39,51));font-size:13px;line-height:1.5}',
        '#iau-edit-warning button{float:right;border:0;background:transparent;color:inherit;font-size:16px;line-height:1;padding:2px 6px;cursor:pointer}',
        // Motion off for people who ask their system for less of it.
        '@media (prefers-reduced-motion:reduce){.sn-tn-overlay,.sn-tn-overlay *,.sn-tn-toast,.iau-hover-pill{animation:none!important;transition:none!important}.sn-tn-btn:active{transform:none}}'
    ].join('\n');

    /** Adds the style sheet once per page. */
    function injectStyles() {
        updateThemeColors();
        if (document.getElementById(CONFIG.styleElementId) || !document.head) return;
        const style = createElement('style', { id: CONFIG.styleElementId });
        style.textContent = PALETTE_CSS;
        document.head.appendChild(style);
    }

    const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    /**
     * Removes an element after a short leaving animation. The element loses its id at once, so
     * the code that finds the palette or the toast by id sees it gone right away.
     */
    function leave(element, ms) {
        if (!element) return;
        if (reducedMotion() || !element.isConnected) { element.remove(); return; }
        element.removeAttribute('id');
        element.setAttribute('aria-hidden', 'true');
        element.classList.add('sn-tn-closing');
        window.setTimeout(() => element.remove(), ms);
    }

    let toastTimer = 0;
    /** Shows a short message at the bottom of the page. */
    function showToast(message) {
        injectStyles();
        document.getElementById(CONFIG.toastElementId)?.remove();
        const toast = createElement('div', { id: CONFIG.toastElementId, class: 'sn-tn-toast', role: 'status', 'data-iau-theme': state.choices.theme }, message);
        document.body.append(toast);
        window.clearTimeout(toastTimer);
        // Long messages (the fields "fill" changed) stay up longer.
        toastTimer = window.setTimeout(() => leave(toast, 220), Math.min(9000, Math.max(2400, String(message).length * 45)));
    }

    /**
     * Copies text. Must be called from a key or click handler.
     * Falls back to a hidden textarea + execCommand when the Clipboard API is refused.
     * @returns {Promise<boolean>}
     */
    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            const area = createElement('textarea', { 'aria-hidden': 'true', style: 'position:fixed;opacity:0;top:0;left:0' });
            area.value = text;
            document.body.append(area);
            area.select();
            const copied = document.execCommand('copy');
            area.remove();
            return copied;
        }
    }

    /* ====================================================================== *
     * 11. Palette shell (open, close, list view, keyboard)
     * ====================================================================== */

    const isPaletteOpen = () => state.palette !== null;

    /** Ends the recording of keys, if any: closed without this, the next key press would be lost. */
    let cancelRecording = null;

    /** The element with the focus, also inside shadow roots (the Next Experience header, Workspaces). */
    function focusedElement() {
        let element = document.activeElement;
        while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
        return element;
    }

    /** Tab and Shift + Tab go round inside the dialog; the page behind it is out of reach. */
    function keepFocusInside(event, dialog) {
        const stops = [...dialog.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
            .filter((element) => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length > 0);
        const [first] = stops;
        const last = stops.at(-1);
        const active = document.activeElement;
        const leaves = event.shiftKey ? active === first || active === dialog : active === last;
        if (first && !leaves) return;
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? dialog).focus();
    }

    function closePalette() {
        const returnFocusTo = state.palette?.returnFocusTo;
        cancelRecording?.();
        leave(document.getElementById(CONFIG.paletteElementId), 200);
        state.palette = null;
        if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) returnFocusTo.focus();
    }

    /** Creates the overlay and dialog once; views fill the dialog. */
    function ensurePaletteShell() {
        if (state.palette) return state.palette;
        injectStyles();
        const overlay = createElement('div', { id: CONFIG.paletteElementId, class: 'sn-tn-overlay', 'data-iau-theme': state.choices.theme });
        // tabindex: a click on plain text keeps the focus, and the keyboard, in the dialog.
        const dialog = createElement('div', { class: 'sn-tn-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Command palette', tabindex: '-1' });
        const returnFocusTo = focusedElement();
        overlay.append(dialog);
        document.body.append(overlay);
        overlay.addEventListener('keydown', (event) => {
            if (isComposing(event)) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closePalette();
            } else if (event.key === 'Tab' && !event.defaultPrevented) {
                keepFocusInside(event, dialog);
            }
        });
        overlay.addEventListener('mousedown', (event) => {
            if (event.target === overlay) closePalette();
        });
        state.palette = { overlay, dialog, returnFocusTo, context: getPageContext() };
        return state.palette;
    }

    /** Empties the dialog for a new view. */
    function replaceDialogContent(label) {
        const { dialog } = ensurePaletteShell();
        const newView = dialog.getAttribute('aria-label') !== label && dialog.childElementCount > 0;
        dialog.replaceChildren();
        dialog.classList.remove('sn-tn-settings-dialog');
        dialog.setAttribute('aria-label', shownText(label));
        // A short fade when the palette moves to another view (not when a view draws itself again).
        if (newView && !reducedMotion()) {
            dialog.classList.remove('sn-tn-view-in');
            void dialog.offsetWidth;
            dialog.classList.add('sn-tn-view-in');
        }
        return dialog;
    }

    /**
     * A searchable list view: the command search and every picker are built on it.
     * @param {Object} options
     * @param {string} options.label        Accessible name.
     * @param {string} options.placeholder
     * @param {string} [options.initialText]
     * @param {(text: string) => (PaletteRow[] | Promise<PaletteRow[]>)} options.getRows
     * @param {(row: any, text: string) => string} options.footerFor  Footer text for the selected row.
     * @param {(row: any, text: string, opts: { inNewTab: boolean }) => void} options.onRun
     * @param {(input: HTMLInputElement, row: any) => void} [options.onTab]
     * @param {HTMLElement} [options.statusLine]
     * @param {number} [options.debounceMs]
     */
    function showListView({ label, placeholder, initialText = '', getRows, footerFor, onRun, onTab, statusLine, debounceMs = 0, onSelect }) {
        const dialog = replaceDialogContent(label);
        const input = createElement('input', {
            class: 'sn-tn-input', type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'sn-tn-results',
            'aria-autocomplete': 'list', 'aria-label': label, placeholder, autocomplete: 'off', spellcheck: 'false'
        });
        const list = createElement('ul', { id: 'sn-tn-results', class: 'sn-tn-list', role: 'listbox' });
        const footer = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' });
        const preview = onSelect ? createElement('div', { class: 'sn-tn-preview', 'data-sn-tn-preview': '1', hidden: '' }) : null;
        dialog.append(input);
        if (statusLine) dialog.append(statusLine);
        dialog.append(list, footer);
        if (preview) dialog.append(preview);
        input.value = initialText;

        // stale: the text changed and the rows shown still belong to the text before it.
        const view = { input, list, footer, rows: [], requestId: 0, stale: false };
        state.palette.view = view;
        state.selectedIndex = 0;

        const renderFooter = () => {
            footer.className = 'sn-tn-foot';
            const row = view.rows[state.selectedIndex];
            const waiting = view.stale || (view.loading && !row);
            footer.textContent = shownText(waiting ? 'Searching...' : row ? footerFor(row, input.value) : view.emptyMessage ?? 'No results.');
            if (preview) onSelect(row, input.value, preview);
        };

        const renderRows = () => {
            state.visibleEntries = view.rows;
            state.selectedIndex = Math.min(state.selectedIndex, Math.max(0, view.rows.length - 1));
            const nodes = view.rows.map((row, index) => listRowNode(row, index, (event) => onRun(row, input.value, { inNewTab: !event.shiftKey })));
            // A divider before the commands that need another page.
            const firstUnavailable = view.rows.findIndex((row) => row.unavailable);
            const children = [...nodes];
            if (firstUnavailable > -1) children.splice(firstUnavailable, 0, createElement('li', { class: 'sn-tn-divider', role: 'presentation' }, 'For other pages'));
            list.replaceChildren(...children);
            const selected = nodes[state.selectedIndex];
            if (selected) {
                input.setAttribute('aria-activedescendant', selected.id);
                selected.scrollIntoView({ block: 'nearest' });
            } else {
                input.removeAttribute('aria-activedescendant');
            }
            renderFooter();
        };
        view.render = renderRows;
        view.showError = (message) => {
            footer.className = 'sn-tn-foot err';
            footer.textContent = shownText(message);
        };

        let timer = 0;
        const refresh = () => loadListRows(view, getRows(input.value), renderFooter);
        view.refresh = refresh;

        input.addEventListener('input', () => {
            state.selectedIndex = 0;
            view.stale = true;
            window.clearTimeout(timer);
            if (debounceMs) {
                renderFooter();
                timer = window.setTimeout(refresh, debounceMs);
            } else {
                refresh();
            }
        });
        input.addEventListener('keydown', (event) => listKeyDown(event, view, { onRun, onTab, refresh }));

        refresh();
        input.focus();
        return view;
    }

    /**
     * Shows the rows of a list view. Rows that come later (a promise) replace the list only if
     * they answer the latest request and the view is still open.
     */
    function loadListRows(view, result, renderFooter) {
        const requestId = ++view.requestId;
        if (!result || typeof result.then !== 'function') {
            view.stale = false;
            view.rows = result;
            view.render();
            return;
        }
        view.loading = true;
        renderFooter();
        result.then((rows) => {
            if (requestId !== view.requestId || state.palette?.view !== view) return;
            view.loading = false;
            view.stale = false;
            view.rows = rows;
            view.render();
        }, (error) => {
            if (requestId !== view.requestId || state.palette?.view !== view) return;
            view.loading = false;
            view.stale = false;
            view.rows = [];
            view.render();
            view.showError(error.message);
        });
    }

    /** One row of a palette list. A click runs it in a new tab like Enter; Shift + click in this tab. */
    function listRowNode(row, index, run) {
        const node = createElement('li', { id: ('sn-tn-option-' + index), class: 'sn-tn-item' + (row.unavailable ? ' unavailable' : ''), role: 'option', 'aria-selected': String(index === state.selectedIndex) });
        if (row.unavailable) node.setAttribute('aria-disabled', 'true');
        const title = createElement('span', { class: 'sn-tn-title' }, row.title);
        if (row.detail) title.append(createElement('span', { class: 'sn-tn-detail' }, row.detail));
        node.append(createElement('span', { class: 'sn-tn-cmd' }, row.cmd), title, createElement('span', { class: 'sn-tn-hint' }, row.hintText ?? ''), createElement('span', { class: 'sn-tn-tag' }, row.tag ?? ''));
        if (row.recordUrl) node.append(rowRecordLink(row));
        node.addEventListener('mousedown', (event) => {
            event.preventDefault();
            if (event.button) return; // the right button opens the menu, the middle one scrolls
            state.selectedIndex = index;
            run(event);
        });
        return node;
    }

    /** The icon at the end of a row that opens the row's record in a new tab, without running the row. */
    function rowRecordLink(row) {
        const label = 'Open "' + row.title + '" in a new tab';
        // Not a tab stop: the keyboard stays in the input, where Ctrl or Cmd + Enter does the same.
        const link = createElement('a', { class: 'sn-tn-open', href: row.recordUrl, target: '_blank', rel: 'noopener', title: label, 'aria-label': label, tabindex: '-1' });
        // An arrow leaving a box: opens somewhere else.
        link.append(strokeIcon('M9.5 2.5h4v4M13.5 2.5l-6 6M12 9.5v4H2.5V4h4', 14));
        // A row runs on mousedown; the link must not run it, nor take the focus from the input.
        link.addEventListener('mousedown', (event) => {
            event.preventDefault();
            event.stopPropagation();
        });
        return link;
    }

    /** Keys that belong to an input method (Japanese, Chinese...): Enter there picks a word, Escape drops it. */
    const isComposing = (event) => event.isComposing === true || event.keyCode === 229;

    /**
     * Arrow keys move the selection, Tab completes, Enter runs (Shift + Enter: in this tab).
     * Ctrl or Cmd + Enter opens the record of a row that has one. While the rows still belong to
     * the text before the last key, Enter does nothing: it would run something else than typed.
     */
    function listKeyDown(event, view, { onRun, onTab, refresh }) {
        if (isComposing(event)) return;
        const { input } = view;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            state.selectedIndex = Math.max(0, Math.min(state.selectedIndex + delta, view.rows.length - 1));
            view.render();
        } else if (event.key === 'Tab' && !event.shiftKey && onTab && !view.stale && view.rows[state.selectedIndex]) {
            event.preventDefault();
            onTab(input, view.rows[state.selectedIndex]);
            refresh();
        } else if (event.key === 'Enter') {
            event.preventDefault();
            if (view.stale) return;
            const row = view.rows[state.selectedIndex];
            if (row?.recordUrl && (event.ctrlKey || event.metaKey)) {
                openInNewTab(row.recordUrl);
            } else if (row) {
                onRun(row, input.value, { inNewTab: !event.shiftKey });
            }
        }
    }

    /**
     * @typedef {Object} PaletteRow
     * @property {string} cmd
     * @property {string} title
     * @property {string} [detail]
     * @property {string} [hintText]
     * @property {string} [tag]
     * @property {string} [recordUrl]  Adds an icon that opens this record in a new tab.
     */

    /** Opens the palette on the command search. */
    function openPalette(initialText = '') {
        ensurePaletteShell();
        const statusLine = createElement('div', { class: 'sn-tn-status', 'aria-live': 'polite' }, '');
        statusLine.hidden = true;
        showListView({
            label: 'Command palette',
            placeholder: 'Type a command...  (:docs for help, :custom for your own)',
            initialText,
            statusLine,
            getRows: (text) => {
                const found = searchEntries(text);
                const toRow = (entry, unavailable) => ({
                    ...entry,
                    unavailable,
                    hintText: entry.run ? '' : argumentHint(entry),
                    tag: unavailable ? 'other page' : entry.recent ? 'recent' : ({ custom: 'custom', shared: 'team' }[entry.source] ?? entry.category)
                });
                return [...found.map((entry) => toRow(entry, false)), ...(found.hiddenForPage ?? []).map((entry) => toRow(entry, true))];
            },
            footerFor: (entry, text) => {
                if (entry.unavailable) return unavailableMessage(entry);
                if (entry.run) return entry.title;
                const { args } = parseInput(text);
                const problem = readinessProblem(entry, args, state.palette.context);
                if (problem) return problem;
                if (entry.action) return entry.title;
                const note = entry.sameTab ? '  (this tab)'
                    : uiContext() === 'workspace' ? '  (new tab)' : '  (new tab · Shift + Enter: this tab)';
                return buildCommandUrl(entry, args, state.palette.context) + note;
            },
            onRun: (entry, text, options) => (entry.unavailable
                ? state.palette.view.showError(unavailableMessage(entry))
                : runEntry(entry, parseInput(text).args, options)),
            onTab: (input, entry) => {
                input.value = [entry.cmd, ...parseInput(input.value).args].join(' ') + (parseInput(input.value).args.length ? '' : ' ');
            },
            onSelect: (entry, text, node) => previewResults(entry, text, node)
        });
        loadStatusLine(statusLine);
    }

    /* ---------- Result preview ----------
     * When the selected command opens a list and is ready to run, the palette shows how many
     * records it finds and the first three, after a short pause (one count and one small query,
     * cached per URL for a minute).
     */
    const PREVIEW_DELAY_MS = 450;
    const PREVIEW_FIELDS = ['number', 'name', 'short_description', 'title', 'user_name', 'message', 'sys_name'];
    const previewCache = new Map();
    let previewTimer = 0;

    function previewResults(entry, text, node) {
        window.clearTimeout(previewTimer);
        node.hidden = true;
        node.replaceChildren();
        const context = state.palette?.context;
        if (!entry || entry.unavailable || entry.run || !context || !opensList(entry) || entry.confirm) return;
        const { args } = parseInput(text); // the same arguments Enter would use, also for a name typed in part
        if (readinessProblem(entry, args, context)) return;
        const url = new URL(buildCommandUrl(entry, args, context), window.location.origin);
        const table = url.pathname.replace(/^\//, '').replace(/_list\.do$/, '');
        if (!TABLE_NAME_PATTERN.test(table)) return;
        const query = url.searchParams.get('sysparm_query') ?? '';
        const key = table + '?' + query;
        previewTimer = window.setTimeout(async () => {
            let result = previewCache.get(key);
            if (!result || Date.now() - result.at > 60000) {
                try {
                    const unknown = await unknownFields(filteredFields(url.href, args)).catch(() => []);
                    if (unknown.length) return; // Enter says which field does not exist
                    const [stats, rows] = await Promise.all([
                        requestJson('/api/now/stats/' + table + '?' + new URLSearchParams({ sysparm_count: 'true', sysparm_query: query })),
                        queryTable(table, query, ['sys_id', ...PREVIEW_FIELDS].join(','), 3)
                    ]);
                    result = { at: Date.now(), count: Number(stats?.stats?.count ?? 0), rows };
                    previewCache.set(key, result);
                } catch {
                    return; // a preview is optional (no access to the table, for example)
                }
            }
            if (!node.isConnected || state.visibleEntries[state.selectedIndex] !== entry) return;
            node.replaceChildren(createElement('strong', {}, result.count.toLocaleString() + ' record' + (result.count === 1 ? '' : 's')));
            for (const row of result.rows) {
                const label = PREVIEW_FIELDS.map((field) => row[field]).filter(Boolean).slice(0, 2).join(' · ') || row.sys_id;
                const link = createElement('a', { href: '/' + table + '.do?sys_id=' + row.sys_id, target: '_blank', rel: 'noopener' }, shortText(label, 80, ''));
                link.addEventListener('mousedown', (event) => event.stopPropagation());
                node.append(link);
            }
            node.hidden = false;
        }, PREVIEW_DELAY_MS);
    }

    /** Fills the palette status line with the current update set and scope. */
    async function loadStatusLine(statusLine) {
        try {
            const { application, updateSet } = await loadHeaderContext();
            statusLine.textContent = shownText('Update set: ' + updateSet.name + '  ·  Scope: ' + application.name);
            statusLine.hidden = false;
        } catch { /* status is informational only */ }
    }

    /**
     * Runs an action and shows what goes wrong, at once or later (tools that read first are
     * asynchronous). Such an action returns its promise.
     */
    async function runReportingErrors(cmd, run) {
        try {
            await run();
        } catch (error) {
            const message = error?.message ?? String(error);
            if (state.palette?.view?.input.isConnected) {
                state.palette.view.showError(message);
            } else {
                showToast(cmd + ': ' + message);
            }
        }
    }

    /**
     * Runs a palette entry: a palette action, a tool, or a navigation command.
     * @param {CommandDefinition & { run?: Function }} entry
     * @param {string[]} args
     * @param {{ inNewTab: boolean }} options
     */
    function runEntry(entry, args, { inNewTab: wantsNewTab = true } = {}) {
        const inNewTab = entry.sameTab ? false : wantsNewTab;
        const stopped = policyProblem(entry.cmd);
        if (stopped) {
            retryServerConfig();
            state.palette?.view?.showError(stopped);
            return;
        }
        if (entry.run) {
            runReportingErrors(entry.cmd, () => entry.run());
            return;
        }
        const context = state.palette?.context ?? getPageContext();
        const problem = readinessProblem(entry, args, context);
        if (problem) {
            state.palette?.view?.showError(problem);
            return;
        }
        recordCommandUse(entry.cmd);

        if (entry.action) {
            runReportingErrors(entry.cmd, () => TOOL_ACTIONS[entry.action]({ args, context, inNewTab, command: entry }));
            return;
        }
        const url = buildCommandUrl(entry, args, context);
        if (entry.confirm) {
            showConfirmation({
                title: entry.title,
                message: entry.confirm,
                confirmLabel: 'Continue',
                onConfirm: () => {
                    closePalette();
                    navigateTo(url, { inNewTab });
                }
            });
            return;
        }
        const open = () => {
            closePalette();
            navigateTo(url, { inNewTab });
        };
        const fields = opensList(entry) ? filteredFields(url, args) : [];
        if (!fields.length) {
            open();
            return;
        }
        // ServiceNow ignores a condition on a field that does not exist and shows every record: check first.
        const view = state.palette?.view;
        unknownFields(fields).catch(() => []).then((unknown) => {
            if (state.palette?.view !== view) return; // closed or moved on
            if (unknown.length) {
                view?.showError('No such field: ' + unknown.join(', ') + '.');
            } else {
                open();
            }
        });
    }

    /**
     * A confirmation step inside the palette. Nothing runs until the user confirms.
     * @param {{ title: string, message: string, confirmLabel: string, danger?: boolean, details?: HTMLElement, onConfirm: () => void }} options
     */
    function showConfirmation({ title, message, confirmLabel, danger = true, details, onConfirm }) {
        const dialog = replaceDialogContent(title);
        const confirmButton = createElement('button', { class: ('sn-tn-btn ' + (danger ? 'danger' : 'primary')), type: 'button', 'data-sn-tn-confirm': '1' }, confirmLabel);
        const cancelButton = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Cancel');
        const bar = createElement('div', { class: 'sn-tn-bar' });
        bar.append(confirmButton, cancelButton);
        dialog.append(createElement('div', { class: 'sn-tn-head' }, title), createElement('p', { class: 'sn-tn-warning' }, message));
        if (details) dialog.append(details);
        dialog.append(bar);
        cancelButton.addEventListener('click', closePalette);
        confirmButton.addEventListener('click', () => {
            confirmButton.disabled = true;
            onConfirm();
        });
        cancelButton.focus(); // the safe choice has focus
    }

    /* ====================================================================== *
     * 12. Tool actions (copy, sys_id, code search, pickers, impersonation, script runner)
     * ====================================================================== */

    /** Copies a value from the page context, or explains what is missing. */
    function copyFromContext(label, value, missing) {
        if (!value) {
            state.palette?.view?.showError(missing);
            return undefined;
        }
        return copyText(value).then((copied) => {
            closePalette();
            showToast(copied ? ('Copied ' + label + ': ' + shortText(value, 60)) : 'Copy was blocked by the browser.');
        });
    }

    /** A text as one JavaScript string literal: nothing in it can end the string or start code. */
    const jsString = (text) => "'" + String(text).replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')
        .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + "'";

    /** GlideRecord snippet for the current record or list. */
    function glideRecordSnippet(context) {
        if (!context.table) return '';
        const open = 'var gr = new GlideRecord(' + jsString(context.table) + ');';
        if (context.sys_id) return open + '\nif (gr.get(' + jsString(context.sys_id) + ')) {\n    gs.info(gr.getDisplayValue());\n}';
        const queryLine = context.query ? '\ngr.addEncodedQuery(' + jsString(context.query) + ');' : '';
        return open + queryLine + '\ngr.setLimit(100);\ngr.query();\nwhile (gr.next()) {\n    gs.info(gr.getDisplayValue());\n}';
    }

    /** Absolute link to the current record or list. */
    function absoluteUrlFor(context) {
        if (context.table && context.sys_id) return ('' + window.location.origin + '/' + context.table + '.do?sys_id=' + context.sys_id);
        if (context.table) {
            const query = context.query ? ('?sysparm_query=' + encodeURIComponent(context.query)) : '';
            return ('' + window.location.origin + '/' + context.table + '_list.do' + query);
        }
        return window.location.href;
    }

    /** @type {Record<string, (input: { args: string[], context: PageContext, inNewTab: boolean, command: CommandDefinition }) => void>} */
    const TOOL_ACTIONS = {
        copySysId: ({ context }) => copyFromContext('sys_id', context.sys_id, 'Open a saved record first.'),
        copyUrl: ({ context }) => copyFromContext('link', absoluteUrlFor(context), 'Nothing to copy.'),
        copyTable: ({ context }) => copyFromContext('table', context.table, 'Open a form or list first.'),
        copyQuery: ({ context }) => copyFromContext('query', context.query, 'Open a filtered list first.'),
        copyRecord: ({ context }) => copyFromContext('record', context.table && context.sys_id ? ('' + context.table + ':' + context.sys_id) : '', 'Open a saved record first.'),
        copyGlideRecord: ({ context }) => copyFromContext('GlideRecord snippet', glideRecordSnippet(context), 'Open a form or list first.'),

        toggleTechnicalNames: () => {
            closePalette();
            const active = toggleTechnicalNamesHere();
            if (active === null) {
                showToast('Open a form or list first.');
            } else {
                showToast(active ? 'Technical names shown.' : 'Technical names hidden.');
            }
        },
        toggleWorkspaceNamesSwitch: () => toggleSwitch('workspaceFields'),
        toggleHeaderContextSwitch: () => toggleSwitch('headerContext'),
        togglePortalNamesSwitch: () => toggleSwitch('portal'),
        togglePortalWidgetsSwitch: () => toggleSwitch('portalWidgets'),
        togglePortalItemLinksSwitch: () => toggleSwitch('portalItemLinks'),
        editInstanceLabel: () => {
            state.settingsTab = 'header'; // the tab that holds the label text
            showSettingsView();
            const input = state.palette?.dialog.querySelector('[data-sn-tn-label-text]');
            input?.scrollIntoView({ block: 'center' });
            input?.focus();
            input?.select();
        },
        toggleUiActionLinksSwitch: () => toggleSwitch('uiActionLinks'),
        performance: () => showPerformance(),
        problemReport: ({ context }) => showProblemReport(context),
        instanceHealth: () => showInstanceHealth(),
        copyWorkspaceLink: () => copyWorkspaceLink(),

        findSysId: ({ args }) => showSysIdResults(args[0]),
        codeSearch: ({ args }) => showCodeSearch(args.join(' ')),
        switchUpdateSet: ({ args }) => showUpdateSetPicker(args.join(' ')),
        switchScope: ({ args }) => showScopePicker(args.join(' ')),
        showStatus: () => showStatusView(),
        accessCheck: ({ args, context }) => showAccessCheck({ table: context.table, sysId: context.sys_id, user: args[0] ?? '', field: args[1] ?? '' }),
        addToUpdateSet: ({ context }) => confirmAddToUpdateSet(context),
        compareVersions: ({ context }) => showVersionCompare(context),
        impersonate: ({ args }) => showImpersonationPicker(args.join(' ')),
        impersonateGroupMember: ({ args }) => showGroupImpersonationPicker(args.join(' ')),
        elevateRole: () => openElevateDialog(),
        switchDomain: ({ args }) => showSessionPicker({ label: 'domain', placeholder: 'Filter domains', path: PLATFORM_API.domain, body: (value) => ({ value }), event: 'session.domain', initialText: args.join(' ') }),
        switchLanguage: ({ args }) => showSessionPicker({ label: 'language', placeholder: 'Filter languages', path: PLATFORM_API.language, body: (value) => ({ current: value }), initialText: args.join(' ') }),
        cancelTransactions: () => cancelMyTransactions(),
        openReleases: ({ context, command, inNewTab }) => openReleases(command.releases, context, inNewTab),
        toggleEditWarning: () => toggleSwitch('editWarning'),
        addListColumns: ({ args }) => addListColumns(args),
        cellCopy: () => {
            const on = toggleCellCopy();
            if (on === null) { state.palette?.view?.showError('Open a classic list first.'); return; }
            closePalette();
            showToast(on ? 'Click a cell to copy it. Ctrl or Cmd + click works as usual. Run list.click again to turn it off.' : 'Click to copy is off.');
        },
        pasteAttachment: ({ context }) => showAttachmentPaste(context),
        viewAttachments: ({ context }) => showAttachments(context),
        setField: ({ args, context }) => showFieldEditor(context, args),
        copyRecordToNew: ({ context, inNewTab }) => copyRecordToNew(context, inNewTab),
        formLog: () => {
            const on = toggleFormLog();
            if (on === null) { state.palette?.view?.showError('Open a form first (classic or Workspace).'); return; }
            closePalette();
            if (!on) showToast('The log of field changes is off.');
        },
        scratchpad: () => showScratchpad(),
        endImpersonation: () => endImpersonation(),
        scriptRunner: () => showScriptRunner(),
        fillMandatory: async () => {
            const context = uiContext();
            const formWindow = context === 'classic' ? findFormWindow() : null;
            if ((context === 'classic' && !formWindow) || (context === 'portal' && !portalForms().length)) {
                state.palette?.view?.showError(context === 'portal' ? 'Open a form or catalog item first.' : 'Open a form first.');
                return;
            }
            closePalette();
            const { filled, skipped } = context === 'portal' ? await fillPortalForms()
                : formWindow ? await fillMandatoryFields(formWindow)
                    : await fillWorkspaceForm();
            if (!filled.length && !skipped.length) {
                showToast('No empty mandatory fields. Nothing changed.');
            } else {
                showToast(('Filled ' + filled.length + ' mandatory field' + (filled.length === 1 ? '' : 's') + (filled.length ? ': ' + filled.join(', ') : '')
                    + (skipped.length ? '. Left empty: ' + skipped.join(', ') : '') + (context === 'portal' ? '. Not submitted.' : '. Not saved.')));
            }
        },
        recordInfo: ({ context }) => showRecordInfo(context),
        catalogItemInfo: ({ context }) => showCatalogItemInfo(context),
        relatedListCounts: () => showRelatedListCounts(),
        formatScripts: ({ args }) => formatScriptFields(args[0] ?? ''),
        formDebug: ({ command, context }) => {
            const changed = changeFormForDebugging(command.formChange);
            return changed.length ? audited('form.debug', { table: context.table, id: context.sys_id, label: command.cmd, details: changed.join(', ') }) : undefined;
        },
        formValues: () => showFormValues(),
        listSysIds: () => copyListSysIds(),
        listWithSysIdColumn: () => runSysIdColumn(),
        listCount: () => showListCount(),
        copyListCells: ({ args }) => copyListCells(args),
        queryEditor: ({ args, context }) => showQueryEditor(context, args.join(' ')),
        sessionDebug: ({ command }) => startSessionDebug(command),
        openDiagnostics: ({ args, context, command, inNewTab }) => {
            // On a classic script form, check the code being edited, in place (the panel links to the full report).
            const scriptForm = command.diagnostics === 'record' ? checkableFormWindow() : null;
            if (scriptForm) {
                closePalette();
                runCodeCheck(scriptForm).catch((error) => showToast('Could not check the code: ' + error.message));
                return;
            }
            const url = diagnosticsUrl(command.diagnostics, args, context);
            if (!url) {
                state.palette?.view?.showError(command.diagnostics === 'field' ? 'Type table.field, or open a form or list and type the field.' : 'Open a saved record first.');
                return;
            }
            closePalette();
            navigateTo(url, { inNewTab });
        },
        fieldInfo: ({ args }) => showFieldInfoHere(args[0])
    };

    /* ---------- Diagnostics page (log.scan, lint, lint.app, field.who) ----------
     * The page is its own UI Script (iau_diagnostics), loaded only there; these commands open it.
     */
    const DIAGNOSTICS_PATH = '/' + APP_SCOPE + '_diagnostics.do';

    /**
     * @param {'errors'|'record'|'scope'|'field'} kind
     * @returns {string|null} null when the page has nothing to show for these arguments
     */
    function diagnosticsUrl(kind, args = [], context = {}) {
        const params = new URLSearchParams();
        if (kind === 'errors') {
            params.set('tab', 'errors');
            const hours = Number(args[0]);
            if (Number.isInteger(hours) && hours > 0 && hours <= 720) params.set('hours', String(hours));
        } else if (kind === 'record') {
            if (!context.table || !SYS_ID_PATTERN.test(context.sys_id ?? '')) return null;
            params.set('tab', 'code');
            params.set('table', context.table);
            params.set('sys_id', context.sys_id);
        } else if (kind === 'scope') {
            params.set('tab', 'code');
            const scope = String(args[0] ?? '').trim();
            if (scope && /^[\w.-]{1,100}$/.test(scope)) params.set('scope', scope);
        } else if (kind === 'field') {
            const typed = String(args[0] ?? '').trim();
            const [table, field] = typed.includes('.') ? [typed.slice(0, typed.indexOf('.')), typed.slice(typed.indexOf('.') + 1)] : [context.table ?? '', typed];
            if (!TABLE_NAME_PATTERN.test(table ?? '') || !/^[a-z0-9_]+$/i.test(field ?? '')) return null;
            params.set('tab', 'field');
            params.set('table', table);
            params.set('field', field);
        } else if (kind === 'rules' || kind === 'practices') {
            params.set('tab', kind);
        }
        return DIAGNOSTICS_PATH + '?' + params.toString();
    }

    /* ---------- Code check on script forms ----------
     * On a classic form of a script table (business rule, script include, client script...),
     * "lint" and the "Check code" button check the code being edited, before it is saved:
     * the findings are underlined in the script editor (hover for the reason) and listed in a
     * side panel with what to do instead and links to ServiceNow's docs. The checks come from
     * the Diagnostics UI Script, loaded into the form the first time it is needed.
     */
    const CHECKABLE_TABLES = new Set(['sys_script', 'sys_script_include', 'sys_script_ajax', 'sys_script_client', 'catalog_script_client', 'sys_ui_action',
        'sys_ui_policy', 'sys_ui_script', 'sys_ui_page', 'sp_widget', 'sysauto_script', 'sys_script_fix', 'sys_ws_operation', 'sysevent_script_action',
        'sys_transform_script', 'sys_transform_map', 'sys_script_email', 'sys_processor', 'sys_security_acl']);
    const CODE_CHECK_PANEL_ID = 'iau-code-check';
    const CODE_CHECK_OWNER = 'iau-code-check';

    /** The classic form window whose table has scripts to check, or null. */
    function checkableFormWindow() {
        const win = findFormWindow();
        try {
            return win && CHECKABLE_TABLES.has(win.g_form.getTableName()) ? win : null;
        } catch {
            return null;
        }
    }

    /** Loads the Diagnostics UI Script into a window once. @returns {Promise<object>} its API */
    function loadDiagnostics(win) {
        if (win.IAUDiagnostics?.checkCode) return Promise.resolve(win.IAUDiagnostics);
        if (win.__iauDiagnosticsLoading) return win.__iauDiagnosticsLoading;
        // The hour in the URL keeps a cached copy for an hour at most after an upgrade.
        const key = encodeURIComponent(CONFIG.version + '-' + Math.floor(Date.now() / 3600000));
        const load = (name, ready) => new Promise((resolve, reject) => {
            if (ready()) { resolve(); return; }
            const script = win.document.createElement('script');
            script.src = '/' + APP_SCOPE + '.' + name + '.jsdbx?k=' + key;
            script.onload = () => (ready() ? resolve() : reject(new Error('The code checks did not load (' + name + ').')));
            script.onerror = () => reject(new Error('The code checks could not be loaded (' + name + ').'));
            win.document.head.append(script);
        });
        // The parser first: the checks use it for the JavaScript rules.
        win.__iauDiagnosticsLoading = load('iau_acorn', () => !!win.acorn?.parse)
            .then(() => load('iau_diagnostics', () => !!win.IAUDiagnostics?.checkCode))
            .then(() => win.IAUDiagnostics)
            .catch((error) => {
            win.__iauDiagnosticsLoading = null;
            throw error;
        });
        return win.__iauDiagnosticsLoading;
    }

    /** The script editor of a field: Monaco (current releases) or CodeMirror (older ones). */
    function scriptEditor(win, table, field) {
        const glideEditor = win.g_glideEditors?.[table + '.' + field];
        const monacoEditor = glideEditor?.editor;
        if (monacoEditor && typeof monacoEditor.getModel === 'function') return { kind: 'monaco', editor: monacoEditor };
        const codeMirror = win.document.getElementById('element.' + table + '.' + field)?.querySelector('.CodeMirror')?.CodeMirror;
        if (codeMirror) return { kind: 'codemirror', editor: codeMirror };
        return null;
    }

    /** True when the field's editor cannot be changed (a record of another application, a read-only field). */
    function editorReadOnly(win, table, field) {
        const found = scriptEditor(win, table, field);
        try {
            if (found?.kind === 'monaco') return !!found.editor.getOption(win.monaco.editor.EditorOption.readOnly);
            if (found?.kind === 'codemirror') return !!found.editor.getOption('readOnly');
        } catch { /* fall back to g_form */ }
        return !!win.g_form?.isReadOnly?.(field);
    }

    function editorValue(win, table, field) {
        const found = scriptEditor(win, table, field);
        try {
            if (found) return found.editor.getValue();
        } catch { /* fall back to g_form */ }
        return win.g_form.getValue(field) ?? '';
    }

    /** Opens the form section tab that holds a field, when the form has section tabs. */
    function showFieldSection(win, table, field) {
        const section = win.document.getElementById('element.' + table + '.' + field)?.closest('[role="tabpanel"][tab_caption]');
        if (!section || section.offsetParent !== null) return;
        const caption = section.getAttribute('tab_caption');
        const tab = [...win.document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.replace(/^\s*\*/, '').trim() === caption);
        if (tab) {
            tab.click();
        } else {
            win.g_form?.activateTab?.(caption.toLowerCase().replace(/\s+/g, '_'));
        }
    }

    function revealLine(win, table, field, line) {
        showFieldSection(win, table, field);
        const found = scriptEditor(win, table, field);
        if (!found) {
            win.document.getElementById('element.' + table + '.' + field)?.scrollIntoView({ block: 'center' });
            return;
        }
        try {
            if (found.kind === 'monaco') {
                found.editor.layout?.();
                found.editor.revealLineInCenter(line);
                found.editor.setPosition({ lineNumber: line, column: 1 });
                found.editor.focus();
                found.editor.getDomNode?.()?.scrollIntoView({ block: 'center' });
            } else {
                found.editor.setCursor({ line: line - 1, ch: 0 });
                found.editor.scrollIntoView({ line: line - 1, ch: 0 }, 120);
                found.editor.focus();
            }
        } catch (error) {
            log.warn('Could not move to the line', error);
        }
    }

    /** The last check of each editor model (by URI): its code and findings, for the quick fixes. */
    const codeCheckState = new Map();
    /** The code each editor (Monaco or CodeMirror) had when it was checked: fixes are positions in it. */
    const checkedCode = new WeakMap();

    /** Underlines the findings in a Monaco editor (hover shows the reason). Empty list: clears them. */
    function markFindings(win, table, field, findings, code) {
        const found = scriptEditor(win, table, field);
        const monaco = win.monaco;
        if (found) checkedCode.set(found.editor, code);
        if (found?.kind !== 'monaco' || !monaco?.editor?.setModelMarkers) return;
        const model = found.editor.getModel();
        if (!model) return;
        codeCheckState.set(String(model.uri), { code, findings });
        registerQuickFixes(win, model);
        const severity = { error: monaco.MarkerSeverity.Error, warning: monaco.MarkerSeverity.Warning, info: monaco.MarkerSeverity.Info };
        monaco.editor.setModelMarkers(model, CODE_CHECK_OWNER, findings.filter((f) => f.line <= model.getLineCount()).map((f) => {
            // The exact text a fix changes, else from the finding to the end of the line.
            const start = f.edits?.length && code === model.getValue() ? model.getPositionAt(f.edits[0].start) : { lineNumber: f.line, column: Math.max(1, Math.min(f.column || 1, model.getLineMaxColumn(f.line))) };
            const end = f.edits?.length && code === model.getValue() && f.edits[0].end > f.edits[0].start ? model.getPositionAt(f.edits[0].end) : { lineNumber: f.line, column: model.getLineMaxColumn(f.line) };
            return {
                startLineNumber: start.lineNumber,
                startColumn: start.column,
                endLineNumber: end.lineNumber,
                endColumn: Math.max(end.column, start.lineNumber === end.lineNumber ? start.column + 1 : 1),
                severity: severity[f.severity] ?? monaco.MarkerSeverity.Info,
                message: f.title + (f.detail ? ' (' + f.detail + ')' : '') + '\n' + f.why + '\nInstead: ' + f.fix + (f.edits ? '\nQuick fix available (the light bulb, or Fix in the Code check panel).' : ''),
                code: f.rule,
                source: 'Code check'
            };
        }));
    }

    /**
     * Applies the fixes of findings in the editor, as one undoable edit (Ctrl+Z / Cmd+Z undoes it).
     * Nothing is saved: the record changes only when the form is saved.
     * @returns {boolean} false when the code changed since the check (check again first)
     */
    function applyFixes(win, table, field, findings) {
        const found = scriptEditor(win, table, field);
        const fixes = findings.filter((f) => f.edits?.length);
        if (!found || !fixes.length) return false;
        const code = editorValue(win, table, field);
        if (checkedCode.get(found.editor) !== code) return false;
        const edits = fixes.flatMap((f) => f.edits);
        if (found.kind === 'monaco') {
            const model = found.editor.getModel();
            // Non-overlapping edits, last first, as applyEdits in the checks does.
            const sorted = edits.slice().sort((x, y) => y.start - x.start || y.end - x.end);
            let floor = Infinity;
            const operations = [];
            for (const e of sorted) {
                if (e.end > floor) continue;
                floor = e.start;
                const from = model.getPositionAt(e.start);
                const to = model.getPositionAt(e.end);
                operations.push({ range: new win.monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: e.text, forceMoveMarkers: true });
            }
            found.editor.pushUndoStop?.();
            found.editor.executeEdits(CODE_CHECK_OWNER, operations);
            found.editor.pushUndoStop?.();
        } else {
            found.editor.setValue(win.IAUDiagnostics.applyEdits(code, edits));
        }
        // The form copies the editor's text by itself. g_form.setValue would set the editor's
        // text again, which clears its undo history.
        return true;
    }

    /** Monaco quick fixes (the light bulb, Cmd+. / Ctrl+.) for the findings that have a fix. Once per language. */
    function registerQuickFixes(win, model) {
        const monaco = win.monaco;
        const language = model.getLanguageId?.() ?? model.getModeId?.();
        win.__iauQuickFixes ??= new Set();
        if (!monaco?.languages?.registerCodeActionProvider || !language || win.__iauQuickFixes.has(language)) return;
        win.__iauQuickFixes.add(language);
        monaco.languages.registerCodeActionProvider(language, {
            provideCodeActions(target, range, context) {
                const checked = codeCheckState.get(String(target.uri));
                if (!checked || checked.code !== target.getValue()) return { actions: [], dispose() {} };
                const markers = (context.markers ?? []).filter((m) => m.source === 'Code check');
                const actions = [];
                const toEdit = (e) => {
                    const from = target.getPositionAt(e.start);
                    const to = target.getPositionAt(e.end);
                    const textEdit = { range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: e.text };
                    // Monaco 0.30+ reads textEdit; older releases read edit.
                    return { resource: target.uri, textEdit, edit: textEdit, versionId: target.getVersionId() };
                };
                markers.forEach((marker) => {
                    const finding = checked.findings.find((f) => f.rule === marker.code && f.edits?.length && target.getPositionAt(f.edits[0].start).lineNumber === marker.startLineNumber);
                    if (!finding) return;
                    actions.push({ title: 'Fix: ' + finding.title, kind: 'quickfix', diagnostics: [marker], isPreferred: true, edit: { edits: finding.edits.map(toEdit) } });
                });
                const style = checked.findings.filter((f) => f.category === 'style' && f.edits?.length);
                if (markers.length && style.length > 1) {
                    actions.push({ title: 'Fix all formatting in this script (' + style.length + ')', kind: 'quickfix', diagnostics: [], edit: { edits: nonOverlapping(style.flatMap((f) => f.edits)).map(toEdit) } });
                }
                return { actions, dispose() {} };
            }
        });
    }

    /** Edits that do not overlap, last first. */
    function nonOverlapping(edits) {
        let floor = Infinity;
        return edits.slice().sort((x, y) => y.start - x.start || y.end - x.end).filter((e) => {
            if (e.end > floor) return false;
            floor = e.start;
            return true;
        });
    }

    /**
     * Checks the code on the form now (saved or not) and shows the results. Runs one at a time:
     * a request made during a check runs once, after it.
     */
    let codeCheckRunning = null;
    let codeCheckAgain = false;
    function runCodeCheck(win) {
        if (codeCheckRunning) {
            codeCheckAgain = true;
            return codeCheckRunning;
        }
        const buttons = [...win.document.querySelectorAll('button.sn-tn-codecheck')];
        buttons.forEach((b) => { b.disabled = true; b.setAttribute('aria-busy', 'true'); b.textContent = 'Checking…'; });
        codeCheckRunning = checkFormCode(win).finally(() => {
            buttons.forEach((b) => { b.disabled = false; b.removeAttribute('aria-busy'); b.textContent = 'Check code'; });
            codeCheckRunning = null;
            if (codeCheckAgain) {
                codeCheckAgain = false;
                return runCodeCheck(win);
            }
            return undefined;
        });
        return codeCheckRunning;
    }

    /** While the panel is open, the check runs again a moment after each change in an editor. */
    const LIVE_CHECK_DELAY_MS = 700;
    function watchEditors(win, table, fields) {
        const listeners = win.__iauCodeCheckListeners ??= [];
        if (listeners.length) return;
        let timer = 0;
        fields.forEach((f) => {
            const found = scriptEditor(win, table, f.field);
            const onChange = () => {
                win.clearTimeout(timer);
                timer = win.setTimeout(() => {
                    if (win.document.getElementById(CODE_CHECK_PANEL_ID)) runCodeCheck(win).catch((error) => log.warn('Code check failed', error));
                }, LIVE_CHECK_DELAY_MS);
            };
            if (found?.kind === 'monaco') listeners.push(found.editor.onDidChangeModelContent(onChange));
            else if (found?.kind === 'codemirror') {
                found.editor.on('changes', onChange);
                listeners.push({ dispose: () => found.editor.off('changes', onChange) });
            }
        });
        // No editor yet: the next check looks again.
        if (listeners.length) listeners.push({ dispose: () => win.clearTimeout(timer) });
    }

    function stopWatchingEditors(win) {
        (win.__iauCodeCheckListeners ?? []).forEach((l) => { try { l.dispose(); } catch { /* already gone */ } });
        win.__iauCodeCheckListeners = [];
    }

    async function checkFormCode(win) {
        const form = win.g_form;
        const table = form.getTableName();
        let diagnostics;
        try {
            diagnostics = await loadDiagnostics(win);
        } catch (error) {
            showToast(error.message);
            return;
        }
        const baseTable = table === 'catalog_script_client' ? 'sys_script_client' : table === 'sys_script_ajax' ? 'sys_script_include' : table;
        const spec = diagnostics.SCRIPT_TABLES[baseTable];
        if (!spec) {
            showToast('This form has no script to check.');
            return;
        }
        // g_form.getValue throws for some fields the form does not have (when, type on a script include).
        const valueOf = (name) => {
            try {
                return form.hasField?.(name) === false ? '' : String(form.getValue(name) ?? '');
            } catch {
                return '';
            }
        };
        const scope = valueOf('sys_scope') || 'global';
        // The script's ES12 switch as it is on the form now (saved or not), when the form shows it.
        let esLatest;
        try {
            if (form.isEsLatestVisible && typeof form.useEsLatest === 'function') esLatest = form.useEsLatest() === true;
        } catch { esLatest = undefined; }
        const isClientAction = table === 'sys_ui_action' && valueOf('client') === 'true';
        const onForm = spec.fields.filter((f) => form.hasField?.(f.field) !== false);
        const fields = onForm.filter((f) => editorValue(win, table, f.field).trim());
        const results = await Promise.all(fields.map(async (f) => {
            const kind = f.kind === 'server' && isClientAction && f.field === 'script' ? 'mixed' : f.kind;
            const code = editorValue(win, table, f.field);
            const findings = await diagnostics.checkCode(code, { kind, table: baseTable, when: valueOf('when'), type: valueOf('type'), scoped: scope !== 'global', scope, esLatest });
            markFindings(win, table, f.field, findings, code);
            return { field: f.field, label: String(form.getLabelOf?.(f.field) || f.field).split(' | ')[0], findings, ecma: findings.ecma ?? null, readOnly: editorReadOnly(win, table, f.field) };
        }));
        showCodeCheckPanel(win, table, results, spec.label, diagnostics);
        watchEditors(win, table, onForm); // also the empty ones: code may be typed there next
    }

    function clearCodeCheck(win) {
        stopWatchingEditors(win);
        win.document.getElementById(CODE_CHECK_PANEL_ID)?.remove();
        const table = win.g_form?.getTableName?.();
        Object.keys(win.g_glideEditors ?? {}).forEach((key) => {
            if (key.startsWith(table + '.')) markFindings(win, table, key.slice(table.length + 1), [], '');
        });
    }

    /** The panel follows the palette: the instance theme colors (or the chosen light, dark or system set), a sheet, pill buttons. */
    const CODE_CHECK_CSS = [
        '#' + CODE_CHECK_PANEL_ID + '{--tn-bg:rgb(var(--now-color_background--primary,255,255,255));--tn-fg:rgb(var(--now-color_text--primary,29,39,51));--tn-muted:rgb(var(--iau-muted,var(--now-color_text--tertiary,95,107,120)));--tn-line:rgb(var(--now-color_border--secondary,221,227,234));--tn-hi:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.14);--tn-accent:rgb(var(--iau-accent,var(--now-color--primary-1,31,111,235)));--tn-accent-fg:rgb(var(--iau-accent-fg,var(--now-color_background--primary,255,255,255)));--tn-error:rgb(var(--iau-error,var(--now-color_alert--critical-2,198,40,40)));--tn-error-fg:rgb(var(--iau-error-fg,255,255,255));--tn-ok:rgb(var(--iau-ok,26,127,55));color-scheme:var(--iau-scheme,light);',
        'position:fixed;top:64px;right:16px;bottom:16px;width:min(440px,calc(100vw - 32px));z-index:10000;display:flex;flex-direction:column;background:var(--tn-bg);color:var(--tn-fg);border:1px solid var(--tn-line);border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.32);',
        'font:13px/1.45 var(--now-font-family,system-ui,sans-serif);overflow:hidden;animation:iau-code-in .36s cubic-bezier(.32,.72,0,1)}',
        '@keyframes iau-code-in{from{opacity:0;transform:translateX(16px) scale(.98)}}',
        '#' + CODE_CHECK_PANEL_ID + '[data-iau-theme="light"],#' + CODE_CHECK_PANEL_ID + '[data-iau-theme="system"]{' + LIGHT_COLORS + '}',
        '#' + CODE_CHECK_PANEL_ID + '[data-iau-theme="dark"]{' + DARK_COLORS + '}',
        '@media (prefers-color-scheme:dark){#' + CODE_CHECK_PANEL_ID + '[data-iau-theme="system"]{' + DARK_COLORS + '}}',
        '#' + CODE_CHECK_PANEL_ID + ' header{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--tn-line)}',
        '#' + CODE_CHECK_PANEL_ID + ' header strong{flex:1;font-size:15px;font-weight:600}',
        '#' + CODE_CHECK_PANEL_ID + ' .btn{border:1px solid var(--tn-line);background:transparent;color:inherit;border-radius:980px;padding:4px 12px;cursor:pointer;font:inherit;transition:transform .16s cubic-bezier(.34,1.36,.64,1),background-color .15s}',
        '#' + CODE_CHECK_PANEL_ID + ' .btn:active{transform:scale(.96)}#' + CODE_CHECK_PANEL_ID + ' .btn:hover{background:var(--tn-hi)}',
        '#' + CODE_CHECK_PANEL_ID + ' .btn:focus-visible,#' + CODE_CHECK_PANEL_ID + ' a:focus-visible{outline:2px solid var(--tn-accent);outline-offset:2px}',
        '#' + CODE_CHECK_PANEL_ID + ' .body{overflow:auto;overscroll-behavior:contain;padding:4px 16px 16px}',
        '#' + CODE_CHECK_PANEL_ID + ' .m{color:var(--tn-muted);font-size:12px}',
        '#' + CODE_CHECK_PANEL_ID + ' h4{margin:14px 0 6px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--tn-muted)}',
        '#' + CODE_CHECK_PANEL_ID + ' .f{border:1px solid var(--tn-line);border-radius:10px;padding:8px 12px;margin:8px 0}',
        '#' + CODE_CHECK_PANEL_ID + ' .f .head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin-bottom:2px}',
        '#' + CODE_CHECK_PANEL_ID + ' .sev{display:inline-block;padding:0 8px;border-radius:999px;font-size:11px;font-weight:600;color:#fff;background:#546e7a}',
        '#' + CODE_CHECK_PANEL_ID + ' .f.error .sev{background:var(--tn-error);color:var(--tn-error-fg)}#' + CODE_CHECK_PANEL_ID + ' .f.warning .sev{background:#e65100}',
        '#' + CODE_CHECK_PANEL_ID + ' .t{font-weight:600;flex:1 1 200px}',
        '#' + CODE_CHECK_PANEL_ID + ' .line{border:0;background:var(--tn-hi);color:var(--tn-accent);border-radius:999px;padding:0 8px;font:inherit;font-size:12px;cursor:pointer}',
        '#' + CODE_CHECK_PANEL_ID + ' a{color:var(--tn-accent)}',
        '#' + CODE_CHECK_PANEL_ID + ' .foot{padding:10px 16px;border-top:1px solid var(--tn-line);display:flex;gap:14px;flex-wrap:wrap}',
        '#' + CODE_CHECK_PANEL_ID + ' .fix{border:1px solid var(--tn-accent);background:transparent;color:var(--tn-accent);border-radius:999px;padding:0 10px;font:inherit;font-size:12px;cursor:pointer}',
        '#' + CODE_CHECK_PANEL_ID + ' .fix:hover{background:var(--tn-hi)}',
        '#' + CODE_CHECK_PANEL_ID + '[data-iau-refresh]{animation:none}',
        'button.sn-tn-codecheck[aria-busy]{opacity:.7;cursor:progress}',
        '#' + CODE_CHECK_PANEL_ID + ' .actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}',
        '#' + CODE_CHECK_PANEL_ID + ' .cat{font-size:11px;color:var(--tn-muted);text-transform:uppercase;letter-spacing:.04em}',
        '@media (prefers-reduced-motion:reduce){#' + CODE_CHECK_PANEL_ID + ',#' + CODE_CHECK_PANEL_ID + ' .btn{animation:none;transition:none}}'
    ].join('');

    const FINDING_CATEGORY = { servicenow: 'ServiceNow', javascript: 'JavaScript', style: 'Readability' };

    /** One finding in the code check panel: level, title, line, fix, category, why, what to do and references. */
    function codeFindingItem(f, r, { win, table, doc, make, fixButton }) {
        const item = make('div', { class: 'f ' + f.severity, 'data-iau-rule': f.rule });
        const line = make('button', { type: 'button', class: 'line', title: 'Go to the line' }, 'line ' + f.line);
        line.addEventListener('click', () => revealLine(win, table, r.field, f.line));
        const head = make('div', { class: 'head' });
        head.append(make('span', { class: 'sev' }, f.severity === 'error' ? 'Error' : f.severity === 'warning' ? 'Warning' : 'Suggestion'), make('span', { class: 't' }, f.title), line);
        if (f.edits?.length && !r.readOnly) head.append(fixButton('Fix', 'Apply this fix in the editor (undo with Ctrl+Z / Cmd+Z)', r.field, [f]));
        item.append(make('div', { class: 'cat' }, (FINDING_CATEGORY[f.category] ?? 'ServiceNow') + ' · ' + f.rule), head);
        if (f.detail) item.append(make('div', { class: 'm' }, f.detail));
        item.append(make('div', {}, f.why), make('div', {}, 'Instead: ' + f.fix));
        if (f.refs?.length) {
            const docs = make('div', { class: 'm' }, 'References: ');
            f.refs.forEach((ref, i) => {
                if (i) docs.append(doc.createTextNode(' · '));
                docs.append(make('a', { href: ref.url, target: '_blank', rel: 'noopener' }, ref.title));
            });
            item.append(docs);
        }
        return item;
    }

    /**
     * The code check panel beside the editors: findings per script, with fixes, links to the
     * lines and the references. A refresh keeps the scroll position and the focus.
     */
    function showCodeCheckPanel(win, table, results, label, diagnostics) {
        const doc = win.document;
        const previous = doc.getElementById(CODE_CHECK_PANEL_ID);
        // A refresh keeps the place in the list and does not animate again.
        const scrollTop = previous?.querySelector('.body')?.scrollTop ?? 0;
        const hadFocus = previous?.contains(doc.activeElement) ? doc.activeElement.getAttribute('data-iau-focus') : null;
        previous?.remove();
        if (!doc.getElementById(CODE_CHECK_PANEL_ID + '-style')) {
            const style = doc.createElement('style');
            style.id = CODE_CHECK_PANEL_ID + '-style';
            style.textContent = CODE_CHECK_CSS;
            doc.head.append(style);
        }
        const make = (tag, attributes, text) => {
            const node = doc.createElement(tag);
            Object.entries(attributes ?? {}).forEach(([name, value]) => { if (value !== undefined && value !== null) node.setAttribute(name, value); });
            if (text !== undefined) node.textContent = shownText(text);
            return node;
        };
        const fixButton = (text, title, field, findings) => {
            const button = make('button', { type: 'button', class: 'fix', title }, text);
            button.addEventListener('click', () => {
                if (!applyFixes(win, table, field, findings)) showToast('The code changed since the check: check again, then fix.');
                runCodeCheck(win).catch((error) => showToast('Could not check the code: ' + error.message));
            });
            return button;
        };
        const total = results.reduce((n, r) => n + r.findings.length, 0);
        const panel = make('aside', { id: CODE_CHECK_PANEL_ID, role: 'complementary', 'aria-label': 'Code check', 'data-iau-findings': String(total), 'data-iau-theme': state.choices.theme, 'data-iau-refresh': previous ? 'true' : null });
        panel.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                clearCodeCheck(win);
            }
        });
        const header = make('header');
        const again = make('button', { type: 'button', class: 'btn', title: 'Check the code again (it also runs by itself as you type)', 'data-iau-focus': 'again' }, 'Check again');
        again.addEventListener('click', () => runCodeCheck(win).catch((error) => showToast('Could not check the code: ' + error.message)));
        const close = make('button', { type: 'button', class: 'btn', 'aria-label': 'Close (Esc)', title: 'Close (Esc)', 'data-iau-focus': 'close' }, '×');
        close.addEventListener('click', () => clearCodeCheck(win));
        header.append(make('strong', {}, 'Code check · ' + (total ? total + ' finding' + (total === 1 ? '' : 's') : 'no findings')), again, close);
        const body = make('div', { class: 'body' });
        body.append(make('p', { class: 'm' }, label + ': the code as it is on the form now, saved or not.' + (total ? ' Findings are underlined in the editor: hover for the reason; the light bulb (or Cmd+. / Ctrl+.) offers the fixes. Fixes change the editor only: review, then save the form.' : '')));
        results.forEach((r) => {
            const version = r.ecma ? diagnostics.ECMA_VERSIONS[r.ecma].label : null;
            body.append(make('h4', {}, r.label + (r.findings.length ? ' · ' + r.findings.length : ' · no findings') + (version ? ' · ' + version : '')));
            const fixable = r.readOnly ? [] : r.findings.filter((f) => f.edits?.length);
            if (r.readOnly && r.findings.some((f) => f.edits?.length)) body.append(make('p', { class: 'm' }, 'This script is read-only here (another application, or no write access), so the fixes are not offered.'));
            const formatting = fixable.filter((f) => f.category === 'style');
            if (fixable.length > 1) {
                const actions = make('div', { class: 'actions' });
                actions.append(fixButton('Fix all ' + fixable.length, 'Apply every available fix to this script in the editor (undo with Ctrl+Z / Cmd+Z)', r.field, fixable));
                if (formatting.length && formatting.length < fixable.length) actions.append(fixButton('Fix formatting (' + formatting.length + ')', 'Spaces, indentation, semicolons and empty lines only', r.field, formatting));
                body.append(actions);
            }
            r.findings.forEach((f) => body.append(codeFindingItem(f, r, { win, table, doc, make, fixButton })));
        });
        if (!results.length) body.append(make('p', {}, 'No code on this form yet.'));
        const sysId = win.g_form.getUniqueValue?.();
        panel.append(header, body);
        const foot = make('div', { class: 'foot' });
        if (sysId && SYS_ID_PATTERN.test(sysId) && !win.g_form.isNewRecord?.()) {
            foot.append(make('a', { href: diagnosticsUrl('record', [], { table, sys_id: sysId }), target: '_blank', rel: 'noopener' }, 'Full report of the saved version'));
        }
        foot.append(make('a', { href: diagnosticsUrl('rules'), target: '_blank', rel: 'noopener' }, 'Rules: choose the checks'));
        panel.append(foot);
        doc.body.append(panel);
        body.scrollTop = scrollTop;
        if (hadFocus) panel.querySelector('[data-iau-focus="' + hadFocus + '"]')?.focus({ preventScroll: true });
    }

    /** "Check code" at the end of the toolbar of each script editor on script forms. */
    function decorateCodeCheck() {
        if (typeof g_form === 'undefined' || typeof g_form.getTableName !== 'function') return;
        const table = g_form.getTableName();
        if (!CHECKABLE_TABLES.has(table)) return;
        // The editor toolbar is a row of button groups: the button goes once, at the end of the row.
        for (const field of document.querySelectorAll('[id^="element.' + table + '."]:not([data-sn-tn-codecheck])')) {
            const row = field.querySelector('.script-editor-toolbar')?.parentElement;
            if (!row) continue;
            const button = createElement('button', { type: 'button', class: 'sn-tn-pill sn-tn-codecheck', title: 'Check this code for common mistakes, before saving' }, 'Check code');
            button.addEventListener('click', (event) => {
                event.preventDefault();
                runCodeCheck(window).catch((error) => showToast('Could not check the code: ' + error.message));
            });
            row.append(button);
            field.setAttribute('data-sn-tn-codecheck', '1');
            addUndo(field, () => {
                button.remove();
                field.removeAttribute('data-sn-tn-codecheck');
            });
        }
    }

    /**
     * An answer that is asked for once and kept while a picker is open. A failure is not kept:
     * the next key press asks again.
     * @returns {{ get: () => Promise<any>, clear: () => void }}
     */
    function loadOnce(load) {
        let loading = null;
        return {
            get() {
                if (!loading) {
                    const request = load();
                    loading = request;
                    request.catch(() => { if (loading === request) loading = null; });
                }
                return loading;
            },
            clear() { loading = null; }
        };
    }

    /* ---------- sys_id lookup ---------- */

    const SYS_ID_SEARCH_CUT = 'The search stopped at its time limit: not every table was searched.';

    async function showSysIdResults(sysId) {
        const id = String(sysId ?? '').trim().toLowerCase();
        if (!SYS_ID_PATTERN.test(id)) {
            state.palette?.view?.showError('A sys_id has 32 hexadecimal characters.');
            return;
        }
        let incomplete = false;
        // Searched once; what is typed then only filters what was found.
        const found = loadOnce(async () => {
            // Quick search first (application files + common tables), then every base table.
            let result = await requestJson(('' + CONFIG.restBase + '/sysid/' + id));
            if (!result.matches?.length) {
                state.palette?.view && (state.palette.view.footer.textContent = 'Not in common tables. Searching every table...');
                result = await requestJson(('' + CONFIG.restBase + '/sysid/' + id + '?deep=true'));
            }
            incomplete = result.incomplete === true;
            if (incomplete) view.emptyMessage = 'Not found so far. ' + SYS_ID_SEARCH_CUT;
            return asList(result.matches).map((match) => ({
                cmd: match.table,
                title: match.display || '(no display value)',
                detail: match.tableLabel,
                tag: match.source,
                url: ('/' + match.table + '.do?sys_id=' + id)
            }));
        });
        const view = showListView({
            label: 'sys_id lookup',
            placeholder: 'Filter the records found for ' + id,
            initialText: '',
            getRows: async (text) => {
                const filter = text.trim().toLowerCase();
                return (await found.get()).filter((row) => (row.cmd + ' ' + row.title + ' ' + (row.detail ?? '')).toLowerCase().includes(filter));
            },
            footerFor: (row) => row.url + (incomplete ? '  (' + SYS_ID_SEARCH_CUT + ')' : ''),
            onRun: (row, _text, options) => {
                closePalette();
                navigateTo(row.url, options);
            }
        });
        view.emptyMessage = 'No record with this sys_id was found in the searched tables.';
    }

    /* ---------- Code search ---------- */

    function showCodeSearch(initialText) {
        const view = showListView({
            label: 'Code search',
            placeholder: 'Search scripts in every scope (min. 3 characters)',
            initialText,
            debounceMs: CONFIG.pickerSearchDelayMs,
            getRows: async (text) => {
                const term = text.trim();
                if (term.length < 3) return [];
                const params = new URLSearchParams({ term, search_all_scopes: 'true', limit: '50' });
                const groups = asList(await requestJson(('' + PLATFORM_API.codeSearch + '?' + params)));
                return groups.flatMap((group) => (group.hits ?? []).map((hit) => {
                    // Show the line that contains the term, not the first context line.
                    const lines = hit.matches?.[0]?.lineMatches ?? [];
                    const firstLine = lines.find((line) => String(line.context).toLowerCase().includes(term.toLowerCase())) ?? lines[0];
                    return {
                        cmd: hit.name,
                        title: group.tableLabel,
                        detail: firstLine ? ('' + hit.matches[0].field + ':' + firstLine.line + '  ' + String(firstLine.context).trim()) : '',
                        tag: hit.className,
                        url: ('/' + hit.className + '.do?sys_id=' + hit.sysId)
                    };
                })).slice(0, 100);
            },
            footerFor: (row) => row.url,
            onRun: (row, _text, options) => {
                closePalette();
                navigateTo(row.url, options);
            }
        });
        view.emptyMessage = 'Type at least 3 characters.';
    }

    /* ---------- Update set and application scope ---------- */

    const UPDATE_SET_PICKER_LABEL = 'Switch update set';
    const SCOPE_PICKER_LABEL = 'Switch application scope';
    const CONTEXT_STATUS_LABEL = 'Current update set and scope';

    function showUpdateSetPicker(initialText) {
        const sets = loadOnce(() => requestJson(PLATFORM_API.updateSet));
        const view = showListView({
            label: UPDATE_SET_PICKER_LABEL,
            placeholder: 'Filter update sets in progress',
            initialText,
            getRows: async (text) => {
                const result = await sets.get();
                const filter = text.trim().toLowerCase();
                return (result.updateSet ?? [])
                    .filter((set) => !filter || set.name.toLowerCase().includes(filter))
                    .map((set) => ({ cmd: set.sysId === result.current?.sysId ? 'current' : '', title: set.name, detail: set.description ?? '', sysId: set.sysId, name: set.name, recordUrl: '/sys_update_set.do?sys_id=' + encodeURIComponent(set.sysId) }));
            },
            footerFor: (row) => ('Switch to "' + row.name + '"  (Ctrl or Cmd + Enter: open it in a new tab)'),
            onRun: (row) => {
                requestJson(PLATFORM_API.updateSet, { method: 'PUT', body: { name: row.name, sysId: row.sysId } })
                    .then(() => {
                        closePalette();
                        notifyContextChanged();
                        showToast(('Update set: ' + row.name + '.' + headerReloadNote()));
                    })
                    .catch((error) => state.palette?.view?.showError(('Could not switch: ' + error.message)));
            }
        });
        view.reload = () => { sets.clear(); view.refresh(); };
    }

    function showScopePicker(initialText) {
        const applications = loadOnce(() => requestJson(PLATFORM_API.application));
        const view = showListView({
            label: SCOPE_PICKER_LABEL,
            placeholder: 'Filter applications',
            initialText,
            getRows: async (text) => {
                const result = await applications.get();
                const filter = text.trim().toLowerCase();
                return (result.list ?? [])
                    .filter((app) => !filter || ('' + app.name + ' ' + app.scopeName).toLowerCase().includes(filter))
                    .slice(0, 60)
                    .map((app) => ({ cmd: app.sysId === result.current ? 'current' : '', title: app.name, detail: app.scopeName, sysId: app.sysId, name: app.name }));
            },
            footerFor: (row) => ('Switch to "' + row.name + '" (' + row.detail + ')'),
            onRun: (row) => {
                requestJson(PLATFORM_API.application, { method: 'PUT', body: { app_id: row.sysId } })
                    .then(() => {
                        closePalette();
                        notifyContextChanged();
                        showToast(('Application scope: ' + row.name + '.' + headerReloadNote()));
                    })
                    .catch((error) => state.palette?.view?.showError(('Could not switch: ' + error.message)));
            }
        });
        view.reload = () => { applications.clear(); view.refresh(); };
    }

    async function showStatusView() {
        const dialog = replaceDialogContent(CONTEXT_STATUS_LABEL);
        const table = createElement('table', { class: 'sn-tn-table' });
        const body = createElement('div', { class: 'sn-tn-body' });
        body.append(table);
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Current update set and scope'), body);
        const addRow = (label, value) => {
            const row = createElement('tr');
            row.append(createElement('th', {}, label), createElement('td', {}, value));
            table.append(row);
        };
        // The buttons first: while the answer is on its way, another view can take the dialog.
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const switchSet = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Switch update set');
        const switchScope = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Switch scope');
        const close = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Close');
        bar.append(switchSet, switchScope, close);
        dialog.append(bar);
        switchSet.addEventListener('click', () => showUpdateSetPicker(''));
        switchScope.addEventListener('click', () => showScopePicker(''));
        close.addEventListener('click', closePalette);
        close.focus();
        try {
            const { application, updateSet } = await loadHeaderContext();
            addRow('Update set', updateSet.name);
            addRow('Application', application.name);
            addRow('Scope', application.scope);
            addRow('Palette version', CONFIG.version);
        } catch (error) {
            addRow('Error', error.message);
        }
    }

    /* ---------- Impersonation (power role) ---------- */

    function hasPowerAccess() {
        return currentUserHasRole(CONFIG.powerRole) || state.server.hasPowerRole;
    }

    /*
     * Who started an impersonation here, and as whom. One key for the browser, not one per user:
     * the user is another one as soon as the page reloads and would never find the entry.
     */
    function saveImpersonation(entry) {
        try {
            if (entry) window.localStorage.setItem(CONFIG.storage.impersonator, JSON.stringify(entry));
            else window.localStorage.removeItem(CONFIG.storage.impersonator);
        } catch { /* storage blocked: the user menu in the header still ends it */ }
    }

    /** @returns {{ original: string, target: string }|null} null unless this user is the one acted as. */
    function impersonationNow() {
        if (state.server.impersonating !== true) return null;
        try {
            const entry = JSON.parse(window.localStorage.getItem(CONFIG.storage.impersonator) ?? 'null');
            const valid = [entry?.original, entry?.originalName, entry?.target].every((value) => typeof value === 'string' && value);
            return valid && entry.target === currentUserSysId() && entry.original !== entry.target ? entry : null;
        } catch {
            return null;
        }
    }

    /** Asks, writes the audit entry (while still this user), then impersonates. */
    function confirmImpersonation(row) {
        showConfirmation({
            title: 'Impersonate user',
            message: ('You will act as ' + row.title + ' (' + row.cmd + ') until you end impersonation. Actions are recorded as this user and in the impersonation log.'),
            confirmLabel: ('Impersonate ' + row.cmd),
            onConfirm: async () => {
                try {
                    if (!(await audited('impersonate.start', { table: 'sys_user', id: row.sysId, label: row.cmd }))) {
                        closePalette();
                        return;
                    }
                    // From one impersonated user to the next: the way back stays the first account.
                    const started = impersonationNow();
                    // An impersonation started elsewhere: this user is not the account to go back to, and which one is is not known.
                    const known = started || state.server.impersonating === false;
                    const original = started?.original ?? currentUserSysId();
                    const originalName = started?.originalName ?? window.g_user?.userName ?? '';
                    await requestJson(PLATFORM_API.impersonate(row.sysId), { method: 'POST', body: {} });
                    saveImpersonation(known ? { original, originalName, target: row.sysId } : null);
                    (window.top ?? window).location.reload();
                } catch (error) {
                    showToast(('Impersonation failed: ' + error.message));
                    closePalette();
                }
            }
        });
    }

    function showImpersonationPicker(initialText) {
        showListView({
            label: 'Impersonate a user',
            placeholder: 'Search active users by name, user ID or email',
            initialText,
            debounceMs: CONFIG.pickerSearchDelayMs,
            getRows: async (text) => {
                const term = sanitizeArgument(text);
                if (term.length < 2) return [];
                const users = await queryTable('sys_user', ('active=true^nameLIKE' + term + '^ORuser_nameLIKE' + term + '^ORemailLIKE' + term + '^ORDERBYname'), 'sys_id,name,user_name,email', 15);
                return users.map((user) => ({ cmd: user.user_name, title: user.name, detail: user.email, sysId: user.sys_id }));
            },
            footerFor: (row) => ('Impersonate ' + row.title + ' (' + row.cmd + ')'),
            onRun: confirmImpersonation
        }).emptyMessage = 'Type at least 2 characters.';
    }

    async function endImpersonation() {
        const view = state.palette?.view;
        // Asked now: it may have ended in another tab since this page loaded. Without an answer nothing is sent.
        await loadServerConfig();
        rebuildCommandIndex();
        if (state.palette?.view !== view) return; // closed meanwhile
        const impersonation = impersonationNow();
        if (!impersonation) {
            view?.showError((state.server.impersonating === null ? 'The server did not say whether you are impersonating.' : 'No impersonation started from the palette.') + ' Use the user menu in the header.');
            return;
        }
        showConfirmation({
            title: 'End impersonation',
            message: 'Return to the account ' + impersonation.originalName + '? The page will reload.',
            confirmLabel: 'End impersonation',
            danger: false,
            onConfirm: async () => {
                try {
                    // Logged while still this user, whose missing role may refuse it: going back must work anyway.
                    await requestJson(CONFIG.restBase + '/audit', { method: 'POST', body: { action: 'impersonate.end', table: 'sys_user', id: impersonation.target } })
                        .catch((error) => log.warn('Not written to the audit log: impersonate.end', error));
                    await requestJson(PLATFORM_API.impersonate(impersonation.original), { method: 'POST', body: {} });
                    saveImpersonation(null);
                    (window.top ?? window).location.reload();
                } catch (error) {
                    showToast(('Could not end impersonation: ' + error.message + '. Use the user menu in the header.'));
                    closePalette();
                }
            }
        });
    }

    /* ---------- Background script runner (power role) ---------- */

    function showScriptRunner() {
        if (state.server.loaded && !state.server.scriptRunnerEnabled) {
            state.palette?.view?.showError(('The script runner is turned off (system property ' + APP_SCOPE + '.script_runner.enabled).'));
            return;
        }
        const dialog = replaceDialogContent('Background script');
        const recentScripts = readStorage(CONFIG.storage.scripts, []);
        const editor = createElement('textarea', { class: 'sn-tn-editor', spellcheck: 'false', 'aria-label': 'Server script' });
        editor.value = recentScripts[0]?.script ?? "gs.info('Hello from Instance Administrator Utilities');";
        const scopeInput = createElement('input', { class: 'sn-tn-field', type: 'text', value: recentScripts[0]?.scope ?? 'global', 'aria-label': 'Scope', size: '18' });
        const historySelect = createElement('select', { class: 'sn-tn-field', 'aria-label': 'Recent scripts' });
        historySelect.append(createElement('option', { value: '' }, recentScripts.length ? 'Recent scripts...' : 'No recent scripts'));
        recentScripts.forEach((item, index) => historySelect.append(createElement('option', { value: String(index) }, item.scope + ': ' + shortText(item.script.split('\n')[0], 50, ''))));
        const runButton = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Review and run');
        const cancelButton = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Cancel');
        const bar = createElement('div', { class: 'sn-tn-bar' });
        bar.append(createElement('span', { class: 'sn-tn-muted' }, 'Scope'), scopeInput, historySelect, runButton, cancelButton);
        dialog.append(
            createElement('div', { class: 'sn-tn-head' }, 'Background script'),
            createElement('p', { class: 'sn-tn-warning' }, 'Runs on the server with your full rights, like Scripts - Background. Every run is written to the system log.'),
            editor, bar
        );
        editor.focus();

        historySelect.addEventListener('change', () => {
            const item = recentScripts[Number(historySelect.value)];
            if (!item) return;
            editor.value = item.script;
            scopeInput.value = item.scope;
        });
        cancelButton.addEventListener('click', closePalette);
        runButton.addEventListener('click', () => {
            const script = editor.value.trim();
            const scope = scopeInput.value.trim() || 'global';
            if (!script) return;
            const preview = createElement('pre', { class: 'sn-tn-editor', style: 'height:auto;max-height:30vh;overflow:auto;margin:0' });
            preview.textContent = script; // never masked: this is what will run
            showConfirmation({
                title: 'Run background script',
                message: ('Run this script now in scope "' + scope + '"? It executes immediately on the server and cannot be undone by the palette.'),
                confirmLabel: 'Run script',
                details: preview,
                onConfirm: () => runBackgroundScript(script, scope)
            });
        });
    }

    /**
     * Writes the run to the system log through the app API, then posts the script to Scripts - Background in a new tab.
     * @param {string} script
     * @param {string} scope
     */
    async function runBackgroundScript(script, scope) {
        try {
            const result = await requestJson((CONFIG.restBase + '/script_runs'), { method: 'POST', body: { script, scope } });
            const history = [{ script, scope }, ...readStorage(CONFIG.storage.scripts, []).filter((item) => item.script !== script)].slice(0, CONFIG.maxStoredScripts);
            writeStorage(CONFIG.storage.scripts, history);

            const form = createElement('form', { method: 'POST', action: '/sys.scripts.do', target: '_blank' });
            const fields = { script, sys_scope: result.scopeSysId, runscript: 'Run script', record_for_rollback: 'on', quota_managed_transaction: 'on', sysparm_ck: sessionToken() };
            for (const [name, value] of Object.entries(fields)) {
                const field = createElement('input', { type: 'hidden', name });
                field.value = value;
                form.append(field);
            }
            document.body.append(form);
            form.submit();
            form.remove();
            closePalette();
            showToast('Script sent to Scripts - Background in a new tab.');
        } catch (error) {
            closePalette();
            showToast(('Script not run: ' + error.message));
        }
    }

    /* ====================================================================== *
     * 13. Custom command editor and settings
     * ====================================================================== */

    const EXAMPLE_CUSTOM_COMMANDS = Object.freeze([
        { cmd: 'mytasks', title: 'My open tasks', table: 'task', query: ('active=true^assigned_to=' + QUERY.CURRENT_USER) },
        { cmd: 'usr', title: 'Find user', url: '/sys_user_list.do?sysparm_query=nameLIKE{arg}' }
    ]);

    function showCustomCommandEditor() {
        const dialog = replaceDialogContent('Custom commands');
        const editor = createElement('textarea', { class: 'sn-tn-editor', spellcheck: 'false', 'aria-label': 'Custom commands JSON' });
        editor.value = JSON.stringify(state.customCommands.length ? state.customCommands.map(toEditableJson) : EXAMPLE_CUSTOM_COMMANDS, null, 2);
        const message = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, ('Saved in preference ' + CONFIG.customCommandsPreference + ' (max ' + CONFIG.maxPreferenceLength + ' characters).'));
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const saveButton = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Save');
        const cancelButton = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Cancel');
        bar.append(saveButton, cancelButton);
        dialog.append(editor, message, bar);
        editor.focus();

        const showError = (text) => {
            message.className = 'sn-tn-foot err';
            message.textContent = shownText(text);
        };
        cancelButton.addEventListener('click', closePalette);
        saveButton.addEventListener('click', async () => {
            let parsed;
            try {
                parsed = JSON.parse(editor.value);
            } catch (error) {
                showError(('Invalid JSON: ' + error.message));
                return;
            }
            const { valid, errors } = validateCustomCommands(parsed);
            if (errors.length) {
                showError(errors.join(' | '));
                return;
            }
            const serialized = JSON.stringify(valid.map(toEditableJson));
            if (serialized.length > CONFIG.maxPreferenceLength) {
                showError(('Too long (' + serialized.length + '/' + CONFIG.maxPreferenceLength + ').'));
                return;
            }
            saveButton.disabled = true;
            const saved = await writePreference(CONFIG.customCommandsPreference, serialized);
            saveButton.disabled = false;
            if (!saved) {
                showError('Could not save the preference.');
                return;
            }
            state.customCommands = valid.map((command) => ({ ...command, source: 'custom' }));
            rebuildCommandIndex();
            closePalette();
            showToast(('Saved ' + valid.length + ' custom command' + (valid.length === 1 ? '' : 's') + '.'));
        });
    }

    function confirmDeleteCustomCommands() {
        if (!state.customCommands.length) {
            closePalette();
            showToast('You have no custom commands to delete.');
            return;
        }
        const count = state.customCommands.length;
        showConfirmation({
            title: 'Delete custom commands',
            message: ((count === 1 ? 'Delete your custom command?' : ('Delete all ' + count + ' of your custom commands?')) + ' Copy them from :custom first if you want to keep them.'),
            confirmLabel: 'Delete all',
            onConfirm: async () => {
                const saved = await writePreference(CONFIG.customCommandsPreference, '');
                if (saved) {
                    state.customCommands = [];
                    rebuildCommandIndex();
                }
                closePalette();
                showToast(saved ? 'Custom commands deleted.' : 'Could not delete the custom commands.');
            }
        });
    }

    /**
     * The master switch first: off gives the standard ServiceNow experience (no palette, no
     * names, the globe button back), and this settings screen still opens. With it on, the
     * palette is always available, in the Classic UI and in Workspaces, and the rest is optional.
     */
    const SETTINGS_SWITCHES = Object.freeze([
        { key: 'app', label: 'Instance Administrator Utilities', description: 'The palette and everything below. Off: the standard ServiceNow experience; these settings still open with Ctrl + ; or Option/Alt + Shift + K' },
        { key: 'classic', label: 'Technical names in the Classic UI', description: 'Field names on forms, values on choices, column names and table links on lists' },
        { key: 'workspaceFields', label: 'Technical names in Workspaces', description: 'Field names and choice values on Workspace forms, column names on Workspace lists, input names and data pill paths in Flow Designer, element ids in UI Builder' },
        { key: 'headerContext', label: 'Scope and update set in the header', description: 'The current scope and update set right of the search field, in place of the globe button' },
        { key: 'portal', label: 'Technical names in portals', description: 'Variable and field names and choice values on Service Portal and Employee Center forms and catalog items' },
        { key: 'portalWidgets', label: 'Widget links in portals', description: 'A small link to the widget editor at the corner of the portal widget under the pointer. It floats over the page and never moves it; off by default' },
        { key: 'portalItemLinks', label: 'Catalog item links in portals', description: 'A link next to the title of a catalog item, record producer or order guide, and on the catalog item under the pointer in lists, that opens its record in the backend to edit it; off by default' },
        { key: 'uiActionLinks', label: 'Links to UI actions', description: 'A small pencil pill next to the buttons and related links of classic forms and lists and the action buttons of Workspace forms: click to open the action, Shift + click to debug its script' },
        { key: 'instanceLabel', label: 'Instance label', description: 'The badge at the top of the page and the label in front of the tab title, with the text and color you set below. Your own setting: other users set theirs' },
        { key: 'privacy', label: 'Privacy mode', description: 'Email addresses are hidden (a***@example.com) in everything the palette and its messages show, for screenshots and demos. Copied values are not changed' },
        { key: 'editWarning', label: 'Edit warning', description: 'On classic forms of configuration records: a message when the record also has a change in another open update set, or one by somebody else; off by default' },
        { key: 'allCommands', label: 'Commands for every page', description: 'Off: the palette lists the commands that work on this page (form, list or record commands only where there is one). On: every command' }
    ]);

    /** A feature that also needs the master switch. */
    const featureOn = (key) => state.enabled.app && state.enabled[key];

    /**
     * Saves one switch, applies it in this window right away and, through the cached
     * switches, in the other windows of this browser (the shell's top window included).
     * @returns {Promise<boolean>} true when saved.
     */
    async function setSwitch(key, wanted) {
        const saved = await writePreference(SWITCH_PREFERENCES[key], String(wanted));
        if (!saved) return false;
        state.enabled[key] = wanted;
        rememberSwitches();
        syncFeatures();
        applyInstanceLabel();
        return true;
    }

    /** Palette commands "tn.ws" and "header". */
    async function toggleSwitch(key) {
        closePalette();
        const { label } = SETTINGS_SWITCHES.find((item) => item.key === key);
        const wanted = !state.enabled[key];
        const saved = await setSwitch(key, wanted);
        showToast(saved ? ('' + label + ': ' + (wanted ? 'on' : 'off') + '.') : ('Could not save the preference for ' + label + '.'));
    }

    /**
     * The settings in groups, shown as tabs like ServiceNow's own Preferences: the groups on the
     * left, one group at a time on the right. The dialog has a fixed height and only the group
     * scrolls, so it never runs past the window. On narrow windows the tabs sit on top.
     */
    const SETTINGS_GROUPS = Object.freeze([
        { id: 'general', label: 'General', items: ['app', 'allCommands', 'editWarning', 'privacy', 'choice:theme', 'choice:shortcut'] },
        { id: 'names', label: 'Technical names', items: ['classic', 'workspaceFields', 'portal', 'uiActionLinks', 'portalWidgets', 'portalItemLinks'] },
        { id: 'header', label: 'Header and label', items: ['headerContext', 'instanceLabel', 'labelText', 'choice:labelColor'] }
    ]);

    /** A settings switch: saved as the user's preference when it changes. */
    function settingsSwitchRow(key, dialog, say) {
        const { label, description } = SETTINGS_SWITCHES.find((item) => item.key === key);
        const row = createElement('label', { class: 'sn-tn-switch' });
        const checkbox = createElement('input', { type: 'checkbox', role: 'switch', 'data-sn-tn-switch': key });
        const text = createElement('span', {}, label);
        text.append(createElement('small', {}, description));
        checkbox.checked = state.enabled[key];
        if (key !== 'app') row.setAttribute('data-sn-tn-dependent', '');
        row.append(checkbox, text);
        checkbox.addEventListener('change', async () => {
            const wanted = checkbox.checked;
            if (await setSwitch(key, wanted)) {
                markDependents(dialog);
                say('' + label + ' ' + (wanted ? 'on' : 'off') + '.');
            } else {
                checkbox.checked = !wanted;
                say('Could not save the preference for ' + label + '.', true);
            }
        });
        return row;
    }

    /** A settings choice (theme, keys, label color); the palette keys can also be recorded. */
    function settingsChoiceRow(key, message, say) {
        const { name, label, description, options } = CHOICE_PREFERENCES[key];
        const row = createElement('label', { class: 'sn-tn-switch sn-tn-choice', 'data-sn-tn-dependent': '' });
        const text = createElement('span', {}, label);
        text.append(createElement('small', {}, description));
        const select = createElement('select', { class: 'sn-tn-field', 'data-sn-tn-choice': key });
        for (const [value, optionLabel] of options) {
            const option = createElement('option', { value }, optionLabel);
            option.selected = value === state.choices[key];
            select.append(option);
        }
        if (key === 'shortcut') {
            if (isRecordedShortcut(state.choices.shortcut)) setRecordedOption(select, state.choices.shortcut);
            const controls = createElement('span', { class: 'sn-tn-controls' });
            const recordButton = createElement('button', { class: 'sn-tn-btn', type: 'button', 'data-sn-tn-record': '' }, 'Record keys');
            recordButton.addEventListener('click', (event) => {
                event.preventDefault();
                recordShortcut(recordButton, select, message);
            });
            controls.append(select, recordButton);
            row.append(text, controls);
        } else {
            row.append(text, select);
        }
        select.addEventListener('change', async () => {
            const previous = state.choices[key];
            const wanted = select.value;
            if (await writePreference(name, wanted)) {
                state.choices[key] = wanted;
                rememberSwitches();
                applyThemeChoice();
                applyInstanceLabel();
                say('' + label + ': ' + select.selectedOptions[0].textContent + '.');
            } else {
                select.value = previous;
                say('Could not save the preference for ' + label + '.', true);
            }
        });
        return row;
    }

    /**
     * The settings groups as vertical tabs (arrow keys, Home and End move between them).
     * @param {(item: string) => HTMLElement} buildItem the row of one setting
     */
    function settingsTabs(buildItem) {
        const layout = createElement('div', { class: 'sn-tn-settings' });
        const tabList = createElement('div', { class: 'sn-tn-tabs', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Settings groups' });
        const panels = createElement('div', { class: 'sn-tn-panels' });
        const tabs = [];
        const selected = SETTINGS_GROUPS.some((group) => group.id === state.settingsTab) ? state.settingsTab : SETTINGS_GROUPS[0].id;

        const select = (id, { focus = false } = {}) => {
            state.settingsTab = id;
            for (const tab of tabs) {
                const on = tab.getAttribute('data-sn-tn-tab') === id;
                tab.setAttribute('aria-selected', String(on));
                tab.tabIndex = on ? 0 : -1;
                if (on && focus) tab.focus();
            }
            for (const panel of panels.children) panel.hidden = panel.getAttribute('data-sn-tn-panel') !== id;
            panels.scrollTop = 0;
        };

        for (const group of SETTINGS_GROUPS) {
            const tab = createElement('button', {
                class: 'sn-tn-tab', type: 'button', role: 'tab', id: 'sn-tn-tab-' + group.id,
                'aria-controls': 'sn-tn-panel-' + group.id, 'data-sn-tn-tab': group.id
            }, group.label);
            tab.addEventListener('click', () => select(group.id));
            tabs.push(tab);
            tabList.append(tab);
            const panel = createElement('div', {
                class: 'sn-tn-panel', role: 'tabpanel', id: 'sn-tn-panel-' + group.id,
                'aria-labelledby': 'sn-tn-tab-' + group.id, 'data-sn-tn-panel': group.id
            });
            panel.append(createElement('div', { class: 'sn-tn-panel-title' }, group.label));
            for (const item of group.items) panel.append(buildItem(item));
            panels.append(panel);
        }
        // Arrow keys move between the groups, as in any tab list.
        tabList.addEventListener('keydown', (event) => {
            const index = tabs.indexOf(event.target);
            if (index < 0) return;
            const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
            const target = step ? tabs[(index + step + tabs.length) % tabs.length]
                : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] : null;
            if (!target) return;
            event.preventDefault();
            event.stopPropagation();
            select(target.getAttribute('data-sn-tn-tab'), { focus: true });
        });
        layout.append(tabList, panels);
        return { layout, select, tabs, selected };
    }

    /** The settings dialog: switches and choices in groups, and copy or paste of the settings. */
    function showSettingsView() {
        const dialog = replaceDialogContent('Instance Administrator Utilities settings');
        dialog.classList.add('sn-tn-settings-dialog');
        const message = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, 'Changes are saved and applied right away.');
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Instance Administrator Utilities settings'));

        const say = (text, error = false) => {
            message.className = 'sn-tn-foot' + (error ? ' err' : '');
            message.textContent = text;
        };

        const buildItem = (item) => {
            if (item === 'labelText') return labelTextRow(message);
            if (item.startsWith('choice:')) return settingsChoiceRow(item.slice(7), message, say);
            return settingsSwitchRow(item, dialog, say);
        };

        const { layout, select, tabs, selected } = settingsTabs(buildItem);

        const bar = createElement('div', { class: 'sn-tn-bar' });
        const closeButton = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Close');
        const copyButton = createElement('button', { class: 'sn-tn-btn', type: 'button', 'data-sn-tn-export': '' }, 'Copy my settings');
        copyButton.title = 'Your own settings: switches, colors, instance label and its color, shortcuts, custom commands and :keys. Not system properties';
        const pasteButton = createElement('button', { class: 'sn-tn-btn', type: 'button', 'data-sn-tn-import': '' }, 'Paste settings');
        bar.append(closeButton, copyButton, pasteButton);
        dialog.append(layout, message, bar);
        closeButton.addEventListener('click', closePalette);
        copyButton.addEventListener('click', () => copySettings());
        pasteButton.addEventListener('click', () => showSettingsImport());
        select(selected);
        markDependents(dialog);
        tabs.find((tab) => tab.tabIndex === 0)?.focus();
    }

    /**
     * The settings row for this user's instance label text, saved when the field loses focus or
     * on Enter. Empty: no label.
     */
    function labelTextRow(message) {
        const row = createElement('label', { class: 'sn-tn-switch sn-tn-choice', 'data-sn-tn-dependent': '' });
        const text = createElement('span', {}, 'Instance label text');
        text.append(createElement('small', {}, 'For example PROD, TEST or DEV (at most 40 characters). Empty: no label. Pasting settings from another instance replaces it'));
        const input = createElement('input', { class: 'sn-tn-field', type: 'text', maxlength: '40', placeholder: 'No label', spellcheck: 'false', autocomplete: 'off', 'data-sn-tn-label-text': '' });
        input.value = state.choices.labelText;
        const save = async () => {
            const wanted = cleanLabelText(input.value);
            input.value = wanted;
            if (wanted === state.choices.labelText) return;
            if (await writePreference(CONFIG.instanceLabelTextPreference, wanted)) {
                state.choices.labelText = wanted;
                rememberSwitches();
                applyInstanceLabel();
                message.className = 'sn-tn-foot';
                message.textContent = wanted ? 'Instance label: ' + wanted + '.' : 'Instance label removed.';
            } else {
                input.value = state.choices.labelText;
                message.className = 'sn-tn-foot err';
                message.textContent = 'Could not save the preference for Instance label text.';
            }
        };
        input.addEventListener('change', save);
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); save(); }
        });
        row.append(text, input);
        return row;
    }

    /** Shows recorded keys as the selected option of the shortcut drop-down. */
    function setRecordedOption(select, value) {
        let option = select.querySelector('option[data-sn-tn-recorded]');
        if (!option) {
            option = createElement('option', { 'data-sn-tn-recorded': '' });
            select.append(option);
        }
        option.value = value;
        option.textContent = 'Your keys: ' + describeShortcut(value);
        select.value = value;
    }

    /**
     * "Record keys": the next key press with Ctrl, Cmd or Option/Alt becomes the palette
     * shortcut. Escape, or a click elsewhere, cancels.
     */
    function recordShortcut(button, select, message) {
        if (state.recordingShortcut) return;
        state.recordingShortcut = true;
        const idleLabel = button.textContent;
        button.textContent = 'Press the keys...';
        button.classList.add('recording');
        message.className = 'sn-tn-foot';
        message.textContent = 'Press the keys for the palette, with Ctrl, Cmd or Option/Alt. Escape cancels.';
        const stop = () => {
            state.recordingShortcut = false;
            button.textContent = idleLabel;
            button.classList.remove('recording');
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('pointerdown', onPointer, true);
            cancelRecording = null;
        };
        cancelRecording = stop;
        const onPointer = (event) => {
            if (event.target !== button) {
                stop();
                message.textContent = 'Recording canceled.';
            }
        };
        const onKey = async (event) => {
            if (MODIFIER_CODE.test(event.code ?? '')) return; // wait for the key itself
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') {
                stop();
                message.textContent = 'Recording canceled.';
                return;
            }
            const value = shortcutFromEvent(event);
            const problem = value ? shortcutProblem(event, value) : 'Hold Ctrl, Cmd or Option/Alt with the key.';
            if (problem) {
                message.className = 'sn-tn-foot err';
                message.textContent = problem;
                return;
            }
            stop();
            const previous = state.choices.shortcut;
            if (await writePreference(CHOICE_PREFERENCES.shortcut.name, value)) {
                state.choices.shortcut = value;
                rememberSwitches();
                setRecordedOption(select, value);
                message.className = 'sn-tn-foot';
                message.textContent = 'Palette shortcut: ' + describeShortcut(value) + '.';
            } else {
                select.value = previous;
                message.className = 'sn-tn-foot err';
                message.textContent = 'Could not save the preference for Palette shortcut.';
            }
        };
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('pointerdown', onPointer, true);
    }

    /* ---------- Keyboard shortcuts for commands (:keys) ----------
     * Recorded keys (as for the palette shortcut) run a command line such as "inc.my" or
     * "list.copy md" directly. Saved as JSON in the preference iau.command_shortcuts.
     */
    function loadCommandShortcuts(raw) {
        state.commandShortcuts = new Map();
        if (!raw) return;
        try {
            const parsed = JSON.parse(raw);
            for (const [keys, line] of Object.entries(parsed ?? {})) {
                if (isRecordedShortcut(keys) && typeof line === 'string' && line.trim()) state.commandShortcuts.set(keys, line.trim().slice(0, 200));
            }
        } catch {
            log.warn('Invalid JSON in preference ' + CONFIG.commandShortcutsPreference);
        }
    }

    /** Why pasted command shortcuts cannot be saved, or '' when they can. Empty text clears them. */
    function commandShortcutsProblem(value) {
        if (!value) return '';
        if (value.length > CONFIG.maxPreferenceLength) return 'too long (' + value.length + '/' + CONFIG.maxPreferenceLength + ').';
        let parsed;
        try { parsed = JSON.parse(value); } catch { return 'not valid JSON.'; }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'must map keys to command lines.';
        const entries = Object.entries(parsed);
        if (entries.length > CONFIG.maxCommandShortcuts) return 'at most ' + CONFIG.maxCommandShortcuts + ' shortcuts.';
        for (const [keys, line] of entries) {
            if (!isRecordedShortcut(keys)) return 'unknown keys "' + keys + '".';
            if (typeof line !== 'string' || !line.trim() || line.length > 200) return 'the command line for ' + keys + ' must be text of 1 to 200 characters.';
        }
        return '';
    }

    const saveCommandShortcuts = () => writePreference(CONFIG.commandShortcutsPreference, JSON.stringify(Object.fromEntries(state.commandShortcuts)));

    /** The command a line starts with: a built-in, team or custom command, or a palette action. */
    const commandForLine = (line) => {
        const { commandName } = parseInput(line);
        return state.commandsByName.get(commandName) ?? PALETTE_ACTIONS.find((action) => action.cmd === commandName) ?? null;
    };

    /** Runs a command line from a shortcut: the palette opens with it, so any problem shows there. */
    function runCommandLine(line) {
        const entry = commandForLine(line);
        if (!entry) {
            showToast('The shortcut runs "' + line + '", which is not a command here.');
            return;
        }
        if (isPaletteOpen()) closePalette();
        openPalette(line);
        const context = state.palette.context;
        if (!entry.run && !commandFitsPage(entry, context)) {
            state.palette.view.showError(unavailableMessage(entry));
            return;
        }
        runEntry(entry, parseInput(line).args, { inNewTab: true });
    }

    function showCommandShortcuts() {
        const dialog = replaceDialogContent('Keyboard shortcuts for commands');
        const table = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-command-keys': '1' });
        const body = createElement('div', { class: 'sn-tn-body' });
        const form = createElement('div', { class: 'sn-tn-form' });
        const lineInput = createElement('input', { class: 'sn-tn-field', type: 'text', placeholder: 'Command, e.g. inc.my or list.copy md', 'aria-label': 'Command to run', spellcheck: 'false', 'data-sn-tn-keys-command': '1' });
        const recordButton = createElement('button', { class: 'sn-tn-btn primary', type: 'button', 'data-sn-tn-keys-record': '1' }, 'Record keys');
        form.append(lineInput, recordButton);
        const message = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, 'Up to ' + CONFIG.maxCommandShortcuts + ' shortcuts. Hold Ctrl, Cmd or Option/Alt with a key.');
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const close = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Close');
        bar.append(close);
        body.append(table);
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Keyboard shortcuts for commands'), form, body, message, bar);
        const say = (text, error = false) => { message.className = 'sn-tn-foot' + (error ? ' err' : ''); message.textContent = shownText(text); };

        const render = () => {
            table.replaceChildren();
            if (!state.commandShortcuts.size) {
                table.append(createElement('tr', {}, ''));
                table.firstChild.append(createElement('td', {}, 'No shortcuts yet. Type a command above and record its keys.'));
                return;
            }
            for (const [keys, line] of state.commandShortcuts) {
                const row = createElement('tr', { 'data-sn-tn-keys': keys });
                const remove = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Remove');
                remove.addEventListener('click', async () => {
                    const before = new Map(state.commandShortcuts);
                    state.commandShortcuts.delete(keys);
                    const saved = await saveCommandShortcuts();
                    if (!saved) state.commandShortcuts = before;
                    say(saved ? 'Removed ' + describeShortcut(keys) + '.' : 'Could not save the preference.', !saved);
                    render();
                });
                const cell = createElement('td');
                cell.append(remove);
                row.append(createElement('th', {}, describeShortcut(keys)), createElement('td', {}, line), cell);
                table.append(row);
            }
        };
        render();

        recordButton.addEventListener('click', () => {
            const line = lineInput.value.trim();
            if (!commandForLine(line)) { say(line ? '"' + parseInput(line).commandName + '" is not a command.' : 'Type the command first.', true); return; }
            if (state.commandShortcuts.size >= CONFIG.maxCommandShortcuts) { say('Remove a shortcut first (' + CONFIG.maxCommandShortcuts + ' at most).', true); return; }
            recordShortcutKeys(line, { recordButton, lineInput, say, render });
        });
        close.addEventListener('click', closePalette);
        lineInput.focus();
    }

    /**
     * Waits for the next key combination and saves it as the shortcut of the command line.
     * @param {string} line the command it runs
     * @param {{ recordButton: HTMLElement, lineInput: HTMLInputElement, say: Function, render: Function }} ui
     */
    function recordShortcutKeys(line, { recordButton, lineInput, say, render }) {
        if (state.recordingShortcut) return;
        state.recordingShortcut = true;
        recordButton.classList.add('recording');
        recordButton.textContent = 'Press the keys...';
        say('Press the keys now. Escape cancels.');
        const stop = () => {
            state.recordingShortcut = false;
            recordButton.classList.remove('recording');
            recordButton.textContent = 'Record keys';
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('pointerdown', onPointer, true);
            cancelRecording = null;
        };
        cancelRecording = stop;
        const onPointer = (event) => {
            if (event.target !== recordButton) { stop(); say('Recording canceled.'); }
        };
        const onKey = async (event) => {
            if (MODIFIER_CODE.test(event.code)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') { stop(); say('Recording canceled.'); return; }
            const value = shortcutFromEvent(event);
            const problem = !value ? 'Hold Ctrl, Cmd or Option/Alt with the key.'
                : shortcutProblem(event, value) || (matchShortcut(event) === 'palette' ? describeShortcut(value) + ' opens the palette. Try other keys.' : '');
            if (problem) { say(problem, true); return; }
            stop();
            const before = state.commandShortcuts.get(value);
            state.commandShortcuts.set(value, line);
            render(); // listed right away; taken back below if it cannot be saved
            say('Saving ' + describeShortcut(value) + '...');
            if (await saveCommandShortcuts()) {
                say(describeShortcut(value) + ' runs ' + line + (before ? ' (it ran ' + before + ').' : '.'));
                lineInput.value = '';
            } else {
                if (before) {
                    state.commandShortcuts.set(value, before);
                } else {
                    state.commandShortcuts.delete(value);
                }
                say('Could not save the preference.', true);
            }
            render();
        };
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('pointerdown', onPointer, true);
    }

    /* ---------- Copy settings to another instance ----------
     * :export copies the switches, choices and custom commands as JSON; :import on the other
     * instance checks every value before saving it as the user's own preferences.
     */
    const SETTINGS_FORMAT = 'instance-administrator-utilities/settings';

    /** @returns {string} The settings as JSON, preference names as keys. */
    function exportSettings() {
        const preferences = {};
        for (const [key, name] of Object.entries(SWITCH_PREFERENCES)) preferences[name] = String(state.enabled[key]);
        for (const [key, { name }] of Object.entries(CHOICE_PREFERENCES)) preferences[name] = state.choices[key];
        preferences[CONFIG.instanceLabelTextPreference] = state.choices.labelText;
        preferences[CONFIG.customCommandsPreference] = state.customCommands.length ? JSON.stringify(state.customCommands.map(toEditableJson)) : '';
        preferences[CONFIG.commandShortcutsPreference] = state.commandShortcuts.size ? JSON.stringify(Object.fromEntries(state.commandShortcuts)) : '';
        return JSON.stringify({ format: SETTINGS_FORMAT, version: 1, preferences }, null, 2);
    }

    /**
     * Checks pasted settings. Unknown preferences and values are errors, so nothing is saved
     * from a paste that is not what :export copied.
     * @returns {{ preferences: Record<string, string>, errors: string[] }}
     */
    function parseSettings(text) {
        let parsed;
        try {
            parsed = JSON.parse(text);
        } catch (error) {
            return { preferences: {}, errors: ['Not valid JSON: ' + error.message] };
        }
        if (parsed?.format !== SETTINGS_FORMAT || !parsed.preferences || typeof parsed.preferences !== 'object' || Array.isArray(parsed.preferences)) {
            return { preferences: {}, errors: ['These are not Instance Administrator Utilities settings. Copy them with :export or Copy my settings.'] };
        }
        const switchByName = new Map(Object.entries(SWITCH_PREFERENCES).map(([key, name]) => [name, key]));
        const choiceByName = new Map(Object.entries(CHOICE_PREFERENCES).map(([key, { name }]) => [name, key]));
        const preferences = {};
        const errors = [];
        for (const [name, value] of Object.entries(parsed.preferences)) {
            if (typeof value !== 'string') {
                errors.push(name + ': the value must be text.');
            } else if (switchByName.has(name)) {
                if (value === 'true' || value === 'false') {
                    preferences[name] = value;
                } else {
                    errors.push(name + ': must be true or false.');
                }
            } else if (choiceByName.has(name)) {
                if (choiceValue(choiceByName.get(name), value) === value) {
                    preferences[name] = value;
                } else {
                    errors.push(name + ': unknown value "' + value + '".');
                }
            } else if (name === CONFIG.customCommandsPreference) {
                if (value.length > CONFIG.maxPreferenceLength) {
                    errors.push(name + ': too long (' + value.length + '/' + CONFIG.maxPreferenceLength + ').');
                    continue;
                }
                let commands;
                try {
                    commands = value ? JSON.parse(value) : [];
                } catch {
                    errors.push(name + ': not valid JSON.');
                    continue;
                }
                const problems = validateCustomCommands(commands).errors;
                if (problems.length) {
                    errors.push(...problems.map((problem) => name + ': ' + problem));
                } else {
                    preferences[name] = value;
                }
            } else if (name === CONFIG.instanceLabelTextPreference) {
                if (cleanLabelText(value) === value) {
                    preferences[name] = value;
                } else {
                    errors.push(name + ': one line of at most 40 characters, without [ or ].');
                }
            } else if (name === CONFIG.commandShortcutsPreference) {
                const problem = commandShortcutsProblem(value);
                if (problem) {
                    errors.push(name + ': ' + problem);
                } else {
                    preferences[name] = value;
                }
            } else {
                errors.push('Unknown preference ' + name + '.');
            }
        }
        if (!errors.length && !Object.keys(preferences).length) errors.push('No settings found.');
        return { preferences, errors };
    }

    /**
     * Saves pasted settings as the user's preferences and applies them in this window and the
     * others of this browser.
     * @returns {Promise<{ saved: number, errors: string[] }>}
     */
    async function importSettings(text) {
        const { preferences, errors } = parseSettings(text);
        if (errors.length) return { saved: 0, errors };
        const failed = [];
        const stored = {}; // only what was saved applies: the rest would be gone on the next page
        for (const [name, value] of Object.entries(preferences)) {
            if (await writePreference(name, value)) {
                stored[name] = value;
            } else {
                failed.push('Could not save ' + name + '.');
            }
        }
        const switches = { ...state.enabled, ...state.choices };
        for (const [key, name] of Object.entries(SWITCH_PREFERENCES)) if (name in stored) switches[key] = switchValue(key, stored[name]);
        for (const [key, { name }] of Object.entries(CHOICE_PREFERENCES)) if (name in stored) switches[key] = stored[name];
        if (CONFIG.instanceLabelTextPreference in stored) switches.labelText = stored[CONFIG.instanceLabelTextPreference];
        applySwitches(switches);
        rememberSwitches();
        if (CONFIG.customCommandsPreference in stored) {
            loadCustomCommands(stored[CONFIG.customCommandsPreference]);
            rebuildCommandIndex();
        }
        if (CONFIG.commandShortcutsPreference in stored) loadCommandShortcuts(stored[CONFIG.commandShortcutsPreference]);
        return { saved: Object.keys(stored).length, errors: failed };
    }

    async function copySettings() {
        const copied = await copyText(exportSettings());
        closePalette();
        showToast(copied
            ? 'Your settings are copied. On the other instance, open the palette and run :import (or Paste settings in the settings).'
            : 'Could not copy the settings.');
    }

    function showSettingsImport() {
        const dialog = replaceDialogContent('Paste settings');
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Paste settings from another instance'));
        const editor = createElement('textarea', { class: 'sn-tn-editor', spellcheck: 'false', 'aria-label': 'Settings JSON', placeholder: 'Paste what :export or Copy settings copied on the other instance.' });
        const message = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, 'Your switches, choices and custom commands are replaced. Team commands are not changed.');
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const applyButton = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Apply');
        const cancelButton = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Cancel');
        bar.append(applyButton, cancelButton);
        dialog.append(editor, message, bar);
        editor.focus();
        cancelButton.addEventListener('click', closePalette);
        applyButton.addEventListener('click', async () => {
            applyButton.disabled = true;
            const { saved, errors } = await importSettings(editor.value);
            applyButton.disabled = false;
            if (errors.length) {
                message.className = 'sn-tn-foot err';
                message.textContent = shownText(errors.join(' | '));
                return;
            }
            closePalette();
            showToast('Applied ' + saved + ' setting' + (saved === 1 ? '' : 's') + '.');
        });
    }

    /** With the master switch off, the other settings are shown but cannot be changed. */
    function markDependents(dialog) {
        for (const row of dialog.querySelectorAll('[data-sn-tn-dependent]')) {
            row.classList.toggle('sn-tn-off', !state.enabled.app);
            const control = row.querySelector('input, select');
            if (control) control.disabled = !state.enabled.app;
        }
    }

    /* ====================================================================== *
     * 14. Technical names on forms and lists (Classic UI)
     *     Each decoration registers an undo function, so "tn" can remove it live.
     * ====================================================================== */

    const isDecorated = (node) => node.hasAttribute(CONFIG.decoratedMarker);
    const markDecorated = (node) => node.setAttribute(CONFIG.decoratedMarker, '1');

    /** Keeps how to undo what was done to a node. */
    const addUndo = (node, undo) => state.decorationUndo.push(Object.assign(undo, { node }));

    /** Records how to undo one decoration. */
    function registerUndo(node, undo) {
        addUndo(node, () => {
            undo();
            node.removeAttribute(CONFIG.decoratedMarker);
        });
    }

    /** Lists replace their rows on every refresh: lets go of the rows that are gone. */
    const UNDO_PRUNE_AT = 200;
    function pruneUndo() {
        if (state.decorationUndo.length > UNDO_PRUNE_AT) state.decorationUndo = state.decorationUndo.filter(({ node }) => node.isConnected);
    }

    /** The hidden " | " that keeps a label's text "Label | name" in front of its pill. */
    const createSeparator = () => createElement('span', { class: 'sn-tn-sep' }, CONFIG.separator);

    /** A technical name as a pill: the hidden separator, then the name. */
    function createNamePill(name) {
        const fragment = document.createDocumentFragment();
        fragment.append(createSeparator(), createElement('span', { class: 'sn-tn-pill', 'data-sn-tn-name': name }, name));
        return fragment;
    }

    function createTableLink(tableName) {
        const wrapper = createElement('span', { class: 'sn-tn-tablelink' });
        wrapper.append(createSeparator(), createElement('a', { class: 'sn-tn-link sn-tn-pill', target: '_blank', rel: 'noopener', title: 'Open the ' + tableName + ' list in a new tab', href: ('/' + encodeURIComponent(tableName) + '_list.do') }, (tableName + ' ↗')));
        return wrapper;
    }

    /**
     * The title of a list: inside the element with the id of the list + "_list". A list without
     * a title would shift the others, so the position is used only when there is one title each.
     */
    function listTitleOf(list, index, listCount) {
        const own = list.listID ? document.getElementById(list.listID + '_list')?.querySelector('.navbar-title.list_title') : null;
        if (own) return own;
        const titles = document.getElementsByClassName('navbar-title list_title');
        return titles.length === listCount ? titles[index] : null;
    }

    /** Column names and table links on every classic list. */
    function decorateLists() {
        if (typeof GlideLists2 === 'undefined') return;
        const lists = Object.values(GlideLists2).filter(Boolean);

        lists.forEach((list, index) => {
            const title = listTitleOf(list, index, lists.length);
            if (title && list.tableName && !isDecorated(title)) {
                markDecorated(title);
                const previousDisplay = title.style.display;
                title.style.display = 'inline';
                const link = createTableLink(list.tableName);
                title.after(link);
                registerUndo(title, () => {
                    link.remove();
                    title.style.display = previousDisplay;
                });
            }
            if (typeof list.getHeaderCell !== 'function') return;
            String(list.fields ?? '').split(',').filter(Boolean).forEach((fieldName) => {
                const headerCell = list.getHeaderCell(fieldName);
                const labelNode = headerCell?.firstChild?.firstChild;
                if (!headerCell || !labelNode || isDecorated(headerCell)) return;
                markDecorated(headerCell);
                const span = createElement('span', { class: 'sn-tn-colname' });
                span.append(createNamePill(fieldName));
                if (labelNode.nodeType === Node.ELEMENT_NODE) {
                    labelNode.append(span);
                } else {
                    labelNode.after(span);
                }
                registerUndo(headerCell, () => span.remove());
            });
        });
    }

    /** Stored values after choice options, also for options a script adds later. */
    function decorateChoiceOptions() {
        for (const option of document.querySelectorAll('select[choice] option:not([' + CONFIG.decoratedMarker + '])')) {
            if (!option.value) continue;
            markDecorated(option);
            const original = option.textContent;
            option.textContent = original + CONFIG.separator + option.value;
            registerUndo(option, () => { option.textContent = original; });
        }
    }

    /**
     * Field names after form labels, read from the label ids ("label.incident.caller_id").
     * Works on the HTML alone, so it runs while the form is still being parsed.
     * g_form.getLabelOf() includes the suffix, the same as after g_form.setLabelOf().
     */
    function decorateFormLabels() {
        for (const container of document.querySelectorAll('[data-type="label"][id^="label."]:not([data-sn-tn-label])')) {
            const match = /^label\.[a-z0-9_]+\.(.+)$/i.exec(container.id);
            const labelText = container.querySelector('.label-text');
            if (!match || !labelText) continue;
            const fieldName = match[1];
            const suffix = createElement('span', { class: 'sn-tn-colname' });
            suffix.append(createNamePill(fieldName));
            labelText.append(suffix);
            container.setAttribute('data-sn-tn-label', fieldName);
            addUndo(container, () => {
                suffix.remove();
                container.removeAttribute('data-sn-tn-label');
            });
        }
    }

    /** A table link next to the form title, once g_form knows the table. */
    function decorateFormHeader() {
        const header = document.querySelector('.form_header');
        if (!header || isDecorated(header)) return;
        const tableName = typeof g_form !== 'undefined' && typeof g_form.getTableName === 'function' ? g_form.getTableName() : '';
        if (!tableName) return;
        markDecorated(header);
        const link = createTableLink(tableName);
        header.after(link);
        registerUndo(header, () => link.remove());
    }

    /** One pass over the page. Every step skips what is already decorated. */
    function decorateAll() {
        pruneUndo();
        for (const [name, decorate] of [['label', decorateFormLabels], ['choice', decorateChoiceOptions], ['form', decorateFormHeader], ['code', decorateCodeCheck], ['list', decorateLists], ['log', decorateLogSources]]) {
            try {
                decorate();
            } catch (error) {
                log.warn((name + ' decoration failed'), error);
            }
        }
    }

    /* ---------- Links from system log entries to their scripts ----------
     * Log messages and sources often name a record as table.sys_id ("sys_script_include.6a2f...").
     * On syslog lists and forms each one gets a small link that opens that record.
     */
    const LOG_RECORD_PATTERN = /\b([a-z][a-z0-9_]{2,79})[.:]([0-9a-f]{32})\b/g;
    const LOG_TABLES = /^syslog(_app_scope)?$/;

    /** The table.sys_id records named in a text, once each, at most five. */
    function logRecordRefs(text) {
        const found = new Map();
        for (const match of String(text ?? '').matchAll(LOG_RECORD_PATTERN)) {
            if (match[1] === 'sys_id' || found.size >= 5) continue;
            found.set(match[1] + '.' + match[2], { table: match[1], sysId: match[2] });
        }
        return [...found.values()];
    }

    function logLinks(refs) {
        const box = createElement('span', { class: 'sn-tn-loglinks', 'data-sn-tn-loglinks': '1' });
        for (const { table, sysId } of refs) {
            const link = createElement('a', { href: '/' + table + '.do?sys_id=' + sysId, target: '_blank', rel: 'noopener', class: 'sn-tn-pill', title: 'Open ' + table + ' ' + sysId }, 'open ' + table);
            box.append(link);
        }
        return box;
    }

    function decorateLogSources() {
        const table = getPageContext().table;
        if (!LOG_TABLES.test(table ?? '')) return;
        const targets = [
            ...document.querySelectorAll('table[id$="_table"] > tbody > tr[sys_id] > td.vt:not([data-sn-tn-log])'),
            ...document.querySelectorAll('textarea[id$=".message"]:not([data-sn-tn-log]), input[id$=".source"]:not([data-sn-tn-log]), input[id$="sys_readonly.' + table + '.source"]:not([data-sn-tn-log])')
        ];
        for (const target of targets) {
            target.setAttribute('data-sn-tn-log', '1');
            const refs = logRecordRefs(target.value ?? target.textContent);
            if (!refs.length) continue;
            const box = logLinks(refs);
            if (target.tagName === 'TD') target.append(box); else target.after(box);
            addUndo(target, () => { box.remove(); target.removeAttribute('data-sn-tn-log'); });
        }
    }

    function decoratePage() {
        state.decorationsActive = true;
        injectStyles();
        // Here and not with the switch: "tn" shows the names without it.
        if (!state.doubleClickBound) {
            state.doubleClickBound = true;
            bindFieldInfoOnDoubleClick();
        }
        timed('technical names', decorateAll);
        if (state.timing.decoratedAt === null) {
            state.timing.decoratedAt = Math.round(performance.now());
            state.timing.decoratedBeforeLoad = document.readyState !== 'complete';
        }
        watchPageForDecorations();
    }

    /** Removes every decoration from the page. */
    function removeDecorations() {
        state.pageObserver?.disconnect();
        state.pageObserver = null;
        while (state.decorationUndo.length) {
            try {
                state.decorationUndo.pop()();
            } catch { /* node may be gone */ }
        }
        state.decorationsActive = false;
    }

    /** @returns {boolean} true when technical names are now shown. */
    function toggleTechnicalNames() {
        if (state.decorationsActive) {
            removeDecorations();
            state.decorationsHiddenByUser = true;
        } else {
            state.decorationsHiddenByUser = false;
            decoratePage();
        }
        return state.decorationsActive;
    }

    /**
     * "tn" wherever the palette runs: a Workspace page, a classic page, or the shell's top
     * window, which passes it to the classic page in its frame.
     * @returns {boolean|null} true when shown, false when hidden, null when there is nothing to decorate.
     */
    function toggleTechnicalNamesHere() {
        if (uiContext() === 'workspace') return toggleWorkspaceNames();
        if (uiContext() === 'portal') return togglePortalNames();
        if (!IS_NEXT_TOP) return toggleTechnicalNames();
        for (const win of candidateWindows().slice(1)) {
            try {
                if (win.InstanceAdminUtilities) return win.InstanceAdminUtilities.toggleTechnicalNames();
            } catch { /* frame changed page */ }
        }
        return null;
    }

    /**
     * Decorates new nodes as the parser adds them and after lists refresh in place.
     * MutationObserver callbacks run before the next paint, so labels never change on screen.
     */
    function watchPageForDecorations() {
        if (state.pageObserver || typeof MutationObserver === 'undefined') return;
        // Only changes that add page content count: the app's own pills and links do not.
        const isOwn = (node) => node.nodeType !== 1 || /(^|\s)(sn-tn-|iau-)/.test(node.className?.baseVal ?? node.className ?? '');
        let pending = 0;
        state.pageObserver = new MutationObserver((mutations) => {
            if (!state.decorationsActive) return;
            if (!mutations.some((mutation) => [...mutation.addedNodes].some((node) => !isOwn(node)))) return;
            const job = state.perf.jobs.get('technical names');
            // Fast so far: decorate before the next paint, so labels never change on screen.
            // Over budget (a heavy page): coalesce the changes and decorate once they settle.
            if (!job || job.lastMs <= PERF.budgetMs) {
                timed('technical names', decorateAll);
            } else if (!pending) {
                pending = window.setTimeout(() => {
                    pending = 0;
                    if (state.decorationsActive) timed('technical names', decorateAll);
                }, Math.min(400, job.lastMs * 4));
            }
        });
        state.pageObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    /* ====================================================================== *
     * 15. Next Experience: Workspace technical names, header scope and update set
     *     These run in the shell's top window, which classic pages load this script into.
     * ====================================================================== */

    /** Calls visit for every element under root, inside shadow roots too. */
    function forEachDeep(root, visit) {
        for (const element of root.querySelectorAll('*')) {
            visit(element);
            if (element.shadowRoot) forEachDeep(element.shadowRoot, visit);
        }
    }

    /** The first element with this tag name, inside shadow roots too. Stops as soon as it is found. */
    function findDeep(root, tagName) {
        for (const element of root.querySelectorAll('*')) {
            if (element.tagName === tagName) return element;
            const inside = element.shadowRoot ? findDeep(element.shadowRoot, tagName) : null;
            if (inside) return inside;
        }
        return null;
    }

    const hasSuffix = (text, value) => String(text ?? '').endsWith(CONFIG.separator + value);
    const withoutSuffix = (text, value) => (hasSuffix(text, value) ? String(text).slice(0, -(CONFIG.separator + value).length) : text);

    /**
     * Workspace form fields are components with context="form", a name attribute (the field)
     * and a label property (sn-record-input-connected, sn-record-reference-connected,
     * sn-record-choice-connected, now-record-date-picker...). The field name is drawn as a pill,
     * as on classic forms: a CSS ::after rule shows the name from an attribute on the rendered
     * label (the label around span.now-form-field-label-text in the input's shadow root), so the label text and
     * the component's own re-renders are left alone. Choice values are added to the choices'
     * text, as in classic drop-downs (an option cannot hold a pill). Nothing is saved to the
     * record. Safe to call repeatedly: fields whose label is not drawn yet are done next time.
     * @param {ParentNode} [root]
     * @returns {number} How many fields changed.
     */
    function decorateWorkspaceFields(root = document) {
        let changed = 0;
        forEachDeep(root, (element) => {
            if (element.getAttribute('context') !== 'form') return;
            const fieldName = element.getAttribute('name');
            if (!fieldName) return;
            let touched = false;
            const labelText = workspaceFieldLabel(element);
            if (labelText && labelText.getAttribute('data-iau-name') !== fieldName) {
                labelText.setAttribute('data-iau-name', fieldName);
                addNameStyle(labelText, WORKSPACE_FIELD_STYLE_ID, WORKSPACE_FIELD_CSS);
                state.workspaceNames.fieldLabels.add(labelText);
                touched = true;
            }
            const choices = element.choices;
            if (Array.isArray(choices) && choices.some((choice) => choice?.value && !hasSuffix(choice.displayValue, choice.value))) {
                element.choices = choices.map((choice) => (choice?.value && !hasSuffix(choice.displayValue, choice.value)
                    ? { ...choice, displayValue: ('' + (choice.displayValue ?? choice.value) + CONFIG.separator + choice.value) }
                    : choice));
                touched = true;
            }
            if (touched) {
                state.workspaceNames.elements.add(element);
                changed++;
            }
        });
        state.workspaceNames.active = true;
        return changed;
    }

    /**
     * The rendered label of a Workspace form field, in its own or a nested shadow root: the
     * element around span.now-form-field-label-text, a <label> on inputs and a
     * span.now-form-field-label-label on drop-downs (now-select). The pill goes there, not on the
     * text span, which clips its overflow and uses its own ::after.
     */
    function workspaceFieldLabel(field) {
        let found = null;
        const visit = (root) => {
            const text = root.querySelector('.now-form-field-label-text');
            found = text ? text.closest('label, .now-form-field-label-label') : null;
            if (found) return;
            for (const element of root.querySelectorAll('*')) {
                if (element.shadowRoot) visit(element.shadowRoot);
                if (found) return;
            }
        };
        visit(field.shadowRoot ?? field);
        return found;
    }

    /**
     * Adds a name-pill style rule once to the shadow root (or document) that holds node.
     * Styles cannot reach into shadow roots from outside, so each root gets its own copy.
     */
    function addNameStyle(node, id, css) {
        const host = node.getRootNode();
        const styleParent = host instanceof ShadowRoot ? host : document.head;
        if (!styleParent || styleParent.querySelector('#' + id)) return;
        const style = document.createElement('style');
        style.id = id;
        style.textContent = css;
        styleParent.appendChild(style);
        state.workspaceNames.listStyles.add(style);
    }

    /**
     * Column names on Workspace lists. The headers are th[role=columnheader] elements with
     * data-column-key (the field) inside the now-list component. The name is drawn by a CSS
     * ::after rule from an attribute on the label, so the list's own re-renders do not fight
     * with it; the rule is added once to each list's shadow root.
     * @param {ParentNode} [root]
     * @returns {number} How many headers were marked.
     */
    function decorateWorkspaceLists(root = document) {
        let changed = 0;
        forEachDeep(root, (element) => {
            if (element.tagName !== 'TH' || element.getAttribute('role') !== 'columnheader') return;
            const key = element.getAttribute('data-column-key');
            if (!key || WORKSPACE_SPECIAL_COLUMNS.has(key)) return;
            const label = element.querySelector('.header-cell-button-label');
            if (!label || label.getAttribute('data-iau-name') === key) return;
            label.setAttribute('data-iau-name', key);
            state.workspaceNames.listLabels.add(label);
            addNameStyle(label, WORKSPACE_LIST_STYLE_ID, WORKSPACE_LIST_CSS);
            changed++;
        });
        if (changed) state.workspaceNames.active = true;
        return changed;
    }

    /** Puts every Workspace label and choice back. */
    function removeWorkspaceDecorations() {
        for (const label of state.workspaceNames.listLabels) label.removeAttribute('data-iau-name');
        state.workspaceNames.listLabels.clear();
        for (const label of state.workspaceNames.fieldLabels) label.removeAttribute('data-iau-name');
        state.workspaceNames.fieldLabels.clear();
        for (const style of state.workspaceNames.listStyles) style.remove();
        state.workspaceNames.listStyles.clear();
        for (const element of state.workspaceNames.elements) {
            const fieldName = element.getAttribute('name');
            if (typeof element.label === 'string' && hasSuffix(element.label, fieldName)) element.label = withoutSuffix(element.label, fieldName);
            if (Array.isArray(element.choices)) {
                element.choices = element.choices.map((choice) => (choice?.value && hasSuffix(choice.displayValue, choice.value)
                    ? { ...choice, displayValue: withoutSuffix(choice.displayValue, choice.value) }
                    : choice));
            }
        }
        state.workspaceNames.elements.clear();
        state.workspaceNames.active = false;
    }

    const WORKSPACE_LIST_STYLE_ID = 'iau-list-names-style';
    const WORKSPACE_FIELD_STYLE_ID = 'iau-field-names-style';
    /** The classic pill (.sn-tn-pill) as a ::after rule, for labels drawn by Next Experience components. */
    const PILL_RULE = 'display:inline-block;margin-left:6px;padding:0 7px;border-radius:999px;vertical-align:baseline;white-space:nowrap;'
        + 'font:500 11px/17px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:0;text-transform:none;'
        + 'color:rgb(var(--iau-pill,var(--now-color--primary-2,24,86,184)));background:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.10);'
        + 'border:1px solid rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.28)';
    const WORKSPACE_FIELD_CSS = '.now-form-field-label-label[data-iau-name]::after,label[data-iau-name]::after{content:attr(data-iau-name);' + PILL_RULE + ';flex:none;align-self:center}';
    // List headers use the smaller pill of classic list headers (th .sn-tn-pill).
    const WORKSPACE_LIST_CSS = '.header-cell-button-label[data-iau-name]::after{content:attr(data-iau-name);' + PILL_RULE + ';margin-left:5px;font-size:10.5px;line-height:16px}';

    /* ---------- Names in Flow Designer and UI Builder ----------
     * Both builders are Next Experience pages, so they follow "Technical names in Workspaces".
     * As on Workspace lists, the names are drawn by CSS ::after rules from attributes, so the
     * builders' own rendering and saving never see them:
     *   Flow Designer (the $flow-designer.do frame of Workflow Studio, or that page itself): an
     *     action or trigger input's label carries the input name in its "for" attribute, and a
     *     data pill its path in data-pillvalue ({{Trigger_1.current.number}}).
     *   UI Builder: each row of the element tree is an li whose id is the element id; the id is
     *     copied to the row's label as data-iau-name.
     */
    const BUILDER_STYLE_ID = 'iau-builder-names-style';
    const NAME_PILL_CSS = 'display:inline-block;margin-left:6px;padding:0 7px;border-radius:999px;font:500 10.5px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;'
        + 'vertical-align:baseline;white-space:nowrap;color:rgb(var(--iau-pill,var(--now-color--primary-2,24,86,184)));background:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.10);'
        + 'border:1px solid rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.28)';
    const FLOW_DESIGNER_CSS = 'label.control-label[for]::after{content:attr(for);' + NAME_PILL_CSS + '}'
        + '.data_pill[data-pillvalue]::after{content:attr(data-pillvalue);' + NAME_PILL_CSS + ';margin-left:4px}';
    const UI_BUILDER_CSS = '.now-content-tree-leaf[data-iau-name]::after{content:attr(data-iau-name);' + NAME_PILL_CSS + '}';
    /** Groups of the UI Builder tree that are not elements. */
    const UI_BUILDER_GROUPS = new Set(['modals', 'modeless_dialog', 'popovers', 'utility_panel', 'dock']);
    const UI_BUILDER_ELEMENT_ID = /^[a-z][a-z0-9_]*$/i;

    const isFlowDesignerPath = (path) => /\/\$flow-designer\.do$/.test(path ?? '');

    function addStyleOnce(parent, id, css) {
        if (!parent || parent.querySelector?.('#' + id)) return false;
        const style = (parent.ownerDocument ?? parent).createElement('style');
        style.id = id;
        style.textContent = css;
        parent.appendChild(style);
        state.workspaceNames.listStyles.add(style);
        return true;
    }

    /** @returns {number} How many names were added (style sheets and tree rows). */
    function decorateBuilderNames(root = document) {
        let changed = 0;
        const flowDocuments = [];
        if (isFlowDesignerPath(window.location.pathname)) flowDocuments.push(document);
        const inUiBuilder = window.location.pathname.startsWith('/now/builder/ui/');
        forEachDeep(root, (element) => {
            if (element.tagName === 'IFRAME') {
                try {
                    const frameDocument = element.contentDocument;
                    if (frameDocument && isFlowDesignerPath(frameDocument.location.pathname)) flowDocuments.push(frameDocument);
                } catch { /* another origin */ }
                return;
            }
            if (!inUiBuilder || element.tagName !== 'LI' || element.getAttribute('role') !== 'treeitem') return;
            const id = element.id;
            if (!UI_BUILDER_ELEMENT_ID.test(id) || UI_BUILDER_GROUPS.has(id) || SYS_ID_PATTERN.test(id)) return;
            const leaf = element.querySelector(':scope > .now-content-tree-node .now-content-tree-leaf');
            if (!leaf || leaf.getAttribute('data-iau-name') === id) return;
            leaf.setAttribute('data-iau-name', id);
            state.workspaceNames.listLabels.add(leaf);
            const host = element.getRootNode();
            addStyleOnce(host instanceof ShadowRoot ? host : document.head, BUILDER_STYLE_ID, UI_BUILDER_CSS);
            changed++;
        });
        for (const flowDocument of flowDocuments) {
            if (addStyleOnce(flowDocument.head, BUILDER_STYLE_ID, FLOW_DESIGNER_CSS)) changed++;
        }
        if (changed) state.workspaceNames.active = true;
        return changed;
    }
    /** Row actions and the selection checkbox are not fields. */
    const WORKSPACE_SPECIAL_COLUMNS = new Set(['rowActions', 'selection']);

    const workspaceNamesWanted = () => state.enabled.app && (state.workspaceNames.override ?? state.enabled.workspaceFields);

    /** Forms render and re-render after load, so new fields are picked up on a short timer. */
    function workspaceNamesTick() {
        const names = state.workspaceNames;
        for (const element of names.elements) if (!element.isConnected) names.elements.delete(element);
        for (const labels of [names.fieldLabels, names.listLabels]) for (const label of labels) if (!label.isConnected) labels.delete(label);
        for (const style of names.listStyles) if (!style.isConnected) names.listStyles.delete(style);
        if (!workspaceNamesWanted() || uiContext() !== 'workspace') {
            if (names.active) removeWorkspaceDecorations();
            return;
        }
        if (document.hidden) return;
        decorateWorkspaceFields();
        decorateWorkspaceLists();
        decorateBuilderNames();
    }

    function syncWorkspaceNames() {
        const names = state.workspaceNames;
        if (workspaceNamesWanted() && !names.timer) {
            names.timer = startTicker('workspace names', workspaceNamesTick, CONFIG.workspaceRefreshMs);
        } else if (!workspaceNamesWanted() && names.timer) {
            stopTicker(names.timer);
            names.timer = 0;
            if (names.active) removeWorkspaceDecorations();
        }
    }

    /** "tn" on a Workspace page: until the page reloads, whatever the switch says. */
    function toggleWorkspaceNames() {
        state.workspaceNames.override = !(state.workspaceNames.active || workspaceNamesWanted());
        syncWorkspaceNames();
        workspaceNamesTick();
        return state.workspaceNames.override;
    }

    /* ---------- "fill" on Workspace forms ----------
     * Workspace fields are components (context="form", a name attribute, a required property).
     * Each kind takes a value the way it takes one from a user:
     *   text and textareas: typing into the inner input (native input and change events);
     *   choices:   opening the select and clicking an option;
     *   references: typing a record's display value into the search input and clicking the result,
     *              as a user does (the typeahead ignores actions dispatched to it directly). The
     *              field's reference qualifier still applies: when the record is not offered, the
     *              first result is picked.
     *   dates:     typing the date, in the picker's own format, into its input;
     *   checkboxes: clicking them;
     *   lists of references: like references (the same component, with several values).
     * The components ignore actions dispatched to them from outside, so clicks are the reliable way.
     * Fields render only when scrolled into view, so each one is brought into view first.
     * Other kinds (journal fields, HTML, custom components) are reported as left empty.
     */

    /** The innermost element of a component matching a test, inside its shadow DOM. */
    function findInside(element, test) {
        let found = null;
        forEachDeep(element.shadowRoot ?? element, (child) => { if (!found && test(child)) found = child; });
        return found;
    }

    /** The field the table's records are shown by (name, number...), from the dictionary. */
    const displayFieldCache = new Map();
    async function displayFieldOf(table) {
        if (!displayFieldCache.has(table)) {
            const hierarchy = await tableHierarchy(table);
            const rows = await queryTable('sys_dictionary', 'display=true^nameIN' + hierarchy.join(','), 'element,name', hierarchy.length);
            const row = hierarchy.map((name) => rows.find((item) => item.name === name)).find(Boolean);
            displayFieldCache.set(table, row?.element || 'name');
        }
        return displayFieldCache.get(table);
    }

    /** A recent record of a table with its display value (active users for sys_user). */
    async function randomReferenceWithDisplay(table) {
        const displayField = await displayFieldOf(table);
        const query = (table === 'sys_user' ? 'active=true^' : '') + displayField + 'ISNOTEMPTY^ORDERBYDESCsys_updated_on';
        const rows = await queryTable(table, query, 'sys_id,' + displayField, 25);
        const row = rows?.length ? pickRandom(rows) : null;
        return row ? { value: row.sys_id, displayValue: row[displayField] } : null;
    }

    const NO_CHOICE = 'NOW_CHOICE_NONE_OPTION';

    const isWorkspaceFieldEmpty = (element) => {
        const tag = element.tagName;
        if (tag === 'SN-RECORD-REFERENCE-CONNECTED') {
            // Lists of references keep an array of display values.
            const display = element.displayValue;
            return Array.isArray(display) ? !display.length : !display;
        }
        if (tag === 'NOW-RECORD-CHECKBOX') return element.value !== true && element.value !== 'true';
        if (tag === 'SN-RECORD-CHOICE-CONNECTED') {
            const selected = findInside(element, (child) => child.tagName === 'NOW-SELECT')?.selectedItem;
            return !selected || selected === NO_CHOICE;
        }
        const native = findInside(element, (child) => child.tagName === 'INPUT' || child.tagName === 'TEXTAREA');
        return native ? !native.value : !element.value;
    };

    /** Empty, visible, editable mandatory fields of the Workspace forms under root. */
    function emptyMandatoryWorkspaceFields(root) {
        const fields = [];
        forEachDeep(root, (element) => {
            if (element.getAttribute('context') !== 'form' || !element.getAttribute('name')) return;
            if (!(element.required === true || element.hasAttribute('required'))) return;
            if (element.readonly === true || element.readOnly === true) return;
            if (!element.getClientRects().length) return; // hidden (another tab, a collapsed section)
            if (isWorkspaceFieldEmpty(element)) fields.push(element);
        });
        return fields;
    }

    /** Types a value into a native input or textarea, the way a user would. */
    function typeInto(native, value) {
        const prototype = native.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(native, value);
        native.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        native.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }

    /**
     * Waits for an open dropdown list (typeahead results, select options) and returns the item
     * whose id is the value (a sys_id or a choice value). With firstOtherwise, the first item when
     * that value is not offered.
     * @returns {Promise<HTMLElement|null>}
     */
    async function findListOption(value, firstOtherwise, timeout = 5000) {
        const until = Date.now() + timeout;
        while (Date.now() < until) {
            await new Promise((resolve) => window.setTimeout(resolve, 250));
            const options = [];
            forEachDeep(document, (element) => {
                if (element.classList?.contains('now-dropdown-list-item') && element.id !== NO_CHOICE && element.getClientRects().length) options.push(element);
            });
            const match = options.find((option) => option.id === value);
            if (match) return match;
            if (firstOtherwise && options.length && Date.now() > until - timeout / 2) return options[0];
        }
        return null;
    }

    /** Clicks like a pointer does: some lists act on mousedown, others on click. */
    function clickLikeUser(element) {
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
            element.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true }));
        }
        element.click();
    }

    /** Workspace fields render when scrolled into view: bring one in and wait for its inner parts. */
    async function renderWorkspaceField(element) {
        if (findInside(element, (child) => child.tagName === 'INPUT' || child.tagName === 'TEXTAREA' || child.getAttribute?.('role') === 'combobox')) return;
        element.scrollIntoView?.({ block: 'center' });
        for (let wait = 0; wait < 20; wait++) {
            await new Promise((resolve) => window.setTimeout(resolve, 100));
            if (findInside(element, (child) => child.tagName === 'INPUT' || child.tagName === 'TEXTAREA' || child.getAttribute?.('role') === 'combobox')) return;
        }
    }

    /** A date in a Workspace date picker's format ("YYYY-MM-DD HH:mm:ss", "DD.MM.YYYY"...). */
    const formatForPicker = (date, format) => formatDateLike(date, String(format || 'YYYY-MM-DD HH:mm:ss').replace(/YYYY/g, 'yyyy').replace(/D/g, 'd').replace(/A/g, 'a'));

    /** @returns {Promise<boolean>} true when the field got a value. */
    async function fillWorkspaceField(element, { hoursAhead = 0 } = {}) {
        const tag = element.tagName;
        await renderWorkspaceField(element);
        if (tag === 'NOW-RECORD-DATE-PICKER') {
            const native = findInside(element, (child) => child.tagName === 'INPUT');
            if (!native) return false;
            native.focus?.();
            typeInto(native, formatForPicker(new Date(Date.now() + hoursAhead * 3600000), element.format));
            native.blur?.();
            native.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
            return true;
        }
        if (tag === 'NOW-RECORD-CHECKBOX') {
            const box = findInside(element, (child) => child.tagName === 'INPUT' && child.type === 'checkbox');
            if (!box) return false;
            if (!box.checked) box.click();
            return true;
        }
        if (tag === 'SN-RECORD-CHOICE-CONNECTED') {
            const trigger = findInside(element, (child) => child.getAttribute?.('role') === 'combobox');
            const choices = (Array.isArray(element.choices) ? element.choices : []).filter((choice) => choice?.value && choice.value !== NO_CHOICE);
            if (!trigger || !choices.length) return false;
            trigger.click();
            const option = await findListOption(pickRandom(choices).value, true);
            if (!option) {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
                return false;
            }
            clickLikeUser(option);
            return true;
        }
        if (tag === 'SN-RECORD-REFERENCE-CONNECTED') {
            const native = findInside(element, (child) => child.tagName === 'INPUT');
            const table = element.referenceTable;
            if (!native || !table) return false;
            const record = await randomReferenceWithDisplay(table);
            if (!record) return false;
            native.focus?.();
            typeInto(native, record.displayValue);
            const option = await findListOption(record.value, true);
            if (!option) {
                typeInto(native, '');
                native.blur?.();
                return false;
            }
            clickLikeUser(option);
            return true;
        }
        if (tag === 'SN-RECORD-INPUT-CONNECTED' || tag === 'SN-RECORD-JOURNAL-INPUT') {
            const native = findInside(element, (child) => child.tagName === 'INPUT' || child.tagName === 'TEXTAREA');
            if (!native) return false;
            const type = (element.getAttribute('type') || native.getAttribute('type') || '').toLowerCase();
            const number = randomInt(100, 999);
            const value = type === 'email' ? ('iau.test.' + number + '@example.com')
                : type === 'url' ? ('https://example.com/iau-test-' + number)
                : (type === 'number' || type === 'integer') ? String(randomInt(1, 99))
                : tag === 'SN-RECORD-JOURNAL-INPUT' ? ('IAU test note ' + number)
                : testText();
            native.focus?.();
            typeInto(native, value);
            native.blur?.();
            return true;
        }
        return false;
    }

    /**
     * Fills the empty mandatory fields of the Workspace forms on this page. Never saves.
     * @param {ParentNode} [root]
     * @returns {Promise<{ filled: string[], skipped: string[] }>}
     */
    async function fillWorkspaceForm(root = document) {
        const filled = new Set();
        const skipped = new Set();
        let datesFilled = 0;
        for (let pass = 0; pass < 2; pass++) {
            for (const element of emptyMandatoryWorkspaceFields(root)) {
                const name = element.getAttribute('name');
                if (skipped.has(name)) continue;
                let done = false;
                const isDate = element.tagName === 'NOW-RECORD-DATE-PICKER';
                try {
                    // Dates an hour apart, so an end comes after its start.
                    done = await fillWorkspaceField(element, { hoursAhead: isDate ? datesFilled + 1 : 0 });
                } catch { /* no value */ }
                if (done && isDate) datesFilled++;
                if (done) {
                    filled.add(name);
                } else {
                    skipped.add(name);
                }
            }
            await new Promise((resolve) => window.setTimeout(resolve, 600)); // let the form apply the values
        }
        for (const element of emptyMandatoryWorkspaceFields(root)) skipped.add(element.getAttribute('name'));
        for (const name of skipped) filled.delete(name);
        return { filled: [...filled], skipped: [...skipped] };
    }

    /* ---------- Scope and update set in the header ---------- */

    /**
     * The current application scope and update set, from the picker's "current" endpoint.
     * (The apps.current_app preference is not used: it keeps the old scope for a while after a switch.)
     * @returns {Promise<{ application: { sysId: string, name: string, scope: string }, updateSet: { sysId: string, name: string } }>}
     */
    async function loadHeaderContext() {
        const current = await requestJson(PLATFORM_API.current);
        const application = current?.currentApplication ?? {};
        const updateSet = current?.currentUpdateSet ?? {};
        state.currentScopeId = application.sysId ?? 'global';
        return {
            application: { sysId: application.sysId ?? 'global', name: application.name ?? 'Global', scope: application.scopeName ?? 'global' },
            updateSet: { sysId: updateSet.sysId ?? '', name: updateSet.name ?? 'unknown' }
        };
    }

    /**
     * Two compact rows (scope over update set) to the right of the search field, in place of
     * the globe button. The right side of the header has a fixed width, so the search field is
     * narrowed to make room (see HEADER_HOST_CSS). Below 1,000 pixels the rows hide and the
     * header is left as it was.
     */
    const HEADER_CSS = [
        '#iau-header-context{flex:0 0 auto;align-self:center;display:flex;flex-direction:column;gap:2px;width:210px;margin-inline:8px 4px;font:500 11px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif}',
        '#iau-header-context button{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:6px;width:100%;height:20px;padding:0 8px;border-radius:5px;cursor:pointer;color:inherit;white-space:nowrap;',
        'background:color-mix(in srgb,currentColor 10%,transparent);border:1px solid color-mix(in srgb,currentColor 24%,transparent)}',
        '#iau-header-context button:hover{background:color-mix(in srgb,currentColor 18%,transparent)}',
        '#iau-header-context button:focus-visible{outline:2px solid currentColor;outline-offset:1px}',
        '#iau-header-context .iau-hc-key{flex:none;opacity:.72;font-weight:400}',
        '#iau-header-context .iau-hc-value{min-width:0;overflow:hidden;text-overflow:ellipsis}',
        '#iau-header-context .iau-hc-default::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:#f0b429}',
        // Workspace page titles are wider than classic ones: below 1,600 pixels the rows drop
        // their "Scope" and "Update set" labels to leave the search field some room.
        '@media (max-width:1600px){#iau-header-context{width:170px}#iau-header-context .iau-hc-key{display:none}}',
        '@media (max-width:1000px){#iau-header-context{display:none}}'
    ].join('');

    /**
     * Added to the header's own shadow root while the rows are shown: hides the globe button
     * (its scope and update set pickers are what the rows show and open) and lets the search
     * field shrink when room is short. Only above 1,000 pixels, where the rows are visible;
     * removed with the rows.
     */
    const HEADER_HOST_CSS = [
        '@media (min-width:1001px){',
        '.contextual-zone-button.concourse-pickers{display:none!important}',
        // The search box still grows, as in the standard header, so the icons stay at the right
        // edge on wide screens; it only shrinks (down to nothing extra) where room is short.
        '.search-container{min-width:0!important}',
        '.search-container>div,.search-container sn-search-input-wrapper{width:100%!important;max-width:244px!important;min-width:0!important}',
        '}'
    ].join('');
    const HEADER_HOST_STYLE_ID = 'iau-header-host-style';

    /**
     * Renders the two header buttons into parent (the header, or any element in tests).
     * @returns {HTMLElement} The container.
     */
    function renderHeaderContext(parent, data) {
        const doc = parent.ownerDocument ?? document;
        let container = parent.querySelector('#' + CONFIG.headerElementId);
        if (!container) {
            container = doc.createElement('div');
            container.id = CONFIG.headerElementId;
            parent.prepend(container);
        }
        const button = (kind, key, value, title, onClick) => {
            const node = doc.createElement('button');
            node.type = 'button';
            node.setAttribute('data-iau-context', kind);
            node.title = shownText(title);
            const keyNode = doc.createElement('span');
            keyNode.className = 'iau-hc-key';
            keyNode.textContent = key;
            const valueNode = doc.createElement('span');
            valueNode.className = 'iau-hc-value';
            valueNode.textContent = shownText(value);
            node.append(keyNode, valueNode);
            node.addEventListener('click', onClick);
            return node;
        };
        const { application, updateSet } = data;
        const scopeButton = button('scope', 'Scope', application.name,
            ('Application scope: ' + application.name + (application.scope ? ' (' + application.scope + ')' : '') + '. Click to switch.'),
            () => showScopePicker(''));
        const isDefault = /^Default\b/.test(updateSet.name);
        const updateSetButton = button('updateset', 'Update set', updateSet.name,
            ('Update set: ' + updateSet.name + (isDefault ? '. This is a Default update set.' : '') + ' Click to switch.'),
            () => showUpdateSetPicker(''));
        if (isDefault) updateSetButton.classList.add('iau-hc-default');
        const style = doc.createElement('style');
        style.textContent = HEADER_CSS;
        container.replaceChildren(style, scopeButton, updateSetButton);
        return container;
    }

    /** Where the rows go: to the right of the search field, before the header icons. */
    function findHeaderSlot() {
        if (!state.header.element?.isConnected) state.header.element = findDeep(document, 'SN-POLARIS-HEADER');
        const root = state.header.element?.shadowRoot;
        const controls = root?.querySelector('.polaris-header-controls');
        const utilities = controls?.querySelector('.utility-menu-container');
        if (!controls || !utilities) return null;
        // Use the color of the header's own menu labels, so the rows follow the theme.
        const sample = root.querySelector('.sn-polaris-tab, .experience-title') ?? controls;
        return { root, controls, utilities, color: getComputedStyle(sample).color };
    }

    function placeHeaderContext() {
        const slot = findHeaderSlot();
        if (!slot || !state.header.data) return;
        if (!slot.root.getElementById(HEADER_HOST_STYLE_ID)) {
            const style = document.createElement('style');
            style.id = HEADER_HOST_STYLE_ID;
            style.textContent = HEADER_HOST_CSS;
            slot.root.appendChild(style);
        }
        const key = JSON.stringify(state.header.data);
        let container = slot.root.getElementById(CONFIG.headerElementId);
        if (container && container.parentNode !== slot.controls) {
            container.remove(); // the header re-rendered, or it is in the wrong place
            container = null;
        }
        if (container && container.getAttribute('data-key') === key) return; // unchanged: keep hover and focus
        if (!container) {
            const holder = document.createElement('div');
            container = renderHeaderContext(holder, state.header.data);
            slot.controls.insertBefore(container, slot.utilities);
        } else {
            renderHeaderContext(slot.controls, state.header.data);
        }
        container.style.color = slot.color;
        container.setAttribute('data-key', key);
    }

    /** Removes the rows and gives the globe button and the search field back. */
    function removeHeaderContext() {
        const slot = findHeaderSlot();
        slot?.root.getElementById(CONFIG.headerElementId)?.remove();
        slot?.root.getElementById(HEADER_HOST_STYLE_ID)?.remove();
    }

    /**
     * Loads the current scope and update set (at most every 2 seconds), redraws the header rows
     * and tells the other windows when something changed. Also runs with the rows switched off,
     * to keep ServiceNow's own menu right.
     */
    async function refreshHeaderContext() {
        if (!state.enabled.app || state.sessionEnded) return;
        if (state.header.loading) {
            // A switch can finish while an older request is still running: load again after it.
            state.header.reloadQueued = true;
            return;
        }
        if (Date.now() - state.header.loadedAt < 2000) {
            if (featureOn('headerContext')) placeHeaderContext();
            return;
        }
        try {
            // Counted from the request, not the answer: a request that fails waits its turn too.
            state.header.loadedAt = Date.now();
            state.header.loading = loadHeaderContext();
            const data = await state.header.loading;
            state.header.warned = false;
            // An answer from before a switch: the queued load brings the new one.
            if (!state.header.reloadQueued) acceptContext(data);
        } catch (error) {
            // Once until it works again: offline, every retry would fill the console.
            if (!state.header.warned) log.warn('Could not load the scope and update set for the header', error);
            state.header.warned = true;
        } finally {
            state.header.loading = null;
        }
        if (featureOn('headerContext')) placeHeaderContext();
        if (state.header.reloadQueued) {
            state.header.reloadQueued = false;
            state.header.loadedAt = 0;
            refreshHeaderContext();
        }
    }

    /** Keeps the loaded scope and update set; a change goes to ServiceNow's menu and the other windows. */
    function acceptContext(data) {
        const key = JSON.stringify(data);
        const before = state.header.data;
        state.header.data = data;
        // With the rows off nothing is loaded until a switch, so the first load is one.
        if (before ? JSON.stringify(before) !== key : !featureOn('headerContext')) refreshPlatformMenu();
        if (readStorage(CONFIG.storage.contextSeen, '') !== key) writeStorage(CONFIG.storage.contextSeen, key);
    }

    /**
     * ServiceNow's own scope and update set menu (the globe) reads its values when the page loads.
     * These are the events the Next Experience shell itself listens to for loading them again.
     */
    function refreshPlatformMenu() {
        const events = window.CustomEvent;
        if (!IS_NEXT_TOP || typeof events?.fire !== 'function') return;
        try {
            events.fire('sn:refresh_application_picker');
            events.fire('sn:refresh_update_set');
        } catch (error) {
            log.warn('Could not refresh the scope and update set menu', error);
        }
    }

    /** Loads the scope and update set again now, whatever the age of the last answer. */
    function reloadContextNow() {
        state.header.loadedAt = 0;
        refreshHeaderContext();
    }

    /** A switch in another window: refreshes the header, and a picker that is open here. */
    function onContextChangedElsewhere() {
        if (IS_NEXT_TOP) reloadContextNow();
        const label = state.palette?.dialog.getAttribute('aria-label');
        if (label === UPDATE_SET_PICKER_LABEL || label === SCOPE_PICKER_LABEL) state.palette.view?.reload();
        else if (label === CONTEXT_STATUS_LABEL) showStatusView();
    }

    /**
     * Notices a switch made with ServiceNow's own menu: its request to the picker endpoint shows
     * in the browser's resource timings. The small "current" request is this app's own.
     */
    function watchPlatformMenu() {
        if (typeof PerformanceObserver !== 'function') return;
        try {
            new PerformanceObserver((list) => {
                const isPicker = (entry) => entry.name.includes(PLATFORM_API.updateSet) || entry.name.includes(PLATFORM_API.application);
                // Also seen when a picker only loads its list: that costs one small request and changes nothing.
                if (list.getEntries().some(isPicker)) reloadContextNow();
            }).observe({ type: 'resource' });
        } catch { /* resource timings not available: the regular refresh finds it */ }
    }

    function headerContextTick() {
        if (document.hidden || state.sessionEnded) return;
        if (!state.header.loading && Date.now() - state.header.loadedAt > CONFIG.headerRefreshMs) {
            refreshHeaderContext();
        } else {
            placeHeaderContext(); // the header re-renders on navigation: put the buttons back
        }
    }

    function syncHeaderContext() {
        if (featureOn('headerContext') && !state.header.timer) {
            state.header.timer = startTicker('header scope and update set', headerContextTick, 1000);
            state.header.loadedAt = 0;
            refreshHeaderContext();
        } else if (!featureOn('headerContext') && state.header.timer) {
            stopTicker(state.header.timer);
            state.header.timer = 0;
            removeHeaderContext();
        }
    }

    /** After a switch from the palette: this window and the others refresh their header. */
    function notifyContextChanged() {
        if (IS_NEXT_TOP) reloadContextNow();
        writeStorage(CONFIG.storage.contextChanged, Date.now());
    }

    /** UI16 has no refresh for its own pickers; the Next Experience header follows by itself. */
    const headerReloadNote = () => (IS_NEXT_TOP || isInsideNextShell() || uiContext() === 'portal' ? '' : ' Reload to refresh the header.');

    /**
     * The top window keeps the version it started with while its pages move on after an upgrade.
     * Says so once per top window; the reload is left to the user, who may have unsaved work.
     */
    function noticeOtherVersion(top) {
        const running = top.InstanceAdminUtilities.version;
        if (!running || running === CONFIG.version || top.__iauVersionNotice) return;
        top.__iauVersionNotice = true;
        showToast('Instance Administrator Utilities was updated: this browser tab uses ' + running + ' and ' + CONFIG.version + '. Save your work, then reload the browser tab.');
    }

    /**
     * Loads this script into the Next Experience top window, once. That window survives
     * moving into Workspaces, so the palette, the header display and the Workspace technical
     * names keep working there. Not done in the ATF runner or in UI16 (top is not /now/).
     */
    function ensureTopInstance(top = window.top) {
        if (IS_NEXT_TOP || window === top || !OWN_SCRIPT_URL) return;
        try {
            if (top.location.origin !== window.location.origin || !top.location.pathname.startsWith('/now/')) return;
            if (top.InstanceAdminUtilities) {
                noticeOtherVersion(top);
                return;
            }
            if (top.__iauPaletteLoaded || top.document.querySelector('script[data-iau-top]')) return;
            const script = top.document.createElement('script');
            script.src = OWN_SCRIPT_URL;
            script.async = true;
            script.setAttribute('data-iau-top', '1');
            top.document.head.appendChild(script);
        } catch { /* top window not reachable */ }
    }

    /* ---------- Field details (double-click a label, or "field.info <name>") ---------- */

    /** The window holding the classic form (this one, or a frame in the classic shell). */
    function findFormWindow() {
        return candidateWindows().find((win) => {
            try {
                return typeof win.g_form?.getTableName === 'function' && win.g_form.getTableName();
            } catch {
                return false;
            }
        }) ?? null;
    }

    /**
     * A table and its parents, most specific first: "incident" -> ["incident", "task"].
     * @param {string} table
     * @returns {Promise<string[]>}
     */
    async function tableHierarchy(table) {
        const chain = [];
        let current = table;
        while (current && chain.length < 8 && !chain.includes(current)) {
            chain.push(current);
            const [record] = await queryTable('sys_db_object', 'name=' + current, 'super_class.name', 1);
            current = record?.['super_class.name'] ?? '';
        }
        return chain;
    }

    /* ---------- Test data for mandatory fields ("fill") ---------- */

    const TEST_WORDS = Object.freeze(['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet']);
    const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
    const pickRandom = (list) => list[randomInt(0, list.length - 1)];

    /** A readable test value, easy to spot and to clean up: "IAU test delta 482". */
    const testText = () => ('IAU test ' + pickRandom(TEST_WORDS) + ' ' + randomInt(100, 999));

    /** A recent record of the referenced table (active users for sys_user). */
    async function randomReference(table) {
        const query = (table === 'sys_user' ? 'active=true^' : '') + 'ORDERBYDESCsys_updated_on';
        const rows = asList(await requestJson(('/api/now/table/' + encodeURIComponent(table) + '?' + new URLSearchParams({ sysparm_query: query, sysparm_fields: 'sys_id', sysparm_limit: '25' }))));
        return rows.length ? pickRandom(rows).sys_id : '';
    }

    /** Empty, visible, editable mandatory fields, in form order. */
    function emptyMandatoryFields(form, win) {
        const names = [...new Set((form.elements ?? []).map((element) => element?.fieldName).filter(Boolean))];
        return names.filter((name) => {
            try {
                if (!form.isMandatory(name) || form.getValue(name)) return false;
                if (typeof form.isVisible === 'function' && !form.isVisible(name)) return false;
                const control = form.getControl(name);
                return !(control && (control.disabled || control.readOnly || win.document.getElementById('sys_readonly.' + form.getTableName() + '.' + name)));
            } catch {
                return false;
            }
        });
    }

    /**
     * A test value that fits the field's type. Dates use the user's own format.
     * @returns {Promise<string>} '' when the field is left empty (lists of references, unknown references).
     */
    async function testValueFor(form, win, name) {
        const element = typeof form.getGlideUIElement === 'function' ? form.getGlideUIElement(name) : null;
        const type = element?.type ?? '';
        const control = form.getControl(name);
        const number = randomInt(100, 999);
        const options = control?.tagName === 'SELECT' ? [...control.options].filter((option) => option.value) : [];
        if (options.length) return pickRandom(options).value;
        const formatDate = (date, format) => (typeof win.formatDate === 'function' && format
            ? win.formatDate(date, format)
            : date.toISOString().slice(0, format === win.g_user_date_format ? 10 : 19).replace('T', ' '));
        switch (type) {
            case 'reference': {
                const table = element?.reference && element.reference !== 'null' ? element.reference : '';
                return table ? randomReference(table) : '';
            }
            case 'boolean': return 'true';
            case 'integer': case 'longint': return String(randomInt(1, 99));
            case 'decimal': case 'float': case 'currency': case 'price': return (randomInt(100, 99999) / 100).toFixed(2);
            case 'glide_date': return formatDate(new Date(), win.g_user_date_format);
            case 'glide_date_time': case 'due_date': return formatDate(new Date(), win.g_user_date_time_format);
            case 'email': return ('iau.test.' + number + '@example.com');
            case 'url': return ('https://example.com/iau-test-' + number);
            case 'ph_number': return ('+1 555 010' + randomInt(0, 9));
            case 'html': case 'translated_html': return ('<p>' + testText() + '</p>');
            case 'journal': case 'journal_input': return ('IAU test note ' + number);
            case 'glide_list': {
                // A list of references: one recent record, with its display value.
                const table = element?.reference && element.reference !== 'null' ? element.reference : '';
                return table ? (await randomReferenceWithDisplay(table)) || '' : '';
            }
            default: return testText();
        }
    }

    /**
     * Fills the empty mandatory fields of a classic form with test data. Never saves.
     * Two passes, because onChange scripts can clear dependent fields (a subcategory when
     * the category is set).
     * @returns {Promise<{ filled: string[], skipped: string[] }>}
     */
    async function fillMandatoryFields(win) {
        const form = win.g_form;
        const filled = new Set();
        const skipped = new Set();
        for (let pass = 0; pass < 2; pass++) {
            for (const name of emptyMandatoryFields(form, win)) {
                if (skipped.has(name)) continue;
                let value = '';
                try {
                    value = await testValueFor(form, win, name);
                } catch { /* no value */ }
                if (!value) {
                    skipped.add(name);
                    continue;
                }
                if (typeof value === 'object') {
                    form.setValue(name, value.value, value.displayValue);
                } else {
                    form.setValue(name, value);
                }
                filled.add(name);
            }
            await new Promise((resolve) => window.setTimeout(resolve, 400)); // let onChange scripts run
        }
        for (const name of emptyMandatoryFields(form, win)) skipped.add(name);
        for (const name of skipped) filled.delete(name);
        return { filled: [...filled], skipped: [...skipped] };
    }

    /** field.info: the details of a field of the form on this page, whatever kind of form it is. */
    async function showFieldInfoHere(fieldName) {
        const missing = (message) => state.palette?.view?.showError(message);
        const context = uiContext();
        if (context === 'portal') {
            if (!(await showPortalFieldInfo(fieldName))) missing('No field "' + fieldName + '" on this page.');
            return;
        }
        if (context === 'workspace') {
            const fields = [];
            forEachDeep(document, (element) => { if (element.getAttribute('context') === 'form' && element.getAttribute('name') === fieldName) fields.push(element); });
            // Other record tabs stay in the page, hidden.
            const field = fields.find((element) => element.getClientRects().length > 0) ?? fields[0];
            if (field) await showWorkspaceFieldInfo(field);
            else missing('No field "' + fieldName + '" on this form.');
            return;
        }
        if (findFormWindow()?.g_form) await showFieldInfo(fieldName);
        else missing('Open a form first.');
    }

    /**
     * Field details from the classic form (g_form), then the shared dialog.
     * @param {string} fieldName
     */
    async function showFieldInfo(fieldName) {
        const formWindow = findFormWindow();
        const form = formWindow?.g_form;
        if (!form || !fieldName) return;
        const element = typeof form.getGlideUIElement === 'function' ? form.getGlideUIElement(fieldName) : null;
        if (!element && !(form.elements ?? []).some((item) => item?.fieldName === fieldName)) {
            state.palette?.view?.showError(('No field "' + fieldName + '" on this form.'));
            return;
        }
        // GlideUIElement reports "null" (a string) for fields that are not references.
        const referenceTable = element?.reference && element.reference !== 'null' ? element.reference : '';
        await showFieldDetails({
            tableName: form.getTableName(),
            fieldName,
            label: form.getLabelOf(fieldName)?.split(CONFIG.separator)[0] ?? fieldName,
            type: element?.type,
            referenceTable,
            value: form.getValue(fieldName),
            displayValue: typeof form.getDisplayBox === 'function' && referenceTable ? form.getDisplayBox(fieldName)?.value : undefined,
            mandatory: typeof form.isMandatory === 'function' ? form.isMandatory(fieldName) : undefined,
            visible: typeof form.isVisible === 'function' ? form.isVisible(fieldName) : undefined,
            hasChoices: element?.type === 'choice' || !!form.getElement(fieldName)?.options
        });
    }

    /**
     * Field details from a Workspace form field component (context="form", name, label, value...).
     * @param {Element} element
     * @param {string} [tableName] Defaults to the table in the Workspace record URL.
     */
    async function showWorkspaceFieldInfo(element, tableName = getPageContext().table) {
        const fieldName = element?.getAttribute('name');
        if (!fieldName || !tableName) return;
        // Text fields keep their value on the inner input component.
        let inner = null;
        if (element.value === undefined) forEachDeep(element.shadowRoot ?? element, (child) => { if (!inner && child.getAttribute('name') === fieldName && child.value !== undefined) inner = child; });
        const choices = Array.isArray(element.choices) ? element.choices : null;
        await showFieldDetails({
            tableName,
            fieldName,
            label: withoutSuffix(element.label ?? fieldName, fieldName),
            type: element.type,
            referenceTable: element.referenceTable ?? '',
            value: element.value ?? inner?.value,
            displayValue: element.displayValue,
            mandatory: element.required === true || element.hasAttribute('required'),
            readOnly: element.readonly,
            hasChoices: !!choices
        });
    }

    /**
     * The field details dialog: what the page knows, then the dictionary (fields are often
     * defined on a parent table, as short_description on task).
     */
    async function showFieldDetails(info) {
        const { tableName, fieldName } = info;
        const dialog = replaceDialogContent(('Field ' + fieldName));
        const table = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-field-info': fieldName });
        const body = createElement('div', { class: 'sn-tn-body' });
        body.append(table);
        const links = createElement('div', { class: 'sn-tn-links' });
        dialog.append(createElement('div', { class: 'sn-tn-head' }, ('' + info.label + '  (' + (tableName ? tableName + '.' : '') + fieldName + ')')), body, links);
        const addRow = (label, value) => {
            if (value === undefined || value === null || value === '') return;
            const row = createElement('tr');
            row.append(createElement('th', {}, label), createElement('td', {}, String(value)));
            table.append(row);
        };

        addRow('Name', fieldName);
        addRow('Type', info.type);
        addRow('Reference', info.referenceTable);
        addRow('Value', info.value);
        addRow('Display value', info.displayValue);
        if (/condition/i.test(String(info.type ?? '')) && info.value) addRow('In words', describeQuery(info.value));
        addRow('Mandatory', info.mandatory);
        addRow('Visible', info.visible);
        addRow('Read only', info.readOnly);

        addFieldLinks(info, links);

        const bar = createElement('div', { class: 'sn-tn-bar' });
        const copyButton = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Copy name');
        const close = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Close');
        bar.append(copyButton, close);
        dialog.append(bar);
        copyButton.addEventListener('click', () => copyText(fieldName).then((copied) => showToast(copied ? 'Copied ' + fieldName : 'Copy was blocked by the browser.')));
        close.addEventListener('click', closePalette);
        close.focus();

        if (!tableName) return; // a catalog variable: no dictionary entry
        try {
            const hierarchy = await tableHierarchy(tableName);
            const entries = await queryTable('sys_dictionary', 'element=' + fieldName + '^nameIN' + hierarchy.join(','), 'max_length,internal_type,default_value,read_only,name,reference,use_reference_qualifier,reference_qual,reference_qual_condition,dynamic_ref_qual,choice', hierarchy.length, true);
            const entry = hierarchy.map((name) => entries.find((item) => item.name === name)).find(Boolean);
            if (entry) {
                addRow('Defined on', entry.name);
                if (!info.referenceTable) addRow('Reference', entry.reference);
                addRow('Max length', entry.max_length);
                addRow('Internal type', entry.internal_type);
                addRow('Default value', entry.default_value);
                addRow('Dictionary read only', entry.read_only);
                const qualifier = referenceQualifierText(entry);
                if (qualifier) addRow('Reference qualifier', qualifier);
                if (info.hasChoices || (entry.choice && entry.choice !== '0')) {
                    const choices = await queryTable('sys_choice', 'nameIN' + hierarchy.join(',') + '^element=' + fieldName + '^inactive=false^language=en^ORDERBYsequence', 'value,label,name', 60, true).catch(() => []);
                    const own = choices.filter((choice) => choice.name === tableName);
                    const shown = (own.length ? own : choices).map((choice) => choice.value + ' = ' + choice.label);
                    if (shown.length) addRow('Choices', shown.join(', ') + (shown.length >= 60 ? ', ...' : ''));
                }
            } else {
                addRow('Dictionary', 'No dictionary entry found');
            }
        } catch { /* dictionary details are optional */ }
        try {
            await addFieldScripts(dialog, body, tableName, fieldName);
        } catch { /* the scripts are optional */ }
    }

    /** The links of the field details: dictionary, overrides, choices, the referenced record, client scripts, uses and access. */
    function addFieldLinks(info, links) {
        const { tableName, fieldName } = info;
        const addLink = (label, href) => links.append(createElement('a', { href, target: '_blank', rel: 'noopener' }, label));
        for (const [label, href] of info.extraLinks ?? []) addLink(label, href);
        if (tableName) {
            addLink('Dictionary entry', ('/sys_dictionary_list.do?sysparm_query=' + encodeURIComponent(('element=' + fieldName))));
            addLink('Dictionary overrides', ('/sys_dictionary_override_list.do?sysparm_query=' + encodeURIComponent(('element=' + fieldName))));
            if (info.hasChoices) addLink('Choices', ('/sys_choice_list.do?sysparm_query=' + encodeURIComponent(('name=' + tableName + '^element=' + fieldName))));
        }
        if (info.referenceTable && SYS_ID_PATTERN.test(String(info.value ?? ''))) addLink('Open referenced record', ('/' + info.referenceTable + '.do?sys_id=' + info.value));
        if (tableName) addLink('Client scripts on this field', ('/sys_script_client_list.do?sysparm_query=' + encodeURIComponent(('table=' + tableName + '^field=' + fieldName))));
        if (tableName) addLink('Who uses this field', diagnosticsUrl('field', [tableName + '.' + fieldName], {}));
        if (tableName) {
            const access = createElement('a', { href: '#', 'data-sn-tn-access-link': fieldName }, 'Who can read or change it');
            access.addEventListener('click', (event) => {
                event.preventDefault();
                showAccessCheck({ table: tableName, sysId: getPageContext().sys_id, field: fieldName });
            });
            links.append(access);
        }
    }

    /** The reference qualifier of a dictionary entry (raw values), in words, or "". */
    function referenceQualifierText(entry) {
        const kind = entry.use_reference_qualifier;
        if (kind === 'advanced' && entry.reference_qual) return 'Advanced: ' + entry.reference_qual;
        if (kind === 'dynamic' && entry.dynamic_ref_qual) return 'Dynamic (sys_filter_option_dynamic ' + entry.dynamic_ref_qual + ')';
        if (entry.reference_qual_condition) return 'Simple: ' + describeQuery(entry.reference_qual_condition);
        if (entry.reference_qual) return entry.reference_qual;
        return '';
    }

    /**
     * Field details: the client scripts and UI policies that act on the field, on its table and
     * the tables it extends, each with a pencil pill to open it. onChange scripts on the field,
     * and other client scripts whose code names it; UI policies with an action on it.
     */
    async function addFieldScripts(dialog, body, tableName, fieldName) {
        if (!TABLE_NAME_PATTERN.test(fieldName)) return;
        const hierarchy = await tableHierarchy(tableName);
        const tables = hierarchy.join(',');
        // sys_script_client names its field column "field". An unknown column in a query is ignored
        // by the platform (every row matches), so the names here must be exact.
        const scriptFields = 'sys_id,name,type,table,field';
        const [onChange, naming, policyActions] = await Promise.all([
            queryTable('sys_script_client', 'tableIN' + tables + '^active=true^field=' + fieldName + '^ORDERBYname', scriptFields, 25),
            // Scripts whose code names the field ('caller_id' or "caller_id"): LIKE finds candidates,
            // the quotes are checked here, so caller_id_other or a comment do not count.
            queryTable('sys_script_client', 'tableIN' + tables + '^active=true^field!=' + fieldName + '^ORfieldISEMPTY^scriptLIKE' + fieldName + '^ORDERBYname', scriptFields + ',script', 50),
            queryTable('sys_ui_policy_action', 'ui_policy.tableIN' + tables + '^ui_policy.active=true^field=' + fieldName, 'ui_policy.sys_id,ui_policy.short_description,ui_policy.table,mandatory,visible,disabled', 25)
        ]);
        const quoted = new RegExp('([\'"])' + fieldName + '\\1');
        const unique = new Map();
        for (const script of [...(onChange ?? []), ...(naming ?? []).filter((script) => quoted.test(script.script ?? ''))]) unique.set(script.sys_id, script);
        const scripts = [...unique.values()];
        if (!body.isConnected) return; // the dialog was closed or moved on meanwhile
        const table = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-field-scripts': fieldName });
        const addItem = (kind, label, detail, id, recordTable) => {
            const row = createElement('tr');
            const cell = createElement('td', {}, label);
            cell.append(uiActionLink(id, { table: recordTable, label }));
            if (detail) cell.append(createElement('span', { class: 'sn-tn-detail' }, detail));
            row.append(createElement('th', {}, kind), cell);
            table.append(row);
        };
        for (const script of scripts) {
            addItem('Client script', script.name || '(no name)', [script.type, script.table !== tableName ? 'on ' + script.table : ''].filter(Boolean).join(', '), script.sys_id, 'sys_script_client');
        }
        const seen = new Set();
        for (const action of policyActions ?? []) {
            const id = action['ui_policy.sys_id'];
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const effects = [['mandatory', 'mandatory'], ['visible', 'visible'], ['disabled', 'read only']]
                .filter(([key]) => action[key] && action[key] !== 'Leave alone' && action[key] !== 'ignore')
                .map(([key, name]) => name + ': ' + action[key].toLowerCase());
            addItem('UI policy', action['ui_policy.short_description'] || '(no description)', effects.join(', '), id, 'sys_ui_policy');
        }
        const heading = createElement('div', { class: 'sn-tn-subhead' }, table.rows.length
            ? 'Client scripts and UI policies (' + table.rows.length + ')'
            : 'No client scripts or UI policies act on this field.');
        body.append(heading);
        if (table.rows.length) body.append(table);
    }

    /**
     * Workspaces: double-click a field label (technical names on) for the same details.
     * The click lands inside the field's shadow DOM, so the composed path is searched.
     */
    function bindWorkspaceFieldInfo() {
        document.addEventListener('dblclick', (event) => {
            if (uiContext() !== 'workspace' || !state.workspaceNames.active) return;
            const path = event.composedPath();
            const onLabel = path.some((node) => node instanceof Element && /(^|\s)now-form-field-label/.test(node.className ?? ''));
            if (!onLabel) return;
            const field = path.find((node) => node instanceof Element && node.getAttribute('context') === 'form' && node.getAttribute('name'));
            if (!field) return;
            event.preventDefault();
            showWorkspaceFieldInfo(field);
        }, true);
    }

    /** Double-click on a decorated label opens the field details. */
    function bindFieldInfoOnDoubleClick() {
        document.addEventListener('dblclick', (event) => {
            if (!state.decorationsActive || typeof g_form === 'undefined') return;
            const label = event.target instanceof Element ? event.target.closest('[data-sn-tn-label]') : null;
            if (!label) return;
            event.preventDefault();
            showFieldInfo(label.getAttribute('data-sn-tn-label'));
        });
        // Ctrl or Cmd + click on a technical name (label suffix, list column, choice value) copies it.
        document.addEventListener('click', (event) => {
            if (!state.decorationsActive || !(event.ctrlKey || event.metaKey)) return;
            const pill = event.target instanceof Element ? event.target.closest('[data-sn-tn-name]') : null;
            if (!pill) return;
            event.preventDefault();
            event.stopPropagation();
            const name = pill.getAttribute('data-sn-tn-name');
            copyText(name).then((copied) => showToast(copied ? 'Copied ' + name : 'Copy was blocked by the browser.'));
        }, true);
    }

    /* ====================================================================== *
     * 16. Service Portal: technical names and "fill" on portal forms
     *     Portal pages (Service Portal, Employee Center...) are AngularJS apps. Their forms
     *     (catalog items, record producers, the form widget) are spModel forms, reached from
     *     the scopes that offer getGlideForm(). The scope tree is walked through $$childHead,
     *     which works with Angular debug information turned off.
     * ====================================================================== */

    function portalRootScope() {
        try {
            return window.angular?.element(document.body).injector()?.get('$rootScope') ?? null;
        } catch {
            return null;
        }
    }

    /** @returns {object[]} The portal forms on this page (a catalog item, its variable sets, a record form). */
    function portalForms() {
        const forms = new Set();
        const visit = (scope) => {
            if (typeof scope.getGlideForm === 'function') {
                try {
                    const form = scope.getGlideForm();
                    if (form && typeof form.getFieldNames === 'function' && typeof form.getField === 'function') forms.add(form);
                } catch { /* scope being destroyed */ }
            }
            for (let child = scope.$$childHead; child; child = child.$$nextSibling) visit(child);
        };
        const root = portalRootScope();
        if (root) visit(root);
        return [...forms];
    }

    /** Layout-only variables: containers, labels, formatters. They hold no value and keep their labels. */
    const PORTAL_LAYOUT_TYPES = new Set(['container_start', 'container_end', 'container_split', 'formatter', 'label', 'macro', 'macro_with_label', 'ui_page', 'break', 'sc_multi_row', 'custom', 'custom_with_label', 'checkbox_container']);

    /** Each field of a portal form that holds a value: [name, field]. */
    function portalFields(form) {
        return (form.getFieldNames() ?? [])
            .map((name) => [name, form.getField(name)])
            .filter(([, field]) => field && !PORTAL_LAYOUT_TYPES.has(field.type));
    }

    /**
     * Field and variable names on portal labels, values on choices. The name is a pill, as on
     * classic forms: a CSS ::after rule draws it from an attribute on the label the portal
     * rendered (span#sp_field_label_<name>, or the text of a checkbox), so Angular's model
     * and the label text stay as they are. A field whose label is not found on the page gets
     * the name in its label text instead, once the page has drawn its labels (or at once for
     * forms passed in). Choice values are added to the choices' text, as in classic drop-downs.
     * @param {Array} [forms] The spModel forms; all forms on the page when left out.
     * @returns {number} How many fields changed.
     */
    function decoratePortalForms(forms) {
        const explicit = Array.isArray(forms);
        const list = explicit ? forms : portalForms();
        const names = state.portalNames;
        for (const label of names.labels) if (!label.isConnected) names.labels.delete(label);
        // Portals change page without reloading: forms that are gone need no names taken back.
        if (!explicit) names.fields = names.fields.filter((item) => list.includes(item.form));
        const labelsDrawn = explicit || Boolean(document.querySelector('[id^="sp_field_label_"], label.field-label'));
        let changed = 0;
        for (const form of list) {
            for (const [name, field] of portalFields(form)) {
                let touched = false;
                const labelNode = portalLabelNode(name);
                if (labelNode) {
                    if (labelNode.getAttribute('data-iau-pill') !== name) {
                        labelNode.setAttribute('data-iau-pill', name);
                        addPortalPillStyle();
                        state.portalNames.labels.add(labelNode);
                        touched = true;
                    }
                    // A name written into the text before the label was drawn: the pill shows it now.
                    if (hasSuffix(field.label, name)) {
                        form.setLabelOf(name, withoutSuffix(field.label, name));
                        touched = true;
                    }
                } else if (labelsDrawn && typeof field.label === 'string' && field.label && !hasSuffix(field.label, name)) {
                    form.setLabelOf(name, field.label + CONFIG.separator + name);
                    touched = true;
                }
                if (Array.isArray(field.choices) && field.choices.some((choice) => choice?.value && !hasSuffix(choice.label, choice.value))) {
                    field.choices = field.choices.map((choice) => (choice?.value && !hasSuffix(choice.label, choice.value)
                        ? { ...choice, label: ('' + (choice.label ?? choice.value) + CONFIG.separator + choice.value) }
                        : choice));
                    touched = true;
                }
                if (touched) {
                    if (!state.portalNames.fields.some((item) => item.form === form && item.name === name)) state.portalNames.fields.push({ form, name });
                    changed++;
                }
            }
        }
        state.portalNames.active = true;
        if (changed) portalRootScope()?.$applyAsync();
        return changed;
    }

    /** The rendered label text of a portal field or variable, or null when it is not drawn. */
    function portalLabelNode(name) {
        const byId = document.getElementById('sp_field_label_' + name);
        if (byId) return byId;
        const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(name) : name.replace(/["\\]/g, '\\$&');
        const label = document.querySelector('label > input[type="checkbox"][name="' + escaped + '"]')?.parentElement ?? null;
        // The checkbox text is a block span of its own: the pill goes there, on the same line as the text.
        return label?.querySelector(':scope > .boolean-control') ?? label;
    }

    const PORTAL_PILL_STYLE_ID = 'iau-portal-names-style';

    function addPortalPillStyle() {
        if (document.getElementById(PORTAL_PILL_STYLE_ID) || !document.head) return;
        const style = document.createElement('style');
        style.id = PORTAL_PILL_STYLE_ID;
        style.textContent = '[data-iau-pill]::after{content:attr(data-iau-pill);' + PILL_RULE + '}';
        document.head.appendChild(style);
    }

    /**
     * Widget names on portal pages: a pill above each widget with its id (or name), linking to the
     * widget editor. A widget's scope owns a "widget" object (child scopes inherit it, so only owners
     * count); its element is #x<instance sys_id>, or the first .v<widget sys_id>.
     * @returns {number} How many widgets got a pill.
     */
    const WIDGET_LAYER_ID = 'iau-widget-layer';

    /**
     * The widgets of the portal page: a widget's scope owns a "widget" object (child scopes
     * inherit it, so only owners count); its element is #x<instance sys_id>, or a .v<widget sys_id>.
     */
    function portalWidgets() {
        const root = portalRootScope();
        if (!root) return [];
        const found = [];
        const used = new Set();
        const visit = (scope) => {
            if (Object.prototype.hasOwnProperty.call(scope, 'widget') && scope.widget?.sys_id) {
                const widget = scope.widget;
                const element = (widget.rectangle_id && document.getElementById('x' + widget.rectangle_id))
                    || [...document.querySelectorAll('.v' + widget.sys_id)].find((node) => !used.has(node));
                if (element && !used.has(element)) {
                    used.add(element);
                    found.push({ widget, element });
                }
            }
            for (let child = scope.$$childHead; child; child = child.$$nextSibling) visit(child);
        };
        visit(root);
        return found;
    }

    /**
     * Links that float over portal elements: one layer of their own, placed over the page with
     * absolute positions, so nothing is inserted into the portal's layout and rows, columns and
     * flex containers are never changed. A link shows only while the pointer is over its element
     * (or the link).
     * @param {string} layerId
     * @param {string} label Accessible name of the layer.
     */
    function createHoverLinks(layerId, label) {
        let pillOf = new WeakMap();
        let elementOf = new WeakMap();
        let hovered = null;
        let bound = false;

        /** Display is set inline, as portal styles can override [hidden]. */
        const show = (pill, on) => {
            pill.hidden = !on;
            pill.style.display = on ? '' : 'none';
        };
        /** At the top right corner of its element, in window coordinates, inside the window. */
        const place = (pill) => {
            const element = elementOf.get(pill);
            const rect = element?.isConnected ? element.getBoundingClientRect() : null;
            if (!rect || rect.bottom < 0 || rect.top > window.innerHeight || rect.width <= 40) { show(pill, false); return; }
            pill.style.top = Math.max(0, rect.top) + 'px';
            pill.style.left = Math.min(window.innerWidth, Math.max(0, rect.right)) + 'px';
            show(pill, true);
        };
        const onHover = (event) => {
            if (!document.getElementById(layerId) || !(event.target instanceof Element)) return;
            if (event.target.closest('#' + layerId)) return; // on a link: keep it
            let pill = null;
            for (let node = event.target; node && !pill; node = node.parentElement) pill = pillOf.get(node) ?? null;
            if (pill === hovered) return;
            if (hovered) show(hovered, false);
            hovered = pill;
            if (pill && !pill.hasAttribute('data-iau-off')) place(pill);
        };
        const ensureLayer = () => {
            let layer = document.getElementById(layerId);
            if (layer) return layer;
            layer = createElement('div', { id: layerId, 'aria-label': label });
            // Fixed to the window and empty in size: it can never stretch the page or a scroll container.
            layer.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;overflow:visible;z-index:1030;pointer-events:none';
            document.body.append(layer);
            if (!bound) {
                bound = true;
                document.addEventListener('mouseover', onHover, { passive: true });
                // Any scroll (the page or a container inside it) moves the elements: follow them.
                window.addEventListener('scroll', () => { if (hovered?.isConnected) place(hovered); }, { capture: true, passive: true });
            }
            return layer;
        };

        return {
            /**
             * Brings the links in line with the elements on the page.
             * @param {Array<{ key: string, element: Element, create: () => HTMLElement }>} targets
             * @returns {number} How many elements have a link.
             */
            update(targets) {
                if (!document.body) return 0;
                injectStyles();
                const layer = ensureLayer();
                const pills = new Map([...layer.children].map((pill) => [pill.getAttribute('data-iau-widget-key'), pill]));
                const seen = new Set();
                let shown = 0;
                for (const { key, element, create } of targets) {
                    if (seen.has(key)) continue;
                    seen.add(key);
                    let pill = pills.get(key);
                    if (!pill) {
                        pill = create();
                        pill.setAttribute('data-iau-widget-key', key);
                        layer.append(pill);
                    }
                    pillOf.set(element, pill);
                    elementOf.set(pill, element);
                    const rect = element.getBoundingClientRect();
                    const visible = rect.width > 40 && rect.height > 8 && element.isConnected;
                    pill.toggleAttribute('data-iau-off', !visible);
                    if (pill === hovered && visible) place(pill); else show(pill, false);
                    if (visible) shown++;
                }
                for (const [key, pill] of pills) if (!seen.has(key)) pill.remove();
                return shown;
            },
            remove() {
                document.getElementById(layerId)?.remove();
                pillOf = new WeakMap();
                elementOf = new WeakMap();
                hovered = null;
            }
        };
    }

    const widgetLinks = createHoverLinks(WIDGET_LAYER_ID, 'Widget links (Instance Administrator Utilities)');

    /**
     * Widget links on portal pages (switch "Widget links in portals"): a small link to the widget
     * editor at the top right corner of the widget under the pointer.
     * @returns {number} How many widgets have a link.
     */
    function decoratePortalWidgets() {
        return widgetLinks.update(portalWidgets().map(({ widget, element }) => ({
            key: widget.rectangle_id || widget.sys_id,
            element,
            create: () => {
                const name = widget.id || widget.name || widget.sys_id;
                return createElement('a', {
                    class: 'sn-tn-pill iau-hover-pill iau-widget-pill',
                    href: '/sp_config?id=widget_editor&sys_id=' + widget.sys_id,
                    target: '_blank',
                    rel: 'noopener',
                    title: 'Widget ' + (widget.name || name) + (widget.id ? ' (' + widget.id + ')' : '') + ': open it in the widget editor',
                    'data-iau-widget-pill': name
                }, name + ' ↗');
            }
        })));
    }

    const removePortalWidgetNames = () => widgetLinks.remove();

    /* ---------- Catalog item links on portal pages ---------- */

    const ITEM_LAYER_ID = 'iau-item-layer';
    const ITEM_TITLE_CLASS = 'iau-item-pill';
    const itemLinks = createHoverLinks(ITEM_LAYER_ID, 'Catalog item links (Instance Administrator Utilities)');

    /** A link to the record of a catalog item; the base table's form opens the item's own class. */
    function catalogItemPill({ sysId, table = 'sc_cat_item', name = '' }, className) {
        return createElement('a', {
            class: 'sn-tn-pill ' + className,
            href: '/' + table + '.do?sys_id=' + sysId,
            target: '_blank',
            rel: 'noopener',
            title: (name ? name + ': open' : 'Open') + ' this catalog item in the backend to edit it',
            'data-iau-item': sysId
        }, table + ' ↗');
    }

    /** The catalog item, record producer or order guide the page shows, with the widget that draws it. */
    function portalPageItem() {
        for (const { widget, element } of portalWidgets()) {
            const item = widget.data?.sc_cat_item;
            if (!item || !SYS_ID_PATTERN.test(item.sys_id ?? '')) continue;
            const table = TABLE_NAME_PATTERN.test(item.sys_class_name ?? '') ? item.sys_class_name : 'sc_cat_item';
            return { sysId: item.sys_id, table, name: String(item.name ?? ''), element };
        }
        return null;
    }

    /** The catalog item a portal link opens, or ''. */
    function catalogItemOfLink(anchor) {
        const query = (anchor.getAttribute('href') ?? '').split('?')[1] ?? '';
        const params = new URLSearchParams(query);
        const id = params.get('sys_id') ?? '';
        return /^sc_cat_item(_guide)?$/.test(params.get('id') ?? '') && SYS_ID_PATTERN.test(id) ? id : '';
    }

    /**
     * Catalog item links (switch "Catalog item links in portals"): next to the title of the item
     * the page shows, and at the corner of the item under the pointer in lists of items.
     * @returns {number} How many links the page has.
     */
    function decoratePortalItems() {
        if (!document.body) return 0;
        injectStyles();
        const targets = [];
        const page = portalPageItem();
        const text = (node) => node.textContent.replace(/\s+/g, ' ').trim();
        const wanted = page ? page.name.replace(/\s+/g, ' ').trim() : '';
        let titlePill = document.querySelector('.' + ITEM_TITLE_CLASS);
        // Portals change page without reloading: a link of the item before goes.
        if (titlePill && titlePill.getAttribute('data-iau-item') !== page?.sysId) {
            titlePill.remove();
            titlePill = null;
        }
        if (page && !titlePill) {
            const title = [...page.element.querySelectorAll('h1, h2, h3')].find((node) => wanted && text(node) === wanted && node.getClientRects().length);
            if (title) {
                titlePill = catalogItemPill(page, ITEM_TITLE_CLASS);
                title.append(titlePill);
            } else {
                // A widget with a title of its own kind: the link floats at the widget's corner.
                targets.push({ key: 'page:' + page.sysId, element: page.element, create: () => catalogItemPill(page, 'iau-hover-pill') });
            }
        }
        const cards = new Set();
        for (const anchor of document.querySelectorAll('a[href*="sc_cat_item"]')) {
            const sysId = catalogItemOfLink(anchor);
            // The whole entry of the list: a card can have a second link ("View Details") in its footer.
            const card = anchor.closest('li, [role="listitem"]') ?? anchor.closest('.item-card, .panel, .card') ?? anchor;
            if (!sysId || cards.has(card)) continue;
            cards.add(card);
            targets.push({ key: sysId + ':' + cards.size, element: card, create: () => catalogItemPill({ sysId }, 'iau-hover-pill') });
        }
        return itemLinks.update(targets) + (titlePill ? 1 : 0);
    }

    function removePortalItemLinks() {
        itemLinks.remove();
        document.querySelectorAll('.' + ITEM_TITLE_CLASS).forEach((pill) => pill.remove());
    }

    /** Catalog item links follow their own switch. */
    function syncPortalItemLinks() {
        const on = uiContext() === 'portal' && featureOn('portalItemLinks');
        if (on && !state.portalItemsTimer) {
            state.portalItemsTimer = startTicker('portal catalog item links', decoratePortalItems, CONFIG.workspaceRefreshMs);
        } else if (!on && state.portalItemsTimer) {
            stopTicker(state.portalItemsTimer);
            state.portalItemsTimer = 0;
            removePortalItemLinks();
        }
    }

    /** Widget links follow their own switch, apart from the technical names. */
    function syncPortalWidgets() {
        const on = uiContext() === 'portal' && featureOn('portalWidgets');
        if (on && !state.portalWidgetsTimer) {
            state.portalWidgetsTimer = startTicker('portal widget links', decoratePortalWidgets, CONFIG.workspaceRefreshMs);
        } else if (!on && state.portalWidgetsTimer) {
            stopTicker(state.portalWidgetsTimer);
            state.portalWidgetsTimer = 0;
            removePortalWidgetNames();
        }
    }

    function removePortalDecorations() {
        removePortalWidgetNames();
        for (const label of state.portalNames.labels) label.removeAttribute('data-iau-pill');
        state.portalNames.labels.clear();
        document.getElementById(PORTAL_PILL_STYLE_ID)?.remove();
        for (const { form, name } of state.portalNames.fields) {
            const field = form.getField?.(name);
            if (!field) continue;
            if (hasSuffix(field.label, name)) form.setLabelOf(name, withoutSuffix(field.label, name));
            if (Array.isArray(field.choices)) {
                field.choices = field.choices.map((choice) => (choice?.value && hasSuffix(choice.label, choice.value)
                    ? { ...choice, label: withoutSuffix(choice.label, choice.value) }
                    : choice));
            }
        }
        state.portalNames.fields = [];
        state.portalNames.active = false;
        portalRootScope()?.$applyAsync();
    }

    /** The switch, or what "tn" chose on this page. */
    const portalNamesWanted = () => state.enabled.app && (state.portalNames.override ?? state.enabled.portal);

    /** The portal form that has a field, and the field. */
    function findPortalField(name) {
        for (const form of portalForms()) {
            try {
                const field = typeof form.hasField === 'function' && !form.hasField(name) ? null : form.getField(name);
                if (field) return { form, field };
            } catch { /* next form */ }
        }
        return null;
    }

    /**
     * Field details for a portal variable or field: what the portal form knows, a link to the
     * variable's definition on catalog items, and the dictionary on record forms.
     */
    async function showPortalFieldInfo(name) {
        const found = findPortalField(name);
        if (!found) return false;
        const { form, field } = found;
        const table = (typeof form.getTableName === 'function' && form.getTableName()) || '';
        const value = form.getValue(name);
        const links = [];
        if (field.sys_id && !table) links.push(['Variable definition', '/item_option_new.do?sys_id=' + field.sys_id]);
        const page = new URLSearchParams(window.location.search);
        if (!table && SYS_ID_PATTERN.test(page.get('sys_id') ?? '')) links.push(['Catalog item', '/sc_cat_item.do?sys_id=' + page.get('sys_id')]);
        await showFieldDetails({
            tableName: table,
            fieldName: name,
            label: withoutSuffix(field.label ?? name, name),
            type: field.type,
            referenceTable: field.refTable || field.ed?.reference || '',
            value,
            displayValue: typeof form.getDisplayValue === 'function' ? form.getDisplayValue(name) : undefined,
            mandatory: form.isMandatory(name),
            visible: form.isVisible(name),
            readOnly: form.isReadOnly(name),
            hasChoices: Array.isArray(field.choices),
            extraLinks: links
        });
        return true;
    }

    /** Portals: double-click a variable or field label for its details. */
    function bindPortalFieldInfo() {
        if (state.portalFieldInfoBound) return;
        state.portalFieldInfoBound = true;
        document.addEventListener('dblclick', (event) => {
            if (!isPortalPage() || !state.enabled.app) return;
            const label = event.target instanceof Element ? event.target.closest('label[for^="sp_formfield_"]') : null;
            if (!label) return;
            const name = label.getAttribute('for').slice('sp_formfield_'.length);
            event.preventDefault();
            showPortalFieldInfo(name);
        });
    }

    /** Portal pages change without reloading: new forms are decorated as they appear. */
    function syncPortalNames() {
        const names = state.portalNames;
        if (portalNamesWanted() && !names.timer) {
            names.timer = startTicker('portal names', decoratePortalForms, CONFIG.workspaceRefreshMs);
            bindPortalFieldInfo();
        } else if (!portalNamesWanted() && names.timer) {
            stopTicker(names.timer);
            names.timer = 0;
            if (names.active) removePortalDecorations();
        }
    }

    /** "tn" on a portal page: until the page reloads, whatever the switch says. */
    function togglePortalNames() {
        state.portalNames.override = !(state.portalNames.active || portalNamesWanted());
        syncPortalNames();
        return state.portalNames.override;
    }

    /** A date in the user's format ("dd.MM.yyyy", "MM/dd/yyyy HH:mm:ss"...), with the common tokens. */
    function formatDateLike(date, format) {
        const pad = (number) => String(number).padStart(2, '0');
        const hours = date.getHours();
        const hours12 = hours % 12 || 12;
        const tokens = {
            yyyy: String(date.getFullYear()), yy: pad(date.getFullYear() % 100), MM: pad(date.getMonth() + 1), M: String(date.getMonth() + 1), dd: pad(date.getDate()), d: String(date.getDate()),
            HH: pad(hours), H: String(hours), hh: pad(hours12), h: String(hours12), mm: pad(date.getMinutes()), ss: pad(date.getSeconds()), a: hours < 12 ? 'AM' : 'PM'
        };
        return String(format).replace(/yyyy|yy|MM|M|dd|d|HH|H|hh|h|mm|ss|a/g, (token) => tokens[token]);
    }

    /**
     * A test value for a portal field, by its type. Dates are now plus hoursAhead, so a later
     * date field (an end) comes after an earlier one (a start).
     * @returns {Promise<{ value: string, displayValue?: string } | null>} null when the field is left empty.
     */
    async function portalTestValue(field, hoursAhead = 0) {
        const when = new Date(Date.now() + hoursAhead * 3600000);
        const number = randomInt(100, 999);
        const choices = (Array.isArray(field.choices) ? field.choices : []).filter((choice) => choice?.value);
        switch (field.type) {
            case 'choice': case 'multiple_choice': case 'select_box': case 'radio':
                return choices.length ? { value: pickRandom(choices).value } : null;
            case 'boolean': case 'checkbox':
                return { value: 'true' };
            case 'reference': case 'glide_list': case 'list_collector': {
                const table = field.refTable || field.ed?.reference || field.table;
                const record = table ? await randomReferenceWithDisplay(table) : null;
                return record ? { value: record.value, displayValue: record.displayValue } : null;
            }
            case 'integer': case 'numericscale':
                return { value: String(randomInt(1, 99)) };
            case 'decimal': case 'float': case 'currency': case 'price':
                return { value: (randomInt(100, 99999) / 100).toFixed(2) };
            case 'glide_date':
                return { value: formatDateLike(when, window.g_user_date_format || 'yyyy-MM-dd') };
            case 'glide_date_time':
                return { value: formatDateLike(when, window.g_user_date_time_format || 'yyyy-MM-dd HH:mm:ss') };
            case 'email':
                return { value: 'iau.test.' + number + '@example.com' };
            case 'url':
                return { value: 'https://example.com/iau-test-' + number };
            case 'ip_addr':
                return { value: '10.0.0.' + randomInt(1, 254) };
            case 'html':
                return { value: '<p>' + testText() + '</p>' };
            case 'string': case 'textarea': case 'wide_single_line_text': case 'single_line_text': case 'multi_line_text': case 'masked': case 'duration': case '':
                return { value: field.type === 'duration' ? '1970-01-01 01:00:00' : testText() };
            default:
                return null;
        }
    }

    /* ---------- Multi-row variable sets ----------
     * A mandatory multi-row variable set gets one row: its value is a JSON array of rows, each an
     * object of variable name -> value, which is what the set's own "Add" dialog stores. Every
     * variable of the row gets a value that fits its type, so the row passes the set's own checks.
     */
    /** item_option_new.type -> the field type portalTestValue knows. Layout types are left out. */
    const VARIABLE_TYPES = Object.freeze({
        1: 'yes_no', 2: 'multi_line_text', 3: 'multiple_choice', 4: 'numericscale', 5: 'select_box', 6: 'single_line_text',
        7: 'checkbox', 8: 'reference', 9: 'glide_date', 10: 'glide_date_time', 16: 'wide_single_line_text', 18: 'lookup',
        21: 'list_collector', 22: 'lookup', 25: 'masked', 26: 'email', 29: 'duration', 31: 'reference'
    });
    const MULTI_ROW_EMPTY = /^\s*(\[\s*\])?\s*$/;

    /** @returns {Promise<Object<string, string>>} One row of test data for the variable set. */
    async function multiRowTestRow(setSysId) {
        const variables = await queryTable('item_option_new', 'variable_set=' + setSysId + '^active=true^ORDERBYorder',
            'sys_id,name,type,reference,lookup_table,lookup_value,list_table,default_value', 50, true);
        const row = {};
        for (const variable of variables ?? []) {
            const type = VARIABLE_TYPES[Number(variable.type)];
            if (!type || !variable.name) continue;
            let value;
            if (variable.default_value) value = variable.default_value;
            else if (type === 'yes_no') value = 'Yes';
            else if (type === 'multiple_choice' || type === 'select_box') {
                // Filter inactive choices here: an inactive= condition in the query drops every row of this table.
                const choices = await queryTable('question_choice', 'question=' + variable.sys_id, 'value,inactive', 50, true);
                const values = (choices ?? []).filter((choice) => String(choice.inactive) !== 'true').map((choice) => choice.value).filter(Boolean);
                value = values.length ? pickRandom(values) : null;
            } else if (type === 'lookup') {
                const rows = variable.lookup_table ? await queryTable(variable.lookup_table, (variable.lookup_value || 'sys_id') + 'ISNOTEMPTY', variable.lookup_value || 'sys_id', 25, true) : [];
                value = rows?.length ? pickRandom(rows)[variable.lookup_value || 'sys_id'] : null;
            } else {
                const refTable = type === 'list_collector' ? variable.list_table : Number(variable.type) === 31 ? 'sys_user' : variable.reference;
                value = (await portalTestValue({ type, refTable, choices: [] }))?.value ?? null;
            }
            if (value !== null && value !== undefined && value !== '') row[variable.name] = String(value);
        }
        return row;
    }

    /** Empty, visible, editable, mandatory multi-row variable sets of a portal form: [name, field]. */
    function emptyMandatoryMultiRowSets(form) {
        return (form.getFieldNames() ?? [])
            .map((name) => [name, form.getField(name)])
            .filter(([name, field]) => {
                if (field?.type !== 'sc_multi_row' || !field.sys_id) return false;
                try {
                    return form.isMandatory(name) && form.isVisible(name) && !form.isReadOnly(name) && MULTI_ROW_EMPTY.test(String(form.getValue(name) ?? ''));
                } catch {
                    return false;
                }
            });
    }

    /** Empty, visible, editable mandatory fields of a portal form. */
    function emptyMandatoryPortalFields(form) {
        return portalFields(form).filter(([name, field]) => {
            try {
                if (!form.isMandatory(name) || !form.isVisible(name) || form.isReadOnly(name)) return false;
                const value = form.getValue(name);
                return field.type === 'boolean' || field.type === 'checkbox' ? value !== 'true' : !value;
            } catch {
                return false;
            }
        });
    }

    /**
     * Fills the empty mandatory fields of the portal forms on this page. Never submits.
     * A choice can make more variables mandatory, sometimes only after a catalog client script
     * has asked the server, so passes go on until two in a row find nothing new (five at most).
     * @returns {Promise<{ filled: string[], skipped: string[] }>}
     */
    async function fillPortalForms(forms = portalForms()) {
        const filled = new Set();
        const skipped = new Set();
        let quietPasses = 0;
        let datesFilled = 0;
        for (let pass = 0; pass < 5 && quietPasses < 2; pass++) {
            let attempted = 0;
            for (const form of forms) {
                for (const [name, field] of emptyMandatoryMultiRowSets(form)) {
                    if (skipped.has(name)) continue;
                    attempted++;
                    let row = {};
                    try { row = await multiRowTestRow(field.sys_id); } catch { /* no row */ }
                    if (!Object.keys(row).length) {
                        skipped.add(name);
                        continue;
                    }
                    form.setValue(name, JSON.stringify([row]));
                    filled.add(name);
                }
                for (const [name, field] of emptyMandatoryPortalFields(form)) {
                    if (skipped.has(name)) continue;
                    attempted++;
                    let test = null;
                    const isDate = field.type === 'glide_date' || field.type === 'glide_date_time';
                    try {
                        test = await portalTestValue(field, isDate ? datesFilled + 1 : 0);
                    } catch { /* no value */ }
                    if (test && isDate) datesFilled++;
                    if (!test) {
                        skipped.add(name);
                        continue;
                    }
                    form.setValue(name, test.value, test.displayValue);
                    filled.add(name);
                }
            }
            quietPasses = attempted ? 0 : quietPasses + 1;
            portalRootScope()?.$applyAsync();
            await new Promise((resolve) => window.setTimeout(resolve, 600)); // let catalog client scripts and UI policies run
        }
        for (const form of forms) for (const [name] of [...emptyMandatoryPortalFields(form), ...emptyMandatoryMultiRowSets(form)]) skipped.add(name);
        for (const name of skipped) filled.delete(name);
        return { filled: [...filled], skipped: [...skipped] };
    }

    /* ====================================================================== *
     * 17. Record, form, list and debug tools, and the instance label
     * ====================================================================== */

    /* ---------- Format the script fields of a form (format) ----------
     * Runs the script editor's own Format Document on every script field of the classic form
     * (or the one named), so a whole record is tidied in one step. Nothing is saved.
     */
    async function formatScriptFields(fieldName = '') {
        const formWindow = findFormWindow();
        const editors = formWindow?.g_glideEditors ? Object.entries(formWindow.g_glideEditors) : [];
        const wanted = editors.filter(([id]) => !fieldName || id.split('.').pop() === fieldName);
        if (!wanted.length) {
            state.palette?.view?.showError(fieldName ? 'No script editor for "' + fieldName + '" on this form.' : 'This form has no script editor (open a script record, with syntax highlighting on).');
            return;
        }
        closePalette();
        const changed = [];
        const skipped = [];
        for (const [id, glideEditor] of wanted) {
            const editor = glideEditor?.editor;
            const name = id.split('.').pop();
            const action = typeof editor?.getAction === 'function' ? editor.getAction('editor.action.formatDocument') : null;
            if (!action || editor.getOption?.(formWindow.monaco?.editor?.EditorOption?.readOnly ?? -1) === true) { skipped.push(name); continue; }
            const before = editor.getValue();
            try { await action.run(); } catch { skipped.push(name); continue; }
            if (editor.getValue() !== before) changed.push(name);
        }
        showToast(changed.length ? 'Formatted ' + changed.join(', ') + '. Not saved.' + (skipped.length ? ' Skipped: ' + skipped.join(', ') + '.' : '')
            : 'Nothing to change' + (skipped.length ? ' (skipped: ' + skipped.join(', ') + ')' : '') + '.');
    }

    /* ---------- Related lists with their counts (rl) ----------
     * The related lists of this classic form, each with its number of records (counted on the
     * server, also for lists that are not loaded yet) shown in the dialog and on its tab.
     * Lists from a defined relationship (REL:) are counted only when the page has loaded them.
     */
    function relatedListsOf(formWindow) {
        const doc = formWindow.document;
        return [...doc.querySelectorAll('[tab_list_name_raw]')].map((node) => {
            const name = node.getAttribute('tab_list_name_raw') ?? '';
            const parts = name.split('.');
            const relationship = /^REL:/.test(parts[1] ?? '');
            return {
                node,
                name,
                caption: node.getAttribute('tab_caption') || name,
                table: relationship ? '' : parts[1] ?? '',
                field: relationship ? '' : parts.slice(2).join('.'),
                relationship
            };
        }).filter((list) => list.name);
    }

    async function showRelatedListCounts() {
        const formWindow = findFormWindow();
        const form = formWindow?.g_form;
        const sysId = form && typeof form.getUniqueValue === 'function' ? form.getUniqueValue() : '';
        if (!form || !SYS_ID_PATTERN.test(sysId ?? '')) {
            state.palette?.view?.showError('Open a saved record on a classic form first.');
            return;
        }
        const lists = relatedListsOf(formWindow);
        if (!lists.length) {
            state.palette?.view?.showError('This form shows no related lists.');
            return;
        }
        const dialog = replaceDialogContent('Related lists');
        const table = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-related': '1' });
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const close = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Close');
        bar.append(close);
        const body = createElement('div', { class: 'sn-tn-body' });
        body.append(table);
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Related lists of ' + form.getTableName()), body, bar);
        close.addEventListener('click', closePalette);
        close.focus();
        await Promise.all(lists.map(async (list) => {
            const row = createElement('tr', { 'data-sn-tn-related-list': list.name });
            const countCell = createElement('td', {}, '...');
            const nameCell = createElement('td', {}, list.table ? list.table + '.' + list.field : 'defined relationship');
            row.append(createElement('th', {}, list.caption), countCell, nameCell);
            table.append(row);
            let count = null;
            if (list.table && TABLE_NAME_PATTERN.test(list.table) && /^[a-z0-9_.]+$/i.test(list.field)) {
                try {
                    const stats = await requestJson('/api/now/stats/' + list.table + '?' + new URLSearchParams({ sysparm_count: 'true', sysparm_query: list.field + '=' + sysId }));
                    count = Number(stats?.stats?.count ?? 0);
                    const link = createElement('a', { href: '/' + list.table + '_list.do?sysparm_query=' + encodeURIComponent(list.field + '=' + sysId), target: '_blank', rel: 'noopener' }, 'open list');
                    nameCell.append(' ', link);
                } catch { /* no access to that table */ }
            } else {
                const loaded = formWindow.GlideLists2?.[list.name];
                if (loaded && loaded.totalRows !== undefined && loaded.listDiv) count = Number(loaded.grandTotalRows ?? loaded.totalRows);
            }
            countCell.textContent = count === null ? '?' : count.toLocaleString();
            // The count on the tab, too.
            const plain = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
            const caption = [...formWindow.document.querySelectorAll('.tabs2_tab .tab_caption_text')].find((node) => plain(node.textContent) === plain(list.caption));
            if (caption && count !== null && !caption.querySelector('[data-sn-tn-count]')) {
                const badge = createElement('span', { class: 'sn-tn-pill', 'data-sn-tn-count': '1' }, String(count));
                caption.append(badge);
                addUndo(badge, () => badge.remove());
            }
        }));
    }

    /* ---------- Catalog item details (cat.info) ----------
     * On a catalog item (portal or classic form): its variable sets, variables, catalog client
     * scripts and catalog UI policies, each with a pill to open its definition.
     */
    const VARIABLE_TYPE_NAMES = Object.freeze({ 1: 'Yes/No', 2: 'Multi-line text', 3: 'Multiple choice', 4: 'Numeric scale', 5: 'Select box', 6: 'Single-line text', 7: 'Checkbox', 8: 'Reference', 9: 'Date', 10: 'Date/time', 11: 'Label', 12: 'Break', 14: 'Custom', 15: 'UI page', 16: 'Wide single-line text', 17: 'Custom with label', 18: 'Lookup select box', 19: 'Container start', 20: 'Container end', 21: 'List collector', 22: 'Lookup multiple choice', 23: 'HTML', 24: 'Container split', 25: 'Masked', 26: 'Email', 27: 'URL', 28: 'IP address', 29: 'Duration', 31: 'Requested for', 32: 'Rich text label', 33: 'Attachment' });

    async function showCatalogItemInfo(context) {
        const itemId = context.sys_id;
        if (!/^sc_cat_item/.test(context.table ?? '') || !SYS_ID_PATTERN.test(itemId ?? '')) {
            state.palette?.view?.showError('Open a catalog item first (in a portal or its definition).');
            return;
        }
        const dialog = replaceDialogContent('Catalog item');
        const head = createElement('div', { class: 'sn-tn-head' }, 'Catalog item');
        const body = createElement('div', { class: 'sn-tn-body', 'data-sn-tn-cat-info': itemId }, 'Loading...');
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const close = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Close');
        bar.append(close);
        dialog.append(head, body, bar);
        close.addEventListener('click', closePalette);
        close.focus();
        try {
            const [item] = await queryTable('sc_cat_item', 'sys_id=' + itemId, 'sys_id,name,sys_class_name', 1, true);
            const sets = await queryTable('io_set_item', 'sc_cat_item=' + itemId + '^ORDERBYorder', 'variable_set,variable_set.title', 50, true);
            const setIds = (sets ?? []).map((row) => row.variable_set).filter((id) => SYS_ID_PATTERN.test(id ?? ''));
            const owners = (field, setField) => field + '=' + itemId + (setIds.length ? '^OR' + setField + 'IN' + setIds.join(',') : '');
            const [variables, scripts, policies] = await Promise.all([
                queryTable('item_option_new', owners('cat_item', 'variable_set') + '^ORDERBYorder', 'sys_id,name,question_text,type,mandatory,active,variable_set', 200, true),
                queryTable('catalog_script_client', owners('cat_item', 'variable_set') + '^ORDERBYname', 'sys_id,name,type,active,cat_variable,variable_set', 100, true),
                queryTable('catalog_ui_policy', owners('catalog_item', 'variable_set') + '^ORDERBYorder', 'sys_id,short_description,active,variable_set', 100, true)
            ]);
            if (!body.isConnected) return;
            const itemTable = item?.sys_class_name || 'sc_cat_item';
            head.textContent = shownText('Catalog item ' + (item?.name ?? itemId));
            const setTitle = new Map((sets ?? []).map((row) => [row.variable_set, row['variable_set.title'] || row.variable_set]));
            const table = createElement('table', { class: 'sn-tn-table' });
            const addRow = (kind, label, detail, id, recordTable, inactive) => {
                const row = createElement('tr', inactive ? { class: 'sn-tn-unused' } : {});
                const cell = createElement('td', {}, label);
                if (id) cell.append(uiActionLink(id, { table: recordTable, label }));
                if (detail) cell.append(createElement('span', { class: 'sn-tn-detail' }, detail));
                row.append(createElement('th', {}, kind), cell);
                table.append(row);
            };
            addRow('Item', item?.name ?? itemId, itemTable, itemId, itemTable);
            for (const id of setIds) addRow('Variable set', setTitle.get(id), '', id, 'item_option_new_set');
            const fromSet = (row) => (row.variable_set ? ' · set ' + (setTitle.get(row.variable_set) ?? row.variable_set) : '');
            for (const variable of variables ?? []) {
                addRow('Variable', variable.name || '(no name)', (variable.question_text ? variable.question_text + ' · ' : '') + (VARIABLE_TYPE_NAMES[variable.type] ?? 'type ' + variable.type) + (variable.mandatory === 'true' ? ' · mandatory' : '') + fromSet(variable), variable.sys_id, 'item_option_new', variable.active === 'false');
            }
            for (const script of scripts ?? []) addRow('Client script', script.name, script.type + (script.cat_variable ? ' · ' + script.cat_variable : '') + fromSet(script), script.sys_id, 'catalog_script_client', script.active === 'false');
            for (const policy of policies ?? []) addRow('UI policy', policy.short_description || '(no description)', fromSet(policy).replace(/^ · /, ''), policy.sys_id, 'catalog_ui_policy', policy.active === 'false');
            body.replaceChildren(table);
            const counts = createElement('div', { class: 'sn-tn-muted', style: 'margin-top:8px' }, (variables?.length ?? 0) + ' variables, ' + (scripts?.length ?? 0) + ' client scripts, ' + (policies?.length ?? 0) + ' UI policies. Inactive ones are dimmed.');
            body.append(counts);
        } catch (error) {
            body.textContent = shownText('Could not read the item: ' + error.message);
        }
    }

    /* ---------- Record details (rec.info) ---------- */

    const RECORD_INFO_FIELDS = ['sys_id', 'number', 'name', 'short_description', 'sys_class_name', 'sys_created_by', 'sys_created_on', 'sys_updated_by', 'sys_updated_on', 'sys_mod_count', 'sys_scope', 'sys_package', 'sys_update_name', 'sys_domain'];
    const RECORD_INFO_LABELS = Object.freeze({
        sys_id: 'sys_id', number: 'Number', name: 'Name', short_description: 'Short description', sys_class_name: 'Class',
        sys_created_by: 'Created by', sys_created_on: 'Created', sys_updated_by: 'Updated by', sys_updated_on: 'Updated',
        sys_mod_count: 'Updates', sys_scope: 'Application', sys_package: 'Package', sys_update_name: 'Update name', sys_domain: 'Domain'
    });

    /** A dialog with a two-column table and links; returns the parts to fill. */
    function showDetailsDialog(title, heading) {
        const dialog = replaceDialogContent(title);
        const table = createElement('table', { class: 'sn-tn-table' });
        const body = createElement('div', { class: 'sn-tn-body' });
        body.append(table);
        const links = createElement('div', { class: 'sn-tn-links' });
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const close = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Close');
        bar.append(close);
        /** Puts the dialog's own action first; Close is then the plain button. */
        const addAction = (button) => {
            close.classList.remove('primary');
            bar.prepend(button);
        };
        dialog.append(createElement('div', { class: 'sn-tn-head' }, heading), body, links, bar);
        close.addEventListener('click', closePalette);
        close.focus();
        const addRow = (label, value) => {
            if (value === undefined || value === null || value === '') return;
            const row = createElement('tr');
            row.append(createElement('th', {}, label), createElement('td', {}, String(value)));
            table.append(row);
        };
        const addLink = (label, href) => links.append(createElement('a', { href, target: '_blank', rel: 'noopener' }, label));
        return { dialog, table, addRow, addLink, addAction };
    }

    /** rec.info: what the platform keeps about the current record. */
    async function showRecordInfo(context) {
        if (!context.table || !context.sys_id) {
            state.palette?.view?.showError('Open a saved record first.');
            return;
        }
        const { table, sys_id: sysId } = context;
        const parts = showDetailsDialog('Record details', table + ' · ' + sysId);
        parts.table.setAttribute('data-sn-tn-record-info', table + ':' + sysId);
        parts.addLink('XML', '/' + table + '.do?XML&sys_id=' + sysId);
        parts.addLink('Versions', '/sys_update_version_list.do?sysparm_query=' + encodeURIComponent('name=' + table + '_' + sysId + '^ORDERBYDESCsys_recorded_at'));
        parts.addLink('Audit history', '/sys_audit_list.do?sysparm_query=' + encodeURIComponent('documentkey=' + sysId + '^ORDERBYDESCsys_created_on'));
        parts.addLink('Open in the Classic UI', '/' + table + '.do?sys_id=' + sysId);
        const copy = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Copy sys_id');
        parts.addAction(copy);
        copy.addEventListener('click', () => copyText(sysId).then((copied) => showToast(copied ? 'Copied sys_id: ' + sysId : 'Copy was blocked by the browser.')));
        try {
            const params = new URLSearchParams({ sysparm_display_value: 'all', sysparm_exclude_reference_link: 'true', sysparm_fields: RECORD_INFO_FIELDS.join(',') });
            const record = await requestJson('/api/now/table/' + encodeURIComponent(table) + '/' + sysId + '?' + params);
            for (const field of RECORD_INFO_FIELDS) {
                const item = record?.[field];
                if (!item) continue;
                // References and the class show both (Network (287e...)); dates and the rest show what the user sees.
                const both = item.value && item.display_value && item.display_value !== item.value && (SYS_ID_PATTERN.test(item.value) || field === 'sys_class_name');
                const shown = both ? item.display_value + ' (' + item.value + ')' : (item.display_value || item.value);
                parts.addRow(RECORD_INFO_LABELS[field], shown);
            }
        } catch (error) {
            parts.addRow('Details', 'Could not read the record: ' + error.message);
        }
    }

    /* ---------- Access check (access) ----------
     * Why a user can or cannot read or change a table, a record or a field. The server lists the
     * ACLs in the order the platform matches them and checks roles, "applies to" and conditions
     * for the user; scripts need the user's session, so they are reported, not run. For yourself,
     * the platform's own answer is shown too.
     */
    const ACCESS_OPERATIONS = Object.freeze(['read', 'write', 'create', 'delete']);
    const ACCESS_ANALYZER_URL = '/now/access-management/queries/params/selected-tab-index/0';
    const ACCESS_RESULT = Object.freeze({ passes: 'passes', fails: 'fails', depends: 'depends on a script or the user', 'does not apply': 'does not apply to this record' });

    /** One line for a verdict of the server (record or field level). */
    function accessVerdictText(decision, level) {
        if (!decision) return '';
        const on = decision.decidedBy ? ' (' + decision.decidedBy + ')' : '';
        return ({
            granted: 'Granted' + on,
            denied: 'Denied' + on + ': no ACL that decides passes, or a deny-unless ACL fails',
            depends: 'Depends on a script or a condition that uses the user' + on + '. Impersonate and use debug.security to see it run',
            'no ACL': 'No ACL matches the ' + level + ': the platform default applies (deny, with High Security)'
        })[decision.verdict] ?? decision.verdict;
    }

    async function showAccessCheck({ table, sysId = '', field = '', user = '', operation = 'read' } = {}) {
        if (!table || !TABLE_NAME_PATTERN.test(table)) {
            state.palette?.view?.showError('Open a form or list first.');
            return;
        }
        const dialog = replaceDialogContent('Access check');
        const form = createElement('form', { class: 'sn-tn-form', 'aria-label': 'Access check' });
        const userInput = createElement('input', { class: 'sn-tn-field', type: 'text', placeholder: 'User name or sys_id (empty: you)', 'aria-label': 'User', value: user });
        const operationSelect = createElement('select', { class: 'sn-tn-field', 'aria-label': 'Operation' });
        for (const name of ACCESS_OPERATIONS) operationSelect.append(createElement('option', { value: name }, name));
        operationSelect.value = ACCESS_OPERATIONS.includes(operation) ? operation : 'read';
        const fieldInput = createElement('input', { class: 'sn-tn-field', type: 'text', placeholder: 'Field (optional)', 'aria-label': 'Field', value: field });
        const run = createElement('button', { class: 'sn-tn-btn primary', type: 'submit' }, 'Check');
        form.append(userInput, operationSelect, fieldInput, run);
        const body = createElement('div', { class: 'sn-tn-body', 'data-sn-tn-access': table + (sysId ? ':' + sysId : '') });
        const links = createElement('div', { class: 'sn-tn-links' });
        const addLink = (label, href) => links.append(createElement('a', { href, target: '_blank', rel: 'noopener' }, label));
        addLink('Access Analyzer', ACCESS_ANALYZER_URL);
        addLink('ACLs of this table', '/sys_security_acl_list.do?sysparm_query=' + encodeURIComponent('nameSTARTSWITH' + table + '^ORname=*^ORnameSTARTSWITH*.'));
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const close = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Close');
        bar.append(close);
        close.addEventListener('click', closePalette);
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Access to ' + table + (sysId ? ' · ' + sysId : '')), form, body, links, bar);
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            renderAccessCheck(body, { table, sysId, user: userInput.value.trim(), operation: operationSelect.value, field: fieldInput.value.trim() });
        });
        userInput.focus();
        await renderAccessCheck(body, { table, sysId, user, operation: operationSelect.value, field });
    }

    /** The last check asked for in each dialog: a slower one before it must not replace its answer. */
    const latestAccessCheck = new WeakMap();

    async function renderAccessCheck(body, input) {
        latestAccessCheck.set(body, input);
        const outdated = () => !body.isConnected || latestAccessCheck.get(body) !== input;
        body.replaceChildren(createElement('p', { class: 'sn-tn-muted' }, 'Checking...'));
        if (input.field && !TABLE_NAME_PATTERN.test(input.field)) {
            body.replaceChildren(createElement('p', { class: 'sn-tn-foot err' }, 'The field name is not valid.'));
            return;
        }
        const params = new URLSearchParams({ table: input.table, operation: input.operation });
        if (input.sysId) params.set('sys_id', input.sysId);
        if (input.field) params.set('field', input.field);
        if (input.user) params.set('user', input.user);
        let result;
        try {
            result = await requestJson(CONFIG.restBase + '/access?' + params);
        } catch (error) {
            if (!outdated()) body.replaceChildren(createElement('p', { class: 'sn-tn-foot err' }, 'Could not check access: ' + error.message));
            return;
        }
        if (outdated()) return;
        const summary = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-access-summary': '' });
        const addRow = (label, value, verdict) => {
            const row = createElement('tr');
            const cell = createElement('td', verdict ? { class: 'sn-tn-verdict ' + verdict } : {}, value);
            row.append(createElement('th', {}, label), cell);
            summary.append(row);
            return row;
        };
        addRow('User', result.user.name + ' (' + result.user.userName + ')' + (result.userIsAdmin ? ', admin' : ''));
        addRow('Operation', result.operation + (result.sysId ? (result.recordFound ? ' on ' + (result.recordDisplay || result.sysId) : ' (record not found: conditions not checked)') : ' (no record: conditions not checked)'));
        addRow('Record', accessVerdictText(result.record, 'record'), result.record.verdict).setAttribute('data-sn-tn-verdict', 'record:' + result.record.verdict);
        if (result.field_level) addRow('Field ' + result.field, accessVerdictText(result.field_level, 'field'), result.field_level.verdict).setAttribute('data-sn-tn-verdict', 'field:' + result.field_level.verdict);
        if (result.actual) {
            const said = (value) => (value ? 'yes' : 'no');
            addRow('The platform says (you)', 'record: ' + said(result.actual.record) + (result.actual.field === undefined || result.actual.field === null ? '' : ', field: ' + said(result.actual.field)));
        }
        const parts = [summary];
        // What the check leaves out, in the server's words: before the ACLs, because it limits the verdict.
        for (const note of asList(result.notes)) parts.push(createElement('p', { class: 'sn-tn-foot', 'data-sn-tn-access-note': '' }, String(note)));

        const used = new Set([...result.record.allowAcls, ...result.record.denyAcls, ...(result.field_level ? [...result.field_level.allowAcls, ...result.field_level.denyAcls] : [])]);
        const acls = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-acls': '' });
        for (const acl of result.acls) {
            const row = createElement('tr', { class: used.has(acl.sysId) ? '' : 'sn-tn-unused', 'data-sn-tn-acl': acl.sysId });
            const cell = createElement('td', {}, acl.name);
            cell.append(uiActionLink(acl.sysId, { table: 'sys_security_acl', label: acl.name }));
            const detail = [
                acl.decision === 'deny' ? 'deny-unless' : '',
                'roles: ' + (acl.roles.length ? acl.roles.join(', ') + ' (' + acl.checks.roles + ')' : 'none'),
                acl.checks.appliesTo ? 'applies to: ' + acl.checks.appliesTo : '',
                acl.condition ? 'condition: ' + (acl.checks.conditionDependsOnUser && acl.checks.condition === 'unknown' ? 'uses the user, not checked here' : acl.checks.condition + (acl.checks.conditionDependsOnUser ? ', uses the user' : '')) : '',
                acl.hasScript ? 'script: ' + acl.checks.script : '',
                acl.adminOverrides && result.userIsAdmin ? 'admin overrides' : '',
                used.has(acl.sysId) ? '' : 'not used: a more specific ACL decides'
            ].filter(Boolean).join(' · ');
            cell.append(createElement('span', { class: 'sn-tn-detail' }, detail));
            row.append(createElement('th', {}, ACCESS_RESULT[acl.result] ?? acl.result), cell);
            acls.append(row);
        }
        parts.push(createElement('div', { class: 'sn-tn-subhead' }, result.acls.length ? 'ACLs for ' + result.operation + ' (' + result.acls.length + '), most specific first' : 'No ACL for ' + result.operation + ' matches.'));
        if (result.acls.length) parts.push(acls);

        if (result.queryRules.length) {
            const rules = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-query-rules': '' });
            for (const rule of result.queryRules) {
                const row = createElement('tr');
                const cell = createElement('td', {}, rule.name);
                cell.append(uiActionLink(rule.sysId, { table: 'sys_script', label: rule.name }));
                if (rule.table !== result.table) cell.append(createElement('span', { class: 'sn-tn-detail' }, 'on ' + rule.table));
                row.append(createElement('th', {}, 'Query rule'), cell);
                rules.append(row);
            }
            parts.push(createElement('div', { class: 'sn-tn-subhead' }, 'Query business rules can also hide records (' + result.queryRules.length + ')'), rules);
        }
        parts.push(createElement('p', { class: 'sn-tn-foot' }, 'Scripts and conditions that use the user run only in their session: use debug.security, then imp ' + (result.user.userName || '<user>') + ', and open the record.'));
        body.replaceChildren(...parts);
    }

    /* ---------- Administrator policy and audit log ----------
     * GET /config brings the policy: regulated mode and the commands an administrator turned
     * off. Those are not listed and do not run, whatever defines them (built-in, team, personal,
     * recorded keys). The server checks its own part again; this is the browser's part.
     */

    /** Off in regulated mode: they act as somebody else, run code or go around a form's controls. */
    const GUARDED_COMMANDS = new Set(['script', 'imp', 'imp.group', 'fill', 'form.show', 'form.edit', 'form.nomand', 'form.set', 'elevate']);
    /** Allowed in regulated mode, but only with an audit entry. */
    const AUDITED_COMMANDS = new Set(['list.copy', 'attach.paste', 'domain', 'tx.cancel']);
    /** Regulated, or not known yet: then the strict rule counts. */
    const auditMustSucceed = () => !state.server.loaded || state.server.policy.regulated;

    /** Why the policy stops a command, or null. */
    function policyProblem(cmd) {
        const { loaded, policy } = state.server;
        if (policy.disabledCommands.includes(cmd)) return cmd + ' is turned off by the administrator' + (policy.regulated ? ' (regulated mode).' : '.');
        if (!loaded && (GUARDED_COMMANDS.has(cmd) || AUDITED_COMMANDS.has(cmd))) return cmd + ' waits for the policy of this instance. Try again in a moment.';
        return null;
    }

    /**
     * Reports a browser action to the audit log.
     * @returns {Promise<boolean>} whether the action may go on: in regulated mode only when it was
     *     written; otherwise always, with a warning in the console.
     */
    async function audited(action, entry = {}) {
        try {
            await requestJson(CONFIG.restBase + '/audit', { method: 'POST', body: { action, ...entry } });
            return true;
        } catch (error) {
            if (!auditMustSucceed()) {
                log.warn('Not written to the audit log: ' + action, error);
                return true;
            }
            showToast('Stopped: the audit log could not be written (' + error.message + ').');
            return false;
        }
    }

    /* ---------- Releases page (releases, us.manage, us.check, audit.log) ---------- */

    const RELEASES_PATH = '/' + APP_SCOPE + '_releases.do';

    async function openReleases({ tab, check }, context, inNewTab) {
        const params = new URLSearchParams({ tab });
        if (check) {
            const onSet = context.table === 'sys_update_set' && context.sys_id;
            const id = onSet || (await loadHeaderContext()).updateSet.sysId;
            if (!SYS_ID_PATTERN.test(id ?? '')) {
                state.palette?.view?.showError('The current update set could not be read. Open an update set and run us.check there.');
                return;
            }
            params.set('check', id);
        }
        closePalette();
        navigateTo(RELEASES_PATH + '?' + params.toString(), { inNewTab });
    }

    /* ---------- Edit warning ----------
     * On a classic form of a configuration record: says when the record also has a change in
     * another open update set, or one by somebody else in this one. Two people changing the same
     * record in two update sets is what later becomes a preview collision.
     */
    const EDIT_WARNING_ID = 'iau-edit-warning';

    /** The changes worth a warning: by somebody else, or in another update set than the current one. */
    const otherOpenEdits = (updates, userName, currentSetId) => updates.filter((update) => update.sys_updated_by !== userName || update.update_set !== currentSetId);

    /** @returns {Promise<object[]>} the open changes of a record, newest first; none for data records */
    async function openEditsOf(table, sysId) {
        const [metadata] = await queryTable('sys_metadata', 'sys_id=' + sysId, 'sys_update_name', 1, true);
        if (!metadata?.sys_update_name) return [];
        return queryTable('sys_update_xml', 'name=' + sanitizeArgument(metadata.sys_update_name) + '^update_set.state=in progress^ORDERBYDESCsys_updated_on',
            'sys_id,sys_updated_by,sys_updated_on,update_set,update_set.name', 20, true);
    }

    async function showEditWarning() {
        const win = findFormWindow();
        if (!win || win !== window || document.getElementById(EDIT_WARNING_ID)) return;
        const context = getPageContext();
        if (!context.table || !context.sys_id) return;
        const updates = await openEditsOf(context.table, context.sys_id);
        if (!updates.length) return;
        const userName = window.g_user?.userName ?? window.NOW?.user?.name ?? '';
        const others = otherOpenEdits(updates, userName, (await loadHeaderContext()).updateSet.sysId);
        if (!others.length || !featureOn('editWarning') || document.getElementById(EDIT_WARNING_ID)) return;
        injectStyles();
        const banner = createElement('div', { id: EDIT_WARNING_ID, role: 'status', 'data-iau-edits': String(others.length) });
        banner.append(createElement('strong', {}, 'Also changed in an open update set: '));
        others.slice(0, 5).forEach((update, index) => {
            if (index) banner.append('; ');
            banner.append(createElement('a', { href: '/sys_update_xml.do?sys_id=' + update.sys_id, target: '_blank', rel: 'noopener' }, update['update_set.name'] || update.update_set));
            banner.append(createElement('span', {}, ' by ' + (update.sys_updated_by === userName ? 'you' : update.sys_updated_by) + ', ' + update.sys_updated_on + ' UTC'));
        });
        if (others.length > 5) banner.append(' and ' + (others.length - 5) + ' more');
        const close = createElement('button', { type: 'button', 'aria-label': 'Close this message' }, '×');
        close.addEventListener('click', () => banner.remove());
        banner.append(close);
        const messages = document.getElementById('output_messages');
        if (messages) {
            messages.before(banner);
        } else {
            document.body.prepend(banner);
        }
    }

    let editWarningAsked = false;
    /** Once per page, after the form is there; removed when the switch goes off. */
    function syncEditWarning() {
        if (!featureOn('editWarning')) {
            document.getElementById(EDIT_WARNING_ID)?.remove();
            editWarningAsked = false;
            return;
        }
        if (editWarningAsked || uiContext() !== 'classic' || isClassicShell()) return;
        editWarningAsked = true;
        const run = () => showEditWarning().catch((error) => log.warn('The edit warning could not be checked.', error));
        if (document.readyState === 'complete') {
            run();
        } else {
            window.addEventListener('load', run, { once: true });
        }
    }

    /* ---------- More list tools: extra columns and click to copy ---------- */

    const EXTRA_COLUMN_ATTR = 'data-iau-column';
    const EXTRA_COLUMN_LIMIT = 10;

    function removeExtraColumns(win) {
        const holder = win.__iauExtraColumns;
        if (!holder) return false;
        holder.observer?.disconnect();
        delete win.__iauExtraColumns;
        win.document.querySelectorAll('[' + EXTRA_COLUMN_ATTR + ']').forEach((cell) => cell.remove());
        win.document.querySelectorAll('[' + EXTRA_COLUMN_ATTR + '-span]').forEach((cell) => {
            cell.colSpan -= Number(cell.getAttribute(EXTRA_COLUMN_ATTR + '-span'));
            cell.removeAttribute(EXTRA_COLUMN_ATTR + '-span');
        });
        return true;
    }

    /** Draws the extra columns the list table does not have yet, from the values read so far. */
    function drawExtraColumns(win, table, holder) {
        const header = table?.tHead?.rows[0];
        if (!header) return;
        const make = (tag, field, text, attributes = {}) => {
            const cell = win.document.createElement(tag);
            cell.setAttribute(EXTRA_COLUMN_ATTR, field);
            Object.entries(attributes).forEach(([name, value]) => cell.setAttribute(name, value));
            cell.textContent = text;
            return cell;
        };
        const has = (row, field) => [...row.cells].some((cell) => cell.getAttribute(EXTRA_COLUMN_ATTR) === field);
        for (const [field, label] of holder.fields) {
            if (!has(header, field)) header.append(make('th', field, label, { class: 'text-align-left list_header_cell list_hdr', scope: 'col', name: field, glide_label: label, style: 'white-space:nowrap' }));
            [...table.tHead.rows].slice(1).forEach((row) => { if (!has(row, field)) row.append(make('td', field, '')); });
            for (const row of table.tBodies[0]?.rows ?? []) {
                const id = row.getAttribute('sys_id');
                if (SYS_ID_PATTERN.test(id ?? '')) {
                    const values = holder.values.get(id);
                    if (values && !has(row, field)) row.append(make('td', field, values[field] ?? '', { class: 'vt' }));
                } else if (row.cells.length === 1 && row.cells[0].colSpan > 1 && Number(row.cells[0].getAttribute(EXTRA_COLUMN_ATTR + '-span') ?? 0) < holder.fields.size) {
                    const cell = row.cells[0]; // a group or "No records" row spans the whole table
                    cell.colSpan += holder.fields.size - Number(cell.getAttribute(EXTRA_COLUMN_ATTR + '-span') ?? 0);
                    cell.setAttribute(EXTRA_COLUMN_ATTR + '-span', String(holder.fields.size));
                }
            }
        }
    }

    /** Reads the values of the rows on the page that are not known yet, then draws. */
    async function refreshExtraColumns(win) {
        const holder = win.__iauExtraColumns;
        const table = listTableOf(findList() ?? { win });
        if (!holder || !table) return;
        const missing = [...table.querySelectorAll('tr[sys_id]')].map((row) => row.getAttribute('sys_id')).filter((id) => SYS_ID_PATTERN.test(id) && !holder.values.has(id) && !holder.asked.has(id));
        missing.forEach((id) => holder.asked.add(id));
        for (let at = 0; at < missing.length; at += 100) {
            const part = missing.slice(at, at + 100);
            const rows = await queryTable(holder.table, 'sys_idIN' + part.join(','), ['sys_id', ...holder.fields.keys()].join(','), part.length);
            part.forEach((id) => holder.values.set(id, {})); // a row the user may not read stays empty
            rows.forEach((row) => holder.values.set(row.sys_id, row));
        }
        if (win.__iauExtraColumns === holder) drawExtraColumns(win, table, holder);
    }

    /** list.addcol: shows more fields on this list, on this page only; the saved layout stays. */
    async function addListColumns(args) {
        const found = findList();
        if (!found) {
            state.palette?.view?.showError('Open a classic list first.');
            return;
        }
        const { win, list } = found;
        const names = args.join(',').toLowerCase().split(',').map((name) => name.trim()).filter(Boolean);
        if (!names.length) {
            const removed = removeExtraColumns(win);
            if (!removed) {
                state.palette?.view?.showError('Type the fields to add: list.addcol sys_created_by caller_id.email');
                return;
            }
            closePalette();
            showToast('The added columns are gone.');
            return;
        }
        const table = (typeof list.getTableName === 'function' ? list.getTableName() : list.tableName) ?? '';
        const wrong = names.filter((name) => !/^[a-z0-9_]+(\.[a-z0-9_]+)*$/.test(name));
        const unknown = wrong.length ? wrong : await unknownFields(names.map((field) => ({ table, field })));
        if (unknown.length) {
            state.palette?.view?.showError('No such field on ' + table + ': ' + unknown.join(', ') + '.');
            return;
        }
        const fields = new Map(win.__iauExtraColumns?.fields ?? []);
        names.forEach((name) => fields.set(name, name));
        if (fields.size > EXTRA_COLUMN_LIMIT) {
            state.palette?.view?.showError('At most ' + EXTRA_COLUMN_LIMIT + ' added columns. Run list.addcol without fields to remove them.');
            return;
        }
        removeExtraColumns(win);
        const holder = { table, fields, values: new Map(), asked: new Set(), observer: null };
        win.__iauExtraColumns = holder;
        try {
            await refreshExtraColumns(win);
        } catch (error) {
            removeExtraColumns(win);
            state.palette?.view?.showError('The values could not be read: ' + error.message);
            return;
        }
        // Paging, sorting and filtering redraw the list in place: add the columns again.
        if (typeof win.MutationObserver === 'function') {
            holder.observer = new win.MutationObserver(() => {
                refreshExtraColumns(win).catch((error) => { removeExtraColumns(win); log.warn('The added columns could not be refreshed.', error); });
            });
            holder.observer.observe(win.document.body, { childList: true, subtree: true });
        }
        closePalette();
        showToast('Added ' + names.join(', ') + ' to this list, until you leave the page. Run list.addcol without fields to remove ' + (fields.size === 1 ? 'it.' : 'them.'));
    }

    /** list.click: while on, a click on a cell copies its text. Ctrl or Cmd + click works as usual. */
    function toggleCellCopy(found = findList()) {
        if (!found) return null;
        const doc = found.win.document;
        const holder = found.win.__iauCellCopy;
        if (holder) {
            doc.removeEventListener('click', holder.onClick, true);
            holder.style.remove();
            delete found.win.__iauCellCopy;
            return false;
        }
        const onClick = (event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey) return;
            const cell = event.target?.closest?.('table.list_table > tbody > tr[sys_id] > td.vt');
            if (!cell) return;
            event.preventDefault();
            event.stopPropagation();
            const text = cellText(cell).trim();
            if (!text || text === '(empty)') { showToast('That cell is empty.'); return; }
            copyText(text).then((copied) => showToast(copied ? 'Copied ' + shortText(text, 60) : 'Copy was blocked by the browser.'));
        };
        const style = doc.createElement('style');
        style.textContent = 'table.list_table>tbody>tr[sys_id]>td.vt,table.list_table>tbody>tr[sys_id]>td.vt a{cursor:copy!important}';
        doc.head.append(style);
        doc.addEventListener('click', onClick, true);
        found.win.__iauCellCopy = { onClick, style };
        return true;
    }

    /* ---------- Attachments: paste a screenshot, preview ---------- */

    const ATTACHMENT_PREVIEW_BYTES = 5 * 1024 * 1024;
    const ATTACHMENT_TEXT_CHARS = 20000;
    const IMAGE_TYPE_PATTERN = /^image\/(png|jpe?g|gif|webp|bmp)$/i;
    const TEXT_TYPE_PATTERN = /^(text\/|application\/(json|xml|javascript|x-yaml|sql))/i;

    /** What the preview can show: 'image', 'text' or null. Never as a page: a file could hold code. */
    function previewKind(contentType, bytes) {
        if (Number(bytes) > ATTACHMENT_PREVIEW_BYTES) return null;
        const type = String(contentType ?? '').split(';')[0].trim();
        return IMAGE_TYPE_PATTERN.test(type) ? 'image' : TEXT_TYPE_PATTERN.test(type) ? 'text' : null;
    }

    const sizeText = (bytes) => (bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? Math.round(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB');

    /** "screenshot-20260131-0915.png"; the extension follows the type. */
    function pastedFileName(type, date = new Date()) {
        const two = (number) => String(number).padStart(2, '0');
        const extension = { 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' }[type] ?? 'png';
        return 'screenshot-' + date.getFullYear() + two(date.getMonth() + 1) + two(date.getDate()) + '-' + two(date.getHours()) + two(date.getMinutes()) + two(date.getSeconds()) + '.' + extension;
    }

    function showAttachmentPaste(context) {
        if (!context.table || !context.sys_id) {
            state.palette?.view?.showError('Open a saved record first.');
            return;
        }
        const { dialog, addAction } = showDetailsDialog('Paste an attachment', 'Attach to this ' + context.table + ' record');
        const body = dialog.querySelector('.sn-tn-body');
        const target = createElement('input', { class: 'sn-tn-input', type: 'text', placeholder: 'Press Ctrl + V or Cmd + V to paste a screenshot or a file', 'aria-label': 'Paste here', 'data-sn-tn-paste': '1' });
        const name = createElement('input', { class: 'sn-tn-field', type: 'text', maxlength: '100', 'aria-label': 'File name', style: 'width:100%;box-sizing:border-box;margin-top:10px' });
        const shown = createElement('div', { style: 'margin-top:10px;text-align:center' });
        const status = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, 'Nothing is sent until you select Attach.');
        const attach = createElement('button', { class: 'sn-tn-btn primary', type: 'button', disabled: '' }, 'Attach');
        name.hidden = true;
        body.replaceChildren(target, name, shown);
        dialog.append(status);
        addAction(attach);
        let file = null;
        target.addEventListener('input', () => { target.value = ''; });
        dialog.addEventListener('paste', (event) => {
            if (event.target === name) return;
            const pasted = [...(event.clipboardData?.files ?? [])][0];
            event.preventDefault();
            if (!pasted) { status.textContent = 'The clipboard holds no image or file.'; return; }
            file = pasted;
            name.hidden = false;
            name.value = IMAGE_TYPE_PATTERN.test(pasted.type) && /^image\.\w+$/.test(pasted.name || 'image.png') ? pastedFileName(pasted.type) : pasted.name;
            shown.replaceChildren();
            if (previewKind(pasted.type, pasted.size) === 'image') {
                const image = createElement('img', { alt: 'Preview of the pasted image', style: 'max-width:100%;max-height:40vh' });
                image.src = URL.createObjectURL(pasted);
                image.addEventListener('load', () => URL.revokeObjectURL(image.src), { once: true });
                shown.append(image);
            }
            status.textContent = (pasted.type || 'unknown type') + ', ' + sizeText(pasted.size);
            attach.disabled = false;
            attach.focus();
        });
        attach.addEventListener('click', async () => {
            // eslint-disable-next-line no-control-regex -- control characters are what this removes
            const fileName = name.value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
            if (!file || !fileName) { status.textContent = 'Give the file a name.'; return; }
            attach.disabled = true;
            status.textContent = 'Attaching...';
            try {
                if (!(await audited('attachment.paste', { table: context.table, id: context.sys_id, label: fileName }))) { attach.disabled = false; return; }
                const params = new URLSearchParams({ table_name: context.table, table_sys_id: context.sys_id, file_name: fileName });
                await requestJson('/api/now/attachment/file?' + params, { method: 'POST', body: file, contentType: file.type || 'application/octet-stream' });
                closePalette();
                showToast('Attached ' + fileName + '. Reload the form to see it there.');
            } catch (error) {
                attach.disabled = false;
                status.textContent = shownText('Not attached: ' + error.message);
            }
        });
        target.focus();
    }

    async function showAttachments(context) {
        if (!context.table || !context.sys_id) {
            state.palette?.view?.showError('Open a saved record first.');
            return;
        }
        const files = await queryTable('sys_attachment', 'table_name=' + context.table + '^table_sys_id=' + context.sys_id + '^ORDERBYDESCsys_created_on', 'sys_id,file_name,content_type,size_bytes,sys_created_by,sys_created_on', 100, true);
        const { dialog, table } = showDetailsDialog('Attachments', files.length ? files.length + ' attachment' + (files.length === 1 ? '' : 's') : 'No attachments you can read on this record');
        const shown = createElement('div', { 'data-sn-tn-attachment': '1', 'aria-live': 'polite', style: 'margin-top:10px;max-height:46vh;overflow:auto' });
        dialog.querySelector('.sn-tn-body').append(shown);
        let latest = 0;
        for (const file of files) {
            const kind = previewKind(file.content_type, file.size_bytes);
            const row = createElement('tr');
            const cell = createElement('td');
            cell.append(createElement('a', { href: '/sys_attachment.do?sys_id=' + file.sys_id, target: '_blank', rel: 'noopener' }, file.file_name),
                createElement('span', { class: 'sn-tn-detail' }, file.content_type + ', ' + sizeText(Number(file.size_bytes)) + ', ' + file.sys_created_by + ', ' + file.sys_created_on + ' UTC'));
            const action = createElement('td', { style: 'text-align:right;white-space:nowrap' });
            if (kind) {
                const show = createElement('button', { class: 'sn-tn-btn', type: 'button', 'aria-label': 'Preview ' + file.file_name }, 'Preview');
                show.addEventListener('click', async () => {
                    const mine = ++latest;
                    shown.textContent = 'Loading...';
                    try {
                        const response = await fetch('/api/now/attachment/' + file.sys_id + '/file', { credentials: 'same-origin', headers: { 'X-UserToken': sessionToken() } });
                        if (!response.ok) throw new Error('HTTP ' + response.status);
                        const content = kind === 'image' ? await response.blob() : await response.text();
                        if (mine !== latest) return;
                        if (kind === 'image') {
                            const image = createElement('img', { alt: file.file_name, style: 'max-width:100%' });
                            image.src = URL.createObjectURL(content);
                            image.addEventListener('load', () => URL.revokeObjectURL(image.src), { once: true });
                            shown.replaceChildren(image);
                        } else {
                            shown.replaceChildren(createElement('pre', { class: 'sn-tn-diff', style: 'max-height:none' }, shortText(content, ATTACHMENT_TEXT_CHARS, '\n... (the first ' + ATTACHMENT_TEXT_CHARS + ' characters)')));
                        }
                    } catch (error) {
                        if (mine === latest) shown.textContent = shownText('No preview: ' + error.message);
                    }
                });
                action.append(show);
            }
            row.append(cell, action);
            table.append(row);
        }
    }

    /* ---------- One field of the record, also when it is not on the form (form.set) ---------- */

    const UNSETTABLE_TYPES = new Set(['journal', 'journal_input', 'journal_list', 'password', 'password2', 'glide_encrypted', 'GUID', 'collection', 'user_image', 'image']);

    async function showFieldEditor(context, args) {
        if (!context.table || !context.sys_id) {
            state.palette?.view?.showError('Open a saved record first.');
            return;
        }
        const field = String(args[0] ?? '').toLowerCase();
        if (!/^[a-z0-9_]+$/.test(field)) {
            state.palette?.view?.showError('Type the field name: form.set <field> [new value]');
            return;
        }
        const chain = await tableHierarchy(context.table);
        const [entry] = await queryTable('sys_dictionary', 'nameIN' + chain.join(',') + '^element=' + field, 'column_label,internal_type,reference,read_only', 1, true);
        if (!entry) { state.palette?.view?.showError('No field ' + field + ' on ' + context.table + '.'); return; }
        if (/^sys_/.test(field) || UNSETTABLE_TYPES.has(entry.internal_type)) { state.palette?.view?.showError(field + ' (' + entry.internal_type + ') cannot be set here.'); return; }
        const path = '/api/now/table/' + context.table + '/' + context.sys_id;
        const options = '?sysparm_display_value=all&sysparm_exclude_reference_link=true&sysparm_fields=' + field;
        const current = (await requestJson(path + options))?.[field];
        if (!current) { state.palette?.view?.showError('You may not read ' + field + ' of this record.'); return; }
        const { dialog, addRow, addAction } = showDetailsDialog('Set a field', (entry.column_label || field) + ' (' + field + ')');
        addRow('Record', context.table + ' ' + context.sys_id);
        addRow('Type', entry.internal_type + (entry.reference ? ' to ' + entry.reference : ''));
        addRow('Value now', current.value || '(empty)');
        if (current.display_value && current.display_value !== current.value) addRow('Shown as', current.display_value);
        const input = createElement('input', { class: 'sn-tn-input', type: 'text', 'aria-label': 'New value of ' + field, placeholder: entry.reference ? 'New value: a sys_id' : 'New value, as stored (empty clears it)' });
        input.value = args.slice(1).join(' ');
        const status = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, 'Saves at once on the server, with your access and the business rules of the table. Changes on the open form are not part of it.');
        dialog.querySelector('.sn-tn-body').after(input);
        dialog.append(status);
        const save = createElement('button', { class: 'sn-tn-btn danger', type: 'button' }, 'Save on the record');
        addAction(save);
        save.addEventListener('click', async () => {
            const wanted = input.value.trim();
            if (wanted === current.value) { status.textContent = 'That is the value it has.'; return; }
            save.disabled = true;
            status.textContent = 'Saving...';
            try {
                if (!(await audited('form.field_edit', { table: context.table, id: context.sys_id, label: field }))) { save.disabled = false; return; }
                const saved = (await requestJson(path + options, { method: 'PATCH', body: { [field]: wanted } }))?.[field];
                if (!saved || saved.value === current.value) {
                    save.disabled = false;
                    status.textContent = 'The server kept the old value: an ACL, a data policy or a business rule refused the change.';
                    return;
                }
                closePalette();
                showToast(field + ' is now ' + (saved.display_value || saved.value || '(empty)') + (saved.value === wanted ? '' : ' (changed by the server)') + '. Reload the form before you save it.');
            } catch (error) {
                save.disabled = false;
                status.textContent = shownText('Not saved: ' + error.message);
            }
        });
        input.focus();
    }

    /* ---------- Copy a record to a new form (rec.copy) ---------- */

    const COPY_URL_LIMIT = 6000;
    const NOT_COPIED_PATTERN = /^(sys_.*|number|opened_(at|by)|closed_(at|by)|resolved_(at|by)|close_.*|work_notes(_list)?|comments(_and_work_notes)?|upon_.*|activity_due|sla_due|made_sla|state|incident_state|hold_reason|stage|approval)$/;

    /**
     * The new-record URL with these values filled in. Values the URL cannot carry are left out.
     * @returns {{ url: string, copied: string[], left: string[] }}
     */
    function copyRecordUrl(table, values) {
        const left = [];
        const wanted = Object.entries(values).filter(([name, value]) => value !== '' && value !== null && value !== undefined && !NOT_COPIED_PATTERN.test(name));
        const kept = wanted.filter(([name, value]) => {
            if (!/[\^\n\r]/.test(String(value))) return true;
            left.push(name);
            return false;
        });
        const build = () => '/' + table + '.do?sys_id=-1&sysparm_query=' + encodeURIComponent(kept.map(([name, value]) => name + '=' + value).join('^'));
        while (kept.length && build().length > COPY_URL_LIMIT) {
            const longest = kept.reduce((best, item, index) => (String(item[1]).length > String(kept[best][1]).length ? index : best), 0);
            left.push(kept.splice(longest, 1)[0][0]);
        }
        return { url: build(), copied: kept.map(([name]) => name), left };
    }

    async function copyRecordToNew(context, inNewTab) {
        if (!context.table || !context.sys_id) {
            state.palette?.view?.showError('Open a saved record first.');
            return;
        }
        const form = findAnyForm()?.form;
        const values = {};
        let readOnly = [];
        if (form) {
            // A name with a dot shows a field of another record: a new form cannot take it.
            const names = formFieldNames(form).filter((name) => !name.includes('.'));
            readOnly = readOnlyFields(form, names);
            for (const name of names) {
                if (readOnly.includes(name)) continue;
                try { values[name] = form.getValue(name); } catch { /* a field without a value */ }
            }
        } else {
            Object.assign(values, await requestJson('/api/now/table/' + context.table + '/' + context.sys_id + '?sysparm_exclude_reference_link=true'));
        }
        const { url, copied, left } = copyRecordUrl(context.table, values);
        const skipped = readOnly.filter((name) => !NOT_COPIED_PATTERN.test(name));
        closePalette();
        navigateTo(url, { inNewTab });
        showToast('A new ' + context.table + ' form with ' + copied.length + ' value' + (copied.length === 1 ? '' : 's') + '. Nothing is saved until you submit it.'
            + (left.length ? ' Left out (too long or with line breaks): ' + left.join(', ') + '.' : '')
            + (skipped.length ? ' Left out (read-only): ' + skipped.join(', ') + '.' : ''));
    }

    /**
     * The fields the form does not let this user change. None when that is all of them: a closed
     * record is read-only as a whole, which says nothing about a new one.
     */
    function readOnlyFields(form, names) {
        const found = names.filter((name) => {
            try {
                return Boolean(typeof form.isDisabled === 'function' ? form.isDisabled(name) : form.isReadOnly(name));
            } catch {
                return false;
            }
        });
        return names.some((name) => !found.includes(name) && !NOT_COPIED_PATTERN.test(name)) ? found : [];
    }

    /* ---------- Live log of field changes (form.log) and g_scratchpad ---------- */

    const FORM_LOG_ID = 'iau-form-log';
    const FORM_LOG_INTERVAL_MS = 300;
    const FORM_LOG_ROWS = 200;
    const FORM_LOG_CSS = '#' + FORM_LOG_ID + '{position:fixed;right:16px;bottom:16px;top:auto;left:auto;transform:none;animation:none;width:min(420px,92vw);max-height:46vh;display:flex;flex-direction:column;padding:0;border-radius:14px;border:1px solid var(--tn-line);background:var(--tn-bg);color:var(--tn-fg);z-index:99999;font-size:13px}'
        + '#' + FORM_LOG_ID + ' header{display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--tn-line);font-weight:600}#' + FORM_LOG_ID + ' header span{flex:1}'
        + '#' + FORM_LOG_ID + ' ol{list-style:none;margin:0;padding:6px 12px;overflow:auto;font:12px/1.5 ui-monospace,Menlo,monospace}#' + FORM_LOG_ID + ' li{padding:3px 0;border-bottom:1px solid var(--tn-line);overflow-wrap:anywhere}'
        + '#' + FORM_LOG_ID + ' button{border:1px solid var(--tn-line);background:transparent;color:inherit;border-radius:980px;padding:2px 10px;font:inherit;cursor:pointer}#' + FORM_LOG_ID + ' button:focus-visible{outline:2px solid var(--tn-accent)}';

    /** Value and state (hidden, mandatory, read-only) of every field, for comparing. */
    function formSnapshot(form) {
        const ask = (test) => { try { return Boolean(test()); } catch { return false; } };
        return new Map(formFieldNames(form).map((name) => {
            let value = '';
            try { value = String(form.getValue(name) ?? ''); } catch { /* no value */ }
            return [name, {
                value,
                mandatory: ask(() => form.isMandatory(name)),
                visible: typeof form.isVisible === 'function' ? ask(() => form.isVisible(name)) : true,
                readOnly: ask(() => (typeof form.isDisabled === 'function' ? form.isDisabled(name) : form.isReadOnly(name)))
            }];
        }));
    }

    /** What changed between two snapshots, as lines: "state: 1 -> 2", "impact: now mandatory". */
    function snapshotChanges(before, now) {
        const lines = [];
        const quoted = (value) => (value === '' ? '(empty)' : shortText(value, 80));
        for (const [name, current] of now) {
            const old = before.get(name);
            if (!old) continue;
            if (old.value !== current.value) lines.push(name + ': ' + quoted(old.value) + ' -> ' + quoted(current.value));
            if (old.mandatory !== current.mandatory) lines.push(name + ': ' + (current.mandatory ? 'now mandatory' : 'no longer mandatory'));
            if (old.visible !== current.visible) lines.push(name + ': ' + (current.visible ? 'now shown' : 'now hidden'));
            if (old.readOnly !== current.readOnly) lines.push(name + ': ' + (current.readOnly ? 'now read-only' : 'now editable'));
        }
        return lines;
    }

    let formLogTimer = 0;
    function stopFormLog() {
        stopTicker(formLogTimer);
        formLogTimer = 0;
        document.getElementById(FORM_LOG_ID)?.remove();
    }

    /** @returns {boolean|null} true when it started, false when it stopped, null without a form */
    function toggleFormLog() {
        if (formLogTimer) { stopFormLog(); return false; }
        const found = findAnyForm();
        if (!found) return null;
        injectStyles();
        const panel = createElement('aside', { id: FORM_LOG_ID, class: 'sn-tn-toast', role: 'complementary', 'aria-label': 'Field changes', 'data-iau-theme': state.choices.theme });
        const style = createElement('style');
        style.textContent = FORM_LOG_CSS;
        const header = createElement('header');
        const copy = createElement('button', { type: 'button' }, 'Copy');
        const close = createElement('button', { type: 'button', 'aria-label': 'Stop the log' }, 'Stop');
        const list = createElement('ol', { role: 'log', 'aria-live': 'off' });
        header.append(createElement('span', {}, 'Field changes'), copy, close);
        list.append(createElement('li', {}, 'Watching ' + found.form.getTableName() + '. Change a field.'));
        panel.append(style, header, list);
        document.body.append(panel);
        close.addEventListener('click', stopFormLog);
        copy.addEventListener('click', () => copyText([...list.children].map((item) => item.textContent).join('\n')).then((copied) => showToast(copied ? 'Copied the log.' : 'Copy was blocked by the browser.')));
        let form = found.form;
        let before = formSnapshot(form);
        formLogTimer = startTicker('form.log', () => {
            let lines;
            const current = findAnyForm()?.form;
            if (!current) return; // the form is reloading
            if (current !== form) {
                form = current;
                lines = ['The form was loaded again: ' + form.getTableName()];
                before = formSnapshot(form);
            } else {
                const now = formSnapshot(form);
                lines = snapshotChanges(before, now);
                before = now;
            }
            const time = new Date().toLocaleTimeString([], { hour12: false });
            lines.forEach((line) => list.append(createElement('li', {}, time + '  ' + line)));
            while (list.children.length > FORM_LOG_ROWS) list.firstElementChild.remove();
            if (lines.length) list.scrollTop = list.scrollHeight;
        }, FORM_LOG_INTERVAL_MS);
        return true;
    }

    /** scratchpad: what display business rules handed to this form (g_scratchpad). */
    function showScratchpad() {
        const win = findFormWindow();
        const pad = win?.g_scratchpad;
        const names = pad && typeof pad === 'object' ? Object.keys(pad).filter((name) => typeof pad[name] !== 'function') : [];
        if (!names.length) {
            state.palette?.view?.showError(win ? 'g_scratchpad is empty on this form: no display business rule fills it.' : 'Open a classic form first.');
            return;
        }
        const { table } = showDetailsDialog('g_scratchpad', 'g_scratchpad: ' + names.length + ' value' + (names.length === 1 ? '' : 's'));
        table.setAttribute('data-sn-tn-scratchpad', String(names.length));
        for (const name of names.sort()) {
            let text;
            try { text = typeof pad[name] === 'object' ? JSON.stringify(pad[name], null, 2) : String(pad[name]); } catch { text = String(pad[name]); }
            const row = createElement('tr');
            const cell = createElement('td');
            cell.append(createElement('span', { style: 'white-space:pre-wrap' }, text));
            row.append(createElement('th', {}, name + ' (' + (pad[name] === null ? 'null' : typeof pad[name]) + ')'), cell);
            table.append(row);
        }
    }

    /* ---------- Impersonate a member of a group (imp.group) ---------- */

    function showGroupImpersonationPicker(initialText) {
        showListView({
            label: 'Impersonate a member of a group',
            placeholder: 'Search a group by name',
            initialText,
            debounceMs: CONFIG.pickerSearchDelayMs,
            getRows: async (text) => {
                const term = sanitizeArgument(text);
                if (term.length < 2) return [];
                const members = await queryTable('sys_user_grmember', 'group.active=true^group.nameLIKE' + term + '^user.active=true^ORDERBYgroup.name^ORDERBYuser.name', 'user.sys_id,user.name,user.user_name,group.name', 50);
                return members.filter((member) => member['user.sys_id']).map((member) => ({ cmd: member['user.user_name'], title: member['user.name'], detail: member['group.name'], sysId: member['user.sys_id'] }));
            },
            footerFor: (row) => 'Impersonate ' + row.title + ' (' + row.cmd + '), member of ' + row.detail,
            onRun: confirmImpersonation
        }).emptyMessage = 'Type at least 2 characters of a group name.';
    }

    /* ---------- Session: elevate a role, domain, language, my transactions ---------- */

    /** elevate: ServiceNow's own dialog, which knows the roles and may ask for a second factor. */
    async function openElevateDialog() {
        // Without a role to elevate to, that dialog shows one empty check box: say it instead.
        const page = await fetch('/elevated_role_dialog.do', { credentials: 'same-origin' }).then((response) => (response.ok ? response.text() : ''), () => '');
        const boxes = [...new DOMParser().parseFromString(page, 'text/html').querySelectorAll('input[name="elevated_role"]')];
        if (boxes.length && !boxes.some((box) => box.getAttribute('value'))) {
            state.palette?.view?.showError('Your user has no role to elevate to. An administrator grants them, for example security_admin.');
            return;
        }
        if (!(await audited('session.elevate', { label: 'opened the dialog' }))) return;
        const win = candidateWindows().find((candidate) => { try { return typeof candidate.GlideDialogWindow === 'function'; } catch { return false; } });
        closePalette();
        if (!win) {
            openInNewTab('/elevated_role_dialog.do');
            return;
        }
        const dialog = new win.GlideDialogWindow('elevated_role_dialog');
        dialog.setTitle('Elevate role');
        dialog.render();
    }

    /** The picker behind domain and lang: the platform's own list, then its own switch. */
    async function showSessionPicker({ label, placeholder, path, body, event, initialText }) {
        const result = await requestJson(path);
        const current = String(result?.current?.value ?? result?.current ?? '');
        const items = (result?.list ?? []).map((item) => ({ cmd: String(item.value), title: item.label, tag: String(item.value) === current ? 'current' : '' }));
        if (items.length < 2) {
            state.palette?.view?.showError('There is only one ' + label + ' here' + (items[0] ? ': ' + items[0].title : '') + '.');
            return;
        }
        showListView({
            label: 'Switch ' + label,
            placeholder,
            initialText,
            getRows: (text) => items.filter((item) => (item.title + ' ' + item.cmd).toLowerCase().includes(text.trim().toLowerCase())),
            footerFor: (row) => (row.tag ? row.title + ' is the current one.' : 'Switch to ' + row.title + ' and reload the page'),
            onRun: async (row) => {
                if (row.tag) return;
                try {
                    if (event && !(await audited(event, { label: row.title }))) return;
                    await requestJson(path, { method: 'PUT', body: body(row.cmd) });
                    (window.top ?? window).location.reload();
                } catch (error) {
                    state.palette?.view?.showError('Not switched: ' + error.message);
                }
            }
        });
    }

    async function cancelMyTransactions() {
        const running = await requestJson(PLATFORM_API.cancelTransactions + '&status=true');
        if (running?.status === 'complete') {
            closePalette();
            showToast('None of your transactions is running.');
            return;
        }
        showConfirmation({
            title: 'Cancel my transactions',
            message: 'Cancel what your session is running now? Work it has not finished is lost; what it already saved stays.',
            confirmLabel: 'Cancel them',
            onConfirm: async () => {
                closePalette();
                if (!(await audited('transaction.cancel'))) return;
                const answer = await requestJson(PLATFORM_API.cancelTransactions).catch((error) => ({ status: error.message }));
                showToast(String(answer?.status ?? 'Asked the instance to cancel them.'));
            }
        });
    }

    /* ---------- Add to update set (us.add) ----------
     * The current record, or the selected rows of a classic list, into the current update set,
     * through the app's global helper (GlideUpdateManager2 is global only). Asks first.
     */
    function recordsForUpdateSet(context) {
        if (context.table && context.sys_id) return { table: context.table, ids: [context.sys_id], selected: true };
        const found = findList();
        if (!found) return null;
        const { list } = found;
        const table = (typeof list.getTableName === 'function' ? list.getTableName() : list.tableName) ?? context.table;
        const { ids, selected } = listSysIds(found);
        return { table, ids, selected };
    }

    const UPDATE_SET_ADD_LIMIT = 100;

    async function confirmAddToUpdateSet(context) {
        if (!hasPowerAccess()) {
            state.palette?.view?.showError('us.add needs the ' + CONFIG.powerRole + ' role (and admin).');
            return;
        }
        if (state.server.updateSetHelper === false) {
            state.palette?.view?.showError('The global update set helper is not installed: run the installer again, or use Setup check in the documentation.');
            return;
        }
        const target = recordsForUpdateSet(context);
        if (!target || !target.table || !target.ids.length) {
            state.palette?.view?.showError('Open a record, or select rows in a classic list.');
            return;
        }
        if (!target.selected) {
            state.palette?.view?.showError('Select the rows to add first (the list has ' + target.ids.length + ' on this page).');
            return;
        }
        if (target.ids.length > UPDATE_SET_ADD_LIMIT) {
            state.palette?.view?.showError('At most ' + UPDATE_SET_ADD_LIMIT + ' records at a time.');
            return;
        }
        let updateSetName = 'the current update set';
        try {
            updateSetName = (await loadHeaderContext()).updateSet.name || updateSetName;
        } catch { /* the name is only shown */ }
        const count = target.ids.length + ' ' + target.table + ' record' + (target.ids.length === 1 ? '' : 's');
        const parts = showDetailsDialog('Add to update set', 'Add ' + count + ' to ' + updateSetName + '?');
        parts.dialog.setAttribute('data-sn-tn-us-add', target.table);
        parts.addRow('Update set', updateSetName);
        parts.addRow('Records', target.ids.length === 1 ? target.ids[0] : target.ids.length + ' selected rows');
        if (/^default$/i.test(updateSetName)) parts.addRow('Note', 'This is the Default update set. Switch to another one first (us.switch) unless that is what you want.');
        const add = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Add');
        parts.addAction(add);
        add.focus();
        add.addEventListener('click', async () => {
            add.disabled = true;
            try {
                const result = await requestJson(CONFIG.restBase + '/update_set_records', { method: 'POST', body: { table: target.table, sys_ids: target.ids } });
                closePalette();
                const sets = [...new Set(result.added.map((item) => item.updateSet?.name).filter(Boolean))];
                const onDefault = result.added.some((item) => item.updateSet?.isDefault);
                showToast('Added ' + result.added.length + ' record' + (result.added.length === 1 ? '' : 's') + (sets.length ? ' to ' + sets.join(', ') : '')
                    + (result.skipped.length ? '. Skipped ' + result.skipped.length + ': ' + result.skipped.map((item) => item.reason).filter((reason, index, all) => all.indexOf(reason) === index).join('; ') : '')
                    + (onDefault ? '. Note: that is the Default update set.' : '.'));
            } catch (error) {
                add.disabled = false;
                parts.addRow('Error', error.message);
            }
        });
    }

    /* ---------- Compare versions (diff) ----------
     * The versions the platform keeps of a configuration record (sys_update_version), each one
     * compared with the record as it is now, field by field. The full merge view is the
     * platform's own compare page.
     */
    const VERSION_LIMIT = 25;
    /** Fields every version changes, left out of the comparison. */
    const VERSION_IGNORED_FIELDS = new Set(['sys_updated_on', 'sys_updated_by', 'sys_mod_count', 'sys_created_on', 'sys_created_by', 'sys_update_name', 'sys_class_name', 'sys_id', 'sys_name', 'sys_package', 'sys_scope', 'sys_policy', 'sys_customer_update', 'sys_replace_on_upgrade']);
    const versionCompareUrl = (versionId) => '/merge_form_current_version.do?sysparm_version_id=' + versionId;
    /** The state arrives as its display value (Current, Previous). */
    const isCurrentVersion = (version) => /^current$/i.test(String(version.state ?? ''));

    /** The field values of a version payload (record_update XML): { field: value }. */
    function parseVersionPayload(payload) {
        const xml = new DOMParser().parseFromString(String(payload ?? ''), 'text/xml');
        const root = xml.documentElement;
        if (!root || root.nodeName === 'parsererror' || xml.getElementsByTagName('parsererror').length) return null;
        const recordElement = [...root.children].find((child) => child.hasAttribute('action')) ?? root.firstElementChild;
        if (!recordElement) return null;
        const values = {};
        for (const child of recordElement.children) values[child.nodeName] = child.textContent ?? '';
        return values;
    }

    /** Fields whose values differ between a version and the current record. */
    function versionDifferences(versionValues, currentValues) {
        const changes = [];
        for (const [name, value] of Object.entries(versionValues)) {
            if (VERSION_IGNORED_FIELDS.has(name) || !(name in currentValues)) continue;
            const now = currentValues[name] ?? '';
            const before = value ?? '';
            if (String(now).replace(/\r\n/g, '\n') !== String(before).replace(/\r\n/g, '\n')) changes.push({ field: name, before, now });
        }
        return changes;
    }

    /** Short text for one side of a change: whole for short values, the changed lines for long ones. */
    function describeChange(before, now) {
        const a = String(before).split('\n');
        const b = String(now).split('\n');
        if (a.length <= 3 && b.length <= 3 && before.length <= 300 && now.length <= 300) return { before: before || '(empty)', now: now || '(empty)' };
        let start = 0;
        while (start < a.length && start < b.length && a[start] === b[start]) start++;
        let endA = a.length - 1;
        let endB = b.length - 1;
        while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
        const changedLines = (lines, end) => lines.slice(start, Math.min(end + 1, start + 12)).join('\n') + (end + 1 - start > 12 ? '\n...' : '');
        const where = 'line ' + (start + 1) + ': ';
        return { before: where + (changedLines(a, endA) || '(removed)'), now: where + (changedLines(b, endB) || '(removed)') };
    }

    async function showVersionCompare(context) {
        if (!context.table || !context.sys_id) {
            state.palette?.view?.showError('Open a saved record first.');
            return;
        }
        const { table, sys_id: sysId } = context;
        const parts = showDetailsDialog('Compare versions', table + ' · ' + sysId);
        parts.table.setAttribute('data-sn-tn-versions', table + ':' + sysId);
        parts.addLink('Versions list', '/sys_update_version_list.do?sysparm_query=' + encodeURIComponent('name=' + table + '_' + sysId + '^ORDERBYDESCsys_recorded_at'));
        parts.addLink('Audit history', '/sys_audit_list.do?sysparm_query=' + encodeURIComponent('documentkey=' + sysId + '^ORDERBYDESCsys_created_on'));
        const changes = createElement('div', { 'data-sn-tn-version-changes': '' });
        parts.table.after(changes);
        let current;
        let versions;
        try {
            const raw = new URLSearchParams({ sysparm_display_value: 'false', sysparm_exclude_reference_link: 'true' });
            current = await requestJson('/api/now/table/' + encodeURIComponent(table) + '/' + sysId + '?' + raw);
            const updateName = current.sys_update_name || table + '_' + sysId;
            versions = await queryTable('sys_update_version', 'name=' + updateName + '^ORDERBYDESCsys_recorded_at', 'sys_id,sys_recorded_at,state,source,sys_created_by', VERSION_LIMIT);
        } catch (error) {
            parts.addRow('Error', 'Could not read the versions: ' + error.message);
            return;
        }
        if (!versions.length) {
            parts.addRow('Versions', 'None. Only configuration records (application files) keep versions; for data records, see the audit history.');
            return;
        }
        for (const version of versions) {
            const row = createElement('tr', { 'data-sn-tn-version': version.sys_id, tabindex: '0' });
            const cell = createElement('td', {}, version.sys_recorded_at + ' · ' + (version.sys_created_by || ''));
            cell.append(createElement('span', { class: 'sn-tn-detail' }, [version.state, version.source].filter(Boolean).join(' · ')));
            row.append(createElement('th', {}, isCurrentVersion(version) ? 'Current' : 'Version'), cell);
            row.addEventListener('click', () => pick(row, version));
            row.addEventListener('keydown', (event) => { if (event.key === 'Enter') pick(row, version); });
            parts.table.append(row);
        }
        // Start with the newest version that is not the current one.
        const first = versions.find((version) => !isCurrentVersion(version)) ?? versions[0];
        let latestPick = 0;
        await pick(parts.table.querySelector('[data-sn-tn-version="' + first.sys_id + '"]'), first);

        async function pick(row, version) {
            const mine = ++latestPick; // an older version that answers later must not replace this one
            const outdated = () => mine !== latestPick || !changes.isConnected;
            for (const other of parts.table.querySelectorAll('.sn-tn-picked')) other.classList.remove('sn-tn-picked');
            row?.classList.add('sn-tn-picked');
            changes.replaceChildren(createElement('p', { class: 'sn-tn-muted' }, 'Comparing...'));
            let values;
            try {
                const [full] = await queryTable('sys_update_version', 'sys_id=' + version.sys_id, 'payload', 1, true);
                values = parseVersionPayload(full?.payload);
            } catch (error) {
                if (!outdated()) changes.replaceChildren(createElement('p', { class: 'sn-tn-foot err' }, 'Could not read the version: ' + error.message));
                return;
            }
            if (outdated()) return;
            const open = createElement('a', { href: versionCompareUrl(version.sys_id), target: '_blank', rel: 'noopener' }, 'Open in the platform compare');
            if (!values) {
                changes.replaceChildren(createElement('p', { class: 'sn-tn-foot' }, 'This version has no field values to compare. '), open);
                return;
            }
            const differences = versionDifferences(values, current);
            const list = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-differences': String(differences.length) });
            for (const change of differences) {
                const shown = describeChange(change.before, change.now);
                const tr = createElement('tr', { 'data-sn-tn-difference': change.field });
                const td = createElement('td');
                td.append(createElement('span', { class: 'sn-tn-detail' }, 'This version:'), createElement('pre', { class: 'sn-tn-diff' }, shown.before),
                    createElement('span', { class: 'sn-tn-detail' }, 'Now:'), createElement('pre', { class: 'sn-tn-diff' }, shown.now));
                tr.append(createElement('th', {}, change.field), td);
                list.append(tr);
            }
            const heading = createElement('div', { class: 'sn-tn-subhead' }, differences.length
                ? differences.length + (differences.length === 1 ? ' field differs' : ' fields differ') + ' from the record now (' + version.sys_recorded_at + ')'
                : 'Same as the record now (' + version.sys_recorded_at + ')');
            changes.replaceChildren(heading, ...(differences.length ? [list] : []), createElement('div', { class: 'sn-tn-links' }));
            changes.lastChild.append(open);
        }
    }

    /* ---------- Form switches and values (classic and Workspace forms) ---------- */

    /**
     * The Workspace form's client-script API: the same g_form that client scripts get in a
     * Workspace (setDisplay, setReadOnly, setMandatory, getValue...). It is a property of the
     * sn-form-data-connected component; with several record tabs open, the one of the record in
     * the address bar, else the visible one. null when this release does not expose it.
     */
    function workspaceFormApi() {
        const forms = [];
        forEachDeep(document, (element) => {
            if (element.tagName === 'SN-FORM-DATA-CONNECTED' && typeof element.__clientScriptApi?.getFieldNames === 'function') forms.push(element);
        });
        if (!forms.length) return null;
        const context = getPageContext();
        // A component may lay out as display: contents; then its rendered children have the boxes.
        const visible = (element) => element.getClientRects().length > 0
            || [...(element.shadowRoot?.children ?? element.children)].some((child) => child.getClientRects().length > 0);
        const chosen = forms.find((element) => element.sysId === context.sys_id && element.table === context.table && visible(element))
            ?? forms.find((element) => element.sysId === context.sys_id && element.table === context.table)
            ?? forms.find(visible)
            ?? forms[0];
        return chosen.__clientScriptApi;
    }

    /** The open form's g_form: a classic form first, then a Workspace form. @returns {{form: object, workspace: boolean, win: Window}|null} */
    function findAnyForm() {
        const win = findFormWindow();
        if (win?.g_form) return { form: win.g_form, workspace: false, win };
        if (detectUiContext() !== 'workspace') return null;
        const api = workspaceFormApi();
        return api ? { form: api, workspace: true, win: window } : null;
    }

    /** The field names of a form, in form order. */
    const formFieldNames = (form) => (typeof form.getFieldNames === 'function' && !Array.isArray(form.elements)
        ? [...new Set(form.getFieldNames().filter(Boolean))]
        : [...new Set((form.elements ?? []).map((element) => element?.fieldName).filter(Boolean))]);

    /**
     * form.show, form.edit, form.nomand: changes the open classic form in the browser only, until
     * it reloads. The server still applies its own rules (ACLs, data policies) when it is saved.
     * @returns {string[]} The fields that changed.
     */
    function changeFormForDebugging(change) {
        const found = findAnyForm();
        if (!found) {
            state.palette?.view?.showError('Open a form first (classic or Workspace).');
            return [];
        }
        const { form, win, workspace } = found;
        const table = form.getTableName();
        const changed = [];
        for (const name of formFieldNames(form)) {
            try {
                if (change === 'show' && typeof form.isVisible === 'function' && !form.isVisible(name)) {
                    form.setDisplay(name, true);
                    changed.push(name);
                } else if (change === 'edit' && workspace) {
                    if (form.isReadOnly(name)) {
                        form.setReadOnly(name, false);
                        changed.push(name);
                    }
                } else if (change === 'edit') {
                    const control = form.getControl(name);
                    // g_form.isDisabled(name) is the read-only check of classic forms (g_form.isReadOnly takes an element and a control, not a name).
                    const readOnly = (typeof form.isDisabled === 'function' && control && form.isDisabled(name))
                        || (control && (control.readOnly || control.disabled || /(^|\s)readonly(\s|$)/.test(control.className ?? '') || control.getAttribute?.('writeaccess') === 'false'))
                        || win.document.getElementById('sys_readonly.' + table + '.' + name);
                    if (readOnly) {
                        form.setReadOnly(name, false);
                        changed.push(name);
                    }
                } else if (change === 'nomand' && form.isMandatory(name)) {
                    form.setMandatory(name, false);
                    changed.push(name);
                }
            } catch { /* a field the form cannot change */ }
        }
        const what = { show: ['Showed', 'hidden field'], edit: ['Made', 'read-only field'], nomand: ['Turned off mandatory on', 'field'] }[change];
        closePalette();
        if (!changed.length) {
            showToast('No ' + what[1].replace('field', 'fields') + ' to change on this form.');
        } else {
            showToast(what[0] + ' ' + changed.length + ' ' + what[1] + (changed.length === 1 ? '' : 's') + (change === 'edit' ? ' editable' : '') + ': ' + changed.join(', ') + '. Until the form reloads; the server still applies its own rules on save.');
        }
        return changed;
    }

    /** form.values: every field with its value and display value. Click a row to copy the value. */
    function showFormValues() {
        const form = findAnyForm()?.form;
        if (!form) {
            state.palette?.view?.showError('Open a form first (classic or Workspace).');
            return;
        }
        const rows = formFieldNames(form).map((name) => {
            let value = '';
            let display = '';
            try { value = form.getValue(name); } catch { /* no value */ }
            try { display = typeof form.getDisplayValue === 'function' ? form.getDisplayValue(name) : ''; } catch { /* no display value */ }
            let label = name;
            try { label = String(form.getLabelOf(name) ?? name).split(CONFIG.separator)[0]; } catch { /* no label */ }
            // The display value only adds something for a set field; choice labels may carry " | value".
            const shown = value ? withoutSuffix(String(display ?? ''), value) : '';
            return { name, label, value, display: shown && shown !== value ? shown : '' };
        }).sort((a, b) => a.label.localeCompare(b.label));
        const dialog = replaceDialogContent('Form values');
        const filter = createElement('input', { class: 'sn-tn-input', type: 'search', placeholder: 'Filter ' + rows.length + ' fields by name, label or value', 'aria-label': 'Filter fields' });
        const table = createElement('table', { class: 'sn-tn-table', 'data-sn-tn-form-values': form.getTableName() });
        const body = createElement('div', { class: 'sn-tn-body' });
        body.append(table);
        const foot = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, 'Click a row to copy its value.');
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Values on ' + form.getTableName() + ' · ' + rows.length + ' fields'), filter, body, foot);
        const render = () => {
            const text = filter.value.trim().toLowerCase();
            table.replaceChildren();
            const head = createElement('tr');
            head.append(createElement('th', {}, 'Field'), createElement('th', {}, 'Value'), createElement('th', {}, 'Display value'));
            table.append(head);
            for (const row of rows) {
                if (text && ![row.name, row.label, row.value, row.display].some((part) => String(part).toLowerCase().includes(text))) continue;
                const tr = createElement('tr', { 'data-sn-tn-field': row.name, tabindex: '0' });
                const nameCell = createElement('td', {}, row.label + ' ');
                nameCell.append(createElement('span', { class: 'sn-tn-pill' }, row.name));
                tr.append(nameCell, createElement('td', {}, row.value), createElement('td', {}, row.display));
                const copy = () => copyText(row.value).then((ok) => { foot.textContent = ok ? 'Copied the value of ' + row.name + '.' : 'Copy was blocked by the browser.'; });
                tr.addEventListener('click', copy);
                tr.addEventListener('keydown', (event) => { if (event.key === 'Enter') copy(); });
                table.append(tr);
            }
        };
        filter.addEventListener('input', render);
        render();
        filter.focus();
    }

    /* ---------- List tools (classic lists) ---------- */

    /** The first classic list behind the palette. */
    function findList() {
        for (const win of candidateWindows()) {
            try {
                const lists = win.GlideLists2 ? Object.values(win.GlideLists2).filter(Boolean) : [];
                if (lists.length) return { win, list: lists[0] };
            } catch { /* next window */ }
        }
        return null;
    }

    /** The sys_ids of the selected rows, or of every row on the page when none is selected. */
    function listSysIds(found) {
        const { win, list } = found;
        let checked = [];
        try { checked = String(typeof list.getChecked === 'function' ? list.getChecked() : '').split(',').filter((id) => SYS_ID_PATTERN.test(id)); } catch { /* no selection API */ }
        if (checked.length) return { ids: checked, selected: true };
        const rows = [...win.document.querySelectorAll('tr[sys_id]')].map((row) => row.getAttribute('sys_id')).filter((id) => SYS_ID_PATTERN.test(id));
        return { ids: [...new Set(rows)], selected: false };
    }

    function copyListSysIds() {
        const found = findList();
        if (!found) {
            state.palette?.view?.showError('Open a classic list first.');
            return undefined;
        }
        const { ids, selected } = listSysIds(found);
        if (!ids.length) {
            state.palette?.view?.showError('The list shows no records.');
            return undefined;
        }
        return copyText(ids.join(',')).then((copied) => {
            closePalette();
            showToast(copied ? 'Copied ' + ids.length + ' sys_id' + (ids.length === 1 ? '' : 's') + (selected ? ' of the selected rows.' : ' (every row on this page; select rows to copy only those).') : 'Copy was blocked by the browser.');
        });
    }

    /* ---------- sys_id column (list.sysidcol) ----------
     * Classic lists show only the columns of their list layout and ignore column parameters in the
     * URL, so the column is added on the page: each row already carries its sys_id. Nothing is
     * saved. Running the command again removes it; paging, sorting and filtering keep it.
     */
    const SYS_ID_COLUMN_ATTR = 'data-iau-sysid-col';

    /** The table element of a classic list, by its list id. */
    function listTableOf({ win, list }) {
        const byId = list?.listID ? win.document.getElementById(list.listID + '_table') : null;
        return byId ?? win.document.querySelector('table.list_table[id$="_table"]');
    }

    /** Adds the sys_id column to a list table that does not have it yet; returns the rows done. */
    function addSysIdColumn(table) {
        if (!table?.tHead?.rows.length || table.querySelector('th[' + SYS_ID_COLUMN_ATTR + ']')) return 0;
        const header = table.tHead.rows[0];
        // After the info column ("search"), or after the checkbox column when there is none.
        const anchor = [...header.cells].findIndex((cell) => cell.getAttribute('name') === 'search');
        const at = (anchor === -1 ? 0 : anchor) + 1;
        const doc = table.ownerDocument;
        const make = (tag, attrs, text = '') => {
            const cell = doc.createElement(tag);
            cell.setAttribute(SYS_ID_COLUMN_ATTR, '');
            for (const [name, value] of Object.entries(attrs)) cell.setAttribute(name, value);
            cell.textContent = text;
            return cell;
        };
        const insertAt = (row, cell) => row.insertBefore(cell, row.cells[at] ?? null);
        insertAt(header, make('th', { class: 'text-align-left list_header_cell list_hdr', scope: 'col', name: 'sys_id', style: 'white-space:nowrap' }, 'sys_id'));
        for (const row of [...table.tHead.rows].slice(1)) {
            if (row.cells.length >= at) insertAt(row, make('td', { class: row.cells[0]?.className ?? '' }));
        }
        let done = 0;
        for (const row of table.tBodies[0]?.rows ?? []) {
            const id = row.getAttribute('sys_id');
            if (id && SYS_ID_PATTERN.test(id)) {
                insertAt(row, make('td', {
                    class: 'vt',
                    title: 'Click to copy',
                    style: 'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;white-space:nowrap;cursor:copy;user-select:all'
                }, id));
                done++;
            } else if (row.cells.length === 1 && row.cells[0].colSpan > 1) {
                // A group or "No records" row spans the whole table.
                row.cells[0].colSpan += 1;
                row.cells[0].setAttribute(SYS_ID_COLUMN_ATTR + '-span', '');
            }
        }
        return done;
    }

    function removeSysIdColumn(doc) {
        doc.querySelectorAll('[' + SYS_ID_COLUMN_ATTR + ']').forEach((cell) => cell.remove());
        doc.querySelectorAll('[' + SYS_ID_COLUMN_ATTR + '-span]').forEach((cell) => {
            cell.colSpan -= 1;
            cell.removeAttribute(SYS_ID_COLUMN_ATTR + '-span');
        });
    }

    /**
     * Shows or hides a sys_id column on the classic list of this page.
     * @returns {{ shown: boolean, rows: number } | null} null when there is no classic list
     */
    function toggleSysIdColumn(found = findList()) {
        if (!found) return null;
        const { win } = found;
        const doc = win.document;
        const holder = win.__iauSysIdColumn;
        if (holder) {
            holder.observer?.disconnect();
            doc.removeEventListener('click', holder.onClick, true);
            delete win.__iauSysIdColumn;
            removeSysIdColumn(doc);
            return { shown: false, rows: 0 };
        }
        const rows = addSysIdColumn(listTableOf(found));
        const onClick = (event) => {
            const cell = event.target?.closest?.('td[' + SYS_ID_COLUMN_ATTR + ']');
            if (!cell?.textContent) return;
            event.stopPropagation();
            copyText(cell.textContent).then((ok) => ok !== false && showToast('Copied ' + cell.textContent));
        };
        doc.addEventListener('click', onClick, true);
        // Paging, sorting and filtering redraw the list in place: add the column again.
        const observer = typeof win.MutationObserver === 'function' ? new win.MutationObserver(() => {
            const current = findList();
            if (current?.win === win) addSysIdColumn(listTableOf(current));
        }) : null;
        observer?.observe(doc.body, { childList: true, subtree: true });
        win.__iauSysIdColumn = { observer, onClick };
        return { shown: true, rows };
    }

    function runSysIdColumn() {
        const result = toggleSysIdColumn();
        if (!result) {
            state.palette?.view?.showError('Open a classic list first.');
            return;
        }
        closePalette();
        showToast(result.shown ? ('sys_id column shown (' + result.rows + ' rows). Run list.sysidcol again to hide it.') : 'sys_id column hidden.');
    }

    /* ---------- Copy list cells (list.copy) ----------
     * The rows of this page of the list (or the selected rows) as TSV for spreadsheets, CSV or a
     * Markdown table. Options: "csv", "md", "labels" (column labels in place of field names),
     * "id" (a sys_id column), "all" (every record of the list's filter, read from the server),
     * and field names to copy only those columns.
     */
    const LIST_COPY_FORMATS = Object.freeze(['tsv', 'csv', 'md']);
    const LIST_COPY_ALL_LIMIT = 5000;
    const LIST_COPY_PAGE_SIZE = 500;

    /** What the app itself puts inside list cells. */
    const OWN_CELL_CONTENT = '[data-sn-tn-loglinks], .sn-tn-colname, .sn-tn-tablelink, .iau-ua-link';

    /** The text of a list cell as ServiceNow shows it, without the app's own links. */
    function cellText(cell) {
        if (!cell.querySelector?.(OWN_CELL_CONTENT)) return cell.innerText ?? cell.textContent ?? '';
        const copy = cell.cloneNode(true);
        copy.querySelectorAll(OWN_CELL_CONTENT).forEach((node) => node.remove());
        return copy.textContent ?? '';
    }

    /**
     * A cell that a spreadsheet would run as a formula gets a "'" in front, so it stays text: the
     * values come from records that anybody may have written. Plain signed numbers stay numbers.
     * Quotes at the start count too: a paste of tab-separated text drops them.
     */
    const spreadsheetSafe = (value) => (/^"*[=+\-@\t\r]/.test(value) && !/^[+-]?\d+(?:[.,]\d+)*$/.test(value) ? "'" + value : value);

    /** The list's columns and rows as text, read from the page. */
    function listCells(found, { selectedOnly = true } = {}) {
        const { win } = found;
        const table = win.document.querySelector('table.list_table[id$="_table"]');
        if (!table) return null;
        const headers = [...table.querySelectorAll(':scope > thead > tr:first-child > th')];
        const columns = headers.map((th, index) => ({
            index,
            name: th.getAttribute('name') ?? '',
            label: (th.getAttribute('glide_label') || th.innerText || '').split(CONFIG.separator)[0].trim()
        })).filter((column) => column.name && column.name !== 'search' && headers[column.index].classList.contains('list_header_cell'));
        const chosen = selectedOnly ? listSysIds(found) : { ids: [], selected: false };
        const pick = chosen.selected ? new Set(chosen.ids) : null;
        const rows = [...table.querySelectorAll(':scope > tbody > tr[sys_id]')]
            .filter((row) => !pick || pick.has(row.getAttribute('sys_id')))
            .map((row) => ({
                sysId: row.getAttribute('sys_id'),
                cells: [...row.children].map((cell) => {
                    const text = cellText(cell).replace(/\s+/g, ' ').trim();
                    return text === '(empty)' ? '' : text;
                })
            }));
        return { columns, rows, selected: Boolean(pick) };
    }

    /**
     * @param {{ columns: {index: number, name: string, label: string}[], rows: {sysId: string, cells: string[]}[] }} data
     * @param {{ format?: string, labels?: boolean, withId?: boolean, fields?: string[] }} options
     * @returns {string}
     */
    function formatListCells(data, { format = 'tsv', labels = false, withId = false, fields = [] } = {}) {
        const columns = fields.length ? data.columns.filter((column) => fields.includes(column.name)) : data.columns;
        const head = columns.map((column) => (labels ? column.label || column.name : column.name));
        if (withId) head.push('sys_id');
        const body = data.rows.map((row) => {
            const cells = columns.map((column) => row.cells[column.index] ?? '');
            if (withId) cells.push(row.sysId);
            return cells;
        });
        if (format === 'csv') {
            const quote = (value) => (/[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value);
            return [head, ...body].map((cells) => cells.map((value) => quote(spreadsheetSafe(value))).join(',')).join('\n');
        }
        if (format === 'md') {
            const cell = (value) => value.replace(/\|/g, '\\|');
            return ['| ' + head.map(cell).join(' | ') + ' |', '|' + head.map(() => ' --- ').join('|') + '|', ...body.map((cells) => '| ' + cells.map(cell).join(' | ') + ' |')].join('\n');
        }
        return [head, ...body].map((cells) => cells.map((value) => spreadsheetSafe(value).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
    }

    const rowCount = (count) => count.toLocaleString() + ' row' + (count === 1 ? '' : 's');

    /**
     * Copies list data and writes the audit entry. Regulated: no entry, no copy. Otherwise the
     * copy comes first, while the key press still allows it.
     * @returns {Promise<boolean|null>} whether it was copied; null when the audit log stopped it
     */
    async function copyWithAudit(text, entry) {
        const auditFirst = auditMustSucceed();
        if (auditFirst && !(await audited('list.copy', entry))) return null;
        const copied = await copyText(text);
        if (copied && !auditFirst) audited('list.copy', entry); // never rejects: it warns by itself
        return copied;
    }

    async function copyListCells(args = []) {
        const found = findList();
        const data = found && listCells(found);
        if (!data) {
            state.palette?.view?.showError('Open a classic list first.');
            return;
        }
        const words = args.map((arg) => arg.toLowerCase());
        const format = LIST_COPY_FORMATS.find((name) => words.includes(name)) ?? 'tsv';
        const fields = words.filter((word) => !LIST_COPY_FORMATS.includes(word) && !['labels', 'id', 'all'].includes(word));
        const unknown = fields.filter((field) => !data.columns.some((column) => column.name === field));
        if (unknown.length) {
            state.palette?.view?.showError('Not a column of this list: ' + unknown.join(', ') + '. Columns: ' + data.columns.map((column) => column.name).join(', '));
            return;
        }
        if (!data.rows.length) {
            state.palette?.view?.showError('The list shows no records.');
            return;
        }
        const options = { format, labels: words.includes('labels'), withId: words.includes('id'), fields };
        if (words.includes('all')) {
            await copyEveryRecord(found.list, data.columns, options);
            return;
        }
        const entry = { table: found.list.tableName ?? '', label: format.toUpperCase(), details: data.rows.length + ' rows' };
        const copied = await copyWithAudit(formatListCells(data, options), entry);
        if (copied === null) return;
        closePalette();
        showToast(copied ? 'Copied ' + rowCount(data.rows.length) + ' as ' + format.toUpperCase() + (data.selected ? ' (the selected rows).' : ' (this page of the list).') : 'Copy was blocked by the browser.');
    }

    /**
     * The whole filter of a list, its order and any fixed condition included. The shown query
     * leaves those out, so it is no replacement: it could find records the list never shows.
     * @returns {string|null} null when the list does not tell
     */
    function fullListQuery(list) {
        try {
            const query = list.getQuery({ all: true });
            return typeof query === 'string' ? query : null;
        } catch {
            return null;
        }
    }

    /**
     * Reads the records of a query page by page, with display values.
     * @param {string[]} fields
     * @param {(done: number, total: number|null) => boolean} goOn Told after each page; false stops.
     * @returns {Promise<{ records: object[], total: number|null }|null>} null when it was stopped
     */
    async function readEveryRecord(table, query, fields, goOn) {
        const parts = splitQuery(query).filter((part) => !part.startsWith('GROUPBY'));
        const total = await countRecords(table, parts.filter((part) => !part.startsWith('ORDERBY')).join('^'));
        if (!goOn(0, total)) return null;
        // The sys_id last: records with the same value would change places between two pages.
        const ordered = [...parts, 'ORDERBYsys_id'].join('^');
        const records = new Map();
        const end = Math.min(total ?? LIST_COPY_ALL_LIMIT, LIST_COPY_ALL_LIMIT);
        for (let offset = 0; offset < end; offset += LIST_COPY_PAGE_SIZE) {
            const params = new URLSearchParams({
                sysparm_query: ordered,
                sysparm_fields: ['sys_id', ...fields].join(','),
                sysparm_limit: String(Math.min(LIST_COPY_PAGE_SIZE, end - offset)),
                sysparm_offset: String(offset),
                sysparm_display_value: 'true',
                sysparm_exclude_reference_link: 'true',
                sysparm_suppress_pagination_header: 'true'
            });
            const page = asList(await requestJson('/api/now/table/' + encodeURIComponent(table) + '?' + params));
            for (const record of page) records.set(record.sys_id, record);
            if (!goOn(records.size, total)) return null;
            // A short page is no end: records this user may not read are left out of it.
            if (total === null && !page.length) break;
        }
        return { records: [...records.values()], total };
    }

    /**
     * list.copy all: reads the records of the list's filter, then offers a Copy button (reading
     * takes longer than a browser lets a key press copy). Closing the dialog stops the reading.
     */
    async function copyEveryRecord(list, columns, options) {
        const table = (typeof list.getTableName === 'function' ? list.getTableName() : list.tableName) ?? '';
        if (!TABLE_NAME_PATTERN.test(table)) {
            state.palette?.view?.showError('The table of this list is not known.');
            return;
        }
        const query = fullListQuery(list);
        if (query === null) {
            state.palette?.view?.showError('This list does not tell its whole filter, so "all" could copy other records than it shows. Use list.copy without "all" on each page.');
            return;
        }
        const chosen = options.fields.length ? columns.filter((column) => options.fields.includes(column.name)) : columns;
        const { dialog, addAction } = showDetailsDialog('Copy every record', 'Copy the records of this list · ' + table);
        const status = createElement('p', { 'data-sn-tn-copy-all': table, 'aria-live': 'polite' }, 'Reading the records...');
        dialog.querySelector('.sn-tn-body').replaceChildren(status);
        const say = (text) => { status.textContent = shownText(text); };
        const isOpen = () => status.isConnected && state.palette?.dialog === dialog;
        let result;
        try {
            result = await readEveryRecord(table, query, chosen.map((column) => column.name), (done, total) => {
                if (isOpen() && total !== null) say('Read ' + done.toLocaleString() + ' of ' + Math.min(total, LIST_COPY_ALL_LIMIT).toLocaleString() + ' records. Close stops it.');
                return isOpen();
            });
        } catch (error) {
            say('Could not read the records: ' + error.message);
            return;
        }
        if (!result) return;
        const { records, total } = result;
        if (!records.length) {
            say('The filter of this list has no records you may read.');
            return;
        }
        const text = formatListCells({
            columns: chosen.map((column, index) => ({ ...column, index })),
            rows: records.map((record) => ({ sysId: record.sys_id, cells: chosen.map(({ name }) => String(record[name] ?? '').replace(/\s+/g, ' ').trim()) }))
        }, options);
        const capped = total === null ? records.length >= LIST_COPY_ALL_LIMIT : total > LIST_COPY_ALL_LIMIT;
        const asked = total === null ? records.length : Math.min(total, LIST_COPY_ALL_LIMIT);
        say(rowCount(records.length) + ' ready as ' + options.format.toUpperCase() + '.'
            + (capped ? ' Only the first ' + LIST_COPY_ALL_LIMIT.toLocaleString() + (total === null ? '' : ' of ' + total.toLocaleString()) + ' records are included: filter the list for the others.' : '')
            + (records.length < asked ? ' ' + (asked - records.length).toLocaleString() + ' are missing: you may not read them, or they changed meanwhile.' : ''));
        const copy = createElement('button', { class: 'sn-tn-btn primary', type: 'button', 'data-sn-tn-copy-all-now': '' }, 'Copy ' + rowCount(records.length));
        addAction(copy);
        copy.focus();
        copy.addEventListener('click', async () => {
            copy.disabled = true;
            const copied = await copyWithAudit(text, { table, label: options.format.toUpperCase(), details: records.length + ' rows (every record of the filter)' });
            copy.disabled = false;
            if (copied === null) return;
            if (!copied) {
                say('Copy was blocked by the browser. Select Copy again.');
                return;
            }
            closePalette();
            showToast('Copied ' + rowCount(records.length) + ' as ' + options.format.toUpperCase() + (capped ? ' (the first ' + LIST_COPY_ALL_LIMIT.toLocaleString() + ' records of the filter).' : ' (every record of the filter).'));
        });
    }

    /* ---------- Encoded queries in words, and a query editor ("query") ---------- */

    /** Operators, longest first so "!=" is found before "=". */
    const QUERY_OPERATORS = Object.freeze([
        ['NOT LIKE', 'does not contain'], ['NOT IN', 'is not one of'], ['NSAMEAS', 'is not the same as'], ['ISNOTEMPTY', 'is not empty'],
        ['ISEMPTY', 'is empty'], ['EMPTYSTRING', 'is an empty string'], ['ANYTHING', 'is anything'], ['STARTSWITH', 'starts with'],
        ['ENDSWITH', 'ends with'], ['INSTANCEOF', 'is a'], ['VALCHANGES', 'changes'], ['CHANGESFROM', 'changes from'], ['CHANGESTO', 'changes to'],
        ['BETWEEN', 'is between'], ['DATEPART', 'date part is'], ['RELATIVEGE', 'is on or after (relative)'], ['RELATIVELE', 'is on or before (relative)'],
        ['RELATIVEGT', 'is after (relative)'], ['RELATIVELT', 'is before (relative)'], ['RELATIVEEE', 'is on (relative)'], ['MORETHAN', 'is more than'],
        ['LESSTHAN', 'is less than'], ['SAMEAS', 'is the same as'], ['DYNAMIC', 'is (dynamic)'], ['NOTON', 'is not on'], ['LIKE', 'contains'],
        ['ON', 'is on'], ['IN', 'is one of'], ['>=', 'is at least'], ['<=', 'is at most'], ['!=', 'is not'], ['>', 'is more than'], ['<', 'is less than'], ['=', 'is']
    ]);
    const NO_VALUE_OPERATORS = new Set(['ISEMPTY', 'ISNOTEMPTY', 'EMPTYSTRING', 'ANYTHING', 'VALCHANGES']);

    /** One condition in words: "priority=1" -> "priority is 1". */
    function describeCondition(term) {
        if (/^ORDERBYDESC/.test(term)) return 'sorted by ' + term.slice(11) + ', newest or largest first';
        if (/^ORDERBY/.test(term)) return 'sorted by ' + term.slice(7);
        if (/^GROUPBY/.test(term)) return 'grouped by ' + term.slice(7);
        // Field names are lower case; operators are upper case or symbols ("stateIN6,7").
        const field = /^[a-z0-9_.$]+/.exec(term)?.[0] ?? '';
        const rest = term.slice(field.length);
        const found = QUERY_OPERATORS.find(([operator]) => rest.startsWith(operator));
        if (!field || !found) return term;
        const [operator, operatorWords] = found;
        let words = operatorWords;
        let value = rest.slice(operator.length);
        if (NO_VALUE_OPERATORS.has(operator)) return field + ' ' + words;
        const script = /^javascript:\s*(.*)$/.exec(value);
        if (script) {
            const known = {
                'gs.getUserID()': 'me', 'gs.getUserName()': 'my user name', 'getMyGroups()': 'my groups', 'gs.beginningOfToday()': 'the start of today',
                'gs.endOfToday()': 'the end of today', 'gs.beginningOfYesterday()': 'the start of yesterday'
            };
            const ago = /^gs\.(minutes|hours|days)AgoStart\((\d+)\)$/.exec(script[1]);
            value = known[script[1]] ?? (ago ? ago[2] + ' ' + ago[1] + ' ago' : 'the result of ' + script[1]);
            words = { '>=': 'is on or after', '<=': 'is on or before', '>': 'is after', '<': 'is before' }[operator] && !/^(me|my )/.test(value)
                ? { '>=': 'is on or after', '<=': 'is on or before', '>': 'is after', '<': 'is before' }[operator] : words;
        } else if (operator === 'IN' || operator === 'NOT IN') {
            value = value.split(',').join(', ');
        } else if (operator === 'BETWEEN') {
            value = value.split('@').join(' and ');
        }
        return field + ' ' + words + ' ' + value;
    }

    /**
     * An encoded query in words, one line per group: "^OR" joins with "or", "^NQ" starts a new
     * query ("or else"). Field names stay technical.
     * @param {string} query
     * @returns {string}
     */
    function describeQuery(query) {
        const terms = splitQuery(query);
        if (!terms.length) return 'every record';
        const lines = [];
        let line = '';
        const order = [];
        for (const term of terms) {
            if (/^(ORDERBY|GROUPBY)/.test(term)) { order.push(describeCondition(term)); continue; }
            if (term === 'EQ') continue;
            if (/^NQ/.test(term)) { if (line) lines.push(line); line = 'or else: ' + describeCondition(term.slice(2)); continue; }
            if (/^OR/.test(term)) { line += ' or ' + describeCondition(term.slice(2)); continue; }
            line = line ? line + ', and ' + describeCondition(term) : describeCondition(term);
        }
        if (line) lines.push(line);
        if (order.length) lines.push(order.join(', '));
        return lines.join('\n');
    }

    /** One clause per line, keeping the OR/NQ prefixes, so the lines join back with "^". */
    const queryToLines = (query) => splitQuery(query).join('\n');
    const linesToQuery = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.trim().replace(/^\^(?!\^)/, '')).filter(Boolean).join('^');

    /**
     * The query editor: the current list's query (or the one typed), a clause per line, with
     * its meaning below. Apply (Ctrl/Cmd + Enter) opens the list with the edited query.
     */
    function showQueryEditor(context, typed = '') {
        const table = context.table;
        const start = typed || context.query || '';
        const dialog = replaceDialogContent('Encoded query');
        const editor = createElement('textarea', { class: 'sn-tn-editor', spellcheck: 'false', 'aria-label': 'Encoded query, one condition per line', 'data-sn-tn-query-editor': '1', style: 'height:22vh' });
        editor.value = queryToLines(start);
        const words = createElement('pre', { class: 'sn-tn-diff', style: 'margin:0 16px 8px', 'data-sn-tn-query-words': '1' });
        const message = createElement('div', { class: 'sn-tn-foot', 'aria-live': 'polite' }, table ? ('Table ' + table + '. One condition per line; OR and NQ lines keep their prefix. Ctrl/Cmd + Enter applies.') : 'Open a list to apply the query; Copy works anywhere.');
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const applyButton = createElement('button', { class: 'sn-tn-btn primary', type: 'button', 'data-sn-tn-query-apply': '1' }, 'Apply');
        const copyButton = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Copy');
        const close = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Close');
        applyButton.disabled = !table;
        bar.append(applyButton, copyButton, close);
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Encoded query' + (table ? ' of ' + table : '')), editor, createElement('div', { class: 'sn-tn-subhead', style: 'padding:0 16px' }, 'In words'), words, message, bar);
        const update = () => { words.textContent = shownText(describeQuery(linesToQuery(editor.value))); };
        update();
        editor.addEventListener('input', update);
        const apply = () => {
            if (!table) return;
            closePalette();
            navigateTo('/' + table + '_list.do?sysparm_query=' + encodeURIComponent(linesToQuery(editor.value)), { inNewTab: false });
        };
        editor.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); apply(); }
        });
        applyButton.addEventListener('click', apply);
        copyButton.addEventListener('click', () => copyText(linesToQuery(editor.value)).then((copied) => showToast(copied ? 'Copied the query.' : 'Copy was blocked by the browser.')));
        close.addEventListener('click', closePalette);
        editor.focus();
    }

    async function showListCount() {
        const context = getPageContext();
        if (!context.table) {
            state.palette?.view?.showError('Open a list first.');
            return;
        }
        closePalette();
        try {
            const params = new URLSearchParams({ sysparm_count: 'true', sysparm_query: context.query || '' });
            const result = await requestJson('/api/now/stats/' + encodeURIComponent(context.table) + '?' + params);
            const count = Number(result?.stats?.count ?? 0);
            showToast(count.toLocaleString() + ' ' + context.table + ' record' + (count === 1 ? '' : 's') + (context.query ? (count === 1 ? ' matches' : ' match') + ' this filter.' : ' in all.'));
        } catch (error) {
            showToast('Could not count: ' + error.message);
        }
    }

    /* ---------- Links to UI actions ----------
     * A small pencil pill next to every action button: classic form and list buttons and related
     * links (their gsft_id is the UI action's sys_id), and Workspace action-bar buttons (their
     * component-name ends with the sys_id of a UI action or a declarative action). Click: the
     * action's record in a new tab. Shift + click on a UI action: its script in the debugger.
     */
    const UI_ACTION_LINK_CLASS = 'iau-ua-link';
    /** Inline, so the pill looks the same in Workspace shadow roots; theme colors still inherit into them. */
    const UI_ACTION_LINK_STYLE = 'display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:16px;min-width:20px;padding:0 5px;margin:0 4px 0 2px;'
        + 'vertical-align:middle;border-radius:999px;text-decoration:none;cursor:pointer;flex:none;opacity:.6;transition:opacity .15s,background-color .15s;'
        + 'color:rgb(var(--iau-accent,var(--now-color--primary-1,31,111,235)));background:rgba(var(--iau-accent,var(--now-color--primary-1,31,111,235)),.1)';
    const UI_ACTION_LINK_OPACITY = Object.freeze({ rest: '.6', hover: '1' });
    const WORKSPACE_ACTION_PATTERN = /_([0-9a-f]{32})$/i;
    /** Names of the records the pills link to. */
    const RECORD_KINDS = Object.freeze({
        sys_ui_action: 'UI action',
        sys_declarative_action_assignment: 'Declarative action',
        sys_script_client: 'Client script',
        sys_ui_policy: 'UI policy',
        sys_security_acl: 'ACL',
        sys_script: 'Business rule',
        catalog_script_client: 'Catalog client script',
        catalog_ui_policy: 'Catalog UI policy',
        item_option_new: 'Variable',
        item_option_new_set: 'Variable set',
        sc_cat_item: 'Catalog item'
    });

    /** The script debugger on a UI action's script. */
    function openUiActionDebugger(id) {
        const win = debuggerWindow();
        if (win) win.launchScriptDebugger(id, 'sys_ui_action', 'script');
        else openDebuggerWindow('/$jsdebugger.do?scriptId=' + id + '&scriptType=sys_ui_action&scriptField=script&sysparm_nostack=true');
    }

    /** Opens the script debugger page in its own window. @returns {boolean} false, after a message, when the browser blocked it */
    function openDebuggerWindow(url) {
        const size = 'width=' + Math.max(800, window.innerWidth - 40) + ',height=' + window.innerHeight + ',resizable=yes';
        if (window.open(url, 'sn_ScriptDebugger', size)) return true;
        showToast('The browser blocked the debugger window. Allow pop-ups for this instance.');
        return false;
    }

    /** A small line icon in the color of the text around it; the element that holds it has the label. */
    function strokeIcon(d, size, width = 1.5) {
        const SVG = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(SVG, 'svg');
        const path = document.createElementNS(SVG, 'path');
        const set = (node, attributes) => Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, String(value)));
        set(svg, { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true', focusable: 'false' });
        set(path, { d, fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        svg.append(path);
        return svg;
    }

    /** The icon link for one action. */
    function uiActionLink(id, { table = 'sys_ui_action', label = '' } = {}) {
        const isUiAction = table === 'sys_ui_action';
        const kind = RECORD_KINDS[table] ?? 'Record';
        const link = document.createElement('a');
        link.className = UI_ACTION_LINK_CLASS;
        link.href = '/' + table + '.do?sys_id=' + id;
        link.target = '_blank';
        link.rel = 'noopener';
        link.setAttribute('data-iau-ua', id);
        link.setAttribute('data-iau-ua-table', table);
        link.setAttribute('aria-label', shownText('Open the ' + kind.toLowerCase() + (label ? ' ' + label : '')));
        link.title = kind + (label ? ': ' + shownText(label) : '') + '. Click: open it' + (isUiAction ? '. Shift + click: its script in the debugger' : '');
        link.style.cssText = UI_ACTION_LINK_STYLE;
        // A pencil: open the action to edit it.
        link.append(strokeIcon('M10.5 2.5l3 3L5 14H2v-3z', 10, 1.8));
        const show = (on) => { link.style.opacity = on ? UI_ACTION_LINK_OPACITY.hover : UI_ACTION_LINK_OPACITY.rest; };
        link.addEventListener('mouseenter', () => show(true));
        link.addEventListener('mouseleave', () => show(false));
        link.addEventListener('focus', () => show(true));
        link.addEventListener('blur', () => show(false));
        // Keep the click away from the button bar's own handlers.
        link.addEventListener('mousedown', (event) => event.stopPropagation());
        link.addEventListener('click', (event) => {
            event.stopPropagation();
            if (isUiAction && event.shiftKey) {
                event.preventDefault();
                openUiActionDebugger(id);
            }
        });
        return link;
    }

    const hasUiActionLink = (element) => element.nextElementSibling?.classList?.contains(UI_ACTION_LINK_CLASS);

    /** Classic forms and lists: buttons and related links with a gsft_id. @returns {number} links added */
    function decorateClassicUiActions(doc = document) {
        let added = 0;
        for (const element of doc.querySelectorAll('button[gsft_id], a[gsft_id]')) {
            const id = element.getAttribute('gsft_id');
            if (!SYS_ID_PATTERN.test(id ?? '') || hasUiActionLink(element) || element.closest('.sn-tn-overlay')) continue;
            if (element.getClientRects().length === 0) continue; // hidden (a menu that is not open)
            const label = shortText((element.textContent || element.getAttribute('title') || element.getAttribute('aria-label') || '').trim(), 60, '');
            element.after(uiActionLink(id, { label }));
            added++;
        }
        return added;
    }

    /** Workspace action bars: the buttons and their action's sys_id. */
    function workspaceActionButtons(root = document) {
        const found = [];
        const visit = (element) => {
            if (element.tagName !== 'SN-FORM-INTERNAL-UIACTIONBAR' || !element.shadowRoot) return;
            for (const button of element.shadowRoot.querySelectorAll('now-button[component-name], now-split-button[component-name]')) {
                const match = WORKSPACE_ACTION_PATTERN.exec(button.getAttribute('component-name') ?? '');
                if (match) found.push({ button, id: match[1].toLowerCase() });
            }
        };
        if (root.tagName) visit(root);
        forEachDeep(root, visit);
        return found;
    }

    /** Which table each action sys_id is in (UI action or declarative action), cached. */
    async function resolveActionTables(ids) {
        const known = state.uiActionTables;
        const asked = state.uiActionTableRequests;
        const unknown = ids.filter((id) => !known.has(id) && !asked.has(id));
        if (unknown.length) {
            const request = readActionTables(unknown).finally(() => unknown.forEach((id) => asked.delete(id)));
            unknown.forEach((id) => asked.set(id, request));
        }
        // Also what an earlier pass asked for: without its answer the link would name the wrong table.
        await Promise.all(ids.map((id) => asked.get(id)));
        return known;
    }

    async function readActionTables(ids) {
        const known = state.uiActionTables;
        try {
            for (const row of await queryTable('sys_metadata', 'sys_idIN' + ids.join(','), 'sys_id,sys_class_name', ids.length, true)) known.set(row.sys_id, row.sys_class_name);
            ids.forEach((id) => { if (!known.has(id)) known.set(id, 'sys_ui_action'); });
        } catch { /* these links go to the UI action table; the next ones ask again */ }
    }

    /** @returns {Promise<number>} links added */
    async function decorateWorkspaceUiActions(root = document, { whileWanted = false } = {}) {
        const buttons = workspaceActionButtons(root).filter(({ button }) => !hasUiActionLink(button));
        if (!buttons.length) return 0;
        const tables = await resolveActionTables([...new Set(buttons.map(({ id }) => id))]);
        let added = 0;
        for (const { button, id } of buttons) {
            if (!button.isConnected || hasUiActionLink(button) || (whileWanted && !uiActionLinksWanted())) continue;
            const label = shortText((button.label ?? button.shadowRoot?.textContent ?? '').trim(), 60, '');
            button.after(uiActionLink(id, { table: tables.get(id) ?? 'sys_ui_action', label }));
            added++;
        }
        return added;
    }

    function removeUiActionLinks(root = document) {
        for (const link of root.querySelectorAll('.' + UI_ACTION_LINK_CLASS)) link.remove();
        for (const { button } of workspaceActionButtons(root)) if (hasUiActionLink(button)) button.nextElementSibling.remove();
    }

    const uiActionLinksWanted = () => featureOn('uiActionLinks');

    function uiActionLinksTick() {
        if (document.hidden) return;
        if (!uiActionLinksWanted()) return;
        if (uiContext() === 'workspace') decorateWorkspaceUiActions(document, { whileWanted: true }).catch(() => {});
        else if (uiContext() === 'classic' && !isClassicShell()) decorateClassicUiActions();
    }

    /** Starts or stops the links with the switch. Workspaces redraw their action bars, so they are checked again. */
    function syncUiActionLinks() {
        const links = state.uiActionLinks;
        if (uiActionLinksWanted() && !links.timer) {
            links.timer = startTicker('UI action links', uiActionLinksTick, 1500);
        } else if (!uiActionLinksWanted() && links.timer) {
            stopTicker(links.timer);
            links.timer = 0;
            removeUiActionLinks();
        }
    }

    /* ---------- Performance: budgets, timings and back-off ----------
     * Every job the app repeats is timed. A job over budget (one frame, 16 ms) runs less often,
     * down to an eighth of its rate, and back again once it is fast. Page changes are coalesced,
     * the app's own decorations do not trigger another pass, and every request is counted, so
     * "perf" (and the ATF suite) can show that heavy forms and lists are not slowed down.
     */
    const PERF = Object.freeze({ budgetMs: 16, maxBackoff: 8, keepPaths: 40 });

    /** Records one run of a job. */
    function recordJob(name, ms) {
        const jobs = state.perf.jobs;
        const job = jobs.get(name) ?? { runs: 0, totalMs: 0, maxMs: 0, lastMs: 0, slowRuns: 0 };
        job.runs += 1;
        job.totalMs += ms;
        job.lastMs = ms;
        job.maxMs = Math.max(job.maxMs, ms);
        if (ms > PERF.budgetMs) job.slowRuns += 1;
        jobs.set(name, job);
        return job;
    }

    /** Runs fn and records how long it took. */
    function timed(name, fn) {
        const started = performance.now();
        try {
            return fn();
        } finally {
            recordJob(name, performance.now() - started);
        }
    }

    /**
     * A repeating job that slows down while it is over budget: each slow run doubles the delay
     * (up to PERF.maxBackoff times the base), each fast run halves it again.
     * @returns {{ stop: () => void, delay: () => number }}
     */
    function startTicker(name, fn, baseMs) {
        let factor = 1;
        let handle = 0;
        let stopped = false;
        const run = () => {
            if (stopped) return;
            const started = performance.now();
            try {
                fn();
            } catch (error) {
                log.warn(name + ' failed', error);
            }
            const job = recordJob(name, performance.now() - started);
            factor = job.lastMs > PERF.budgetMs ? Math.min(PERF.maxBackoff, factor * 2) : Math.max(1, factor / 2);
            if (!stopped) handle = window.setTimeout(run, baseMs * factor);
        };
        handle = window.setTimeout(run, 0);
        return {
            stop: () => { stopped = true; window.clearTimeout(handle); },
            delay: () => baseMs * factor
        };
    }

    const stopTicker = (ticker) => { if (ticker && typeof ticker.stop === 'function') ticker.stop(); };

    /** Counts a request the app sends, so heavy pages can be checked for extra traffic. */
    function recordRequest(path) {
        const perf = state.perf;
        perf.requests += 1;
        perf.paths.push(String(path).split('?')[0].slice(0, 80));
        if (perf.paths.length > PERF.keepPaths) perf.paths.shift();
    }

    /** A summary of the app's own work on this page. */
    function performanceReport() {
        const jobs = [...state.perf.jobs.entries()].map(([name, job]) => ({
            name,
            runs: job.runs,
            totalMs: Math.round(job.totalMs * 10) / 10,
            maxMs: Math.round(job.maxMs * 10) / 10,
            avgMs: Math.round((job.totalMs / job.runs) * 100) / 100,
            slowRuns: job.slowRuns
        })).sort((a, b) => b.totalMs - a.totalMs);
        return {
            budgetMs: PERF.budgetMs,
            totalMs: Math.round(jobs.reduce((sum, job) => sum + job.totalMs, 0) * 10) / 10,
            longestMs: jobs.reduce((max, job) => Math.max(max, job.maxMs), 0),
            requests: state.perf.requests,
            paths: [...new Set(state.perf.paths)],
            elements: document.getElementsByTagName('*').length,
            jobs
        };
    }

    /** perf: the app's own work on this page. */
    function showPerformance() {
        const report = performanceReport();
        const { table, addRow } = showDetailsDialog('Performance', 'Instance Administrator Utilities on this page');
        addRow('Own work', report.totalMs + ' ms in all; longest run ' + report.longestMs + ' ms (budget ' + report.budgetMs + ' ms per run)');
        addRow('Requests', report.requests + (report.paths.length ? ': ' + report.paths.join(', ') : ''));
        addRow('Page elements', report.elements.toLocaleString());
        for (const job of report.jobs) {
            addRow(job.name, job.runs + ' runs, ' + job.totalMs + ' ms (average ' + job.avgMs + ', longest ' + job.maxMs + (job.slowRuns ? ', ' + job.slowRuns + ' over budget: slowed down' : '') + ')');
        }
        table.setAttribute('data-sn-tn-perf', '');
    }

    /* ---------- Problem report (report) ----------
     * Text to paste into an issue. It names no instance, user, URL query or record: only the
     * versions, the browser, what kind of page this is, the settings and the app's own numbers.
     * Nothing is sent anywhere; the text is copied and shown so it can be read first.
     */
    function uiKindOf() {
        const ui = detectUiContext();
        if (ui === 'portal') return 'a portal';
        if (ui === 'workspace') return 'a Workspace';
        let inShell;
        try { inShell = window.top !== window && window.top.location.pathname.startsWith('/now/'); } catch { inShell = false; }
        return inShell || IS_NEXT_TOP ? 'the Next Experience shell' : 'Core UI';
    }

    /** @returns {Promise<number|null>} null when the table cannot be read. */
    async function countRecords(table, query) {
        try {
            const params = new URLSearchParams({ sysparm_count: 'true', sysparm_query: query || '' });
            const result = await requestJson('/api/now/stats/' + encodeURIComponent(table) + '?' + params);
            return Number(result?.stats?.count ?? 0);
        } catch {
            return null;
        }
    }

    /** The path without what names a record: sys_ids, and everything from /params/ (queries, targets). */
    const pathWithoutRecord = (path) => String(path).replace(/\/params\/.*$/, '/params/...').replace(/[0-9a-f]{32}/gi, '<sys_id>');

    function problemReportText(context) {
        const perf = performanceReport();
        const on = Object.entries(state.enabled).filter(([, value]) => value).map(([name]) => name);
        const off = Object.entries(state.enabled).filter(([, value]) => !value).map(([name]) => name);
        const nav = window.navigator;
        const lines = [
            'Instance Administrator Utilities report',
            'App: ' + CONFIG.version + ' in the browser, ' + (state.server.version || 'unknown') + ' on the server (scope ' + APP_SCOPE + ')',
            'Platform build: ' + (state.server.platformBuild || 'not readable'),
            'Server config: ' + (state.server.loaded ? 'loaded' : 'not loaded') + '; script runner ' + (state.server.scriptRunnerEnabled ? 'on' : 'off') + '; update set helper ' + (state.server.updateSetHelper === true ? 'installed' : state.server.updateSetHelper === false ? 'missing' : 'unknown'),
            'Roles: user ' + (currentUserHasRole(CONFIG.userRole) ? 'yes' : 'no') + ', power ' + (hasPowerAccess() ? 'yes' : 'no') + ', admin ' + (currentUserHasRole('admin') ? 'yes' : 'no'),
            'Page: ' + context.kind + (context.table ? ' of ' + context.table : '') + ' in ' + uiKindOf() + ' (' + pathWithoutRecord(window.location.pathname) + ')',
            'Browser: ' + nav.userAgent,
            'Language: ' + (nav.language || '') + '; window ' + window.innerWidth + 'x' + window.innerHeight + ' at ' + (window.devicePixelRatio || 1) + 'x',
            'Settings on: ' + (on.join(', ') || 'none') + '; off: ' + (off.join(', ') || 'none') + '; theme ' + state.choices.theme + '; shortcut ' + state.choices.shortcut,
            'Commands: ' + state.commandsByName.size + ' (' + state.customCommands.length + ' own, ' + state.sharedCommands.length + ' team)',
            'Own work: ' + perf.totalMs + ' ms, longest run ' + perf.longestMs + ' ms, ' + perf.requests + ' requests, ' + perf.elements + ' page elements',
            ...perf.jobs.slice(0, 6).map((job) => '  ' + job.name + ': ' + job.runs + ' runs, ' + job.totalMs + ' ms, longest ' + job.maxMs + (job.slowRuns ? ', ' + job.slowRuns + ' over budget' : '')),
            'Warnings: ' + (state.warnings.length ? '' : 'none'),
            ...state.warnings.map((line) => '  ' + line)
        ];
        return lines.join('\n');
    }

    async function showProblemReport(context) {
        const text = problemReportText(context);
        const dialog = replaceDialogContent('Problem report');
        const pre = createElement('pre', { class: 'sn-tn-diff', 'data-sn-tn-report': '' }, text);
        const body = createElement('div', { class: 'sn-tn-body' });
        body.append(createElement('p', {}, 'Paste this into your issue. It holds no instance name, user, URL query or record data, and nothing was sent anywhere. Add the steps that lead to the problem.'), pre);
        const bar = createElement('div', { class: 'sn-tn-bar' });
        const copy = createElement('button', { class: 'sn-tn-btn', type: 'button' }, 'Copy again');
        const close = createElement('button', { class: 'sn-tn-btn primary', type: 'button' }, 'Close');
        bar.append(copy, close);
        dialog.append(createElement('div', { class: 'sn-tn-head' }, 'Problem report (copied)'), body, bar);
        copy.addEventListener('click', () => copyText(text).then((ok) => showToast(ok ? 'Report copied.' : 'Could not copy: select the text instead.')));
        close.addEventListener('click', closePalette);
        close.focus();
        const copied = await copyText(text);
        if (!copied) dialog.querySelector('.sn-tn-head').textContent = 'Problem report (select and copy it)';
        return text;
    }

    /* ---------- Instance health (health) ----------
     * Links to the platform's own health views, with a count for each where the list can be read.
     */
    const HEALTH_LINKS = Object.freeze([
        { label: 'Instance Scan findings (not muted)', table: 'scan_finding', query: 'muted=false^ORDERBYDESCsys_created_on' },
        { label: 'Instance Scan results', table: 'scan_result', query: 'ORDERBYDESCsys_created_on' },
        { label: 'Slow queries (last 7 days)', table: 'sys_query_pattern', query: 'last>=javascript:gs.daysAgoStart(7)^ORDERBYDESCtotal' },
        { label: 'Slow transactions (over 10 s, today)', table: 'syslog_transaction', query: 'sys_created_onONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()^response_time>10000^ORDERBYDESCresponse_time' },
        { label: 'Skipped changes from upgrades (not reviewed)', table: 'sys_upgrade_history_log', query: 'dispositionIN4,104,9,10^resolution_status=not_reviewed' },
        { label: 'System log errors (today)', table: 'syslog', query: 'level=2^sys_created_onONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()' }
    ]);

    function showInstanceHealth() {
        const { table, addLink } = showDetailsDialog('Instance health', 'The platform\'s own health views (counted where you can read them)');
        table.setAttribute('data-sn-tn-health', '');
        for (const link of HEALTH_LINKS) {
            const url = '/' + link.table + '_list.do?sysparm_query=' + encodeURIComponent(link.query);
            const row = createElement('tr', { 'data-sn-tn-health-row': link.table });
            const count = createElement('td', {}, '…');
            row.append(createElement('th', {}, ''), count);
            row.firstChild.append(createElement('a', { href: url, target: '_blank', rel: 'noopener' }, link.label));
            table.append(row);
            countRecords(link.table, link.query.replace(/\^?ORDERBY(DESC)?[a-z_]+/g, ''))
                .then((n) => { count.textContent = n === null ? 'cannot read' : n.toLocaleString(); })
                .catch(() => { count.textContent = 'cannot read'; });
        }
        addLink('Instance Scan', '/now/instance-scan');
        addLink('Upgrade Console', '/now/upgrade-management');
    }

    /* ---------- Workspace launcher ----------
     * Workspaces opened directly do not load UI Scripts, and the platform has no global hook for
     * them. The launcher page (a classic UI Page) runs inside the Next Experience shell, loads
     * this script into the shell's top window, then routes that window to the Workspace without
     * a reload, so the palette and the Workspace features are there from the first page.
     * Link: /x_iau_app_open.do?target=/now/sow/home (command ws.link copies one).
     */
    const LAUNCHER_PATH = '/' + APP_SCOPE + '_open.do';
    /**
     * Same-origin paths only, no other host: Workspace pages (/now/<workspace>/...) and the
     * shell's Home (/now/nav/ui/home). No classic page loads on Home, so a session that starts
     * there (signing in lands on Home) has the palette only when it starts on this page.
     */
    const WORKSPACE_TARGET_PATTERN = /^\/now\/(?:(?!nav(?:[/?#]|$))[A-Za-z0-9_\-.~]+(?:\/[A-Za-z0-9_\-.~%/]*)?|nav\/ui\/home)(\?[^#\s]*)?(#\S*)?$/;
    const LAUNCHER_WAIT_MS = 15000;

    /** The path must be the one typed: the browser resolves /now/../logout.do and /now/%2e%2e/logout.do. */
    function isWorkspaceTarget(target) {
        if (!WORKSPACE_TARGET_PATTERN.test(target ?? '') || String(target).includes('//') || !isSafeRelativeUrl(target)) return false;
        return new URL(target, window.location.origin).pathname === target.split(/[?#]/)[0];
    }
    const workspaceLauncherUrl = (target) => LAUNCHER_PATH + '?target=' + encodeURIComponent(target);

    /** On the launcher page: open the Workspace with the app loaded. @returns {Promise<boolean>} true on the launcher page. */
    async function runWorkspaceLauncher() {
        if (window.location.pathname !== LAUNCHER_PATH) return false;
        const target = new URLSearchParams(window.location.search).get('target') ?? '';
        const message = document.getElementById('iau-open');
        const say = (text) => { if (message) message.textContent = text; };
        if (!isWorkspaceTarget(target)) {
            say('This link names no Workspace page to open. Use a link such as ' + workspaceLauncherUrl('/now/sow/home') + '.');
            return true;
        }
        if (isOwnShellTarget(target)) {
            // UI Builder and Workflow Studio have their own shell: open them from here, with the app.
            say('UI Builder and Workflow Studio run outside the Next Experience shell. Open it from here to have Instance Administrator Utilities in it; keep this tab open, so the app loads again after a reload.');
            const button = createElement('button', { type: 'button', class: 'sn-tn-btn primary', style: 'display:block;margin:16px auto;padding:8px 16px;font:600 14px system-ui,sans-serif;border-radius:6px;cursor:pointer', 'data-iau-open-builder': '' }, 'Open with Instance Administrator Utilities');
            button.addEventListener('click', () => {
                if (!openWithApp(target)) say('The browser blocked the new tab. Allow pop-ups for this instance, then click again.');
            });
            injectStyles();
            message?.after(button);
            return true;
        }
        // The shell around this page: normally the top window (the ATF runner puts the shell in a frame).
        let top;
        try {
            top = window.parent !== window && window.parent.location.origin === window.location.origin && window.parent.location.pathname.startsWith('/now/nav/ui/') ? window.parent : null;
        } catch { top = null; }
        if (!top) {
            // Opened on its own: open it again inside the shell, whose top window can hold the app.
            window.location.replace('/now/nav/ui/classic/params/target/' + encodeURIComponent(window.location.pathname + window.location.search));
            return true;
        }
        ensureTopInstance(top);
        const deadline = Date.now() + LAUNCHER_WAIT_MS;
        while (Date.now() < deadline && !top.InstanceAdminUtilities) await new Promise((done) => { window.setTimeout(done, 150); });
        if (!top.InstanceAdminUtilities) say('Instance Administrator Utilities did not load; opening the Workspace without it.');
        // Replaces this page in the history: going Back to it would only open the Workspace again.
        top.history.replaceState({}, '', target);
        top.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
        return true;
    }

    /**
     * A Workspace link opened in a new tab (Cmd/Ctrl-click, middle-click, target="_blank") would
     * start without the app. While the app runs in this window, such clicks open the same page
     * through the launcher instead. Plain clicks are left to the page (same tab, app already there).
     * @param {MouseEvent} event
     */
    function onWorkspaceLinkClick(event) {
        if (event.defaultPrevented || !state.enabled.app) return;
        const anchor = event.composedPath().find((node) => node instanceof Element && node.tagName === 'A' && node.hasAttribute('href'));
        if (!anchor) return;
        const newTab = event.type === 'auxclick'
            ? event.button === 1
            : event.button === 0 && (event.metaKey || event.ctrlKey || anchor.getAttribute('target') === '_blank');
        if (!newTab) return;
        let url;
        try {
            url = new URL(anchor.href, window.location.href);
        } catch {
            return;
        }
        const target = url.pathname + url.search + url.hash;
        if (url.origin !== window.location.origin || !isWorkspaceTarget(target)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (isOwnShellTarget(target)) {
            if (!openWithApp(target)) showToast(BLOCKED_TAB_MESSAGE);
        } else {
            openInNewTab(workspaceLauncherUrl(target));
        }
    }

    /* ---------- Builders with their own shell ----------
     * UI Builder and Workflow Studio (Flow Designer) do not run inside the Next Experience shell,
     * so the launcher cannot route to them. Opened from a page where the app runs, the new tab is
     * kept as a handle and the app is loaded into it once the builder has loaded, and again after
     * each reload while this tab stays open. Same origin only.
     */
    const OWN_SHELL_TARGET = /^\/now\/(builder\/|workflow-studio(\/|\?|$))/;
    const isOwnShellTarget = (target) => OWN_SHELL_TARGET.test(target ?? '') && isWorkspaceTarget(target);
    const OWN_SHELL_WATCH_MS = 1000;

    /** Loads this script into another window of this instance, once. */
    function loadInto(win) {
        if (!OWN_SCRIPT_URL || !win || win.closed) return;
        try {
            if (win.location.origin !== window.location.origin || !win.location.pathname.startsWith('/now/')) return;
            if (win.document.readyState !== 'complete' || !win.document.head) return;
            if (win.InstanceAdminUtilities || win.__iauPaletteLoaded || win.document.querySelector('script[data-iau-top]')) return;
            const script = win.document.createElement('script');
            script.src = OWN_SCRIPT_URL;
            script.async = true;
            script.setAttribute('data-iau-top', '1');
            win.document.head.appendChild(script);
        } catch { /* not reachable (another origin, or navigating) */ }
    }

    /** @returns {boolean} false when the browser blocked the new tab. */
    function openWithApp(target) {
        const win = window.open(target, '_blank');
        if (!win) return false;
        const timer = window.setInterval(() => {
            if (win.closed) { window.clearInterval(timer); return; }
            loadInto(win);
        }, OWN_SHELL_WATCH_MS);
        return true;
    }

    function bindWorkspaceLinks() {
        if (state.workspaceLinksBound) return;
        state.workspaceLinksBound = true;
        // Capture phase, before the Workspace router turns the click into an in-page route.
        window.addEventListener('click', onWorkspaceLinkClick, true);
        window.addEventListener('auxclick', onWorkspaceLinkClick, true);
    }

    const RELOAD_ADDRESS_LIMIT = 6000;
    const RELOAD_CHECK_MS = 3000;

    /** The browser's own keys for a normal reload. With Shift it is a full reload, which stays the browser's. */
    function isReloadKey(event) {
        if (event.altKey || event.shiftKey) return false;
        if (event.key === 'F5') return !IS_MAC && !event.metaKey && !event.ctrlKey;
        const [wanted, other] = IS_MAC ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
        return wanted && !other && String(event.key).toLowerCase() === 'r';
    }

    /**
     * A reload throws this script out of the shell's top window, and a Workspace does not load it
     * again. So the reload keys open the same page through the launcher. The browser's reload
     * button cannot be caught.
     * @param {KeyboardEvent} event
     */
    function onReloadKey(event) {
        if (event.defaultPrevented || !state.enabled.app || state.recordingShortcut || !isReloadKey(event)) return;
        const here = window.location.pathname + window.location.search + window.location.hash;
        // Classic pages load the app by themselves; the builders with their own shell cannot use the launcher.
        if (!isWorkspaceTarget(here) || isOwnShellTarget(here)) return;
        // The shell encodes the launcher's address once more: too long, and the server refuses it.
        if (encodeURIComponent(workspaceLauncherUrl(here)).length > RELOAD_ADDRESS_LIMIT) return;
        event.preventDefault();
        if (!event.repeat) reloadThroughLauncher(here);
    }

    /** The launcher needs the role, which may be gone since this page loaded: then a normal reload. */
    async function reloadThroughLauncher(here) {
        const tooLate = new Promise((_, reject) => { window.setTimeout(() => reject(new Error('No answer')), RELOAD_CHECK_MS); });
        try {
            await Promise.race([requestJson(CONFIG.restBase + '/config'), tooLate]);
        } catch {
            window.location.reload();
            return;
        }
        window.location.replace(workspaceLauncherUrl(here));
    }

    /** ws.link: a launcher link for this Workspace page, to share or keep. */
    async function copyWorkspaceLink() {
        const here = window.location.pathname + window.location.search + window.location.hash;
        const target = isWorkspaceTarget(here) ? here : '/now/sow/home';
        const url = window.location.origin + workspaceLauncherUrl(target);
        closePalette();
        const copied = await copyText(url);
        showToast(copied ? 'Copied a link that opens ' + target + ' with Instance Administrator Utilities.' : 'Copy was blocked by the browser.');
        return url;
    }

    /* ---------- Session debug ---------- */

    /** The window with the platform's script debugger launcher (the Next Experience or UI16 top window). */
    function debuggerWindow() {
        for (const win of [window.top, window]) {
            try {
                if (typeof win.launchScriptDebugger === 'function') return win;
            } catch { /* other origin */ }
        }
        return null;
    }

    const DEBUG_NAMES = Object.freeze({ all: 'everything', business_rule: 'business rules', security: 'security', sql: 'SQL', log: 'log statements' });

    /** The page the launcher opens: the script debugger with its session log, for one kind of debug. */
    const sessionDebugUrl = (type, off) => '/$jsdebugger.do?logType=' + encodeURIComponent(type) + (off ? '&disableType=true' : '') + '&sysparm_nostack=true';

    /**
     * debug.br, debug.sql... and debug.off: the platform's session debug (System Diagnostics >
     * Session Debug). It opens the script debugger window, whose session log shows the output;
     * debug.off turns every kind off again. Where the launcher is not loaded (a classic page
     * outside the Next Experience, a Workspace, a portal) the same page opens directly.
     */
    function startSessionDebug(command) {
        const { debugType: type, debugOff: off } = command;
        closePalette();
        const win = debuggerWindow();
        if (win) {
            win.launchScriptDebugger(null, null, null, { sessionLog: off ? { type, disable: true } : { type } });
        } else if (!openDebuggerWindow(sessionDebugUrl(type, off))) {
            return;
        }
        showToast(off ? 'Session debugging off.' : 'Session debug on: ' + DEBUG_NAMES[type] + '. The debugger window shows the log; debug.off turns it off.');
    }

    /* ---------- Instance label ---------- */

    /** Colors for the instance label (the user's preference iau.instance_label_color). */
    const INSTANCE_COLORS = Object.freeze({ red: '#c62828', orange: '#d84315', amber: '#b26a00', green: '#2e7d32', blue: '#1565c0', purple: '#6a1b9a', gray: '#546e7a' });
    const INSTANCE_LABEL_ID = 'iau-instance-label';

    /**
     * The instance label, each user's own (text and color in their preferences): a badge at the top
     * of the window and the label in front of the tab title, so prod, test and dev are
     * never mixed up. The page keeps its own tab icon. The top window only: a classic page in the Next Experience shell leaves it to the shell.
     */
    function applyInstanceLabel(inThisFrame = false) {
        const label = cleanLabelText(state.choices.labelText);
        if (!featureOn('instanceLabel') || !label || (window !== window.top && !inThisFrame)) {
            removeInstanceLabel();
            return;
        }
        const color = INSTANCE_COLORS[state.choices.labelColor] ?? INSTANCE_COLORS.blue;
        let badge = document.getElementById(INSTANCE_LABEL_ID);
        if (!badge && document.body) {
            badge = createElement('div', { id: INSTANCE_LABEL_ID, role: 'note' });
            document.body.append(badge);
        }
        if (badge) {
            badge.textContent = label;
            badge.setAttribute('aria-label', 'Instance: ' + label);
            badge.title = 'This instance: ' + label + ' (your label; change it in the settings, Ctrl + ;)';
            badge.style.cssText = 'position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483000;pointer-events:none;'
                + 'padding:1px 12px 2px;border-radius:0 0 9px 9px;font:600 11px/16px system-ui,-apple-system,"Segoe UI",sans-serif;'
                + 'color:#fff;background:' + color + ';box-shadow:0 1px 4px rgba(0,0,0,.25);white-space:nowrap';
        }
        state.titlePrefix.wanted = '[' + label + '] ';
        labelTitle();
        if (!state.instanceTitleObserver && typeof MutationObserver !== 'undefined' && document.head) {
            state.instanceTitleObserver = new MutationObserver(labelTitle);
            state.instanceTitleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
        }
    }

    function removeInstanceLabel() {
        document.getElementById(INSTANCE_LABEL_ID)?.remove();
        state.instanceTitleObserver?.disconnect();
        state.instanceTitleObserver = null;
        state.titlePrefix.wanted = '';
        labelTitle();
    }

    /**
     * Puts the wanted label in front of the tab title, in place of the one the app put there.
     * Only that one is taken away: a page can have a title such as "[DRAFT] Plan" of its own.
     */
    function labelTitle() {
        const { wanted, shown } = state.titlePrefix;
        const title = document.title;
        if (!(wanted && title.startsWith(wanted))) {
            const own = shown && title.startsWith(shown) ? title.slice(shown.length) : title;
            if (wanted + own !== title) document.title = wanted + own;
        }
        state.titlePrefix.shown = wanted;
    }

    /* ====================================================================== *
     * 18. Keyboard shortcuts, start-up and the test API
     * ====================================================================== */

    /**
     * Any of Ctrl, Cmd or Option/Alt. Safari keeps Cmd + / for itself (show or hide the
     * status bar) and never passes it to the page, so Option + / and Ctrl + / must work too.
     */
    const hasShortcutModifier = (event) => event.ctrlKey || event.metaKey || event.altKey;

    /**
     * Recorded shortcuts: "keys:" + the modifiers + the physical key (KeyboardEvent.code), for
     * example "keys:ctrl+shift+KeyP". The physical key is the same on every keyboard layout.
     */
    const RECORDED_SHORTCUT = /^keys:(?:(?:ctrl|alt|shift|meta)\+)+[A-Za-z0-9]+$/;
    const isRecordedShortcut = (value) => RECORDED_SHORTCUT.test(String(value ?? ''));
    const MODIFIER_CODE = /^(?:Control|Alt|Shift|Meta|OS)(?:Left|Right)?$/;

    /** Keys the browser keeps for itself (close tab, new window...) and cannot be shortcuts. */
    const BROWSER_KEYS = new Set(['KeyW', 'KeyT', 'KeyN', 'KeyQ', 'Tab', 'F4']);

    /** @returns {string|null} The recorded form of a key press, or null for a modifier alone or no modifier. */
    function shortcutFromEvent(event) {
        if (!event.code || MODIFIER_CODE.test(event.code) || !hasShortcutModifier(event)) return null;
        const modifiers = [event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift', event.metaKey && 'meta'].filter(Boolean);
        return 'keys:' + modifiers.join('+') + '+' + event.code;
    }

    /** "keys:ctrl+shift+KeyP" as "Ctrl + Shift + P" (Option and Cmd on a Mac). */
    function describeShortcut(value) {
        if (!isRecordedShortcut(value)) return '';
        const parts = value.slice('keys:'.length).split('+');
        const code = parts.pop();
        const names = { ctrl: 'Ctrl', alt: IS_MAC ? 'Option' : 'Alt', shift: 'Shift', meta: IS_MAC ? 'Cmd' : 'Win' };
        const keyNames = { Slash: '/', Semicolon: ';', Comma: ',', Period: '.', Quote: "'", Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Space: 'Space' };
        const key = keyNames[code] ?? code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ');
        return [...parts.map((part) => names[part]), key].join(' + ');
    }

    /**
     * Why recorded keys cannot be the palette shortcut, or '' when they can.
     * @returns {string}
     */
    function shortcutProblem(event, value) {
        if (!value) return '';
        if ((event.ctrlKey || event.metaKey) && BROWSER_KEYS.has(event.code)) return 'The browser keeps ' + describeShortcut(value) + ' for itself. Try other keys.';
        if (matchShortcut(event, 'alt-k') === 'settings') return describeShortcut(value) + ' opens these settings. Try other keys.';
        return '';
    }

    /**
     * Which shortcut a key press is, on any keyboard layout. "/" and ";" are matched by the
     * character they type, with or without Shift, so layouts where "/" is Shift + 7 (German,
     * Spanish, Nordic, Swiss...) and ";" is Shift + comma work like a US keyboard. The
     * physical key is not used for "/": on those layouts it is "-", and Ctrl + - is zoom out.
     * Option + / types "÷" on a US Mac. K is matched by position, so the character Option
     * types does not matter.
     *
     *   Palette (the "Palette shortcut" choice):
     *     slash  Ctrl / Cmd / Option + /   (default)
     *     mod-k  Ctrl / Cmd + K
     *     alt-k  only the fallback below
     *   Option/Alt + K                               -> palette, always
     *   Ctrl / Cmd / Option + ;  (Shift if needed)   -> settings, always
     *   Option/Alt + Shift + K                       -> settings, always
     *
     * @param {KeyboardEvent} event
     * @param {'slash'|'mod-k'|'alt-k'} [shortcut] Defaults to the user's choice.
     * @returns {'palette'|'settings'|null}
     */
    function matchShortcut(event, shortcut = state.choices.shortcut) {
        if (!hasShortcutModifier(event)) return null;
        const onlyAlt = event.altKey && !event.ctrlKey && !event.metaKey;
        if (onlyAlt && event.code === 'KeyK') return event.shiftKey ? 'settings' : 'palette';
        // Option + ; types an ellipsis on a US Mac.
        if (event.key === ';' || (event.code === 'Semicolon' && (event.key === ':' || (event.altKey && event.key === '\u2026')))) return 'settings';
        if (isRecordedShortcut(shortcut)) return shortcutFromEvent(event) === shortcut ? 'palette' : null;
        if (shortcut === 'mod-k') {
            return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === 'KeyK' ? 'palette' : null;
        }
        if (shortcut === 'slash' && (event.key === '/' || event.key === '\u00f7')) return 'palette';
        return null;
    }

    /**
     * The palette opens only when this UI is switched on; the same keys close it.
     * Settings always open, so a UI can be switched back on.
     * Listens in the capture phase so page handlers that stop propagation cannot swallow the keys.
     */
    function bindKeyboardShortcuts() {
        window.addEventListener('keydown', (event) => {
            if (state.recordingShortcut) return; // the settings are recording new keys
            // The focus can be lost to the page (its own scripts move it): Escape still closes the dialog.
            if (event.key === 'Escape' && isPaletteOpen() && !isComposing(event) && !event.composedPath().includes(state.palette.overlay)) {
                event.preventDefault();
                event.stopPropagation();
                closePalette();
                return;
            }
            const shortcut = matchShortcut(event);
            if (shortcut === 'settings') {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) showSettingsView();
                return;
            }
            if (shortcut === 'palette' && state.enabled.app) {
                event.preventDefault();
                event.stopPropagation();
                if (event.repeat) return; // held down: once is enough
                if (isPaletteOpen()) {
                    closePalette();
                } else {
                    openPalette();
                }
                return;
            }
            const line = state.enabled.app && state.commandShortcuts.size ? state.commandShortcuts.get(shortcutFromEvent(event) ?? '') : null;
            if (line) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) runCommandLine(line);
            }
        }, true);
    }

    /** The palette's state for the ATF tests (copies: changing them changes nothing). */
    function testApiState() {
        return {
            uiContext: uiContext(),
            enabled: { ...state.enabled },
            choices: { ...state.choices },
            decorationsActive: state.decorationsActive,
            isNextTop: IS_NEXT_TOP,
            workspaceNamesActive: state.workspaceNames.active,
            headerContextShown: !!state.header.data && featureOn('headerContext'),
            timing: { ...state.timing },
            sessionEnded: state.sessionEnded,
            paletteOpen: isPaletteOpen(),
            commandCount: state.commandsByName.size,
            builtInCount: BUILT_IN_COMMANDS.length,
            sharedCount: state.sharedCommands.length,
            customCount: state.customCommands.length,
            server: { ...state.server }
        };
    }

    /** Test API entries that take defaults or wrap a function (the page context, a found list...). */
    function testApiWrappers() {
        return {
            getCommand: (cmd) => state.commandsByName.get(cmd) ?? null,
            /** Tests: shows a label in this window without saving it. */
            previewLabelText: (text) => { state.choices.labelText = cleanLabelText(text); },
            searchEntries: (text, context) => searchEntries(text, context ?? getPageContext()).map((entry) => entry.cmd),
            hiddenForPage: (text, context) => searchEntries(text, context ?? getPageContext()).hiddenForPage.map((entry) => entry.cmd),
            commandFitsPage: (cmd, context) => commandFitsPage(state.commandsByName.get(cmd), context ?? getPageContext()),
            getPageContextKind: () => getPageContext().kind,
            toggleSysIdColumn: () => toggleSysIdColumn(),
            toggleCellCopy: () => toggleCellCopy(),
            diagnosticsUrl: (kind, args = [], context) => diagnosticsUrl(kind, args, context ?? getPageContext()),
            checkableTables: () => [...CHECKABLE_TABLES],
            /** Checks the code on the open script form (as "lint" does there). @returns {Promise<boolean>} false when not on one */
            checkCode: async () => {
                const win = checkableFormWindow();
                if (!win) return false;
                await runCodeCheck(win);
                return true;
            },
            builtInCommands: () => BUILT_IN_COMMANDS.map((command) => command.cmd),
            buildCommandUrl: (cmd, args = [], context) => buildCommandUrl(state.commandsByName.get(cmd), args, context ?? getPageContext()),
            readinessProblem: (cmd, args = [], context) => readinessProblem(state.commandsByName.get(cmd), args, context ?? getPageContext()),
            validateCustomCommands: (items) => validateCustomCommands(items),
            fillMandatoryFields: () => fillMandatoryFields(findFormWindow()),
            listCells: () => { const found = findList(); return found ? listCells(found) : null; },
            commandShortcuts: () => Object.fromEntries(state.commandShortcuts),
            showQueryEditor: (query) => showQueryEditor(getPageContext(), query ?? ''),
            showCatalogItemInfo: (context) => showCatalogItemInfo(context ?? getPageContext()),
            listSysIds: () => { const found = findList(); return found ? listSysIds(found) : null; },
            uiActionLink: (id, options) => uiActionLink(id, options),
            debuggerWindowFound: () => !!debuggerWindow(),
            shortcutFromEvent: (eventLike) => shortcutFromEvent({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, key: '', code: '', ...eventLike }),
            matchShortcut: (eventLike, shortcut) => matchShortcut({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, key: '', code: '', ...eventLike }, shortcut)
        };
    }

    /** Test API entries that are the palette's own functions. */
    function testApiFunctions() {
        return {
            parseInput,
            fuzzyMatches,
            frecencyScore,
            getPageContext,
            glideRecordSnippet,
            openPalette,
            closePalette,
            toggleTechnicalNames,
            showFieldInfo,
            fillWorkspaceForm,
            portalForms,
            fillPortalForms,
            multiRowTestRow,
            splitTimeFilters,
            withTimeFilters,
            describeQuery,
            queryToLines,
            linesToQuery,
            formatListCells,
            logRecordRefs,
            maskPrivate,
            referenceQualifierText,
            showRelatedListCounts,
            formatScriptFields,
            runCommandLine,
            showProblemReport,
            showInstanceHealth,
            workspaceFormApi,
            decoratePortalWidgets,
            removePortalWidgetNames,
            decoratePortalItems,
            removePortalItemLinks,
            showPortalFieldInfo,
            showRecordInfo,
            changeFormForDebugging,
            showFormValues,
            applyInstanceLabel,
            decorateClassicUiActions,
            performanceReport,
            isWorkspaceTarget,
            onWorkspaceLinkClick,
            showAccessCheck,
            confirmAddToUpdateSet,
            policyProblem,
            unknownFields,
            fieldCondition,
            openEditsOf,
            otherOpenEdits,
            addListColumns,
            toggleFormLog,
            showScratchpad,
            showAttachments,
            showAttachmentPaste,
            showFieldEditor,
            copyRecordUrl,
            previewKind,
            formSnapshot,
            snapshotChanges,
            showVersionCompare,
            parseVersionPayload,
            versionDifferences,
            describeChange,
            workspaceLauncherUrl,
            startTicker,
            decorateWorkspaceUiActions,
            removeUiActionLinks,
            removeInstanceLabel,
            sessionDebugUrl,
            decoratePortalForms,
            removePortalDecorations,
            exportSettings,
            parseSettings,
            importSettings,
            describeShortcut,
            decorateWorkspaceFields,
            decorateWorkspaceLists,
            decorateBuilderNames,
            showWorkspaceFieldInfo,
            removeWorkspaceDecorations,
            loadHeaderContext,
            renderHeaderContext,
            themeColors,
            contrastRatio,
            updateThemeColors
        };
    }

    /** Read-only API used by the ATF suite and for debugging from the console. */
    function exposeTestApi() {
        Object.defineProperty(window, 'InstanceAdminUtilities', {
            configurable: false,
            enumerable: false,
            writable: false,
            value: Object.freeze({
                version: CONFIG.version,
                config: CONFIG,
                PERF_BUDGET_MS: PERF.budgetMs,
                INSTANCE_COLORS,
                getState: testApiState,
                ...testApiWrappers(),
                ...testApiFunctions()
            })
        });
    }

    /**
     * Applies the switches to this window: technical names, the header, Workspace names.
     * Called at start-up (cached switches), when the server answers, and on changes.
     */
    function syncFeatures() {
        syncUiActionLinks();
        syncEditWarning();
        if (IS_NEXT_TOP) {
            syncHeaderContext();
            syncWorkspaceNames();
            return;
        }
        if (uiContext() === 'portal') {
            syncPortalNames();
            syncPortalWidgets();
            syncPortalItemLinks();
            if (!state.enabled.app && isPaletteOpen() && !state.palette.dialog.querySelector('[data-sn-tn-switch]')) closePalette();
            return;
        }
        if (uiContext() !== 'classic' || isClassicShell()) return;
        if (featureOn('classic') && !state.decorationsActive && !state.decorationsHiddenByUser) {
            decoratePage();
        } else if (!featureOn('classic') && state.decorationsActive) {
            removeDecorations();
        }
        if (!state.enabled.app && isPaletteOpen() && !state.palette.dialog.querySelector('[data-sn-tn-switch]')) closePalette();
    }

    function applySwitches(switches) {
        for (const key of Object.keys(SWITCH_PREFERENCES)) state.enabled[key] = switchValue(key, switches?.[key]);
        for (const key of Object.keys(CHOICE_PREFERENCES)) state.choices[key] = choiceValue(key, switches?.[key]);
        state.choices.labelText = cleanLabelText(switches?.labelText);
        applyThemeChoice();
        syncFeatures();
        applyInstanceLabel();
    }

    /** Keeps windows in step: a switch saved in one window applies in the others. */
    function bindStorageSync() {
        window.addEventListener('storage', (event) => {
            if (event.key === storageKey(CONFIG.storage.switches) && event.newValue) {
                try {
                    applySwitches(JSON.parse(event.newValue));
                } catch { /* ignore a bad value */ }
            } else if (event.key === storageKey(CONFIG.storage.contextChanged)) {
                onContextChangedElsewhere();
            } else if (event.key === storageKey(CONFIG.storage.contextSeen)
                && event.newValue !== JSON.stringify(JSON.stringify(state.header.data))) {
                onContextChangedElsewhere();
            }
        });
        // Back on this tab: the theme, the scope or the update set may have changed in another one.
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            updateThemeColors();
            if (IS_NEXT_TOP) refreshHeaderContext();
        });
        if (IS_NEXT_TOP) watchPlatformMenu();
    }


    /**
     * The user's own settings. When they cannot be read, the switches of the last visit stay and
     * the rest of the app still starts. What the user changes meanwhile is newer than the answer.
     */
    async function loadPreferences() {
        const current = () => ({ ...state.enabled, ...state.choices });
        const shortcuts = () => JSON.stringify([...state.commandShortcuts]);
        const before = { switches: current(), customCommands: state.customCommands, shortcuts: shortcuts() };
        let loaded;
        try {
            loaded = await fetchPreferences();
        } catch (error) {
            log.warn('Could not load your settings; those of the last visit are used.', error);
            return;
        }
        if (state.customCommands === before.customCommands) loadCustomCommands(loaded.customCommands);
        if (shortcuts() === before.shortcuts) loadCommandShortcuts(loaded.commandShortcuts);
        const changed = Object.entries(current()).filter(([key, value]) => value !== before.switches[key]);
        applySwitches({ ...loaded.switches, ...Object.fromEntries(changed) });
        rememberSwitches();
    }

    /** Fresh switches, team and custom commands from the server. */
    async function loadFromServer() {
        await loadPreferences();
        if (!state.server.loaded && (state.enabled.app || IS_NEXT_TOP)) await loadServerConfig();
        rebuildCommandIndex();
        // Classic pages know the role in the browser; the shell's top window only after GET /config.
        if (!IS_NEXT_TOP || state.server.loaded) bindWorkspaceLinks();
        // Always: the top window keeps the settings shortcut working in Workspaces, even when the app is off.
        ensureTopInstance();
        runWorkspaceLauncher().catch((error) => log.warn('Workspace launcher failed', error));
        // A classic page loading in the shell is a good moment to refresh the header.
        if (featureOn('headerContext') && !IS_NEXT_TOP && isInsideNextShell()) writeStorage(CONFIG.storage.contextChanged, Date.now());
    }

    function isInsideNextShell() {
        try {
            return window !== window.top && window.top.location.pathname.startsWith('/now/');
        } catch {
            return false;
        }
    }

    /** Classic pages: the role is known in the browser, and cached switches apply at once. */
    function startOnClassicPage() {
        if (!currentUserHasRole(CONFIG.userRole)) return;
        rebuildCommandIndex();
        bindKeyboardShortcuts();
        bindStorageSync();
        watchTheme();
        exposeTestApi();
        const cached = readStorage(CONFIG.storage.switches, null);
        if (cached) applySwitches(cached); // decorates now, while the page is still being parsed
        loadFromServer().catch((error) => log.warn('init failed', error));
    }

    /**
     * The Next Experience top window: no roles in the browser here, so the app's REST API
     * decides (GET /config answers 403 without x_iau_app.user).
     */
    async function startInNextTop() {
        rebuildCommandIndex();
        await loadServerConfig({ quiet: true }); // 403 means no access: stop without a message
        if (!state.server.loaded) return;
        bindKeyboardShortcuts();
        bindStorageSync();
        watchTheme();
        bindWorkspaceFieldInfo();
        // Not in the capture phase: a page that uses the key itself comes first.
        window.addEventListener('keydown', onReloadKey);
        exposeTestApi();
        const cached = readStorage(CONFIG.storage.switches, null);
        if (cached) applySwitches(cached);
        await loadFromServer();
    }

    /**
     * Portal pages: no roles in the browser either, so the REST API decides, as in the Next
     * Experience top window. The loader only runs here for users it has seen pass the role check.
     */
    async function startInPortal() {
        rebuildCommandIndex();
        await loadServerConfig({ quiet: true });
        if (!state.server.loaded) return;
        bindKeyboardShortcuts();
        bindPortalFieldInfo();
        bindStorageSync();
        watchTheme();
        exposeTestApi();
        const cached = readStorage(CONFIG.storage.switches, null);
        if (cached) applySwitches(cached);
        await loadFromServer();
    }

    Object.defineProperty(window, '__iauPaletteLoaded', { value: true, configurable: false, enumerable: false, writable: false });

    if (IS_NEXT_TOP) {
        startInNextTop().catch((error) => log.warn('init failed', error));
    } else if (isPortalPage()) {
        startInPortal().catch((error) => log.warn('init failed', error));
    } else if (document.documentElement) {
        // Do not wait for DOMContentLoaded: the observer decorates the form as it is parsed.
        startOnClassicPage();
    }
})();
