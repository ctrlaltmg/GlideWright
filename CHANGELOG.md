# Changelog

## 1.1.1

If you come from 1.0.0, read the security notice of 1.1.0 below. The global loader and helper did not change since 1.1.0.

### Fixed
- Workspaces: reloading with `Cmd + R`, `Ctrl + R` or `F5` keeps the app. The page used to come back without it, for example after switching the update set. The browser's reload button still starts a Workspace without the app: ServiceNow loads no UI Scripts there.
- The launcher page no longer stays in the browser history, where going Back to it opened the Workspace again.

## 1.1.0

**Security notice.** Version 1.0.0 can let somebody approve a release they had a part in: it only looked at who created a change, not at who last changed it, and it accepted approvals while impersonating. If you use Releases, update, and look again at the releases approved with 1.0.0: compare the approver with the people who last changed the update sets in them. The other fixes under *Security* concern all users.

Update the global loader and helper together with the app (`npm run setup` does; with the XML files, import the batch file): the app needs the new update set helper.

### Security
- Releases: nobody approves a release when they last changed one of its update sets or updates, edited it, or took an update set out of it. Before, only the creator of a change counted.
- Releases: with separation of duties on, nobody submits or approves while impersonating. Log entries name the real person.
- Releases: approving needs the log entry of the submission with the same fingerprint, and marking as deployed the one of the approval, so an edited description is not enough.
- Regulated mode: a release refuses uncommitted update sets at any depth, changes captured in the parent, and change requests that are not active. A mistyped policy value counts as on.
- The server refuses the REST calls of commands that are turned off, and bodies that are not what it expects.
- Custom and team command addresses can no longer leave the instance through control characters, a backslash or another address after the first `/`.
- The script runner logs the whole script, in several entries when it is long, and does not run when an entry is missing or cut.
- `npm run retarget -- --out` no longer deletes a folder it did not make, or a copy that holds a git repository. The installer starts no shell, opens only `https:` addresses, and checks aliases and scopes before it uses them.
- Privacy mode also covers footers, errors, tooltips and shortened text.
- Patched versions of four packages that the ServiceNow SDK uses to build. None of them is in the app.

### Added
- `list.copy all` copies every record of the list's filter, at most 5,000.
- `field.info` in Workspaces and portals.
- Two rules in the code check: APIs that exist only in the global scope, and code nested too deep to read.
- The Setup check offers an update of the global loader when it is older than the app.
- `SHA256SUMS` with the release files.
- Two ATF tests, for users without a role and for refused requests: 44 in all.

### Fixed
- `npm run setup` runs the ATF suite again: it opens the Client Test Runner in scheduled mode, which the CI/CD API needs (every test was skipped without it), and waits long enough for the whole suite.
- Pickers: Enter no longer acts on the rows of the previous search.
- `unimp` works, also in another tab and without the power role, once the server confirms the impersonation.
- Diagnostics and Releases say that the session has ended, instead of showing no errors or a technical message, and show the server's own messages.
- Code check: quick fixes for `==`, `var` and `gs.log` are offered only where they keep what the script does; fewer false alarms, and more cases found.
- A step of a release or a script run is no longer refused when ServiceNow shows its new log entry a moment late: the app looks again for up to two seconds.
- Long log entries no longer freeze the Errors tab.
- The Production tab compares one batch at a time.
- The sys_id search no longer reports a record of a table without sys_ids for an id that does not exist.
- The deep sys_id search skips views, time series tables and tables closed to other applications, stops after 10 seconds and says so. It no longer adds a cross-scope privilege for every table to the current update set.
- `list.copy`: cells that a spreadsheet would run as a formula are made harmless. `copy.gr` writes any query as a valid string.
- List titles get the name of their own list on pages with several lists.
- A failed answer no longer makes the header or the loader ask again on every page.
- Diagnostics and Releases say "not complete" when they could not read everything, instead of showing no findings.
- An unexpected answer of the server gives a plain message.
- `npm run uninstall` works out the scope from the installed app, and reports a failure when anything of the app is left.
- Setup, the Setup check and uninstall leave a global script of somebody else alone when it only has the same name.
- One message asks to reload the tab when two versions of the app run in it.

## 1.0.0

The first public release of GlideWright – Instance Administrator Utilities.

### Everyday work
- Command palette with 187 commands that know the page you are on, in the Classic UI, Next Experience, Workspaces, Service Portal and Employee Center. List filters on any field, a preview of what a command finds, your own and team commands, and keyboard shortcuts for any of them.
- Technical names as small pills on forms, lists, Workspaces, portals and catalog items, added while the page loads so nothing shifts.
- The current scope and update set in the header, one click to switch or to open the update set, the same in every tab.
- Tools for records, lists and forms: sys_id lookup, XML, versions, compare, access check, copy a list, test data, related list counts, field details.

### Diagnostics
- The errors in the logs grouped by criticality, with their likely cause and fix.
- A code check for ServiceNow and JavaScript mistakes, on the Diagnostics page and in the script editor, with fixes and rules you can set.
- Everything that sets, controls or reads a field, and the instance against ServiceNow's recommendations. Every finding links to the documentation.

### Releases and control
- Releases: committed update sets in one parent batch, checked, fixed with a SHA-256 fingerprint, approved by somebody who had no part in it, and compared in production with what was approved.
- Update set manager, a check of a single update set, and a warning on records with a change in another open update set.
- Regulated mode, a list of commands to turn off, and an audit trail in ServiceNow's application log.

### Design
- No tables of its own, no outside requests, no telemetry. Settings are user preferences and follow the instance theme.
- `npm run setup` installs the app under your instance's vendor prefix and runs its ATF suite; `npm run uninstall` removes the global parts. Update set files for an installation without the SDK.
