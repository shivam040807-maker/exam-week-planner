import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createAppServer } from '../src/server.js';

const TEST_DB = path.join(os.tmpdir(), 'test-fe-' + Date.now() + '.db');
const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');

const { server } = createAppServer({ dbPath: TEST_DB });

function inProcessFetch(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = opts.method || 'GET';
    req.url = url;
    req.headers = { host: '127.0.0.1' };
    req.destroy = () => {};

    let status = 200;
    let headers = {};
    const chunks = [];
    const res = {
      writeHead(code, hdrs = {}) { status = code; headers = hdrs; },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          ok: status >= 200 && status < 300,
          status,
          json: async () => JSON.parse(text),
          text: async () => text
        });
      }
    };

    try {
      server.emit('request', req, res);
      queueMicrotask(() => {
        if (opts.body) req.emit('data', Buffer.from(opts.body));
        req.emit('end');
      });
    } catch (e) {
      reject(e);
    }
  });
}

// Lightweight DOM for public/app.js
function decodeHtml(s) {
  return String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(attrStr))) attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}
class MockElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.children = [];
    this.parentNode = null;
    this._text = '';
    this._value = attrs.value ?? '';
    this.checked = 'checked' in attrs;
    this._classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-')) {
        this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = decodeHtml(v);
      }
    }
    this.classList = {
      add: (...c) => c.forEach(x => this._classes.add(x)),
      remove: (...c) => c.forEach(x => this._classes.delete(x)),
      toggle: (x, force) => { if (force === undefined) force = !this._classes.has(x); if (force) this._classes.add(x); else this._classes.delete(x); },
      contains: x => this._classes.has(x)
    };
  }
  get id() { return this.attrs.id || ''; }
  get type() { return this.attrs.type || ''; }
  get className() { return Array.from(this._classes).join(' '); }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get value() {
    if (this.tagName === 'SELECT') {
      const sel = this.children.find(c => c.tagName === 'OPTION' && ('selected' in c.attrs));
      return (this._value !== '' && this._value !== undefined) ? this._value : (sel ? sel.value : (this.children[0]?.value ?? ''));
    }
    return this._value;
  }
  set value(v) { this._value = String(v); }
  get textContent() { return this.children.length ? this._text + this.children.map(c => c.textContent).join(' ') : this._text; }
  set textContent(v) { this._text = String(v); this.children = []; }
  set innerHTML(markup) { this._rawHtml = markup; this.children = []; this._text = ''; parseHtmlInto(markup, this); }
  get innerHTML() { return this._rawHtml || ''; }
  appendChild(ch) { ch.parentNode = this; this.children.push(ch); return ch; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; } }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  focus() {}
  matches(sel) {
    const parts = sel.match(/(?::[a-zA-Z-]+|#[a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|\[[^\]]+\]|[a-zA-Z0-9_-]+)/g) || [];
    for (const part of parts) {
      if (part === ':checked') { if (!this.checked) return false; }
      else if (part.startsWith('#')) { if (this.id !== part.slice(1)) return false; }
      else if (part.startsWith('.')) { if (!this._classes.has(part.slice(1))) return false; }
      else if (part.startsWith('[')) {
        const m = part.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
        if (!m || !(m[1] in this.attrs)) return false;
        if (m[2] !== undefined && decodeHtml(this.attrs[m[1]]) !== m[2]) return false;
      } else if (this.tagName !== part.toUpperCase()) return false;
    }
    return parts.length > 0;
  }
  closest(sel) { let c = this; while (c) { if (c.matches?.(sel)) return c; c = c.parentNode; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = n => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  click() { this._doc.dispatchEvent({ type: 'click', target: this }); }
}
function parseHtmlInto(markup, root) {
  const voidTags = new Set(['INPUT','BR','HR','META','LINK','IMG']);
  const stack = [root];
  const tokenRe = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(markup))) {
    const cur = stack[stack.length - 1];
    if (m[4]) {
      const txt = decodeHtml(m[4]).replace(/\s+/g, ' ').trim();
      if (txt) {
        if (!cur.children.length) cur._text += (cur._text ? ' ' : '') + txt;
        else { const sp = new MockElement('#text'); sp._text = txt; cur.appendChild(sp); }
      }
    } else if (m[1]) {
      const tag = m[2].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) { if (stack[i].tagName === tag) { stack.length = i; break; } }
    } else {
      const tag = m[2].toUpperCase();
      const el = new MockElement(tag, parseAttrs(m[3]));
      el._doc = root._doc;
      cur.appendChild(el);
      if (!voidTags.has(tag) && !m[3].trim().endsWith('/')) stack.push(el);
    }
  }
}

