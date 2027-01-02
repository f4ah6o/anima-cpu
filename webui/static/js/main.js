// Puts the page together: the bar at the top, the two views, keys, dropped files, messages.
import { h, effect, icon, t, setLanguage, stored, typing, key, duration, signal, panel } from './core.js';
import { boot, openForm, connect, sync, view, queue, server, toasts, dismiss, on, api, failed, toast, live, form, undo, favourite, fill, pictures, values, replaced } from './store.js';
import { iconButton, button } from './controls.js';
import { composer, start } from './composer.js';
import { stage, strip, focus, fraction, beat, remove, openQueue } from './stage.js';
import { browse, browseKey } from './browse.js';
import { mark, chip } from './meter.js';
import { openSettings, openPalette, notify } from './dialogs.js';
import { useFile, addLoraFiles } from './pickers.js';
import { get, reuse, again, download } from './actions.js';
import { openViewer } from './viewer.js';
import { loadTags } from './tags.js';

const tab = (name, text, k, extra) => h('button', { type: 'button', role: 'tab', title: key(k), 'aria-selected': () => (view.v === name ? 'true' : 'false'), onclick: () => { view.v = name; } }, text, extra);

function header() {
  return h('header.bar',
    h('div.brand', { title: 'anima-cpu' }, mark(24), h('b', 'anima-cpu')),
    h('div.tabs', { role: 'tablist' }, tab('draw', t('描く'), '1'), tab('browse', t('見る'), '2')),
    h('span.fill'), now(), chip(),
    iconButton('search', `${t('なんでも検索')} (${key('Ctrl+K')})`, () => openPalette()),
    iconButton('gear', t('設定'), () => openSettings()));
}

// what is being drawn, in small, wherever the user is
function now() {
  const bar = h('i');
  const text = h('span');
  beat(() => {
    const [f, left] = fraction();
    bar.style.transform = `scaleX(${f})`;
    text.textContent = queue.peek().current ? (left ? duration(Math.ceil(left)) : '…') : '';
    document.title = queue.peek().current ? `${Math.round(f * 100)}% ・ anima-cpu` : 'anima-cpu';
  });
  return () => (queue.v.current || queue.v.count ? h('button.now', { type: 'button', title: t('描いています'), onclick: (e) => openQueue(e.currentTarget) }, h('span.track', bar), queue.v.paused && !queue.v.current ? t('停止中') : text, queue.v.count ? h('em', `+${queue.v.count}`) : null) : null);
}

function messages() {
  const box = h('div.toasts', { popover: 'manual', role: 'status', 'aria-live': 'polite' });
  effect(() => {
    const list = toasts.v;
    box.replaceChildren(...list.map((x) => h('div', { class: `toast ${x.kind}` }, h('span', x.text), x.action && h('button', { type: 'button', onclick: () => { dismiss(x.id); x.action(); } }, x.label), h('button.x', { type: 'button', 'aria-label': t('閉じる'), onclick: () => dismiss(x.id) }, icon('x', 14)))));
    if (!box.isConnected) return;
    if (box.matches(':popover-open')) box.hidePopover();
    if (list.length) box.showPopover();   // above dialogs that were opened since
  });
  return box;
}

