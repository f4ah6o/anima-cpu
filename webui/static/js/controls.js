// Controls used all over the page. Each follows a signal and writes to it.
import { h, effect, icon, t, clamp, signal, onClose } from './core.js';

export const button = (name, text, onclick, extra = {}) => h('button', { type: 'button', title: extra.title ?? '', ...extra, onclick, class: extra.class || 'btn' }, name && icon(name, extra.size), text);
export const iconButton = (name, title, onclick, extra = {}) => h('button', { type: 'button', class: 'ib', 'aria-label': title, title, ...extra, onclick }, icon(name));

export function segmented(value, options, { label, onpick } = {}) {
  const pick = (v) => (onpick ? onpick(v) : (value.v = v));
  return h('div.seg', { role: 'radiogroup', 'aria-label': label || '' }, options.map(([v, text, title]) => h('button', {
    type: 'button', role: 'radio', title: title || '', 'aria-checked': () => (value.v === v ? 'true' : 'false'), onclick: () => pick(v),
  }, text)));
}

export function slider(value, { min, max, step = 1, label, digits, onset, auto }) { // auto: [value, its name]
  const places = digits ?? (step < 1 ? String(step).split('.')[1].length : 0);
  const round = (x) => Number(clamp(Math.round(x / step) * step, min, max).toFixed(4));
  const show = (v) => (auto && v === auto[0] ? auto[1] : v.toFixed(places));
  const write = (x) => { if (!Number.isNaN(x)) { value.v = round(x); onset?.(value.peek()); } };
  const range = h('input', { type: 'range', min, max, step, 'aria-label': label || '', oninput: () => write(Number(range.value)),
    onwheel: (e) => { if (document.activeElement === range) { e.preventDefault(); write(value.peek() - Math.sign(e.deltaY) * step); } } });
  const number = h('input.num', { type: 'text', inputMode: 'decimal', 'aria-label': label || '',
    onfocus: () => number.select(), onchange: () => { write(parseFloat(number.value)); number.value = show(value.peek()); },
    onkeydown: (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); write(value.peek() + (e.key === 'ArrowUp' ? step : -step) * (e.shiftKey ? 10 : 1)); }
      if (e.key === 'Enter') number.blur();
    } });
  effect(() => {
    const v = value.v;
    range.value = v;
    range.style.setProperty('--p', `${clamp((v - min) / (max - min), 0, 1) * 100}%`);
    if (document.activeElement !== number || Number(number.value) !== v) number.value = show(v);
  });
  return h('div.slider', range, number);
}

export const toggle = (value, label) => h('button.switch', { type: 'button', role: 'switch', 'aria-label': label || '', 'aria-checked': () => (value.v ? 'true' : 'false'), onclick: () => { value.v = !value.peek(); } }, h('i'));

export function select(value, options, label) {
  const el = h('select', { 'aria-label': label || '', onchange: () => { value.v = options.find(([v]) => String(v) === el.value)[0]; } },
    options.map(([v, text]) => h('option', { value: String(v) }, text)));
  effect(() => { el.value = String(value.v); });
  return h('div.select', el, icon('chevron', 16));
}

export function textField(value, { label, placeholder = '', onset } = {}) {
  const el = h('input.text', { type: 'text', 'aria-label': label || '', placeholder, onchange: () => { value.v = el.value.trim(); onset?.(value.peek()); } });
  effect(() => { el.value = value.v; });
  return el;
}

// a line of settings: a dot marks what differs from the standard, and puts it back
export function row(label, control, { hint, changed, reset, wide } = {}) {
  return h('div', { class: wide ? 'row wide' : 'row' },
    h('div.row-label', h('span', { title: hint || '' }, label),
      hint && h('span.hint', { title: hint, tabIndex: 0, 'aria-label': hint }, '?'),
      changed && (() => (changed() ? h('button.dot', { type: 'button', title: t('標準に戻す'), 'aria-label': t('標準に戻す'), onclick: reset }) : null))),
    control);
}

// a panel beside the thing that opens it; the browser closes it on Esc and on clicks elsewhere
export function popover(anchor, content, { side = 'below', align = 'start', cls = '', onclose } = {}) {
  const el = h('div', { class: `pop ${cls}`, popover: 'auto' }, content);
  const end = onClose();
  document.body.append(el);
  el.addEventListener('toggle', (e) => { if (e.newState === 'closed') { el.remove(); end(); onclose?.(); } });
  el.showPopover();
  const place = () => {
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const tall = el.offsetHeight;
    let x = side === 'right' ? a.right + 10 : align === 'end' ? a.right - w : a.left;
    let y = side === 'right' ? a.top + 14 : side === 'above' ? a.top - tall - 8 : a.bottom + 8;
    if (side === 'below' && y + tall > innerHeight - 8 && a.top - tall - 8 > 8) y = a.top - tall - 8;
    x = clamp(x, 8, Math.max(8, innerWidth - w - 8));
    y = clamp(y, 8, Math.max(8, innerHeight - tall - 8));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  };
  place();
  return { el, place, close: () => { if (el.isConnected) el.hidePopover(); } };
}

export function menu(anchor, items, options) {
  const p = popover(anchor, h('div.menu', { role: 'menu' }, items.filter(Boolean).map((i) => (i === '-' ? h('hr')
    : h('button', { type: 'button', role: 'menuitem', class: i.danger ? 'danger' : '', disabled: !!i.disabled, onclick: () => { p.close(); i.act(); } }, i.icon ? icon(i.icon) : h('span.gap'), h('span', i.text), i.key && h('kbd', i.key))))), options);
  p.el.querySelector('button')?.focus({ focusVisible: false });
  p.el.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...p.el.querySelectorAll('button:not(:disabled)')];
    all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
  });
  return p;
}

export function dialog(title, content, { cls = '', onclose, foot } = {}) {
  const el = h('dialog', { class: `dlg ${cls}`, 'aria-label': title, onclick: (e) => { if (e.target === el) el.close(); } },
    h('div.dlg-in', h('header', h('h2', title), iconButton('x', t('閉じる'), () => el.close())), h('div.dlg-body', content), foot && h('footer', foot)));
  const end = onClose();
  el.addEventListener('close', () => { el.remove(); end(); onclose?.(); });
  document.body.append(el);
  el.showModal();
  return el;
}

export function ask(title, { text = '', value = null, ok = 'OK', danger = false, placeholder = '' } = {}) {
  return new Promise((resolve) => {
    let answer = null;
    const name = signal(value ?? '');
    const field = value !== null ? h('input.text.big', { type: 'text', value, placeholder, autofocus: true, oninput: (e) => { name.v = e.target.value; } }) : null;
    const el = dialog(title, h('form', { onsubmit: (e) => { e.preventDefault(); answer = value !== null ? name.peek().trim() : true; if (answer) el.close(); } },
      text && h('p.say', text), field,
      h('div.actions', button(null, t('キャンセル'), () => el.close()), h('button', { type: 'submit', class: danger ? 'btn danger' : 'btn primary' }, ok))), { cls: 'small', onclose: () => resolve(answer) });
    field?.select();
  });
}

export async function choose(accept, multiple = false) {
  return new Promise((resolve) => {
    const el = h('input', { type: 'file', accept, multiple, onchange: () => resolve([...el.files]) });
    el.addEventListener('cancel', () => resolve([]));
    el.click();
  });
}
