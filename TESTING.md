# Test matrix

What the app was tested on, and what was not. Results come from the ATF suite
(*Instance Administrator Utilities*, 42 tests) and the offline tests (`npm test`).

| Area | Tested | Result | Not yet tested |
|---|---|---|---|
| ServiceNow release | Brazil (`glide-brazil-08-25-2026`), personal developer instance | Fresh install (app deleted, then `npm run setup`): 29 of 30 ATF tests passed; *IAU 21* expected the old preference names and passed after the test was updated (11 Dec 2026) | Earlier families (Zurich, Yokohama), patch releases |
| Browser | Chrome (ATF Client Test Runner and manual checks) | Passes | Firefox, Safari, Edge |
| Roles | admin; a user with only `x_<prefix>_iau.user` (ATF *IAU 29*) | Power features and their REST resources refuse the user role | `security_admin` without admin, elevated roles |
| Domain separation | – | – | A domain-separated instance |
| Uninstall | `npm run uninstall`, then the app deleted in the instance, then a reinstall | Passes | – |
| Instance Scan | Scan of the app's 352 files | One finding (*Access controls on UI Pages*), fixed | – |
| Store self-test | Not available for this app (it is not a Store app) | – | – |
| REST API | Every resource checks `x_<prefix>_iau.user`, power resources `x_<prefix>_iau.power` (ATF *IAU 01*, *IAU 29*) | Passes | – |
| Releases | The whole life of a release, separation of duties with a second user, regulated mode and audit entries that nobody can change (ATF *IAU 36* to *IAU 39*) | *IAU 36* to *IAU 38* pass (24 Dec 2026) | Retrieving a release on another instance (one instance was available); an instance with several domains or languages |
| Script runner | Off by default; ATF *IAU 05* and *IAU 13* turn it on inside the test (rolled back) | Passes | – |
| Language | English | – | Other user languages (messages are English only) |

## Run the tests

```bash
npm test
```

```bash
npm run setup -- --auth <alias> --yes
```

The second runs the ATF suite at the end, with a Client Test Runner open in the browser (`/atf_test_runner.do`). Keep that browser tab visible while the suite runs: in a hidden or minimized window the browser slows the page's timers, and the browser tests time out after 10 minutes.
