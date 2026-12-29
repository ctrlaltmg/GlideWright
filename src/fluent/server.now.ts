/**
 * What runs on the instance: the Script Include and the Scripted REST API the palette calls.
 * The Script Include stays a plain JavaScript file (Script Includes take a script string); the
 * REST handlers are server modules in src/server/modules, imported as functions.
 */
import { Acl, RestApi, ScriptInclude } from '@servicenow/sdk/core'
import {
    getAccess,
    getAudit,
    getCandidates,
    getConfig,
    getIncoming,
    getRelease,
    getReleases,
    getSysId,
    getUpdateSets,
    getVersion,
    postAudit,
    postRelease,
    postReleaseAction,
    postScriptRun,
    postUpdateSetAction,
    postUpdateSetRecords,
} from '../server/modules/rest'
import { userRole } from './app.now'

ScriptInclude({
    $id: Now.ID['iau_service'],
    name: 'IAUService',
    apiName: 'x_iau_app.IAUService',
    description: 'Server logic for the Instance Administrator Utilities REST API and ATF suite.',
    script: Now.include('../server/IAUService.js'),
    clientCallable: false,
    mobileCallable: false,
    active: true,
})

ScriptInclude({
    $id: Now.ID['iau_session'],
    name: 'IAUSession',
    apiName: 'x_iau_app.IAUSession',
    description: 'Tells the global helper whether the session impersonates somebody, which global scripts may not ask themselves.',
    script: Now.include('../server/IAUSession.js'),
    // The global helper calls it, so it must be open to other scopes.
    accessibleFrom: 'public',
    clientCallable: false,
    mobileCallable: false,
    active: true,
})

ScriptInclude({
    $id: Now.ID['iau_governance'],
    name: 'IAUGovernance',
    apiName: 'x_iau_app.IAUGovernance',
    description: 'The policy an administrator sets for the app (regulated mode, commands turned off) and its audit entries in the application log.',
    script: Now.include('../server/IAUGovernance.js'),
    clientCallable: false,
    mobileCallable: false,
    active: true,
})

ScriptInclude({
    $id: Now.ID['iau_releases'],
    name: 'IAUReleases',
    apiName: 'x_iau_app.IAUReleases',
    description: 'Releases made of a parent batch update set: contents, checks, approval, fingerprint, and the update set manager.',
    script: Now.include('../server/IAUReleases.js'),
    clientCallable: false,
    mobileCallable: false,
    active: true,
})

const JSON_ONLY = 'application/json'

/** Only users of the app may call the API. Each handler checks the roles again. */
const restAcl = Acl({
    $id: Now.ID['acl_rest_api'],
    type: 'rest_endpoint',
    name: 'x_iau_app.rest_api',
    operation: 'execute',
    roles: [userRole],
    description: 'The Instance Administrator Utilities REST API (/api/x_iau_app/iau), for users of the app.',
})

/** /api/x_iau_app/iau/... */
RestApi({
    $id: Now.ID['rest_api'],
    name: 'Instance Administrator Utilities',
    serviceId: 'iau',
    shortDescription: 'Configuration, sys_id lookup, access checks, update set additions and script-runner audit for the command palette.',
    // Set here only: ServiceNow does not let a GET route have its own.
    consumes: JSON_ONLY,
    produces: JSON_ONLY,
    enforceAcl: [restAcl],
    routes: [
        {
            $id: Now.ID['rest_config'],
            name: 'Get configuration',
            path: '/config',
            script: getConfig,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_version'],
            name: 'Get version',
            path: '/version',
            script: getVersion,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_sysid'],
            name: 'Find sys_id',
            path: '/sysid/{sys_id}',
            script: getSysId,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_script_runs'],
            name: 'Log script run',
            path: '/script_runs',
            method: 'POST',
            script: postScriptRun,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_access'],
            name: 'Check access',
            path: '/access',
            script: getAccess,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_update_set_records'],
            name: 'Add records to the update set',
            path: '/update_set_records',
            method: 'POST',
            script: postUpdateSetRecords,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_releases'],
            name: 'List releases',
            path: '/releases',
            script: getReleases,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_release_create'],
            name: 'Create a release',
            path: '/releases',
            method: 'POST',
            script: postRelease,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_release'],
            name: 'Get a release',
            path: '/releases/{sys_id}',
            script: getRelease,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_release_action'],
            name: 'Change a release',
            path: '/releases/{sys_id}/{action}',
            method: 'POST',
            script: postReleaseAction,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_release_candidates'],
            name: 'Update sets that can join a release',
            path: '/release_candidates',
            script: getCandidates,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_release_incoming'],
            name: 'Retrieved release batches',
            path: '/release_incoming',
            script: getIncoming,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_update_sets'],
            name: 'Open update sets, their changes or a check',
            path: '/update_sets',
            script: getUpdateSets,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_update_set_action'],
            name: 'Change an update set',
            path: '/update_sets/{action}',
            method: 'POST',
            script: postUpdateSetAction,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_audit'],
            name: 'Read the audit entries',
            path: '/audit',
            script: getAudit,
            enforceAcl: [restAcl],
        },
        {
            $id: Now.ID['rest_audit_event'],
            name: 'Report a browser action to the audit log',
            path: '/audit',
            method: 'POST',
            script: postAudit,
            enforceAcl: [restAcl],
        },
    ],
})
