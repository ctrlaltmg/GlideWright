'use strict';
/**
 * A page small enough to run the app's own page scripts in Node: elements, events, selectors of
 * the forms tag, .class, [attribute] and [attribute="value"] (also combined), and a fake fetch.
 * It does no layout and no HTML parsing. Not a browser: what it cannot do throws or is missing.
 */

const REFLECTED = ['disabled', 'checked', 'hidden', 'selected', 'required'];

class Text {
    constructor(text) { this.data = text; this.parentNode = null; }
    get textContent() { return this.data; }
}

class Element {
    constructor(document, tag) {
        Object.assign(this, { ownerDocument: document, nodeName: tag.toUpperCase(), childNodes: [], attributes: new Map(), listeners: {}, parentNode: null, style: {}, tabIndex: 0 });
        for (const name of REFLECTED) this[name] = false;
        this.typed = null;
    }
    get value() {
        if (this.typed !== null) return this.typed;
        if (this.nodeName !== 'SELECT') return this.getAttribute('value') ?? '';
        const options = this.querySelectorAll('option');
        return (options.find((option) => option.selected) || options[0])?.value ?? '';
    }
    set value(value) { this.typed = String(value); }
    get children() { return this.childNodes.filter((node) => node instanceof Element); }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(value) { this.setAttribute('class', value); }
    get id() { return this.getAttribute('id') ?? ''; }
    get type() { return this.getAttribute('type') ?? ''; }
    get isConnected() { return this === this.ownerDocument.documentElement || Boolean(this.parentNode?.isConnected); }
    get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
    set textContent(text) {
        for (const node of this.childNodes) node.parentNode = null;
        this.childNodes = [];
        if (text !== '') this.appendChild(new Text(String(text)));
    }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (REFLECTED.includes(name)) this[name] = true;
    }
    appendChild(node) {
        if (!(node instanceof Element) && !(node instanceof Text)) throw new TypeError('appendChild needs a node');
        node.parentNode?.childNodes.splice(node.parentNode.childNodes.indexOf(node), 1);
        node.parentNode = this;
        this.childNodes.push(node);
        return node;
    }
    replaceChild(next, old) {
        next.parentNode = this;
        this.childNodes[this.childNodes.indexOf(old)] = next;
        old.parentNode = null;
    }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    fire(type, more = {}) {
        const event = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...more };
        for (const listener of this.listeners[type] || []) listener(event);
    }
    click() { if (!this.disabled) this.fire('click'); }
    focus() { this.ownerDocument.activeElement = this; }
    scrollIntoView() {}
    matches(selector) {
        const parts = selector.match(/^[a-z][a-z0-9]*|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]/gi);
        if (!parts || parts.join('') !== selector) throw new Error('Selector not supported here: ' + selector);
        return parts.every((part) => {
            if (part[0] === '.') return this.className.split(' ').includes(part.slice(1));
            if (part[0] !== '[') return this.nodeName === part.toUpperCase();
            const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
            return this.attributes.has(name) && (value === undefined || this.getAttribute(name) === value);
        });
    }
    querySelectorAll(selector) {
        return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

/** Puts window, document, fetch... in place for a test, with an element of the given id, and takes them away after it. */
function openPage(t, { rootId, search = '', answer }) {
    const document = { readyState: 'complete', title: '', activeElement: null };
    document.createElement = (tag) => new Element(document, tag);
    document.createTextNode = (text) => new Text(text);
    document.addEventListener = () => {};
    document.documentElement = document.createElement('html');
    document.head = document.documentElement.appendChild(document.createElement('head'));
    document.body = document.documentElement.appendChild(document.createElement('body'));
    document.getElementById = (id) => document.documentElement.querySelector('[id="' + id + '"]');
    const root = document.body.appendChild(document.createElement('div'));
    root.setAttribute('id', rootId);

    const location = new URL('https://instance.example/page.do' + search);
    const requests = [];
    const move = (state, title, address) => { location.href = new URL(address, location).href; };
    const window = {
        document, location, history: { pushState: move, replaceState: move }, g_ck: 'token', listeners: {},
        addEventListener(type, listener) { this.listeners[type] = listener; },
        setTimeout: () => 0, clearTimeout() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false })
    };
    window.parent = window.top = window;
    const values = {
        window, document,
        localStorage: { getItem: () => null, setItem() {} },
        fetch: async (url, options = {}) => {
            requests.push({ method: options.method || 'GET', url, body: options.body === undefined ? undefined : JSON.parse(options.body) });
            return answer(url, options);
        }
    };
    window.localStorage = values.localStorage;
    const before = Object.fromEntries(Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
        for (const [name, descriptor] of Object.entries(before)) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete globalThis[name];
        }
    });
    return { window, document, root, requests, find: (selector) => root.querySelector(selector), all: (selector) => root.querySelectorAll(selector) };
}

/** A fetch answer. A string body is sent as it is (a login page), anything else as JSON. */
const reply = (status, body) => new Response(status === 204 ? null : typeof body === 'string' ? body : JSON.stringify(body), { status });

/** A promise to settle by hand, to decide which answer arrives first. */
function later() {
    const out = {};
    out.promise = new Promise((resolve, reject) => { out.resolve = resolve; out.reject = reject; });
    return out;
}

/** Lets everything that waits for answered requests run. */
async function settle() { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); }

module.exports = { openPage, reply, later, settle };
