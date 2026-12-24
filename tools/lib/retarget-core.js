/**
 * retarget-core: moves the app to another application scope. Shared by the Node tools (project
 * copies for npm run setup and npm run retarget) and by release/retarget.html, which re-targets
 * the release files in the browser. It has no dependencies, so it runs in both.
 *
 * The rules, the same everywhere:
 *   - the scope (x_iau_app, the neutral build scope) becomes the new scope, in every text;
 *   - the global loader "iau_loader" becomes "<scope>_loader";
 *   - every record id of the app becomes md5(newScope + ":" + oldId), so re-targeting a later
 *     version to the same scope gives the same ids, and that version upgrades the earlier one.
 *     Ids of platform records (ATF step configurations and their inputs) are not app ids and stay.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.IAURetarget = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* ---------- MD5 (RFC 1321), hex output, UTF-8 input ---------- */

    function md5(text) {
        const bytes = utf8(text);
        const length = bytes.length;
        const words = new Array(((length + 8) >> 6) * 16 + 16).fill(0);
        for (let i = 0; i < length; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
        words[length >> 2] |= 0x80 << ((length % 4) * 8);
        words[words.length - 2] = (length * 8) >>> 0;
        words[words.length - 1] = Math.floor((length * 8) / 0x100000000);
        const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
        const K = [];
        for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
        let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
        for (let block = 0; block < words.length; block += 16) {
            let a = a0, b = b0, c = c0, d = d0;
            for (let i = 0; i < 64; i++) {
                let f, g;
                if (i < 16) { f = (b & c) | (~b & d); g = i; }
                else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
                else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
                else { f = c ^ (b | ~d); g = (7 * i) % 16; }
                const shift = S[(i >> 4) * 4 + (i % 4)];
                const sum = (a + f + K[i] + words[block + g]) >>> 0;
                a = d; d = c; c = b;
                b = (b + ((sum << shift) | (sum >>> (32 - shift)))) >>> 0;
            }
            a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
        }
        return [a0, b0, c0, d0].map((word) => {
            let hex = '';
            for (let i = 0; i < 4; i++) hex += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
            return hex;
        }).join('');
    }

    function utf8(text) {
        const out = [];
        for (const character of String(text)) {
            let code = character.codePointAt(0);
            if (code < 0x80) out.push(code);
            else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
            else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
            else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
        }
        return out;
    }

    /* ---------- Scopes ---------- */

    const MAX_SCOPE = 18;

    /** Why a scope name cannot be used, or '' when it can. */
    function scopeProblem(scope) {
        if (!/^x_[a-z0-9]+_[a-z0-9_]+$/.test(String(scope))) return '"' + scope + '" is not a valid scope. Use x_<vendor prefix>_<name>, with lowercase letters, digits and underscores only, for example x_acme_iau.';
        if (scope.length > MAX_SCOPE) return '"' + scope + '" has ' + scope.length + ' characters; ServiceNow scopes have at most ' + MAX_SCOPE + '.';
        return '';
    }

    /** The scope for an instance's vendor prefix: x_<prefix>_iau, or '' when that is not a valid scope. */
    function scopeForPrefix(prefix, name = 'iau') {
        const clean = String(prefix || '').trim().toLowerCase();
        if (!clean) return '';
        const scope = 'x_' + clean + '_' + name;
        return scopeProblem(scope) ? '' : scope;
    }

    const loaderName = (scope, defaultScope, defaultLoader) => (scope === defaultScope ? defaultLoader : scope + '_loader');
    const newId = (scope, id) => md5(scope + ':' + id);

    /* ---------- Rewriting ---------- */

    const HEX32 = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/g;
    const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    /**
     * A function that re-targets one text: scope names, the loader name, and the given ids.
     * @param {{ from: string, to: string, loader: string|null, ids: Set<string> }} options (loader null: keep its name)
     */
    function rewriter({ from, to, loader, ids }) {
        const scopePattern = new RegExp(escapeRegExp(from), 'g');
        const loaderPattern = loader ? new RegExp('(?<![a-z0-9_])' + escapeRegExp(loader) + '(?![a-z0-9_])', 'g') : /(?!)/g;
        const targetLoader = to + '_loader';
        const counts = { scope: 0, ids: 0 };
        function rewrite(text) {
            return String(text)
                .replace(scopePattern, () => { counts.scope++; return to; })
                .replace(loaderPattern, targetLoader)
                .replace(HEX32, (id) => {
                    if (!ids.has(id)) return id;
                    counts.ids++;
                    return newId(to, id);
                });
        }
        rewrite.counts = counts;
        return rewrite;
    }

    /** The ids an update set export defines: its records, the update set records and version GUIDs. */
    function xmlDefinedIds(xml) {
        const ids = new Set();
        const add = (pattern) => { for (const match of xml.matchAll(pattern)) ids.add(match[1]); };
        add(/(?:<|&lt;)sys_id(?:>|&gt;)([0-9a-f]{32})(?:<|&lt;)\/sys_id/g);
        add(/<(?:remote_sys_id|origin_sys_id|remote_parent_id|update_guid)>([0-9a-f]{32})</g);
        add(/([0-9a-f]{32}):-?\d+/g); // update_guid_history entries
        return ids;
    }

    /** Adds the scope to the names of the update sets in an export. */
    function renameUpdateSets(xml, scope) {
        const names = new Set();
        for (const block of xml.match(/<sys_remote_update_set [\s\S]*?<\/sys_remote_update_set>/g) || []) {
            const name = (block.match(/<name>([^<]*)<\/name>/) || [])[1];
            if (name && !name.endsWith(' [' + scope + ']')) names.add(name);
        }
        let result = xml;
        for (const name of names) {
            const renamed = name + ' [' + scope + ']';
            result = result.split('<name>' + name + '</name>').join('<name>' + renamed + '</name>')
                .split('display_value="' + name + '"').join('display_value="' + renamed + '"');
        }
        return result;
    }

    /**
     * Re-targets release files (update set exports) to a scope. All files of one release go in one
     * call, so ids shared between them (the app file and the batch file) change the same way.
     * @param {{ name: string, text: string }[]} files
     * @returns {{ name: string, text: string }[]}
     */
    function retargetReleaseFiles(files, { from, loader, to }) {
        const problem = scopeProblem(to);
        if (problem) throw new Error(problem);
        if (to === from) throw new Error('That is already the scope of these files.');
        const ids = new Set();
        for (const file of files) for (const id of xmlDefinedIds(file.text)) ids.add(id);
        const rewrite = rewriter({ from, to, loader, ids });
        return files.map((file) => ({
            name: file.name.split(from).join(to),
            text: renameUpdateSets(rewrite(file.text), to)
        }));
    }

    return { md5, scopeProblem, scopeForPrefix, loaderName, newId, rewriter, xmlDefinedIds, renameUpdateSets, retargetReleaseFiles, MAX_SCOPE };
});
