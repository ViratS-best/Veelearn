/**
 * Vee diagrams: code-drawn, interactive figures for lessons.
 *
 * Vee (the AI tutor) never draws with emojis or ASCII art. When a picture
 * helps, the lesson carries a fenced ```diagram block holding one JSON object.
 * This module turns that object into a real SVG or HTML figure in the warm
 * site palette. Every figure is keyboard accessible, labelled, and static
 * under prefers-reduced-motion.
 *
 *   VeeDiagram.render(spec)  -> <figure> element or null
 *   VeeDiagram.parse(text)   -> parsed object or null
 *   VeeDiagram.types         -> allowed type names
 */
(function (global) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const TYPES = ['number_line', 'balance', 'fraction', 'bars', 'plot', 'grid', 'flow'];

  const INK = '#3A2A1F';
  const MUTED = '#8A7462';
  const LINE = '#E4D2BF';
  const GRID = '#F1E5D8';
  const CARD = '#FFFDF9';
  const TRACK = '#F3E6D8';
  const ACCENT = '#C2410C';
  const ACCENT_SOFT = '#FCE3CF';
  const GOOD = '#177A54';
  const GOOD_SOFT = '#E2F2E9';
  const TEAL = '#1F6C72';
  const GOLD = '#C98A1B';

  function num(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach((key) => {
      if (attrs[key] != null) node.setAttribute(key, attrs[key]);
    });
    if (text != null) node.textContent = String(text);
    return node;
  }

  function svgRoot(label, height) {
    return svgEl('svg', {
      viewBox: `0 0 480 ${height || 200}`,
      role: 'img',
      'aria-label': label || 'Diagram',
      preserveAspectRatio: 'xMidYMid meet',
      class: 'vee-fig-svg'
    });
  }

  function shortLabel(value, max) {
    const text = String(value == null ? '' : value);
    const cap = max || 16;
    return text.length > cap ? text.slice(0, cap - 1) + '…' : text;
  }

  function captionOf(spec, fallback) {
    const text = spec && (spec.caption || spec.label || spec.title);
    return text ? String(text) : fallback || '';
  }

  // ------------------------------------------------------------ injected CSS
  function installStyles() {
    if (document.getElementById('vee-diagram-css')) return;
    const style = document.createElement('style');
    style.id = 'vee-diagram-css';
    style.textContent = `
.vee-fig { margin: 20px 0; padding: 16px 16px 12px; border: 1px solid #EAD9C6; border-radius: 16px;
  background: #FFFDF9; box-shadow: 0 1px 0 rgba(154, 52, 18, .04);
  animation: veeFigIn 460ms cubic-bezier(.16,1,.3,1) both;
  transition: border-color 180ms ease, box-shadow 180ms ease, transform 180ms ease; }
.vee-fig:hover { border-color: #E2B697; box-shadow: 0 18px 36px -26px rgba(42, 27, 18, .38); }
@keyframes veeFigIn { from { opacity: 0; transform: translateY(10px) scale(.985); } to { opacity: 1; transform: none; } }
.vee-probe { transition: cx 160ms cubic-bezier(.2,.8,.2,1), cy 160ms cubic-bezier(.2,.8,.2,1); }
.vee-dot { transition: cx 160ms cubic-bezier(.2,.8,.2,1), cy 160ms cubic-bezier(.2,.8,.2,1); }
.vee-fig-svg { display: block; width: 100%; height: auto; max-width: 560px; margin: 0 auto;
  font-family: inherit; overflow: visible; }
.vee-fig-cap { margin: 8px auto 0; max-width: 46ch; text-align: center; font-size: 13px; line-height: 1.5;
  color: #7A6553; }
.vee-fig-readout { margin: 8px 0 0; text-align: center; font-size: 13px; font-weight: 600;
  color: #9A3412; font-variant-numeric: tabular-nums; }
.vee-fig-controls { display: flex; justify-content: center; align-items: center; gap: 10px;
  margin: 10px 0 2px; flex-wrap: wrap; }
.vee-fig-btn { font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; padding: 6px 12px;
  border-radius: 10px; border: 1px solid #E4D2BF; background: #FFFDF9; color: #3A2A1F;
  transition: border-color 140ms ease, color 140ms ease, background 140ms ease, transform 120ms ease; }
.vee-fig-btn:hover { border-color: #C2410C; color: #9A3412; background: #FFF6EE; }
.vee-fig-btn:active { transform: scale(.96); }
.vee-fig-btn:focus-visible, .vee-fig-slider:focus-visible, .vee-fig-parts button:focus-visible,
.vee-fig-grid button:focus-visible, .vee-fig-flow li:focus-visible, .vee-fig-svg:focus-visible {
  outline: 2px solid #C2410C; outline-offset: 2px; }
.vee-fig-slider { width: min(260px, 60%); accent-color: #C2410C; }
.vee-bal-beam { transition: transform 420ms cubic-bezier(.22,.8,.28,1); transform-origin: 240px 52px; }
.vee-bar { transform-box: fill-box; transform-origin: center bottom; animation: veeBarGrow 560ms cubic-bezier(.2,.7,.2,1) both; }
.vee-bar.is-on { filter: brightness(1.06); }
@keyframes veeBarGrow { from { transform: scaleY(.02); opacity: .3; } to { transform: scaleY(1); opacity: 1; } }
.vee-fig-parts { display: grid; gap: 6px; margin: 0 auto; max-width: 520px; padding: 6px 0 2px; }
.vee-fig-parts button { font: inherit; height: 46px; border-radius: 10px; border: 1.5px solid #E4D2BF;
  background: #FFFDF9; cursor: pointer; padding: 0; transition: background 180ms ease, border-color 160ms ease,
  transform 160ms cubic-bezier(.2,.8,.2,1); }
.vee-fig-parts button:hover { transform: translateY(-2px); border-color: #C2410C; }
.vee-fig-parts button:active { transform: translateY(0) scale(.97); }
.vee-fig-parts button[aria-pressed="true"] { background: #F7C59F; border-color: #C2410C; }
.vee-fig-grid { display: grid; gap: 6px; margin: 4px auto 0; max-width: 520px; }
.vee-fig-grid .vee-grid-head { display: grid; place-items: center; padding: 8px 6px; font-weight: 700;
  font-size: 15px; color: #9A3412; background: #FCEFE1; border-radius: 10px; }
.vee-fig-grid .vee-grid-corner { background: transparent; }
.vee-fig-grid button { font: inherit; padding: 12px 6px; border-radius: 10px; border: 1.5px solid #E4D2BF;
  background: #FFFDF9; color: #3A2A1F; font-size: 15px; font-weight: 600; cursor: pointer;
  transition: background 160ms ease, border-color 160ms ease, transform 150ms cubic-bezier(.2,.8,.2,1), box-shadow 160ms ease; }
.vee-fig-grid button:hover { border-color: #C2410C; transform: translateY(-1px); }
.vee-fig-grid button:active { transform: scale(.97); }
.vee-fig-grid button.is-on { background: #FCE3CF; border-color: #C2410C; color: #7C2D12; transform: translateY(-1px) scale(1.02);
  box-shadow: 0 10px 20px -14px rgba(154, 52, 18, .5); }
.vee-fig-flow { list-style: none; margin: 6px auto 2px; padding: 0; max-width: 480px; display: grid; gap: 0; }
.vee-fig-flow li { position: relative; display: flex; gap: 12px; align-items: flex-start; padding: 0 0 14px 0;
  cursor: pointer; transition: transform 160ms ease; }
.vee-fig-flow li:hover { transform: translateX(2px); }
.vee-fig-flow li:last-child { padding-bottom: 0; }
.vee-fig-flow li::before { content: ""; position: absolute; left: 12px; top: 26px; bottom: 0; width: 2px;
  background: #EAD9C6; }
.vee-fig-flow li:last-child::before { display: none; }
.vee-fig-flow .vee-flow-n { flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid;
  place-items: center; font-size: 13px; font-weight: 700; background: #FCEFE1; color: #9A3412;
  border: 1.5px solid #EAD9C6; z-index: 1;
  transition: background 180ms ease, color 180ms ease, transform 180ms cubic-bezier(.2,.8,.2,1), border-color 180ms ease; }
.vee-fig-flow .vee-flow-text { padding-top: 2px; font-size: 15px; line-height: 1.45; color: #3A2A1F; transition: color 160ms ease; }
.vee-fig-flow li.is-on .vee-flow-n { background: #C2410C; border-color: #C2410C; color: #FFFDF9; transform: scale(1.12); }
.vee-fig-flow li.is-on .vee-flow-text { color: #7C2D12; font-weight: 600; }
@media (prefers-reduced-motion: reduce) {
  .vee-fig, .vee-bar { animation: none !important; }
  .vee-bal-beam, .vee-fig, .vee-fig-btn, .vee-fig-parts button, .vee-fig-grid button,
  .vee-fig-flow li, .vee-fig-flow .vee-flow-n, .vee-probe, .vee-dot { transition: none !important; }
  .vee-fig-flow li:hover, .vee-fig-parts button:hover, .vee-fig-grid button:hover { transform: none !important; }
}`;
    document.head.appendChild(style);
  }

  // -------------------------------------------------------------- number line
  function numberLine(spec) {
    const min = num(spec.min, -5);
    const max = num(spec.max, min < 0 ? 5 : min + 10);
    const lo = Math.min(min, max - 1);
    const hi = Math.max(max, lo + 1);
    const points = (Array.isArray(spec.points) ? spec.points : [])
      .map((p) => (typeof p === 'number' ? { value: p } : p || {}))
      .filter((p) => Number.isFinite(Number(p.value)))
      .slice(0, 8);
    const probeStart = num(spec.probe, points.length ? Number(points[0].value) : 0);
    const svg = svgRoot(captionOf(spec, `Number line from ${lo} to ${hi}. Use left and right arrow keys to move the marker.`), 190);
    const pad = 44;
    const axisY = 118;
    const span = hi - lo;
    const xOf = (v) => pad + ((v - lo) / span) * (480 - pad * 2);

    // axis
    svg.appendChild(svgEl('line', { x1: pad, y1: axisY, x2: 480 - pad, y2: axisY, stroke: INK, 'stroke-width': 2.5, 'stroke-linecap': 'round' }));
    svg.appendChild(svgEl('path', { d: `M ${480 - pad} ${axisY} l -10 -6 v 12 z`, fill: INK }));

    // ticks
    const step = span <= 12 ? 1 : Math.ceil(span / 10);
    const start = Math.ceil(lo / step) * step;
    for (let v = start; v <= hi + 1e-9; v += step) {
      const x = xOf(v);
      const major = Math.abs(v) < 1e-9;
      svg.appendChild(svgEl('line', { x1: x, y1: axisY - (major ? 9 : 6), x2: x, y2: axisY + (major ? 9 : 6), stroke: major ? INK : MUTED, 'stroke-width': major ? 2 : 1.5 }));
      svg.appendChild(svgEl('text', { x, y: axisY + 28, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': major ? 700 : 500, fill: major ? INK : MUTED }, String(Math.round(v * 10) / 10)));
    }

    // fixed points
    points.forEach((p) => {
      const x = xOf(Number(p.value));
      const color = p.color === 'good' ? GOOD : p.color === 'teal' ? TEAL : ACCENT;
      svg.appendChild(svgEl('circle', { cx: x, cy: axisY, r: 7, fill: color }));
      if (p.label) {
        svg.appendChild(svgEl('text', { x, y: axisY - 22, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: INK }, shortLabel(p.label, 14)));
      }
    });

    // movable probe
    const probeX = xOf(probeStart);
    const guide = svgEl('line', { x1: probeX, y1: axisY, x2: probeX, y2: 52, stroke: ACCENT, 'stroke-width': 2, 'stroke-dasharray': '4 5' });
    svg.appendChild(guide);
    const probe = svgEl('circle', { cx: probeX, cy: axisY, r: 10, fill: ACCENT_SOFT, stroke: ACCENT, 'stroke-width': 2.5, 'class': 'vee-probe' });
    svg.appendChild(probe);
    const probeTag = svgEl('rect', { x: probeX - 30, y: 24, width: 60, height: 24, rx: 9, fill: ACCENT });
    svg.appendChild(probeTag);
    const probeText = svgEl('text', { x: probeX, y: 40, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: '#FFFDF9' }, String(probeStart));
    svg.appendChild(probeText);

    svg.setAttribute('tabindex', '0');
    let value = clamp(probeStart, lo, hi);
    const paint = () => {
      const x = xOf(value);
      guide.setAttribute('x1', x);
      guide.setAttribute('x2', x);
      probe.setAttribute('cx', x);
      probeTag.setAttribute('x', x - 30);
      probeText.setAttribute('x', x);
      probeText.textContent = String(Math.round(value * 100) / 100);
      readout.textContent = `Marker at ${Math.round(value * 100) / 100}`;
      svg.setAttribute('aria-label', `Number line from ${lo} to ${hi}. Marker at ${Math.round(value * 100) / 100}.`);
    };
    const readout = el('p', 'vee-fig-readout');
    readout.setAttribute('aria-live', 'polite');
    let dragging = false;
    const fromPointer = (event) => {
      const box = svg.getBoundingClientRect();
      const x = ((event.clientX - box.left) / box.width) * 480;
      value = clamp(lo + ((x - pad) / (480 - pad * 2)) * span, lo, hi);
      value = Math.round(value * 2) / 2;
      paint();
    };
    svg.addEventListener('pointerdown', (event) => {
      dragging = true;
      try { svg.setPointerCapture(event.pointerId); } catch (_) { /* fine */ }
      fromPointer(event);
    });
    svg.addEventListener('pointermove', (event) => { if (dragging) fromPointer(event); });
    const stop = () => { dragging = false; };
    svg.addEventListener('pointerup', stop);
    svg.addEventListener('pointercancel', stop);
    svg.addEventListener('keydown', (event) => {
      const delta = event.key === 'ArrowLeft' ? -0.5 : event.key === 'ArrowRight' ? 0.5 : 0;
      if (!delta) return;
      event.preventDefault();
      value = clamp(value + delta, lo, hi);
      paint();
    });
    paint();

    const fig = el('figure', 'vee-fig vee-fig-numberline');
    fig.appendChild(svg);
    fig.appendChild(readout);
    return fig;
  }

  // ----------------------------------------------------------------- balance
  function balance(spec) {
    const left = Object.assign({ label: 'Left side', value: 0 }, spec.left || {});
    const right = Object.assign({ label: 'Right side', value: 0 }, spec.right || {});
    let leftValue = num(left.value, 0);
    let rightValue = num(right.value, 0);
    const svg = svgRoot(captionOf(spec, 'Balance scale'), 230);
    const baseY = 208;
    // post + base
    svg.appendChild(svgEl('path', { d: `M 212 ${baseY} h 56 l -10 -16 h -36 z`, fill: INK, opacity: .9 }));
    svg.appendChild(svgEl('rect', { x: 236, y: 62, width: 8, height: 132, rx: 4, fill: INK, opacity: .9 }));

    const beamGroup = svgEl('g', { class: 'vee-bal-beam' });
    beamGroup.appendChild(svgEl('rect', { x: 86, y: 49, width: 308, height: 7, rx: 3.5, fill: INK }));
    beamGroup.appendChild(svgEl('circle', { cx: 240, cy: 52, r: 7, fill: ACCENT }));
    // strings + pans
    [[116, 'left'], [364, 'right']].forEach(([x]) => {
      beamGroup.appendChild(svgEl('line', { x1: x, y1: 54, x2: x - 34, y2: 118, stroke: MUTED, 'stroke-width': 2 }));
      beamGroup.appendChild(svgEl('line', { x1: x, y1: 54, x2: x + 34, y2: 118, stroke: MUTED, 'stroke-width': 2 }));
      beamGroup.appendChild(svgEl('path', { d: `M ${x - 44} 118 h 88 q -6 16 -44 16 q -38 0 -44 -16 z`, fill: '#FFF4E7', stroke: INK, 'stroke-width': 2 }));
    });
    svg.appendChild(beamGroup);

    const leftLabel = svgEl('text', { x: 116, y: 30, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 700, fill: INK }, shortLabel(left.label, 14));
    const rightLabel = svgEl('text', { x: 364, y: 30, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 700, fill: INK }, shortLabel(right.label, 14));
    svg.appendChild(leftLabel);
    svg.appendChild(rightLabel);
    const leftCount = svgEl('text', { x: 116, y: 156, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 600, fill: MUTED });
    const rightCount = svgEl('text', { x: 364, y: 156, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 600, fill: MUTED });
    svg.appendChild(leftCount);
    svg.appendChild(rightCount);

    const readout = el('p', 'vee-fig-readout');
    readout.setAttribute('aria-live', 'polite');

    const paint = () => {
      const diff = leftValue - rightValue;
      const angle = clamp(diff * 2.2, -9, 9);
      beamGroup.style.transform = `rotate(${angle}deg)`;
      leftCount.textContent = String(Math.round(leftValue * 100) / 100);
      rightCount.textContent = String(Math.round(rightValue * 100) / 100);
      leftLabel.textContent = shortLabel(left.label, 14);
      rightLabel.textContent = shortLabel(right.label, 14);
      if (Math.abs(diff) < 1e-9) {
        readout.textContent = 'Level. Both sides have the same value.';
        readout.style.color = GOOD;
      } else {
        const heavier = diff > 0 ? 'Left' : 'Right';
        readout.textContent = `${heavier} is heavier by ${Math.abs(Math.round(diff * 100) / 100)}. Keep both sides equal to stay level.`;
        readout.style.color = ACCENT;
      }
    };

    const controls = el('div', 'vee-fig-controls');
    const mk = (text, aria, delta, side) => {
      const btn = el('button', 'vee-fig-btn', text);
      btn.type = 'button';
      btn.setAttribute('aria-label', aria);
      btn.addEventListener('click', () => {
        if (side === 'left') leftValue = clamp(leftValue + delta, 0, 60);
        else rightValue = clamp(rightValue + delta, 0, 60);
        paint();
      });
      return btn;
    };
    controls.append(
      mk('− left', 'Remove one from the left side', -1, 'left'),
      mk('+ left', 'Add one to the left side', 1, 'left'),
      mk('− right', 'Remove one from the right side', -1, 'right'),
      mk('+ right', 'Add one to the right side', 1, 'right')
    );
    const reset = el('button', 'vee-fig-btn', 'Reset');
    reset.type = 'button';
    reset.addEventListener('click', () => {
      leftValue = num(left.value, 0);
      rightValue = num(right.value, 0);
      paint();
    });
    controls.appendChild(reset);
    paint();

    const fig = el('figure', 'vee-fig vee-fig-balance');
    fig.appendChild(svg);
    fig.appendChild(controls);
    fig.appendChild(readout);
    const cap = captionOf(spec, '');
    if (cap) fig.appendChild(el('figcaption', 'vee-fig-cap', cap));
    return fig;
  }

  // ---------------------------------------------------------------- fraction
  function fraction(spec) {
    const parts = clamp(Math.round(num(spec.parts, 4)), 1, 12);
    let filled = clamp(Math.round(num(spec.filled, 0)), 0, parts);
    const wrap = el('div', 'vee-fig-parts');
    wrap.style.gridTemplateColumns = `repeat(${parts}, minmax(0, 1fr))`;
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', `Fraction bar with ${parts} equal parts. Select a part to shade or clear it.`);
    const readout = el('p', 'vee-fig-readout');
    readout.setAttribute('aria-live', 'polite');
    const buttons = [];
    const paint = () => {
      buttons.forEach((btn, i) => {
        btn.setAttribute('aria-pressed', String(i < filled));
        btn.setAttribute('aria-label', `Part ${i + 1} of ${parts}`);
      });
      readout.textContent = filled === parts
        ? `${filled} of ${parts} shaded, one whole.`
        : filled === 0
          ? `0 of ${parts} shaded. Select a part to shade it.`
          : `${filled} of ${parts} shaded = ${filled}/${parts}.`;
    };
    for (let i = 0; i < parts; i += 1) {
      const btn = el('button');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        filled = i < filled ? i : i + 1;
        paint();
      });
      buttons.push(btn);
      wrap.appendChild(btn);
    }
    paint();
    const fig = el('figure', 'vee-fig vee-fig-fraction');
    fig.appendChild(wrap);
    fig.appendChild(readout);
    const cap = captionOf(spec, '');
    if (cap) fig.appendChild(el('figcaption', 'vee-fig-cap', cap));
    return fig;
  }

  // -------------------------------------------------------------------- bars
  function bars(spec) {
    const items = (Array.isArray(spec.items) ? spec.items : [])
      .slice(0, 8)
      .map((it) => ({ label: String((it && it.label) || ''), value: Math.max(0, num(it && it.value, 0)) }));
    if (!items.length) return null;
    const unit = spec.unit ? String(spec.unit) : '';
    const svg = svgRoot(captionOf(spec, 'Bar chart'), 210);
    const top = 26;
    const base = 160;
    const chartH = base - top;
    const max = Math.max(...items.map((it) => it.value), 1);
    const slot = 430 / items.length;
    const bw = clamp(slot * 0.56, 14, 64);
    const readout = el('p', 'vee-fig-readout');
    readout.setAttribute('aria-live', 'polite');
    readout.textContent = 'Select a bar to read its value.';
    // baseline
    svg.appendChild(svgEl('line', { x1: 25, y1: base, x2: 455, y2: base, stroke: LINE, 'stroke-width': 2 }));
    items.forEach((it, i) => {
      const x = 25 + slot * i + (slot - bw) / 2;
      const h = Math.max(3, (it.value / max) * chartH);
      const y = base - h;
      const bar = svgEl('rect', {
        x, y, width: bw, height: h, rx: Math.min(8, bw / 2),
        fill: ACCENT, class: 'vee-bar', tabindex: '0', role: 'button',
        'aria-label': `${it.label}: ${it.value}${unit ? ' ' + unit : ''}`
      });
      bar.style.animationDelay = `${i * 55}ms`;
      const baseFill = i % 2 ? '#DD9464' : ACCENT;
      bar.setAttribute('fill', baseFill);
      const choose = () => {
        svg.querySelectorAll('.vee-bar').forEach((b) => { b.classList.remove('is-on'); b.setAttribute('fill', b.dataset.base || ACCENT); });
        bar.classList.add('is-on');
        bar.setAttribute('fill', ACCENT);
        readout.textContent = `${it.label}: ${it.value}${unit ? ' ' + unit : ''}`;
      };
      bar.dataset.base = baseFill;
      bar.addEventListener('click', choose);
      bar.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); }
      });
      svg.appendChild(bar);
      svg.appendChild(svgEl('text', { x: x + bw / 2, y: y - 8, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: INK }, `${it.value}${unit ? ' ' + unit : ''}`));
      svg.appendChild(svgEl('text', { x: x + bw / 2, y: base + 22, 'text-anchor': 'middle', 'font-size': 12.5, fill: MUTED }, shortLabel(it.label, 11)));
    });
    const fig = el('figure', 'vee-fig vee-fig-bars');
    fig.appendChild(svg);
    fig.appendChild(readout);
    const cap = captionOf(spec, '');
    if (cap) fig.appendChild(el('figcaption', 'vee-fig-cap', cap));
    return fig;
  }

  // -------------------------------------------------------------------- plot
  function plot(spec) {
    const m = num(spec.m, 1);
    const b = num(spec.b, 0);
    const xMinRange = num(spec.xMin, -5);
    const xMaxRange = num(spec.xMax, 5);
    const lo = Math.min(xMinRange, xMaxRange - 1);
    const hi = Math.max(xMaxRange, lo + 1);
    const ys = [m * lo + b, m * hi + b, 0];
    let yLo = Math.min(...ys);
    let yHi = Math.max(...ys);
    if (yHi - yLo < 2) { yHi += 1; yLo -= 1; }
    const yPad = (yHi - yLo) * 0.18;
    yLo -= yPad;
    yHi += yPad;
    const L = 48, R = 456, T = 18, B = 196;
    const X = (x) => L + ((x - lo) / (hi - lo)) * (R - L);
    const Y = (y) => B - ((y - yLo) / (yHi - yLo)) * (B - T);
    const svg = svgRoot(captionOf(spec, `Graph of ${spec.label || 'y = ' + m + 'x + ' + (b >= 0 ? '+ ' : '- ') + Math.abs(b)}`), 232);

    // grid at nice steps
    const xStep = Math.max(1, Math.round((hi - lo) / 10));
    const ySpan = yHi - yLo;
    const yStep = ySpan <= 8 ? 1 : ySpan <= 16 ? 2 : Math.ceil(ySpan / 8);
    for (let x = Math.ceil(lo / xStep) * xStep; x <= hi + 1e-9; x += xStep) {
      svg.appendChild(svgEl('line', { x1: X(x), y1: T, x2: X(x), y2: B, stroke: GRID, 'stroke-width': 1 }));
      if (x % (xStep * 2) === 0 || x === 0) svg.appendChild(svgEl('text', { x: X(x), y: B + 18, 'text-anchor': 'middle', 'font-size': 11.5, fill: MUTED }, String(Math.round(x * 10) / 10)));
    }
    for (let y = Math.ceil(yLo / yStep) * yStep; y <= yHi + 1e-9; y += yStep) {
      svg.appendChild(svgEl('line', { x1: L, y1: Y(y), x2: R, y2: Y(y), stroke: GRID, 'stroke-width': 1 }));
      if (Math.abs(y) > 1e-9 && Math.abs(y) <= 20) svg.appendChild(svgEl('text', { x: L - 8, y: Y(y) + 4, 'text-anchor': 'end', 'font-size': 11.5, fill: MUTED }, String(Math.round(y * 10) / 10)));
    }
    // axes
    if (lo <= 0 && hi >= 0) svg.appendChild(svgEl('line', { x1: X(0), y1: T, x2: X(0), y2: B, stroke: MUTED, 'stroke-width': 1.6 }));
    if (yLo <= 0 && yHi >= 0) svg.appendChild(svgEl('line', { x1: L, y1: Y(0), x2: R, y2: Y(0), stroke: MUTED, 'stroke-width': 1.6 }));

    // the line
    svg.appendChild(svgEl('line', { x1: X(lo), y1: Y(m * lo + b), x2: X(hi), y2: Y(m * hi + b), stroke: ACCENT, 'stroke-width': 3.5, 'stroke-linecap': 'round' }));
    // sliding point
    const startX = clamp(num(spec.x, 0), lo, hi);
    const vLine = svgEl('line', { x1: X(startX), y1: Y(m * startX + b), x2: X(startX), y2: Y(0) >= T && Y(0) <= B ? Y(0) : B, stroke: ACCENT, 'stroke-width': 1.6, 'stroke-dasharray': '4 5' });
    const hLine = svgEl('line', { x1: X(startX), y1: Y(m * startX + b), x2: X(0) >= L && X(0) <= R ? X(0) : L, y2: Y(m * startX + b), stroke: ACCENT, 'stroke-width': 1.6, 'stroke-dasharray': '4 5' });
    const dot = svgEl('circle', { cx: X(startX), cy: Y(m * startX + b), r: 7.5, fill: ACCENT, stroke: CARD, 'stroke-width': 2.5, class: 'vee-dot' });
    svg.append(vLine, hLine, dot);

    const label = spec.label || `y = ${m}x ${b >= 0 ? '+ ' + b : '- ' + Math.abs(b)}`;
    const readout = el('p', 'vee-fig-readout');
    readout.setAttribute('aria-live', 'polite');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'vee-fig-slider';
    slider.min = String(lo);
    slider.max = String(hi);
    slider.step = '0.5';
    slider.value = String(startX);
    slider.setAttribute('aria-label', `Move x along the line ${label}`);
    const paint = () => {
      const x = Number(slider.value);
      const y = m * x + b;
      vLine.setAttribute('x2', X(x));
      vLine.setAttribute('y2', Y(y));
      hLine.setAttribute('x1', X(x));
      hLine.setAttribute('x2', X(x));
      hLine.setAttribute('y1', Y(y));
      hLine.setAttribute('y2', Y(y));
      dot.setAttribute('cx', X(x));
      dot.setAttribute('cy', Y(y));
      const yText = Math.round(y * 100) / 100;
      readout.textContent = `${label} · at x = ${x}, y = ${yText}`;
    };
    slider.addEventListener('input', paint);
    paint();

    const controls = el('div', 'vee-fig-controls');
    controls.appendChild(slider);
    const fig = el('figure', 'vee-fig vee-fig-plot');
    fig.appendChild(svg);
    fig.appendChild(controls);
    fig.appendChild(readout);
    const cap = captionOf(spec, '');
    if (cap) fig.appendChild(el('figcaption', 'vee-fig-cap', cap));
    return fig;
  }

  // -------------------------------------------------------------- area model
  function grid(spec) {
    const cols = (Array.isArray(spec.colLabels) ? spec.colLabels : []).map(String);
    const rows = (Array.isArray(spec.rowLabels) ? spec.rowLabels : []).map(String);
    if (!rows.length || !cols.length) return null;
    const cells = Array.isArray(spec.cells) ? spec.cells.map(String) : [];
    const wrap = el('div', 'vee-fig-grid');
    wrap.style.gridTemplateColumns = `minmax(44px, auto) repeat(${cols.length}, minmax(0, 1fr))`;
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Area model grid. Select a cell to see its product.');
    wrap.appendChild(el('span', 'vee-grid-head vee-grid-corner'));
    cols.forEach((c) => wrap.appendChild(el('span', 'vee-grid-head', c)));
    const readout = el('p', 'vee-fig-readout');
    readout.setAttribute('aria-live', 'polite');
    readout.textContent = 'Select a cell to see the two terms it multiplies.';
    const btns = [];
    rows.forEach((r, i) => {
      wrap.appendChild(el('span', 'vee-grid-head', r));
      cols.forEach((c, j) => {
        const idx = i * cols.length + j;
        const btn = el('button', null, cells[idx] != null ? cells[idx] : '');
        btn.type = 'button';
        btn.setAttribute('aria-label', `${r} times ${c}${cells[idx] != null ? ' equals ' + cells[idx] : ''}`);
        btn.addEventListener('click', () => {
          btns.forEach((other) => other.classList.remove('is-on'));
          btn.classList.add('is-on');
          readout.textContent = `${r} × ${c} = ${cells[idx] != null ? cells[idx] : '?'}`;
        });
        btns.push(btn);
        wrap.appendChild(btn);
      });
    });
    const fig = el('figure', 'vee-fig vee-fig-grid');
    fig.appendChild(wrap);
    fig.appendChild(readout);
    const cap = captionOf(spec, '');
    if (cap) fig.appendChild(el('figcaption', 'vee-fig-cap', cap));
    return fig;
  }

  // -------------------------------------------------------------------- flow
  function flow(spec) {
    const steps = (Array.isArray(spec.steps) ? spec.steps : [])
      .map((s) => (typeof s === 'string' ? s : s && (s.label || s.text)))
      .filter(Boolean)
      .slice(0, 6);
    if (!steps.length) return null;
    const list = el('ol', 'vee-fig-flow');
    list.setAttribute('aria-label', captionOf(spec, 'Step by step'));
    let current = null;
    steps.forEach((step, i) => {
      const li = el('li');
      li.tabIndex = 0;
      li.appendChild(el('span', 'vee-flow-n', String(i + 1)));
      li.appendChild(el('span', 'vee-flow-text', String(step)));
      const on = () => {
        if (current) current.classList.remove('is-on');
        li.classList.add('is-on');
        current = li;
      };
      li.addEventListener('click', on);
      li.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); on(); }
      });
      list.appendChild(li);
    });
    const fig = el('figure', 'vee-fig vee-fig-flow');
    fig.appendChild(list);
    const cap = captionOf(spec, '');
    if (cap) fig.appendChild(el('figcaption', 'vee-fig-cap', cap));
    return fig;
  }

  const MAKERS = {
    number_line: numberLine,
    balance,
    fraction,
    bars,
    plot,
    grid,
    flow
  };

  /** Parse the body of a diagram fence. Tolerates surrounding prose. */
  function parse(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    if (a === -1 || b === -1 || b <= a) return null;
    try {
      const obj = JSON.parse(raw.slice(a, b + 1));
      return obj && typeof obj === 'object' ? obj : null;
    } catch (_) {
      return null;
    }
  }

  /** Build a figure from a parsed spec. Never throws. */
  function render(spec) {
    try {
      if (!spec || typeof spec !== 'object') return null;
      const type = String(spec.type || '').trim().toLowerCase();
      const make = MAKERS[type];
      if (!make) return null;
      if (!document.getElementById('vee-diagram-css')) installStyles();
      const fig = make(spec);
      if (!fig) return null;
      fig.setAttribute('data-vee-diagram', type);
      return fig;
    } catch (_) {
      return null;
    }
  }

  global.VeeDiagram = { render, parse, types: TYPES };
})(window);
