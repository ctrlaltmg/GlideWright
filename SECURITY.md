# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use **Security > Report a vulnerability** on this repository's GitHub page (private vulnerability reporting), or contact the repository owner directly. Include the version, the instance release, and the steps to reproduce.

## What the app does

- **Access.** Everything needs the role `x_<prefix>_iau.user`; impersonation, the background-script runner and update set changes also need `x_<prefix>_iau.power`; releases have their own roles (`release_manager`, `release_approver`, `auditor`). Admins have all of them, but separation of duties holds for admins too. The browser checks are for convenience: a REST ACL admits only users of the app, and each REST handler checks the roles again on the server.
- **Risky tools.** Impersonation, the script runner, cache flush and logout ask for confirmation, with the safe choice focused.
- **Audit trail.** Releases, update set changes, script runs, impersonation and the app's other actions are entries in ServiceNow's application log (`syslog_app_scope`), whose source is the app's scope. ServiceNow records the user and the time itself, and its access rules let nobody edit or delete an entry, admins included. The app writes the entry before a server action, reads it back, and does nothing when it is not there.
- **Script runner.** Off by default: an admin turns it on with the property `x_<prefix>_iau.script_runner.enabled`. Every run is logged with the user, scope and script before it starts.
- **Policy.** `x_<prefix>_iau.policy.regulated` turns the strict rules on and `x_<prefix>_iau.policy.disabled_commands` turns single commands off. Both are writable by admins only and private, so update sets do not carry them.
- **Data.** The app has no tables. A release is its parent update set, with its state in the description. The app reads records through the platform's ACLs (the sys_id lookup uses `GlideRecordSecure`). On its own it writes only the user's own preferences and entries in the application log; everything else (switching the update set or scope, running a script, installing the loader from the docs page) happens only when the user asks for it.
- **Browser.** All text is written with `textContent`, never `innerHTML`. Custom and team command URLs must be relative paths on the same instance.
- **Credentials.** The app stores no credentials and calls no outside services.

## What it does not do

- The application log is rotated (on the instance it was tested on: 8 tables of 7 days). To keep entries longer, send the log to an archive of your own, for example with ServiceNow's Log Export Service. The approval itself is also in the parent update set, which is not rotated.
- Whoever may edit update sets (ServiceNow's `admin`, `update_set_admin` and `teamdev_user` roles) can also edit the description that holds a release. An approval is therefore compared with the contents again, and the log shows who approved. Someone who can run server scripts as admin can do anything a script can.
- Approving a release is not an electronic signature: nobody re-enters a password. For 21 CFR Part 11, ServiceNow's validated plug-in is [Approval with e-signature](https://www.servicenow.com/docs/r/build-workflows/approvals/approval-with-e-signature.html); it covers change requests, and regulated mode refuses a release without an approved change request.
- Entries with the source *browser* are reported by the browser, for actions the platform does there. A technical user can avoid them. ServiceNow's own logs (impersonation, transactions, record history) stay the reference.
- Commands turned off are off in this app. They do not take away what ServiceNow's own roles allow, such as Scripts - Background or impersonation from the user menu.
- The app has no certification and makes no compliance claim. Review it against your own controls, and qualify it like any other custom application, before you use it in a regulated environment.

## For your review: control by control

What reviewers of regulated instances usually ask for, what the app does, and what stays with you.

| Control | In the app | Yours to do |
|---|---|---|
| Least privilege | Five roles; nothing without one; every REST call checked again on the server | Give the roles through groups and review them |
| Separation of duties | Nobody approves a release they created, submitted, added to or made a change in, admins included | Keep the approver role apart from the others |
| Change control | Regulated mode needs an approved change request on this instance; contents are fixed with a SHA-256 fingerprint and compared again on approval and in production | Your change process, and ServiceNow's preview and commit |
| Electronic signature | None | Approval with e-signature on the change request, if you need it |
| Audit trail | Who, when, what, outcome and reason, in ServiceNow's log, which nobody can edit | Send the log to an archive; decide how long to keep it |
| Risky functions | One property turns off the script runner, impersonation, elevation, test data and form overrides; others by name | Set the property on every instance: update sets do not carry it |
| Data protection | No outside requests, no telemetry, no credentials stored; log entries hold names and sys_ids, not field values | Your instance's own access rules and hardening |
| Validation evidence | An ATF suite you can run on your instance, offline tests, source code and fixed record ids | Run the suite after every upgrade and keep its result |

## Privacy

The app sends nothing outside the instance: no analytics, no telemetry, no calls to other sites. Every request goes to the instance you are on, with your session. Settings are stored as your own user preferences, and caches stay in your browser's storage. The `report` command only copies text to your clipboard; it holds no instance name, user, URL query or record data.
