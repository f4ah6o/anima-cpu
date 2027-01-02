// One picture as large as the window: flick through, zoom, read how it was made, reuse it.
import { h, effect, computed, signal, icon, t, clamp, when, bytes, stored, calm, untracked, duration, panel, onClose, lang } from './core.js';
import { changedAt, favourite, discard, view, albums, toast } from './store.js';
import { iconButton, button } from './controls.js';
import { get, reuse, again, upscale, canUpscale, vary, pictureMenu, albumMenu, download, copyText, detailsOf, purge } from './actions.js';
import { usePicture } from './pickers.js';
import { openCompare } from './compare.js';
import { query, place, clearFilters } from './search.js';
import { tags } from './tags.js';

export const viewing = signal(null);
const info = signal(stored('info') ?? true);
effect(() => stored('info', info.v));
let list = [];
let el = null;
let playing = 0;

const loaded = new Map();                  // decoded pictures around the current one
function fetchPicture(uid) {
  if (!loaded.has(uid)) {
    const img = new Image();
    img.src = `/img/${uid}`;
    img.alt = '';
    img.draggable = false;
    img.ready = img.decode().then(() => { img.done = true; }, () => { img.done = true; });
    loaded.set(uid, img);
    if (loaded.size > 9) loaded.delete(loaded.keys().next().value);
  } else { const img = loaded.get(uid); loaded.delete(uid); loaded.set(uid, img); }
  return loaded.get(uid);
}

export function openViewer(from, uid, source) {
  list = from;
  const show = () => { if (!el) build(); viewing.v = uid; };
  if (!source || !document.startViewTransition || calm.matches || el) { show(); return; }
  source.style.viewTransitionName = 'picture';
  document.startViewTransition(async () => {
    source.style.viewTransitionName = '';
    show();
    await new Promise((r) => { setTimeout(r); });
    const pic = el.querySelector('.v-pic');
    if (pic) { pic.style.viewTransitionName = 'picture'; setTimeout(() => { pic.style.viewTransitionName = ''; }, 400); }
  }).ready.catch(() => {});
}
export function closeViewer() { el?.close(); }
addEventListener('popstate', () => closeViewer());        // the back button of a phone
const index = () => list.findIndex((p) => p.uid === viewing.peek());
export function step(by) {
  const i = index();
  const next = list[clamp(i + by, 0, list.length - 1)];
  if (next && next.uid !== viewing.peek()) viewing.v = next.uid;
  return next;
}

