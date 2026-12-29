/**
 * The sys_ids of the two global records in the release files. They are not in the app, so keys.ts
 * has no ids for them: these are fixed. A re-targeted build gives them the same new ids as
 * release/retarget.html does, so files made either way update the same records.
 */
'use strict';
const { newId } = require('./retarget-core');

const NEUTRAL = {
    loader: '78af0f46c3b013104a75fe3d05013143',
    // md5('x_iau_app:update-sets-helper'), the id of the first release. Written out, because the
    // re-target rewrites the scope name in this project's files, and that would change the hash.
    helper: '9021eafab7483962c29444cc7b753527'
};

/** @param {{ scope: string, retargeted: boolean }} build @returns {{ loader: string, helper: string }} */
function globalRecordIds({ scope, retargeted }) {
    return Object.fromEntries(Object.entries(NEUTRAL).map(([part, id]) => [part, retargeted ? newId(scope, id) : id]));
}

module.exports = { globalRecordIds };
