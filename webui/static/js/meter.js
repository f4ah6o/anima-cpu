// The computer at a glance. The mark of the page is the CPU itself: one cell for each core, lit by its work.
import { h, effect, signal, t, gib, duration, panel } from './core.js';
import { monitor, history, engine, server, api, failed, queue, settings, online } from './store.js';
import { button, popover } from './controls.js';

const ink = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function sheet(canvas, w, hgt) {
  const d = devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * d)) { canvas.width = Math.round(w * d); canvas.height = Math.round(hgt * d); Object.assign(canvas.style, { width: `${w}px`, height: `${hgt}px` }); }
  const g = canvas.getContext('2d');
  g.setTransform(d, 0, 0, d, 0, 0);
  g.clearRect(0, 0, w, hgt);
  return g;
}

// real cores: the two threads of a core share a cell
export function coresOf(m) {
  const { cores: real, threads } = server.peek().computer;
  if (threads === real * 2) return m.cores.slice(0, real).map((v, i) => Math.max(v, m.cores[i + real] || 0));
  return m.cores;
}
function cells(canvas, values, w, hgt, gap, round) {
  const n = values.length;
  let across = Math.ceil(Math.sqrt(n * w / hgt));
  while (n % across && across < n) across++;
  const down = Math.ceil(n / across);
  const g = sheet(canvas, w, hgt);
  const a = (w - gap * (across - 1)) / across;
  const b = (hgt - gap * (down - 1)) / down;
  const off = ink('--cell');
  const on = ink('--ac');
  values.forEach((v, i) => {
    const x = (i % across) * (a + gap);
    const y = Math.floor(i / across) * (b + gap);
    g.beginPath();
    g.roundRect(x, y, a, b, round);
    g.globalAlpha = 1; g.fillStyle = off; g.fill();
    if (v > 1) { g.globalAlpha = Math.min(1, 0.12 + v / 100 * 0.95); g.fillStyle = on; g.fill(); }
  });
  g.globalAlpha = 1;
}

export function mark(size = 24) {
  const canvas = h('canvas.mark');
  const n = () => { const { cores, threads } = server.v.computer; return threads === cores * 2 ? cores : threads; };
  effect(() => { const m = monitor.v; cells(canvas, m ? coresOf(m) : Array(Math.min(64, n())).fill(0), size, size, n() > 16 ? 1.2 : 2, n() > 16 ? 0.6 : 1.4); });
  return canvas;
}

function curve(canvas, w, hgt) {
  const g = sheet(canvas, w, hgt);
  const x = (i) => w - (history.length - 1 - i) * w / 59;
  const y = (v) => hgt - 1.5 - v / 100 * (hgt - 4);
  g.strokeStyle = ink('--line');
  for (const v of [0, 50, 100]) { g.beginPath(); g.moveTo(0, y(v)); g.lineTo(w, y(v)); g.stroke(); }
  if (history.length < 2) return;
  g.beginPath();
  history.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v))));
  g.lineWidth = 1.6; g.lineJoin = 'round'; g.strokeStyle = ink('--ac'); g.stroke();
  g.lineTo(w, hgt); g.lineTo(x(0), hgt); g.closePath();
  g.globalAlpha = 0.14; g.fillStyle = ink('--ac'); g.fill(); g.globalAlpha = 1;
}

export function chip() {
  return h('button.meter', { type: 'button', title: t('パソコンの様子'), onclick: (e) => openMeter(e.currentTarget) },
    () => { // rebuilt only when it switches between these states
      if (!online.v) return h('span.off', t('接続が切れました'));
      if (settings.v.monitor === false) return h('span', t('エンジン'));
      if (!hasMonitor.v) return h('span.dim', '…');
      return [h('span', 'CPU ', h('b', () => `${monitor.v?.cpu ?? 0}%`)), () => (monitor.v?.temp ? h('span.wide-only', h('b', `${monitor.v.temp}°C`)) : null), h('span.wide-only', t('メモリ '), h('b', () => (monitor.v ? `${gib(monitor.v.mem[0])} GB` : '')))];
    });
}
const hasMonitor = signal(false);
effect(() => { if (monitor.v) hasMonitor.v = true; });

const STATES = { off: '停止中(メモリは使っていません)', starting: '起動しています', ready: '待機中(モデルを読み込み済み)', busy: '描いています' };
const openMeter = panel((anchor) => {
  const line = h('canvas');
  const map = h('canvas');
  effect(() => { const m = monitor.v; if (m) { curve(line, 312, 74); cells(map, coresOf(m), 312, 46, 3, 2.5); } });
  const bar = (part, all, extra) => h('div.gauge', h('i', { style: { width: `${Math.min(100, part / all * 100)}%` } }), extra ? h('i.sub', { style: { width: `${Math.min(100, extra / all * 100)}%` } }) : null);
  const fact = (name, value) => h('div.fact', h('dt', name), h('dd', value));
  popover(anchor, h('div.meterbox',
    () => (settings.v.monitor === false ? h('p.none', t('リソースの表示は設定で切ってあります')) : [
      h('div.sec', h('h3', server.v.computer.cpu), h('span.fill'), h('b.big', () => `${monitor.v?.cpu ?? 0}%`)),
      line, h('div.sec.tight', h('h4', t('{n}コア', { n: server.v.computer.cores }))), map,
      h('div.sec.tight', h('h4', t('メモリ')), h('span.fill'), h('span.dim', () => (monitor.v ? `${gib(monitor.v.mem[0])} / ${gib(monitor.v.mem[1])} GB` : ''))),
      () => (monitor.v ? bar(monitor.v.mem[0], monitor.v.mem[1], monitor.v.engine?.[0]) : null),
      h('dl', () => {
        const m = monitor.v;
        if (!m) return null;
        return [m.temp ? fact(t('CPU の温度'), `${m.temp} °C`) : null, m.power ? fact(t('消費電力(CPU 全体)'), `${m.power} W`) : null, m.gpu !== undefined ? fact(t('GPU(使いません)'), `${m.gpu}%`) : null,
          fact(t('混み具合(load)'), m.load), m.swap > 1024 ? fact(t('スワップ'), `${gib(m.swap)} GB`) : null, m.disk ? fact(t('ディスクの空き'), `${gib(m.disk[0])} GB`) : null];
      })]),
    h('div.sec.tight', h('h4', t('描画エンジン'))),
    h('dl', fact(t('状態'), () => t(STATES[engine.v.state] || STATES.off)), () => (monitor.v?.engine && engine.v.state !== 'off' ? fact(t('専有メモリ'), `${gib(monitor.v.engine[0])} GB`) : null)),
    h('div.actions', () => (engine.v.state === 'ready' && !queue.v.current ? button('bolt', t('メモリを空ける'), () => api('/api/engine', {}).catch(failed), { title: t('モデルをいま手放します。次の 1 枚は読み込みの分だけ長くかかります') }) : null)),
    h('p.fine', () => (monitor.v && settings.v.monitor !== false ? t('この表示の負荷: 1回 {n} ミリ秒、{s}ごと。ページを見ていない間は止まります', { n: monitor.v.cost.toFixed(2), s: duration(settings.v.monitor_interval).replace('.0', '') }) : ''))), { align: 'end', cls: 'meterpop' });
});
