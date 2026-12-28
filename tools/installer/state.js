/**
 * What setup remembers between runs, per instance: the scope and version it installed and when,
 * in .iau/instances.json (ignored by git). It is a record for you; the scope itself always comes
 * from the instance's vendor prefix.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const defaultFile = path.join(__dirname, '..', '..', '.iau', 'instances.json');

function load(file = defaultFile) {
    try {
        const state = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (state?.instances && typeof state.instances === 'object' && !Array.isArray(state.instances)) return state;
    } catch { /* no file yet, or not JSON */ }
    return { instances: {} };
}

function forInstance(instanceName, file = defaultFile) {
    return load(file).instances[instanceName] || null;
}

function remember(instanceName, entry, file = defaultFile) {
    const state = load(file);
    state.instances[instanceName] = { ...(state.instances[instanceName] || {}), ...entry };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
}

module.exports = { load, forInstance, remember, defaultFile };
