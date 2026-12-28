/**
 * Checks on what the command-line tools get from outside: addresses, login names, and text from an
 * instance that is printed in the terminal.
 */
'use strict';

/** Text that is safe to print: no control characters (a terminal obeys them), except newline and tab. */
const printable = (text) => String(text).replace(/\p{Cc}/gu, (character) => (character === '\n' || character === '\t' ? character : ''));

/** "https://host" of an instance's address, or '' when it is not a plain https address. */
function instanceOrigin(address) {
    let url;
    try { url = new URL(String(address ?? '').trim()); } catch { return ''; }
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : '';
}

/** Why an SDK login name cannot be used, or ''. A name that starts with "-" would be read as an option. */
function aliasProblem(alias) {
    return /^[A-Za-z0-9_][\w.@-]*$/.test(String(alias)) ? '' : 'The login name (--auth) may have letters, digits and . _ @ - only, and must not start with a dash or a dot.';
}

module.exports = { printable, instanceOrigin, aliasProblem };
