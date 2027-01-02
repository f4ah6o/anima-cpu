// Choosing LoRAs, reference pictures and underdrawings, and painting the part to redraw.
import { h, signal, icon, t, bytes, clamp, untracked, panel } from './core.js';
import { api, failed, toast, loras, form, live, view } from './store.js';
import { dialog, button, iconButton, slider, choose, textField } from './controls.js';
import { words, hasTag, toggleTag } from './editor.js';

export const coverOf = (name) => live().find((p) => p.loras.some(([n]) => n === name))?.uid;
const PICTURES = 'image/png,image/jpeg,image/webp';

// --- LoRAs ---
export async function addLoraFiles(files) {
  for (const file of files) {
    toast(t('LoRA を追加しています: {x}', { x: file.name }), { ms: 60000 });
    try {
      const r = await api('/api/upload/lora', undefined, { body: file, name: file.name });
      loras.v = r.loras;
      const item = r.loras.find((l) => l.id === r.id);
      toast(t('LoRA「{x}」を追加しました', { x: item?.alias || item?.name || file.name }));
      if (item) useLora(item, true);
    } catch (e) { failed(e); }
  }
}
export function useLora(item, on) {
  const list = form.loras.peek().filter((l) => l.id !== item.id);
  const first = (item.trigger || '').split(',')[0].trim().toLowerCase();
  if (on) {
    list.push({ id: item.id, name: item.name, weight: item.weight });
    if (first && !hasTag(words(form.prompt.peek()), first)) form.prompt.v = form.prompt.peek().trim() ? `${first}, ${form.prompt.peek()}` : `${first}, `;
  } else if (first && hasTag(words(form.prompt.peek()), first)) toggleTag(form.prompt, first);
  form.loras.v = list;
}
export const pickLora = panel(() => {
  const query = signal('');
  api('/api/loras').then((r) => { loras.v = r.loras; }).catch(failed);
  const card = (item) => {
    const cover = coverOf(item.name);
    const used = () => form.loras.v.some((l) => l.id === item.id);
    return h('div', { class: () => (used() ? 'lora on' : 'lora') },
      h('button.lora-main', { type: 'button', 'aria-pressed': () => (used() ? 'true' : 'false'), onclick: () => useLora(item, !untracked(used)) },
        h('span.lora-pic', cover ? h('img', { src: `/thumb/${cover}`, alt: '', loading: 'lazy' }) : icon('layers', 30), () => (used() ? h('i.tick', icon('check', 16)) : null)),
        h('b', item.alias || item.name), h('small', [item.trigger, bytes(item.bytes)].filter(Boolean).join(' ・ '))),
      iconButton('more', t('名前とトリガーワード'), () => editLora(item), { class: 'ib tiny' }));
  };
  const shown = () => loras.v.filter((l) => `${l.name} ${l.alias} ${l.trigger}`.toLowerCase().includes(query.v.toLowerCase()));
  dialog(t('LoRA を選ぶ'), h('div.lorabox',
    h('div.bar', h('div.find', icon('search', 16), h('input.text', { type: 'search', placeholder: t('名前・トリガーワードで探す'), 'aria-label': t('名前・トリガーワードで探す'), oninput: (e) => { query.v = e.target.value; } })),
      button('plus', t('ファイルを追加'), async () => addLoraFiles(await choose('.safetensors', true)))),
    h('div.loras', () => { const list = shown(); return list.length ? list.map(card) : h('div.empty', icon('layers', 34), h('p', loras.v.length ? t('見つかりません') : t('まだ LoRA がありません。.safetensors をここに落とすか「ファイルを追加」から入れてください'))); }),
    h('p.fine', t('sd-scripts 形式・ComfyUI 形式のどちらも、そのまま使えます。必要なら最初の 1 回だけ自動で変換し(約 0.1 秒)、次からは変換済みのファイルを読みます。'))), { cls: 'wide' });
});
const editLora = panel((item) => {
  const alias = signal(item.alias);
  const trigger = signal(item.trigger);
  const weight = signal(item.weight);
  const save = () => api('/api/loras', { id: item.id, alias: alias.peek(), trigger: trigger.peek(), weight: weight.peek() }).then((r) => { loras.v = r.loras; el.close(); }).catch(failed);
  const el = dialog(item.name, h('div.form',
    h('label', t('表示する名前'), textField(alias, { placeholder: item.name })),
    h('label', t('トリガーワード(コンマ区切り)'), textField(trigger)),
    item.tags.length ? h('div', h('p.fine', t('学習に使われたタグ(多い順)')), h('div.chips', item.tags.map((w) => h('button.chip', { type: 'button', 'aria-pressed': () => (trigger.v.split(',').map((s) => s.trim()).includes(w) ? 'true' : 'false'), onclick: () => {
      const list = trigger.peek().split(',').map((s) => s.trim()).filter(Boolean);
      trigger.v = (list.includes(w) ? list.filter((x) => x !== w) : [...list, w]).join(', ');
    } }, w)))) : null,
    h('label', t('最初の強さ'), slider(weight, { min: 0, max: 2, step: 0.05 })),
    h('p.fine', [item.format, item.rank && `rank ${item.rank}`, bytes(item.bytes)].filter(Boolean).join(' ・ '))),
  { foot: [button(null, t('キャンセル'), () => el.close()), button(null, t('保存'), save, { class: 'btn primary' })] });
});

