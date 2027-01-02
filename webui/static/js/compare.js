// Two pictures against each other: a curtain between them, or side by side, zoomed together.
import { h, effect, signal, icon, t, clamp, stored, panel, onClose } from './core.js';
import { iconButton, segmented } from './controls.js';
import { settingsOf } from './actions.js';

const NAMES = { prompt: 'プロンプト', seed: 'シード', steps: 'ステップ', cfg: 'CFG', sampler: 'サンプラー', scheduler: 'スケジューラー', loras: 'LoRA', width: '幅', height: '高さ', fast: '高速', face_fix: '小さい顔を直す', hires_steps: '仕上げのステップ', hires_sigma: '仕上げの描き直し',
  hires_ratio: '1 段目の大きさ', hires: '二段階で描く', ref: '参照画像', ref_strength: '参照の強さ', ref_mode: '参照するもの', init: '下絵', init_strength: '描き直す強さ', flow_shift: 'Flow shift', eta: 'Eta', prefix: '品質タグ', negative: 'ネガティブ', cache: '計算の省略' };

export const openCompare = panel((a, b) => {
  const end = onClose();
  const mode = signal(stored('compare') || 'curtain');
  const cut = signal(50);
  let z = { k: 1, x: 0, y: 0 };
  const pic = (p, cls) => h(`div.c-pic.${cls}`, h('img', { src: `/img/${p.uid}`, alt: '', draggable: false }));
  const one = pic(a, 'a');
  const two = pic(b, 'b');
  const handle = h('div.c-cut', h('span', icon('compare', 18)));
  const stage = h('div.c-stage', { style: { '--ratio': `${a.w / a.h}` } }, one, two, handle, h('span.c-tag.a', 'A'), h('span.c-tag.b', 'B'));
  const apply = () => { for (const x of [one, two]) x.firstChild.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.k})`; };
  effect(() => { stored('compare', mode.v); stage.dataset.mode = mode.v; });
  effect(() => { stage.style.setProperty('--cut', `${cut.v}%`); });
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const box = (mode.peek() === 'curtain' ? stage : e.target.closest('.c-pic') || stage).getBoundingClientRect();
    const k = clamp(z.k * Math.exp(-e.deltaY * 0.0018), 1, 12);
    const px = e.clientX - box.left - box.width / 2;
    const py = e.clientY - box.top - box.height / 2;
    z = k === 1 ? { k: 1, x: 0, y: 0 } : { k, x: px - (px - z.x) * k / z.k, y: py - (py - z.y) * k / z.k };
    apply();
  }, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    const box = stage.getBoundingClientRect();
    const onCut = mode.peek() === 'curtain' && (z.k === 1 || e.target.closest('.c-cut') || Math.abs((e.clientX - box.left) / box.width * 100 - cut.peek()) < 3);
    const from = { x: e.clientX - z.x, y: e.clientY - z.y };
    const move = (m) => { if (onCut) cut.v = clamp((m.clientX - box.left) / box.width * 100, 0, 100); else { z = { ...z, x: m.clientX - from.x, y: m.clientY - from.y }; apply(); } };
    if (onCut) move(e);
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', () => stage.removeEventListener('pointermove', move), { once: true });
  });
  const table = signal([]);
  Promise.all([settingsOf(a), settingsOf(b)]).then(([x, y]) => {
    const show = (v) => (v === undefined || v === '' ? '—' : typeof v === 'boolean' ? (v ? t('オン') : t('オフ')) : Array.isArray(v) ? v.map((l) => `${l.name} ${l.weight}`).join('、') || '—' : String(v));
    table.v = Object.keys(NAMES).map((k) => [k, show(x[k]), show(y[k])]).filter(([, p, q]) => p !== q);
  }).catch(() => {});
  const words = (text, other) => { const o = new Set(other.split(',').map((w) => w.trim())); return text.split(',').map((w) => w.trim()).filter(Boolean).map((w, i) => [i ? ', ' : '', o.has(w) ? w : h('mark', w)]); };
  const el = h('dialog.compare', { 'aria-label': t('絵を比べる'), tabIndex: -1, autofocus: true, onkeydown: (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') cut.v = clamp(cut.peek() + (e.key === 'ArrowLeft' ? -2 : 2), 0, 100); } },
    h('header', h('h2', t('比べる')), segmented(mode, [['curtain', t('重ねる')], ['side', t('並べる')]], { label: t('見せ方') }), h('span.fill'), iconButton('x', t('閉じる'), () => el.close())),
    stage,
    h('div.c-table', () => (table.v.length ? h('table', h('thead', h('tr', h('th', t('ちがい')), h('th', 'A'), h('th', 'B'))), h('tbody', table.v.map(([k, x, y]) => h('tr', h('th', t(NAMES[k])), h('td', k === 'prompt' ? words(x, y) : x), h('td', k === 'prompt' ? words(y, x) : y))))) : h('p.none', t('設定のちがいはありません')))));
  el.addEventListener('close', () => { el.remove(); end(); });
  document.body.append(el);
  el.showModal();
});
