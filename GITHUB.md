# Keeping the app on GitHub

GitHub holds the source of the app (Fluent definitions and scripts), the build tools, the installer, the tests, and the documentation. The release files are built by `npm run release` and attached to each GitHub release, not committed. ServiceNow is not connected to the repository: you change the code here, build it, install it on an instance with the SDK, and push from your computer.

You need Node.js 22 or later, `git`, and the GitHub CLI `gh`, signed in (`gh auth status`). If your commits are signed with an SSH or GPG key, git asks for its passphrase when you commit or tag.

## Contents

1. [Change the code](#1-change-the-code)
2. [Publish a release](#2-publish-a-release)
3. [Changes made directly in ServiceNow](#3-changes-made-directly-in-servicenow)
4. [What not to commit](#4-what-not-to-commit)

---

## 1. Change the code

Install the tools once:

```bash
npm install
```

Then for each change:

1. Edit the files. Where things live:

| To change | Edit |
|---|---|
| The palette, technical names, tools | `src/client/iau_command_palette.js` (normal modern JavaScript: the build removes template literals, which ServiceNow needs) |
| The documentation | `docs/` (the build writes `docs/index.html` and `src/client/iau_docs_content.js`) |
| The global loader | `src/global/iau_loader.js` |
| Server logic and the REST API | `src/server/` |
| Roles, properties, menu, UI Script and UI Page records, REST routes | `src/fluent/*.now.ts` |
| The ATF tests | `atf/tests.js` and `atf/release-tests.js` (the build writes `src/fluent/generated/tests.now.ts`) |
| The version | `package.json` only (the build writes it everywhere else); add the changes to `CHANGELOG.md` and the changelog in `docs/body.template.html` |

2. Build, check and test:

```bash
npm run build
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

3. Install it on your development instance and run the ATF suite:

```bash
npm run setup
```

   Add `--skip-tests` for a quick install while you work.

4. Commit on a branch and open a pull request: `main` only takes pull requests whose `build` check passed. Commit the generated files too (`src/client/iau_docs_content.js`, `docs/index.html`, `src/fluent/generated/`): `src/fluent/generated/keys.ts` holds the sys_id of every record, and a new record's key must be committed, or the next build gives it another id.

```bash
git switch -c <branch>
```

```bash
git add -A && git commit -m "Describe the change"
```

```bash
git push -u origin HEAD && gh pr create --fill
```

Every pull request runs `.github/workflows/ci.yml`: the build, the release files, the checks, the linter and the offline tests.

## 2. Publish a release

1. Raise the version in `package.json` and describe the release in `CHANGELOG.md` and in the changelog of `docs/body.template.html`.
2. Build the release files:

```bash
npm run release
```

   It writes `release/`: the update set batch, the app and loader files, the SDK package and `retarget.html`, with a README and checksums.

3. Merge it through a pull request, then tag the merged commit (`-s` signs the tag; use `-a` instead if you do not sign):

```bash
git switch main && git pull --ff-only
```

```bash
git tag -s v<version> -m "Instance Administrator Utilities <version>"
```

```bash
git push origin v<version>
```

4. Build the files again from the tagged commit and create the GitHub release with them. `release/` is not committed, so the release is where people get them. Add `--prerelease` for a beta:

```bash
npm ci && npm run release
```

```bash
gh release create v<version> release/* --verify-tag --title "GlideWright <version>" --notes-file <notes>
```

## 3. Changes made directly in ServiceNow

If someone edits a script in the instance, copy it back so the repository stays the source of truth: open the record, copy the whole script, paste it over the matching file (the table in section 1), then run `npm run build`, `npm run check` and `npm test`, and commit.

For a record that has no file of its own (a property value, a module), change its definition in `src/fluent/*.now.ts`. `npx now-sdk transform --table <table> --id <sys_id>` shows the record as Fluent, to compare with yours. Do not run `transform` without `--table`: it writes generated files for every record.

## 4. What not to commit

- Passwords, tokens or instance credentials. Nothing in this repository needs them: the SDK keeps logins encrypted outside the project.
- `node_modules/`, `dist/`, `target/` and `.iau/` (setup's builds for other scopes and the scope it remembers per instance). All are in `.gitignore`.