// --- files dropped anywhere ---
function dropping() {
  const lit = signal(false);
  let depth = 0;
  const files = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const zone = (as, name, title, text) => h('div.zone', { 'data-as': as }, icon(name, 30), h('b', title), h('span', text));
  const sheet = h('div.dropsheet', { on: () => ({ open: lit.v }) }, zone('ref', 'person', t('参照画像にする'), t('この子を別の場面で描く')), zone('init', 'pencil', t('下絵にする'), t('この絵をもとに描き直す')), zone('read', 'sliders', t('設定を読み込む'), t('画像に入っているプロンプトなど')), zone('lora', 'layers', t('LoRA を追加'), '.safetensors'));
  addEventListener('dragenter', (e) => { if (files(e) && !document.querySelector('dialog[open]')) { depth++; lit.v = true; } });
  addEventListener('dragleave', (e) => { if (files(e) && lit.peek() && --depth <= 0) { depth = 0; lit.v = false; } });
  addEventListener('dragover', (e) => { if (!files(e)) return; e.preventDefault(); for (const z of sheet.children) z.classList.toggle('on', z.contains(e.target)); });
  addEventListener('drop', (e) => {
    if (!files(e)) return;
    e.preventDefault();
    depth = 0;
    lit.v = false;
    take([...e.dataTransfer.files], e.target.closest?.('.zone')?.dataset.as);
  });
  return sheet;
}
async function take(files, as) {
  const loraFiles = files.filter((f) => f.name.toLowerCase().endsWith('.safetensors'));
  if (loraFiles.length) { addLoraFiles(loraFiles); return; }
  const picture = files.find((f) => /^image\//.test(f.type));
  if (!picture) { toast(t('PNG・JPEG・WebP の画像か、.safetensors の LoRA を落としてください'), { kind: 'bad' }); return; }
  view.v = 'draw';
  if (as === 'ref' || as === 'init') { await useFile(picture, as); return; }
  try {
    const got = await api('/api/inspect', undefined, { body: picture });
    if (got.settings.prompt) { const was = values(); fill({ ...got.settings, width: Math.round(got.w / 16) * 16, height: Math.round(got.h / 16) * 16 }); replaced(was, t('画像から設定を読み込みました')); } else if (as === 'read') toast(t('この画像には設定が入っていません'), { kind: 'bad' }); else await useFile(picture, server.v.snapref ? 'ref' : 'init');
  } catch (e) { failed(e); }
}

// --- keys ---
function keys(e) {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && e.key === 'Enter') { e.preventDefault(); if (!document.querySelector('dialog[open]')) start(); return; }
  if (mod && k === 'k') { e.preventDefault(); if (!document.querySelector('dialog[open]')) openPalette(); return; }
  if (document.querySelector('dialog[open], [popover]:popover-open:not(.toasts)')) return;
  if (typing(e.target) || typing()) { if (e.key === 'Escape' && !e.isComposing) document.activeElement.blur(); return; }
  if (mod && k === 'z') { e.preventDefault(); undo(); return; }
  if (view.peek() === 'browse' && browseKey(e)) { e.preventDefault(); return; }
  if (mod || e.altKey) return;
  const p = get(focus.peek());
  const act = { 1: () => { view.v = 'draw'; }, 2: () => { view.v = 'browse'; }, '/': () => { view.v = 'browse'; setTimeout(() => document.getElementById('search')?.focus()); }, '?': () => openSettings(4), p: () => { view.v = 'draw'; setTimeout(() => document.querySelector('.ink .prompt')?.focus()); },
    ...(view.peek() === 'draw' && p ? { f: () => favourite([p.uid], !p.fav), g: () => again(p), r: () => reuse(p), s: () => download([p.uid]), delete: () => remove(p.uid), backspace: () => remove(p.uid), enter: () => openViewer(live(), p.uid), arrowdown: () => move(1), arrowup: () => move(-1), arrowright: () => move(1), arrowleft: () => move(-1) } : {}) }[k];
  if (act) { e.preventDefault(); act(); }
}
function move(by) {
  const list = live();
  const next = list[list.findIndex((p) => p.uid === focus.peek()) + by];
  if (next) { focus.v = next.uid; document.querySelector(`.mini[data-uid="${next.uid}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
}

// --- when everything is drawn ---
function chime() {
  const a = new AudioContext();
  [659.25, 987.77].forEach((f, i) => {
    const o = a.createOscillator();
    const g = a.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0, a.currentTime + i * 0.12);
    g.gain.linearRampToValueAtTime(0.12, a.currentTime + i * 0.12 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + i * 0.12 + 0.7);
    o.connect(g).connect(a.destination);
    o.start(a.currentTime + i * 0.12);
    o.stop(a.currentTime + i * 0.12 + 0.8);
  });
  setTimeout(() => a.close(), 1500);
}
on('done', (d) => setTimeout(() => {
  if (queue.peek().current || queue.peek().count) return;
  if (notify.peek() === 'sound') chime();
  if (notify.peek() === 'system' && document.visibilityState !== 'visible' && window.Notification?.permission === 'granted') new Notification(t('描き終わりました'), { body: pictures.byId.get(d.uid)?.prompt.slice(0, 120) || '', icon: `/thumb/${d.uid}`, tag: 'anima' });
}, 300));

async function main() {
  await setLanguage(stored('lang') || 'auto');
  const app = document.getElementById('app');
  try { await boot(); } catch (e) { app.replaceChildren(h('div.fatal', h('h1', t('サーバーにつながりません')), h('p', t('webui.sh が動いているか確認して、読み直してください。')), button('refresh', t('読み直す'), () => location.reload(), { class: 'btn primary' }))); return; }
  openForm();
  let left = null;
  const panes = { draw: null, browse: null };
  const make = { draw: panel(() => h('div.drawing', left = composer(), stage(), strip())), browse: panel(browse) }; // they live on when the view changes
  const main_ = h('div.view');
  app.replaceChildren(header(), main_, h('nav.tabs.bottom', tab('draw', t('描く'), '1'), tab('browse', t('見る'), '2')), dropping());
  document.body.append(messages());
  if (server.v.missing.length) app.prepend(h('div.banner', t('足りないファイルがあります。ターミナルで install.sh を実行してから、読み直してください:'), ' ', h('code', server.v.missing.join(', '))));
  effect(() => { // both views stay as they are while the other one is shown
    const v = view.v;
    if (!panes[v]) main_.append(panes[v] = make[v]());
    for (const [name, el] of Object.entries(panes)) if (el) el.hidden = name !== v;
    document.body.dataset.view = v;
  });
  document.addEventListener('reused', () => left?.querySelector('.scroll').scrollTo({ top: 0 }));
  addEventListener('keydown', keys);
  addEventListener('paste', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const f = [...(e.clipboardData?.files || [])];
    if (f.length) { e.preventDefault(); take(f, null); } else if (!typing()) { const s = e.clipboardData.getData('text'); if (s.trim()) { const was = values(); view.v = 'draw'; form.prompt.v = s.trim(); replaced(was, t('プロンプトに貼り付けました')); } }
  });
  connect();
  await sync();
  if (!queue.peek().current && !focus.peek() && live()[0]) focus.v = live()[0].uid;
  (window.requestIdleCallback || setTimeout)(() => loadTags());  // Safari has no idle callback
}
main();
