// A comparison table: the pictures of one set in their columns and lines, and the whole of it as one picture.
import { h, effect, signal, t, panel } from './core.js';
import { live, changedAt, on, queue, pictures, toast, failed, api } from './store.js';
import { dialog, button } from './controls.js';
import { openViewer } from './viewer.js';

export const isTable = (p) => !!p.batch?.startsWith('t');
const inOrder = (batch) => live().filter((p) => p.batch === batch).sort((a, b) => a.created - b.created);

export const openTable = panel((batch) => {
  const cells = signal(null);
  const made = new Map();
  effect(() => { // cells fill up while the set is still being drawn
    changedAt.v;
    const list = inOrder(batch);
    Promise.all(list.map(async (p) => { if (!made.has(p.uid)) made.set(p.uid, (await api(`/api/image/${p.uid}`)).params); return p; })).then(() => { cells.v = list; }).catch(failed);
  });
  const layout = () => {
    const list = cells.v || [];
    const of = (k) => [...new Set(list.map((p) => made.get(p.uid)[k] || ''))];
    const columns = of('column');
    const lines = of('line');
    return { list, columns, lines, at: (c, l) => list.find((p) => (made.get(p.uid).column || '') === c && (made.get(p.uid).line || '') === l) };
  };
  const el = dialog(t('比較表'), () => {
    const { list, columns, lines, at } = layout();
    if (!list.length) return null;
    return h('div.table', { style: { 'grid-template-columns': `${lines.length > 1 || lines[0] ? 'max-content ' : ''}repeat(${columns.length}, minmax(130px, 1fr))` } },
      lines.length > 1 || lines[0] ? h('span') : null, columns.map((c) => h('b', c)),
      lines.map((l) => [l ? h('b.line', l) : lines.length > 1 ? h('b') : null, columns.map((c) => { const p = at(c, l); return p ? h('button', { type: 'button', style: { 'aspect-ratio': `${p.w}/${p.h}`, background: `#${p.color || '333'}` }, onclick: () => openViewer(list, p.uid) }, h('img', { src: columns.length > 4 ? `/thumb/${p.uid}` : `/img/${p.uid}`, alt: '', loading: 'lazy' })) : h('span.cell'); })]));
  }, { cls: 'full', foot: [button('down', t('画像として保存'), () => save(layout()), { class: 'btn primary' })] });
});

async function save({ list, columns, lines, at }) {
  const W = Math.min(480, Math.floor(7200 / columns.length));
  const H = Math.round(W * list[0].h / list[0].w);
  const side = lines.length > 1 || lines[0] ? 170 : 0;
  const [top, gap] = [46, 8];
  const c = h('canvas', { width: side + columns.length * (W + gap) + gap, height: top + lines.length * (H + gap) });
  const g = c.getContext('2d');
  g.fillStyle = '#15181b';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#eceff1';
  g.font = `600 19px ${getComputedStyle(document.body).fontFamily}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  columns.forEach((name, i) => g.fillText(name, side + gap + i * (W + gap) + W / 2, top / 2, W));
  for (const [j, l] of lines.entries()) {
    if (side) g.fillText(l, side / 2, top + j * (H + gap) + H / 2, side - 16);
    for (const [i, name] of columns.entries()) {
      const p = at(name, l);
      if (!p) continue;
      const img = new Image();
      img.src = `/img/${p.uid}`;
      await img.decode().then(() => g.drawImage(img, side + gap + i * (W + gap), top + j * (H + gap), W, H), () => {});
    }
  }
  const url = URL.createObjectURL(await new Promise((r) => { c.toBlob(r, 'image/png'); }));
  h('a', { href: url, download: `table-${list[0].batch}.png` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

on('done', async (d) => { // the last one of a set
  for (let i = 0; i < 100 && !pictures.byId.has(d.uid); i++) await new Promise((r) => { setTimeout(r, 40); });
  const p = pictures.byId.get(d.uid);
  const q = queue.peek();
  if (p && isTable(p) && q.current?.batch !== p.batch && !q.waiting.some((j) => j.batch === p.batch)) toast(t('比較表ができました'), { label: t('見る'), action: () => openTable(p.batch), ms: 15000 });
});
