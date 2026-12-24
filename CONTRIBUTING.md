# Contributing

Thanks for helping. Issues and pull requests are welcome: a problem report, a command you miss,
or a fix.

## Set up

You need Node.js 22 or later and a ServiceNow instance where you are admin (a free
[personal developer instance](https://developer.servicenow.com) works).

```bash
npm ci
```

```bash
npm run setup -- --auth <alias>
```

`setup` adds an SDK login if you have none, installs the app under your instance's vendor prefix,
creates the global loader and runs the ATF suite. See [INSTALL.md](INSTALL.md).

## Where things are

| Folder | What it holds |
|---|---|
| `src/fluent` | The app's records in ServiceNow Fluent (roles, properties, REST API, UI Page, menu) |
| `src/client` | The UI Script with the palette and technical names; the docs UI Script (generated) |
| `src/server` | The Script Include `IAUService`, and `modules/` with the REST handlers |
| `src/global` | The global loader and the update set helper (global scope) |
| `atf` | The ATF suite, written as data; `tools/build-tests.js` turns it into Fluent |
| `docs` | The documentation page (template, styles, script); `tools/build-docs.js` builds it |
| `test` | Offline tests (`npm test`): installer, scope, retargeting |
| `tools` | Build, checks, release, installer |
| `release` | Built by `npm run release`; not committed, attached to GitHub releases |

## Rules for the code

- **No template literals in `src/client`.** ServiceNow's `.jsdbx` processor evaluates
  dollar-brace sequences in UI Scripts before the browser sees them. `npm run check` stops on them.
- The app runs in ECMAScript 2021 mode. REST handlers are server modules (`src/server/modules`,
  `import`/`export`); shared logic stays in the Script Include `IAUService`, which the docs page and
  the ATF suite call by name. The two global scripts (`src/global`) stay ES5.
- Reference roles in Fluent through their exported objects (`userRole`, `powerRole`), not names.
- Settings are per user (`sys_user_preference`, named `iau.*`). Only the team commands, the script
  runner switch and the extra sys_id tables are system properties.
- Every command is checked against the user's roles in the browser and again on the server.
- Keep the docs, the changelog and the tests in step with a change: `npm run release` regenerates
  the docs and the Fluent tests, and CI fails if they were not committed.

## Before a pull request

```bash
npm run release
```

```bash
npm run check
```

```bash
npm test
```

Then install on your instance and run the ATF suite (see [TESTING.md](TESTING.md)).
