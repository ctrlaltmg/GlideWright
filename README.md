# GlideWright – Instance Administrator Utilities

**Utilities for ServiceNow administrators and developers.** Technical names everywhere, the current scope and update set always in view, and a keyboard-driven command palette.

**[Read the documentation and try the live demo](https://ctrlaltmg.github.io/GlideWright/)** without installing anything.

> GlideWright is the name of this repository. The app itself is called **Instance Administrator Utilities**: that is the name you see in ServiceNow, in its menu and in its records.

![The command palette on an incident form](docs/screenshots/palette.png)

A scoped application, built with the [ServiceNow SDK](https://github.com/servicenow/sdk) (Fluent). Free and open source under the [MIT license](LICENSE). Not affiliated with or endorsed by ServiceNow.

| | |
|---|---|
| **Version** | 1.1.1. Try it on a sub-production instance first; see [Known limits](#known-limits) |
| **Scope** | `x_<your vendor prefix>_iau`: the installer takes the prefix of the instance |
| **Tested on** | ServiceNow Brazil on a personal developer instance: Next Experience, Classic UI, Service Operations Workspace, Service Portal and Employee Center ([TESTING.md](TESTING.md)) |
| **Install** | `npm run setup`, or one update set batch: [INSTALL.md](INSTALL.md) |
| **Tests** | 44 ATF tests covering every feature, plus offline tests of the build and the installer |

## Quick start

```bash
git clone https://github.com/ctrlaltmg/GlideWright.git && cd GlideWright
```

```bash
npm install
```

```bash
npm run setup
```

Then open any page in the instance and press `Option/Alt + K` (or `Ctrl + /`). `Ctrl + ;` opens your settings.

## Highlights

- **187 commands** that know the page you are on: `dict`, `acl`, `xml`, `versions`, `diff`, `access` work on the open form or list.
- **Technical names** on Classic UI forms and lists, Workspace forms and lists, and portal forms and catalog items, added while the page loads so nothing shifts.
- **Scope and update set in the header**, one click to switch, with an amber dot on a Default update set.
- **Diagnostics**: `log.scan` groups the errors in the logs by criticality with their likely cause and fix, `lint` and `lint.app` check scripts for common ServiceNow mistakes (on a script form, in the editor before saving), `field.who` lists everything that sets, controls or reads a field, and the Best practices tab checks the instance against ServiceNow's recommendations. Every finding links to ServiceNow's docs.
- **Releases**: committed update sets grouped into one parent batch, checked, approved by somebody else, and compared in production with the fingerprint they carry.
- **For regulated environments**: one property turns the strict rules on (no script runner, impersonation or form overrides; separation of duties, an approved change and reasons for releases), and every action is recorded in ServiceNow's own log. It is not a certification: see [Releases and regulated environments](#releases-and-regulated-environments).
- **Admin tools**: sys_id lookup, code search, fill a form with test data, add to update set, compare versions, impersonation and a logged script runner.
- **Your own settings**: every option is a personal preference, set in the palette's settings; copy them to another instance in one paste.
- **No tables of its own**: it adds none to your instance. Settings are user preferences, releases are update sets, and the audit trail is ServiceNow's application log.
- **Polished**: follows the instance theme, dark and custom ones included (or light, dark, system), Apple-style motion that respects *reduce motion*, works with any keyboard layout.

## Screenshots

| | |
|---|---|
| ![Technical names on a classic form](docs/screenshots/form-names.png) **Technical names on a form.** Field names as small pills, choice values next to their labels. | ![Field details](docs/screenshots/field-details.png) **Field details.** Double-click a label: type, value, dictionary, client scripts and UI policies. |
| ![Technical names on a list](docs/screenshots/list-names.png) **Lists.** Column names and table links. | ![Workspace](docs/screenshots/workspace.png) **Workspaces.** Field names as the same pills on Workspace forms and lists, and the palette. |
| ![Update set switcher](docs/screenshots/header.png) **Update set switcher.** Opens from the header; the icon opens the update set in a new tab. | ![Access check](docs/screenshots/access.png) **Access check.** Which ACLs decide whether a user can read or write. |
| ![Portal](docs/screenshots/portal.png) **Portals.** Variable names as pills on Employee Center catalog items, and a link to the item's record next to its title. | ![Settings](docs/screenshots/settings.png) **Settings.** Grouped in tabs that always fit the window; every switch is your own (`Ctrl + ;`), and you can copy them to other instances. |
| ![Compare versions](docs/screenshots/diff.png) **Compare versions.** A record against its versions, field by field. | ![Documentation](docs/screenshots/docs.png) **Documentation.** On GitHub Pages, and in the instance with a Setup check. With a live demo. |

---

## Features

### Technical names

| Where | Example |
|---|---|
| Classic form labels | Short description `short_description` (the name as a small pill) |
| Choice options | `2 - High \| 2` |
| Classic list columns and titles | Number `number`, Incidents `incident ↗` (pills) |
| Workspace form fields, drop-downs included | Caller `caller_id` (pill) |
| Workspace choices | `New \| 1` |
| Workspace list columns | Number `number` (pill) |
| Portal forms and catalog items (Service Portal, Employee Center) | Topic `topic`, Edit Ownership Group `edit_group` (pills) |

- Names are added while the page loads, so labels do not change after the page is shown.
- Field names are the same small pills everywhere: Classic UI, Workspaces and portals. The label text itself is not changed. Choice values follow after ` | ` in the option text, because a drop-down option cannot hold a pill.
- Double-click a label (Classic UI, Workspace or portal) for field details: type, reference, value, mandatory, dictionary entry or variable definition, and links.
- On portals, an optional link to the widget editor shows at the corner of the widget under the pointer (setting *Widget links in portals*, off by default). It is drawn over the page and never changes its layout.
- On portals, an optional link opens the record of a catalog item, record producer or order guide in the backend, to edit it: next to the item's title, and at the corner of the item under the pointer in lists of items (setting *Catalog item links in portals*, off by default, or `tn.items`).
- `tn` hides or shows them on the current page without a reload.

### Scope and update set in the header

The current application scope and update set sit right of the search field in the Next Experience header, in place of the globe button. Click either one to switch. A Default update set is marked with an amber dot. The display refreshes as soon as you switch, in every open tab, also when you switch with ServiceNow's own menu.

### Command palette

- 187 built-in commands: lists, dictionary, scripts, update sets, logs, integrations, CMDB, platform tools, form, list and debug tools.
- Commands use the page you are on: `dict`, `acl`, `xml`, `versions` work on the open form or list. The palette lists the commands that work on that page first; the others are greyed out below a divider and say what they need.
- Tools: fill the empty mandatory fields of a classic form, a Workspace form or a portal catalog item with test data (without saving or submitting); copy sys_id, link, table, query or a GlideRecord snippet; find the record a sys_id belongs to; code search; switch update set or scope; impersonate; a background-script runner that logs every run.
- Field details also list the client scripts and UI policies that act on the field, each with a pencil pill to open it.
- `perf` shows the app's own work on the page (time per job, requests). Every repeated job has a 16 ms budget and slows down while it is over it; the ATF suite checks heavy forms and lists of the largest tables.
- Filters on any field after a list command: `inc -priority:1,2 -assigned_to:empty -od:number`, `user -rl:incident.caller_id:0` (users without incidents).
- More form tools: set one field that is not on the form (`form.set`), a live log of field changes (`form.log`), `scratchpad`, a copy of the record as a new form (`rec.copy`), paste a screenshot as an attachment (`attach.paste`) and preview attachments (`attach.view`).
- More list tools: add columns on this page (`list.addcol`), click a cell to copy it (`list.click`).
- Session tools: `elevate`, `domain`, `lang`, `imp.group`, `tx.cancel`.
- Update sets: `us.manage` (create, rename, complete, move changes), `us.check` (collisions, missing records, deletions, possible secrets) and `us.warn` (a message when a record also has a change in another open update set).
- Form tools on classic forms: show hidden fields, make read-only fields editable, turn mandatory off (until the form reloads), and every field's value in one panel.
- List tools: copy the sys_ids of the selected rows, show a sys_id column on a list (click one to copy it), count the records of a filter.
- Diagnostics page (also in the application menu):
  - `log.scan [hours]`: the errors in the system log, failed flows, outbound REST errors, MID Server errors, failed emails, import errors and failed tests, grouped by error and ranked Critical, High, Medium, Low, each with the likely cause, how to fix it and a link to the script and line. The platform's own noise is hidden.
  - `lint` (on a record) and `lint.app [scope]`: script checks for common ServiceNow mistakes (`current.update()` in business rules, queries in loops, GlideRecord in client scripts, unchecked `get()`, hard-coded sys_ids...), plus the tables and fields named in queries checked against the instance. On a script form, `lint` and the Check code button in the script editor's toolbar check the code being edited: findings are underlined in the editor and listed beside it, with one-click fixes (and light-bulb quick fixes) that Ctrl+Z undoes. JavaScript and readability rules (`==`, unused or undeclared variables, ES2015+ syntax in ES5 scripts, semicolons, indentation, long lines...) follow the JavaScript version ServiceNow runs each script as, and link to ESLint, MDN and the ECMAScript standard of that version.
  - Rules (`lint.rules`): the level of each rule and the formatting options, for yourself or as the team default.
  - Best practices: security settings compared with ServiceNow's hardening guide, open ACLs, REST resources without sign-in, business rules and client scripts on Global, global UI scripts, query business rules, frequent scheduled scripts, transform maps without coalesce, old update sets, and the script checks on your recent code.
  - `field.who <[table.]field>`: business rules, client scripts, UI and data policies, UI actions, ACLs, dictionary defaults, templates, imports and script includes that set, control or read the field.
- Record details (`rec.info`) and the platform's session debug (`debug.br`, `debug.sql`, `debug.security`, `debug.log`, `debug.all`, `debug.off`).
- Access check (`access`): which ACLs and query business rules decide whether a user can read or change a table, record or field, and how each one fares for that user.
- Add to update set (`us.add`): the current record or the selected list rows, into the current update set.
- Compare versions (`diff`): a configuration record against each of its versions, field by field.
- An instance label (PROD, TEST, DEV) in a colored badge and in front of every tab title, each user's own setting (text and color).
- Commands open in a new tab; `Shift + Enter` opens them in the current tab.
- Team commands (system property) and personal commands (user preference), as validated JSON.
- Works on classic pages, in Workspaces and in portals (Service Portal, Employee Center) once an admin has run **Load in portals** in the Setup check.

### Releases and regulated environments

The **Releases** page (`releases`, also in the menu) is for the instance production takes its changes from, usually test:

1. A release manager creates a release; the app makes its parent update set.
2. Developers add their committed update sets from a list.
3. The release check looks for collisions, missing records, deletions and possible secrets. Submitting fixes the contents with a SHA-256 fingerprint. Nobody can submit or approve while impersonating somebody.
4. A release approver, who did not work on it, approves. The parent update set is complete.
5. In production you retrieve, preview and commit that one batch with ServiceNow's own buttons. With the app installed there, the Production tab says whether its contents still match the fingerprint it carries; compare that fingerprint with the release on the source instance.

Set `x_<prefix>_iau.policy.regulated` to `true` for highly regulated environments: the script runner, impersonation, test data and the form overrides are off, and releases always need separation of duties, an approved change request and reasons. The app has no certification: [SECURITY.md](SECURITY.md) says what it covers, control by control, and what it does not.

**Where it is kept.** A release *is* its parent update set: the state, the people and the fingerprint are in its description, so the approval lasts as long as the update set. Approving also needs the log entry of the submission; when ServiceNow has already removed it, submit the release again. Every action is also an entry in ServiceNow's application log, with the app as its source; ServiceNow lets nobody edit or delete a log entry, admins included. The log is rotated after some weeks, so send it to your own archive if you must keep it.

### Keyboard

| Keys | Opens |
|---|---|
| `Ctrl`, `Cmd` or `Option` + `/` | The palette (default). Where `/` is `Shift + 7`, press `Ctrl + Shift + 7`. |
| `Option/Alt + K` | The palette, on every keyboard layout and browser |
| `Ctrl/Cmd + K` | The palette, if you choose it as your shortcut |
| Your own keys | The palette, after **Record keys** in the settings (matched by key position, so any layout works) |
| `Ctrl + ;` (with `Shift` if your keyboard needs it) or `Option/Alt + Shift + K` | Settings |

Safari keeps `Cmd + /` for itself; use `Ctrl` or `Option` there.

### Personal settings

Each user decides what they see (all stored as user preferences named `iau.*`, changed in the settings, never by hand). One master switch turns the whole app on or off; with it on, the palette is always available, in the Classic UI and in Workspaces.

| Setting | Default |
|---|---|
| **Instance Administrator Utilities** (master switch). Off: the standard ServiceNow experience, with the globe button back | On |
| Technical names in the Classic UI | Off |
| Technical names in Workspaces | Off |
| Technical names in portals | Off |
| Widget links in portals | Off |
| Catalog item links in portals | Off |
| Edit warning: a message when a configuration record also has a change in another open update set | Off |
| Scope and update set in the header | Off |
| Links to UI actions: a small pencil pill next to form and list buttons, related links and Workspace action buttons (click: open the action; Shift + click: debug its script) | Off |
| Instance label (when you have set one) | On |
| Commands for every page. Off: the palette lists only the commands that work on the page you are on (form commands on forms, list commands on lists, plus the ones that work anywhere) | Off |
| Colors: instance theme, follow the system, light or dark | Instance theme |
| Palette shortcut: `/`, `Ctrl/Cmd + K`, `Option/Alt + K` only, or keys you record | `/` |

The settings open at any time with `Ctrl + ;` or `Option/Alt + Shift + K`, even with the master switch off. They are grouped in three tabs, like ServiceNow's own Preferences: **General** (master switch, commands for every page, privacy mode, colors, palette shortcut), **Technical names** (Classic UI, Workspaces, portals, UI action links, widget links, catalog item links) and **Header and label** (scope and update set, instance label, its text and color). The dialog always fits the window, only the open tab scrolls, and it reopens on the tab you used last. `:export` copies your settings and custom commands; `:import` pastes them on another instance, after checking every value.

### Documentation in the instance

**Instance Administrator Utilities > Documentation** has the full guide, a live palette demo, every command, and a **Setup check** that installs the loader and turns the settings on. The same guide is in [`docs/index.html`](docs/index.html).

---

## Install

### With the installer (recommended)

You need Node.js 22 or later and an admin login on the instance.

```bash
git clone https://github.com/ctrlaltmg/GlideWright.git && cd GlideWright
```

```bash
npm install
```

```bash
npm run setup
```

`npm run setup` signs in with the ServiceNow SDK (the SDK asks for your password and stores it encrypted; setup never sees it), then:

1. checks the instance: admin role, vendor prefix, earlier installs, ATF;
2. uses the scope `x_<your vendor prefix>_iau`, the instance's own prefix (on an instance that already has it, this is an upgrade);
3. builds the app for that scope and installs it;
4. creates or updates the global loader (it asks first);
5. optionally loads the palette in your portals;
6. checks the install and runs the ATF suite.

`npm run setup -- --dry-run` shows what it would do and changes nothing. `npm run setup -- --help` lists every option.

### Without the SDK

Download the files from the [latest release](https://github.com/ctrlaltmg/GlideWright/releases/latest). Open `retarget.html` in a browser and enter your vendor prefix: it re-targets the update set files to `x_<prefix>_iau` without uploading anything. Import the batch file it gives you on the instance (**System Update Sets > Retrieved Update Sets > Import Update Set from XML**), then **Preview Update Set Batch** and **Commit Update Set Batch**. Imported as they are, without `retarget.html`, the files install under the neutral build scope `x_iau_app`, which is not your company's prefix.

Step-by-step instructions, upgrades, removal and troubleshooting: [INSTALL.md](INSTALL.md).

### Which scope

The app always takes the vendor prefix of the instance it is installed on: `x_<prefix>_iau`. That is ServiceNow's practice for scoped apps, and every instance of a company shares the prefix, so dev, test and prod get the same app with the same ids, and every new version upgrades it. The SDK's installer also refuses an app with another prefix. With the XML files, use `retarget.html` from the release with your prefix for every release. An older copy under another prefix is not upgraded: remove it after installing.

---

## Access and security

| Role | Grants |
|---|---|
| `x_<prefix>_iau.user` | Technical names, the palette and every tool that needs no other role. Admins have every role implicitly. |
| `x_<prefix>_iau.power` | Includes `.user`, plus impersonation, the background-script runner, the update set manager (with admin) and adding update sets to a release |
| `x_<prefix>_iau.release_manager` | Includes `.user`; creates, submits, deploys and cancels releases |
| `x_<prefix>_iau.release_approver` | Includes `.user`; approves releases or returns them |
| `x_<prefix>_iau.auditor` | Includes `.user`; reads the app's audit entries |

- Every check is repeated on the server: the app's REST API refuses callers without the role.
- Impersonation, the script runner, cache flush and logout ask for confirmation first.
- Every script-runner run is written to the system log (warning, source `x_<prefix>_iau`) before it runs.
- The app has no tables. Output is written with `textContent`; custom command URLs must be relative paths on the instance.

See [SECURITY.md](SECURITY.md) for how to report a problem.

---

## How it works

| Part | Scope | Purpose |
|---|---|---|
| `iau_loader` (Global UI Script) | Global | Loads the palette on every classic page. ServiceNow only allows Global UI Scripts in the global scope, so it ships next to the app. |
| `x_<prefix>_iau_UpdateSets` (Global Script Include) | Global | The update set changes a scoped app may not make: `us.add`, the update set manager and the batches of releases. Checks the roles itself. |
| `x_<prefix>_iau.iau_command_palette` (UI Script) | App | Technical names, the palette and the tools |
| `IAUService` (Script Include) and the Scripted REST API `/api/x_<prefix>_iau/iau` | App | Configuration, command validation, sys_id lookup, script-run audit, cache key |
| Documentation UI Page `x_<prefix>_iau_docs.do` and `iau_docs_content` UI Script | App | The guide inside the instance |
| `IAUReleases`, `IAUGovernance` (Script Includes) and the UI Page `x_<prefix>_iau_releases.do` | App | Releases, the policy and the audit trail |
| 5 roles, 10 system properties, menu and modules, ATF suite | App | |

Workspaces do not load Global UI Scripts. The Next Experience shell is a single-page app, though: when a classic page opens inside it, the palette loads itself once into the shell's top window, and keeps running when you open a Workspace in the same tab. Workspace links you open in a new tab from a page where the app runs (Cmd/Ctrl-click, middle-click, links that open a new tab) go through the launcher page on their own, so they also have the app. You need nothing else for those.

Only a Workspace that is the first page of a tab without passing through such a page (an address typed or pasted in the browser, a browser bookmark, a link in an email) starts without the app. ServiceNow loads no UI Scripts in Workspaces and gives apps no hook to run in them. The browser's reload button on a Workspace page has the same effect; the reload keys (`Cmd + R`, `Ctrl + R` or `F5`) keep the app, because they reload through the launcher page (not while the cursor is in an embedded frame, or when the address is very long). Going Back to a page from before such a reload opens it without the app: open a list or form once to bring it back. There, any of these loads it: open a classic page in that tab once; open the launcher link `/x_<prefix>_iau_open.do?target=/now/sow/home` instead (command `ws.link` copies one for the page you are on); or use the bookmarklet on the documentation page. None of them is required for normal use.

The same goes for **Home** right after you sign in: Home is a Next Experience page, so the palette keys do nothing there until a classic page (a list or a form) has opened in that tab. To have the palette from the first page, start your session from the launcher link `/x_<prefix>_iau_open.do?target=/now/nav/ui/home` (for example as your instance bookmark: signing in brings you back to it).

---

## Repository layout

The source uses a neutral build scope, `x_iau_app`, that no instance installs as it is: `npm run setup` builds a copy for your instance's prefix. In the table, `x_<prefix>_iau` stands for the scope on your instance.

| Path | What it is | In the instance |
|---|---|---|
| `src/fluent/*.now.ts` | The app's records in [Fluent](https://github.com/servicenow/sdk): roles, properties, menu, UI Scripts, UI Pages, ACLs, Script Include, REST API | The app's records |
| `src/fluent/generated/` | `tests.now.ts` (the ATF suite, generated from `atf/tests.js`) and `keys.ts` (every record's sys_id) | ATF suite, record ids |
| `src/client/iau_command_palette.js` | The palette, technical names and tools | UI Script `x_<prefix>_iau.iau_command_palette` |
| `src/client/iau_docs_content.js` | The documentation bundle (generated) | UI Script `x_<prefix>_iau.iau_docs_content` |
| `src/global/iau_loader.js` | The loader (global, so not part of the app) | Global UI Script `iau_loader` |
| `src/global/iau_update_sets.js` | The update set helper (global, so not part of the app) | Global Script Include `x_<prefix>_iau_UpdateSets` |
| `src/server/IAUService.js` | Server logic, also called by the docs page and the ATF suite | Script Include `x_<prefix>_iau.IAUService` |
| `src/server/modules/rest.js` | The REST handlers, as SDK server modules: `/config`, `/version`, `/sysid/{sys_id}`, `/access`, `/script_runs`, `/update_set_records`, `/releases`, `/release_candidates`, `/release_incoming`, `/update_sets`, `/audit` | Scripted REST API `/api/x_<prefix>_iau/iau`, protected by a REST ACL |
| `src/server/IAUReleases.js`, `src/server/IAUGovernance.js`, `src/server/IAUSession.js` | Releases and the update set manager; the policy and the audit trail; whether the session impersonates | Script Includes |
| `src/client/iau_releases.js` | The Releases page | UI Script `x_<prefix>_iau.iau_releases` |
| `atf/tests.js`, `atf/release-tests.js` | The ATF tests, written here | ATF suite *Instance Administrator Utilities* |
| `docs/` | Documentation sources and the built `index.html` | UI Page `x_<prefix>_iau_docs.do` |
| `tools/` | Build, release, re-target and the installer (`tools/installer/`) | |
| `test/` | Offline tests of the tools and the installer | |
| `release/` | Built by `npm run release`, not committed: update set XML files, the SDK package and `retarget.html`, attached to each [GitHub release](https://github.com/ctrlaltmg/GlideWright/releases) | |
| `now.config.json` | The app: scope, sys_id, name | `sys_app` |

---

## Development

Requires Node.js 22 or later.

```bash
npm install
```

```bash
npm run build
```

```bash
npm run check
```

```bash
npm test
```

| Command | Does |
|---|---|
| `npm run build` | Writes the version from `package.json` everywhere, removes template literals from the palette, rebuilds the docs and the Fluent tests, then `now-sdk build` |
| `npm run check` | Syntax and platform-rule checks of the scripts (below) |
| `npm run lint` | ESLint with the recommended rules and a few stricter ones, no warnings allowed; each folder in the JavaScript version it runs as |
| `npm test` | Offline tests: re-targeting, the installer's decisions and its whole flow against a simulated instance |
| `npm run setup` | Installs or upgrades on an instance (above) |
| `npm run release` | Builds and writes `release/` |
| `npm run retarget -- x_acme_iau` | Builds a copy under another scope in `.iau/builds/` (add `--release` for its release files) |

Two platform rules `check` enforces for UI Scripts:

1. **No template literals.** The `.jsdbx` processor expands a dollar sign followed by a brace before the browser sees the code.
2. **No literal script tags.** They are escaped when the record is saved.

Changing the code: [CONTRIBUTING.md](CONTRIBUTING.md). Every pull request runs the build, the checks and the offline tests (`.github/workflows/ci.yml`).

## Tests

The ATF suite *Instance Administrator Utilities* has 44 tests: server tests for the REST API and the Script Include, and browser tests that drive the palette with the keyboard on real forms, lists, a Service Portal catalog item and the documentation page. `npm run setup` runs it after installing; to run it by hand see [INSTALL.md](INSTALL.md#run-the-atf-suite). `npm test` runs the offline tests of the tooling.

## Changelog and roadmap

See [CHANGELOG.md](CHANGELOG.md). Planned next: translations, technical paths in the Flow Designer data panel, and a wider test matrix ([TESTING.md](TESTING.md)).

## Known limits

- A Workspace, UI Builder or Workflow Studio page opened as the first page of a tab (typed address, bookmark, email link), or reloaded with the browser's reload button, starts without the app: the platform loads no UI Scripts there. A classic page in that tab, the launcher link (`ws.link`) or a new tab opened from a page with the app loads it.
- Home after signing in is such a page too: the palette keys work there once a classic page has opened in the tab, or from the start when the session begins at `/x_<prefix>_iau_open.do?target=/now/nav/ui/home`.
- UI action links cover UI actions and declarative actions. Buttons the platform builds into the form header (*Follow*, *Discuss*) are not UI actions and have no link, and the actions inside a Workspace's *More actions* menu cannot be told apart, so they have none either.
- In Workspaces, technical names cover form fields, choices and list columns, not the record header or custom components.
- Releases: retrieving a release on another instance could not be tested (only one instance was available), so check the first one with care. A release holds at most 75 update sets (a batch of its own counts as one). Releases and audit entries are not separated by domain.
- Messages, commands and documentation are in English only.
- `list.copy` copies the rows shown (or selected); `list.copy all` copies the records of the whole filter, at most 5,000.
- More in the documentation page (*Known limitations*).

## Privacy

The app sends nothing outside the instance: no analytics, no telemetry, no calls to other sites. Every request goes to the instance you are on, as you. Settings, the instance label included, are your own user preferences (only the team commands are shared), and caches stay in your browser. `report` only copies text to your clipboard; privacy mode (settings) hides email addresses in what the palette shows.

## Uninstall

```bash
npm run uninstall -- --auth <alias> --dry-run
```

It lists what setup put outside the app (the global loader, the update set helper, the portal include and its theme links) and changes nothing; without `--dry-run` it deletes them after you say yes. Then delete the app itself in the instance: open **System Applications > My Company Applications**, open *Instance Administrator Utilities*, switch to its scope if the form asks you to (**Switch to**), click **Delete** and type the app's name to confirm. Users' settings (`sys_user_preference`, names starting with `iau.`) stay unless you delete them.

## License

[MIT](LICENSE). The Diagnostics page bundles [acorn](https://github.com/acornjs/acorn) (MIT) as `x_iau_app.iau_acorn`, with its license notice; `tools/vendor-acorn.js` makes it from the npm package.
