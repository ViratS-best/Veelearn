/**
 * Vee: the study buddy as a rig.
 *
 * Vee is a character, not a chat box. She has a face, a name and a voice, and
 * every move has a cause:
 *   1. her eyes follow the pointer and the thing she is explaining
 *   2. she walks to the nearest free spot beside what she points at
 *   3. a pointer stroke draws from her hand to the exact words, with a ring
 *      on the target, then fades
 *   4. her speech bubble has her name, types its words while her mouth moves,
 *      and follows her if she walks again
 *   5. she reacts: a hop and a cheer when the learner is right, a small droop
 *      and a think when they are not
 *   6. she never covers the answer options, and can be dragged out of the way
 *
 * One rAF loop for the whole character. Rects are refreshed while the page is
 * live; the pointermove handler only writes two numbers. Everything degrades to
 * a static pose under prefers-reduced-motion or on low-core devices.
 */
(function (global) {
  'use strict';

  const R_MAX = 9; // rig units of pupil travel inside the iris
  const FAR = 620; // px at which pupils are fully deflected (eye-relative)
  const BOB_MS = 3000; // idle bob period
  const IDLE_DRIFT_MS = 14000;
  const DRAG_KEY = 'veelearnMascotPos';
  const DRAG_SLOP = 4; // px before a press counts as a drag, not a click
  const WALK_MS = 440;

  const MOUTH = {
    idle: 'M54 61.5 Q64 68 74 61.5',
    happy: 'M52 59 Q64 76 76 59 Q64 68 52 59',
    thinking: 'M55 64 q4 -2.5 9 0 q4 2.5 9 0',
    oops: 'M53 66 h22',
    sleepy: 'M54 65.5 q10 3.5 20 0',
    talking: 'M53 60 Q64 74 75 60 Q64 66 53 60',
    // 'cheer' is the goal pose: same open smile, both arms up, a hop
    cheer: 'M50 58 Q64 78 78 58 Q64 66 50 58',
    // 'pointing' keeps a small open mouth so the state is not silently 'idle'
    pointing: 'M54 61 Q64 71 74 61 Q64 66 54 61',
    // 'writing': concentrating, mouth closed and level
    writing: 'M55 63 h18'
  };

  const prefersReduced = () =>
    typeof global.matchMedia === 'function' && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Read the live setting so a change mid-session takes effect at the next move.
  const reducedNow = () => state.reduced || state.fallback || prefersReduced();

  const lowEnd = () => (global.navigator && global.navigator.hardwareConcurrency ? global.navigator.hardwareConcurrency <= 4 : false);

  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  /**
   * Pupil offset for a cursor at (x,y) relative to the eye centre.
   * Exported shape is pure so it can be tested without a DOM.
   */
  function pupilOffset(x, y, eyeCx, eyeCy, maxTravel) {
    const dx = x - eyeCx;
    const dy = y - eyeCy;
    const d = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, d / FAR) * (maxTravel || R_MAX);
    return { x: (dx / d) * k, y: (dy / d) * k };
  }

  /** Frame-rate independent ease factor (~120 ms settle at 60 fps). */
  function easeFactor(dt) {
    return 1 - Math.pow(0.001, Math.max(0, Math.min(dt, 0.2)));
  }

  /**
   * Where the raised pencil hand starts, in stage pixels. The pointing arm
   * rotates about its shoulder, so this matches the rotated pencil tip and
   * mirrors with Vee when she faces left. Pure so it can be tested offline.
   */
  function handPoint(dockX, dockY, size, flip) {
    const s = Number(size) || 72;
    return {
      x: dockX + s * (flip === -1 ? 0.03 : 0.97),
      y: dockY + s * 0.68
    };
  }

  /**
   * Pick the point inside a target box that a tutor would indicate. Compact
   * controls get their centre; wide blocks and long paragraphs get the upper
   * left third, where the first line or worked step actually sits.
   */
  function pointerAim(rect, stage) {
    const left = rect.left - stage.left;
    const top = rect.top - stage.top;
    const wide = rect.width > 420;
    const tall = rect.height > 160;
    const nx = left + rect.width * (wide ? 0.34 : 0.5);
    const ny = top + rect.height * (tall ? 0.24 : 0.5);
    const maxX = Math.max(10, stage.width - 10);
    const maxY = Math.max(10, stage.height - 10);
    return { x: clamp(nx, 10, maxX), y: clamp(ny, 10, maxY) };
  }

  const state = {
    ready: false,
    host: null,
    dock: null,
    bobEl: null,
    svg: null,
    mood: 'idle',
    root: null,
    parts: {},
    pointer: { x: 0, y: 0, t: 0 },
    voice: null,
    stopVoice: null,
    pupils: { l: { x: 0, y: 0 }, r: { x: 0, y: 0 } },
    target: { x: 0, y: 0 }, // dock position (px, relative to stage)
    targetFlip: 1,
    rects: { l: null, r: null, stage: null },
    rectsDirty: false,
    raf: null,
    last: 0,
    lastNarration: performance.now(),
    rectsAt: 0,
    manual: false, // the learner placed Vee here: the tutor stops moving her
    dragging: false,
    dragAt: 0,
    bubbleEl: null,
    bubbleTimer: null,
    bubbleTypeTimer: null,
    resolveBubble: null,
    bubbleText: '',
    blinkAt: 0,
    reduced: false,
    fallback: false,
    reducedMQ: null,
    onReduced: null,
    lite: false,
    onMove: null,
    onScroll: null,
    onResize: null,
    resizeTimer: null,
    walkTimer: null,
    waveTimer: null,
    pointerSvg: null,
    pointerPath: null,
    pointerRing: null,
    pointerGlow: null,
    pointerFlow: null,
    pointerHalo: null,
    pointerGrad: null,
    pointerFade: null,
    pointerStart: null,
    lastAnchor: null,
    placement: null,
    aim: null
  };

  // ------------------------------------------------------------------ helpers
  function q(sel) {
    return sel && typeof sel === 'string' ? document.querySelector(sel) : sel;
  }

  function stageRect() {
    const host = state.host && state.host.getBoundingClientRect && state.host.getBoundingClientRect();
    if (host && host.width > 0) return host;
    const stage = document.querySelector('.sx-stage') || document.body;
    return stage.getBoundingClientRect();
  }

  function invalidate() {
    state.rectsDirty = true;
  }

  // ------------------------------------------------------- remembered drag
  function storedPos() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(DRAG_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Number.isFinite(parsed.fx) || !Number.isFinite(parsed.fy)) return null;
      return { fx: clamp(parsed.fx, 0, 1), fy: clamp(parsed.fy, 0, 1) };
    } catch (_) {
      return null;
    }
  }

  /** Fractions of the stage, so a split-screen window still finds Vee. */
  function rememberPos(x, y, stage) {
    try {
      if (!global.localStorage) return;
      global.localStorage.setItem(
        DRAG_KEY,
        JSON.stringify({ fx: stage.width ? x / stage.width : 0, fy: stage.height ? y / stage.height : 0 })
      );
    } catch (_) {
      /* private mode: the drag still holds for this page */
    }
  }

  function forgetPos() {
    try {
      if (global.localStorage) global.localStorage.removeItem(DRAG_KEY);
    } catch (_) {
      /* nothing to clear */
    }
  }

  function restorePos(stage) {
    const saved = storedPos();
    if (!saved) return null;
    const size = mascotSize();
    return {
      x: clamp(saved.fx * stage.width, 8, Math.max(8, stage.width - size - 8)),
      y: clamp(saved.fy * stage.height, 8, Math.max(8, stage.height - size - 8))
    };
  }

  /** Move the dock to an exact spot, without asking where an anchor is. */
  function setDock(x, y, flip, instant, ms) {
    if (!state.dock) return;
    state.target = { x, y };
    if (flip) state.targetFlip = flip;
    const dur = Math.max(0, Number(ms) || WALK_MS);
    state.dock.style.transition =
      instant || reducedNow() ? 'none' : `transform ${dur}ms cubic-bezier(.22,.68,.12,1)`;
    state.dock.style.transform = `translate(${x}px, ${y}px)`;
    state.dock.classList.toggle('is-flipped', state.targetFlip === -1);
    if (state.bubbleEl && !state.bubbleEl.hidden) placeBubble();
  }

  /**
   * Drag Vee out of the way. A press only becomes a drag after a few pixels, so
   * the click that opens help still works; once dragged, the tutor stops moving
   * Vee and the spot is remembered across sessions.
   */
  function enableDrag(dock) {
    let start = null;

    dock.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const rect = dock.getBoundingClientRect();
      const stage = stageRect();
      start = { px: e.clientX, py: e.clientY, x: rect.left - stage.left, y: rect.top - stage.top, moved: false };
      state.dragging = true;
      dock.classList.add('is-dragging');
      dock.style.transition = 'none';
      try {
        dock.setPointerCapture(e.pointerId);
      } catch (_) {
        /* capture is a nicety: the drag still works without it */
      }
    });

    dock.addEventListener('pointermove', (e) => {
      if (!start || !state.dragging) return;
      const dx = e.clientX - start.px;
      const dy = e.clientY - start.py;
      if (!start.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
      start.moved = true;
      const stage = state.rects.stage || stageRect();
      const size = mascotSize();
      const x = clamp(start.x + dx, 8, Math.max(8, stage.width - size - 8));
      const y = clamp(start.y + dy, 8, Math.max(8, stage.height - size - 8));
      state.manual = true;
      state.target = { x, y };
      dock.style.transform = `translate(${x}px, ${y}px)`;
      if (state.bubbleEl && !state.bubbleEl.hidden) placeBubble();
    });

    const finish = () => {
      if (!start) return;
      const moved = start.moved;
      start = null;
      state.dragging = false;
      dock.classList.remove('is-dragging');
      if (!moved) return;
      state.dragAt = Date.now();
      state.lastNarration = Date.now();
      rememberPos(state.target.x, state.target.y, state.rects.stage || stageRect());
      hidePointer();
      hideBubble();
    };
    dock.addEventListener('pointerup', finish);
    dock.addEventListener('pointercancel', finish);
  }

  /** Hand the position back to the page: Vee follows the lesson again. */
  function resetPosition() {
    forgetPos();
    state.manual = false;
    state.dragAt = 0;
    if (state.lastAnchor) moveTo(state.lastAnchor, state.placement);
    else park();
  }

  function readRects() {
    const stage = stageRect();
    state.rects.stage = stage;
    // Anchor on the eye (the white sclera), not the pupil: the pupil moves as it
    // looks, so measuring it feeds its own offset back into the aim.
    const l = state.parts.eyeL && state.parts.eyeL.getBoundingClientRect();
    const r = state.parts.eyeR && state.parts.eyeR.getBoundingClientRect();
    state.rects.l = l && l.width ? l : null;
    state.rects.r = r && r.width ? r : null;
    const target = state.lastAnchor;
    const anchor = target && target.isConnected && target.getClientRects().length ? target.getBoundingClientRect() : null;
    state.aim = anchor ? { x: anchor.left + anchor.width / 2, y: anchor.top + anchor.height / 2 } : null;
    state.rectsDirty = false;
  }

  // -------------------------------------------------------------------- moods
  function setMood(name) {
    if (!state.ready) {
      state.mood = name;
      return;
    }
    const mood = MOUTH[name] ? name : 'idle';
    state.mood = mood;
    if (mood !== 'cheer') state.dock.classList.remove('is-dancing');
    if (!state.root) return;

    state.root.setAttribute('data-mood', mood);
    state.dock.setAttribute('data-vee-mood', mood);

    const mouth = state.parts.mouth;
    if (mouth) mouth.setAttribute('d', MOUTH[mood]);

    const happy = mood === 'happy' || mood === 'cheer';
    if (state.parts.smileL) state.parts.smileL.style.opacity = happy ? '1' : '0';
    if (state.parts.smileR) state.parts.smileR.style.opacity = happy ? '1' : '0';
    if (state.parts.eyeL) state.parts.eyeL.style.opacity = happy ? '0' : '1';
    if (state.parts.eyeR) state.parts.eyeR.style.opacity = happy ? '0' : '1';
    if (state.parts.pupilL) state.parts.pupilL.style.opacity = happy ? '0' : '1';
    if (state.parts.pupilR) state.parts.pupilR.style.opacity = happy ? '0' : '1';

    // brows: an oops tilt, a thinking raise, a neutral arch
    // CSS transforms need degrees: the SVG `rotate(a x y)` form is silently dropped.
    const brow = { oops: ['rotate(9deg)', 'rotate(-9deg)'], thinking: ['rotate(-8deg)', 'rotate(4deg)'] }[mood] || [
      'rotate(0deg)',
      'rotate(0deg)'
    ];
    if (state.parts.browL) state.parts.browL.style.transform = brow[0];
    if (state.parts.browR) state.parts.browR.style.transform = brow[1];

    // arms: up for cheer, out for pointing, tucked otherwise
    const armL = { cheer: 'rotate(78deg)', happy: 'rotate(24deg)' }[mood] || 'rotate(0deg)';
    const armR = { cheer: 'rotate(-78deg)', happy: 'rotate(-16deg)', pointing: 'rotate(-68deg)', writing: 'rotate(-34deg)' }[mood] || 'rotate(0deg)';
    if (state.parts.armL) state.parts.armL.style.transform = armL;
    if (state.parts.armR) state.parts.armR.style.transform = armR;

    if (mood === 'cheer' && !reducedNow()) {
      state.dock.classList.remove('is-dancing');
      void state.dock.offsetWidth;
      state.dock.classList.add('is-dancing');
    }
  }

  // ------------------------------------------------------------------- hop(s)
  function hop() {
    const body = state.parts.body;
    if (!body || reducedNow()) return;
    body.classList.remove('rig-hop');
    // reflow so the animation can restart
    void body.getBoundingClientRect();
    body.classList.add('rig-hop');
    setTimeout(() => body.classList.remove('rig-hop'), 520);
  }

  /** A small hello: open smile, one wave, a hop, then back to idle. */
  function greet() {
    if (!state.ready) return;
    setMood('happy');
    hop();
    if (!reducedNow()) {
      state.dock.classList.remove('is-waving');
      void state.dock.offsetWidth;
      state.dock.classList.add('is-waving');
    }
    clearTimeout(state.waveTimer);
    state.waveTimer = setTimeout(() => {
      state.dock.classList.remove('is-waving');
      if (state.mood === 'happy') setMood('idle');
    }, 1400);
  }

  /** A short body reaction, used by grading: 'right' cheers, 'wrong' droops. */
  function react(kind) {
    if (!state.ready) return;
    if (kind === 'right') {
      setMood('cheer');
      hop();
      return;
    }
    if (kind === 'wrong') {
      setMood('oops');
      if (!reducedNow()) {
        state.dock.classList.remove('is-drooping');
        void state.dock.offsetWidth;
        state.dock.classList.add('is-drooping');
        setTimeout(() => state.dock.classList.remove('is-drooping'), 700);
      }
      return;
    }
    if (kind === 'think') setMood('thinking');
    if (kind === 'point') setMood('pointing');
  }

  // -------------------------------------------------------------- movement
  function mascotSize() {
    return state.dock.offsetWidth || 72;
  }

  function homePosition(stage) {
    return { x: Math.max(8, stage.width - mascotSize() - 8), y: 8 };
  }

  function overlaps(a, b, pad) {
    const p = pad || 0;
    return !(a.x + a.w + p <= b.x || b.x + b.w + p <= a.x || a.y + a.h + p <= b.y || b.y + b.h + p <= a.y);
  }

  /**
   * Pick where Vee stands so she is beside the target, never on top of it, and
   * inside the stage. The card reserves a right-hand gutter on wide screens, so
   * that is tried first; on narrow screens the nearest free side wins.
   */
  function pickSpot(target, stage, size) {
    const s = { x: 0, y: 0, w: stage.width, h: stage.height };
    const t = {
      x: target.left - stage.left,
      y: target.top - stage.top,
      w: target.width,
      h: target.height
    };
    const margin = 8;
    const maxX = Math.max(margin, s.w - size - margin);
    const maxY = Math.max(margin, s.h - size - margin);
    const centerY = t.y + t.h / 2;
    const options = q('#sx-options');
    let optionsBox = null;
    if (options && !options.hidden && options.getClientRects && options.getClientRects().length) {
      const r = options.getBoundingClientRect();
      const insideOptions = target.closest && target.closest('#sx-options');
      if (!insideOptions) optionsBox = { x: r.left - stage.left, y: r.top - stage.top, w: r.width, h: r.height };
    }
    const candidates = [
      { x: s.w - size - margin, y: centerY - size / 2 },
      { x: t.x + t.w + 14, y: centerY - size / 2 },
      { x: t.x - size - 14, y: centerY - size / 2 },
      { x: t.x + t.w / 2 - size / 2, y: t.y - size - 10 },
      { x: t.x + t.w / 2 - size / 2, y: t.y + t.h + 10 }
    ];
    for (const c of candidates) {
      if (c.x < margin - 0.5 || c.y < margin - 0.5 || c.x > maxX + 0.5 || c.y > maxY + 0.5) continue;
      const box = { x: c.x, y: c.y, w: size, h: size };
      if (overlaps(box, t, 6)) continue;
      if (optionsBox && overlaps(box, optionsBox, 4)) continue;
      return { x: clamp(c.x, margin, maxX), y: clamp(c.y, margin, maxY) };
    }
    return null;
  }

  function moveTo(anchorEl, opts = {}) {
    if (!state.ready) return Promise.resolve();
    const target = q(anchorEl);
    if (!target || !target.isConnected || !target.getClientRects().length) return Promise.resolve();

    state.lastAnchor = target;
    state.placement = { near: opts.near };
    state.lastNarration = performance.now();
    invalidate();

    const stage = stageRect();
    const size = mascotSize();
    const anchor = target.getBoundingClientRect();
    const spot = pickSpot(anchor, stage, size);
    const fallback = homePosition(stage);
    const dest = spot || fallback;
    const dockCenter = dest.x + size / 2;
    // Face the thing being explained: arm on the side nearest the target.
    const flip = anchor.left + anchor.width / 2 >= stage.left + dockCenter ? 1 : -1;

    if (state.manual || state.dragging) {
      state.targetFlip = flip;
      if (state.dock) state.dock.classList.toggle('is-flipped', flip === -1);
      return Promise.resolve();
    }

    const dist = Math.hypot(dest.x - state.target.x, dest.y - state.target.y);
    const moved = dist > 10;
    // Longer walks glide longer; the pointer waits for her to arrive so the ink
    // starts at the hand instead of chasing her across the stage.
    const walkMs = moved ? Math.round(clamp(320 + dist * 0.28, 340, 620)) : 0;
    if (moved && !opts.instant && !reducedNow()) {
      if (dist > 48) hop();
      clearTimeout(state.walkTimer);
      state.dock.style.setProperty('--vee-walk-ms', `${walkMs}ms`);
      state.dock.classList.add('is-walking');
      state.walkTimer = setTimeout(() => state.dock.classList.remove('is-walking'), walkMs + 70);
    }
    setDock(dest.x, dest.y, flip, opts.instant, walkMs);
    return opts.instant || reducedNow()
      ? Promise.resolve()
      : new Promise((resolve) => setTimeout(resolve, moved ? walkMs : 160));
  }

  // --------------------------------------------------------------- pointer ink
  function svgEl(name, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    if (attrs) Object.keys(attrs).forEach((key) => node.setAttribute(key, attrs[key]));
    return node;
  }

  /**
   * Vee's pointer ink: a warm four-stop gradient stroke, a soft under-glow, a
   * travelling highlight, and a gradient ring with a halo on the destination.
   * The gradient coordinates are set per stroke from hand to target.
   */
  function ensurePointer() {
    if (state.pointerSvg || !state.host) return;
    const svg = svgEl('svg', { class: 'vee-pointer', 'aria-hidden': 'true', focusable: 'false' });
    if (state.lite) svg.classList.add('is-lite');
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', {
      id: 'veePointerGrad',
      gradientUnits: 'userSpaceOnUse',
      x1: '0',
      y1: '0',
      x2: '100',
      y2: '100'
    });
    [
      ['0%', '#F97316'],
      ['38%', '#FBBF24'],
      ['72%', '#F472B6'],
      ['100%', '#A78BFA']
    ].forEach(([offset, color]) => grad.appendChild(svgEl('stop', { offset, 'stop-color': color })));
    const haloGrad = svgEl('radialGradient', { id: 'veePointerHalo', cx: '50%', cy: '50%', r: '50%' });
    haloGrad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#FBBF24', 'stop-opacity': '0.55' }));
    haloGrad.appendChild(svgEl('stop', { offset: '55%', 'stop-color': '#F472B6', 'stop-opacity': '0.2' }));
    haloGrad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#F472B6', 'stop-opacity': '0' }));
    const blur = svgEl('filter', { id: 'veePointerBlur', x: '-30%', y: '-30%', width: '160%', height: '160%' });
    blur.appendChild(svgEl('feGaussianBlur', { stdDeviation: '3.4' }));
    defs.append(grad, haloGrad, blur);

    const halo = svgEl('circle', { class: 'vee-pointer-halo', r: '26' });
    const glow = svgEl('path', { class: 'vee-pointer-glow', filter: 'url(#veePointerBlur)' });
    const path = svgEl('path', { class: 'vee-pointer-line' });
    const flow = svgEl('path', { class: 'vee-pointer-flow' });
    const ring = svgEl('circle', { class: 'vee-pointer-ring', r: '11' });
    svg.append(defs, halo, glow, path, flow, ring);
    state.host.appendChild(svg);
    state.pointerSvg = svg;
    state.pointerPath = path;
    state.pointerRing = ring;
    state.pointerGlow = glow;
    state.pointerFlow = flow;
    state.pointerHalo = halo;
    state.pointerGrad = grad;
  }

  function hidePointer() {
    clearTimeout(state.pointerFade);
    if (!state.pointerSvg) return;
    state.pointerSvg.classList.remove('is-in', 'is-out');
  }

  /** Draw a curved gradient stroke from Vee's pointing hand to the target, then fade. */
  function drawPointer(target) {
    if (!state.ready || !state.dock || !state.pointerPath) return;
    const stage = stageRect();
    const size = mascotSize();
    const rect = target.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const hand = handPoint(state.target.x, state.target.y, size, state.targetFlip);
    const handX = hand.x;
    const handY = hand.y;
    const aim = pointerAim(rect, stage);
    const txClamped = aim.x;
    const ty = aim.y;
    const distance = Math.hypot(txClamped - handX, ty - handY);
    if (distance < 18) return;
    // A gentle arc: the control point lifts above the straight line.
    const mx = (handX + txClamped) / 2;
    const my = (handY + ty) / 2;
    const lift = clamp(distance * 0.18, 12, 56);
    const cy = my - lift;
    const d = `M ${handX.toFixed(1)} ${handY.toFixed(1)} Q ${mx.toFixed(1)} ${cy.toFixed(1)} ${txClamped.toFixed(1)} ${ty.toFixed(1)}`;
    [state.pointerPath, state.pointerGlow, state.pointerFlow].forEach((path) => {
      if (path) path.setAttribute('d', d);
    });
    if (state.pointerGrad) {
      state.pointerGrad.setAttribute('x1', handX.toFixed(1));
      state.pointerGrad.setAttribute('y1', handY.toFixed(1));
      state.pointerGrad.setAttribute('x2', txClamped.toFixed(1));
      state.pointerGrad.setAttribute('y2', ty.toFixed(1));
    }
    [state.pointerRing, state.pointerHalo].forEach((node) => {
      if (!node) return;
      node.setAttribute('cx', txClamped);
      node.setAttribute('cy', ty);
    });
    state.pointerStart = { x: handX, y: handY };
    state.pointerSvg.classList.remove('is-out');
    state.pointerSvg.classList.add('is-in');
    if (state.pointerPath.getTotalLength) {
      const len = state.pointerPath.getTotalLength();
      [state.pointerPath, state.pointerGlow].forEach((path) => {
        if (!path) return;
        path.style.strokeDasharray = String(len);
        if (reducedNow()) {
          path.style.strokeDashoffset = '0';
        } else {
          path.style.transition = 'none';
          path.style.strokeDashoffset = String(len);
          void path.getBoundingClientRect();
          path.style.transition = 'stroke-dashoffset 460ms cubic-bezier(.22,.8,.2,1)';
          path.style.strokeDashoffset = '0';
        }
      });
    }
    clearTimeout(state.pointerFade);
    state.pointerFade = setTimeout(() => {
      if (state.pointerSvg) state.pointerSvg.classList.add('is-out');
    }, reducedNow() ? 1400 : 3600);
  }

  // --------------------------------------------------------------- bubble
  function placeBubble() {
    const bubble = state.bubbleEl;
    if (!bubble) return;
    const stage = stageRect();
    const size = mascotSize();
    const bw = bubble.offsetWidth || 220;
    const bh = bubble.offsetHeight || 64;
    const dockCx = state.target.x + size / 2;
    // Prefer above-right of Vee, flip side if it would leave the stage.
    let left = state.targetFlip === 1 ? state.target.x + size * 0.55 : state.target.x - bw + size * 0.45;
    left = clamp(left, 8, Math.max(8, stage.width - bw - 8));
    let top = state.target.y - bh - 12;
    let side = 'top';
    if (top < 6) {
      top = state.target.y + size + 8;
      side = 'bottom';
    }
    top = clamp(top, 6, Math.max(6, stage.height - bh - 6));
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
    bubble.style.setProperty('--vee-bubble-tail', `${clamp(dockCx - left - 10, 18, bw - 34)}px`);
    bubble.dataset.side = side;
  }

  /**
   * Say a line in Vee's bubble: her name above, words typed out while her
   * mouth moves, the bubble anchored to her and held long enough to read.
   */
  function say(text, ms, opts) {
    if (!state.ready) return Promise.resolve();
    const clean = String(text == null ? '' : text).trim();
    if (!clean) return Promise.resolve();
    const options = opts || {};

    // 140 chars per bubble, per the spec; longer copy is split, never truncated.
    const chunks = [];
    let rest = clean;
    while (rest.length > 150) {
      const cut = rest.lastIndexOf(' ', 150);
      chunks.push(rest.slice(0, cut > 50 ? cut : 150));
      rest = rest.slice(cut > 50 ? cut + 1 : 150);
    }
    if (rest) chunks.push(rest);

    const bubble = state.bubbleEl;
    if (!bubble) return Promise.resolve();
    hideBubble();

    // Voice is attached by the page (a TTS clip of the same line). It is a bonus:
    // a failed or muted voice never blocks the bubble. The promise lets the last
    // bubble chunk wait for the audio to finish instead of vanishing mid-sentence.
    let voiceWait = null;
    if (typeof state.voice === 'function' && !options.silent) {
      try {
        const spoken = state.voice(clean);
        if (spoken && typeof spoken.then === 'function') voiceWait = Promise.resolve(spoken).catch(() => {});
      } catch (_) {
        voiceWait = null;
      }
    }

    let index = 0;
    return new Promise((resolve) => {
      state.resolveBubble = resolve;
      const next = () => {
        if (!state.resolveBubble) return;
        const chunk = chunks[index];
        if (!chunk) {
          hideBubble();
          if (state.bubbleEl) state.bubbleEl.hidden = true;
          if (state.mood === 'talking') setMood('idle');
          const done = state.resolveBubble;
          state.resolveBubble = null;
          if (done) done();
          return;
        }
        bubble.hidden = false;
        bubble.innerHTML = '';
        const name = document.createElement('span');
        name.className = 'vee-bubble-name';
        name.textContent = options.name || 'Vee';
        const body = document.createElement('span');
        body.className = 'vee-bubble-text';
        bubble.append(name, body);
        bubble.classList.add('is-in');
        placeBubble();
        state.dock.classList.add('is-talking');
        if (state.mood !== 'cheer' && state.mood !== 'happy') setMood('talking');

        const full = chunk;
        let shown = 0;
        const step = reducedNow() ? full.length : Math.max(1, Math.round(full.length / Math.min(90, full.length * 0.9)));
        clearInterval(state.bubbleTypeTimer);
        const paint = () => {
          shown = Math.min(full.length, shown + step);
          body.textContent = full.slice(0, shown);
          placeBubble();
          if (shown >= full.length) {
            clearInterval(state.bubbleTypeTimer);
            state.bubbleTypeTimer = null;
          }
        };
        if (reducedNow()) {
          body.textContent = full;
          placeBubble();
        } else {
          state.bubbleTypeTimer = setInterval(paint, 26);
        }

        // Reading time, not a stopwatch: a learner needs about 58 ms per
        // character (roughly 180 words a minute) plus a beat to notice the
        // bubble. A caller's `ms` can ask for longer, never shorter.
        const typeMs = reducedNow() ? 0 : full.length * 26;
        const readMs = Math.max(2800, Math.round(full.length * 58) + 1200);
        const hold = Math.max(Number(ms) || 0, readMs);
        clearTimeout(state.bubbleTimer);
        state.bubbleTimer = setTimeout(() => {
          state.dock.classList.remove('is-talking');
          bubble.classList.remove('is-in');
          const finishChunk = () => {
            if (!state.resolveBubble) return;
            index += 1;
            state.bubbleTimer = setTimeout(next, 180);
          };
          if (voiceWait && index === chunks.length - 1) {
            // Hold the line on screen while Vee is still reading it, but never
            // let a slow voice request trap the bubble for good.
            Promise.race([voiceWait, new Promise((r) => setTimeout(r, 26000))]).then(finishChunk);
          } else {
            finishChunk();
          }
        }, hold + typeMs);
      };
      next();
    });
  }

  function hideBubble() {
    clearTimeout(state.bubbleTimer);
    clearInterval(state.bubbleTypeTimer);
    if (state.dock) state.dock.classList.remove('is-talking');
    if (state.bubbleEl) {
      state.bubbleEl.classList.remove('is-in');
      state.bubbleEl.hidden = true;
    }
    if (typeof state.stopVoice === 'function') {
      try {
        state.stopVoice();
      } catch (_) {
        /* voice is optional */
      }
    }
    const done = state.resolveBubble;
    state.resolveBubble = null;
    if (done) done();
  }

  // --------------------------------------------------------------- pointing
  function pointAt(anchorEl, opts) {
    const options = opts || {};
    const target = q(anchorEl);
    if (!target) return Promise.resolve();
    setMood(options.mood || 'pointing');
    return moveTo(target, options).then(() => {
      if (state.lastAnchor !== target) return undefined;
      drawPointer(target);
      if (options.text) return say(options.text, options.ms);
      return undefined;
    });
  }

  function park() {
    setMood('idle');
    state.lastAnchor = null;
    state.aim = null;
    state.placement = null;
    hidePointer();
    if (state.manual || !state.dock) return;
    const home = homePosition(stageRect());
    setDock(home.x, home.y, -1);
    state.lastNarration = performance.now();
  }

  // ------------------------------------------------------------------ frame
  function tick(now) {
    const dt = Math.min(0.2, (now - (state.last || now)) / 1000);
    state.last = now;

    if (state.rectsDirty) readRects();
    // The mascot walks and hops: its eyes move with it, so a cached rect makes the
    // pupils point at where she used to stand. Refresh while the page is live.
    if (now - state.rectsAt > 220) {
      readRects();
      state.rectsAt = now;
    }

    updatePupils(easeFactor(dt));

    if (!reducedNow() && !state.lite) {
      if (state.bobEl) {
        const phase = (now % BOB_MS) / BOB_MS;
        const bob = Math.sin(phase * Math.PI * 2) * 2.2;
        state.bobEl.style.transform = `translateY(${bob.toFixed(2)}px)`;
      }
      if (now > state.blinkAt) {
        state.blinkAt = now + 3800 + Math.random() * 2200;
        blink();
      }
      if (state.mood === 'idle' && (!state.bubbleEl || state.bubbleEl.hidden) && now - state.lastNarration > IDLE_DRIFT_MS) {
        drift();
      }
    }

    state.raf = requestAnimationFrame(tick);
  }

  /**
   * Move both pupils toward the last known cursor (or the aim point).
   * @param {number} a ease factor: 1 snaps, <1 eases.
   */
  function updatePupils(a) {
    const factor = typeof a === 'number' ? Math.max(0, Math.min(1, a)) : 1;
    // Her eyes follow the learner's cursor whenever there is one. The pointing
    // anchor is only the fallback (touch, keyboard, or before the first move):
    // otherwise one pointAt() pinned her gaze to the lesson text for good.
    const aim = state.pointer.t > 0 ? state.pointer : state.aim || state.pointer;
    [
      [state.parts.pupilL, state.rects.l, 'l'],
      [state.parts.pupilR, state.rects.r, 'r']
    ].forEach(([pupil, rect, key]) => {
      if (!pupil || !rect) return;
      const t = pupilOffset(aim.x, aim.y, rect.left + rect.width / 2, rect.top + rect.height / 2);
      const cur = state.pupils[key];
      cur.x += (t.x - cur.x) * factor;
      cur.y += (t.y - cur.y) * factor;
      // Only the SVG flips when Vee faces left, so the pupils inside it flip too.
      // Negating the horizontal offset keeps her eyes on the target.
      const flip = state.targetFlip === -1 ? -1 : 1;
      pupil.style.transform = `translate(${(cur.x * flip).toFixed(2)}px, ${cur.y.toFixed(2)}px)`;
    });
  }

  /** One synchronous pose: a throttled or reduced-motion tab still looks awake. */
  function poseOnce() {
    if (state.rectsDirty) readRects();
    updatePupils(1);
  }

  function blink() {
    const { eyeL, eyeR } = state.parts;
    if (!eyeL || !eyeR || state.mood === 'happy' || state.mood === 'cheer') return;
    [eyeL, eyeR].forEach((eye) => {
      eye.style.transform = 'scaleY(0.12)';
      eye.style.transformOrigin = 'center';
      eye.style.transformBox = 'fill-box';
    });
    setTimeout(() => {
      [eyeL, eyeR].forEach((eye) => {
        eye.style.transform = 'scaleY(1)';
      });
    }, 130);
  }

  function drift() {
    if (state.manual || state.lastAnchor) return;
    const stage = state.rects.stage || stageRect();
    state.lastNarration = performance.now();
    const rest = homePosition(stage);
    setDock(rest.x, rest.y, -1);
    setMood('sleepy');
  }

  // ------------------------------------------------------------------- mount
  function attach(host, opts) {
    const options = opts || {};
    const mount = q(host);
    if (!mount) return Promise.resolve(null);

    state.host = mount;
    state.reduced = prefersReduced();
    state.fallback = false;
    state.lite = lowEnd();

    if (!state.onReduced && typeof window.matchMedia === 'function') {
      state.reducedMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
      state.onReduced = (event) => {
        state.reduced = event.matches;
        if (!state.ready) return;
        if (event.matches) {
          if (state.dock) state.dock.classList.remove('is-walking', 'is-dancing', 'is-waving', 'is-drooping');
          hidePointer();
        }
      };
      if (state.reducedMQ.addEventListener) state.reducedMQ.addEventListener('change', state.onReduced);
      else if (state.reducedMQ.addListener) state.reducedMQ.addListener(state.onReduced);
    }

    mount.classList.add('sx-mascot-host');
    mount.innerHTML = '';

    const dock = document.createElement('button');
    dock.type = 'button';
    dock.className = 'sx-mascot-dock is-flipped';
    dock.setAttribute('aria-label', 'Ask Vee for help');
    const bob = document.createElement('span');
    bob.className = 'sx-mascot-bob';
    const holder = document.createElement('span');
    holder.setAttribute('aria-hidden', 'true');
    holder.className = 'sx-mascot-svg';
    bob.appendChild(holder);
    const tag = document.createElement('span');
    tag.className = 'vee-name-tag';
    tag.setAttribute('aria-hidden', 'true');
    tag.textContent = 'Vee';
    bob.appendChild(tag);
    dock.appendChild(bob);
    mount.appendChild(dock);

    // The bubble lives on the stage, not inside Vee's host: the host sits below
    // the answer options in the stacking order (so clicks reach buttons), and a
    // bubble inside it would be painted under the options it is talking about.
    const bubble = document.createElement('div');
    bubble.className = 'sx-mascot-bubble';
    bubble.hidden = true;
    bubble.setAttribute('role', 'status');
    (mount.parentElement || mount).appendChild(bubble);

    state.dock = dock;
    state.bobEl = bob;
    state.bubbleEl = bubble;
    // The bubble wraps its text as it types: re-place it when its size changes so
    // it stays inside the stage and never drifts off the right edge.
    if (window.ResizeObserver) {
      if (state.bubbleRO) state.bubbleRO.disconnect();
      state.bubbleRO = new ResizeObserver(() => {
        if (state.bubbleEl && !state.bubbleEl.hidden) placeBubble();
      });
      state.bubbleRO.observe(bubble);
    }
    ensurePointer();
    enableDrag(dock);

    if (!state.onResize) {
      state.onResize = () => {
        invalidate();
        // Wait for the layout to settle: reading rects mid-resize parks Vee off-screen.
        clearTimeout(state.resizeTimer);
        state.resizeTimer = setTimeout(() => {
          invalidate();
          if (state.dragging) return;
          if (state.manual) {
            const kept = restorePos(stageRect());
            if (kept) setDock(kept.x, kept.y);
            return;
          }
          if (state.lastAnchor && state.lastAnchor.getClientRects().length) {
            moveTo(state.lastAnchor, Object.assign({}, state.placement, { instant: true }));
          } else park();
          if (state.bubbleEl && !state.bubbleEl.hidden) placeBubble();
          hidePointer();
        }, 180);
      };
      global.addEventListener('resize', state.onResize);
    }

            const src = options.src || 'assets/learner/mascot-rig.svg?v=2';

    return fetch(src, { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`mascot rig ${res.status}`))))
      .then((markup) => {
        holder.innerHTML = markup;
        const svg = holder.querySelector('svg');
        state.svg = svg;
        state.root = svg;
        const byId = (id) => (svg ? svg.querySelector(`#${id}`) : null);
        state.parts = {
          body: byId('m-body'),
          torso: byId('m-torso'),
          head: byId('m-head'),
          eyeL: byId('m-eye-l'),
          eyeR: byId('m-eye-r'),
          smileL: byId('m-smile-l'),
          smileR: byId('m-smile-r'),
          pupilL: byId('m-pupil-l'),
          pupilR: byId('m-pupil-r'),
          browL: byId('m-brow-l'),
          browR: byId('m-brow-r'),
          mouth: byId('m-mouth'),
          armL: byId('m-arm-l'),
          armR: byId('m-arm-r'),
          pencil: byId('m-pencil')
        };
        if (svg) svg.removeAttribute('role'); // decorative next to real text

        state.pointer = { x: window.innerWidth / 2, y: 0, t: 0 };
        readRects();
        const stage = state.rects.stage;
        // A spot the learner dragged Vee to survives a reload and a resize.
        const restored = restorePos(stage);
        state.manual = Boolean(restored);
        const initial = restored || homePosition(stage);
        state.targetFlip = -1;
        setDock(initial.x, initial.y, -1, true);
        state.ready = true;
        setMood(options.mood || 'idle');

        state.onMove = (e) => {
          state.pointer.x = e.clientX;
          state.pointer.y = e.clientY;
          state.pointer.t = performance.now();
        };
        state.onScroll = () => {
          invalidate();
          if (state.pointerSvg && state.pointerSvg.classList.contains('is-in')) hidePointer();
        };
        window.addEventListener('pointermove', state.onMove, { passive: true });
        window.addEventListener('resize', invalidate);
        window.addEventListener('scroll', state.onScroll, { passive: true });

        poseOnce();
        // Always run the frame loop: pupils track the cursor even for learners
        // who turned motion down, only the decorative bob/blink/drift is skipped.
        state.raf = requestAnimationFrame(tick);

        return api;
      })
      .catch(() => {
        // No rig (offline, 404): fall back to the flat mascot, parked in its corner
        // so it can never sit on top of the answer options.
        holder.innerHTML = `<img src="assets/learner/mascot.svg" alt="" width="96" height="96">`;
        state.ready = true;
        state.fallback = true;
        readRects();
        const stageBox = state.rects.stage;
        const kept = restorePos(stageBox);
        state.manual = Boolean(kept);
        const initial = kept || homePosition(stageBox);
        state.targetFlip = -1;
        setDock(initial.x, initial.y, -1, true);
        return api;
      });
  }

  function destroy() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = null;
    if (state.onMove) window.removeEventListener('pointermove', state.onMove);
    if (state.onScroll) window.removeEventListener('scroll', state.onScroll);
    window.removeEventListener('resize', invalidate);
    if (state.onResize) window.removeEventListener('resize', state.onResize);
    state.onResize = null;
    clearTimeout(state.resizeTimer);
    clearTimeout(state.walkTimer);
    clearTimeout(state.waveTimer);
    if (state.reducedMQ && state.onReduced) {
      if (state.reducedMQ.removeEventListener) state.reducedMQ.removeEventListener('change', state.onReduced);
      else if (state.reducedMQ.removeListener) state.reducedMQ.removeListener(state.onReduced);
      state.reducedMQ = null;
      state.onReduced = null;
    }
    hideBubble();
    hidePointer();
    if (state.pointerSvg) {
      state.pointerSvg.remove();
      state.pointerSvg = null;
      state.pointerPath = null;
      state.pointerRing = null;
      state.pointerGlow = null;
      state.pointerFlow = null;
      state.pointerHalo = null;
      state.pointerGrad = null;
    }
    if (state.bubbleRO) {
      state.bubbleRO.disconnect();
      state.bubbleRO = null;
    }
    if (state.bubbleEl) {
      state.bubbleEl.remove();
      state.bubbleEl = null;
    }
    if (state.host) state.host.innerHTML = '';
    state.ready = false;
  }

  // writing: pencil scribble while the board draws
  function writing(on) {
    const { pencil } = state.parts;
    if (!pencil) return;
    if (on) {
      pencil.style.transition = reducedNow() ? 'none' : 'transform 200ms ease';
      pencil.style.transform = 'rotate(-18deg) translateY(-2px)';
      setMood('writing');
    } else {
      pencil.style.transform = 'rotate(0deg)';
      setMood('idle');
    }
  }

  const api = {
    attach,
    destroy,
    greet,
    react,
    hop,
    mood: setMood,
    moveTo,
    park,
    pointAt,
    say,
    hideBubble,
    hidePointer,
    writing,
    // The page provides speech: setVoice(speakText, stopSpeaking).
    setVoice: (speakFn, stopFn) => {
      state.voice = typeof speakFn === 'function' ? speakFn : null;
      state.stopVoice = typeof stopFn === 'function' ? stopFn : null;
    },
    invalidate,
    poseOnce,
    pupilOffset,
    easeFactor,
    handPoint,
    pointerAim,
    moods: Object.keys(MOUTH),
    isReady: () => state.ready,
    isManual: () => state.manual,
    // A drag ends in a click event: the page must not read that as "open help".
    wasDragged: () => Date.now() - state.dragAt < 400,
    resetPosition,
    isReduced: () => reducedNow(),
    position: () => ({ ...state.target }),
    parts: () => state.parts
  };

  global.Mascot = api;
})(window);