const build = panel(() => {
  const end = onClose();
  const picture = computed(() => { changedAt.v; return get(viewing.v) || null; });
  const pane = h('div.v-pane');
  const zoomText = signal('');
  let z = { k: 1, x: 0, y: 0 };
  let fit = 1;
  let box = null;
  let size = { w: 1, h: 1 };

  const area = () => pane.getBoundingClientRect();
  function apply(smooth) {
    if (!box) return;
    const a = area();
    const w = size.w * z.k;
    const hgt = size.h * z.k;
    z.x = w <= a.width ? 0 : clamp(z.x, (a.width - w) / 2, (w - a.width) / 2);
    z.y = hgt <= a.height ? 0 : clamp(z.y, (a.height - hgt) / 2, (hgt - a.height) / 2);
    box.style.transition = smooth && !calm.matches ? 'transform .18s ease-out' : 'none';
    box.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.k / fit})`;
    pane.classList.toggle('zoomed', z.k > fit * 1.01);
    zoomText.v = Math.abs(z.k - fit) < 0.001 ? '' : `${Math.round(z.k * devicePixelRatio * 100)}%`;
  }
  function resetZoom() {
    const a = area();
    fit = Math.min(a.width / size.w, a.height / size.h, 2.5);
    z = { k: fit, x: 0, y: 0 };
    if (box) Object.assign(box.style, { width: `${size.w * fit}px`, height: `${size.h * fit}px`, transform: 'none' });
    apply();
  }
  function zoomAt(k, cx, cy, smooth) {
    const a = area();
    const px = cx - a.left - a.width / 2;
    const py = cy - a.top - a.height / 2;
    const next = clamp(k, fit, Math.max(8, fit * 2));
    z = { k: next, x: px - (px - z.x) * next / z.k, y: py - (py - z.y) * next / z.k };
    apply(smooth);
  }
  const full = () => 1 / devicePixelRatio;
  const toggleZoom = (cx, cy) => (z.k > fit * 1.01 ? (z = { k: fit, x: 0, y: 0 }, apply(true)) : zoomAt(Math.max(full(), fit * 2), cx, cy, true));

  pane.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(z.k * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0018)), e.clientX, e.clientY); }, { passive: false });
  const fingers = new Map();
  let drag = null;
  let pinch = null;
  pane.addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('button')) return;
    pane.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, e);
    drag = { x: e.clientX, y: e.clientY, zx: z.x, zy: z.y, moved: false, at: performance.now() };
    if (fingers.size === 2) { const [a, b] = [...fingers.values()]; pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), k: z.k }; }
  });
  pane.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, e);
    if (pinch && fingers.size === 2) {
      const [a, b] = [...fingers.values()];
      zoomAt(pinch.k * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      drag.moved = true;
      return;
    }
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 5) drag.moved = true;
    if (drag.moved && z.k > fit * 1.01) { z.x = drag.zx + dx; z.y = drag.zy + dy; apply(); }
  });
  const up = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (pinch) { pinch = null; return; }
    if (z.k <= fit * 1.01 && drag.moved && e.pointerType === 'touch') {
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
      else if (dy > 90) closeViewer();
    } else if (!drag.moved && performance.now() - drag.at < 400) {
      if (e.target === pane && e.pointerType !== 'touch') closeViewer(); else toggleZoom(e.clientX, e.clientY);
    }
  };
  pane.addEventListener('pointerup', up);
  pane.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); pinch = null; });

  el = h('dialog.viewer', { 'aria-label': t('絵を見る'), tabIndex: -1, autofocus: true },
    h('div.v-main', pane,
      h('div.v-top',
        h('span.v-count', () => { viewing.v; changedAt.v; return `${index() + 1} / ${list.length.toLocaleString()}`; }), h('span.v-zoom', () => zoomText.v), h('span.fill'),
        () => (picture.v?.trashed ? [button('undo', t('元に戻す'), () => pictureMenu(el.querySelector('.v-more'), picture.peek())), null] : [
          iconButton('heart', t('お気に入り (F)'), () => favourite([viewing.peek()], !picture.peek().fav), { class: () => (picture.v?.fav ? 'ib fav on' : 'ib fav') }),
          iconButton('compare', t('ひとつ前の絵と比べる (C)'), compare),
          iconButton('down', t('保存 (S)'), () => download([viewing.peek()])),
          iconButton('trash', t('ゴミ箱へ (Del)'), bin)]),
        iconButton('more', t('そのほか'), (e) => pictureMenu(e.currentTarget, picture.peek(), { after: () => { if (view.peek() === 'draw') closeViewer(); } }), { class: 'ib v-more' }),
        iconButton('info', t('情報 (I)'), () => { info.v = !info.peek(); }, { 'aria-pressed': () => (info.v ? 'true' : 'false') }),
        iconButton('x', t('閉じる (Esc)'), closeViewer)),
      h('button.v-side.prev', { type: 'button', 'aria-label': t('前の絵'), onclick: () => step(-1) }, icon('left', 26)),
      h('button.v-side.next', { type: 'button', 'aria-label': t('次の絵'), onclick: () => step(1) }, icon('right', 26)),
      film()),
    () => (info.v ? untracked(() => sidebar(picture)) : null));
  el.addEventListener('close', () => { removeEventListener('keydown', keys, true); el.remove(); el = null; if (history.state?.viewer) history.back(); clearInterval(playing); playing = 0; end(); viewing.v = null; loaded.clear(); });
  addEventListener('keydown', keys, true);   // on the window: the focus may be anywhere after a transition
  document.body.append(el);
  el.showModal();
  el.focus();
  history.pushState({ viewer: true }, '');
  new ResizeObserver(resetZoom).observe(pane);

  effect(() => {
    const uid = viewing.v;
    const p = untracked(() => get(uid));
    if (!p) return;
    size = { w: p.w, h: p.h };
    const img = fetchPicture(uid);
    const next = h('div.v-pic', { style: { background: `#${p.color || '222'}` } }, img.done ? null : h('img', { src: `/thumb/${uid}`, alt: '', draggable: false }), img);
    img.classList.toggle('in', !!img.done);
    if (!img.done) img.ready.then(() => img.classList.add('in'));
    pane.replaceChildren(next);
    box = next;
    resetZoom();
    const i = index();
    for (const d of [1, -1, 2]) if (list[i + d]) fetchPicture(list[i + d].uid);
    fetchPicture(uid);
  });
  effect(() => { changedAt.v; const p = get(viewing.v); if (viewing.v && (!p || (p.trashed && !list.every((x) => x.trashed)))) untracked(gone); });

  function gone() {
    const i = index();
    list = list.filter((p) => p.uid !== viewing.peek());
    if (!list.length) closeViewer(); else viewing.v = list[Math.min(i, list.length - 1)].uid;
  }
  function bin() { const p = picture.peek(); if (!p) return; if (p.trashed) purge([p.uid]); else discard([p.uid]); }
  let last = null;
  effect(() => { const now = viewing.v; return () => { last = now; }; });
  function compare() {
    const other = get(last) || list[index() + 1] || list[index() - 1];
    if (other && other.uid !== viewing.peek()) openCompare(other, picture.peek()); else toast(t('比べる相手がありません'));
  }
  function keys(e) {
    if (e.target.closest?.('input, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    if ([...document.querySelectorAll('dialog[open]')].at(-1) !== el || document.querySelector('.pop:popover-open')) return; // something is open above
    const k = e.key.toLowerCase();
    const p = picture.peek();
    const act = { arrowright: () => step(1), arrowleft: () => step(-1), home: () => step(-1e9), end: () => step(1e9), f: () => favourite([p.uid], !p.fav), i: () => { info.v = !info.peek(); }, c: compare, s: () => download([p.uid]),
      delete: bin, backspace: bin, r: () => { reuse(p); closeViewer(); }, g: () => again(p), z: () => { const a = area(); toggleZoom(a.left + a.width / 2, a.top + a.height / 2); }, ' ': play }[k];
    if (act) { e.preventDefault(); e.stopPropagation(); act(); }
  }
  function play() {
    if (playing) { clearInterval(playing); playing = 0; toast(t('スライドショーを止めました'), { ms: 1200 }); return; }
    toast(t('スライドショー(スペースで停止)'), { ms: 1800 });
    playing = setInterval(() => { if (index() >= list.length - 1) { clearInterval(playing); playing = 0; } else step(1); }, 3500);
  }
});

