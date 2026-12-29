/**
 * ESLint for every script of the project. Each folder runs somewhere else (browser, ServiceNow's
 * server in two JavaScript versions, Node), so each has its own language version and globals.
 * The version is the one the ServiceNow SDK brings along, so it adds no package of its own.
 * ServiceNow's own rules (current.update(), queries in loops...) are in the app: npm test runs them.
 */
import js from '@eslint/js';
import globals from 'globals';

const readonly = (...names) => Object.fromEntries(names.map((name) => [name, 'readonly']));
const PLATFORM = readonly('gs', 'Class', 'GlideRecord', 'GlideRecordSecure', 'GlideAggregate', 'GlideDateTime', 'GlideDigest');

export default [
    // Built, bundled from another project (acorn), or not part of the project.
    { ignores: ['dist/', 'target/', 'release/', '.iau/', '@types/', 'src/client/iau_acorn.js', 'src/client/iau_docs_content.js', 'src/fluent/generated/'] },
    js.configs.recommended,
    {
        linterOptions: { reportUnusedDisableDirectives: 'error' },
        rules: {
            curly: ['error', 'multi-line'],
            eqeqeq: 'error',
            'no-eval': 'error',
            'no-implied-eval': 'error',
            'no-new-func': 'error',
            'no-throw-literal': 'error',
            'no-useless-assignment': 'error',
            'preserve-caught-error': 'error',
            // An error that is ignored on purpose keeps its name: ES5 has no catch without one.
            'no-unused-vars': ['error', { caughtErrors: 'none' }]
        }
    },
    {
        files: ['tools/**/*.js', 'test/**/*.js', 'atf/**/*.js'],
        languageOptions: { sourceType: 'commonjs', ecmaVersion: 2023, globals: globals.node }
    },
    {
        // The tests run the app's own scripts from their files, in a sandbox of stubs.
        files: ['test/palette*.test.js'],
        rules: { 'no-new-func': 'off' }
    },
    {
        files: ['tools/lib/retarget-core.js'],
        languageOptions: { globals: readonly('self') }
    },
    {
        // Functions that are turned into ATF step scripts and run on the instance.
        files: ['atf/release-tests.js'],
        languageOptions: { globals: { ...PLATFORM, ...globals.browser } }
    },
    {
        files: ['src/client/*.js', 'src/global/iau_loader.js'],
        languageOptions: { sourceType: 'script', ecmaVersion: 2021, globals: { ...globals.browser, ...readonly('g_user', 'g_form', 'GlideLists2', 'setPreference', 'module', 'require') } }
    },
    {
        files: ['docs/docs.template.js'],
        languageOptions: { sourceType: 'script', ecmaVersion: 2021, globals: { ...globals.browser, ...readonly('__COMMANDS__', '__LOADER__', '__HELPER__', '__ATF__') } }
    },
    {
        // Scoped server scripts: ECMAScript 2021 (jsLevel in now.config.json).
        files: ['src/server/*.js'],
        languageOptions: { sourceType: 'script', ecmaVersion: 2021, globals: { ...PLATFORM, ...readonly('global', 'GlideFilter', 'GlideTableHierarchy', 'IAUGovernance') } },
        rules: { 'no-redeclare': ['error', { builtinGlobals: false }] }
    },
    {
        files: ['src/server/modules/*.js'],
        languageOptions: { sourceType: 'module', ecmaVersion: 2021 }
    },
    {
        // Global scope: ES5.
        files: ['src/global/iau_update_sets.js'],
        languageOptions: { sourceType: 'script', ecmaVersion: 5, globals: { ...PLATFORM, ...readonly('GlideUpdateManager2', 'x_iau_app') } }
    }
];
