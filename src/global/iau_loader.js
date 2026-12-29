/**
 * iau_loader (Global UI Script, global scope)
 *
 * ServiceNow only allows Global UI Scripts in the global scope, so the
 * Instance Administrator Utilities app (x_iau_app) ships its palette as a
 * regular UI Script and this small global script loads it on every page.
 *
 * Speed: the platform serves .jsdbx files with a one-year cache lifetime, so the script
 * URL carries a cache key from GET /api/x_iau_app/iau/version. The last key is kept
 * in localStorage, so every page loads the palette straight from the browser cache
 * without waiting for the server. The key is checked again in the background at most
 * once a minute, whether the server answers or not; a new key (the palette was saved or upgraded) is used from the next page,
 * in every open tab.
 *
 * Portals: portal pages have no g_user, so no role check is possible there. A desktop page
 * remembers (in localStorage) which user passed it, and on a portal page the palette loads
 * only for that user, so end users of a portal never call the app's REST API. Portals load
 * this script through their theme (Setup check > Load in portals).
 *
 * Install: the app's documentation page (Setup check > Install the loader) creates this
 * record for you, or create it by hand: System UI > UI Scripts > New,
 * Application = Global, Name = iau_loader, Global = true, UI Type = Desktop.
 * (Global UI Scripts must be Desktop; portals load this script by its URL instead.)
 */
(function loadInstanceAdminUtilities() {
    'use strict';
    if (window.__iauLoaderStarted) return;
    window.__iauLoaderStarted = true;

    var SCRIPT_URL = '/x_iau_app.iau_command_palette.jsdbx';
    var VERSION_URL = '/api/x_iau_app/iau/version';
    var STORAGE_KEY = 'x_iau_app.cache_key';
    var CHECKED_KEY = 'x_iau_app.cache_key_checked';
    var CHECK_EVERY_MS = 60000;
    var ACCESS_KEY = 'x_iau_app.access';

    /**
     * true when the signed-in user may use the app (admins always pass hasRole).
     * Guests are skipped (login page, public pages), so nothing calls the REST API
     * without a session and no 401 errors appear in the console.
     */
    function hasAccess() {
        try {
            if (typeof g_user === 'undefined' || !g_user || typeof g_user.hasRole !== 'function') return null;
            if (!g_user.userID || g_user.userName === 'guest') return false;
            return g_user.hasRole('x_iau_app.user');
        } catch (e) {
            return false;
        }
    }

    /** The signed-in user on a portal page, or null (not a portal, or a guest). */
    function portalUserId() {
        try {
            var now = window.NOW;
            if (!now || !now.portal_id || !now.user_id || now.user_name === 'guest') return null;
            return String(now.user_id);
        } catch (e) {
            return null;
        }
    }

    function inject(cacheKey) {
        var script = document.createElement('script');
        script.src = SCRIPT_URL + '?c=' + encodeURIComponent(cacheKey);
        script.async = true;
        (document.head || document.documentElement).appendChild(script);
    }

    function read(name) {
        try { return window.localStorage.getItem(name); } catch (e) { return null; }
    }

    function write(name, value) {
        try { window.localStorage.setItem(name, value); } catch (e) { /* storage blocked */ }
    }

    function start() {
        var knownKey = read(STORAGE_KEY);
        if (knownKey) inject(knownKey);
        // A time in the future (the clock was wrong) counts as never checked.
        var age = Date.now() - (Number(read(CHECKED_KEY)) || 0);
        if (knownKey && age >= 0 && age < CHECK_EVERY_MS) return;
        // Noted before the answer: while the API fails, not every page asks it again.
        if (knownKey) write(CHECKED_KEY, String(Date.now()));

        var dailyKey = new Date().toISOString().slice(0, 10);
        if (typeof window.fetch !== 'function') {
            if (!knownKey) inject(dailyKey);
            return;
        }
        window.fetch(VERSION_URL, {
            credentials: 'same-origin',
            headers: { Accept: 'application/json', 'X-UserToken': window.g_ck || '' }
        }).then(function(response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return response.json();
        }).then(function(body) {
            var key = body && body.result && body.result.cacheKey;
            if (!key) throw new Error('No cache key');
            write(STORAGE_KEY, key);
            write(CHECKED_KEY, String(Date.now()));
            if (!knownKey) inject(key);
        }).catch(function() {
            // REST unavailable (e.g. no role): fall back to a daily key; the app script checks access itself.
            if (!knownKey) inject(dailyKey);
        });
    }

    /** Desktop pages remember who passed the role check, for portal pages. */
    function remember(access) {
        try {
            if (access) window.localStorage.setItem(ACCESS_KEY, String(g_user.userID));
            else window.localStorage.removeItem(ACCESS_KEY);
        } catch (e) { /* storage blocked */ }
    }

    /** @returns {boolean} true when it started (or will not start on this page). */
    function decide() {
        var access = hasAccess();
        if (access !== null) {
            remember(access);
            if (access) start();
            return true;
        }
        var portalUser = portalUserId();
        if (portalUser) {
            if (read(ACCESS_KEY) === portalUser) start();
            return true;
        }
        return false;
    }

    // g_user (and NOW on portal pages) is usually defined before this script runs. On some
    // pages (the login page among them) it is defined later, so check again once the
    // document is parsed.
    if (!decide() && document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', decide, { once: true });
    }
})();