// the neighbours, along the bottom
function film() {
  const W = 52;
  const inner = h('div.film-in');
  const box = h('div.film', { onclick: (e) => { const b = e.target.closest('[data-uid]'); if (b) viewing.v = b.dataset.uid; } }, inner);
  const cells = new Map();
  const paint = () => {
    const a = Math.max(0, Math.floor(box.scrollLeft / W) - 6);
    const b = Math.min(list.length, Math.ceil((box.scrollLeft + box.clientWidth) / W) + 6);
    const keep = new Set();
    for (let i = a; i < b; i++) {
      const p = list[i];
      keep.add(p.uid);
      let c = cells.get(p.uid);
      if (!c) { cells.set(p.uid, c = h('button', { type: 'button', tabIndex: -1, 'data-uid': p.uid, style: { background: `#${p.color || '333'}` } }, h('img', { src: `/thumb/${p.uid}`, alt: '', decoding: 'async', draggable: false }))); inner.append(c); }
      c.style.transform = `translateX(${i * W}px)`;
      c.classList.toggle('on', p.uid === viewing.peek());
    }
    for (const [uid, c] of cells) if (!keep.has(uid)) { c.remove(); cells.delete(uid); }
  };
  box.addEventListener('scroll', () => requestAnimationFrame(paint), { passive: true });
  box.addEventListener('wheel', (e) => { e.preventDefault(); box.scrollLeft += e.deltaY + e.deltaX; }, { passive: false });
  effect(() => {
    viewing.v; changedAt.v;
    inner.style.width = `${list.length * W}px`;
    requestAnimationFrame(() => { const i = index(); const x = i * W - box.clientWidth / 2 + W / 2; if (Math.abs(x - box.scrollLeft) > 2) box.scrollLeft = x; paint(); });
  });
  return box;
}

