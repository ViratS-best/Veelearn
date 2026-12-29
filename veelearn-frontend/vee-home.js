/**
 * Home page live lesson: (x + a)(x + b) with Vee.
 *
 * A real three-step interaction, not a looping video: pick the two middle
 * terms, watch the area model fill, see the whole expansion written out, then
 * try the same idea with new numbers. Vee watches the pointer, speaks in her
 * bubble, and hops when the learner is right.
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
    idle: 'M24 41 Q32 46 40 41',
    happy: 'M22 39 Q32 53 42 39',
    sad: 'M25 46 Q32 41 39 46'
  };

  const el = {
    gridSvg: root.querySelector('.home-grid-svg'),
    step: byId('vh-demo-step'),
    prompt: byId('vh-prompt'),
    topB: byId('vh-top-b'),
    leftA: byId('vh-left-a'),
    cell1: byId('vh-cell-1'),
    cell2: byId('vh-cell-2'),
    cellC: byId('vh-cell-c'),
    rect1: byId('vh-cell-1-rect'),
    rect2: byId('vh-cell-2-rect'),
    opts: Array.from(root.querySelectorAll('.home-opt')),
    feedback: byId('vh-feedback'),
    result: byId('vh-result'),
    next: byId('vh-next'),
    vee: byId('vh-vee'),
    say: byId('vh-vee-say'),
    mouth: byId('vh-mouth'),
    pupils: Array.from(root.querySelectorAll('.vh-pupil'))
  };

  const state = {
    index: 0,
    solved: false,
    wrong: 0,
    aim: null,
    raf: 0
  };

  // ------------------------------------------------------------- Vee's mood
  function setMood(mood) {
    if (!el.vee) return;
    el.vee.classList.toggle('is-happy', mood === 'happy');
    el.vee.classList.toggle('is-sad', mood === 'sad');
    if (el.mouth) el.mouth.setAttribute('d', MOUTHS[mood] || MOUTHS.idle);
  }

  function say(text) {
    if (el.say) el.say.textContent = String(text || '');
  }

  // --------------------------------------------------------- eyes follow
  function updatePupils() {
    const svg = el.vee && el.vee.querySelector('svg');
    if (!svg || !el.pupils.length) return;
    const r = svg.getBoundingClientRect();
    if (!r.width) return;
    const live = state.aim && state.aim.t ? Date.now() - state.aim.t < 4000 : false;
    const aim = live
      ? state.aim
      : { x: r.left + r.width * 0.5, y: r.top + r.height * 2.4 };
    const scale = 64 / r.width;
    const px = (aim.x - r.left) * scale;
    const py = (aim.y - r.top) * scale;
    const eyes = [
      [22, 27],
      [42, 27]
    ];
    el.pupils.forEach((pupil, i) => {
      const dx = px - eyes[i][0];
      const dy = py - eyes[i][1];
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, d / 80) * 2.4;
      pupil.setAttribute('transform', `translate(${((dx / d) * k).toFixed(2)} ${((dy / d) * k).toFixed(2)})`);
    });
  }

  // --------------------------------------------------------- problem logic
  function paintProblem() {
    const p = problems[state.index];
    state.solved = false;
    state.wrong = 0;

    if (el.step) el.step.textContent = `Step ${state.index + 1} of ${problems.length}`;
    if (el.gridSvg) {
      el.gridSvg.setAttribute(
        'aria-label',
        `Area model for (x + ${p.a})(x + ${p.b}). Rows are labelled x and ${p.a}. Columns are labelled x and ${p.b}.`
      );
    }
    if (el.prompt) el.prompt.innerHTML = p.prompt;
    if (el.topB) el.topB.textContent = String(p.b);
    if (el.leftA) el.leftA.textContent = String(p.a);
    if (el.cell1) {
      el.cell1.textContent = '?';
      el.cell1.setAttribute('class', 'hg-label hg-label-empty');
    }
    if (el.cell2) {
      el.cell2.textContent = '?';
      el.cell2.setAttribute('class', 'hg-label hg-label-empty');
    }
    if (el.cellC) el.cellC.textContent = String(p.c);
    [el.rect1, el.rect2].forEach((rect) => {
      if (rect) rect.setAttribute('class', 'hg-cell hg-unknown');
    });
    if (el.result) {
      el.result.hidden = true;
      el.result.textContent = '';
    }
    if (el.feedback) {
      el.feedback.textContent = '';
      el.feedback.className = 'home-feedback';
    }
    if (el.next) {
      el.next.hidden = true;
      el.next.textContent = state.index + 1 < problems.length ? 'Try a similar one' : 'Start over';
    }
    el.opts.forEach((btn, i) => {
      btn.textContent = p.options[i] || '';
      btn.disabled = false;
      btn.className = 'home-opt';
      btn.setAttribute('aria-label', `Option ${i + 1}: ${p.options[i] || ''}`);
    });
    setMood('idle');
    say(p.say);
  }

  function fillCells(p) {
    const targets = [
      [el.rect1, el.cell1, p.cells[0]],
      [el.rect2, el.cell2, p.cells[1]]
    ];
    targets.forEach(([rect, label, text], i) => {
      const paint = () => {
        if (rect) rect.setAttribute('class', 'hg-cell hg-filled');
        if (label) {
          label.textContent = text;
          label.setAttribute('class', 'hg-label hg-label-filled');
        }
      };
      if (prefersReduced()) paint();
      else setTimeout(paint, 90 + i * 150);
    });
  }

  function solve(revealed) {
    const p = problems[state.index];
    state.solved = true;
    fillCells(p);
    el.opts.forEach((btn, i) => {
      btn.disabled = true;
      if (i === p.answer) btn.classList.add('is-right');
      else btn.classList.add('is-muted');
    });
    if (el.result) {
      el.result.hidden = false;
      el.result.textContent = p.result;
    }
    if (el.next) el.next.hidden = false;
    const equation = p.result.replace(/^= /, '');
    if (el.feedback) {
      el.feedback.className = 'home-feedback is-good';
      el.feedback.textContent = revealed
        ? `Here is the full method: ${equation}. Read each box, then try a similar one.`
        : `Correct. ${equation}. Every product lands in its own box.`;
    }
    if (revealed) {
      say(`Let us do this one together. ${p.cells[0]} goes in the top box, ${p.cells[1]} in the bottom one. That gives x² + ${p.sum}x + ${p.c} — and the next one is yours.`);
      setMood('idle');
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
      el.feedback.className = 'home-feedback is-bad';
      el.feedback.textContent = state.wrong >= 2
        ? 'Not quite. Let us work through it together.'
        : 'Not quite. Check which multiplication goes in each empty box.';
    }
    if (state.wrong >= 2) {
      solve(true);
      return;
    }
    say(p.wrong);
    setMood('sad');
  }

  el.opts.forEach((btn, i) => btn.addEventListener('click', () => pick(i)));
  if (el.next) {
    el.next.addEventListener('click', () => {
      state.index = (state.index + 1) % problems.length;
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

  function frame() {
    updatePupils();
    state.raf = requestAnimationFrame(frame);
  }

  paintProblem();
  if (!prefersReduced()) state.raf = requestAnimationFrame(frame);
  else updatePupils();
  window.addEventListener('pagehide', () => cancelAnimationFrame(state.raf));
})();

/**
 * Three views tabs and the home login shortcut.
 * Panels are plain HTML with [hidden]; without JS the first panel stays visible.
 */
(function () {
  'use strict';

  const tabs = Array.from(document.querySelectorAll('.home-tab'));
  const panels = Array.from(document.querySelectorAll('.home-panel'));
  if (tabs.length && panels.length) {
    const activate = (index, moveFocus) => {
      tabs.forEach((tab, i) => {
        const on = i === index;
        tab.classList.toggle('is-active', on);
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
        tab.tabIndex = on ? 0 : -1;
        if (panels[i]) panels[i].hidden = !on;
      });
      if (moveFocus && tabs[index]) tabs[index].focus();
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => activate(i, false));
      tab.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        let next = i;
        if (event.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
        if (event.key === 'ArrowRight') next = (i + 1) % tabs.length;
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = tabs.length - 1;
        activate(next, true);
      });
    });
  }

  const login = document.getElementById('vhx-login-link');
  if (login) {
    login.addEventListener('click', (event) => {
      if (typeof window.showAuthSection === 'function') {
        event.preventDefault();
        window.showAuthSection('login');
      }
    });
  }
})();
