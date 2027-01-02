// The middle of the drawing view: the picture being drawn, or the one chosen from the strip beside it.
import { h, effect, computed, signal, t, duration, untracked, panel } from './core.js';
import { queue, progress, live, changedAt, pictures, on, toast, server, favourite, discard, queueAct, formTime, form } from './store.js';
import { button, iconButton, popover } from './controls.js';
import { get, again, upscale, canUpscale, pictureMenu, reuse, download, facts, copyText } from './actions.js';
import { surprise } from './tags.js';
import { start, stopMenu } from './composer.js';
import { openViewer } from './viewer.js';

export const focus = signal(null);        // uid of a finished picture, or null: the one being drawn
let how = 'auto';                         // auto: each picture as it is finished, live: always the drawing, pinned: the user's choice
export function look(uid, way) { how = way; focus.v = uid; }
const arriving = signal(false);           // a picture is finished but not in the list yet: keep showing its last preview
let before = null;                        // {uid, canvas}: that preview, to lie under the picture until it has loaded
export const pin = (uid) => look(uid, uid === live()[0]?.uid ? 'auto' : 'pinned');
const STAGES = { wait: '順番を待っています', load: '準備しています', draw: '描いています', decode: '仕上げています' };

// how far it is and the seconds left, moved on between the reports of the server
let calm = {};                            // what was shown last: the number does not go up again for a little
export function fraction() {
  const p = progress.peek();
  if (!p || !p.time) return [0, null];
  const since = (performance.now() - p.at) / 1000;
  const [begun, part, rest, sure] = p.time;
  const into = begun + since;
  let left = Math.max(part - into, into * 0.1) + rest * (sure + Math.max(into, part)) / (sure + part); // left() in timing.py
  const was = calm.id === p.id ? calm : { left: 0, done: 0 };
  if (left > was.left && left < was.left * 1.15 + 0.5) left = was.left || left;
  const spent = p.elapsed + since;
  calm = { id: p.id, left, done: Math.max(was.done, Math.min(spent / (spent + left), 0.99)) };
  return [calm.done, left];
}
// one slow clock for everything that moves while drawing: four small updates a second, none when idle
const beats = new Set();
let clock = 0;
effect(() => {
  const busy = !!queue.v.current;
  if (busy && !clock) clock = setInterval(() => { if (document.visibilityState === 'visible') for (const f of beats) f(); }, 250);
  if (!busy && clock) { clearInterval(clock); clock = 0; for (const f of beats) f(); }
});
export const beat = (fn) => { beats.add(fn); fn(); return () => beats.delete(fn); };

export function stage() {
  const shown = computed(() => { changedAt.v; return focus.v && pictures.byId.get(focus.v) && !pictures.byId.get(focus.v).trashed ? focus.v : null; });
  const drawing = computed(() => !!queue.v.current);
  const mode = computed(() => (shown.v ? 'picture' : drawing.v || arriving.v ? 'live' : 'empty'));
  return h('main.stage', { id: 'stage' },
    () => (mode.v === 'live' ? untracked(liveFrame) : mode.v === 'picture' ? untracked(() => pictureFrame(shown)) : untracked(empty)),
    () => (mode.v === 'picture' && drawing.v ? h('button.back', { type: 'button', onclick: () => look(null, 'live') }, h('i.pulse'), t('描いている絵を見る')) : null));
}

function frame(w, hgt, ...kids) {
  return h('div.frame', { style: { '--w': w, '--h': hgt } }, kids);
}

// the preview is tiny (an eighth of the picture's size): enlarge it softly, once per step
async function soften(url) {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob);
  const k = bmp.width > 256 ? 1 : 5;
  const c = h('canvas', { width: bmp.width * k, height: bmp.height * k });
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  if (k > 1) g.filter = 'blur(3px)';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

export const sketch = signal(null);       // {job, canvas}: the latest preview, fetched once for everybody who shows it
let wanted = '';
effect(() => {
  const p = progress.v;
  if (!p) { wanted = ''; sketch.v = null; return; }
  if (sketch.peek() && sketch.peek().job !== p.id) sketch.v = null;
  const id = `${p.id}/${p.preview}`;
  if (!p.preview || id === wanted) return;
  wanted = id;
  soften(`/preview/${id}`).then((canvas) => { if (id === wanted) sketch.v = { job: p.id, canvas }; }).catch(() => {});
});
const copy = (from) => { const c = h('canvas', { width: from.width, height: from.height }); c.getContext('2d').drawImage(from, 0, 0); return c; };

