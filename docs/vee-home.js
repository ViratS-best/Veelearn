/**
 * Home page live lesson: (x + a)(x + b) with Vee.
 *
 * A real three-step interaction, not a looping video: pick the two middle
 * terms, watch the area model fill, see the whole expansion written out, then
 * try the same idea with new numbers. Vee watches the pointer, speaks in her
 * bubble, hops when the learner is right, droops when they slip, and draws a
 * curved pointer from her hand to the part of the model that matters.
 */
(function () {
  'use strict';

  const root = document.getElementById('vh-demo');
  if (!root) return;

  const byId = (id) => document.getElementById(id);
  const prefersReduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const problems = [
    {
      a: 4,
      b: 2,
      c: 8,
      sum: 6,
      cells: ['2x', '4x'],
      prompt: 'Expand <strong>(x + 4)(x + 2)</strong>. Every term in the first bracket multiplies every term in the second.',
      options: ['2x and 4x', '8x and 2', '6x and 8', 'x and 8'],
      answer: 0,
      say: 'Let us fill the two empty boxes. One is x times 2, the other is 4 times x. Which pair is it?',
      wrong: 'Not quite. The top-right box is x × 2, and the bottom-left box is 4 × x.',
      good: 'Yes. 2x + 4x = 6x, so the product is x² + 6x + 8. Want the same idea with new numbers?',
      result: '= x² + 2x + 4x + 8 = x² + 6x + 8'
    },
    {
      a: 3,
      b: 5,
      c: 15,
      sum: 8,
      cells: ['5x', '3x'],
      prompt: 'Now try <strong>(x + 3)(x + 5)</strong> with the same area model.',
      options: ['8x and 2', '3x and 3x', '5x and 3x', '15x and 1'],
      answer: 2,
      say: 'Same four boxes, new numbers. The top-right is x times 5, the bottom-left is 3 times x.',
      wrong: 'Not quite. Match each box to one multiplication: x × 5 goes in one, 3 × x in the other.',
      good: 'Exactly. 5x + 3x = 8x, so (x + 3)(x + 5) = x² + 8x + 15.',
      result: '= x² + 5x + 3x + 15 = x² + 8x + 15'
    }
  ];

  const MOUTHS = {
    idle: 'M54 61 Q64 68 74 61',
    happy: 'M50 58 Q64 77 78 58 Q64 67 50 58',
    sad: 'M55 66 Q64 61 73 66',
    talk: 'M54 60 Q64 73 74 60 Q64 65 54 60'
  };

  const el = {
    gridSvg: root.querySelector('.vh-grid-svg'),
    step: byId('vh-demo-step'),
    prompt: byId('vh-prompt'),
    topB: byId('vh-top-b'),
    leftA: byId('vh-left-a'),
    cell1: byId('vh-cell-1'),
    cell2: byId('vh-cell-2'),
    cellC: byId('vh-cell-c'),
    rect1: byId('vh-cell-1-rect'),
    rect2: byId('vh-cell-2-rect'),
    opts: Array.from(root.querySelectorAll('.vh-opt')),
    feedback: byId('vh-feedback'),
    result: byId('vh-result'),
    next: byId('vh-next'),
    vee: byId('vh-vee'),
    say: byId('vh-vee-say'),
    ink: byId('vh-ink'),
    inkPath: byId('vh-ink-path'),
    inkRing: byId('vh-ink-ring'),
    mouth: byId('vh-mouth'),
    smiles: [byId('vh-smile-l'), byId('vh-smile-r')],
    eyes: [byId('vh-eye-l'), byId('vh-eye-r')],
    pupils: Array.from(root.querySelectorAll('.vh-pupil')),
    browL: byId('vh-brow-l'),
    browR: byId('vh-brow-r')
  };

  const state = {
    index: 0,
    solved: false,
    wrong: 0,
    inkTimer: null,
    moodTimer: null,
    typeTimer: null,
    veeMood: 'idle',
    aim: null,
    raf: 0
  };

  // ------------------------------------------------------------- Vee's mood
  function setMood(mood) {
    state.veeMood = mood;
    if (!el.vee) return;
    el.vee.classList.toggle('is-happy', mood === 'happy');
    el.vee.classList.toggle('is-sad', mood === 'sad');
    el.vee.classList.toggle('is-pointing', mood === 'pointing');
    if (el.mouth) el.mouth.setAttribute('d', MOUTHS[mood] || MOUTHS.idle);
    const happy = mood === 'happy';
    if (el.smiles[0]) el.smiles[0].style.opacity = happy ? '1' : '0';
    if (el.smiles[1]) el.smiles[1].style.opacity = happy ? '1' : '0';
    if (el.eyes[0]) el.eyes[0].style.opacity = happy ? '0' : '1';
    if (el.eyes[1]) el.eyes[1].style.opacity = happy ? '0' : '1';
    if (el.pupils[0]) el.pupils[0].style.opacity = happy ? '0' : '1';
    if (el.pupils[1]) el.pupils[1].style.opacity = happy ? '0' : '1';
    if (el.browL) el.browL.style.transform = mood === 'sad' ? 'rotate(-10deg)' : mood === 'happy' ? 'rotate(-5deg)' : 'rotate(0deg)';
    if (el.browR) el.browR.style.transform = mood === 'sad' ? 'rotate(10deg)' : mood === 'happy' ? 'rotate(5deg)' : 'rotate(0deg)';
  }

  function say(text) {
    if (!el.say) return;
    const full = String(text || '');
    const reduced = prefersReduced();
    const bubble = el.say.closest('.vh-vee-bubble');
    clearInterval(state.typeTimer);
    clearTimeout(state.moodTimer);
    setMood('talk');
    if (bubble) {
      bubble.classList.remove('is-pop');
      void bubble.offsetWidth;
      bubble.classList.add('is-pop');
      bubble.classList.toggle('is-typing', !reduced);
    }
    // Hold the speaking face for a comfortable reading time once the line is out.
    const holdMs = Math.max(3200, Math.round(full.length * 58) + 1200);
    const finish = () => {
      clearInterval(state.typeTimer);
      state.typeTimer = null;
      if (bubble) bubble.classList.remove('is-typing');
      el.say.textContent = full;
      clearTimeout(state.moodTimer);
      state.moodTimer = setTimeout(() => {
        if (state.veeMood === 'talk' || state.veeMood === 'pointing') setMood(state.solved ? 'happy' : 'idle');
      }, holdMs);
    };
    if (reduced || !full) {
      finish();
      return;
    }
    el.say.textContent = '';
    let i = 0;
    state.typeTimer = setInterval(() => {
      i += 1;
      el.say.textContent = full.slice(0, i);
      if (i >= full.length) finish();
    }, 17);
  }

  // ------------------------------------------------------ Vee's drawn pointer
  function hideInk() {
    clearTimeout(state.inkTimer);
    if (!el.ink) return;
    el.ink.classList.remove('is-in');
    el.ink.classList.add('is-out');
  }

  /** Curve from Vee's raised hand to the centre of `target`. */
  function pointAt(target) {
    if (!target || !el.ink || !el.inkPath || !el.inkRing || !el.vee) return;
    const box = root.getBoundingClientRect();
    const vee = el.vee.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const hx = vee.left - box.left + vee.width * 0.9;
    const hy = vee.top - box.top + vee.height * 0.42;
    const tx = Math.min(box.width - 12, Math.max(12, rect.left - box.left + rect.width / 2));
    const ty = Math.min(box.height - 12, Math.max(12, rect.top - box.top + rect.height / 2));
    const dist = Math.hypot(tx - hx, ty - hy);
    if (dist < 24) return;
    const mx = (hx + tx) / 2;
    const my = (hy + ty) / 2;
    const lift = Math.min(64, Math.max(18, dist * 0.2));
    el.inkPath.setAttribute('d', `M ${hx.toFixed(1)} ${hy.toFixed(1)} Q ${mx.toFixed(1)} ${(my - lift).toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`);
    el.inkRing.setAttribute('cx', tx.toFixed(1));
    el.inkRing.setAttribute('cy', ty.toFixed(1));
    el.ink.classList.remove('is-out');
    el.ink.classList.add('is-in');
    if (!prefersReduced() && el.inkPath.getTotalLength) {
      const len = el.inkPath.getTotalLength();
      el.inkPath.style.strokeDasharray = String(len);
      el.inkPath.style.transition = 'none';
      el.inkPath.style.strokeDashoffset = String(len);
      void el.inkPath.getBoundingClientRect();
      el.inkPath.style.transition = 'stroke-dashoffset 380ms cubic-bezier(.3,.7,.2,1), opacity 260ms ease';
      el.inkPath.style.strokeDashoffset = '0';
    } else if (el.inkPath.style) {
      el.inkPath.style.strokeDasharray = '';
      el.inkPath.style.strokeDashoffset = '';
    }
    clearTimeout(state.inkTimer);
    state.inkTimer = setTimeout(() => {
      if (el.ink) {
        el.ink.classList.remove('is-in');
        el.ink.classList.add('is-out');
      }
    }, 3600);
    aimAt(target);
  }

  // --------------------------------------------------------- pupils follow
  function aimAt(node) {
    if (!node) return;
    const r = node.getBoundingClientRect();
    state.aim = { x: r.left + r.width / 2, y: r.top + r.height / 2, t: Date.now() };
  }

  function updatePupils() {
    const svg = el.vee && el.vee.querySelector('svg');
    if (!svg || !el.pupils.length) return;
    const r = svg.getBoundingClientRect();
    if (!r.width) return;
    const aim = state.aim && Date.now() - state.aim.t < 6000 ? state.aim : { x: r.left + r.width * 0.5, y: r.top + r.height * 1.6 };
    const scale = 128 / r.width;
    const px = (aim.x - r.left) * scale;
    const py = (aim.y - r.top) * scale;
    const eyes = [
      [50, 46],
      [78, 46]
    ];
    el.pupils.forEach((pupil, i) => {
      const ex = eyes[i][0];
      const ey = eyes[i][1];
      const dx = px - ex;
      const dy = py - ey;
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, d / 300) * 4.2;
      pupil.setAttribute('transform', `translate(${((dx / d) * k).toFixed(2)} ${((dy / d) * k).toFixed(2)})`);
    });
  }

  // --------------------------------------------------------- problem logic
  function paintProblem() {
    const p = problems[state.index];
    const paintedIndex = state.index;
    state.solved = false;
    state.wrong = 0;
    root.classList.remove('is-solved');
    root.classList.remove('is-swap');
    void root.offsetWidth;
    root.classList.add('is-swap');
    if (el.step) el.step.textContent = `Step ${state.index + 1} of ${problems.length}`;
    if (el.gridSvg) el.gridSvg.setAttribute('aria-label', `Area model for (x + ${p.a})(x + ${p.b}). Rows are x and ${p.a}; columns are x and ${p.b}.`);
    if (el.prompt) el.prompt.innerHTML = p.prompt;
    if (el.topB) el.topB.textContent = String(p.b);
    if (el.leftA) el.leftA.textContent = String(p.a);
    if (el.cell1) {
      el.cell1.textContent = '?';
      el.cell1.setAttribute('class', 'vh-cell-label is-empty');
    }
    if (el.cell2) {
      el.cell2.textContent = '?';
      el.cell2.setAttribute('class', 'vh-cell-label is-empty');
    }
    if (el.cellC) el.cellC.textContent = String(p.c);
    [el.rect1, el.rect2].forEach((rect) => {
      if (!rect) return;
      rect.setAttribute('fill', '#FFFDF9');
      rect.setAttribute('stroke', '#C2410C');
      rect.setAttribute('stroke-width', '1.8');
      rect.setAttribute('stroke-dasharray', '7 6');
    });
    if (el.result) {
      el.result.hidden = true;
      el.result.textContent = '';
    }
    if (el.feedback) {
      el.feedback.textContent = '';
      el.feedback.className = 'vh-feedback';
    }
    if (el.next) {
      el.next.hidden = true;
      el.next.textContent = state.index + 1 < problems.length ? 'Try a similar one' : 'Start over';
    }
    el.opts.forEach((btn, i) => {
      btn.textContent = p.options[i] || '';
      btn.disabled = false;
      btn.className = 'vh-opt';
      btn.setAttribute('aria-label', `Option ${i + 1}: ${p.options[i] || ''}`);
    });
    setMood('idle');
    say(p.say);
    setTimeout(() => {
      if (state.index === paintedIndex && !state.solved) pointAt(el.rect1 || el.cell1);
    }, 700);
  }

  function fillCells(p) {
    const targets = [
      [el.rect1, el.cell1, p.cells[0]],
      [el.rect2, el.cell2, p.cells[1]]
    ];
    targets.forEach(([rect, label, text], i) => {
      setTimeout(() => {
        if (rect) {
          rect.setAttribute('fill', '#FCE3D2');
          rect.setAttribute('stroke', '#C2410C');
          rect.removeAttribute('stroke-dasharray');
        }
        if (label) {
          label.textContent = text;
          label.setAttribute('class', 'vh-cell-label is-filling');
        }
      }, prefersReduced() ? 0 : 90 + i * 160);
    });
  }

  function solve(revealed) {
    const p = problems[state.index];
    state.solved = true;
    root.classList.add('is-solved');
    fillCells(p);
    el.opts.forEach((btn, i) => {
      btn.disabled = true;
      if (i === p.answer) btn.classList.add('is-right');
      else btn.classList.add('is-muted');
    });
    setTimeout(() => {
      if (el.result) {
        el.result.hidden = false;
        el.result.textContent = p.result;
        if (!revealed) pointAt(el.result);
      }
      if (el.next) el.next.hidden = false;
    }, prefersReduced() ? 0 : 460);
    const equation = p.result.replace(/^= /, '');
    if (el.feedback) {
      el.feedback.className = 'vh-feedback is-good';
      el.feedback.textContent = revealed
        ? `Here is the full method: ${equation}. Read each box, then try a similar one.`
        : `Correct. ${equation}. Every product lands in its own box.`;
    }
    if (revealed) {
      say(`Let us do this one together. ${p.cells[0]} goes in the top box, ${p.cells[1]} in the bottom one. That gives x² + ${p.sum}x + ${p.c} — and the next one is yours.`);
      setMood('pointing');
    } else {
      say(p.good);
      setMood('happy');
    }
  }

  function pick(index) {
    const p = problems[state.index];
    if (state.solved) return;
    const btn = el.opts[index];
    if (!btn || btn.disabled) return;
    if (index === p.answer) {
      solve(false);
      return;
    }
    state.wrong += 1;
    btn.classList.add('is-wrong');
    btn.disabled = true;
    if (el.feedback) {
      el.feedback.className = 'vh-feedback is-bad';
      el.feedback.textContent = state.wrong >= 2 ? 'Not quite. Let us work through it together.' : 'Not quite. Check which multiplication goes in each empty box.';
    }
    if (state.wrong >= 2) {
      solve(true);
      return;
    }
    say(p.wrong);
    setTimeout(() => {
      if (!state.solved) setMood('sad');
    }, 900);
    pointAt(el.rect2 || el.cell2);
  }

  el.opts.forEach((btn, i) => btn.addEventListener('click', () => pick(i)));
  if (el.next) {
    el.next.addEventListener('click', () => {
      state.index = (state.index + 1) % problems.length;
      hideInk();
      paintProblem();
    });
  }

  root.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    state.aim = { x: e.clientX, y: e.clientY, t: Date.now() };
  });
  root.addEventListener('pointerleave', () => {
    state.aim = null;
  });

  // One loop for the pupils; the CSS animations handle everything else.
  function frame() {
    updatePupils();
    state.raf = requestAnimationFrame(frame);
  }

  paintProblem();
  if (!prefersReduced()) state.raf = requestAnimationFrame(frame);
  else updatePupils();
  window.addEventListener('pagehide', () => cancelAnimationFrame(state.raf));
})();