// --- pictures as input ---
function sizeFor(w, hgt) { // the shape of the picture, at a size the model draws well
  const k = Math.min(1, Math.sqrt(1050000 / (w * hgt))) * Math.max(1, Math.sqrt(262144 / (w * hgt)));
  form.width.v = clamp(Math.round(w * k / 16) * 16, 256, 2048);
  form.height.v = clamp(Math.round(hgt * k / 16) * 16, 256, 2048);
}
export async function useFile(file, as) {
  try {
    const { name } = await api(`/api/upload/${as}`, undefined, { body: file });
    if (as === 'init') { const b = await createImageBitmap(file); sizeFor(b.width, b.height); b.close(); }
    put(name, as);
  } catch (e) { failed(e); }
}
export async function usePicture(p, as) {
  try {
    const { name } = await api('/api/use', { uid: p.uid, as });
    if (as === 'init') { sizeFor(p.w, p.h); if (!form.prompt.peek()) form.prompt.v = p.prompt; }
    put(name, as);
    view.v = 'draw';
    toast(as === 'ref' ? t('参照画像にしました。描きたい場面をプロンプトに書いてください') : t('下絵にしました'));
  } catch (e) { failed(e); }
}
function put(name, as) {
  if (as === 'ref') form.ref.v = name;
  else { form.init.v = name; form.mask.v = ''; }
}
const pictureDialog = panel((title, note, as, recent) => {
  const el = dialog(title, h('div.picbox',
    h('button.drop', { type: 'button', onclick: async () => { const [f] = await choose(PICTURES); if (f) { await useFile(f, as); el.close(); } },
      ondragover: (e) => { e.preventDefault(); e.stopPropagation(); }, ondrop: async (e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer.files[0]; if (f) { await useFile(f, as); el.close(); } } },
    icon('image', 28), h('b', t('画像を選ぶ')), h('span', t('ここに落としても、Ctrl+V で貼り付けても使えます'))),
    recent && h('div', () => (recent.v.length ? [h('h4', t('前に使った画像')), h('div.pics', recent.v.map((r) => h('button', { type: 'button', onclick: () => { put(r.name, as); el.close(); } }, h('img', { src: `/ref/${encodeURIComponent(r.name)}`, alt: '', loading: 'lazy' }))))] : null)),
    h('h4', t('描いた絵から')),
    h('div.pics', live().slice(0, 40).map((p) => h('button', { type: 'button', title: p.prompt, onclick: () => { el.close(); usePicture(p, as); } }, h('img', { src: `/thumb/${p.uid}`, alt: '', loading: 'lazy', style: { background: `#${p.color || '888'}` } })))),
    h('p.fine', note)), { cls: 'wide' });
  el.addEventListener('paste', async (e) => { const f = [...e.clipboardData.files][0]; if (f) { e.preventDefault(); e.stopPropagation(); await useFile(f, as); el.close(); } });
});
export function pickReference() {
  const recent = signal([]);
  api('/api/refs').then((r) => { recent.v = r.refs; }).catch(() => {});
  pictureDialog(t('参照画像を選ぶ'), t('1 人のキャラクターがはっきり写った画像が向いています。プロンプトには髪や服を書かず、場面だけを書いてください。同じ画像の 2 枚目からは速くなります。'), 'ref', recent);
}
export const pickInit = () => pictureDialog(t('下絵を選ぶ'), t('この画像をもとに描き直します。「描き直す強さ」が小さいほど元の絵に近くなります。'), 'init');