function liveFrame() {
  const layer = h('div.layers');
  const bar = h('i');
  const label = h('span');
  const time = h('span.time');
  const job = signal(untracked(() => queue.v.current));
  effect(() => { if (queue.v.current) job.v = queue.v.current; });
  const size = computed(() => (job.v ? `${job.v.w},${job.v.h}` : ''));
  effect(() => {
    const s = sketch.v;
    if (!s) { if (!arriving.peek()) layer.replaceChildren(); return; }
    layer.append(copy(s.canvas));
    while (layer.children.length > 2) layer.firstChild.remove();
  });
  effect(() => {
    const p = progress.v;
    if (!p) return;
    const where = p.passes > 1 && p.stage === 'draw' ? (p.pass > 1 ? t('仕上げ') : t('下描き')) : t(STAGES[p.stage] || STAGES.draw);
    label.textContent = p.total && p.stage !== 'load' ? `${where} ${Math.min(p.step + 1, p.total)}/${p.total}` : where;
  });
  const off = beat(() => { const [f, left] = fraction(); bar.style.transform = `scaleX(${f})`; time.textContent = left ? t('残り約{x}', { x: duration(Math.ceil(left)) }) : ''; });
  effect(() => off);
  return h('div.stage-in',
    () => { const [w, hgt] = size.v.split(',').map(Number); return w ? untracked(() => frame(w, hgt, h('div.sheet'), layer, h('div.bar', bar))) : null; },
    h('div.caption', h('div.words', h('p', () => job.v?.prompt || ''), h('small', label, time)),
      h('div.acts', () => (queue.v.count ? h('button.btn', { type: 'button', onclick: (e) => openQueue(e.currentTarget) }, t('待ち {n}枚', { n: queue.v.count })) : null), button('stop', t('止める'), stopMenu))));
}

function pictureFrame(shown) {
  const box = h('div.slot');
  effect(() => {
    const p = get(shown.v);
    if (!p) return;
    const img = h('img', { alt: p.prompt.slice(0, 120), draggable: true });
    const f = frame(p.w, p.h, h('div.sheet', { style: { background: `#${p.color || '222'}` } }), before?.uid === p.uid ? h('div.under', copy(before.canvas)) : h('img.under', { src: `/thumb/${p.uid}`, alt: '' }), img);
    f.style.setProperty('--glow', `#${p.color || '444'}`);
    f.addEventListener('click', () => openViewer(live(), p.uid, f));
    img.src = `/img/${p.uid}`;
    img.decode().then(() => f.classList.add('ready')).catch(() => f.classList.add('ready'));
    box.replaceChildren(f);
  });
  const p = computed(() => { changedAt.v; return get(shown.v) || { prompt: '', loras: [], albums: [] }; });
  return h('div.stage-in',
    box,
    h('div.caption',
      h('div.words', h('p', { title: () => p.v.prompt, onclick: () => copyText(p.peek().prompt) }, () => p.v.prompt || t('(プロンプトの記録なし)')), h('small', () => [facts(p.v), p.v.seed !== null && p.v.seed !== undefined ? `${t('シード')} ${p.v.seed}` : ''].filter(Boolean).join(' ・ '))),
      h('div.acts',
        iconButton('heart', t('お気に入り (F)'), () => favourite([p.peek().uid], !p.peek().fav), { class: () => (p.v.fav ? 'ib fav on' : 'ib fav') }),
        button('dice', t('もう1枚'), () => again(p.peek()), { title: t('同じ設定・別のシードで描く (G)') }),
        () => (canUpscale(p.v) ? button('upscale', t('高精細化'), () => upscale(p.peek()), { title: t('1.5倍の大きさで細部を描き込む'), class: 'btn wide-only' }) : null),
        iconButton('sliders', t('この設定を読み込む (R)'), () => reuse(p.peek()), { class: 'ib wide-only' }),
        iconButton('down', t('保存 (S)'), () => download([p.peek().uid])),
        iconButton('trash', t('ゴミ箱へ (Del)'), () => remove(p.peek().uid), { class: 'ib wide-only' }),
        iconButton('more', t('そのほか'), (e) => pictureMenu(e.currentTarget, p.peek())))));
}
export function remove(uid) {
  const list = live();
  const i = list.findIndex((x) => x.uid === uid);
  const next = list[i + 1] || list[i - 1];
  if (focus.peek() === uid) look(next ? next.uid : null, 'pinned');
  discard([uid]);
}

const EXAMPLES = [['夕焼けの屋上', '1girl, solo, silver hair, long hair, blue eyes, serafuku, rooftop, sunset, cityscape, wind, floating hair, looking at viewer, light smile, upper body'],
  ['雨上がりの街', '1girl, solo, bob cut, black hair, yellow raincoat, puddle, reflection, street, umbrella, neon lights, night, looking up, wide shot'],
  ['魔女の書斎', '1girl, solo, witch hat, robe, red hair, braid, green eyes, library, candle, open book, black cat, magic circle, cinematic lighting, cowboy shot'],
  ['人のいない風景', 'no humans, scenery, japanese architecture, engawa, garden, hydrangea, rain, wind chime, soft lighting, wide shot']];
function empty() {
  const go = (text) => { form.prompt.v = text; start({ count: 1, repeat: false }); };
  return h('div.stage-in.blank', h('div.hello',
    h('div.die', { 'aria-hidden': 'true' }, Array.from({ length: 16 }, (_, i) => h('i', { style: { '--i': i } }))),
    h('h2', t('最初の 1 枚を描きましょう')),
    h('p', () => (formTime.v ? t('GPU は使いません。このパソコンの CPU だけで、1 枚あたり約{x}です。', { x: duration(formTime.v) }) : t('GPU は使いません。{x} だけで描きます。', { x: server.v.computer.cpu }))),
    h('div.examples', EXAMPLES.map(([name, text]) => h('button', { type: 'button', onclick: () => go(text) }, h('b', t(name)), h('span', text)))),
    button('dice', t('おまかせで描く'), () => go(surprise()), { class: 'btn' })));
}