const listeners = { doc: {}, win: {} };
const docEl = new MockElement('HTML');
const body = new MockElement('BODY');
docEl.appendChild(body);
const doc = {
  documentElement: docEl, body, hidden: false,
  addEventListener(t, fn) { (listeners.doc[t] ??= []).push(fn); },
  dispatchEvent(ev) { if (ev.target && !ev.target._doc) ev.target._doc = doc; for (const fn of (listeners.doc[ev.type] || [])) fn(ev); },
  createElement(t) { const el = new MockElement(t); el._doc = doc; return el; },
  querySelector(s) { return body.querySelector(s); },
  querySelectorAll(s) { return body.querySelectorAll(s); }
};
docEl._doc = doc; body._doc = doc;
['topbar','alert-banner','app','tour-box','m','t'].forEach(id => {
  const el = new MockElement(id === 'topbar' ? 'HEADER' : id === 'app' ? 'MAIN' : 'DIV', { id });
  el._doc = doc;
  body.appendChild(el);
});

const win = {
  document: doc, fetch: inProcessFetch, console,
  Date, Math, JSON, Object, Array, Set, Map, Number, String, Boolean, Error, RegExp,
  addEventListener(t, fn) { (listeners.win[t] ??= []).push(fn); },
  matchMedia: () => ({ matches: false }),
  setTimeout, clearTimeout, setInterval, clearInterval
};
win.window = win;

try {
  vm.runInContext(appJs, vm.createContext(win));
  await new Promise(r => setTimeout(r, 120));

  assert(doc.querySelector('#app').textContent.includes('Plan exam week clearly'), 'Welcome renders from backend state');
  assert(doc.querySelector('#sync-pill').textContent.includes('Synced · SQLite'), 'Sync pill shows SQLite connection');

  // Test Guided Tour -> Load Sample -> Schedule
  doc.querySelector('[data-action="start-tour"]').click();
  assert(doc.querySelector('.tour-dock'), 'Interactive guided tour opens');
  doc.querySelector('[data-action="tour-load-sample"]').click();
  await new Promise(r => setTimeout(r, 150));
  assert(doc.querySelector('#app').textContent.includes('Routing Lab Write-up'), 'Sample loaded via backend and displayed in schedule');

  // Test Theme Studio persisted to backend
  doc.querySelector('[data-action="open-theme-studio"]').click();
  doc.querySelector('[data-action="set-palette"][data-val="ocean"]').click();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(docEl.getAttribute('data-palette'), 'ocean', 'Ocean theme applied live');
  doc.querySelector('[data-action="close-modal"]').click();

  // Test Focus Study Timer
  const focusBtn = doc.querySelector('[data-action="start-focus"]');
  assert(focusBtn, 'Focus button present');
  focusBtn.click();
  assert(doc.querySelector('#focus-clock'), 'Focus timer opens');
  doc.querySelector('[data-action="focus-complete"]').click();
  await new Promise(r => setTimeout(r, 100));

  // Verify backend SQLite has the completed item and ocean palette
  const stRes = await inProcessFetch('/api/state');
  const st = await stRes.json();
  assert.equal(st.palette, 'ocean');
  assert(st.items.some(i => i.type === 'study' && i.st === 'done'), 'Completed focus session saved in SQLite');

  console.log('FULL-STACK FRONTEND + BACKEND INTEGRATION PASSED!');
} finally {
  server.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TEST_DB + suffix); } catch {}
  }
}
