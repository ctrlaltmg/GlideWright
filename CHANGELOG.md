# Changelog

## Unreleased

- `npm run setup` runs the ATF suite again: it opens the Client Test Runner in scheduled mode, which the CI/CD API needs (every test was skipped without it), and waits long enough for the whole suite.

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