// --- the strip: what is being drawn, and what was drawn lately ---
export function strip() {
  const bar = h('i');
  const off = beat(() => { bar.style.transform = `scaleX(${fraction()[0]})`; });
  const small = h('canvas');
  effect(() => { const s = sketch.v; if (s) { small.width = s.canvas.width; small.height = s.canvas.height; small.getContext('2d').drawImage(s.canvas, 0, 0); } else small.width = 0; });
  const list = h('div.strip-list');
  const nodes = new Map();
  effect(() => { // only what changed is touched
    changedAt.v;
    const recent = live().slice(0, 80);
    const keep = new Set(recent.map((p) => p.uid));
    for (const [uid, el] of nodes) if (!keep.has(uid)) { el.remove(); nodes.delete(uid); }
    recent.forEach((p, i) => {
      let el = nodes.get(p.uid);
      if (!el) {
        el = h('button.mini', { type: 'button', title: p.prompt, 'data-uid': p.uid, onclick: () => pin(p.uid), ondblclick: () => openViewer(live(), p.uid), oncontextmenu: (e) => { e.preventDefault(); pictureMenu(e.currentTarget, get(p.uid)); } },
          h('img', { src: `/thumb/${p.uid}`, alt: '', loading: 'lazy', decoding: 'async' }));
        nodes.set(p.uid, el);
      }
      el.style.background = `#${p.color || '333'}`;
      el.classList.toggle('fav', !!p.fav);
      if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null);
    });
  });
  effect(() => { const now = focus.v; changedAt.v; for (const [uid, el] of nodes) el.setAttribute('aria-current', uid === now ? 'true' : 'false'); });
  effect(() => off);
  return h('aside.strip', { 'aria-label': t('最近の絵') },
    () => (queue.v.count ? h('button.waiting', { type: 'button', onclick: (e) => openQueue(e.currentTarget), title: t('待ち列を見る') }, h('b', queue.v.count), h('span', queue.v.paused ? t('停止中') : t('待ち'))) : null),
    () => (queue.v.current ? h('button', { type: 'button', class: () => (focus.v ? 'mini doing' : 'mini doing on'), title: t('描いている絵'), onclick: () => look(null, 'live') }, small, h('div.bar', bar)) : null),
    list);
}

export const openQueue = panel((anchor) => {
  const all = h('span.dim');              // until everything is drawn
  const tell = () => {
    const { left, current } = queue.peek();
    const now = current ? fraction()[1] : 0;
    const waiting = left * (progress.peek()?.pace ?? 1); // if this one takes longer than expected, they will, too
    all.textContent = left === null || now === null || !(waiting + now) ? '' : t('残り約{x}', { x: duration(Math.ceil(waiting + now)) });
  };
  effect(() => { queue.v; tell(); });
  effect(() => beat(tell));
  popover(anchor, h('div.queuebox',
    h('div.sec', h('h3', () => t('待ち {n}枚', { n: queue.v.count })), all, h('span.fill'),
      () => button(queue.v.paused ? 'play' : 'pause', queue.v.paused ? t('再開') : t('一時停止'), () => queueAct(queue.v.paused ? 'resume' : 'pause'))),
    h('div.jobs', () => (queue.v.waiting.length ? queue.v.waiting.map((j) => h('div.job', h('span.shape', { style: { 'aspect-ratio': `${j.w}/${j.h}` } }), h('span', j.prompt || t('(プロンプトなし)')),
      iconButton('bolt', t('次に描く'), () => queueAct('first', j.id), { class: 'ib tiny' }), iconButton('x', t('取り消す'), () => queueAct('cancel', j.id), { class: 'ib tiny' }))) : h('p.none', t('待っているものはありません')))),
    h('div.actions', button('trash', t('待ちをすべて取り消す'), () => queueAct('clear')))), { side: 'below', align: 'end', cls: 'queuepop' });
});

// Finished pictures stay in view while the next one is drawn in the strip; whoever wants to watch clicks it there.
document.addEventListener('drawing', (e) => { if (e.detail.idle) look(null, 'auto'); });
on('done', async (d) => {
  if (sketch.peek()?.job === d.id) before = { uid: d.uid, canvas: sketch.peek().canvas };
  arriving.v = true;
  for (let i = 0; i < 100 && !pictures.byId.has(d.uid); i++) await new Promise((r) => { setTimeout(r, 15); });
  if (how === 'auto' || (how === 'live' && !queue.peek().current)) look(d.uid, 'auto');
  arriving.v = false;
});
on('failed', (d) => toast(d.paused ? `${d.message} ${t('(待ち列を止めました)')}` : d.message, { kind: 'bad', ms: 12000 }));
on('cancelled', () => toast(t('中止しました'), { ms: 1800 }));
