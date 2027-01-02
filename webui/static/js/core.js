// The small base everything stands on: signals, elements, texts in multiple languages, formatting.

// --- signals: values that things on the page follow ---
let running = null;                       // the effect that is reading signals now
let owner = null;                         // the effect (or panel) that new effects belong to and end with
const queue = new Set();
let scheduled = false;

function flush() {
  scheduled = false;
  for (const e of queue) { queue.delete(e); if (!e.dead) e.run(); }
}

class Signal {
  constructor(v) { this._v = v; this.subs = new Set(); }
  get v() { if (running) { this.subs.add(running); running.deps.add(this); } return this._v; }
  set v(x) { if (!Object.is(x, this._v)) { this._v = x; this.touch(); } }
  peek() { return this._v; }
  touch() {
    for (const e of this.subs) queue.add(e);
    if (queue.size && !scheduled) { scheduled = true; queueMicrotask(flush); }
  }
}
export const signal = (v) => new Signal(v);

function owned() {
  return { kids: [], stop() { for (const k of this.kids) k.stop(); this.kids = []; } };
}
export function effect(fn) {
  const e = {
    ...owned(), deps: new Set(), dead: false,
    run() {
      e.clear();
      const [o, r] = [owner, running];
      owner = running = e;
      try { e.undo = fn(); } finally { owner = o; running = r; }
    },
    clear() {
      for (const d of e.deps) d.subs.delete(e);
      e.deps.clear();
      for (const k of e.kids) k.stop();
      e.kids = [];
      if (typeof e.undo === 'function') e.undo();
      e.undo = null;
    },
    stop() { e.dead = true; e.clear(); },
  };
  if (owner) owner.kids.push(e);
  e.run();
  return () => e.stop();
}

export function computed(fn) {
  const s = signal();
  effect(() => { s.v = fn(); });
  return s;
}
export function untracked(fn) {
  const r = running;
  running = null;
  try { return fn(); } finally { running = r; }
}
// Something that opens and closes (a dialog, a menu): everything reactive made inside ends when it closes.
export function panel(fn) {
  return (...args) => {
    const [o, r] = [owner, running];
    owner = owned();
    running = null;
    try { return fn(...args); } finally { owner = o; running = r; }
  };
}
export function onClose() { const mine = owner; return () => mine?.stop(); }

// --- elements: h('button.primary', { onclick }, 'text', () => changing.v) ---
export function h(spec, ...rest) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  const props = rest.length && rest[0] && rest[0].constructor === Object ? rest.shift() : null;
  if (props) for (const [k, v] of Object.entries(props)) attr(el, k, v);
  put(el, rest);
  return el;
}

function attr(el, k, v) {
  if (k.length > 2 && k.startsWith('on')) el.addEventListener(k.slice(2), v, k === 'onwheel' ? { passive: false } : undefined);
  else if (k === 'ref') v(el);
  else if (typeof v === 'function') effect(() => set(el, k, v()));
  else set(el, k, v);
}

function set(el, k, v) {
  if (k === 'class') el.className = v || '';
  else if (k === 'style' && v && typeof v === 'object') for (const [a, b] of Object.entries(v)) el.style.setProperty(a, b);
  else if (k === 'on') { for (const [c, yes] of Object.entries(v)) el.classList.toggle(c, !!yes); }
  else if (k in el && k !== 'list' && k !== 'form' && !k.includes('-')) { if (el[k] !== v) el[k] = v ?? ''; }
  else if (v === null || v === undefined || v === false) el.removeAttribute(k);
  else el.setAttribute(k, v === true ? '' : v);
}

