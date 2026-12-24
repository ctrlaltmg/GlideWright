## What this changes

<!-- One or two sentences. Link the issue if there is one. -->

## Checks

- [ ] `npm run check`, `npm run lint` and `npm test` pass
- [ ] `npm run release` ran and its regenerated files (docs, Fluent tests) are committed
- [ ] Installed on an instance with `npm run setup`, and the ATF suite passes
- [ ] `CHANGELOG.md` has an entry under the next version
- [ ] No template literals in `src/client` (ServiceNow expands dollar-brace sequences in UI Scripts)
