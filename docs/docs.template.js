(() => {
  'use strict';
  const COMMANDS = __COMMANDS__;
  const LOADER_SOURCE = __LOADER__;
  const HELPER_SOURCE = __HELPER__;
  const ATF_TESTS = __ATF__;
  const IN_INSTANCE = window.IAU_DOCS_CONTEXT === 'instance';
  /* ---------- Scope ----------
   * The app takes each instance's vendor prefix, so its scope is not always the one it was built
   * with. In the instance the UI Page tells the docs the real scope (window.IAU_SCOPE, from its
   * own address) and every mention is shown with it; opened on its own the docs show the general
   * form x_<prefix>_iau. */
  const BUILD_SCOPE = 'x_iau_app';
  const SCOPE = (IN_INSTANCE && /^x_[a-z0-9_]+$/.test(window.IAU_SCOPE || '')) ? window.IAU_SCOPE : BUILD_SCOPE;
  const SHOWN_SCOPE = IN_INSTANCE ? SCOPE : 'x_<prefix>_iau';
  const withScope = (text) => String(text).split(BUILD_SCOPE).join(SHOWN_SCOPE);
  const HELPER_NAME = SCOPE + '_UpdateSets';
  if (SHOWN_SCOPE !== BUILD_SCOPE) {
    // Text everywhere; links and other attributes only in the instance, where they must work.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.indexOf(BUILD_SCOPE) > -1) node.nodeValue = withScope(node.nodeValue);
    if (IN_INSTANCE) {
      document.querySelectorAll('*').forEach((el) => {
        for (const attr of [...el.attributes]) if (attr.value.indexOf(BUILD_SCOPE) > -1) el.setAttribute(attr.name, withScope(attr.value));
      });
    }
    COMMANDS.forEach((command) => { for (const key of Object.keys(command)) if (typeof command[key] === 'string') command[key] = withScope(command[key]); });
  }
  const SAMPLE_CONTEXT = { table: 'incident', sys_id: '1c741bd70b2322007518478d83673af3', query: 'active=true^priority=1', url: '/incident.do?sys_id=1c741bd70b2322007518478d83673af3' };

  /* ---------- Same logic as the UI Script ---------- */
  const PLACEHOLDER = /\{(arg|\d+|table|sys_id|query|url)(?:\|(table|sys_id|query))?\}/g;
  const CONTEXT_KEYS = new Set(['table', 'sys_id', 'query', 'url']);
  const tpl = (c) => (c.u || '') + ' ' + (c.q || '');
  const placeholders = (c) => [...tpl(c).matchAll(PLACEHOLDER)].map((m) => ({ key: m[1], fallback: m[2] }));
  const requiredArgs = (c) => {
    if (c.a) return c.m || 0;
    let n = 0;
    for (const p of placeholders(c)) {
      if (p.key === 'arg') n = Math.max(n, 1);
      else if (/^\d+$/.test(p.key) && !p.fallback) n = Math.max(n, Number(p.key) + 1);
    }
    return n;
  };
  const hintOf = (c) => {
    if (c.h) return c.h;
    const n = requiredArgs(c);
    if (!n) return '';
    if (tpl(c).includes('{arg}')) return '<text>';
    return Array.from({ length: n }, (_, i) => '<arg' + (i + 1) + '>').join(' ');
  };
  const clean = (v) => String(v || '').replace(/\^/g, ' ').trim();
  const valueOf = (p, args, ctx) => {
    let v = p.key === 'arg' ? args.join(' ') : /^\d+$/.test(p.key) ? (args[Number(p.key)] || '') : (ctx[p.key] || '');
    if (!v && p.fallback) v = ctx[p.fallback] || '';
    return CONTEXT_KEYS.has(p.key) && !p.fallback ? String(v) : clean(v);
  };
  const fill = (t, args, ctx, enc) => t.replace(PLACEHOLDER, (_, key, fallback) => enc(valueOf({ key, fallback }, args, ctx)));
  const buildUrl = (c, args, ctx) => {
    if (c.u) return fill(c.u, args, ctx, encodeURIComponent);
    if (c.n) return '/' + c.tb + '.do?sys_id=-1';
    const q = fill(c.q || '', args, ctx, (v) => v);
    return '/' + c.tb + '_list.do' + (q ? '?sysparm_query=' + encodeURIComponent(q) : '');
  };
  const problemOf = (c, args, ctx) => {
    if (args.length < requiredArgs(c)) return 'Needs: ' + c.c + ' ' + hintOf(c);
    for (const p of placeholders(c)) {
      if (valueOf(p, args, ctx)) continue;
      return CONTEXT_KEYS.has(p.key) ? 'Open a record first.' : 'Needs: ' + c.c + ' ' + hintOf(c);
    }
    return null;
  };
  const parse = (text) => { const parts = text.trim().split(/\s+/).filter(Boolean); return { name: (parts[0] || '').toLowerCase(), args: parts.slice(1) }; };
  const fuzzy = (needle, hay) => { let pos = 0; for (const ch of needle) { pos = hay.indexOf(ch, pos); if (pos === -1) return false; pos++; } return needle.length > 1; };
  const ACTIONS = [
    { c: ':settings', t: 'Switches and choices: Classic UI, Workspaces, portals, header, colors, palette shortcut', g: 'Palette', run: 'Opens the settings screen' },
    { c: ':export', t: 'Copy your settings and custom commands, to paste on another instance', g: 'Palette', run: 'Copies your settings to the clipboard' },
    { c: ':import', t: 'Paste settings copied from another instance', g: 'Palette', run: 'Opens a box to paste the settings into' },
    { c: ':custom', t: 'Manage your custom commands (JSON)', g: 'Palette', run: 'Opens the JSON editor' },
    { c: ':reset', t: 'Delete all your custom commands', g: 'Palette', run: 'Asks, then deletes your custom commands' },
    { c: ':history', t: 'Clear recent commands', g: 'Palette', run: 'Clears recent commands' },
    { c: ':docs', t: 'Open the documentation', g: 'Palette', run: 'Opens this page' }
  ];
  let custom = [];
  const recent = [];
  const allCommands = () => { const map = new Map(COMMANDS.map((c) => [c.c, c])); custom.forEach((c) => map.set(c.c, c)); return [...map.values()]; };
  const search = (text) => {
    const { name, args } = parse(text);
    const cmds = allCommands();
    if (!name) {
      const rec = recent.map((n) => cmds.find((c) => c.c === n)).filter(Boolean).map((c) => Object.assign({}, c, { recent: true }));
      return rec.concat(cmds.filter((c) => !recent.includes(c.c)).sort((a, b) => (a.custom ? 0 : 1) - (b.custom ? 0 : 1)));
    }
    const rank = (e) => e.c === name ? 0 : e.c.startsWith(name) ? 1 : e.c.includes(name) ? 2 : (!args.length && (e.t + ' ' + e.g).toLowerCase().includes(name)) ? 3 : fuzzy(name, e.c) ? 4 : -1;
    return cmds.concat(ACTIONS).map((e) => ({ e, r: rank(e) })).filter((x) => x.r > -1).sort((a, b) => a.r - b.r || a.e.c.localeCompare(b.e.c)).map((x) => x.e);
  };
  const h = (tag, attrs, text) => { const n = document.createElement(tag); Object.entries(attrs || {}).forEach(([k, v]) => { if (k === 'class') n.className = v; else n.setAttribute(k, v); }); if (text !== undefined) n.textContent = text; return n; };

  /* ---------- Live demo ---------- */
  const input = document.getElementById('demo-input');
  const list = document.getElementById('demo-list');
  const foot = document.getElementById('demo-foot');
  let matches = [];
  let sel = 0;
  function render() {
    matches = search(input.value);
    sel = Math.min(sel, Math.max(0, matches.length - 1));
    const rows = matches.map((e, i) => {
      const li = h('li', { id: 'demo-opt-' + i, role: 'option', 'aria-selected': String(i === sel) });
      li.append(h('span', { class: 'p-cmd' }, e.c), h('span', { class: 'p-title' }, e.t), h('span', { class: 'p-hint' }, e.run ? '' : hintOf(e)), h('span', { class: 'p-tag' }, e.recent ? 'recent' : e.custom ? 'custom' : e.g));
      li.addEventListener('mousedown', (ev) => { ev.preventDefault(); sel = i; run(); });
      return li;
    });
    list.replaceChildren(...rows);
    const r = rows[sel];
    if (r) {
      input.setAttribute('aria-activedescendant', r.id);
      if (r.offsetTop < list.scrollTop) list.scrollTop = r.offsetTop;
      else if (r.offsetTop + r.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = r.offsetTop + r.offsetHeight - list.clientHeight;
    }
    footer();
  }
  function footer() {
    const e = matches[sel];
    foot.className = 'p-foot';
    if (!e) { foot.textContent = 'No matching command.'; return; }
    if (e.run) { foot.textContent = e.t; return; }
    const { args } = parse(input.value);
    const problem = problemOf(e, args, SAMPLE_CONTEXT);
    if (problem) { foot.textContent = problem; return; }
    foot.textContent = e.a ? e.t : buildUrl(e, args, SAMPLE_CONTEXT);
  }
  function run() {
    const e = matches[sel];
    if (!e) return;
    if (e.run) { foot.className = 'p-foot ok'; foot.textContent = e.run + ' (in the instance).'; return; }
    const { args } = parse(input.value);
    const problem = problemOf(e, args, SAMPLE_CONTEXT);
    if (problem) { foot.className = 'p-foot err'; foot.textContent = problem; return; }
    if (!recent.includes(e.c)) recent.unshift(e.c);
    foot.className = 'p-foot ok';
    if (e.a) foot.textContent = 'In the instance: ' + e.t + (e.r === 'power' ? ' (power role, asks first)' : '') + '.';
    else if (e.cf) foot.textContent = 'Asks first: "' + e.cf + '" Then opens ' + buildUrl(e, args, SAMPLE_CONTEXT);
    else foot.textContent = 'Would open ' + buildUrl(e, args, SAMPLE_CONTEXT);
  }
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); sel = Math.min(sel + 1, matches.length - 1); render(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); sel = Math.max(sel - 1, 0); render(); }
    else if (ev.key === 'Tab' && matches[sel]) { ev.preventDefault(); input.value = matches[sel].c + ' '; render(); }
    else if (ev.key === 'Enter') { ev.preventDefault(); run(); }
    else if (ev.key === 'Escape') { input.value = ''; sel = 0; render(); }
  });
  document.querySelectorAll('[data-try]').forEach((b) => b.addEventListener('click', () => { input.value = b.dataset.try; sel = 0; render(); input.focus(); }));
  input.value = 'dict';
  render();

  /* ---------- Command reference ---------- */
  const tbody = document.querySelector('#ref-table tbody');
  const filter = document.getElementById('ref-filter');
  const count = document.getElementById('ref-count');
  const chipsBox = document.getElementById('cat-chips');
  const cats = ['All'].concat([...new Set(COMMANDS.map((c) => c.g))]);
  let activeCat = 'All';
  const chipEls = cats.map((cat) => {
    const n = cat === 'All' ? COMMANDS.length : COMMANDS.filter((c) => c.g === cat).length;
    const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(cat === 'All') }, cat + ' (' + n + ')');
    b.addEventListener('click', () => { activeCat = cat; chipEls.forEach((x, i) => x.setAttribute('aria-pressed', String(cats[i] === cat))); renderRef(); });
    return b;
  });
  chipsBox.append(...chipEls);
  const opens = (c) => c.a ? 'Tool: runs in the palette' : c.u ? c.u : c.n ? '/' + c.tb + '.do?sys_id=-1' : '/' + c.tb + '_list.do' + (c.q ? '?sysparm_query=' + c.q : '');
  function renderRef() {
    const f = filter.value.trim().toLowerCase();
    const rows = COMMANDS.filter((c) => (activeCat === 'All' || c.g === activeCat) && (!f || (c.c + ' ' + c.t + ' ' + (c.tb || '') + ' ' + c.g).toLowerCase().includes(f)));
    tbody.replaceChildren(...rows.map((c) => {
      const tr = h('tr');
      const td1 = h('td');
      td1.append(h('code', {}, c.c));
      if (c.cf) td1.append(document.createTextNode(' '), h('span', { class: 'pill p-later' }, 'asks'));
      if (c.r) td1.append(document.createTextNode(' '), h('span', { class: 'pill p-next' }, c.r));
      const td3 = h('td');
      const hint = hintOf(c);
      if (hint) td3.append(h('code', {}, hint)); else td3.append(h('span', { class: 'muted' }, '-'));
      const td4 = h('td', { class: 'url' });
      td4.append(h('code', {}, opens(c)));
      tr.append(td1, h('td', {}, c.t), td3, td4);
      return tr;
    }));
    count.textContent = rows.length + ' of ' + COMMANDS.length;
  }
  filter.addEventListener('input', renderRef);
  renderRef();

  /* ---------- Validator ---------- */
  /**
   * The palette's rule for addresses (isSafeRelativeUrl there): a path on the instance and nothing
   * else. The classic shell gets the address without its first "/", so what follows must not be
   * an address of its own: "/https://...", "/javascript:...", "/ //...".
   */
  const OWN_ADDRESS_PATTERN = /^(?:[a-z][a-z0-9+.-]*:|[\s/])/i;
  function isSafeRelativeUrl(url) {
    // eslint-disable-next-line no-control-regex -- control characters are what this refuses
    if (!/^\/(?!\/)/.test(url) || /[\u0000-\u001f\u007f\\]/.test(url)) return false;
    // Any origin will do: opened as a file, this page has none of its own.
    const origin = 'https://instance.example';
    try {
      const parsed = new URL(url, origin);
      return parsed.origin === origin && ![url, parsed.pathname].some((path) => OWN_ADDRESS_PATTERN.test(path.slice(1)));
    } catch {
      return false;
    }
  }
  function validate(items) {
    if (!Array.isArray(items)) return { valid: [], errors: ['The JSON must be an array of command objects.'] };
    const valid = [];
    const errors = [];
    items.forEach((item, i) => {
      const p = 'Item ' + (i + 1) + ': ';
      if (!item || typeof item !== 'object') return errors.push(p + 'must be an object.');
      if (typeof item.cmd !== 'string' || !/^[a-z0-9._-]{1,30}$/i.test(item.cmd)) return errors.push(p + '"cmd" is required (letters, digits, . _ -, max 30).');
      const hasUrl = typeof item.url === 'string' && item.url.length > 0;
      const hasTable = typeof item.table === 'string' && item.table.length > 0;
      if (hasUrl === hasTable) return errors.push(p + 'provide either "url" or "table" (not both).');
      if (hasUrl && !isSafeRelativeUrl(item.url)) return errors.push(p + '"url" must be a relative path on this instance, starting with a single "/", without "\\" or line breaks, and without a space, "/" or "https:" after that "/".');
      if (hasTable && !/^[a-z0-9_]+$/i.test(item.table)) return errors.push(p + '"table" is not a valid table name.');
      if (item.query !== undefined && (typeof item.query !== 'string' || item.query.length > 1000)) return errors.push(p + '"query" must be a string under 1000 characters.');
      valid.push({ c: item.cmd.toLowerCase(), t: String(item.title || item.cmd).slice(0, 80), g: 'Custom', u: hasUrl ? item.url : undefined, tb: hasTable ? item.table : undefined, q: item.query || '', n: item.isNew === true ? 1 : 0, h: item.hint ? String(item.hint).slice(0, 40) : undefined, custom: true });
    });
    return { valid, errors };
  }
  const vIn = document.getElementById('validator-input');
  const vOut = document.getElementById('validator-result');
  function runValidation() {
    vOut.hidden = false;
    let parsed;
    try { parsed = JSON.parse(vIn.value); } catch (e) { vOut.className = 'result err'; vOut.textContent = 'Invalid JSON: ' + e.message; return null; }
    const { valid, errors } = validate(parsed);
    if (errors.length) { vOut.className = 'result err'; const ul = h('ul'); errors.forEach((e) => ul.append(h('li', {}, e))); vOut.replaceChildren(ul); return null; }
    const size = JSON.stringify(parsed).length;
    if (size > 4000) { vOut.className = 'result err'; vOut.textContent = 'Too long for a personal preference (' + size + '/4000). Team commands have no such limit.'; return valid; }
    vOut.className = 'result ok';
    vOut.textContent = 'Valid. ' + valid.length + ' command' + (valid.length === 1 ? '' : 's') + ', about ' + size + '/4000 characters.';
    return valid;
  }
  document.getElementById('validate-btn').addEventListener('click', runValidation);
  document.getElementById('load-to-demo').addEventListener('click', () => {
    const valid = runValidation();
    if (!valid) return;
    custom = valid;
    vOut.textContent += ' Added to the demo palette at the top of the page.';
    input.value = valid[0] ? valid[0].c + ' ' : '';
    sel = 0;
    render();
  });

  /* ---------- Copy buttons ---------- */
  document.querySelectorAll('[data-copy]').forEach((btn) => btn.addEventListener('click', () => {
    const node = document.getElementById(btn.dataset.copy);
    const done = (label) => { btn.textContent = label; setTimeout(() => { btn.textContent = 'Copy'; }, 1500); };
    navigator.clipboard.writeText(node.textContent).then(() => done('Copied'), () => {
      const r = document.createRange(); r.selectNodeContents(node);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r); done('Selected');
    });
  }));

  /* ---------- ATF tests ---------- */
  const atfBody = document.querySelector('#atf-table tbody');
  ATF_TESTS.forEach((test) => {
    const tr = h('tr');
    tr.append(h('td', {}, test.name), h('td', {}, test.type), h('td', {}, test.checks));
    atfBody.append(tr);
  });

  /* ---------- Roadmap ---------- */
  const PLANNED = [
    ['Translations', 'Messages and commands in the user\'s language, starting with the platform languages most used.'],
    ['More of Flow Designer', 'Technical paths on the items of the Flow Designer data panel, and names in the action designer.'],
    ['Wider test matrix', 'ATF runs on more releases, with domain separation, and on Firefox, Safari and Edge as well as Chrome.']
  ];
  const pBox = document.getElementById('proposals');
  PLANNED.forEach(([title, how]) => {
    const card = h('article', { class: 'proposal' });
    const head = h('div', { class: 'ph' });
    head.append(h('h4', {}, title), h('span', { class: 'pill p-later' }, 'Planned'));
    card.append(head, h('p', { class: 'how' }, how));
    pBox.append(card);
  });

  /* ---------- Setup check (only when opened from the instance) ---------- */
  if (IN_INSTANCE) {
    const panel = document.getElementById('setup-panel');
    const msg = document.getElementById('setup-msg');
    document.getElementById('setup-intro').textContent = 'This instance, checked live. Fixes run as you and change only your own preferences, except the loader and the portals, which need admin.';
    panel.hidden = false;
    const api = async (method, path, body) => {
      const headers = { Accept: 'application/json', 'X-UserToken': window.g_ck || '' };
      if (body) headers['Content-Type'] = 'application/json';
      const response = await fetch(path, { method, headers, credentials: 'same-origin', body: body ? JSON.stringify(body) : undefined });
      const json = await response.json().catch(() => null);
      if (!response.ok) throw new Error(json?.error?.message || json?.result?.error?.message || ('HTTP ' + response.status));
      // After the session ends the instance answers with its login page, as a success.
      if (!json && response.status !== 204) throw new Error('your session has ended. Sign in again and reload this page');
      return json?.result;
    };
    const setRow = (id, ok, label, actionLabel, action) => {
      const row = document.getElementById(id);
      const pill = row.querySelector('.pill');
      pill.className = 'pill ' + (ok ? 'p-now' : 'p-later');
      pill.textContent = label;
      const slot = row.querySelector('.setup-action');
      slot.replaceChildren();
      if (actionLabel) {
        const b = h('button', { class: 'btn' + (ok ? ' ghost' : ''), type: 'button' }, actionLabel);
        b.addEventListener('click', () => action(b));
        slot.append(b);
      }
    };
    const say = (text, isError) => { msg.textContent = text; msg.className = 'setup-msg' + (isError ? ' err' : ''); };

    /** A script saved from a form has Windows line ends. */
    const sameScript = (saved, source) => String(saved).replace(/\r\n/g, '\n') === source;

    /** A script of another author that has our name: these texts are in every released version of ours. */
    const isForeign = (record, marker) => Boolean(record && record.script && !record.script.includes(marker));

    async function checkLoader() {
      try {
        const rows = await api('GET', '/api/now/table/sys_ui_script?sysparm_query=' + encodeURIComponent('name=iau_loader^sys_scope=global') + '&sysparm_fields=sys_id,active,global,script');
        const loader = rows[0];
        const working = loader && loader.active === 'true' && loader.global === 'true';
        if (isForeign(loader, 'loadInstanceAdminUtilities')) setRow('setup-loader', false, 'Name in use', 'Open the other script', () => window.open('/sys_ui_script.do?sys_id=' + loader.sys_id, '_blank'));
        else if (working && sameScript(loader.script, LOADER_SOURCE)) setRow('setup-loader', true, 'Installed');
        else if (working) setRow('setup-loader', false, 'Out of date', 'Update the loader', (b) => confirmStep(b, 'Confirm: update iau_loader in the global scope', () => installLoader(loader.sys_id)));
        else if (loader) setRow('setup-loader', false, 'Inactive', 'Open the record', () => window.open('/sys_ui_script.do?sys_id=' + loader.sys_id, '_blank'));
        else setRow('setup-loader', false, 'Missing', 'Install the loader', (b) => confirmStep(b, 'Confirm: create iau_loader in the global scope', () => installLoader(null)));
      } catch (e) { setRow('setup-loader', false, 'Unknown'); say('Could not check the loader: ' + e.message, true); }
    }
    async function installLoader(sysId) {
      say('Installing the loader...');
      const record = { name: 'iau_loader', script: LOADER_SOURCE, global: 'true', active: 'true', ui_type: '0', description: 'Loads the Instance Administrator Utilities app (x_iau_app) on every page. Global UI Scripts must be in the global scope.' };
      try {
        await inGlobalScope(() => (sysId ? api('PATCH', '/api/now/table/sys_ui_script/' + sysId, record) : api('POST', '/api/now/table/sys_ui_script', record)));
        say('Loader ' + (sysId ? 'updated' : 'installed') + ' in your current global update set. Reload any page to start.');
      } catch (e) {
        say('Could not install the loader: ' + e.message + '. Create it by hand: System UI > UI Scripts > New, Application Global, Name iau_loader, Global checked.', true);
      } finally {
        checkLoader();
      }
    }
    async function checkHelper() {
      try {
        const rows = await api('GET', '/api/now/table/sys_script_include?sysparm_query=' + encodeURIComponent('name=' + HELPER_NAME + '^sys_scope=global') + '&sysparm_fields=sys_id,active,access,script');
        const helper = rows[0];
        if (isForeign(helper, 'IAU-RELEASE v1')) setRow('setup-helper', false, 'Name in use', 'Open the other script', () => window.open('/sys_script_include.do?sys_id=' + helper.sys_id, '_blank'));
        else if (helper && helper.active === 'true' && helper.access === 'public' && sameScript(helper.script, HELPER_SOURCE)) setRow('setup-helper', true, 'Installed');
        else if (helper && helper.active === 'true' && helper.access === 'public') setRow('setup-helper', false, 'Out of date', 'Update the helper', (b) => confirmStep(b, 'Confirm: update ' + HELPER_NAME + ' in the global scope', () => installHelper(helper.sys_id)));
        else if (helper) setRow('setup-helper', false, 'Inactive', 'Open the record', () => window.open('/sys_script_include.do?sys_id=' + helper.sys_id, '_blank'));
        else setRow('setup-helper', false, 'Missing', 'Install the helper', (b) => confirmStep(b, 'Confirm: create ' + HELPER_NAME + ' in the global scope', () => installHelper(null)));
      } catch (e) { setRow('setup-helper', false, 'Unknown'); say('Could not check the update set helper: ' + e.message, true); }
    }
    async function installHelper(sysId) {
      say('Installing the update set helper...');
      const record = { name: HELPER_NAME, api_name: 'global.' + HELPER_NAME, script: HELPER_SOURCE, access: 'public', active: 'true', client_callable: 'false', description: 'Adds records to the current update set for Instance Administrator Utilities (x_iau_app), command us.add. GlideUpdateManager2 is allowed only in the global scope.' };
      try {
        await inGlobalScope(() => (sysId ? api('PATCH', '/api/now/table/sys_script_include/' + sysId, record) : api('POST', '/api/now/table/sys_script_include', record)));
        say('Update set helper installed in your current global update set.');
      } catch (e) {
        say('Could not install the update set helper: ' + e.message, true);
      } finally {
        checkHelper();
      }
    }
    /* Portals load only their theme's JS includes. Global UI Scripts must stay Desktop (a platform
       business rule), so the include loads the loader by its URL. The URL carries the loader's last
       update, so browsers fetch it again after the loader changes (.jsdbx files are cached for a year). */
    async function portalState() {
      const loader = (await api('GET', '/api/now/table/sys_ui_script?sysparm_query=' + encodeURIComponent('name=iau_loader^sys_scope=global') + '&sysparm_fields=sys_id,sys_updated_on'))[0] || null;
      const portals = await api('GET', '/api/now/table/sp_portal?sysparm_query=' + encodeURIComponent('themeISNOTEMPTY') + '&sysparm_fields=title,theme&sysparm_limit=200');
      const themes = [...new Set(portals.map((p) => p.theme && p.theme.value).filter(Boolean))];
      const url = loader ? '/iau_loader.jsdbx?c=' + String(loader.sys_updated_on).replace(/\D/g, '') : '';
      const include = loader ? (await api('GET', '/api/now/table/sp_js_include?sysparm_query=' + encodeURIComponent('source=url^urlSTARTSWITH/iau_loader.jsdbx') + '&sysparm_fields=sys_id,url'))[0] || null : null;
      const links = include ? await api('GET', '/api/now/table/m2m_sp_theme_js_include?sysparm_query=' + encodeURIComponent('sp_js_include=' + include.sys_id) + '&sysparm_fields=sys_id,sp_theme&sysparm_limit=500') : [];
      const linked = new Set(links.map((l) => l.sp_theme && l.sp_theme.value));
      return { loader, url, themes, include, links, missing: themes.filter((t) => !linked.has(t)), current: !!include && include.url === url };
    }
    async function checkPortals() {
      try {
        const st = await portalState();
        if (!st.loader) { setRow('setup-portals', false, 'Needs the loader'); return; }
        const done = st.themes.length - st.missing.length;
        if (st.current && !st.missing.length) {
          setRow('setup-portals', true, 'Loaded · ' + st.themes.length + ' theme' + (st.themes.length === 1 ? '' : 's'), 'Remove from portals', (b) => confirmStep(b, 'Confirm: remove the loader from ' + st.links.length + ' portal theme' + (st.links.length === 1 ? '' : 's'), removeFromPortals));
        } else if (st.include && !st.current) {
          setRow('setup-portals', false, 'Out of date', 'Update portals', (b) => confirmStep(b, 'Confirm: load the current loader in the portals', loadInPortals));
        } else {
          setRow('setup-portals', false, st.include ? done + ' of ' + st.themes.length + ' themes' : 'Not loaded', 'Load in portals', (b) => confirmStep(b, 'Confirm: add the loader to ' + st.missing.length + ' portal theme' + (st.missing.length === 1 ? '' : 's'), loadInPortals));
        }
      } catch (e) { setRow('setup-portals', false, 'Unknown'); say('Could not check the portals: ' + e.message, true); }
    }
    function confirmStep(button, label, run) {
      button.textContent = label;
      button.onclick = null;
      const fresh = button.cloneNode(true);
      button.replaceWith(fresh);
      fresh.addEventListener('click', () => { fresh.disabled = true; run(); }, { once: true });
    }
    /** Runs changes to global records in the global scope, then switches back. */
    async function inGlobalScope(work) {
      let previousApp = null;
      try {
        previousApp = (await api('GET', '/api/now/ui/concoursepicker/application')).current;
        await api('PUT', '/api/now/ui/concoursepicker/application', { app_id: 'global' });
        await work();
      } finally {
        if (previousApp) await api('PUT', '/api/now/ui/concoursepicker/application', { app_id: previousApp }).catch(() => {});
      }
    }
    async function loadInPortals() {
      say('Adding the loader to the portal themes...');
      try {
        await inGlobalScope(async () => {
          const st = await portalState();
          let include = st.include;
          if (!include) include = await api('POST', '/api/now/table/sp_js_include', { display_name: 'iau_loader', source: 'url', url: st.url });
          else if (!st.current) await api('PATCH', '/api/now/table/sp_js_include/' + include.sys_id, { url: st.url });
          for (const theme of st.missing) await api('POST', '/api/now/table/m2m_sp_theme_js_include', { sp_theme: theme, sp_js_include: include.sys_id, order: '1000' });
        });
        say('Loaded in the portals, in your current global update set. Open a desktop page once in each browser, then reload the portal.');
      } catch (e) {
        say('Could not load the app in the portals: ' + e.message, true);
      }
      checkPortals();
    }
    async function removeFromPortals() {
      say('Removing the loader from the portal themes...');
      try {
        await inGlobalScope(async () => {
          const st = await portalState();
          for (const link of st.links) await api('DELETE', '/api/now/table/m2m_sp_theme_js_include/' + link.sys_id);
          if (st.include) await api('DELETE', '/api/now/table/sp_js_include/' + st.include.sys_id);
        });
        say('Removed from the portals.');
      } catch (e) {
        say('Could not remove the app from the portals: ' + e.message, true);
      }
      checkPortals();
    }
    // The palette caches the switches per user in localStorage; updating the cache here makes
    // the open pages (they listen for the storage event) and the next page use the new value.
    const SWITCH_KEYS = { 'iau.classic_fields': 'classic', 'iau.enabled': 'app', 'iau.workspace_fields': 'workspaceFields', 'iau.header_context': 'headerContext', 'iau.portal_names': 'portal', 'iau.theme': 'theme', 'iau.palette_shortcut': 'shortcut' };
    function rememberSwitch(name, value) {
      try {
        const key = SCOPE + '.preferences.' + window.IAU_USER_ID;
        const cached = JSON.parse(window.localStorage.getItem(key) || 'null');
        if (!cached || !SWITCH_KEYS[name]) return;
        cached[SWITCH_KEYS[name]] = value;
        window.localStorage.setItem(key, JSON.stringify(cached));
      } catch (e) { /* storage blocked: the next page reads the server */ }
    }
    /** A switch preference; defaultOn: the value when the user never changed it (the master switch). */
    async function checkPreference(rowId, name, label, defaultOn) {
      try {
        const rows = await api('GET', '/api/now/table/sys_user_preference?sysparm_query=' + encodeURIComponent('name=' + name + '^user=' + window.IAU_USER_ID) + '&sysparm_fields=sys_id,value');
        const on = rows[0] ? rows[0].value === 'true' : !!defaultOn;
        setRow(rowId, on, on ? 'On' : 'Off', on ? 'Turn off' : 'Turn on', async (b) => {
          b.disabled = true;
          try {
            if (rows[0]) await api('PATCH', '/api/now/table/sys_user_preference/' + rows[0].sys_id, { value: String(!on) });
            else await api('POST', '/api/now/table/sys_user_preference', { name, value: String(!on), user: window.IAU_USER_ID, type: 'string' });
            rememberSwitch(name, !on);
            say(label + (on ? ' turned off.' : ' turned on.') + ' Open pages apply it right away.');
          } catch (e) { say('Could not change ' + label + ': ' + e.message, true); }
          checkPreference(rowId, name, label, defaultOn);
        });
      } catch (e) { setRow(rowId, false, 'Unknown'); }
    }
    /** A drop-down for a choice preference (colors, palette shortcut). */
    async function checkChoice(rowId, name, label, options) {
      try {
        const rows = await api('GET', '/api/now/table/sys_user_preference?sysparm_query=' + encodeURIComponent('name=' + name + '^user=' + window.IAU_USER_ID) + '&sysparm_fields=sys_id,value');
        // Keys recorded in the palette settings ("keys:ctrl+shift+KeyP") are shown as their own option.
        const saved = rows[0] ? rows[0].value : '';
        if (/^keys:(?:(?:ctrl|alt|shift|meta)\+)+[A-Za-z0-9]+$/.test(saved) && !options.some(([v]) => v === saved)) {
          options = options.concat([[saved, 'Your keys: ' + saved.slice(5).split('+').map((part) => ({ ctrl: 'Ctrl', alt: 'Option/Alt', shift: 'Shift', meta: 'Cmd' })[part] || part.replace(/^Key|^Digit/, '')).join(' + ')]]);
        }
        const current = options.some(([v]) => v === saved) ? saved : options[0][0];
        const row = document.getElementById(rowId);
        const pill = row.querySelector('.pill');
        pill.className = 'pill p-now';
        pill.textContent = options.find(([v]) => v === current)[1];
        const select = h('select', { class: 'setup-select', 'aria-label': label, 'data-setup-choice': name });
        options.forEach(([value, text]) => { const o = h('option', { value }, text); o.selected = value === current; select.append(o); });
        select.addEventListener('change', async () => {
          select.disabled = true;
          try {
            if (rows[0]) await api('PATCH', '/api/now/table/sys_user_preference/' + rows[0].sys_id, { value: select.value });
            else await api('POST', '/api/now/table/sys_user_preference', { name, value: select.value, user: window.IAU_USER_ID, type: 'string' });
            rememberSwitch(name, select.value);
            say(label + ': ' + select.selectedOptions[0].textContent + '. Open pages apply it right away.');
          } catch (e) { say('Could not change ' + label + ': ' + e.message, true); }
          checkChoice(rowId, name, label, options);
        });
        row.querySelector('.setup-action').replaceChildren(select);
      } catch (e) { setRow(rowId, false, 'Unknown'); }
    }
    async function checkApi() {
      try {
        const config = await api('GET', '/api/' + SCOPE + '/iau/config');
        const errors = config.sharedCommandErrors || [];
        setRow('setup-api', !errors.length, errors.length ? errors.length + ' team command error(s)' : 'OK · ' + config.sharedCommands.length + ' team commands');
        if (errors.length) say(errors.join(' | '), true);
      } catch (e) { setRow('setup-api', false, e.message); }
    }
    checkLoader().then(checkHelper).then(checkPortals);
    checkPreference('setup-app', 'iau.enabled', 'Instance Administrator Utilities', true);
    checkPreference('setup-classic', 'iau.classic_fields', 'Technical names in the Classic UI');
    checkPreference('setup-workspace-fields', 'iau.workspace_fields', 'Technical names in Workspaces');
    checkPreference('setup-portal-names', 'iau.portal_names', 'Technical names in portals');
    checkChoice('setup-theme', 'iau.theme', 'Colors', [['instance', 'Instance theme'], ['system', 'Follow the system'], ['light', 'Light'], ['dark', 'Dark']]);
    checkChoice('setup-shortcut', 'iau.palette_shortcut', 'Palette shortcut', [['slash', 'Ctrl, Cmd or Option + /'], ['mod-k', 'Ctrl or Cmd + K'], ['alt-k', 'Option/Alt + K only']]);
    checkPreference('setup-header', 'iau.header_context', 'Scope and update set in the header');
    checkApi();
  } else {
    document.getElementById('setup-intro').textContent = 'Opened from the instance (Instance Administrator Utilities > Documentation), this section checks the loader, the portals, your switches and choices, and the REST API, and can fix them. Here it is only described.';
  }

  /* ---------- In-page links ----------
   * In the instance the docs run in an iframe built from srcdoc. Its links resolve against
   * the parent page's URL, so a plain "#section" link would load the whole UI Page again
   * inside the frame. Every in-page link therefore scrolls in place instead.
   */
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function scrollToSection(id, options) {
    const target = id ? document.getElementById(id) : null;
    if (!target) return false;
    target.scrollIntoView({ behavior: (options && options.instant) || reduceMotion ? 'auto' : 'smooth', block: 'start' });
    // Keep the address bar in step so the section can be bookmarked or shared.
    try {
      if (IN_INSTANCE) window.parent.history.replaceState(null, '', '#' + id);
      else window.history.replaceState(null, '', '#' + id);
    } catch (e) { /* not allowed here: scrolling still works */ }
    return true;
  }
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (scrollToSection(decodeURIComponent(link.getAttribute('href').slice(1)))) {
      event.preventDefault();
      const menu = link.closest('details');
      if (menu) menu.open = false;
    }
  });
  // The bookmarklet is meant to be dragged to the bookmarks bar, not run inside the docs.
  const bookmarklet = document.getElementById('iau-bookmarklet');
  if (bookmarklet) bookmarklet.addEventListener('click', (event) => event.preventDefault());

  // Used by the UI Page to open a deep link such as x_iau_app_docs.do#setup.
  window.iauScrollTo = (id) => scrollToSection(id, { instant: true });

  /* ---------- Motion: content rises into place as it scrolls in ----------
   * Only with IntersectionObserver and when the reader has not asked for less motion; without
   * them every block is simply shown. Cards in a row follow each other by a few milliseconds. */
  if (!reduceMotion && 'IntersectionObserver' in window) {
    const blocks = [...document.querySelectorAll('main section:not(#overview) > :not(h2):not(script), .grid-2 > .card')]
      .filter((el) => !el.classList.contains('grid-2'));
    document.querySelectorAll('.grid-2').forEach((grid) => [...grid.children].forEach((card, i) => { card.style.transitionDelay = Math.min(i, 5) * 60 + 'ms'; }));
    const reveal = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { const el = en.target; el.classList.add('in'); reveal.unobserve(el); window.setTimeout(() => { el.style.transitionDelay = ''; }, 1200); } });
    }, { rootMargin: '0px 0px -6% 0px' });
    blocks.forEach((el) => { el.classList.add('rv'); reveal.observe(el); });
    document.documentElement.classList.add('motion');
  }

  /* ---------- Active section in nav ---------- */
  const links = [...document.querySelectorAll('.sidenav a')];
  const byId = new Map(links.map((a) => [a.getAttribute('href').slice(1), a]));
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { links.forEach((a) => a.classList.remove('active')); const l = byId.get(en.target.id); if (l) l.classList.add('active'); } });
    }, { rootMargin: '-20% 0px -70% 0px' });
    document.querySelectorAll('main section[id]').forEach((s) => io.observe(s));
  }
})();
