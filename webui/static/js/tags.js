// The tag dictionary: Japanese words lead to the English tags the model knows.
import { pictures, changedAt } from './store.js';

export const tags = { list: [], groups: [], byTag: new Map() };
let loading = null;
export function loadTags() {
  loading ||= fetch('/tags.txt').then((r) => r.text()).then((text) => {
    let group = null;
    for (const line of text.split('\n')) {
      if (line.startsWith('# ')) tags.groups.push(group = { name: line.slice(2), list: [] });
      else if (line.includes('|')) {
        const [tag, names] = line.split('|');
        const item = { tag, ja: names.split(','), group: group.name };
        group.list.push(item);
        tags.list.push(item);
        tags.byTag.set(tag, item);
      }
    }
  });
  return loading;
}
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
export const japanese = (s) => JAPANESE.test(s);
const katakanaToHiragana = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

// the words in the user's own pictures, so that names the dictionary lacks are offered too
let own = { at: -1, list: [] };
function ownWords() {
  if (own.at === changedAt.peek()) return own.list;
  const n = new Map();
  for (const text of new Set(pictures.all.map((p) => p.prompt))) {
    for (const raw of text.split(/[,\n]/)) {
      const w = raw.trim().replace(/^\(+|(:[\d.]+)?\)+$/g, '').toLowerCase();
      if (w.length > 2 && w.length < 40 && !tags.byTag.has(w) && w.split(' ').length < 5) n.set(w, (n.get(w) || 0) + 1);
    }
  }
  own = { at: changedAt.peek(), list: [...n].sort((a, b) => b[1] - a[1]).slice(0, 2000).map(([tag, count]) => ({ tag, ja: [], count })) };
  return own.list;
}

export function suggest(text, limit = 8) {
  const q = text.trim().toLowerCase().replaceAll('_', ' ');
  if (!q) return [];
  const found = [];
  if (japanese(q)) {
    const k = katakanaToHiragana(q);
    for (const item of tags.list) {
      let best = 0;
      item.ja.forEach((name, i) => {
        const s = katakanaToHiragana(name);
        const points = s === k ? 100 : s.startsWith(k) ? 60 : k.length > 1 && s.includes(k) ? 30 : k.length > 2 && s.length > 1 && k.includes(s) ? 20 : 0;
        best = Math.max(best, points && points - i);
      });
      if (best) found.push([best, item]);
    }
  } else if (q.length > 1) {
    const add = (item, extra) => {
      const s = item.tag;
      const points = s === q ? 100 : s.startsWith(q) ? 60 - s.length / 10 : s.includes(` ${q}`) ? 40 - s.length / 10 : q.length > 2 && s.includes(q) ? 15 : 0;
      if (points) found.push([points + extra, item]);
    };
    for (const item of tags.list) add(item, 0);
    for (const item of ownWords()) add(item, item.count > 2 ? -2 : -8);
  }
  return found.sort((a, b) => b[0] - a[0]).slice(0, limit).map((x) => x[1]);
}

// for searching pictures in Japanese: the tags a word stands for
export function translate(word) {
  if (!japanese(word) || !tags.list.length) return [];
  const k = katakanaToHiragana(word);
  const exact = tags.list.filter((i) => i.ja.some((n) => katakanaToHiragana(n) === k));
  return (exact.length ? exact : tags.list.filter((i) => i.ja.some((n) => katakanaToHiragana(n).includes(k)))).map((i) => i.tag);
}

// --- a scene to start from ---
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const maybe = (a, chance) => (Math.random() < chance ? [pick(a)] : []);
const SCENES = [
  ['cafe', 'indoors', 'window', 'sitting', 'holding, coffee cup'], ['rooftop', 'cityscape', 'wind', 'standing'], ['library', 'indoors', 'reading, open book', 'sitting'],
  ['shrine, torii', 'outdoors', 'standing', 'lantern'], ['beach, ocean', 'outdoors', 'walking', 'looking back'], ['night city, neon lights', 'street', 'standing', 'umbrella'],
  ['flower field', 'outdoors', 'wind', 'petals'], ['train interior', 'window', 'sitting', 'looking away'], ['forest', 'dappled sunlight', 'walking', 'butterfly'],
  ['classroom', 'window', 'sitting', 'chin rest'], ['festival, food stand', 'paper lantern', 'night', 'cotton candy'], ['snow field', 'snowing', 'standing', 'scarf'],
  ['aquarium', 'indoors', 'jellyfish', 'looking up'], ['bookstore', 'indoors', 'standing', 'holding, book'], ['garden', 'hydrangea', 'rain', 'umbrella'],
  ['stage', 'dynamic angle', 'singing', 'microphone'], ['castle', 'fantasy', 'magic circle', 'staff'], ['engawa', 'japanese architecture', 'sitting', 'watermelon']];
const LOOK = {
  color: ['black', 'brown', 'blonde', 'silver', 'white', 'pink', 'blue', 'red', 'light blue', 'orange', 'green', 'purple'], style: ['long hair', 'short hair', 'bob cut', 'ponytail', 'twintails', 'medium hair', 'braid', 'half updo', 'wavy hair', 'side ponytail'],
  eyes: ['blue', 'red', 'green', 'brown', 'yellow', 'purple', 'light blue', 'orange'], face: ['smile', 'gentle smile', 'light smile', 'closed eyes', 'grin', 'blush, smile', 'surprised', 'serious', 'one eye closed, smile'],
  wear: ['school uniform', 'serafuku', 'hoodie', 'cardigan', 'white dress', 'sundress, straw hat', 'kimono', 'yukata', 'coat, scarf', 'sweater, long skirt', 'jacket, jeans', 'blouse, long skirt', 'armor, cape', 'witch hat, robe', 'maid, apron'],
  light: ['sunset', 'golden hour', 'blue sky, cloud', 'starry sky', 'soft lighting', 'backlighting', 'moonlight', 'sunbeam', 'cinematic lighting', 'night', 'cherry blossoms, falling petals'], frame: ['upper body', 'cowboy shot', 'full body', 'portrait', 'wide shot', 'from side', 'from below'] };
export function surprise() {
  const parts = ['1girl, solo', `${pick(LOOK.color)} hair`, pick(LOOK.style), `${pick(LOOK.eyes)} eyes`, pick(LOOK.face), pick(LOOK.wear), ...pick(SCENES), pick(LOOK.light), pick(LOOK.frame), ...maybe(['looking at viewer'], 0.6)];
  return [...new Set(parts.join(', ').split(', '))].join(', ');
}
