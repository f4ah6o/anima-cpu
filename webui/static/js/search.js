// Finding pictures: everything is in memory, so each keystroke is answered at once.
import { signal, computed, stored, effect, dayKey } from './core.js';
import { pictures, changedAt } from './store.js';
import { translate, japanese, loadTags } from './tags.js';

export const query = signal('');
export const place = signal('all');        // all, fav, trash, or an album's number
export const shape = signal(null);         // tall, square, wide
export const made = signal(null);          // ref, init, lora:NAME, model:NAME
export const span = signal(null);          // [from, to) in ms
export const sort = signal(stored('sort') || 'new');
effect(() => stored('sort', sort.v));
export const took = signal(0);             // ms, of the last search
const dictionary = signal(0);
effect(() => { if (japanese(query.v) && !dictionary.peek()) loadTags().then(() => { dictionary.v = 1; }); });

export const shapeOf = (p) => (p.w > p.h * 1.08 ? 'wide' : p.h > p.w * 1.08 ? 'tall' : 'square');
const textOf = (p) => (p.text ??= `${p.prompt}\n${p.loras.map((l) => l[0]).join('\n')}\n${p.model || ''}\n${p.seed ?? ''}`.toLowerCase());

// words, "phrases", -without, and name:value
function parse(text) {
  const tests = [];
  for (const m of text.toLowerCase().matchAll(/(-?)(?:([a-z]+):)?(?:"([^"]*)"?|([^\s,、　"]+))/g)) {
    const [, minus, name, phrase, word] = m;
    const v = phrase ?? word;
    if (!v) continue;
    const number = Number(v.replace(/^[<>]=?/, ''));
    const compare = (x) => (x === null || x === undefined ? false : v.startsWith('>=') ? x >= number : v.startsWith('<=') ? x <= number : v.startsWith('>') ? x > number : v.startsWith('<') ? x < number : x === number);
    let test;
    if (name === 'seed') test = (p) => p.seed === number;
    else if (name === 'steps' || name === 'cfg') test = (p) => compare(p[name]);
    else if (name === 'lora') test = (p) => p.loras.some((l) => l[0].toLowerCase().includes(v));
    else if (name === 'model' || name === 'sampler') test = (p) => (p[name] || '').toLowerCase().includes(v);
    else if (name === 'size') test = (p) => `${p.w}x${p.h}`.includes(v);
    else {
      const whole = name ? `${name}:${v}` : v;
      const any = [whole, ...translate(whole)];
      test = any.length === 1 ? (p) => textOf(p).includes(whole) : (p) => { const s = textOf(p); return any.some((a) => s.includes(a)); };
    }
    tests.push(minus ? (p) => !test(p) : test);
  }
  return tests;
}

const inPlace = (v) => (v === 'trash' ? (p) => p.trashed : v === 'all' ? (p) => !p.trashed : v === 'fav' ? (p) => !p.trashed && p.fav : (p) => !p.trashed && p.albums.includes(v));
const byMade = (v) => (v === 'ref' ? (p) => p.kind === 'ref' : v === 'init' ? (p) => p.kind === 'init' || p.kind === 'edit' : v.startsWith('batch:') ? (p) => p.batch === v.slice(6)
  : v.startsWith('lora:') ? (p) => p.loras.some((l) => l[0] === v.slice(5)) : (p) => p.model === v.slice(6));

function tests(without) {
  const list = [inPlace(place.v), ...parse(query.v)];
  if (shape.v && without !== 'shape') list.push((p) => shapeOf(p) === shape.v);
  if (made.v && without !== 'made') list.push(byMade(made.v));
  if (span.v && without !== 'span') { const [a, b] = span.v; list.push((p) => p.created * 1000 >= a && p.created * 1000 < b); }
  return list;
}
const run = (list, all) => all.filter((p) => { for (const f of list) if (!f(p)) return false; return true; });

export const lookup = (text) => run([inPlace('all'), ...parse(text)], pictures.all);

const mix = (uid) => { let x = 7; for (let i = 0; i < 12; i++) x = (x * 31 + uid.charCodeAt(i) * 17) % 1000003; return x; };
export const found = computed(() => {
  changedAt.v; dictionary.v;
  const t0 = performance.now();
  const list = run(tests(), pictures.all);
  if (sort.v === 'old') list.reverse();
  else if (sort.v === 'mix') list.sort((a, b) => mix(a.uid) - mix(b.uid));
  else if (sort.v === 'big') list.sort((a, b) => b.w * b.h - a.w * a.h || b.created - a.created);
  took.v = performance.now() - t0;
  return list;
});

// how many pictures each choice at the side would show
export const facets = computed(() => {
  changedAt.v; dictionary.v;
  const count = (map, k) => map.set(k, (map.get(k) || 0) + 1);
  const shapes = new Map();
  for (const p of run(tests('shape'), pictures.all)) count(shapes, shapeOf(p));
  const ways = new Map();
  for (const p of run(tests('made'), pictures.all)) {
    if (p.kind === 'ref') count(ways, 'ref');
    if (p.kind === 'init' || p.kind === 'edit') count(ways, 'init');
    for (const [n] of p.loras) count(ways, `lora:${n}`);
    if (p.model) count(ways, `model:${p.model}`);
  }
  return { shapes, ways, bars: bars(run(tests('span'), pictures.all)) };
});
export const totals = computed(() => {
  changedAt.v;
  const out = { all: 0, fav: 0, trash: 0, albums: new Map() };
  for (const p of pictures.all) {
    if (p.trashed) { out.trash++; continue; }
    out.all++;
    if (p.fav) out.fav++;
    for (const a of p.albums) out.albums.set(a, (out.albums.get(a) || 0) + 1);
  }
  return out;
});

// the pictures over time: days, weeks or months, whatever gives a readable number of bars
function bars(list) {
  if (!list.length) return [];
  let min = Infinity; let max = 0;
  for (const p of list) { if (p.created < min) min = p.created; if (p.created > max) max = p.created; }
  const from = dayKey(min); const to = dayKey(max);
  const days = Math.round((to - from) / 86400000) + 1;
  const edges = [];
  const d = new Date(from);
  if (days > 200) d.setDate(1); else if (days > 31) d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  while (d.getTime() <= to) { edges.push(d.getTime()); if (days > 200) d.setMonth(d.getMonth() + 1); else d.setDate(d.getDate() + (days > 31 ? 7 : 1)); }
  edges.push(d.getTime());
  const out = edges.slice(0, -1).map((a, i) => ({ from: a, to: edges[i + 1], n: 0, unit: days > 200 ? 'month' : days > 31 ? 'week' : 'day' }));
  let i = out.length - 1;
  for (const p of [...list].sort((a, b) => b.created - a.created)) { const ms = p.created * 1000; while (i > 0 && ms < out[i].from) i--; out[i].n++; }
  return out;
}
export const filtered = computed(() => !!(query.v.trim() || shape.v || made.v || span.v));
export function clearFilters() { query.v = ''; shape.v = made.v = span.v = null; }