// --- painting the part to redraw ---
export async function paintMask() {
  const img = new Image();
  img.src = `/input/${form.init.peek()}`;
  try { await img.decode(); } catch { failed(new Error(t('画像を開けませんでした'))); return; }
  let old = null;
  if (form.mask.peek()) {
    old = new Image();
    old.src = `/input/${form.mask.peek()}`;
    await old.decode().catch(() => { old = null; });
  }
  showPaint(img, old);
}
const showPaint = panel((img, old) => {
  const canvas = h('canvas');
  const scale = Math.min(1, 1536 / Math.max(img.naturalWidth, img.naturalHeight));
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const size = signal(Math.round(canvas.width / 9));
  const erase = signal(false);
  const steps = [];
  if (old) {
    g.drawImage(old, 0, 0, canvas.width, canvas.height);
    const d = g.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < d.data.length; i += 4) { d.data[i + 3] = d.data[i]; d.data[i] = d.data[i + 1] = d.data[i + 2] = 255; }
    g.putImageData(d, 0, 0);
  }
  let last = null;
  const at = (e) => { const b = canvas.getBoundingClientRect(); return [(e.clientX - b.left) * canvas.width / b.width, (e.clientY - b.top) * canvas.height / b.height]; };
  const line = (a, b) => {
    g.globalCompositeOperation = erase.peek() ? 'destination-out' : 'source-over';
    g.strokeStyle = '#fff'; g.lineWidth = size.peek(); g.lineCap = g.lineJoin = 'round';
    g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke();
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    steps.push(g.getImageData(0, 0, canvas.width, canvas.height));
    if (steps.length > 12) steps.shift();
    last = at(e);
    line(last, last);
  });
  canvas.addEventListener('pointermove', (e) => { move(e); if (last) for (const c of e.getCoalescedEvents?.() || [e]) { const p = at(c); line(last, p); last = p; } });
  for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, () => { last = null; });
  const ring = h('i.ring');
  const move = (e) => {
    const b = canvas.getBoundingClientRect();
    const d = size.peek() * b.width / canvas.width;
    Object.assign(ring.style, { width: `${d}px`, height: `${d}px`, transform: `translate(${e.clientX - b.left - d / 2}px, ${e.clientY - b.top - d / 2}px)` });
  };
  const save = async () => {
    const out = h('canvas', { width: canvas.width, height: canvas.height });
    const o = out.getContext('2d');
    o.fillStyle = '#000';
    o.fillRect(0, 0, out.width, out.height);
    o.drawImage(canvas, 0, 0);
    const empty = !g.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v > 8);
    if (empty) { form.mask.v = ''; el.close(); return; }
    try {
      const blob = await new Promise((r) => { out.toBlob(r, 'image/png'); });
      form.mask.v = (await api('/api/upload/mask', undefined, { body: blob })).name;
      // measured: below about 0.95 the old colours shine through, at 1 the new part swells to fill all that was painted
      if (form.init_strength.peek() < 0.9) form.init_strength.v = 0.97;
      el.close();
    } catch (e) { failed(e); }
  };
  const back = () => { const d = steps.pop(); if (d) g.putImageData(d, 0, 0); };
  const el = dialog(t('描き直す範囲を塗る'), h('div.paint', h('div.canvas', { style: { 'aspect-ratio': `${canvas.width} / ${canvas.height}`, '--r': canvas.width / canvas.height } }, h('img', { src: img.src, alt: '' }), canvas, ring)), { cls: 'full',
    foot: [button('undo', t('ひとつ戻す'), back), button(null, () => (erase.v ? t('塗る') : t('消しゴム')), () => { erase.v = !erase.peek(); }),
      h('div.brushsize', h('span', t('太さ')), slider(size, { min: 8, max: Math.round(canvas.width / 2), label: t('太さ') })), h('span.fill'),
      button(null, t('キャンセル'), () => el.close()), button('check', t('この範囲を描き直す'), save, { class: 'btn primary' })] });
  el.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); e.stopPropagation(); back(); } });
  canvas.style.cursor = 'none';
});
