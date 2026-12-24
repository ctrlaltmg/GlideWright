/**
 * Shared ATF helpers for tools/build-tests.js.
 *
 * Scoped ATF server steps do not support Jasmine's describe(), so every server step gets a
 * small describe / it / expect shim that reports through stepResult and fails the step on the
 * first broken expectation.
 */
'use strict';

const SHIM = [
    '    // --- describe / it / expect for scoped ATF (Jasmine describe is global-scope only) ---',
    '    var __passed = [], __suite = "";',
    '    function describe(name, body) { __suite = name; body(); }',
    '    function it(name, body) { body(); __passed.push(name); }',
    '    function __fail(message) { stepResult.setOutputMessage("Failed in \\"" + __suite + "\\": " + message); throw new Error(message); }',
    '    function __show(value) { try { return JSON.stringify(value); } catch (e) { return String(value); } }',
    '    function expect(actual) {',
    '        function matchers(negate) {',
    '            function check(pass, text) { if (pass === negate) __fail("expected " + __show(actual) + (negate ? " not " : " ") + text); }',
    '            return {',
    '                toBe: function(expected) { check(actual === expected, "to be " + __show(expected)); },',
    '                toEqual: function(expected) { check(__show(actual) === __show(expected), "to equal " + __show(expected)); },',
    '                toBeTruthy: function() { check(!!actual, "to be truthy"); },',
    '                toBeNull: function() { check(actual === null, "to be null"); },',
    '                toContain: function(part) { check(actual !== null && actual !== undefined && actual.indexOf(part) > -1, "to contain " + __show(part)); },',
    '                toBeGreaterThan: function(limit) { check(actual > limit, "to be greater than " + limit); }',
    '            };',
    '        }',
    '        var api = matchers(false);',
    '        api.not = matchers(true);',
    '        return api;',
    '    }',
    '    // --- end of shim ---'
].join('\n');

const OPENING = '(function(outputs, steps, params, stepResult, assertEqual) {';
const CLOSING = '})(outputs, steps, params, stepResult, assertEqual);';

/** Adds the shim and a pass message to a server step script. */
function withShim(script) {
    if (!script.startsWith(OPENING) || !script.trimEnd().endsWith(CLOSING)) throw new Error('Unexpected server script shape:\n' + script.slice(0, 120));
    const body = script.slice(OPENING.length, script.trimEnd().length - CLOSING.length);
    return OPENING + '\n' + SHIM + body + '    stepResult.setOutputMessage("Passed: " + __passed.join("; "));\n    return true;\n' + CLOSING;
}

module.exports = { withShim };
