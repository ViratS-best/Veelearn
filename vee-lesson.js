/**
 * Vee lessons: the interactive renderer for what Vee teaches.
 *
 * A lesson arrives as markdown from the tutor:
 *   ## What this is / ## The method / ## Worked examples / ## Where it goes wrong
 *   ## Try it yourself  (### Check 1, - A) ..., Answer: B, Solution: 1. ...)
 *   plus fenced ```diagram blocks holding JSON (drawn by VeeDiagram) and
 *   fenced code blocks for coding subjects.
 *
 * This module turns that text into real lesson UI: headings, worked example
 * cards, interactive "Your turn" checks (answer first, then the full solution
 * appears), and code-drawn diagrams. If the text does not follow the shape,
 * everything still renders as clean prose rather than being discarded.
 *
 *   VeeLesson.render(box, text, { typeset, onReact, onPoint })
 *   VeeLesson.renderProse(box, text, { typeset })
 */
(function (global) {
  'use strict';

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  /** Find the closing * or ** for emphasis, or -1. Must stay on one line. */
  function emphasisClose(raw, from, bold) {
    const isWord = (ch) => !!ch && /[A-Za-z0-9_]/.test(ch);
    let j = from;
    while (j < raw.length) {
      const nl = raw.indexOf('\n', j);
      const k = raw.indexOf('*', j);
      if (k === -1 || (nl !== -1 && nl < k) || k - from > 300) return -1;
      const cleanEnd = k > from && raw[k - 1] !== '*' && !/\s/.test(raw[k - 1]);
      if (bold) {
        if (cleanEnd && raw[k + 1] === '*' && !isWord(raw[k + 2])) return k;
      } else if (cleanEnd && raw[k + 1] !== '*' && !isWord(raw[k + 1])) {
        return k;
      }
      j = k + 1;
    }
    return -1;
  }

  /**
   * **bold**, `code` and *italic*; $...$ stays untouched for MathJax.
   * Math is copied whole so multiplication like $5*3*2$ is never read as
   * emphasis, and a star next to a word character (5*3*2, 2**n) stays literal.
   */
  function renderInline(node, text) {
    const raw = String(text || '');
    const isWord = (ch) => !!ch && /[A-Za-z0-9_]/.test(ch);
    let buf = '';
    const flush = () => {
      if (buf) {
        node.appendChild(document.createTextNode(buf));
        buf = '';
      }
    };
    let i = 0;
    while (i < raw.length) {
      const ch = raw[i];
      if (ch === '$') {
        const delim = raw[i + 1] === '$' ? '$$' : '$';
        const end = raw.indexOf(delim, i + delim.length);
        if (end > i) {
          buf += raw.slice(i, end + delim.length);
          i = end + delim.length;
          continue;
        }
      }
      if (ch === '`') {
        const end = raw.indexOf('`', i + 1);
        if (end > i + 1 && end - i - 1 <= 200) {
          flush();
          node.appendChild(el('code', 'vee-inline-code', raw.slice(i + 1, end)));
          i = end + 1;
          continue;
        }
      }
      if (ch === '*') {
        if (raw[i + 1] === '*') {
          const first = raw[i + 2];
          if (!isWord(raw[i - 1]) && first && !/\s|\*/.test(first)) {
            const close = emphasisClose(raw, i + 2, true);
            if (close !== -1) {
              flush();
              node.appendChild(el('strong', null, raw.slice(i + 2, close)));
              i = close + 2;
              continue;
            }
          }
          buf += '**';
          i += 2;
          continue;
        }
        const first = raw[i + 1];
        if (!isWord(raw[i - 1]) && first && !/\s|\*/.test(first)) {
          const close = emphasisClose(raw, i + 1, false);
          if (close !== -1) {
            flush();
            node.appendChild(el('em', null, raw.slice(i + 1, close)));
            i = close + 1;
            continue;
          }
        }
      }
      buf += ch;
      i += 1;
    }
    flush();
    return node;
  }

  function stripTags(text) {
    return String(text || '').replace(/\*\*/g, '').replace(/`/g, '').trim();
  }

  // ------------------------------------------------------------ table parsing
  function parseTable(lines) {
    const rows = lines
      .map((line) =>
        line
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim())
      )
      .filter((cells) => !cells.every((cell) => cell === '' || /^:?-{2,}:?$/.test(cell)));
    if (rows.length < 2) return null;
    const table = el('table', 'sx-table');
    rows.forEach((cells, r) => {
      const tr = document.createElement('tr');
      cells.forEach((cellText) => {
        const cell = document.createElement(r === 0 ? 'th' : 'td');
        renderInline(cell, cellText);
        tr.appendChild(cell);
      });
      if (r === 0) {
        const thead = document.createElement('thead');
        thead.appendChild(tr);
        table.appendChild(thead);
      } else {
        table.appendChild(tr);
      }
    });
    const wrap = el('div', 'sx-lesson-table');
    wrap.appendChild(table);
    return wrap;
  }

  // ------------------------------------------------------- worked example card
  function renderExample(title, bodyLines, opts) {
    const card = el('article', 'vee-example');
    if (title) {
      const head = el('h4', 'vee-example-title');
      renderInline(head, title);
      card.appendChild(head);
    }
    // Split into paragraphs, lists and the answer line, keeping order.
    let i = 0;
    while (i < bodyLines.length) {
      const line = bodyLines[i].trim();
      if (!line) { i += 1; continue; }
      if (/^[-*]\s+/.test(line)) {
        const ul = el('ul', 'sx-lesson-list');
        while (i < bodyLines.length && /^\s*[-*]\s+/.test(bodyLines[i])) {
          const li = document.createElement('li');
          renderInline(li, bodyLines[i].trim().replace(/^[-*]\s+/, ''));
          ul.appendChild(li);
          i += 1;
        }
        card.appendChild(ul);
        continue;
      }
      if (/^\d+[.)]\s+/.test(line)) {
        const ol = el('ol', 'vee-steps sx-lesson-list sx-lesson-steps');
        while (i < bodyLines.length && /^\s*\d+[.)]\s+/.test(bodyLines[i])) {
          const li = document.createElement('li');
          renderInline(li, bodyLines[i].trim().replace(/^\d+[.)]\s+/, ''));
          ol.appendChild(li);
          i += 1;
        }
        card.appendChild(ol);
        continue;
      }
      // paragraph: gather until blank or a list/answer line
      const para = [];
      while (i < bodyLines.length) {
        const t = bodyLines[i].trim();
        if (!t) { i += 1; break; }
        if (/^[-*]\s+/.test(t) || /^\d+[.)]\s+/.test(t)) break;
        if (/^\*\*Answer:?\*\*\s*:?/i.test(t) && para.length) break;
        para.push(t);
        i += 1;
      }
      if (!para.length) continue;
      const joined = para.join(' ');
      const p = el('p', /^\*\*Answer:?\*\*/i.test(joined) ? 'vee-example-answer' : 'sx-lesson-p');
      renderInline(p, joined);
      card.appendChild(p);
    }
    if (opts && opts.onBlock) opts.onBlock(card);
    return card;
  }

  // ------------------------------------------------------- interactive check
  function renderCheck(label, lines, opts) {
    const questionLines = [];
    const options = [];
    const solutionLines = [];
    let answerKey = '';
    let inSolution = false;
    lines.forEach((raw) => {
      const line = raw.trim();
      if (/^\*\*Solution:?\*\*|^Solution:\s*/i.test(line)) {
        inSolution = true;
        const rest = line.replace(/^\*\*Solution:?\*\*\s*:?|^Solution:\s*/i, '').trim();
        if (rest) solutionLines.push(rest);
        return;
      }
      if (inSolution) {
        if (line) solutionLines.push(line);
        return;
      }
      const ans = line.match(/^\*?\*?Answer\*?\*?\s*[:.]\s*([A-F])\b/i);
      if (ans) {
        answerKey = ans[1].toUpperCase();
        return;
      }
      const opt = line.match(/^(?:[-*]\s*)?([A-F])[).:]\s+(.+)$/);
      if (opt && (options.length || questionLines.length)) {
        options.push({ key: opt[1].toUpperCase(), text: opt[2].trim() });
        return;
      }
      if (line) questionLines.push(line);
    });

    // Not a usable MCQ: keep every word as ordinary lesson text.
    const usable = answerKey && options.length >= 2 && options.some((o) => o.key === answerKey) && questionLines.length;
    if (!usable) {
      const card = el('div', 'vee-check vee-check-static');
      if (label) card.appendChild(el('p', 'vee-check-tag', label));
      if (questionLines.length) {
        const q = el('p', 'vee-check-q');
        renderInline(q, questionLines.join(' '));
        card.appendChild(q);
      }
      if (options.length) {
        const ul = el('ul', 'sx-lesson-list');
        options.forEach((o) => {
          const li = document.createElement('li');
          renderInline(li, `${o.key}) ${o.text}`);
          ul.appendChild(li);
        });
        card.appendChild(ul);
      }
      if (answerKey) card.appendChild(el('p', 'vee-check-static-answer', `Answer: ${answerKey}`));
      if (solutionLines.length) card.appendChild(renderSolution(solutionLines));
      return card;
    }

    const card = el('div', 'vee-check');
    card.setAttribute('data-answer', answerKey);
    if (label) card.appendChild(el('p', 'vee-check-tag', label));
    const q = el('p', 'vee-check-q');
    renderInline(q, questionLines.join(' '));
    card.appendChild(q);

    const box = el('div', 'vee-check-opts');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', `${label || 'Check'}: choose an answer`);
    const buttons = new Map();
    options.forEach((o) => {
      const btn = el('button', 'vee-check-opt');
      btn.type = 'button';
      btn.dataset.key = o.key;
      btn.appendChild(el('span', 'vee-check-key', o.key));
      const txt = el('span', 'vee-check-text');
      renderInline(txt, o.text);
      btn.appendChild(txt);
      btn.addEventListener('click', () => choose(o.key, btn));
      buttons.set(o.key, btn);
      box.appendChild(btn);
    });
    card.appendChild(box);

    const feedback = el('p', 'vee-check-feedback');
    feedback.setAttribute('role', 'status');
    card.appendChild(feedback);

    const toggle = el('button', 'vee-check-toggle', 'Show me the full solution');
    toggle.type = 'button';
    const solution = renderSolution(solutionLines);
    solution.hidden = true;
    card.appendChild(toggle);
    card.appendChild(solution);

    let solved = false;
    let wrong = 0;
    let revealed = false;

    const openSolution = (open) => {
      solution.hidden = !open;
      toggle.textContent = open ? 'Hide the solution' : 'Show me the full solution';
      toggle.setAttribute('aria-expanded', String(open));
      if (open && opts && opts.typeset) opts.typeset();
    };
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      revealed = solution.hidden;
      openSolution(revealed);
      if (revealed && !solved && !feedback.textContent) {
        feedback.textContent = 'Compare each step with your own method. The answer is at the end.';
        feedback.className = 'vee-check-feedback is-note';
      }
      if (opts && opts.onPoint) opts.onPoint(solution.hidden ? toggle : solution);
    });

    function choose(key, btn) {
      if (solved) return;
      if (key === answerKey) {
        solved = true;
        btn.classList.add('is-right');
        feedback.textContent = 'Correct. Read the full method below and compare it with your reasoning, step by step.';
        feedback.className = 'vee-check-feedback is-good';
        buttons.forEach((b) => {
          b.disabled = true;
          if (b !== btn) b.classList.add('is-muted');
        });
        openSolution(true);
        card.classList.add('is-solved');
        if (opts && opts.onReact) opts.onReact('correct', card, btn);
        if (opts && opts.onPoint) opts.onPoint(feedback);
        return;
      }
      wrong += 1;
      btn.classList.add('is-wrong');
      btn.disabled = true;
      if (wrong >= 2) {
        feedback.textContent = 'Not quite yet. The full solution below shows every step. Read it, then say the method back in your own words.';
        feedback.className = 'vee-check-feedback is-bad';
        buttons.forEach((b) => {
          if (b.dataset.key === answerKey) b.classList.add('is-right');
          b.disabled = true;
        });
        solved = true;
        openSolution(true);
        if (opts && opts.onReact) opts.onReact('solution', card, btn);
      } else {
        feedback.textContent = 'Not quite. Find the step where your method left the rule, then try another answer or open the full solution.';
        feedback.className = 'vee-check-feedback is-bad';
        if (opts && opts.onReact) opts.onReact('wrong', card, btn);
      }
      if (opts && opts.onPoint) opts.onPoint(feedback);
    }

    return card;
  }

  function renderSolution(lines) {
    const box = el('div', 'vee-check-solution');
    let i = 0;
    while (i < lines.length) {
      const line = lines[i].trim();
      if (!line) { i += 1; continue; }
      if (/^\d+[.)]\s+/.test(line)) {
        const ol = el('ol', 'vee-steps');
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          renderInline(li, lines[i].trim().replace(/^\d+[.)]\s+/, ''));
          ol.appendChild(li);
          i += 1;
        }
        box.appendChild(ol);
        continue;
      }
      if (/^[-*]\s+/.test(line)) {
        const ul = el('ul', 'sx-lesson-list');
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          renderInline(li, lines[i].trim().replace(/^[-*]\s+/, ''));
          ul.appendChild(li);
          i += 1;
        }
        box.appendChild(ul);
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(?:\d+[.)]|[-*])\s+/.test(lines[i])) {
        para.push(lines[i].trim());
        i += 1;
      }
      if (para.length) {
        const p = el('p', 'vee-check-solution-line');
        renderInline(p, para.join(' '));
        box.appendChild(p);
      } else {
        i += 1;
      }
    }
    return box;
  }

  // ------------------------------------------------------------- code blocks
  function renderCode(lang, code) {
    const wrap = el('div', 'vee-code');
    if (lang) wrap.appendChild(el('span', 'vee-code-lang', lang));
    const pre = document.createElement('pre');
    pre.className = 'vee-code-pre';
    pre.textContent = code;
    wrap.appendChild(pre);
    return wrap;
  }

  // ---------------------------------------------------------- diagram fences
  const DIAGRAM_LANGS = ['diagram', 'vee-diagram', 'diagram-json'];

  function looksLikeDiagramLang(lang) {
    return DIAGRAM_LANGS.indexOf(String(lang || '').toLowerCase()) !== -1;
  }

  /** A diagram spec from a fence, accepting `diagram`, its aliases, or a `json` fence that really holds one. */
  function diagramSpecFor(lang, code) {
    const D = global.VeeDiagram;
    if (!D) return null;
    const l = String(lang || '').toLowerCase();
    if (!looksLikeDiagramLang(l) && l !== 'json') return null;
    const spec = D.parse(code);
    if (!spec || typeof spec !== 'object') return null;
    const type = String(spec.type || '').toLowerCase();
    const types = (D.types || []).map((t) => String(t).toLowerCase());
    return types.indexOf(type) === -1 ? null : spec;
  }

  function plainStepText(text, max) {
    const clean = String(text || '')
      .replace(/\$\$?/g, '')
      .replace(/[*`#]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const cap = max || 64;
    if (clean.length <= cap) return clean;
    const cut = clean.slice(0, cap - 1);
    const space = cut.lastIndexOf(' ');
    return (space > 24 ? cut.slice(0, space) : cut).trim() + '…';
  }

  /** The numbered list directly under the "The method" heading, if the lesson has one. */
  function methodList(box) {
    const heads = box.querySelectorAll('h2, h3, h4');
    for (let i = 0; i < heads.length; i += 1) {
      const label = String(heads[i].textContent || '').trim().toLowerCase();
      if (!/^the method\b/.test(label)) continue;
      let node = heads[i].nextElementSibling;
      while (node) {
        if (/^OL$/i.test(node.tagName)) return node;
        if (/^H[234]$/i.test(node.tagName)) break;
        node = node.nextElementSibling;
      }
    }
    return null;
  }

  /**
   * Some lessons arrive without a drawable diagram (older cached lessons, or a
   * reply that skipped it). The method list is already on screen, so draw it as
   * a flow figure instead of leaving the learner with no picture at all.
   */
  function ensureFlowFigure(box, summary) {
    if (!box || !global.VeeDiagram || summary.figures > 0) return;
    const list = methodList(box);
    if (!list) return;
    const items = Array.prototype.slice.call(list.children).filter((n) => n.tagName === 'LI').slice(0, 6);
    if (items.length < 3) return;
    const steps = items.map((li) => plainStepText(li.textContent)).filter((s) => s.length >= 3);
    if (steps.length < 3) return;
    const fig = global.VeeDiagram.render({ type: 'flow', steps, caption: 'The method, step by step.' });
    if (!fig) return;
    list.insertAdjacentElement('afterend', fig);
    summary.figures += 1;
    summary.flowAdded = true;
  }

  // ---------------------------------------------------------- main renderer
  function render(box, text, opts) {
    const options = opts || {};
    if (!box) return null;
    const raw = String(text || '').replace(/\r\n/g, '\n').trim();
    box.textContent = '';
    if (!raw) return null;

    // Split fenced blocks from prose first: fences keep their own content whole.
    const segments = [];
    const fence = /```([^\n`]*)\n([\s\S]*?)```/g;
    let cursor = 0;
    let match;
    while ((match = fence.exec(raw)) !== null) {
      if (match.index > cursor) segments.push({ text: raw.slice(cursor, match.index) });
      segments.push({ lang: String(match[1] || '').trim().toLowerCase(), code: match[2].replace(/\s+$/, '') });
      cursor = match.index + match[0].length;
    }
    if (cursor < raw.length) segments.push({ text: raw.slice(cursor) });

    const summary = { checks: [], figures: 0, examples: 0, tables: [] };
    let lastHeading = '';
    const pending = [];

    function flushPending() {
      while (pending.length) {
        const line = pending.shift().trim();
        if (!line) continue;
        if (/^#{1,2}\s+/.test(line)) {
          const title = line.replace(/^#{1,2}\s+/, '').trim();
          lastHeading = title.toLowerCase();
          const h = el('h3', 'sx-lesson-h', title);
          box.appendChild(h);
          continue;
        }
        if (/^#{3,4}\s+/.test(line)) {
          const title = line.replace(/^#{3,4}\s+/, '').trim();
          const h = el('h4', 'vee-lesson-h3');
          renderInline(h, title);
          box.appendChild(h);
          continue;
        }
        if (/^[-*]\s+/.test(line)) {
          const ul = el('ul', /where it goes wrong|common mistakes|traps/.test(lastHeading) ? 'sx-lesson-list vee-traps' : 'sx-lesson-list');
          const first = line;
          let cur = first;
          let guard = 0;
          while (cur && /^\s*[-*]\s+/.test(cur) && guard < 200) {
            const li = document.createElement('li');
            renderInline(li, cur.trim().replace(/^[-*]\s+/, ''));
            ul.appendChild(li);
            cur = pending.length ? pending.shift().trim() : '';
            guard += 1;
          }
          box.appendChild(ul);
          if (cur) pending.unshift(cur);
          continue;
        }
        if (/^\d+[.)]\s+/.test(line)) {
          const ol = el('ol', 'sx-lesson-list sx-lesson-steps');
          let cur = line;
          let guard = 0;
          while (cur && /^\s*\d+[.)]\s+/.test(cur) && guard < 200) {
            const li = document.createElement('li');
            renderInline(li, cur.trim().replace(/^\d+[.)]\s+/, ''));
            ol.appendChild(li);
            cur = pending.length ? pending.shift().trim() : '';
            guard += 1;
          }
          box.appendChild(ol);
          if (cur) pending.unshift(cur);
          continue;
        }
        if (/^\|/.test(line)) {
          const lines = [line];
          while (pending.length && /^\s*\|/.test(pending[0])) lines.push(pending.shift());
          const table = parseTable(lines);
          if (table) {
            box.appendChild(table);
            summary.tables.push(table);
            continue;
          }
        }
        // paragraph
        const para = [line];
        while (pending.length) {
          const next = pending[0].trim();
          if (!next) { pending.shift(); break; }
          if (/^(#{1,4}\s|[-*]\s|\d+[.)]\s|\|)/.test(next)) break;
          para.push(pending.shift().trim());
        }
        const p = el('p', 'sx-lesson-p');
        renderInline(p, para.join(' '));
        box.appendChild(p);
      }
    }

    segments.forEach((segment) => {
      if (segment.code != null) {
        flushPending();
        const spec = diagramSpecFor(segment.lang, segment.code);
        if (spec) {
          const fig = global.VeeDiagram ? global.VeeDiagram.render(spec) : null;
          if (fig) {
            box.appendChild(fig);
            summary.figures += 1;
          }
        } else if (looksLikeDiagramLang(segment.lang)) {
          // A broken diagram block is never shown to the learner as raw JSON.
        } else {
          box.appendChild(renderCode(segment.lang, segment.code));
        }
        return;
      }
      const lines = segment.text.split('\n');
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        // A "### Check N" opens an interactive checkpoint block.
        if (/^###\s+(?:Check|Try)\b/i.test(trimmed)) {
          flushPending();
          const label = trimmed.replace(/^###\s+/, '').trim();
          const body = [];
          i += 1;
          while (i < lines.length && !/^#{2,3}\s+/.test(lines[i].trim())) {
            body.push(lines[i]);
            i += 1;
          }
          const check = renderCheck(label, body, options);
          if (check) {
            box.appendChild(check);
            if (check.classList.contains('vee-check') && !check.classList.contains('vee-check-static')) {
              summary.checks.push(check);
            }
          }
          continue;
        }
        // A "### Example ..." inside a section becomes a worked-example card.
        if (/^###\s+/.test(trimmed) && /^worked examples/i.test(lastHeading) === false && /example/i.test(trimmed)) {
          flushPending();
          const title = trimmed.replace(/^###\s+/, '').trim();
          const body = [];
          i += 1;
          while (i < lines.length && !/^#{2,3}\s+/.test(lines[i].trim())) {
            body.push(lines[i]);
            i += 1;
          }
          box.appendChild(renderExample(title, body, options));
          summary.examples += 1;
          continue;
        }
        if (/^###\s+/.test(trimmed) && /^worked examples/i.test(lastHeading)) {
          flushPending();
          const title = trimmed.replace(/^###\s+/, '').trim();
          const body = [];
          i += 1;
          while (i < lines.length && !/^#{2,3}\s+/.test(lines[i].trim())) {
            body.push(lines[i]);
            i += 1;
          }
          box.appendChild(renderExample(title, body, options));
          summary.examples += 1;
          continue;
        }
        // Track the section for the "Worked examples" heading when it is still pending.
        const headingHit = trimmed.match(/^#{1,2}\s+(.*)$/);
        if (headingHit) {
          lastHeading = headingHit[1].toLowerCase();
        }
        pending.push(line);
        i += 1;
      }
    });
    flushPending();
    if (!options.prose) ensureFlowFigure(box, summary);

    if (typeof options.typeset === 'function') options.typeset();
    summary.firstCheck = summary.checks[0] || null;
    summary.firstFigure = box.querySelector('.vee-fig');
    return summary;
  }

  function renderProse(box, text, opts) {
    const options = Object.assign({ prose: true }, opts || {});
    return render(box, text, options);
  }

  /**
   * Render one tool-written block. Each block is its own wrapper so the page
   * can place a visual placeholder between blocks and keep streaming order.
   */
  function renderBlock(container, markdown, opts) {
    if (!container) return null;
    const options = Object.assign({}, opts || {}, { prose: true });
    let wrapper;
    if (options.inPlace) {
      wrapper = container;
      wrapper.classList.add('vee-block');
      if (options.blockId && !wrapper.dataset.blockId) wrapper.dataset.blockId = String(options.blockId);
    } else {
      wrapper = document.createElement('div');
      wrapper.className = 'vee-block';
      if (opts && opts.blockId) wrapper.dataset.blockId = String(opts.blockId);
      container.appendChild(wrapper);
    }
    options.inPlace = false;
    const summary = render(wrapper, markdown, options);
    wrapper._veeSummary = summary;
    return wrapper;
  }

  global.VeeLesson = { render, renderProse, renderBlock, renderInline };
})(window);
