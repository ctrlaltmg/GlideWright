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

| To change | Edit |
|---|---|
| The palette, technical names and tools | `src/client/iau_command_palette.js` |
| Diagnostics and the code check | `src/client/iau_diagnostics.js` |
| The Releases page | `src/client/iau_releases.js` |
| Server logic and the REST API | `src/server` |
| The global loader and the update set helper | `src/global` |
| Roles, properties, menu, REST routes and the records of the scripts and pages | `src/fluent/*.now.ts` |
| The ATF suite | `atf` (`tools/build-tests.js` turns it into Fluent) |
| The offline tests | `test` |
| The documentation page | `docs/body.template.html`, `docs/docs.template.js` and `docs/styles.css` (`tools/build-docs.js` builds it) |
| The build, the checks and the installer | `tools` |

The build writes `src/client/iau_docs_content.js`, `docs/index.html` and `src/fluent/generated`: do not
edit them, but commit them. `src/fluent/generated/keys.ts` holds the sys_id of the app's own records,
not of anything in an instance. An update finds the installed records by these ids, so a new record
whose key is not committed gets another id in the next build.

If you changed a script in the instance, copy the whole script back over its file here, so the
repository stays the source of truth. For a record without a file of its own (a property, a module),
`npx now-sdk transform --table <table> --id <sys_id>` shows it as Fluent, to compare. Always give
`--table`: without it, the command writes files for every record.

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

## Dependencies

The app ships no dependency except the parser in `src/client/iau_acorn.js`; the rest are build tools.
`eslint`, `@eslint/js` and `globals` stay at the versions that `@servicenow/sdk` names as peers. The
`overrides` in `package.json` give the SDK patched versions of packages it pins to vulnerable ones:
after an SDK update, remove each override that is no longer needed (`npm audit` shows it).

## Before a pull request

```bash
npm run release
```

```bash
npm run check
```

```bash
npm run lint
```

```bash
npm test
```

Then install on your instance and run the ATF suite (see [TESTING.md](TESTING.md)).

`main` only takes pull requests whose `build` check passed. Never commit passwords, tokens or instance
credentials: nothing here needs them, and the SDK keeps logins encrypted outside the project.
