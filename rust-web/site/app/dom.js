/*
 * 画面のファイル（v2/js）をそのまま動かすための、小さな DOM。
 * v2 が使う機能だけを持つ。並べる・描く・文字を打つのは Rust の仕事で、ここは木と出来事（イベント）だけを受け持つ。
 * 変わった所は印を付けておき、Rust から頼まれたときに、変わった分だけまとめて渡す（毎秒の秒読みで全部を渡し直さないため）。
 * __native は Rust が用意する窓口（src/js/port.rs）。
 */
(() => {
  'use strict';
  const N = globalThis.__native;
  const G = globalThis;
  delete G.__native;

  // ---------- 変わった所の控え ----------
  let nextId = 1;
  const dirty = new Set();
  const gone = new Set();
  const byNum = new Map();
  let focusDirty = false;

  const mark = (n) => { dirty.add(n); };
  const inDoc = (n) => { for (; n; n = n.parentNode) if (n === doc) return true; return false; };

  function pack(n, out) {
    dirty.delete(n);
    n._sent = true;
    if (n.nodeType === 3) { out.push({ i: n._id, x: n._data }); return; }
    const o = { i: n._id, t: n._tag, a: n._attrs, c: [] };
    if (n._tag === 'input' || n._tag === 'textarea') { o.v = n.value; o.k = !!n._checked; }
    for (const k of n.childNodes) {
      o.c.push(k._id);
      if (!k._sent || dirty.has(k)) pack(k, out);
    }
    out.push(o);
  }
  function forget(n) {
    if (!n._sent) return;
    n._sent = false;
    gone.add(n._id);
    if (n.childNodes) n.childNodes.forEach(forget);
  }
  function flush() {
    if (!dirty.size && !focusDirty && !gone.size) return;
    const out = [];
    for (const n of Array.from(dirty)) {
      if (!dirty.has(n)) continue;
      if (inDoc(n)) pack(n, out);
      else dirty.delete(n);
    }
    /* 付け直された要素は、消えたことにしない */
    const g = [];
    gone.forEach((id) => { const n = byNum.get(id) && byNum.get(id).deref(); if (!n || !n._sent) g.push(id); });
    gone.clear();
    focusDirty = false;
    N.commit(JSON.stringify({ n: out, g, f: active && active !== doc.body ? active._id : 0, root: doc.documentElement._id }));
  }

  // ---------- 出来事 ----------
  class Event {
    constructor(type, o) {
      this.type = type; o = o || {};
      this.bubbles = !!o.bubbles; this.cancelable = !!o.cancelable; this.defaultPrevented = false;
      this.target = this.currentTarget = null; this._stop = this._stopNow = false;
      this.isTrusted = false; this.timeStamp = N.now();
      if ('detail' in o) this.detail = o.detail;
    }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
    stopPropagation() { this._stop = true; }
    stopImmediatePropagation() { this._stop = this._stopNow = true; }
    composedPath() { return this._path || []; }
  }
  const MOVE_EV = new Set(['pointermove', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave']);
  let moveWatch = 0;

  class EventTarget {
    addEventListener(type, fn, o) {
      if (!fn) return;
      const capture = typeof o === 'boolean' ? o : !!(o && o.capture);
      const m = this._on || (this._on = new Map());
      let l = m.get(type);
      if (!l) m.set(type, l = []);
      if (l.some((x) => x.fn === fn && x.capture === capture)) return;
      l.push({ fn, capture, once: !!(o && o.once) });
      if (MOVE_EV.has(type) && ++moveWatch === 1) N.watch(true);
      if (o && o.signal) o.signal.addEventListener('abort', () => this.removeEventListener(type, fn, capture));
    }
    removeEventListener(type, fn, o) {
      const capture = typeof o === 'boolean' ? o : !!(o && o.capture);
      const l = this._on && this._on.get(type);
      if (!l) return;
      const i = l.findIndex((x) => x.fn === fn && x.capture === capture);
      if (i >= 0) {
        l.splice(i, 1);
        if (MOVE_EV.has(type) && --moveWatch === 0) N.watch(false);
      }
    }
    dispatchEvent(e) {
      e.target = this; e._stop = e._stopNow = false;
      const path = [];
      for (let n = this; n; n = n.parentNode) path.push(n);
      if (path[path.length - 1] === doc) path.push(G);
      e._path = path;
      for (let i = path.length - 1; i > 0 && !e._stop; i--) fire(path[i], e, true);
      if (!e._stop) { fire(this, e, true); if (!e._stopNow) fire(this, e, false); }
      if (e.bubbles) for (let i = 1; i < path.length && !e._stop; i++) fire(path[i], e, false);
      e.currentTarget = null;
      return !e.defaultPrevented;
    }
  }
  function fire(t, e, capture) {
    const l = t._on && t._on.get(e.type);
    e.currentTarget = t;
    if (l) for (const x of l.slice()) {
      if (x.capture !== capture || !l.includes(x)) continue;
      if (x.once) t.removeEventListener(e.type, x.fn, x.capture);
      try { typeof x.fn === 'function' ? x.fn.call(t, e) : x.fn.handleEvent(e); } catch (err) { report(err); }
      if (e._stopNow) return;
    }
    if (!capture && typeof t['on' + e.type] === 'function') try { t['on' + e.type](e); } catch (err) { report(err); }
  }
  const report = (err) => N.log('error', String(err && err.message || err) + '\n' + (err && err.stack || ''));
  const ev = (type, o, more) => Object.assign(new Event(type, o), more);

  // ---------- 木 ----------
  class Node extends EventTarget {
    constructor(type) { super(); this.nodeType = type; this.parentNode = null; this._id = nextId++; this._sent = false; byNum.set(this._id, new WeakRef(this)); }
    get parentElement() { const p = this.parentNode; return p && p.nodeType === 1 ? p : null; }
    get isConnected() { return inDoc(this); }
    get ownerDocument() { return doc; }
    get nextSibling() { return sib(this, 1); }
    get previousSibling() { return sib(this, -1); }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
    before(...l) { place(this.parentNode, l, this); }
    after(...l) { place(this.parentNode, l, this.nextSibling); }
    replaceWith(...l) { const p = this.parentNode, next = this.nextSibling; if (!p) return; this.remove(); place(p, l, next); }
  }
  const sib = (n, d) => { const p = n.parentNode; return p ? p.childNodes[p.childNodes.indexOf(n) + d] || null : null; };
  const toNode = (x) => (x instanceof Node ? x : new Text(String(x)));
  function place(p, list, ref) { list.forEach((x) => p.insertBefore(toNode(x), ref)); }

  class Text extends Node {
    constructor(s) { super(3); this._data = s; }
    get data() { return this._data; }
    set data(v) { v = String(v); if (v !== this._data) { this._data = v; mark(this); } }
    get textContent() { return this._data; }
    set textContent(v) { this.data = v; }
    get nodeValue() { return this._data; }
    set nodeValue(v) { this.data = v; }
    get nodeName() { return '#text'; }
    get length() { return this._data.length; }
    cloneNode() { return new Text(this._data); }
  }

  class Parent extends Node {
    constructor(type) { super(type); this.childNodes = []; }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get childElementCount() { return this.children.length; }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get firstElementChild() { return this.childNodes.find((n) => n.nodeType === 1) || null; }
    get lastElementChild() { return this.children.pop() || null; }
    hasChildNodes() { return this.childNodes.length > 0; }
    appendChild(n) { return this.insertBefore(n, null); }
    append(...l) { place(this, l, null); }
    prepend(...l) { place(this, l, this.firstChild); }
    insertBefore(n, ref) {
      if (n.nodeType === 11) { n.childNodes.slice().forEach((k) => this.insertBefore(k, ref)); return n; }
      if (n === ref) return n;
      if (n.parentNode) n.parentNode.removeChild(n);
      const at = ref ? this.childNodes.indexOf(ref) : -1;
      if (at < 0) this.childNodes.push(n); else this.childNodes.splice(at, 0, n);
      n.parentNode = this;
      mark(this);
      return n;
    }
    removeChild(n) {
      const i = this.childNodes.indexOf(n);
      if (i < 0) throw new Error('この要素の子ではない');
      if (active && active !== doc.body && n.contains(active)) { active = doc.body; focusDirty = true; }
      this.childNodes.splice(i, 1);
      n.parentNode = null;
      if (captured && n.contains(captured)) captured = null;
      forget(n);
      mark(this);
      return n;
    }
    replaceChildren(...l) { this.childNodes.slice().forEach((n) => this.removeChild(n)); place(this, l, null); }
    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) {
      v = String(v == null ? '' : v);
      /* 秒読みは毎秒ここを通る。文字だけの要素は、木を触らずに文字だけを替える */
      if (this.childNodes.length === 1 && this.childNodes[0].nodeType === 3 && v) { this.childNodes[0].data = v; return; }
      this.replaceChildren();
      if (v) this.appendChild(new Text(v));
    }
    querySelector(s) { return find(this, s, true)[0] || null; }
    querySelectorAll(s) { return find(this, s, false); }
    getElementsByTagName(s) { return find(this, s, false); }
    getElementsByClassName(s) { return find(this, '.' + s, false); }
  }
  class DocumentFragment extends Parent { constructor() { super(11); } get nodeName() { return '#document-fragment'; } }

  // ---------- 要素 ----------
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const kebab = (s) => (s.startsWith('--') ? s : s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));

  function styleOf(el) {
    const read = () => {
      const m = new Map();
      (el._attrs.style || '').replace(/((?:[^;(]|\([^)]*\))+)(;|$)/g, (_, d) => {
        const i = d.indexOf(':');
        if (i > 0) m.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
        return '';
      });
      return m;
    };
    const write = (m) => el.setAttribute('style', Array.from(m, ([k, v]) => k + ':' + v).join(';'));
    const api = {
      setProperty(k, v, pri) { const m = read(); if (v == null || v === '') m.delete(k); else m.set(k, String(v) + (pri ? ' !important' : '')); write(m); },
      removeProperty(k) { const m = read(), v = m.get(k) || ''; if (m.delete(k)) write(m); return v; },
      getPropertyValue(k) { return (read().get(k) || '').replace(/\s*!important$/, ''); }
    };
    return new Proxy(api, {
      get(t, k) { if (typeof k !== 'string') return undefined; if (k in t) return t[k]; if (k === 'cssText') return el._attrs.style || ''; return t.getPropertyValue(kebab(k)); },
      set(t, k, v) { if (k === 'cssText') el.setAttribute('style', v); else t.setProperty(kebab(k), v); return true; }
    });
  }
  function dataOf(el) {
    const key = (k) => 'data-' + kebab(k);
    return new Proxy({}, {
      get: (_, k) => (typeof k === 'string' && key(k) in el._attrs ? el._attrs[key(k)] : undefined),
      set: (_, k, v) => { el.setAttribute(key(k), v); return true; },
      has: (_, k) => key(k) in el._attrs,
      deleteProperty: (_, k) => { el.removeAttribute(key(k)); return true; },
      ownKeys: () => Object.keys(el._attrs).filter((k) => k.startsWith('data-')).map((k) => camel(k.slice(5))),
      getOwnPropertyDescriptor: (_, k) => (key(k) in el._attrs ? { value: el._attrs[key(k)], enumerable: true, configurable: true } : undefined)
    });
  }
  class ClassList {
    constructor(el) { this._el = el; }
    _l() { return this._el.className.split(/\s+/).filter(Boolean); }
    _w(l) { const s = l.join(' '); if (s !== this._el.className) this._el.className = s; }
    contains(c) { return this._l().includes(c); }
    add(...cs) { const l = this._l(); cs.forEach((c) => { if (!l.includes(c)) l.push(c); }); this._w(l); }
    remove(...cs) { this._w(this._l().filter((c) => !cs.includes(c))); }
    toggle(c, on) { const has = this.contains(c), to = on === undefined ? !has : !!on; if (to !== has) this[to ? 'add' : 'remove'](c); return to; }
    replace(a, b) { if (!this.contains(a)) return false; this.remove(a); this.add(b); return true; }
    get length() { return this._l().length; }
    [Symbol.iterator]() { return this._l()[Symbol.iterator](); }
    toString() { return this._el.className; }
  }

  const FOCUSABLE = /^(button|input|select|textarea|summary)$/;
  const box = (el) => { flush(); return N.box(el._id); };

  class Element extends Parent {
    constructor(tag) { super(1); this._tag = tag; this._attrs = {}; }
    get tagName() { return this._tag.toUpperCase(); }
    get nodeName() { return this.tagName; }
    get localName() { return this._tag; }
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; }
    hasAttribute(k) { return k in this._attrs; }
    getAttributeNames() { return Object.keys(this._attrs); }
    setAttribute(k, v) {
      v = String(v);
      if (this._attrs[k] === v) return;
      this._attrs[k] = v;
      if (k === 'value' && this._value === undefined && this._tag === 'input') mark(this);
      mark(this);
    }
    setAttributeNS(_, k, v) { this.setAttribute(k, v); }
    removeAttribute(k) { if (k in this._attrs) { delete this._attrs[k]; mark(this); } }
    toggleAttribute(k, on) { const to = on === undefined ? !this.hasAttribute(k) : on; if (to) this.setAttribute(k, ''); else this.removeAttribute(k); return to; }
    get className() { return this._attrs.class || ''; }
    set className(v) { this.setAttribute('class', v); }
    get classList() { return this._cl || (this._cl = new ClassList(this)); }
    get dataset() { return this._ds || (this._ds = dataOf(this)); }
    get style() { return this._st || (this._st = styleOf(this)); }
    set style(v) { this.setAttribute('style', v); }
    get innerHTML() { return this.childNodes.map(htmlOf).join(''); }
    set innerHTML(s) { this.childNodes.slice().forEach((n) => this.removeChild(n)); parse(String(s), this); }
    get outerHTML() { return htmlOf(this); }
    set outerHTML(s) { const f = new DocumentFragment(); parse(String(s), f); this.replaceWith(...f.childNodes.slice()); }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    insertAdjacentElement(w, n) {
      if (w === 'beforebegin') this.before(n); else if (w === 'afterbegin') this.prepend(n);
      else if (w === 'beforeend') this.append(n); else this.after(n);
      return n;
    }
    insertAdjacentHTML(w, s) {
      const f = new DocumentFragment(); parse(String(s), f);
      const l = f.childNodes.slice();
      if (w === 'beforebegin') this.before(...l); else if (w === 'afterbegin') this.prepend(...l);
      else if (w === 'beforeend') this.append(...l); else this.after(...l);
    }
    get nextElementSibling() { let n = this.nextSibling; while (n && n.nodeType !== 1) n = n.nextSibling; return n; }
    get previousElementSibling() { let n = this.previousSibling; while (n && n.nodeType !== 1) n = n.previousSibling; return n; }
    matches(s) { return compile(s).some((c) => hit(this, c, c.length - 1, null)); }
    closest(s) { const c = compile(s); for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (c.some((x) => hit(n, x, x.length - 1, null))) return n; return null; }
    cloneNode(deep) {
      const n = make(this._tag); Object.assign(n._attrs, this._attrs);
      if (this._value !== undefined) n._value = this._value;
      if (deep) this.childNodes.forEach((k) => n.appendChild(k.cloneNode(true)));
      return n;
    }
    // 大きさと位置は Rust に並べてもらって聞く
    getBoundingClientRect() { const b = box(this); return { left: b[0], top: b[1], width: b[2], height: b[3], right: b[0] + b[2], bottom: b[1] + b[3], x: b[0], y: b[1] }; }
    get offsetLeft() { return Math.round(box(this)[4]); }
    get offsetTop() { return Math.round(box(this)[5]); }
    get offsetWidth() { return Math.round(box(this)[6]); }
    get offsetHeight() { return Math.round(box(this)[7]); }
    get clientWidth() { return Math.round(box(this)[8]); }
    get clientHeight() { return Math.round(box(this)[9]); }
    get scrollWidth() { return Math.round(box(this)[10]); }
    get scrollHeight() { return Math.round(box(this)[11]); }
    get scrollLeft() { return box(this)[12]; }
    get scrollTop() { return box(this)[13]; }
    set scrollLeft(v) { flush(); N.scroll(this._id, +v || 0, -1, false); }
    set scrollTop(v) { flush(); N.scroll(this._id, -1, +v || 0, false); }
    scrollTo(a, b) { const o = typeof a === 'object' ? a : { left: a, top: b }; flush(); N.scroll(this._id, o.left == null ? -1 : o.left, o.top == null ? -1 : o.top, o.behavior === 'smooth'); }
    scrollIntoView(o) { flush(); N.reveal(this._id, !!(o && o.behavior === 'smooth')); }
    setPointerCapture() { captured = this; }
    releasePointerCapture() { if (captured === this) captured = null; }
    hasPointerCapture() { return captured === this; }
    get _off() { return 'disabled' in this._attrs || !!this.closest('[inert]'); }
    _canFocus() { return this.isConnected && !this._off && (FOCUSABLE.test(this._tag) || 'tabindex' in this._attrs || (this._tag === 'a' && 'href' in this._attrs)); }
    focus() { if (this._canFocus()) setFocus(this); }
    blur() { if (active === this) setFocus(null); }
    click() { press(this, {}); }
    /* 画面のコードは animate があるかで「動かせる画面か」を見分ける。無いと、一覧や小窓が閉じる動きを待たずに消える。
       動きそのものは CSS が受け持ち、ここで動かすのは折りたたみの高さだけなので、px の2つの値の間だけを扱う */
    animate([a, b], o) {
      const from = N.now(), at = curve(o.easing), keys = Object.keys(a), was = keys.map((k) => this.style[k] || '');
      const put = (k) => keys.forEach((p) => { const x = parseFloat(a[p]), y = parseFloat(b[p]); this.style[p] = (x + (y - x) * k) + 'px'; });
      const end = (tell) => { over = true; keys.forEach((p, i) => { this.style[p] = was[i]; }); if (tell) tell(); };
      let over = false;
      const step = () => {
        if (over) return;
        const t = (N.now() - from) / o.duration;
        if (t >= 1 || !this.isConnected) { end(me.onfinish); return; }
        put(at(Math.max(0, t)));
        G.requestAnimationFrame(step);
      };
      const me = { onfinish: null, oncancel: null, cancel() { if (!over) end(me.oncancel); } };
      put(0);
      G.requestAnimationFrame(step);
      return me;
    }
  }
  /* cubic-bezier(x1,y1,x2,y2) の、時間 t での進み具合 */
  function curve(s) {
    const p = (/^cubic-bezier\((.+)\)$/.exec(s || '') || [])[1];
    if (!p) return (t) => t;
    const [x1, y1, x2, y2] = p.split(',').map(Number);
    const on = (a, b, u) => 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u;
    return (t) => {
      let lo = 0, hi = 1;
      for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (on(x1, x2, m) < t) lo = m; else hi = m; }
      return on(y1, y2, (lo + hi) / 2);
    };
  }
  const reflect = (names) => names.forEach(([prop, attr]) => Object.defineProperty(Element.prototype, prop, {
    get() { return this._attrs[attr || prop] || ''; }, set(v) { this.setAttribute(attr || prop, v); }, configurable: true
  }));
  reflect([['id'], ['title'], ['href'], ['target'], ['rel'], ['placeholder'], ['name'], ['alt'], ['htmlFor', 'for'], ['autocomplete'], ['inputMode', 'inputmode'], ['download'], ['src'], ['label']]);
  ['disabled', 'hidden', 'inert', 'readOnly', 'multiple'].forEach((p) => Object.defineProperty(Element.prototype, p, {
    get() { return p.toLowerCase() in this._attrs; }, set(v) { this.toggleAttribute(p.toLowerCase(), !!v); }, configurable: true
  }));
  Object.defineProperty(Element.prototype, 'tabIndex', {
    get() { return 'tabindex' in this._attrs ? +this._attrs.tabindex : FOCUSABLE.test(this._tag) ? 0 : -1; }, set(v) { this.setAttribute('tabindex', v); }, configurable: true
  });

  class Input extends Element {
    constructor(tag) { super(tag); this._sel = [0, 0]; }
    get type() { return this._tag === 'textarea' ? 'textarea' : (this._attrs.type || 'text'); }
    set type(v) { this.setAttribute('type', v); }
    get value() { return this._value !== undefined ? this._value : (this.type === 'checkbox' ? this._attrs.value || 'on' : this._attrs.value || (this._tag === 'textarea' ? this.textContent : '')); }
    set value(v) { v = String(v == null ? '' : v); if (this.type === 'file') { this._files = []; return; } if (v === this.value && this._value !== undefined) return; this._value = v; this._sel = [v.length, v.length]; mark(this); }
    get defaultValue() { return this._attrs.value || ''; }
    get checked() { return this._checked === undefined ? 'checked' in this._attrs : this._checked; }
    set checked(v) { this._checked = !!v; mark(this); }
    get defaultChecked() { return 'checked' in this._attrs; }
    get selectionStart() { return this._sel[0]; }
    get selectionEnd() { return this._sel[1]; }
    setSelectionRange(a, b) { this._sel = [a, b]; flush(); N.select(this._id, a, b); }
    select() { this.setSelectionRange(0, this.value.length); }
    get labels() { return this.id ? doc.querySelectorAll('label[for="' + this.id + '"]').concat(this.closest('label') || []) : [].concat(this.closest('label') || []); }
    get form() { return this.closest('form'); }
    get files() { return this._files || []; }
  }
  class Select extends Element {
    get options() { return this.querySelectorAll('option'); }
    get selectedIndex() {
      const o = this.options;
      if (this._pick && o.includes(this._pick)) return o.indexOf(this._pick);
      const i = o.findIndex((x) => 'selected' in x._attrs);
      return i >= 0 ? i : o.length ? 0 : -1;
    }
    set selectedIndex(i) { this._pick = this.options[i] || null; mark(this); }
    get selectedOptions() { const o = this.options[this.selectedIndex]; return o ? [o] : []; }
    get value() { const o = this.selectedOptions[0]; return o ? o.value : ''; }
    set value(v) { const i = this.options.findIndex((o) => o.value === String(v)); this.selectedIndex = i; }
    get type() { return 'select-one'; }
    get labels() { return Input.prototype.__lookupGetter__('labels').call(this); }
  }
  class Option extends Element {
    get text() { return this.textContent.trim(); }
    get value() { return 'value' in this._attrs ? this._attrs.value : this.text; }
    set value(v) { this.setAttribute('value', v); }
    get defaultSelected() { return 'selected' in this._attrs; }
    get selected() { const s = this.closest('select'); return !!s && s.selectedOptions[0] === this; }
    set selected(v) { const s = this.closest('select'); if (s && v) s.selectedIndex = s.options.indexOf(this); }
    get label() { return this._attrs.label || this.text; }
  }
  class Button extends Element {
    get type() { return this._attrs.type || 'submit'; }
    set type(v) { this.setAttribute('type', v); }
    get value() { return this._attrs.value || ''; }
    set value(v) { this.setAttribute('value', v); }
    get form() { return this.closest('form'); }
  }
  class Details extends Element {
    get open() { return 'open' in this._attrs; }
    set open(v) { this.toggleAttribute('open', !!v); }
    setAttribute(k, v) { const was = this.open; super.setAttribute(k, v); if (k === 'open' && !was) this._told(); }
    removeAttribute(k) { const was = this.open; super.removeAttribute(k); if (k === 'open' && was) this._told(); }
    _told() { if (this._tell) return; this._tell = true; G.setTimeout(() => { this._tell = false; this.dispatchEvent(new Event('toggle')); }, 0); }
  }
  class Form extends Element {
    submit() { this.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }
    requestSubmit() { this.submit(); }
    /* 順番でも名前でも引ける */
    get elements() { const l = this.querySelectorAll('input,select,textarea,button'); l.forEach((e) => { const n = e.getAttribute('name') || e.id; if (n && !(n in l)) l[n] = e; }); return l; }
  }
  /* 画像。読んで広げるのは Rust の仕事で、ここは「読めた・読めなかった」を知らせるだけ */
  const pics = new Map();
  class Img extends Element {
    setAttribute(k, v) { super.setAttribute(k, v); if (k === 'src') this._load(); }
    get complete() { const p = pics.get(this.src); return !this.src || !!(p && p.done); }
    get naturalWidth() { const p = pics.get(this.src); return p ? p.w : 0; }
    get naturalHeight() { const p = pics.get(this.src); return p ? p.h : 0; }
    _load() {
      const u = this.src;
      if (!u) return;
      let p = pics.get(u);
      if (!p) {
        pics.set(u, p = { w: 0, h: 0, done: false, wait: [] });
        /* 外部サービスが OFF の間（cspNoExt の印がある間）は、端末の中の画像だけを読む */
        if (/^data:image\//i.test(u) || (/^https?:\/\//i.test(u) && !doc.getElementById('cspNoExt'))) N.picture(u);
        else { p.done = true; G.setTimeout(() => pics.delete(u), 0); }
      }
      if (p.done) G.setTimeout(() => this._tell(u, p), 0); else p.wait.push(this);
    }
    /* 待っている間に別の画像へ替わっていたら、何も知らせない */
    _tell(u, p) { if (this.src === u) this.dispatchEvent(new Event(p.w ? 'load' : 'error')); }
  }
  /* 選んだ画像を縮めるときだけ使う。描くのは1枚だけで、縮めるのは取り出すときに Rust がする */
  class Canvas extends Element {
    getContext() { return { drawImage: (img, x, y, w, h) => { this._draw = [img.src, [x, y, w, h]]; } }; }
    toDataURL() { const u = this._draw && N.thumb(this._draw[0], this.width, this.height, this._draw[1]); if (!u) throw new Error('画像を変換できませんでした。'); return u; }
  }
  const KIND = { canvas: Canvas, img: Img, input: Input, textarea: Input, select: Select, option: Option, button: Button, details: Details, form: Form };
  const make = (tag) => new (KIND[tag] || Element)(tag);

  // ---------- HTML を読む・書く ----------
  const VOID = new Set(['br', 'img', 'input', 'hr', 'meta', 'link', 'path', 'circle', 'rect', 'line', 'polyline']);
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' };
  const unesc = (s) => (s.indexOf('&') < 0 ? s : s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, k) => (k[0] === '#' ? String.fromCodePoint(/^#x/i.test(k) ? parseInt(k.slice(2), 16) : +k.slice(1)) : ENT[k] || m)));
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TOKEN = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|[^<]+|</g;
  const ATTR = /([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  function parse(s, root) {
    let at = root;
    TOKEN.lastIndex = 0;
    const all = s.matchAll(TOKEN);
    for (const m of all) {
      if (m[1]) {
        const t = m[1].toLowerCase();
        for (let n = at; n && n !== root; n = n.parentNode) if (n._tag === t) { at = n.parentNode; break; }
      } else if (m[2]) {
        const el = make(m[2].toLowerCase());
        if (m[3]) for (const a of m[3].matchAll(ATTR)) el._attrs[a[1]] = unesc(a[2] !== undefined ? a[2] : a[3] !== undefined ? a[3] : a[4] || '');
        at.childNodes.push(el); el.parentNode = at;
        if (el._tag === 'img') el._load();
        if (!m[4] && !VOID.has(el._tag)) at = el;
      } else if (!m[0].startsWith('<!--')) {
        const t = new Text(unesc(m[0]));
        at.childNodes.push(t); t.parentNode = at;
      }
    }
    mark(root);
  }
  function htmlOf(n) {
    if (n.nodeType === 3) return esc(n._data);
    const a = Object.entries(n._attrs).map(([k, v]) => ' ' + k + '="' + esc(v) + '"').join('');
    return '<' + n._tag + a + '>' + (VOID.has(n._tag) ? '' : n.childNodes.map(htmlOf).join('') + '</' + n._tag + '>');
  }

  // ---------- 選び方（セレクタ） ----------
  const cache = new Map();
  function splitTop(s, ch) {
    const out = []; let d = 0, q = '', from = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c;
      else if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') d--;
      else if (c === ch && !d) { out.push(s.slice(from, i)); from = i + 1; }
    }
    out.push(s.slice(from));
    return out;
  }
  function compile(s) {
    let c = cache.get(s);
    if (!c) cache.set(s, c = splitTop(s, ',').map((x) => chain(x.trim())));
    return c;
  }
  /* 1本の選び方を [{ by: つなぎ, tests: [...] }] にする */
  function chain(s) {
    const out = [];
    let by = ' ', i = 0;
    while (i < s.length) {
      const m = /^\s*([>+~])\s*|^\s+/.exec(s.slice(i));
      if (m) { by = m[1] || ' '; i += m[0].length; continue; }
      const tests = [];
      while (i < s.length && !/[\s>+~]/.test(s[i])) {
        const r = s.slice(i);
        let k;
        if ((k = /^([a-zA-Z][\w-]*|\*)/.exec(r))) { const t = k[1].toLowerCase(); if (t !== '*') tests.push((e) => e._tag === t); }
        else if ((k = /^#([\w-]+)/.exec(r))) { const v = k[1]; tests.push((e) => e._attrs.id === v); }
        else if ((k = /^\.([\w-]+)/.exec(r))) { const v = k[1]; tests.push((e) => !!e._attrs.class && (' ' + e._attrs.class + ' ').indexOf(' ' + v + ' ') >= 0); }
        else if ((k = /^\[\s*([\w:-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*)?\]/.exec(r))) {
          const a = k[1], o = k[2], v = k[3] !== undefined ? k[3] : k[4] !== undefined ? k[4] : k[5];
          tests.push((e) => {
            if (!(a in e._attrs)) return false;
            if (!o) return true;
            const x = e._attrs[a];
            return o === '=' ? x === v : o === '^=' ? x.startsWith(v) : o === '$=' ? x.endsWith(v) : o === '*=' ? x.includes(v) : x.split(/\s+/).includes(v);
          });
        } else if ((k = /^:(not|is|where|has)\(/.exec(r))) {
          let d = 1, j = k[0].length;
          for (; j < r.length && d; j++) { if (r[j] === '(') d++; else if (r[j] === ')') d--; }
          const inner = r.slice(k[0].length, j - 1), kind = k[1];
          if (kind === 'has') tests.push((e) => find(e, /^\s*[>+~]/.test(inner) ? ':scope ' + inner : inner, true).length > 0);
          else { const c = compile(inner); tests.push((e) => c.some((x) => hit(e, x, x.length - 1, null)) === (kind !== 'not')); }
          k = [r.slice(0, j)];
        } else if ((k = /^:([\w-]+)/.exec(r))) {
          const p = k[1];
          tests.push(p === 'scope' ? (e, root) => e === (root || doc.documentElement)
            : p === 'checked' ? (e) => (e._tag === 'option' ? e.selected : !!e.checked)
            : p === 'disabled' ? (e) => 'disabled' in e._attrs
            : p === 'first-child' ? (e) => !e.previousElementSibling
            : p === 'last-child' ? (e) => !e.nextElementSibling
            : p === 'empty' ? (e) => !e.childNodes.length
            : p === 'focus' || p === 'focus-visible' ? (e) => e === active
            : (() => { throw new Error('知らない選び方：' + s); }));
        } else throw new Error('読めない選び方：' + s);
        i += k[0].length;
      }
      out.push({ by, tests });
      by = ' ';
    }
    return out;
  }
  function hit(e, c, i, root) {
    const t = c[i].tests;
    for (let k = 0; k < t.length; k++) if (!t[k](e, root)) return false;
    if (!i) return true;
    const by = c[i].by;
    if (by === '>') { const p = e.parentNode; return !!p && p.nodeType === 1 && hit(p, c, i - 1, root); }
    if (by === '+') { const p = e.previousElementSibling; return !!p && hit(p, c, i - 1, root); }
    if (by === '~') { for (let p = e.previousElementSibling; p; p = p.previousElementSibling) if (hit(p, c, i - 1, root)) return true; return false; }
    for (let p = e.parentNode; p && p.nodeType === 1; p = p.parentNode) if (hit(p, c, i - 1, root)) return true;
    return false;
  }
  function find(root, s, one) {
    const c = compile(s), out = [];
    const walk = (n) => {
      for (const k of n.childNodes) {
        if (k.nodeType !== 1) continue;
        if (c.some((x) => hit(k, x, x.length - 1, root))) { out.push(k); if (one) return true; }
        if (walk(k)) return true;
      }
      return false;
    };
    walk(root);
    return out;
  }

  // ---------- 文書 ----------
  class Document extends Parent {
    constructor() { super(9); this.readyState = 'complete'; this.hidden = false; this.cookie = ''; this.title = ''; }
    get nodeName() { return '#document'; }
    get visibilityState() { return this.hidden ? 'hidden' : 'visible'; }
    get documentElement() { return this.childNodes[0]; }
    get head() { return this.documentElement.childNodes[0]; }
    get body() { return this.documentElement.childNodes[1]; }
    get activeElement() { return active || this.body; }
    get scrollingElement() { return this.documentElement; }
    get defaultView() { return G; }
    getElementById(id) {
      const walk = (n) => { for (const k of n.childNodes) if (k.nodeType === 1) { if (k._attrs.id === id) return k; const r = walk(k); if (r) return r; } return null; };
      return walk(this);
    }
    createElement(t) { return make(String(t).toLowerCase()); }
    createElementNS(_, t) { return make(String(t)); }
    createTextNode(s) { return new Text(String(s)); }
    createDocumentFragment() { return new DocumentFragment(); }
    elementFromPoint(x, y) { flush(); return node(N.hit(x, y)); }
    execCommand() { return false; }
    hasFocus() { return true; }
  }
  let active = null;
  let captured = null;
  const doc = new Document();
  doc.appendChild(make('html'));
  doc.documentElement.append(make('head'), make('body'));
  active = doc.body;
  const node = (id) => { const w = byNum.get(id); return (w && w.deref()) || null; };

  function setFocus(el) {
    const to = el || doc.body, from = active;
    if (to === from) return;
    active = to; focusDirty = true;
    if (from && from !== doc.body && from.isConnected) {
      if (from._told !== undefined && from instanceof Input && from._was !== from.value) from.dispatchEvent(new Event('change', { bubbles: true }));
      from.dispatchEvent(ev('blur', {}, { relatedTarget: el }));
      from.dispatchEvent(ev('focusout', { bubbles: true }, { relatedTarget: el }));
    }
    if (active !== to || !el) return;
    if (el instanceof Input) { el._was = el.value; el._told = true; }
    el.dispatchEvent(ev('focus', {}, { relatedTarget: from }));
    el.dispatchEvent(ev('focusin', { bubbles: true }, { relatedTarget: from }));
  }

  /* 押したときの既定の動き。止められなければ、切り替え・開閉・リンク・送信をする */
  function press(el, more) {
    if (el._off) return;
    const box = el instanceof Input && (el.type === 'checkbox' || el.type === 'radio') ? el : null;
    const was = box && box.checked;
    if (box) box.checked = !was;
    const e = ev('click', { bubbles: true, cancelable: true }, Object.assign({ button: 0, detail: 0, clientX: 0, clientY: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }, more));
    el.dispatchEvent(e);
    if (e.defaultPrevented) { if (box) box.checked = was; return; }
    if (box) {
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const a = el.closest('a[href],button,summary,label,input');
    if (!a || a._off) return;
    if (a._tag === 'a') { if (blobs.has(a.href)) save(a.download, blobs.get(a.href)); else if (/^(https?|mailto):/i.test(a.href)) N.open(a.href); }
    else if (a._tag === 'input' && a.type === 'file') { const id = job++; jobs.set(id, (f) => { if (!f || !a.isConnected) return; a._files = [f]; a.dispatchEvent(new Event('change', { bubbles: true })); }); N.pick(id, /json/.test(a.accept || a.getAttribute('accept'))); }
    else if (a._tag === 'summary') { const d = a.parentNode; if (d && d._tag === 'details') d.open = !d.open; }
    else if (a._tag === 'label') { const t = a.htmlFor ? doc.getElementById(a.htmlFor) : a.querySelector('input,select,textarea'); if (t && t !== el) { t.focus(); press(t, {}); } }
    else if (a._tag === 'button' && a.type === 'submit' && a.form) a.form.requestSubmit();
  }

  // ---------- ファイル ----------
  /* 書き出しは文字だけ、読み込みは選んだ1つだけを扱う */
  class Blob {
    constructor(parts, o) { this._b = (parts || []).length === 1 && parts[0] instanceof Uint8Array ? parts[0] : N.encode((parts || []).map(String).join('').toWellFormed()); this.size = this._b.length; this.type = (o && o.type) || ''; }
    text() { return Promise.resolve(N.decode(this._b).replace(/^\uFEFF/, '')); }
  }
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml', json: 'application/json' };
  class File extends Blob { constructor(name, size, b) { super([b], { type: MIME[name.split('.').pop().toLowerCase()] || '' }); this.name = name; this.size = size; } }
  class FileReader { readAsDataURL(f) { Promise.resolve().then(() => { this.result = 'data:' + (f.type || 'application/octet-stream') + ';base64,' + N.base64(f._b); if (this.onload) this.onload(); }); } }
  const blobs = new Map();
  let said = '';
  /* 画面のコードは、頼んだらすぐ「書き出しました」と出す。ここでは場所を選ぶ窓が先に開くので、書き終わるまでお知らせを隠しておく */
  function save(name, blob) {
    doc.documentElement.classList.add('saving');
    after(() => { const t = doc.getElementById('toast'); said = t ? t.textContent : ''; }, 0);
    N.save(name || 'shukatsu', N.decode(blob._b));
  }

  // ---------- 時間 ----------
  let tid = 1;
  const timers = new Map();
  let frames = [];
  const after = (fn, ms, every, args) => { const id = tid++; timers.set(id, { fn, at: N.now() + Math.max(0, +ms || 0), every: every ? Math.max(4, +ms || 0) : 0, args }); return id; };

  // ---------- 窓 ----------
  const store = { getItem: (k) => { const v = N.get(String(k)); return v === undefined ? null : v; }, setItem: (k, v) => N.set(String(k), String(v)), removeItem: (k) => N.del(String(k)), clear() { N.keys().forEach((k) => N.del(k)); }, key: (i) => N.keys()[i] || null, get length() { return N.keys().length; } };
  const past = [{ state: null }];
  const media = [];
  const askMedia = (q) => { const s = N.size(); let ok = true; q.replace(/\((min|max)-width:\s*([\d.]+)px\)/g, (_, k, v) => { ok = ok && (k === 'min' ? s[0] >= +v : s[0] <= +v); return ''; }); return ok && /width/.test(q); };
  const u8 = (b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
  const bytes = (n) => Uint8Array.from(N.random(n));
  const hex = (b) => b.toString(16).padStart(2, '0');

  class AbortSignal extends EventTarget { constructor() { super(); this.aborted = false; this.reason = undefined; } throwIfAborted() { if (this.aborted) throw this.reason; } }
  class AbortController { constructor() { this.signal = new AbortSignal(); } abort(r) { const s = this.signal; if (s.aborted) return; s.aborted = true; s.reason = r || Object.assign(new Error('中止しました。'), { name: 'AbortError' }); s.dispatchEvent(new Event('abort')); } }
  /* 片割れだけの字は UTF-8 にできない。ブラウザと同じく「�」に替える */
  class TextEncoder { encode(s) { return N.encode(String(s === undefined ? '' : s).toWellFormed()); } }
  class TextDecoder { decode(b) { return N.decode(u8(b)); } }
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  // ---------- 暗号（Web Crypto の、画面のコードが使う分だけ） ----------
  /* 裏の係に頼んだ仕事。番号で返事と結び付ける */
  let job = 1;
  const jobs = new Map();
  /* 鍵の中身は外から見えない所に置く。取り出す口（exportKey）は用意しない */
  const secret = new WeakMap();
  const oops = (name, msg) => Object.assign(new Error(msg), { name });
  class CryptoKey { constructor(alg, uses, raw) { this.type = 'secret'; this.algorithm = alg; this.extractable = false; this.usages = uses; Object.freeze(this); secret.set(this, raw); } }
  const algName = (a) => String((a && a.name) || a).toUpperCase();
  const rawOf = (key, name, use) => {
    const r = secret.get(key);
    if (!r || key.algorithm.name !== name || !key.usages.includes(use)) throw oops('InvalidAccessError', 'この鍵では使えません。');
    return r;
  };
  const sha256 = (h) => { if (algName(h) !== 'SHA-256') throw oops('NotSupportedError', 'SHA-256 だけが使えます。'); };
  const gcm = (a) => { if (algName(a) !== 'AES-GCM' || (a.tagLength !== undefined && a.tagLength !== 128)) throw oops('NotSupportedError', 'AES-256-GCM だけが使えます。'); return [u8(a.iv), a.additionalData ? u8(a.additionalData) : new Uint8Array(0)]; };
  const done = (b) => { if (!b) throw oops('OperationError', '暗号の計算ができませんでした。'); return b.buffer; };
  async function bitsOf(a, key, n, use) {
    const name = algName(a);
    if (n % 8) throw oops('OperationError', '長さが違います。');
    sha256(a.hash);
    const raw = rawOf(key, name, use);
    if (name === 'HKDF') return done(N.hkdf(raw, u8(a.salt), u8(a.info), n / 8));
    return done(await new Promise((ok) => { const id = job++; jobs.set(id, ok); N.pbkdf2(id, raw, u8(a.salt), a.iterations, n / 8); }));
  }
  const subtle = {
    async digest(h, d) { sha256(h); return done(N.digest(u8(d))); },
    async importKey(form, d, a, extractable, uses) {
      const name = algName(a);
      if (form !== 'raw' || extractable || !['HKDF', 'PBKDF2', 'AES-GCM'].includes(name)) throw oops('NotSupportedError', 'この形の鍵は使えません。');
      const raw = u8(d).slice();
      if (name === 'AES-GCM' && raw.length !== 32) throw oops('DataError', '鍵の長さが違います。');
      return new CryptoKey({ name }, uses.slice(), raw);
    },
    deriveBits: (a, key, n) => bitsOf(a, key, n, 'deriveBits'),
    async deriveKey(a, key, to, extractable, uses) {
      if (algName(to) !== 'AES-GCM' || to.length !== 256 || extractable) throw oops('NotSupportedError', 'この形の鍵は作れません。');
      return new CryptoKey({ name: 'AES-GCM', length: 256 }, uses.slice(), new Uint8Array(await bitsOf(a, key, 256, 'deriveKey')));
    },
    async encrypt(a, key, d) { const [iv, aad] = gcm(a); return done(N.seal(rawOf(key, 'AES-GCM', 'encrypt'), iv, aad, u8(d))); },
    async decrypt(a, key, d) { const [iv, aad] = gcm(a); return done(N.unseal(rawOf(key, 'AES-GCM', 'decrypt'), iv, aad, u8(d))); }
  };

  // ---------- 通信 ----------
  const page = /^((https?:)\/\/(([^/:]+)(?::\d+)?))(\/[^?#]*)/.exec(N.site);
  /* 使っているのは文字を送って文字を受け取る形だけ。送ってよい相手かは Rust（src/net/site.rs）が決める */
  function fetch(url, o) {
    o = o || {};
    return new Promise((ok, no) => {
      const signal = o.signal, method = String(o.method || 'GET').toUpperCase();
      if (signal && signal.aborted) return no(signal.reason);
      /* 外部サービスが OFF の間は、ロゴ探しの相手につながない */
      if (doc.getElementById('cspNoExt') && /^https:\/\/([a-z]+\.)?(wikidata|wikipedia)\.org\//i.test(url)) return no(new TypeError('外部サービスは OFF です。'));
      const id = job++;
      const stop = () => { jobs.delete(id); N.stop(id); no(signal.reason); };
      jobs.set(id, (status, body) => {
        if (signal) signal.removeEventListener('abort', stop);
        if (!status) return no(new TypeError('つながりませんでした。'));
        ok({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(body), json: () => Promise.resolve().then(() => JSON.parse(body)) });
      });
      if (signal) signal.addEventListener('abort', stop, { once: true });
      const head = Object.entries(o.headers || {}).map(([k, v]) => [k, String(v)]);
      /* ブラウザが付けるのと同じ「どのページから来たか」。同期サーバーはこれで、知らないページからのログインを断る */
      N.fetch(id, String(url), method, head.concat([['Origin', page[1]]]), o.body == null ? '' : String(o.body));
    });
  }

  G._on = new Map();
  ['addEventListener', 'removeEventListener', 'dispatchEvent'].forEach((k) => { G[k] = EventTarget.prototype[k]; });
  Object.assign(G, {
    window: G, self: G, document: doc, Event, CustomEvent: Event, EventTarget, Node, Text, Element, HTMLElement: Element, HTMLInputElement: Input, HTMLSelectElement: Select, DocumentFragment, Document,
    AbortController, AbortSignal, TextEncoder, TextDecoder,
    localStorage: store,
    /* 今のアプリの置き場所を名乗る。連携リンクと QR はここから作るので、ほかの端末で開ける */
    location: { href: page[0], origin: page[1], protocol: page[2], host: page[3], hostname: page[4], pathname: page[5], search: '', hash: '', reload: () => N.reload() },
    history: {
      get length() { return past.length; }, get state() { return past[past.length - 1].state; },
      pushState(s) { past.push({ state: s }); }, replaceState(s) { past[past.length - 1] = { state: s }; },
      back() { if (past.length > 1) after(() => { past.pop(); G.dispatchEvent(ev('popstate', {}, { state: past[past.length - 1].state })); }, 0); }
    },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) shukatsu-win', platform: 'Win32', maxTouchPoints: 0, onLine: true, language: 'ja', languages: ['ja'], clipboard: { writeText: (t) => { N.copy(String(t)); return Promise.resolve(); }, readText: async () => { const t = N.paste(); if (t == null) throw oops('NotAllowedError', '読めませんでした。'); return t; } } },
    performance: { now: () => N.now(), mark() {}, measure() {}, getEntriesByType: () => [] },
    Blob, File, FileReader, URL: { createObjectURL(b) { const u = 'blob:' + job++; blobs.set(u, b); return u; }, revokeObjectURL(u) { blobs.delete(u); } },
    CryptoKey, Image: function Image() { return make('img'); }, HTMLImageElement: Img,
    crypto: {
      subtle,
      getRandomValues(a) { const b = bytes(a.byteLength); new Uint8Array(a.buffer, a.byteOffset, a.byteLength).set(b); return a; },
      randomUUID() { const b = bytes(16); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = Array.from(b, hex).join(''); return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-'); }
    },
    setTimeout: (fn, ms, ...a) => after(fn, ms, false, a), setInterval: (fn, ms, ...a) => after(fn, ms, true, a),
    clearTimeout: (id) => { timers.delete(id); }, clearInterval: (id) => { timers.delete(id); },
    requestAnimationFrame: (fn) => { const id = tid++; frames.push({ id, fn }); return id; },
    cancelAnimationFrame: (id) => { frames = frames.filter((f) => f.id !== id); },
    queueMicrotask: (fn) => { Promise.resolve().then(fn); },
    matchMedia: (q) => { const m = new EventTarget(); m.media = q; m.matches = askMedia(q); media.push(m); return m; },
    /* paddingTop は、折りたたみが閉じきったときの高さを出すのに使う。中身の始まる所までの幅を返す */
    getComputedStyle: (el) => ({ getPropertyValue: () => '', display: '', position: '', get paddingTop() { const k = el.firstElementChild; return (k ? k.getBoundingClientRect().top - el.getBoundingClientRect().top : 0) + 'px'; } }),
    scrollTo: (a, b) => { const o = typeof a === 'object' ? a : { left: a, top: b }; flush(); N.scroll(0, -1, o.top || 0, o.behavior === 'smooth'); },
    fetch,
    btoa: (s) => { let o = ''; for (let i = 0; i < s.length; i += 3) { const a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2); o += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)] + (i + 1 < s.length ? B64[((b & 15) << 2) | (c >> 6)] : '=') + (i + 2 < s.length ? B64[c & 63] : '='); } return o; },
    atob: (s) => { let o = '', n = 0, b = 0; for (const c of s) { const k = B64.indexOf(c); if (k < 0) continue; n = (n << 6) | k; b += 6; if (b >= 8) { b -= 8; o += String.fromCharCode((n >> b) & 255); } } return o; },
    console: { log: (...a) => N.log('log', a.join(' ')), info: (...a) => N.log('log', a.join(' ')), debug() {}, warn: (...a) => N.log('warn', a.map(String).join(' ')), error: (...a) => N.log('error', a.map((x) => (x && x.stack ? x + '\n' + x.stack : String(x))).join(' ')) }
  });
  [['innerWidth', () => N.size()[0]], ['innerHeight', () => N.size()[1]], ['devicePixelRatio', () => N.size()[2]], ['scrollY', () => { flush(); return N.box(doc.documentElement._id)[13]; }], ['pageYOffset', () => G.scrollY], ['scrollX', () => 0]]
    .forEach(([k, get]) => Object.defineProperty(G, k, { get, configurable: true }));

  // ---------- Rust から呼ぶ口 ----------
  const chainOf = (n) => { const l = []; for (; n && n !== doc; n = n.parentNode) l.push(n); return l; };
  let over = null;
  const mouse = (a, sy) => ({ clientX: a.x, clientY: a.y, pageX: a.x, pageY: a.y + (sy === undefined ? G.scrollY : sy), button: a.b, buttons: a.bs, pointerType: 'mouse', pointerId: 1, isPrimary: true, ctrlKey: !!a.ctrl, metaKey: false, shiftKey: !!a.shift, altKey: !!a.alt, movementX: a.dx || 0, movementY: a.dy || 0, detail: a.n || 0 });

  G.__page = {
    /* 土台の HTML（v2/index.html の body）を入れる */
    load(s) { parse(s, doc.body); },
    flush,
    touch(type, id, a) {
      const at = node(id) || doc.documentElement, t = { identifier: 1, clientX: a.x, clientY: a.y, target: at }, on = type === 'touchstart' || type === 'touchmove' ? [t] : [];
      const e = ev(type, { bubbles: true, cancelable: true }, { touches: on, targetTouches: on, changedTouches: [t] });
      at.dispatchEvent(e);
      return e.defaultPrevented;
    },
    pointer(type, id, a) {
      const at = captured || node(id) || doc.documentElement;
      const sy = G.scrollY;
      if (type === 'pointermove' && over !== at) {
        const from = chainOf(over && over.isConnected ? over : null), to = chainOf(at);
        if (from[0]) from[0].dispatchEvent(ev('pointerout', { bubbles: true }, mouse(a, sy)));
        from.filter((n) => !to.includes(n)).forEach((n) => n.dispatchEvent(ev('pointerleave', {}, mouse(a, sy))));
        to.filter((n) => !from.includes(n)).reverse().forEach((n) => n.dispatchEvent(ev('pointerenter', {}, mouse(a, sy))));
        over = at;
        at.dispatchEvent(ev('pointerover', { bubbles: true }, mouse(a, sy)));
      }
      const e = ev(type, { bubbles: true, cancelable: true }, mouse(a, sy));
      at.dispatchEvent(e);
      if (type === 'pointerup' || type === 'pointercancel') captured = null;
      // ブラウザと同じで、pointerdown を止めた部品（入力欄の「×」など）を押しても、入力欄からは外れない
      if (type !== 'pointerdown' || e.defaultPrevented) return e.defaultPrevented;
      const m = ev('mousedown', { bubbles: true, cancelable: true }, mouse(a, sy));
      at.dispatchEvent(m);
      if (!m.defaultPrevented) {
        let f = at;
        while (f && f.nodeType === 1 && !f._canFocus()) f = f.parentNode;
        setFocus(f && f.nodeType === 1 && f !== doc.body && f !== doc.documentElement ? f : null);
      }
      return e.defaultPrevented;
    },
    click(id, a) { const n = node(id); if (n) press(n, mouse(a)); },
    key(type, a) {
      const at = active && active.isConnected ? active : doc.body;
      const e = ev(type, { bubbles: true, cancelable: true }, { key: a.key, code: a.code || '', ctrlKey: !!a.ctrl, shiftKey: !!a.shift, altKey: !!a.alt, metaKey: false, repeat: !!a.rep, isComposing: !!a.ime, keyCode: a.ime ? 229 : 0 });
      at.dispatchEvent(e);
      if (e.defaultPrevented || a.ime) return true;
      const text = at instanceof Input && at.type !== 'checkbox';
      if (type === 'keydown' && a.key === 'Tab') { tab(a.shift); return true; }
      if (type === 'keydown' && a.key === 'Enter' && !a.rep) {
        if (text) {
          if (at._was !== at.value) { at._was = at.value; at.dispatchEvent(new Event('change', { bubbles: true })); }
          if (at.form) at.form.requestSubmit();
        } else if (at !== doc.body && /^(button|a|summary)$/.test(at._tag)) press(at, {});
      }
      if (type === 'keyup' && a.key === ' ' && !text && at !== doc.body && (/^(button|summary)$/.test(at._tag) || at instanceof Input)) press(at, {});
      return false;
    },
    input(id, v, from, to) {
      const n = node(id);
      if (!n) return;
      n._sel = [from, to];
      if (n.value === v) return;
      n._value = v; mark(n);
      n.dispatchEvent(ev('input', { bubbles: true }, { data: null, inputType: 'insertText', isComposing: false }));
    },
    scroll(id) { const n = id ? node(id) : null; if (n) n.dispatchEvent(new Event('scroll')); else { doc.dispatchEvent(new Event('scroll', { bubbles: true })); } },
    wheel(id, dx, dy, a) { const n = node(id); const e = ev('wheel', { bubbles: true, cancelable: true }, Object.assign(mouse(a), { deltaX: dx, deltaY: dy, deltaMode: 0 })); if (n) n.dispatchEvent(e); return e.defaultPrevented; },
    ended(id, type, name) { const n = node(id); if (n) n.dispatchEvent(ev(type, { bubbles: true }, type === 'transitionend' ? { propertyName: name } : { animationName: name })); },
    resize() {
      media.forEach((m) => { const on = askMedia(m.media); if (on !== m.matches) { m.matches = on; m.dispatchEvent(ev('change', {}, { matches: on, media: m.media })); } });
      G.dispatchEvent(new Event('resize'));
    },
    visible(on) { if (doc.hidden === !on) return; doc.hidden = !on; doc.dispatchEvent(new Event('visibilitychange', { bubbles: true })); if (on) G.dispatchEvent(new Event('focus')); },
    /* 裏の係に頼んだ仕事の返事 */
    reply(id, b) { const f = jobs.get(id); jobs.delete(id); if (f) f(b); },
    picked(id, name, size, b) { const f = jobs.get(id); jobs.delete(id); if (f) f(name === undefined ? null : new File(name, size, b)); },
    saved(toast, how) {
      doc.documentElement.classList.remove('saving');
      if (how > 0) toast(said, true); else toast(how ? '書き出せませんでした。別の場所を選んでください。' : '書き出しをやめました。');
    },
    answer(id, status, body) { const f = jobs.get(id); jobs.delete(id); if (f) f(status, body); },
    picture(u, w, h) {
      const p = pics.get(u);
      if (!p) return;
      p.w = w; p.h = h; p.done = true;
      const l = p.wait; p.wait = [];
      l.forEach((n) => { if (n.isConnected) mark(n); n._tell(u, p); });
      /* 読めなかったことは覚えない。次に頼まれたら、また読みに行く */
      if (!w) pics.delete(u);
    },
    online(on) { const nav = G.navigator; if (nav.onLine === on) return; nav.onLine = on; G.dispatchEvent(new Event(on ? 'online' : 'offline')); },
    close() { G.dispatchEvent(new Event('pagehide')); },
    frame(t) { const l = frames; frames = []; l.forEach((f) => { try { f.fn(t); } catch (e) { report(e); } }); return frames.length > 0; },
    /* 時間が来たものを動かし、次に起きるまでのミリ秒を返す（無ければ -1） */
    tick() {
      const now = N.now();
      const due = Array.from(timers).filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      for (const [id, t] of due) {
        if (!timers.has(id)) continue;
        if (t.every) t.at = Math.max(now, t.at + t.every); else timers.delete(id);
        try { t.fn(...(t.args || [])); } catch (e) { report(e); }
      }
      if (frames.length) return 0;
      let next = -1;
      timers.forEach((t) => { const d = Math.max(0, t.at - now); if (next < 0 || d < next) next = d; });
      return next;
    },
    next() {
      if (frames.length) return 0;
      const now = N.now();
      let next = -1;
      timers.forEach((t) => { const d = Math.max(0, t.at - now); if (next < 0 || d < next) next = d; });
      return next;
    },
    text: () => doc.body.textContent,
    notify: (key, id, title, body) => N.notify(key, id, title, body)
  };

  function tab(back) {
    flush();
    /* 開いている板の中だけを回る（後ろの一覧へ抜けないように） */
    const roots = doc.querySelectorAll('.dlgwrap,.gmenu,.sheet.is-active');
    const root = roots[roots.length - 1] || doc.body;
    const l = root.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]').filter((n) => n.tabIndex >= 0 && n._canFocus() && N.box(n._id)[2] > 0);
    if (!l.length) return;
    const i = l.indexOf(active);
    const to = l[i < 0 ? (back ? l.length - 1 : 0) : (i + (back ? -1 : 1) + l.length) % l.length];
    setFocus(to);
    N.reveal(to._id, false);
  }
})();