export function put(el, kids) {
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    if (typeof kid === 'function') live(el, kid);
    else el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

function live(el, fn) {
  const end = document.createComment('');
  let nodes = [];
  el.append(end);
  effect(() => {
    const got = [fn()].flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false);
    if (nodes.length === 1 && got.length === 1 && nodes[0].nodeType === 3 && !(got[0] instanceof Node) && typeof got[0] !== 'function') {
      nodes[0].data = String(got[0]);
      return;
    }
    const next = got.map((x) => (x instanceof Node ? x : typeof x === 'function' ? h('span.live', x) : document.createTextNode(String(x))));
    for (const n of nodes) if (!next.includes(n)) n.remove();
    if (end.parentNode) end.before(...next);
    nodes = next;
  });
}

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  search: 'M9 3.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11M13 13l3.8 3.8', x: 'M5 5l10 10M15 5L5 15', plus: 'M10 4v12M4 10h12',
  check: 'M4 10.5l4 4 8-9', heart: 'M10 16.5S3.5 12.6 3.5 8A3.5 3.5 0 0 1 10 6.2 3.5 3.5 0 0 1 16.500 8c0 4.600-6.500 8.500-6.500 8.500z',
  trash: 'M4 5.500h12M8 5.500V4h4v1.500M5.500 5.500l.7 10.500h7.600l.7-10.500M8.500 8.500v5M11.500 8.500v5',
  down: 'M10 3.500v9M6.500 9.500L10 13l3.500-3.500M4 16.500h12', copy: 'M7.500 7.500h8v8h-8zM12.500 7.500v-3h-8v8h3',
  dice: 'M4.500 4.500h11v11h-11zM7.500 7.500h.01M12.500 7.500h.01M10 10h.01M7.500 12.500h.01M12.500 12.500h.01',
  lock: 'M5 9h10v7H5zM7 9V6.500a3 3 0 0 1 6 0V9', unlock: 'M5 9h10v7H5zM7 9V6.500a3 3 0 0 1 5.800-1',
  gear: 'M10 7.500a2.500 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5M10 2.800v2M10 15.200v2M2.800 10h2M15.200 10h2M4.900 4.900l1.400 1.400M13.700 13.700l1.400 1.400M4.900 15.100l1.400-1.400M13.700 6.300l1.400-1.400',
  clock: 'M10 3.500a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13M10 6.500V10l2.500 1.500', chevron: 'M7 8l3 3.500L13 8', left: 'M12.500 4.500L7 10l5.500 5.500',
  right: 'M7.500 4.500L13 10l-5.500 5.500', image: 'M3.500 4.500h13v11h-13zM3.500 13l3.500-3.500 3 3 2.500-2.500 4 4M13 7.500h.01',
  person: 'M10 4a3 3 0 1 1 0 6 3 3 0 0 1 0-6M4 16.500c.5-3.300 3-5 6-5s5.500 1.700 6 5', layers: 'M10 3.500l7 3.800-7 3.700-7-3.700zM3 10.500l7 3.700 7-3.700M3 13.700l7 3.700 7-3.700',
  pencil: 'M4 16l.8-3.500L13 4.300l2.700 2.700-8.200 8.200zM11.500 5.800l2.700 2.700', refresh: 'M15.500 8.500A6 6 0 1 0 16 11M16 4.500v4h-4',
  pause: 'M7 5v10M13 5v10', play: 'M6.500 4.500l9 5.500-9 5.500z', stop: 'M6 6h8v8H6z', loop: 'M6.500 13.500C4.500 13.500 3 12 3 10s1.500-3.500 3.500-3.500c3 0 4 7 7 7 2 0 3.500-1.500 3.500-3.500s-1.500-3.500-3.500-3.500c-3 0-4 7-7 7z',
  info: 'M10 3.500a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13M10 9.500V13M10 7h.01', compare: 'M10 3v14M3.500 5h4v10h-4M12.500 5h4v10h-4',
  sliders: 'M4 6h7M15 6h1M4 14h1M9 14h7M13 4.300v3.400M7 12.300v3.400', folder: 'M3 5.500h5l1.500 2H17v8H3z', undo: 'M7 5L3.500 8.500 7 12M4 8.500h7.500a4 4 0 0 1 0 8H8',
  more: 'M5 10h.01M10 10h.01M15 10h.01', star: 'M10 3l2 4.600 5 .5-3.800 3.300 1.200 4.900L10 13.700l-4.400 2.600 1.200-4.900L3 8.100l5-.5z',
  brush: 'M16.500 3.500c-3 1-6.500 4.500-7.500 7l1.500 1.500c2.500-1 6-4.500 7-7.500zM8 11.500c-2 0-3 1.200-3 2.700 0 1-.7 1.600-1.500 1.800 2.500 1 6 .3 6-2.500',
  tag: 'M3.500 3.500h6l7 7-6 6-7-7zM7 7h.01', side: 'M3.500 4.500h13v11h-13zM8 4.500v11', cpu: 'M6 6h8v8H6zM8 3.500V6M12 3.500V6M8 14v2.500M12 14v2.500M3.500 8H6M3.500 12H6M14 8h2.500M14 12h2.500',
  wand: 'M4 16l8-8M13.500 3.500v3M12 5h3M16 9v2M15 10h2M7 4v2M6 5h2', upscale: 'M4 9V4h5M16 11v5h-5M4 4l5 5M16 16l-5-5', table: 'M3.500 4.500h13v11h-13zM3.500 8.200h13M3.500 11.900h13M7.800 4.500v11M12.200 4.500v11',
  full: 'M4 8V4h4M12 4h4v4M16 12v4h-4M8 16H4v-4', sort: 'M6.500 4v12M4 13.500L6.500 16 9 13.500M13.500 16V4M11 6.500L13.500 4 16 6.500', bolt: 'M11 3L5 11.500h4.500L9 17l6-8.500h-4.500z',
};
export function icon(name, size = 18) {
  const svg = document.createElementNS(SVG, 'svg');
  const path = document.createElementNS(SVG, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', width: size, height: size, class: `i i-${name}`, 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  path.setAttribute('d', ICONS[name] || '');
  svg.append(path);
  return svg;
}

// --- texts: the Japanese text is the key; other languages come from en.js / zh.js ---
const LANGUAGES = { en: './en.js', zh: './zh.js' };
const LOCALES = { ja: 'ja-JP', zh: 'zh-CN' };
let words = null;
let patterns = [];
export let lang = 'ja';
export const locale = () => LOCALES[lang];
export async function setLanguage(want) {
  const nav = (navigator.language || 'ja').toLowerCase();
  const picked = want === 'auto' ? (nav.startsWith('ja') ? 'ja' : nav.startsWith('zh') ? 'zh' : 'en') : want;
  lang = picked === 'ja' || picked in LANGUAGES ? picked : 'en';
  if (lang !== 'ja') ({ default: words, patterns } = await import(LANGUAGES[lang]));
  else { words = null; patterns = []; }
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
}
export function t(text, values) {
  let s = text;
  if (words && text) {
    s = words[text] ?? text;
    if (s === text) { const p = patterns.find(([test]) => test.test(text)); if (p) s = text.replace(...p); }
  }
  if (values) for (const [k, v] of Object.entries(values)) s = s.replaceAll(`{${k}}`, v);
  return s;
}

// --- formatting ---
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export function duration(s) {
  if (s === null || s === undefined || !isFinite(s)) return '';
  if (s < 9.95 && !Number.isInteger(s)) return t('{n}秒', { n: s.toFixed(1) });
  if (s < 90) return t('{n}秒', { n: Math.round(s) });
  const m = Math.floor(s / 60);
  if (m < 60) return t('{m}分{s}秒', { m, s: Math.round(s % 60) });
  return t('{h}時間{m}分', { h: Math.floor(m / 60), m: m % 60 });
}
export const bytes = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
export const gib = (kib) => (kib / 1048576 >= 100 ? Math.round(kib / 1048576) : (kib / 1048576).toFixed(1));
export function when(time) {
  return new Date(time * 1000).toLocaleString(locale(), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
const DAY = 86400000;
export const dayKey = (time) => { const d = new Date(time * 1000); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export function dayName(key) {
  const today = dayKey(Date.now() / 1000);
  if (key === today) return t('今日');
  if (Math.round((today - key) / DAY) === 1) return t('昨日');
  const d = new Date(key);
  return d.toLocaleDateString(locale(), { year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
}

// --- small things ---
export function later(fn, ms) {
  let id = 0;
  const run = (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); };
  run.now = (...a) => { clearTimeout(id); fn(...a); };
  return run;
}
export function stored(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(`anima.${key}`));
    localStorage.setItem(`anima.${key}`, JSON.stringify(value));
  } catch { /* private browsing: nothing is remembered */ }
  return null;
}
export const typing = (el = document.activeElement) => !!el && (el.tagName === 'TEXTAREA' || el.isContentEditable
  || (el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(el.type)));
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export const key = (k) => (mac ? k.replace('Ctrl', '⌘').replace('Alt', '⌥').replace('Shift', '⇧') : k);
