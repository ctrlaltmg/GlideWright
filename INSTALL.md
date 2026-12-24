# Installing GlideWright – Instance Administrator Utilities

This guide installs the app on a ServiceNow instance, checks that it works, and covers the scope, upgrades, removal and the ATF tests.

> Install it on a personal developer instance (PDI) or another sub-production instance first.

## Contents

- [Which scope](#which-scope)
- [Install with the installer (recommended)](#install-with-the-installer-recommended)
- [Install without the SDK (update set files)](#install-without-the-sdk-update-set-files)
- [Check the installation and start using it](#check-the-installation-and-start-using-it)
- [Run the ATF suite](#run-the-atf-suite)
- [Upgrade](#upgrade)
- [Remove](#remove)
- [Troubleshooting](#troubleshooting)

The app has two parts, because ServiceNow only allows Global UI Scripts in the global scope:

| Part | Scope | What it contains |
|---|---|---|
| Instance Administrator Utilities | `x_<prefix>_iau`, from your instance's vendor prefix | UI Scripts, Script Include, REST API, roles, properties, the documentation page, the menu and the ATF suite |
| The global loader | Global | One Global UI Script (`iau_loader`, or `<scope>_loader` under another scope) that loads the app on every page, and one Global Script Include (`x_<prefix>_iau_UpdateSets`, or `<scope>_UpdateSets`) for `us.add`, as ServiceNow allows its update set API only in the global scope |

The app adds no tables and changes no existing records.

---

## Which scope

The app always takes the vendor prefix of the instance it is installed on: `x_<prefix>_iau`, where the prefix is the instance property `glide.appcreator.company.code`. This is ServiceNow's practice for scoped apps:

- every instance of a company has the same prefix, so dev, test and prod get the same app, with the same record ids, and every new version upgrades it;
- the SDK's installer refuses an app whose prefix is not the instance's ("Unable to install third party application").

| You install | Scope |
|---|---|
| With `npm run setup` | `x_<prefix>_iau`, always. `--scope x_<prefix>_<name>` changes only the name after the prefix, for a prefix too long for `x_<prefix>_iau` (scopes have at most 18 characters). |
| The XML files | Open `retarget.html` from the [latest release](https://github.com/ctrlaltmg/GlideWright/releases/latest), type your prefix and import the files it gives you; do the same with every new release. Imported as they are, the files install under the neutral build scope `x_iau_app`, which is not your company's prefix. |

A scope is fixed once an app is installed, and a copy installed under another prefix is not converted: it stays a separate app. Setup reports such a copy (for example XML files imported without re-targeting, under `x_iau_app`) and installs `x_<prefix>_iau` next to it; remove the old copy afterwards ([Remove](#remove)). A PDI has its own personal prefix, so it gets its own scope too. Every re-targeted record gets the id `md5(scope + ":" + original id)`, the same rule in the installer, in `npm run retarget` and in `retarget.html`, so they all upgrade each other.

---

## Install with the installer (recommended)

You need:

- Node.js 22 or later, and this repository (`git clone`, or download the source of a release);
- an **admin** login on the target instance.

```bash
npm install
```

```bash
npm run setup
```

What it does, step by step (it asks before every change):

1. **Checks here:** Node.js and the ServiceNow SDK in `node_modules`.
2. **Login:** if the SDK has no login yet, it asks for the instance URL and runs `now-sdk auth --add`. The SDK asks for the user name and password and stores them encrypted; setup never sees them. To use a login you already have, pass `--auth <alias>`.
3. **Checks on the instance** (read only): your admin role, the vendor prefix, earlier installs of the app, ATF, and the CI/CD REST API.
4. **Scope:** `x_<prefix>_iau`, as in [Which scope](#which-scope). It shows the scope and whether this is an install or an upgrade, reports copies under another prefix, and stops if the instance has no vendor prefix, the scope belongs to another app, or the instance has a newer version.
5. **Build** for that scope (a re-targeted copy in `.iau/builds/<scope>` when it is not the default).
6. **Install** the app with `now-sdk install`.
7. **Global loader:** creates or updates it in the global scope.
8. **Portals** (optional): adds the loader to every portal theme, as **Load in portals** in the Setup check does.
9. **Checks after the install:** the app and its version, the UI Scripts, the loader, the REST API and the 23 tests of the suite.
10. **ATF suite:** opens a Client Test Runner in your browser and runs the suite with the CI/CD REST API. See [Run the ATF suite](#run-the-atf-suite) for what it needs.

Options:

| Option | Does |
|---|---|
| `--dry-run` | Steps 1 to 4 only: shows the scope and the plan, changes nothing |
| `--auth <alias>` | Uses this SDK login (`npx now-sdk auth --list` shows them) |
| `--scope x_<prefix>_<name>` | Another name after the instance's prefix (the prefix itself cannot change) |
| `--yes` | Answers yes to every question, for unattended runs (portals stay off unless `--portals`) |
| `--portals` / `--no-portals` | Loads the palette in portals, or does not ask |
| `--skip-tests` | Does not run the ATF suite |
| `--force` | Allows installing this version over a newer one |

---

## Install without the SDK (update set files)

Download the files from the [latest GitHub release](https://github.com/ctrlaltmg/GlideWright/releases/latest), under **Assets**. To build them yourself, run `npm run release`: it writes them to `release/`.


| File | What it holds | Use it |
|---|---|---|
| `Instance_Administrator_Utilities_1.0.0_batch.xml` | The app and the loader, in one update set batch | **To install everything at once (recommended)** |
| `Instance_Administrator_Utilities_1.0.0.xml` | The scoped app only | With the loader file below |
| `Instance_Administrator_Utilities_Global_loader_1.0.0.xml` | The loader only | With the app file above |
| `retarget.html` | A page that puts the XML files under your own scope, in your browser | Before importing, if you want your own scope |

To use your own scope, open `retarget.html` in a browser, pick the batch file, type your vendor prefix and download the new file. Nothing is uploaded.

1. Sign in to the target instance as an admin.
2. Open **System Update Sets > Retrieved Update Sets**.
3. Under **Related Links**, click **Import Update Set from XML**.
4. Choose the batch file and click **Upload**.
5. Open **Instance Administrator Utilities 1.0.0 (app + global loader)**. Its state is *Loaded*.
6. Click **Preview Update Set Batch** and wait for the preview to finish. On a new instance there should be no problems to review.
7. Click **Commit Update Set Batch** and wait for it to finish.
8. Reload the browser window.

With two files instead: import, preview and commit the app file first, then the loader file (or skip the loader file and click **Install the loader** in the Setup check).

---

## Check the installation and start using it

1. In the navigator, open **Instance Administrator Utilities > Documentation**.
2. Go to **Setup check**. It checks the installation live:

| Row | Expected | If not |
|---|---|---|
| Global loader | *Installed* | Click **Install the loader** |
| Portals | *Loaded* (optional) | Click **Load in portals** to use the app on Service Portal, Employee Center and other portals (admin) |
| App REST API | *OK* | You need `x_<prefix>_iau.user` or admin |
| Instance Administrator Utilities (the master switch) | *On* | Turn it off for the standard ServiceNow experience |
| Technical names in the Classic UI, in Workspaces and in portals, Scope and update set in the header | *Off* on a new install | Click **Turn on** for the ones you want |
| Colors, Palette shortcut | *Instance theme*, *Ctrl, Cmd or Option + /* | Pick another value |

3. The palette already works. Turn on **Technical names in the Classic UI** and open any form: labels now show their field name as a pill, like Short description `short_description`.
4. Press `Ctrl + /` (or `Option/Alt + K`), type `inc.my` and press `Enter`.

These settings are personal: every user turns on what they want, or turns the whole app off with the master switch, in the Setup check or with `Ctrl + ;` (add `Shift` if your keyboard needs it to type `;`) or `Option/Alt + Shift + K`.

### Portals (optional)

Portal pages load only the scripts their theme lists. **Load in portals** in the Setup check (admin, once per instance) creates a JS include that loads the loader by its URL and adds it to every theme a portal uses, in your current global update set. The loader stays a Desktop UI Script (the platform allows nothing else for Global UI Scripts). After an upgrade that changes the loader, the row shows *Out of date*: click **Update portals**. **Remove from portals** undoes it.

Portal pages cannot check roles in the browser, so the loader remembers which user passed the role check on a desktop page and loads the palette on portal pages only for that user. Portal end users never load the app. If the palette is missing on a portal, open any desktop page once in the same browser.

### Give access to other users

Admins have everything. For others:

| Grant | To |
|---|---|
| `x_<prefix>_iau.user` | Developers and administrators who should see technical names and use the palette |
| `x_<prefix>_iau.power` | Those who also need impersonation and the background-script runner, and developers who add update sets to releases |
| `x_<prefix>_iau.release_manager` | Who creates, submits and deploys releases |
| `x_<prefix>_iau.release_approver` | Who approves releases; somebody who does not make the changes |
| `x_<prefix>_iau.auditor` | Who reads the app's audit entries |

### Optional configuration

| Where | What |
|---|---|
| **Instance Administrator Utilities > Team Commands** | Commands shared with everyone (JSON, validated) |
| **Instance Administrator Utilities > Properties** | Turn the script runner on (it is off by default), add tables to the quick sys_id lookup, turn commands off, or set the release rules |
| Property `x_<prefix>_iau.policy.regulated` = `true` | Regulated mode: set it on each instance (update sets do not carry it) |
| **Instance Administrator Utilities > Script Run Log** | Every script-runner run (system log, source `x_<prefix>_iau`) |

---

## Run the ATF suite


The suite proves every feature on the new instance. Only run it on sub-production instances.

`npm run setup` runs the suite for you when the instance has the CI/CD REST API (scope `sn_cicd`) and ATF is on; it opens the Client Test Runner and asks you to keep that tab open. Without them, or by hand:

1. Set the system property `sn_atf.runner.enabled` to `true` (it is `false` by default so tests never run on production).
2. In a second browser tab, open `/atf_test_runner.do?sysparm_nostack=true` and leave it open.
3. Open **Instance Administrator Utilities > ATF Tests**, open the suite **Instance Administrator Utilities**, click **Run Test Suite** and choose the open runner.
4. Wait about 20 minutes. All 42 tests should pass. *IAU 20* also opens a Service Catalog item in `/sp` (it loads the palette there itself, so **Load in portals** is not needed).

The suite creates its own test incident and a user without roles (test 16 lets ATF impersonate it to check that access is denied); ATF rolls both back. No test actually switches your update set, impersonates from the palette, flushes the cache or runs a script. The browser tests need the ATF step **Run UI Test Script**, available on current releases.

---

## Upgrade

- **With the installer:** pull the new version and run `npm install` and `npm run setup` again. It upgrades `x_<prefix>_iau`.
- **With the XML files:** import and commit the new batch file like a first install (re-target it to your scope first if you used `retarget.html` before). The preview may report that the local version of some files is newer, or that they were changed; choose **Accept remote update** for the app's files.

Users keep their settings and personal commands.

---

## Remove

1. If you loaded the app in portals, click **Remove from portals** in the Setup check first.
2. Open **System Applications > My Company Applications**, open **Instance Administrator Utilities**, click **Switch to** if the form says the app is not selected in your application picker, then click **Delete** and type the app's name when ServiceNow asks. This removes every app file, role and property.
3. Open **System UI > UI Scripts**, switch to the global scope, find the loader (`iau_loader`, or `<scope>_loader`) and delete it. Then open **System Definition > Script Includes** and delete `x_<prefix>_iau_UpdateSets` (or `<scope>_UpdateSets`).
4. Open `/cache.do` once to flush the platform cache, so browsers stop receiving the removed loader.
5. Optional: delete users' settings in **sys_user_preference** with the names starting with `iau.`.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `npm run setup` says it could not reach the instance | Check the login: `npx now-sdk auth --list`. Add one with `npx now-sdk auth --add https://<instance>.service-now.com --type basic`, or pass `--auth <alias>`. A PDI that is asleep or in maintenance does not answer: wake it up and run setup again. |
| `npm run setup` stops: the scope belongs to another application | Another app on the instance already uses that scope. Run again with `--scope x_<prefix>_<name>` (at most 18 characters). |
| `npm run setup` stops: the instance has a newer version | You are installing an older release. Pull the latest one, or use `--force` if you really mean to go back. |
| `npm run setup` does not run the tests | It needs ATF on (`sn_atf.runner.enabled`) and the CI/CD REST API (scope `sn_cicd`). Without them it shows the suite's link: run it in the browser as in [Run the ATF suite](#run-the-atf-suite). |
| The browser tests wait and then time out | They run in the Client Test Runner tab that setup opened. Keep it open, signed in as an admin, until the suite ends. |
| Nothing happens on any page | Open the Setup check: the loader must be *Installed* and you need `x_<prefix>_iau.user` or admin. Check that the master switch **Instance Administrator Utilities** is on. |
| `Ctrl + /` does nothing | The palette switch for this UI is off: press `Option/Alt + Shift + K` and turn it on. If `/` needs `Shift` on your keyboard, include it (`Ctrl + Shift + 7`), or use `Option/Alt + K`. |
| Old behaviour after an upgrade | The loader picks up a new version within a minute, from the next page: reload once more. In the Next Experience shell, reload the whole window. |
| After removing the app or replacing it with a re-targeted copy, pages still load the old one (the console shows a failing `/api/x_<prefix>_iau/...` call) | Open `/cache.do` once, then reload with the cache bypassed (`Cmd + Shift + R` on a Mac, `Ctrl + F5` on Windows). The browser keeps the cached file that holds the Global UI Scripts until then. |
| Nothing on a portal page | Run **Load in portals** in the Setup check (admin, once). Then open any desktop page once in the same browser and reload the portal page. |
| The preview shows "collision" or "application already exists" | The instance already has an app with the scope `x_<prefix>_iau` that was created there. Remove it first, or install on another instance. |
| Right after an install or upgrade, one page has no utilities and the console shows a 500 for `iau_command_palette.jsdbx` | The platform was still building the new script. Reload: the next request gets it. |
| A blank page or a 500 error that mentions `snow_adc` | The instance itself is unavailable, typically a PDI waking from hibernation. Wait a minute and reload. |
| The scope is `x_iau_app` | The XML files were imported without re-targeting them first. A scope is fixed once installed: remove that copy and import the files `retarget.html` gives you, or run `npm run setup`. See [Which scope](#which-scope). |
