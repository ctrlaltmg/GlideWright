'use strict';
/** Parts of the documentation page that decide something: the validator and the Setup check of the loader. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const page = read('docs/docs.template.js');

function cut(source, from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start > -1 && end > start, 'not found: ' + from);
    return source.slice(start, end);
}

/* ---------- Validator ---------- */

const docs = vm.runInNewContext('(() => {' + cut(page, '  const OWN_ADDRESS_PATTERN', '  const vIn') + 'return { isSafeRelativeUrl, validate }; })()', { URL });
const palette = vm.runInNewContext('(() => {' + cut(read('src/client/iau_command_palette.js'), '    const OWN_ADDRESS_PATTERN', '    const BLOCKED_TAB_MESSAGE') + 'return isSafeRelativeUrl; })()', { URL, window: { location: { origin: 'https://acme.example' } } });

test('the validator accepts and refuses the same addresses as the palette', () => {
    const parts = ['', '/', '//', '\\', '\t', '\n', '\r', '\0', '\u007f', '.', '..', '%2e%2e', '%2f', '@', ':', '?', '#', 'evil.example', 'incident.do', 'javascript:', 'https:', 'data:', ' ', '\u2028', '\ud800'];
    let accepted = 0;
    const pairs = parts.flatMap((a) => parts.map((b) => a + b));
    for (const start of pairs) {
        for (const end of pairs) {
            const url = '/' + start + end;
            const ok = docs.isSafeRelativeUrl(url);
            assert.equal(ok, palette(url), JSON.stringify(url));
            if (!ok) continue;
            accepted++;
            for (const address of [url, url.slice(1)]) assert.equal(new URL(address, 'https://acme.example/').origin, 'https://acme.example', JSON.stringify(url));
        }
    }
    assert.ok(accepted > 1000);
    for (const url of ['', 'incident.do', 'https://acme.example/x', 'javascript:alert(1)', '//evil.example', '/\\evil.example', '/\t/evil.example', '/.//evil.example', '/./https://evil.example', '/https://evil.example/x', '/HTTPS:evil.example', '/javascript:alert(1)', '/data:text/html,x', '/x-y.z+1:a', '/ //evil.example', '/ incident.do', '/\u00a0//evil.example', '/\u2028x']) assert.equal(docs.isSafeRelativeUrl(url), false, url);
    for (const url of ['/incident.do', '/now/nav/ui/classic/params/target/x.do%3Fa%3Db', '/x?y=//z', '/x.do?sysparm_query=a:b', '/x/https://y', '/']) assert.equal(docs.isSafeRelativeUrl(url), true, url);
});

test('a command needs a text name', () => {
    for (const cmd of [undefined, null, 5, true, ['inc'], { a: 1 }, '', 'a b']) {
        const { valid, errors } = docs.validate([{ cmd, url: '/x.do' }]);
        assert.equal(valid.length, 0);
        assert.match(errors[0], /"cmd" is required/);
    }
    assert.equal(docs.validate([{ cmd: 'INC', url: '/x.do' }]).valid[0].c, 'inc');
});

/* ---------- Setup check: the global loader ---------- */

const SOURCE = '// loadInstanceAdminUtilities, IAU-RELEASE v1\nvar b = 2;\n';

async function setup(rows, { failWrite, check = 'checkLoader' } = {}) {
    const calls = [];
    const shown = [];
    const said = [];
    const context = {
        LOADER_SOURCE: SOURCE, HELPER_SOURCE: SOURCE, HELPER_NAME: 'h', encodeURIComponent, console,
        window: { open() {} },
        setRow: (id, ok, label, actionLabel, action) => shown.push({ id, ok, label, actionLabel, action }),
        say: (text, isError) => said.push([text, !!isError]),
        api: async (method, address, body) => {
            calls.push([method, address.split('?')[0], body]);
            if (address.includes('concoursepicker')) return { current: 'previous' };
            if (method !== 'GET' && failWrite) throw new Error('not allowed');
            return rows;
        }
    };
    const code = cut(page, '    /** A script saved from a form', '    function confirmStep') + cut(page, '    function confirmStep', '    async function loadInPortals');
    vm.runInNewContext(code + '\nthis.checks = { checkLoader, checkHelper };', context);
    await context.checks[check]();
    return { calls, shown, said };
}
const row = (more) => [{ sys_id: 'l1', active: 'true', global: 'true', script: SOURCE, ...more }];

/** Clicks the row's button, then the confirmation it turns into. */
async function confirm(entry) {
    let click = null;
    const fresh = { addEventListener: (type, handler) => { click = handler; } };
    entry.action({ cloneNode: () => fresh, replaceWith() {} });
    click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
}

test('the loader row compares the script, whatever its line ends', async () => {
    const cases = [
        [row(), true, 'Installed', undefined],
        [row({ script: SOURCE.replace(/\n/g, '\r\n') }), true, 'Installed', undefined],
        [row({ script: SOURCE + '// changed' }), false, 'Out of date', 'Update the loader'],
        [row({ script: null }), false, 'Out of date', 'Update the loader'],
        [row({ active: 'false', script: SOURCE + '// old' }), false, 'Inactive', 'Open the record'],
        [row({ script: 'alert(1);' }), false, 'Name in use', 'Open the other script'],
        [row({ global: 'false' }), false, 'Inactive', 'Open the record'],
        [[], false, 'Missing', 'Install the loader']
    ];
    for (const [rows, ok, label, action] of cases) {
        const { shown } = await setup(rows);
        assert.deepEqual([shown[0].ok, shown[0].label, shown[0].actionLabel], [ok, label, action]);
    }
});

test('updating changes the existing record, installing creates one, and both go back to the previous application', async () => {
    for (const [rows, method, address] of [[row({ script: SOURCE + '// old' }), 'PATCH', '/api/now/table/sys_ui_script/l1'], [[], 'POST', '/api/now/table/sys_ui_script']]) {
        for (const failWrite of [false, true]) {
            const { calls, shown, said } = await setup(rows, { failWrite });
            await confirm(shown[0]);
            const write = calls.find((call) => call[0] === method);
            assert.equal(write[1], address);
            assert.equal(write[2].script, SOURCE);
            const picks = calls.filter((call) => call[0] === 'PUT').map((call) => call[2].app_id);
            assert.deepEqual(picks, ['global', 'previous']);
            assert.equal(said.at(-1)[1], failWrite);
        }
    }
});

test('a helper of an older version, which the server refuses to use, can be updated from its row', async () => {
    const cases = [
        [row({ access: 'public' }), true, 'Installed', undefined],
        [row({ access: 'public', script: '// IAU-RELEASE v1, version 1.0.0' }), false, 'Out of date', 'Update the helper'],
        [row({ access: 'public', script: 'var Other = 1;' }), false, 'Name in use', 'Open the other script'],
        [[], false, 'Missing', 'Install the helper']
    ];
    for (const [rows, ok, label, action] of cases) {
        const { shown } = await setup(rows, { check: 'checkHelper' });
        assert.deepEqual([shown[0].ok, shown[0].label, shown[0].actionLabel], [ok, label, action]);
    }
});
