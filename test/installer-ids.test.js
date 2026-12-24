'use strict';
/** The installer refuses a build whose records have no fixed id: every install would duplicate them. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProject } = require('../tools/installer/installer');

const ID = (letter) => letter.repeat(32);
function project(buildAdds) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iau-ids-'));
    const keys = path.join(dir, 'src/fluent/generated/keys.ts');
    fs.mkdirSync(path.dirname(keys), { recursive: true });
    fs.writeFileSync(keys, "a: { id: '" + ID('a') + "' }\n");
    fs.writeFileSync(path.join(dir, 'now.config.json'), JSON.stringify({ scopeId: ID('c') }));
    return createProject({
        retargetProject: (scope) => ({ dir, scope }),
        build: () => { if (buildAdds) fs.appendFileSync(keys, "b: { id: '" + ID('b') + "' }\n"); }
    });
}

test('a build with only known ids is installed', () => {
    assert.equal(project(false).build('x_123_iau').scope, 'x_123_iau');
});

test('a build that invents an id stops before the install', () => {
    assert.throws(() => project(true).build('x_123_iau'), /1 new record\(s\) have no fixed id yet\. Run "npm run build" first/);
});

test('the project itself may get new ids: they are kept in its own file', () => {
    assert.equal(project(true).build('x_iau_app').scope, 'x_iau_app');
});
