/**
 * Handlers of the Scripted REST API "Instance Administrator Utilities" (/api/x_iau_app/iau/...).
 *
 * A server module, as the SDK recommends for REST handlers: src/fluent/server.now.ts imports
 * these functions as the routes' scripts. The logic stays in the Script Include IAUService,
 * which the documentation page and the ATF suite call by name too.
 *
 * The REST ACL (rest_endpoint, role x_iau_app.user) admits only users of the app; each handler
 * checks the role again, and the power features check the power role.
 */
import { IAUGovernance, IAUReleases, IAUService } from '@servicenow/glide/x_iau_app'

const USER_ROLE_MESSAGE = 'The x_iau_app.user role is required.'

/** Sends a JSON body with a status. */
function send(response, status, body) {
    response.setStatus(status)
    response.setBody(body)
}

/** Sends a 403 and returns null when the caller lacks the user role; otherwise the service. */
function serviceForUser(response) {
    const service = new IAUService()
    if (!service.hasUserAccess()) {
        send(response, 403, { error: { message: USER_ROLE_MESSAGE } })
        return null
    }
    return service
}

/** The parsed JSON body of a POST, or an empty object. */
function bodyOf(request) {
    return request.body && request.body.data ? request.body.data : {}
}

/** GET /config: team commands, feature flags and the caller's access. */
export function getConfig(request, response) {
    const service = serviceForUser(response)
    if (service) send(response, 200, service.getConfig())
}

/** GET /version: the app version and the palette's cache key. */
export function getVersion(request, response) {
    const service = serviceForUser(response)
    if (service) send(response, 200, { version: IAUService.VERSION, cacheKey: service.getCacheKey() })
}

/** GET /sysid/{sys_id}?deep=true: which table a sys_id belongs to. */
export function getSysId(request, response) {
    const service = serviceForUser(response)
    if (!service) return
    const sysId = String(request.pathParams.sys_id || '').toLowerCase()
    if (!/^[0-9a-f]{32}$/.test(sysId)) {
        send(response, 400, { error: { message: 'A sys_id has 32 hexadecimal characters.' } })
        return
    }
    const deep = String(request.queryParams.deep || '') === 'true'
    send(response, 200, service.findSysId(sysId, deep))
}

/** GET /access?table=&operation=&sys_id=&field=&user=: the ACLs behind a user's access. */
export function getAccess(request, response) {
    const service = serviceForUser(response)
    if (!service) return
    const params = request.queryParams
    const first = (name) => (params[name] ? String(params[name]) : '')
    const outcome = service.checkAccess({
        table: first('table'),
        operation: first('operation'),
        sysId: first('sys_id'),
        field: first('field'),
        user: first('user'),
    })
    send(response, outcome.status, outcome.status === 200 ? outcome.result : { error: { message: outcome.message } })
}

/** POST /script_runs {script, scope}: checks a script-runner request and logs it before it runs. */
export function postScriptRun(request, response) {
    const body = bodyOf(request)
    const result = new IAUService().logScriptRun(body.script, body.scope)
    send(response, result.status, result.ok ? { scopeSysId: result.scopeSysId } : { error: { message: result.message } })
}

/** POST /update_set_records {table, sys_ids}: adds records to the caller's current update set. */
export function postUpdateSetRecords(request, response) {
    const body = bodyOf(request)
    const outcome = new IAUService().addToUpdateSet(body.table, body.sys_ids)
    send(response, outcome.status, outcome.result ? outcome.result : { error: { message: outcome.message } })
}

/* ---------- Releases, update sets and the audit log ----------
 * IAUReleases and IAUGovernance check the role, the state and the policy of every call. */

/** Sends what a service method returned. */
function sendOutcome(response, outcome) {
    send(response, outcome.status, outcome.result !== undefined ? outcome.result : { error: { message: outcome.message } })
}

const firstParam = (request, name) => (request.queryParams[name] ? String(request.queryParams[name]) : '')

/** GET /releases: every release and the policy in force. */
export function getReleases(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUReleases().list())
}

/** GET /releases/{sys_id} */
export function getRelease(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUReleases().get(request.pathParams.sys_id))
}

/** POST /releases {name, description, targetDate, change} */
export function postRelease(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUReleases().create(bodyOf(request)))
}

/** POST /releases/{sys_id}/{action} */
export function postReleaseAction(request, response) {
    if (!serviceForUser(response)) return
    const releases = new IAUReleases()
    const id = String(request.pathParams.sys_id || '')
    const body = bodyOf(request)
    const actions = {
        update: () => releases.update(id, body),
        add: () => releases.addSets(id, body.updateSets),
        remove: () => releases.removeSet(id, body.updateSet, body.reason),
        check: () => releases.check(id),
        submit: () => releases.submit(id, body.reason),
        approve: () => releases.approve(id, body.reason),
        reopen: () => releases.reopen(id, body.reason),
        deploy: () => releases.deploy(id, body.reason),
        cancel: () => releases.cancel(id, body.reason),
    }
    const name = String(request.pathParams.action || '')
    sendOutcome(response, Object.prototype.hasOwnProperty.call(actions, name) ? actions[name]() : { status: 404, message: 'Unknown action.' })
}

/** GET /release_candidates?text=: update sets that can join a release. */
export function getCandidates(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUReleases().candidates(firstParam(request, 'text')))
}

/** GET /release_incoming: retrieved release batches and whether they match what was approved. */
export function getIncoming(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUReleases().incoming())
}

/** GET /update_sets?all=true, ?check=<sys_id> or ?updates=<sys_id> */
export function getUpdateSets(request, response) {
    if (!serviceForUser(response)) return
    const releases = new IAUReleases()
    const check = firstParam(request, 'check')
    const updates = firstParam(request, 'updates')
    if (check) sendOutcome(response, releases.checkUpdateSet(check))
    else if (updates) sendOutcome(response, releases.updatesOf(updates))
    else sendOutcome(response, releases.updateSets(firstParam(request, 'all') === 'true'))
}

/** POST /update_sets/{action}: create, rename, complete, reopen or move. */
export function postUpdateSetAction(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUReleases().manageUpdateSet(request.pathParams.action, bodyOf(request)))
}

/** GET /audit?page=<n>: the audit entries in the application log, newest first. */
export function getAudit(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUGovernance().entries(firstParam(request, 'page')))
}

/** POST /audit {action, table, id, label, details}: an action the platform did in the browser. */
export function postAudit(request, response) {
    if (serviceForUser(response)) sendOutcome(response, new IAUGovernance().recordClientEvent(bodyOf(request)))
}