// every tag leads to the other pictures that have it, and says what it means
function tagsOf(prompt) {
  return prompt.split(/([,\n]+)/).map((part) => {
    const w = part.trim();
    if (!w || /^[,\n]+$/.test(part) || w.length > 60) return part;
    const plain = w.replace(/^\(+|(:[\d.]+)?\)+$/g, '').toLowerCase();
    const name = lang === 'ja' ? tags.byTag.get(plain)?.ja[0] : '';
    return [part.match(/^\s*/)[0], h('button', { type: 'button', title: name ? `${name} ・ ${t('このタグの絵を探す')}` : t('このタグの絵を探す'), onclick: () => { clearFilters(); place.v = 'all'; query.v = `"${plain}"`; view.v = 'browse'; closeViewer(); } }, w)];
  });
}

function sidebar(picture) {
  const more = signal(null);
  effect(() => { const uid = viewing.v; more.v = null; if (uid) detailsOf(uid).then((d) => { if (viewing.peek() === uid) more.v = d; }).catch(() => {}); });
  const line = (name, value, copy) => (value === null || value === undefined || value === '' ? null : h('div.fact', h('dt', name), h('dd', copy ? h('button', { type: 'button', title: t('コピー'), onclick: () => copyText(String(copy)) }, value) : value)));
  return h('aside.v-info', { 'aria-label': t('情報') }, () => {
    const p = picture.v;
    if (!p) return null;
    const d = more.v;
    const m = d?.params || {};
    return [
      p.trashed ? null : h('div.v-do',
        button('sliders', t('この設定で描く'), () => { reuse(p); closeViewer(); }, { class: 'btn primary', title: 'R' }),
        h('div.v-grid',
          button('dice', t('もう1枚'), () => again(p), { title: t('同じ設定・別のシードで描く (G)') }), button('wand', t('少し変える'), () => vary(p), { title: t('この絵を少し変えて描く') }),
          canUpscale(p) ? button('upscale', t('高精細化'), () => upscale(p), { title: t('1.5倍の大きさで細部を描き込む') }) : null,
          button('person', t('この子を描く'), () => { usePicture(p, 'ref'); closeViewer(); }, { title: t('この子を別の場面で描く') }), button('pencil', t('一部を直す'), () => { usePicture(p, 'init'); closeViewer(); }, { title: t('下絵にする・一部を直す') }),
          button('folder', t('アルバム'), (e) => albumMenu(e.currentTarget, [p.uid])))),
      h('section', h('div.sec', h('h3', t('プロンプト')), iconButton('copy', t('コピー'), () => copyText(p.prompt), { class: 'ib tiny' })), p.prompt ? h('p.v-prompt', tagsOf(p.prompt)) : h('p.none', t('(記録なし)')),
        m.prefix ? h('p.fine', `+ ${m.prefix}`) : null, d?.negative && p.cfg > 1 ? h('p.fine', `${t('ネガティブ')}: ${d.negative}`) : null),
      p.loras.length ? h('section', h('h3', 'LoRA'), p.loras.map(([n, w]) => line(n, w))) : null,
      h('section', h('h3', t('設定')), h('dl', line(t('大きさ'), `${p.w} × ${p.h}`), line(t('シード'), p.seed, p.seed), line(t('ステップ'), !m.fast && m.hires_steps > 1 ? `${p.steps} + ${m.hires_steps}` : p.steps), m.fast ? line(t('描き方'), t('高速')) : null, p.cfg > 1 ? line('CFG', p.cfg) : null,
        line(t('サンプラー'), [p.sampler, p.scheduler].filter(Boolean).join(' / ')), line(t('モデル'), p.model), p.seconds ? line(t('かかった時間'), duration(p.seconds)) : null, m.ref_strength !== undefined ? line(t('参照の強さ'), m.ref_strength) : null, m.init_strength !== undefined && m.init ? line(t('描き直す強さ'), m.init_strength) : null)),
      h('section', h('h3', t('ファイル')), h('dl', line(t('日時'), when(p.created)), line(t('容量'), bytes(p.bytes)), d ? line(t('名前'), d.file, d.file) : null, d ? line(t('場所'), d.folder) : null, p.albums.length ? line(t('アルバム'), albums.v.filter((a) => p.albums.includes(a.id)).map((a) => a.name).join('、')) : null)),
    ];
  });
}
