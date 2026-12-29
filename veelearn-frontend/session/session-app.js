/**
 * Session page controller.
 *
 * One question on screen at a time, graded on the server. The page never decides
 * whether an answer is right — it renders whatever the engine returns, so a
 * modified client cannot award itself XP or a mastery dot.
 */
(function () {
  const API_BASE_URL = (() => {
    const host = window.location.hostname;
    if (host.includes('veelearn.org')) return 'https://api.veelearn.org';
    if (host.includes('github.io')) return 'https://veelearn.onrender.com';
    if (host === 'localhost' || host === '127.0.0.1') return 'http://localhost:3000';
    return window.location.origin;
  })();

  // The session is an httpOnly cookie, so there is no token to read here. Ask the
  // API who we are; only a request it rejects sends the visitor back to sign in.
  const token = null;
  (async () => {
    try {
      const me = await fetch(`${API_BASE_URL}/api/users/me`, { credentials: 'include' });
      if (me.status === 401 || me.status === 403) window.location.href = 'index.html';
    } catch (_) { /* offline: leave the page alone */ }
  })();

  const params = new URLSearchParams(window.location.search);
  const storedMinutes = parseInt((() => { try { return localStorage.getItem('learnerSessionMinutes') || ''; } catch (_) { return ''; } })(), 10);
  const requestedMinutes = Math.min(90, Math.max(5, parseInt(params.get('minutes') || '', 10) || storedMinutes || 15));
  const requestedTrack = params.get('track') || '';
  const requestedMode = params.get('mode') || '';
  const requestedCourse = params.get('course') || '';
  const requestedSession = params.get('session') || '';

  const esc = (window.SessionMap && window.SessionMap.esc) || String;
  const dotsHtml = (window.SessionMap && window.SessionMap.dotsHtml) || (() => '');
  const trackName = (window.SessionMap && window.SessionMap.trackName) || ((t) => t || 'Practice');

  const el = (id) => document.getElementById(id);

  // MathJax arrives async; every render asks it to typeset the live nodes so a
  // stem like $(x-r)^2$ never shows as raw dollars.
  let mathPending = false;

  function mathReady() {
    const mj = window.MathJax;
    return !!(mj && mj.startup && typeof mj.typesetPromise === 'function');
  }

  /**
   * MathJax is loaded async, so the first renders happen before it exists. Rather
   * than dropping those calls (which is why LaTeX only appeared after answering,
   * when a later render happened to land), remember that a typeset is owed and
   * run it the moment the typesetter is up.
   */
  let typesetTimer = null;

  /**
   * MathJax rejects a typeset call made while it is still working on the previous
   * one (which is exactly what happens when a streamed lesson is being typeset as
   * the first question appears). Coalesce the calls, and retry if it was busy —
   * otherwise the stem kept its raw dollars until some later render.
   */
  function typesetContent() {
    if (!mathReady()) {
      mathPending = true;
      const wait = () => {
        if (mathReady()) {
          if (mathPending) {
            mathPending = false;
            typesetContent();
          }
          return;
        }
        setTimeout(wait, 120);
      };
      setTimeout(wait, 120);
      return;
    }
    clearTimeout(typesetTimer);
    typesetTimer = setTimeout(() => runTypeset(0), 60);
  }

  function runTypeset(attempt) {
    const nodes = ['sx-stem', 'sx-options', 'sx-feedback', 'sx-hintbox', 'sx-intro-text', 'sx-ask-log']
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    if (!nodes.length) return;
    Promise.resolve(window.MathJax.startup.promise)
      .then(() => window.MathJax.typesetPromise(nodes))
      .catch(() => {
        if (attempt < 6) setTimeout(() => runTypeset(attempt + 1), 220);
      });
  }

  const state = {
    id: null,
    session: null,
    item: null,
    question: null,
    hints: 0,
    qStart: 0,
    deadline: 0,
    timer: null,
    busy: false,
    solved: false,
    ending: false,
    ended: false,
    introSeen: new Set(),
    map: null,
    coach: null,
    visualReady: false,
    // Voice (TTS). Off by the learner's saved choice; every failure is silent.
    voiceOn: readVoicePref(),
    voiceAudio: null,
    voiceToken: 0,
    voiceWaiters: [],
    voiceCache: new Map(),
    voiceDownUntil: 0,
    voiceFail: null,
    readBtn: null,
    fx: null,
    loader: null,
    helpOpen: false
  };

  const TIER_LABEL = { 1: 'recall', 2: 'apply', 3: 'stretch', 4: 'challenge' };

  // ------------------------------------------------------------------ helpers
  async function api(path, body, timeout = 40000) {
    // A request that never settles used to leave `busy` true forever, which reads
    // as "the buttons stopped working". Every call now has a deadline.
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
    let res;
    try {
      res = await fetch(`${API_BASE_URL}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: Object.assign(
          token ? { Authorization: `Bearer ${token}` } : {},
          body ? { 'Content-Type': 'application/json' } : {}
        ),
        credentials: 'include',
        body: body ? JSON.stringify(body) : undefined,
        signal: controller ? controller.signal : undefined
      });
    } catch (err) {
      throw new Error(
        err && err.name === 'AbortError' ? 'That took too long. Try again.' : 'Network error. Try again.'
      );
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (res.status === 401 || res.status === 403) {
      localStorage.removeItem('token');
      window.location.href = 'index.html';
      throw new Error('Please sign in again');
    }

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.success === false) {
      const failure = new Error(payload.message || `Something went wrong (${res.status})`);
      failure.status = res.status;
      throw failure;
    }
    return payload.data;
  }

  /** Poll / retry one DeepSeek visual job for the current session. */
  function fetchVisual(visualId) {
    return api(`/api/session/${state.id}/visual/${encodeURIComponent(visualId)}`);
  }
  function retryVisual(visualId) {
    return api(`/api/session/${state.id}/visual/${encodeURIComponent(visualId)}/retry`, {}, 80000);
  }

  /** An authored flow/method diagram shown when a generated visual fails. */
  function authoredFallbackDiagram(fallbackHost, sourceHost) {
    if (!fallbackHost || !window.VeeDiagram || typeof window.VeeDiagram.render !== 'function') return false;
    const shorten = (s) => {
      const clean = String(s || '').replace(/\$\$?/g, '').replace(/[*`#]/g, '').replace(/\s+/g, ' ').trim();
      return clean.length > 72 ? clean.slice(0, 70).trim() + '…' : clean;
    };
    let steps = [];
    if (sourceHost && sourceHost.querySelectorAll) {
      const lists = sourceHost.querySelectorAll('ol');
      for (let i = 0; i < lists.length; i += 1) {
        const items = Array.prototype.slice
          .call(lists[i].children)
          .filter((n) => n.tagName === 'LI')
          .map((n) => shorten(n.textContent))
          .filter((s) => s.length >= 3)
          .slice(0, 6);
        if (items.length >= 2) {
          steps = items;
          break;
        }
      }
    }
    if (steps.length < 2) steps = ['Read what is given', 'Name what is asked', 'Choose the rule', 'Solve and check'];
    try {
      const fig = window.VeeDiagram.render({ type: 'flow', steps, caption: 'The method, step by step.' });
      if (fig) {
        fallbackHost.appendChild(fig);
        return true;
      }
    } catch (_) {}
    return false;
  }

  /**
   * Ordered block + visual stream shared by lesson teaching and Ask Vee.
   * Blocks arrive as `block` events; a partial `write_block` streams as
   * `block_delta`; `visual` places a live placeholder immediately.
   */
  function createBlockStream(host, opts = {}) {
    const blockNodes = new Map();
    const visualNodes = new Map();
    const markdownText = new Map();
    let preview = null;
    let previewCall = '';
    let previewText = '';
    let previewPaint = 0;
    let visualCount = 0;
    let blockCount = 0;

    const findNode = (id) => {
      if (!id) return null;
      for (const node of host.children) {
        if (node.dataset && node.dataset.blockId === String(id)) return node;
      }
      return null;
    };
    const insertAfter = (node, afterId) => {
      const anchor = findNode(afterId);
      if (anchor && anchor.parentNode === host) {
        anchor.insertAdjacentElement('afterend', node);
      } else {
        host.appendChild(node);
      }
    };
    const removePreview = () => {
      if (preview && preview.parentNode) preview.parentNode.removeChild(preview);
      preview = null;
      previewCall = '';
      previewText = '';
    };
    const reactOpts = () => ({
      typeset: typesetContent,
      onReact: (kind, node, picked) => {
        if (window.Mascot) {
          if (kind === 'correct') Mascot.react('right');
          else {
            Mascot.react('wrong');
            if (kind === 'solution') Mascot.say('Read each step, then say the method back in your own words.', 3200);
          }
          if (picked) ink(() => Mascot.pointAt(picked, { mood: kind === 'correct' ? 'cheer' : 'thinking' }));
        }
      },
      onPoint: (node) => {
        if (state.visualReady && window.Mascot) ink(() => Mascot.pointAt(node));
      }
    });

    function paintBlock(node, markdown, id) {
      node.className = 'vee-block';
      node.dataset.blockId = String(id || '');
      if (window.VeeLesson && typeof VeeLesson.renderBlock === 'function') {
        try {
          const block = VeeLesson.renderBlock(node, markdown, Object.assign({ inPlace: true }, reactOpts()));
          if (!block) renderLesson(node, markdown);
        } catch (_) {
          renderLesson(node, markdown);
        }
      } else {
        renderLesson(node, markdown);
      }
    }

    function addBlock(data) {
      if (!data || !data.markdown) return;
      const id = String(data.id || `blk_${++blockCount}`);
      removePreview();
      let node = blockNodes.get(id) || findNode(id);
      if (!node) {
        node = document.createElement('div');
        node.className = 'vee-block';
        node.dataset.blockId = id;
        blockNodes.set(id, node);
        insertAfter(node, data.afterId);
        blockCount += 1;
      }
      markdownText.set(id, data.markdown);
      paintBlock(node, data.markdown, id);
      typesetContent();
      if (host.id === 'sx-intro-text') {
        const status = el('sx-teach-status');
        if (status) status.hidden = true;
      }
      if (state.visualReady && window.Mascot) Mascot.mood('talking');
    }

    function addVisual(data) {
      if (!data || !data.visualId) return;
      const id = String(data.id || `v_${data.visualId}`);
      if (visualNodes.has(id) || findNode(id)) return;
      removePreview();
      let node;
      if (window.VeeVisual) {
        node = VeeVisual.create(
          {
            visualId: data.visualId,
            kind: data.kind,
            title: data.title,
            width: data.width,
            height: data.height,
            alt: data.alt
          },
          {
            fetchVisual,
            retryVisual,
            fallback: opts.fallback || ((fallbackHost) => authoredFallbackDiagram(fallbackHost, host))
          }
        );
      } else {
        node = document.createElement('div');
        node.className = 'vee-visual vee-visual-fallback-box';
        const note = document.createElement('p');
        note.className = 'vee-visual-fallback';
        note.textContent = `${data.title || 'Visual'} could not load in this browser. Continue reading above.`;
        node.appendChild(note);
      }
      node.dataset.blockId = id;
      node.dataset.visualBlock = id;
      visualNodes.set(id, node);
      insertAfter(node, data.afterId);
      visualCount += 1;
    }

    function showPreview(callId, text) {
      if (!text) return;
      const key = String(callId || 'live');
      if (previewCall !== key) {
        removePreview();
        previewCall = key;
        preview = document.createElement('div');
        preview.className = 'vee-block is-preview';
        preview.dataset.previewCall = key;
        host.appendChild(preview);
      }
      if (text.length <= previewText.length && preview.classList.contains('has-live')) return;
      previewText = text;
      if (host.id === 'sx-intro-text') {
        const status = el('sx-teach-status');
        if (status) status.hidden = true;
      }
      if (Date.now() - previewPaint < 90 && preview.classList.contains('has-live')) return;
      previewPaint = Date.now();
      preview.classList.add('has-live');
      if (window.VeeLesson) {
        try {
          VeeLesson.render(preview, text, { prose: true });
        } catch (_) {
          preview.textContent = text;
        }
      } else {
        preview.textContent = text;
      }
      preview.classList.add('is-preview');
      preview.dataset.previewCall = key;
    }

    function handle(event, data) {
      if (!data) return false;
      if (event === 'block_delta' && data.text) {
        showPreview(data.callId, data.text);
        return true;
      }
      if (event === 'block') {
        addBlock(data);
        return true;
      }
      if (event === 'visual') {
        addVisual(data);
        return true;
      }
      return false;
    }

    /** Reconcile the final `done` block list and drop any partial preview. */
    function reconcile(blocks) {
      removePreview();
      if (!Array.isArray(blocks)) return;
      let prev = null;
      for (const block of blocks) {
        if (!block || !block.id) continue;
        if (block.type === 'visual' && block.visualId) {
          if (!visualNodes.has(block.id)) {
            addVisual({
              id: block.id,
              visualId: block.visualId,
              kind: block.kind,
              title: block.title,
              width: block.width,
              height: block.height,
              alt: block.alt,
              afterId: prev
            });
          }
        } else if (block.type === 'markdown' && block.markdown) {
          if (!blockNodes.has(block.id)) addBlock(Object.assign({}, block, { afterId: prev }));
        }
        prev = block.id;
      }
      removePreview();
    }

    return {
      handle,
      addBlock,
      addVisual,
      reconcile,
      removePreview,
      hasContent: () => blockNodes.size > 0 || visualCount > 0,
      text: () => {
        const out = [];
        for (const node of host.children) {
          const id = node.dataset && node.dataset.blockId;
          if (id && markdownText.has(id)) out.push(markdownText.get(id));
        }
        return out.join('\n\n');
      }
    };
  }

  function showError(message) {
    const box = el('sx-error');
    if (!box) return;
    box.textContent = message || 'Something went wrong. Try again.';
    box.hidden = false;
  }

  function hideError() {
    const box = el('sx-error');
    if (box) {
      box.hidden = true;
      box.textContent = '';
    }
  }

  // ------------------------------------------------------------------ loader
  const LOADER_CAPTIONS = [
    'Warming up Vee…',
    'Picking your next question…',
    'Shuffling your focus…',
    'Charging the arena…',
    'Almost ready…'
  ];

  function initLoader() {
    const host = el('sx-loader');
    if (!host || state.loader) return;
    if (window.VeeFX && typeof window.VeeFX.assembleLoader === 'function') {
      state.loader = window.VeeFX.assembleLoader(host, {
        captions: LOADER_CAPTIONS,
        minMs: 1300,
        onRetry: () => retryBoot()
      });
    }
  }

  function finishLoader() {
    const loader = state.loader;
    state.loader = null;
    if (loader) return loader.finish();
    const host = el('sx-loader');
    if (host) host.hidden = true;
    return Promise.resolve();
  }

  function failLoader(message) {
    if (state.loader) {
      state.loader.fail(message || 'Could not load your session.', () => retryBoot());
      return;
    }
    const host = el('sx-loader');
    if (host) host.hidden = true;
    showError(message);
  }

  function retryBoot() {
    hideError();
    if (state.loader) state.loader.retry();
    else initLoader();
    boot();
  }

  function setHelpSheet(open) {
    const sheet = el('sx-help-sheet');
    const btn = el('sx-help-btn');
    if (!sheet) return;
    state.helpOpen = !!open;
    sheet.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function hideCards() {
    stopVoiceAudio();
    if (window.Board && Board.isOpen()) Board.close();
    ['sx-intro', 'sx-question-card', 'sx-summary'].forEach((id) => {
      const node = el(id);
      if (node) node.hidden = true;
    });
  }

  // -------------------------------------------------------------------- timer
  function formatClock(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function stopTimer() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function paintTimer() {
    const left = Math.max(0, state.deadline - Date.now());
    const node = el('sx-timer');
    if (node) {
      node.textContent = formatClock(left);
      node.classList.toggle('is-low', left < 60000);
    }
    if (left <= 0) {
      stopTimer();
      finish('time');
    }
  }

  function startTimer(remainingMs) {
    stopTimer();
    state.deadline = Date.now() + Math.max(0, Number(remainingMs) || 0);
    paintTimer();
    state.timer = setInterval(paintTimer, 1000);
  }

  // -------------------------------------------------------------------- focus
  /**
   * The rail lists one skill per row, grouped by the unit it belongs to. Each
   * row's single circle is that skill (not a four-dot mastery strip): the count
   * matches the skills in the unit, hovering names the skill and its level, and
   * a completed skill's circle fills in as the plan advances.
   */
  function renderFocus(focus, activeId) {
    const list = el('sx-focus');
    if (!list) return;
    const groups = [];
    (focus || []).forEach((f) => {
      const key = f.unitLabel || (f.unitIndex ? `Unit ${f.unitIndex}` : 'This session');
      let group = groups.find((g) => g.key === key);
      if (!group) {
        group = { key, items: [] };
        groups.push(group);
      }
      group.items.push(f);
    });

    list.innerHTML = groups
      .map((group) => {
        const done = group.items.filter((f) => f.status === 'done').length;
        const rows = group.items
          .map((f) => {
            const isActive = Number(f.id) === Number(activeId);
            const level = Math.max(0, Math.min(4, Number(f.level) || 0));
            // A unit that closed below the gate is not "done": it is not solid yet,
            // and the rail says so instead of showing a tick at 2 of 4.
            const gate = Math.max(1, Math.min(4, Number(f.gate) || 3));
            const weak = f.status === 'done' && level < gate;
            const mark = weak ? '!' : f.status === 'done' ? '✓' : f.status === 'deferred' ? '–' : isActive ? '●' : '○';
            const cls = ['sx-focus-item'];
            if (weak) cls.push('is-weak');
            else if (f.status === 'done') cls.push('is-done');
            else if (f.status === 'deferred') cls.push('is-deferred');
            else if (isActive) cls.push('is-active');
            const state = weak
                ? 'not solid yet'
                : f.status === 'done'
                  ? 'done'
                  : isActive
                    ? 'current skill'
                    : 'not started';
            const tip = `${f.name} — ${state}, mastery ${level} of 4${weak ? `, needs ${gate}` : ''}`;
            return `<li class="${cls.join(' ')}" title="${esc(tip)}">
          <span class="sx-focus-mark" title="${esc(f.name)}" aria-hidden="true">${mark}</span>
          <span class="sx-focus-name">${esc(f.name)}</span>
          ${f.isReview ? '<span class="sx-badge">review</span>' : ''}
          <span class="sx-focus-level" title="Mastery ${level} of 4">${level}/4${weak ? `<span class="sx-focus-gate">→${gate}</span>` : ''}</span>
        </li>`;
          })
          .join('');
        return `<li class="sx-focus-unit">
          <p class="sx-unit-name"><span>${esc(group.key)}</span><span class="sx-unit-count">${done}/${group.items.length}</span></p>
          <ul class="sx-unit-skills">${rows}</ul>
        </li>`;
      })
      .join('');
  }

  // -------------------------------------------------------------------- cards
  /**
   * A lesson written now, for this unit, streamed as the model types it. The
   * static `item.intro` is only the seed: the learner watches it being written
   * instead of being handed the finished paragraph after a spinner.
   *
   * A vague unit can make the tutor think out loud ("The user wants me to…").
   * That is not a lesson: planning lines are dropped here, and every remaining
   * section is kept — a lesson with worked examples has many paragraphs, so
   * keeping only the last one (the old behaviour) threw the teaching away.
   */
  const PLANNING_TELL =
    /(the user wants|the user is asking|the user asked|the learner wants|i need to teach|i should teach|i should interpret|given the ambiguity|the safest approach is|that actually makes sense|the most sensible interpretation|as an ai|these instructions|this prompt|word count|let me (?:think|plan|write|draft|work out))/i;
  const PLANNING_LEAD =
    /^(the user|the learner|i need to|i should|i'll|i will now|let me|we need to|okay,?\s+(?:so|let)|hmm\b|wait\b|given the ambiguity|the most sensible|plan:|draft:|outline of the lesson|thinking:)/i;
  // The brief's own sentences, quoted back by the model instead of taught.
  const BRIEF_ECHO =
    /(named in one line|two to four short paragraphs|state the example in its own sentence|slightly harder example worked the same way|the mistake learners usually make here|teach from the unit material|never use one of this unit|draw a picture with a small github-style|finish every sentence, every step|shape it exactly like this|the outline material covers|structure plan:|the final task gives)/i;

  function cleanLesson(text, opts) {
    let raw = String(text || '').trim();
    if (!raw) return '';
    raw = raw
      .replace(/<(?:thinking|thought|reasoning|scratchpad)>[\s\S]*?<\/(?:thinking|thought|reasoning|scratchpad)>/gi, ' ')
      .replace(/^\s*(?:thinking|planning|reasoning|analysis|scratchpad)\s*:[^\n]*(?:\n(?!\s*\n)[^\n]*)*/i, ' ')
      .trim();
    if (!raw) return '';

    const kept = [];
    let dropping = false;
    raw.split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        dropping = false;
        kept.push('');
        return;
      }
      // A section heading always belongs to the lesson.
      if (/^#{1,4}\s/.test(trimmed)) {
        dropping = false;
        kept.push(trimmed);
        return;
      }
      if (dropping) return;
      const meta =
        PLANNING_TELL.test(trimmed) ||
        BRIEF_ECHO.test(trimmed) ||
        (PLANNING_LEAD.test(trimmed) && /\b(i|me|we|the user|the learner)\b/i.test(trimmed.slice(0, 40)));
      if (meta) {
        dropping = true;
        return;
      }
      kept.push(trimmed);
    });

    let out = kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    // The lesson starts at its first heading; everything before one is the model
    // quoting the brief or planning, which must never be typed onto the card.
    const heading = out.search(/^#{2,3}\s+\S/m);
    if (heading > 0) out = out.slice(heading).trim();
    else if (heading < 0 && opts && opts.requireHeading) return '';
    return out.length >= 40 ? out : '';
  }

  /** **bold** only; everything else stays text so MathJax still sees $...$. */
  function renderInline(node, text) {
    String(text || '')
      .split(/\*\*([^*]{1,160})\*\*/g)
      .forEach((part, i) => {
        if (!part) return;
        if (i % 2 === 1) {
          const strong = document.createElement('strong');
          strong.textContent = part;
          node.appendChild(strong);
        } else {
          node.appendChild(document.createTextNode(part));
        }
      });
  }

  /**
   * The learning section: the model writes "## The idea", worked examples with
   * numbered steps and a "Watch out" block. Render those as real headings, lists
   * and tables so a long lesson reads like a lesson instead of one wall of text.
   */
  function renderLesson(box, text) {
    if (!box) return null;
    const raw = String(text || '').trim();
    box.textContent = '';
    if (!raw) return null;

    let firstTable = null;

    // A fenced block is a picture/diagram the model drew in text: keep it as
    // preformatted text instead of letting the backticks spill into a paragraph.
    const segments = [];
    const fence = /```[a-zA-Z]*\r?\n([\s\S]*?)```/g;
    let cursor = 0;
    let match;
    while ((match = fence.exec(raw)) !== null) {
      if (match.index > cursor) segments.push({ text: raw.slice(cursor, match.index) });
      segments.push({ code: match[1].replace(/\s+$/, '') });
      cursor = match.index + match[0].length;
    }
    if (cursor < raw.length) segments.push({ text: raw.slice(cursor) });

    const blocks = [];
    segments.forEach((segment) => {
      if (segment.code != null) {
        blocks.push({ code: segment.code });
        return;
      }
      segment.text
        .split(/\n{2,}/)
        .map((block) => block.trim())
        .filter(Boolean)
        .forEach((block) => blocks.push({ text: block }));
    });

    blocks.forEach((entry) => {
      if (entry.code != null) {
        const pre = document.createElement('pre');
        pre.className = 'sx-lesson-pre';
        pre.textContent = entry.code;
        box.appendChild(pre);
        return;
      }
      const block = entry.text;
      {
        const lines = block
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        if (!lines.length) return;

        const head = lines[0].match(/^#{1,4}\s+(.*)$/);
        if (head) {
          const h = document.createElement('h3');
          h.className = 'sx-lesson-h';
          h.textContent = head[1].replace(/[:.]+$/, '');
          box.appendChild(h);
          lines.shift();
          if (!lines.length) return;
        }

        if (lines.every((l) => /^[-*•]\s+/.test(l))) {
          const ul = document.createElement('ul');
          ul.className = 'sx-lesson-list';
          lines.forEach((l) => {
            const li = document.createElement('li');
            renderInline(li, l.replace(/^[-*•]\s+/, ''));
            ul.appendChild(li);
          });
          box.appendChild(ul);
          return;
        }

        if (lines.every((l) => /^\d+[.)]\s+/.test(l))) {
          const ol = document.createElement('ol');
          ol.className = 'sx-lesson-list sx-lesson-steps';
          lines.forEach((l) => {
            const li = document.createElement('li');
            renderInline(li, l.replace(/^\d+[.)]\s+/, ''));
            ol.appendChild(li);
          });
          box.appendChild(ol);
          return;
        }

        if (lines.some((l) => /^\|/.test(l))) {
          const holder = document.createElement('div');
          holder.className = 'sx-lesson-table';
          const table = renderTables(holder, lines.join('\n'));
          if (table) {
            box.appendChild(holder);
            if (!firstTable) firstTable = table;
            return;
          }
        }

        const p = document.createElement('p');
        p.className = 'sx-lesson-p';
        renderInline(p, lines.join(' '));
        box.appendChild(p);
      }
    });

    return firstTable || box.querySelector('.sx-table');
  }

  function paintSentences(box, text) {
    const raw = String(text || '');
    const parts = raw.match(/[^.!?\n]*[.!?]+[\s]*|\n+|.+$/g) || [];
    box.textContent = '';
    const spans = [];
    parts.forEach((part) => {
      if (!part) return;
      const span = document.createElement('span');
      span.className = 'sx-sent';
      span.textContent = part;
      box.appendChild(span);
      spans.push(span);
    });
    return spans;
  }

  /**
   * Once the lesson is on screen, underline the parts worth remembering.
   * MathJax rewrites the paragraph, so the anchor is the block and the phrase is
   * matched against the text actually rendered — a span would already be gone.
   */
  function underlineKeyParts(box, text) {
    if (!state.visualReady || !window.Annotate || !box) return;
    const shown = String(box.innerText || box.textContent || '').replace(/\s+/g, ' ');
    const src = String(text || shown).replace(/\s+/g, ' ');
    const sentences = (src.match(/[^.!?]*[.!?]+/g) || [src]).map((s) => s.trim()).filter((s) => s.length > 24);
    if (!sentences.length) return;
    const math = sentences.find((s) => /\$[^$]+\$/.test(s));
    const rule = sentences.find((s) => /\b(because|means|remember|rule|key|notice|so)\b/i.test(s));
    const picks = [math || rule || sentences[0]].filter(Boolean);
    picks.forEach((sentence, i) => {
      const clean = sentence.replace(/\$[^$]*\$/g, ' ').replace(/\s+/g, ' ').trim();
      const words = clean.split(' ').filter(Boolean);
      // Start on something worth underlining, not on "It" or "So".
      const lead = /^(it|this|that|they|so|and|but|then)$/i.test(words[0] || '') ? 1 : 0;
      const body = words.slice(lead);
      let phrase = '';
      for (let n = Math.min(7, body.length); n >= 3; n -= 1) {
        const slice = body.slice(0, n);
        // Do not end a passage on a preposition or a joining word.
        if (/^(from|of|to|in|for|with|and|or|but|so|the|a|an)$/i.test(slice[slice.length - 1] || '')) continue;
        const cand = slice.join(' ').replace(/[,;:]$/, '');
        if (cand.length >= 8 && shown.includes(cand)) {
          phrase = cand;
          break;
        }
      }
      if (!phrase) return;
      setTimeout(() => {
        if (!box.getClientRects().length) return;
        ink(() => Annotate.underline({ anchor: box, text: phrase, ms: 420 }));
      }, 260 + i * 340);
    });
  }

  /** While a lesson streams, hide code fences (diagrams are drawn when it ends). */
  function stripFencesForStream(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/```[\s\S]*$/, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function streamTeach(container, { silent, fresh } = {}) {
    if (!state.id) return '';
    const box = container || el('sx-intro-text');
    if (!box) return '';
    const listenBtn = el('sx-intro-listen');
    if (listenBtn && box.id === 'sx-intro-text') listenBtn.disabled = true;
    if (window.VeeVisual) VeeVisual.destroyAll(box);
    box.textContent = '';
    box.classList.add('is-streaming');
    const status = el('sx-teach-status');
    // Nothing is on the card until the first heading arrives, so say what is
    // happening rather than leaving an empty box with a cursor in it.
    if (status) status.hidden = false;

    const stream = createBlockStream(box);
    let text = '';
    let streamError = '';
    let streamDone = false;
    let typesetAt = 0;
    let lastPaint = 0;
    try {
      const res = await fetch(`${API_BASE_URL}/api/session/${state.id}/teach`, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: `Bearer ${token}` } : {}),
        credentials: 'include',
        // A fresh lesson is a different explanation, not the same text replayed.
        body: JSON.stringify(fresh ? { fresh: true } : {})
      });
      if (!res.ok || !res.body) throw new Error('teach unavailable');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const lines = frame.split('\n');
          const event = (lines.find((l) => l.startsWith('event:')) || '').slice(6).trim();
          const dataLine = lines.find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          let data = {};
          try {
            data = JSON.parse(dataLine.slice(5).trim());
          } catch (_) {
            continue;
          }
          if (event === 'block_delta' || event === 'block' || event === 'visual') {
            stream.handle(event, data);
            continue;
          }
          if (event === 'error') {
            streamError = String(data.message || 'The lesson could not be generated.');
            continue;
          }
          if (event === 'delta' && data.t && !stream.hasContent()) {
            // Legacy cached lesson: one chunk at a time, the model's own token.
            text += data.t;
            if (Date.now() - lastPaint > 90) {
              lastPaint = Date.now();
              // Headings are markers, not words: while the lesson is being typed
              // they would appear as "##". They become real headings at the end.
              const live = stripFencesForStream(cleanLesson(text, { requireHeading: true })).replace(/^#{1,4}\s+/gm, '');
              if (live && status) status.hidden = true;
              paintSentences(box, live);
              if (live && state.visualReady && window.Mascot) Mascot.mood('talking');
            }
            if (Date.now() - typesetAt > 700) {
              typesetAt = Date.now();
              typesetContent();
            }
          } else if (event === 'done') {
            streamDone = true;
            if (Array.isArray(data.blocks)) stream.reconcile(data.blocks);
            if (data.text) text = data.text;
            if (!stream.hasContent() && data.text) paintSentences(box, cleanLesson(text));
          }
        }
      }
    } catch (_) {
      if (!stream.hasContent() && !streamError) text = box.textContent || '';
    }
    if (!stream.hasContent() && streamError) {
      const base = String(text || '').trim();
      text = !streamDone && base ? base + '\n\n(' + streamError + ')' : streamError;
    }

    box.classList.remove('is-streaming');
    if (listenBtn) listenBtn.disabled = false;
    if (status) status.hidden = true;
    if (stream.hasContent()) {
      // Tool-built lesson: every text block is already in place and any visual
      // placeholders keep polling on their own. Practice can start now.
      stream.removePreview();
      typesetContent();
      const blockText = String(text || stream.text() || box.textContent || '').trim();
      if (box.getClientRects().length && state.visualReady && window.Mascot) {
        const first =
          box.querySelector('.vee-visual') ||
          box.querySelector('.vee-example') ||
          box.querySelector('.vee-check') ||
          box.querySelector('.sx-lesson-h');
        if (first) setTimeout(() => ink(() => Mascot.pointAt(first)), 600);
        if (!state.lessonGreeted && box.id === 'sx-intro-text') {
          state.lessonGreeted = true;
          setTimeout(() => {
            Mascot.greet();
            Mascot.say('I wrote this lesson for you. Try each check before you open its solution. Ask me anything.', 4200);
          }, 750);
        }
      }
      return cleanLesson(blockText) || blockText || box.textContent || '';
    }

    // ---- legacy path: cached lessons written before tool mode still stream as
    // plain markdown (including fenced diagram blocks).
    text = cleanLesson(text) || String(text || '');
    if (!String(text).trim() && state.item && state.item.intro) {
      text = state.item.intro;
      paintSentences(box, text);
    }
    // The finished lesson becomes real lesson UI: worked-example cards,
    // code-drawn diagrams, and "Try it yourself" checks that reveal the full
    // method only after the learner has tried. If the renderer is unavailable
    // the plain section renderer below still lays the lesson out.
    let summary = null;
    if (box.id === 'sx-intro-text' && window.VeeLesson) {
      summary = VeeLesson.render(box, text, {
        typeset: typesetContent,
        onReact: (kind, cardNode, picked) => {
          if (window.Mascot) {
            if (kind === 'correct') {
              Mascot.react('right');
            } else {
              Mascot.react('wrong');
              if (kind === 'solution') Mascot.say('Read each step, then say the method back in your own words.', 3200);
            }
            if (picked) ink(() => Mascot.pointAt(picked, { mood: kind === 'correct' ? 'cheer' : 'thinking' }));
          }
        },
        onPoint: (node) => {
          if (state.visualReady && window.Mascot) ink(() => Mascot.pointAt(node));
        }
      });
    }
    if (!summary) {
      const table = renderLesson(box, text);
      typesetContent();
      if (!box.getClientRects().length) return text;
      if (table && state.visualReady && window.Mascot) {
        Promise.resolve(Mascot.pointAt(table)).catch(() => {});
      } else {
        underlineKeyParts(box, text);
      }
      return text;
    }
    typesetContent();
    if (!box.getClientRects().length) return text;
    if (state.visualReady && window.Mascot) {
      // Point once, at the picture first: a diagram is the clearest thing to
      // look at, then the first worked example. Never chase streaming text.
      const first =
        box.querySelector('.vee-fig') ||
        box.querySelector('.vee-example') ||
        box.querySelector('.vee-check') ||
        box.querySelector('.sx-lesson-h');
      if (first) setTimeout(() => ink(() => Mascot.pointAt(first)), 600);
      if (!state.lessonGreeted) {
        state.lessonGreeted = true;
        setTimeout(() => {
          Mascot.greet();
          Mascot.say('I wrote this lesson for you. Try each check before you open its solution. Ask me anything.', 4200);
        }, 750);
      }
    }
    return text;
  }

  function showIntro(sessionState) {
    const item = sessionState.item;
    hideCards();
    el('sx-loading').hidden = true;
    el('sx-intro').hidden = false;
    if (window.SessionArena) window.SessionArena.paintProgress(sessionState.focus, item);
    el('sx-intro-kicker').textContent = item.isReview ? 'Review' : 'Lesson with Vee';
    el('sx-intro-skill').textContent = item.name;
    el('sx-intro-text').textContent = item.intro || '';
    el('sx-intro-start').textContent = 'Start practice';
    el('sx-intro-start').disabled = true;
    const lessonLog = el('sx-lesson-ask-log');
    if (lessonLog) {
      lessonLog.innerHTML = '';
      lessonLog.hidden = true;
    }
    const lessonInput = el('sx-lesson-ask-input');
    if (lessonInput) lessonInput.value = '';
    const lessonBtn = el('sx-lesson-ask-btn');
    if (lessonBtn) {
      lessonBtn.disabled = false;
      lessonBtn.textContent = 'Ask Vee';
    }
    if (state.visualReady && window.Mascot) {
      Mascot.mood('talking');
    }

    const teachBtn = el('sx-intro-teach');
    let taught = false;
    const teach = async () => {
      if (teachBtn) {
        teachBtn.disabled = true;
        teachBtn.textContent = 'Writing…';
      }
      // The first arrival writes the lesson; every press after that asks for a
      // different explanation of the same idea. Start practice turns on when the
      // lesson TEXT finishes — visual jobs keep polling independently after.
      try {
        await streamTeach(el('sx-intro-text'), { fresh: taught });
      } finally {
        taught = true;
        if (teachBtn) {
          teachBtn.disabled = false;
          teachBtn.textContent = 'Explain it again';
        }
        const start = el('sx-intro-start');
        if (start) {
          start.disabled = false;
          start.textContent = 'Start practice';
        }
      }
    };
    if (teachBtn) teachBtn.onclick = teach;
    // Teach on arrival: the first thing a learner sees is Vee explaining, and the
    // text is being written while they read it.
    teach();
    // Meanwhile the unit's first question is being written server-side. Fetch it
    // in the background so "Let's go" usually has it already.
    if (!sessionState.question) {
      api(`/api/session/${state.id}`)
        .then((next) => {
          if (next && next.question) state.prefetched = next;
        })
        .catch(() => {});
    }

    const btn = el('sx-intro-start');
    btn.disabled = true;
    btn.textContent = 'Start practice';
    btn.onclick = () => {
      state.introSeen.add(Number(item.id));
      state.item = item;
      if (sessionState.question) {
        showQuestion(sessionState.question, item);
        return;
      }
      // No card yet: the server writes one on demand, so wait for it instead of
      // bouncing between intro and a refresh that never resolves.
      if (state.prefetched && state.prefetched.question) {
        applyState(state.prefetched);
        state.prefetched = null;
        return;
      }
      showWriting();
      loadCard();
    };
    return taught;
  }

  /** The "Vee is writing this one" state while a question is generated. */
  function showWriting() {
    hideCards();
    el('sx-loading').hidden = false;
    el('sx-loading').textContent = 'Vee is writing this question…';
  }

  /** Fetch the session until it has a card for the current item (on-demand AI). */
  async function loadCard(tries = 0) {
    try {
      const sessionState = await api(`/api/session/${state.id}`);
      if (sessionState.question) {
        applyState(sessionState);
        return;
      }
      if (sessionState.summary || sessionState.session.status === 'completed') {
        applyState(sessionState);
        return;
      }
      if (tries < 14) {
        setTimeout(() => loadCard(tries + 1), 1200);
        return;
      }
      showError('That unit has no questions yet. Try another session.');
    } catch (err) {
      showError(err.message);
    }
  }

  function renderOptions(options) {
    const box = el('sx-options');
    box.innerHTML = '';
    (options || []).forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sx-option';
      btn.dataset.key = opt.k;
      btn.dataset.annotate = `opt-${opt.k}`;
      btn.innerHTML = `<span class="sx-option-key">${esc(opt.k)}</span><span class="sx-option-text">${esc(opt.t)}</span>`;
      btn.addEventListener('click', () => submit(opt.k));
      box.appendChild(btn);
    });
    typesetContent();
  }

  function setOptionsEnabled(enabled) {
    el('sx-options')
      .querySelectorAll('button')
      .forEach((b) => {
        b.disabled = !enabled;
      });
  }

  function renderFigure(question) {
    const box = el('sx-figure');
    if (!box) return;
    box.innerHTML = '';
    box.hidden = true;
    const v = question && question.visual;
    if (!v || typeof v !== 'object') return;

    const src = v.image || v.image_url || v.url || v.src;
    if (typeof src === 'string' && src) {
      const img = document.createElement('img');
      img.src = src;
      img.alt = String(v.alt || v.caption || 'Question diagram');
      img.loading = 'lazy';
      box.appendChild(img);
    } else if (typeof v.svg === 'string' && v.svg.trim().toLowerCase().startsWith('<svg')) {
      // Bank diagrams are authored SVGs, so they can go in as-is; scripts are not.
      box.innerHTML = String(v.svg).replace(/<script[\s\S]*?<\/script>/gi, '');
    }

    const caption = v.caption || v.alt || v.description || v.label;
    if (caption) {
      const p = document.createElement('p');
      p.className = 'sx-figure-cap';
      p.textContent = String(caption);
      box.appendChild(p);
    }
    box.hidden = box.childElementCount === 0;
  }

  /**
   * The source chip on the card.
   *
   * Only a third-party question is credited: an OpenBookQA or GSM8K item shows
   * "OpenBookQA · Apache-2.0" (tap or hover for the full author/licence line); a
   * question Veelearn wrote shows nothing at all. Called from showQuestion, so a
   * fresh card and a resumed one render identically.
   */
  function renderProvenance(question) {
    const chip = el('sx-q-src');
    const credit = el('sx-q-src-credit');
    if (!chip) return;
    const prov = window.QBankProvenance;
    const third = prov ? prov.isThirdParty(question) : Boolean(question && question.source && question.source !== 'authored');
    if (!third) {
      chip.hidden = true;
      chip.textContent = '';
      chip.removeAttribute('title');
      if (credit) {
        credit.hidden = true;
        credit.textContent = '';
      }
      return;
    }
    const label = prov ? prov.label(question) : String(question.source || 'Third-party');
    const detail = prov ? prov.detail(question) : String(question.attribution || '');
    chip.hidden = false;
    chip.textContent = label;
    if (detail) chip.title = detail;
    else chip.removeAttribute('title');
    if (credit) {
      credit.hidden = true;
      credit.textContent = detail || label;
    }
  }

  function writeStem(stem) {
    const host = el('sx-stem');
    const clues = [];
    host.replaceChildren();
    let pending = '';
    function append(text) {
      if (!text) return;
      const node = document.createElement('span');
      node.className = 'sx-vee-clue';
      node.textContent = text;
      host.appendChild(node);
      clues.push({ node, text: text.trim() });
    }
    for (const part of String(stem || '').split(/(?<=[.!?])(?=\s+[A-Z$])|(?<=\n)/)) {
      pending += part;
      // Keep an entire typeset expression in the same span.
      if ((pending.match(/\$/g) || []).length % 2) continue;
      append(pending);
      pending = '';
    }
    append(pending);
    return clues;
  }

  function pointToCard(question) {
    if (state.question !== question || state.coach.step || state.busy || el('sx-question-card').hidden) return;
    const figure = el('sx-figure');
    ink(() => Mascot.pointAt(figure.hidden ? el('sx-stem') : figure));
  }

  function showQuestion(question, item) {
    if (window.Annotate) Annotate.clear();
    if (state.visualReady && window.Mascot) {
      Mascot.hideBubble();
      Mascot.mood('idle');
      Mascot.park();
    }
    state.question = question;
    state.item = item;
    state.hints = 0;
    state.solved = false;
    state.busy = false;
    state.rolling = false;
    state.qStart = Date.now();

    hideCards();
    el('sx-loading').hidden = true;
    el('sx-question-card').hidden = false;

    el('sx-q-skill').textContent = item.name;
    el('sx-q-tier').textContent = `tier ${question.tier} · ${TIER_LABEL[question.tier] || 'practice'}`;
    state.coach = {
      clues: writeStem(question.stem),
      balance: !question.visual?.preset && /\b(?:add|subtract)\b[^.!?]{0,45}\bboth sides\b|\b(?:balance|sides)\b[^.!?]{0,30}\b(?:equal|balanced)\b|\bsolve\b[^.!?]*\bx\s*[+-][^=]+=/i.test(question.stem),
      step: '',
      hint: '',
      why: '',
      ask: '',
      revision: 0
    };
    state.lastAttempts = 0;
    state.lastChosen = '';
    el('sx-coach').hidden = true;
    if (window.VeeVisual) VeeVisual.destroyAll(el('sx-coach-sketch'));
    el('sx-coach-sketch').replaceChildren();
    el('sx-coach-status').hidden = true;
    renderProvenance(question);
    renderFigure(question);
    const card = el('sx-question-card');
    if (card) {
      card.classList.remove('is-in');
      void card.offsetWidth;
      card.classList.add('is-in');
    }
    typesetContent();

    // Let the card settle before Vee moves to its stem or diagram.
    if (state.visualReady) setTimeout(() => pointToCard(question), 320);

    renderOptions(question.options);
    setOptionsEnabled(true);

    const feedback = el('sx-feedback');
    feedback.hidden = true;
    feedback.innerHTML = '';

    const askLog = el('sx-ask-log');
    if (askLog) {
      askLog.innerHTML = '';
      askLog.hidden = true;
    }

    const hintBtn = el('sx-hint-btn');
    hintBtn.hidden = false;
    hintBtn.disabled = false;
    hintBtn.textContent = 'Need a hint';
    el('sx-skip-btn').hidden = false;

    renderFocus(state.session ? state.session.focus : [], item.id);
    if (window.SessionArena) window.SessionArena.paintProgress(state.session ? state.session.focus : [], item);
    setHelpSheet(false);
  }

  // ------------------------------------------------------------------ grading
  async function submit(key) {
    if (state.busy || state.solved || !state.item || !state.question) return;
    state.busy = true;
    setOptionsEnabled(false);
    hideError();

    const box = el('sx-options');
    const picked = box.querySelector(`[data-key="${CSS.escape(String(key))}"]`);
    if (picked) {
      picked.classList.add('is-picked');
      ink(() => Mascot.pointAt(picked, { mood: 'thinking' }));
    }

    try {
      const result = await api(`/api/session/${state.id}/answer`, {
        itemId: state.item.id,
        questionId: state.question.id,
        answer: key,
        ms: Date.now() - state.qStart,
        hints: state.hints
      });
      state.hints = 0;
      state.solved = true;
      renderFeedback(result, key);
    } catch (err) {
      if (picked) picked.classList.remove('is-picked');
      showError(err.message);
    } finally {
      // Released whatever happened: a stuck request must never leave the card dead.
      if (!state.solved) {
        state.busy = false;
        setOptionsEnabled(true);
      }
    }
  }

  function markOptions(correctKey, chosenKey) {
    el('sx-options')
      .querySelectorAll('.sx-option')
      .forEach((btn) => {
        const k = btn.dataset.key;
        btn.disabled = true;
        if (k === correctKey) btn.classList.add('is-right');
        else if (k === chosenKey) btn.classList.add('is-wrong');
      });
  }

  function renderFeedback(result, chosenKey) {
    const good = !!result.correct;
    const itemName = (result.item && result.item.name) || (state.item && state.item.name) || 'this skill';
    const arena = result.arena || null;
    const arenaApi = window.SessionArena || null;

    state.lastAttempts = result.cardAttempts || (result.solution ? 2 : 1);
    state.lastChosen = chosenKey;
    if (window.Annotate) Annotate.clear();
    if (window.Mascot) Mascot.hideBubble();
    if (arenaApi) arenaApi.noteAnswer(good);
    const activeGate = arena
      ? arena.activeGate ||
        (arena.outgrown &&
        arena.nextMove &&
        arena.nextMove.outgrown &&
        arena.questionLevel != null &&
        Number(arena.questionLevel) < Number(arena.rankedFloor)
          ? arena.nextMove
          : null)
      : null;
    const gateDismissed = !!(arenaApi && arenaApi.isGateDismissed && arenaApi.isGateDismissed());

    // Leave the learner's own choice visible while Vee coaches a retry.
    if (good) {
      const card = el('sx-options').querySelector(`[data-key="${CSS.escape(String(chosenKey))}"]`);
      if (card) card.classList.add('is-right');
    } else {
      const card = el('sx-options').querySelector(`[data-key="${CSS.escape(String(chosenKey))}"]`);
      if (card) card.classList.add('is-wrong');
    }

    const parts = [
      `<p class="sx-verdict ${good ? 'is-good' : 'is-bad'}" data-annotate="verdict">${good ? 'Correct.' : 'Not quite.'}</p>`
    ];

    if (result.review) {
      const rv = result.review;
      parts.push(
        `<p class="sx-line sx-review-line"><strong>Review: ${Number(rv.score) || 0} of ${Number(rv.total) || 0}</strong> — ${
          rv.passed
            ? 'passed! Your unit is solid.'
            : `not passed yet (${Number(rv.passMark) || 4} needed). Missed skills are scheduled for tomorrow — no unit progress was lost.`
        }</p>`
      );
    }

    if (good) {
      const dots = (result.mastery && result.mastery.dots) || [];
      const filled = dots.filter(Boolean).length;
      const count = result.item ? `${result.item.correctCount} of ${result.item.needed} correct` : 'Counted';
      parts.push(
        result.mastery && result.mastery.levelUp
          ? `<p class="sx-line">Level up — ${esc(itemName)} now has ${filled} of 4 dots. ${count} for this focus item.</p>`
          : `<p class="sx-line">${count} for this focus item. ${filled} of 4 dots in ${esc(itemName)}.</p>`
      );
    } else {
      if (result.selected) {
        parts.push(`<p class="sx-line">You chose ${esc(chosenKey)} — ${esc(result.selected)}.</p>`);
      }
      if (result.solution) {
        const steps = result.solution.steps || [];
        parts.push(`<details class="sx-solution" data-annotate="solution">
          <summary>${steps.length ? 'Show the full method' : 'Show the answer'}</summary>
          ${steps.length ? `<ol>${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
          <p class="sx-line" data-annotate="solution-answer">Answer: <strong>${esc(result.solution.answer)}</strong></p>
        </details>`);
      }
    }

    const chips = [];
    if (arena) {
      if (Number(arena.coinsEarned) > 0) {
        chips.push(`<span class="sx-chip-pill is-coin" data-annotate="coins">+${Number(arena.coinsEarned)} coins</span>`);
      }
      if (Number(arena.luckStreak) > 0) {
        const mult = Number(arena.luckMultiplier || 1);
        chips.push(
          `<span class="sx-chip-pill is-luck" data-annotate="luck">Luck ×${mult >= 10 ? Math.round(mult) : mult.toFixed(1).replace(/\.0$/, '')} · streak ${Number(arena.luckStreak)}</span>`
        );
      }
      if (arena.practiceOnly) {
        chips.push(
          `<span class="sx-chip-pill is-practice">${
            arena.reason === 'outgrown' ? "Practice only — you've outgrown this level" : 'Practice only — below your level'
          }</span>`
        );
      }
      if (activeGate && !gateDismissed) {
        chips.push('<span class="sx-chip-pill is-gate">Outgrown gate open</span>');
      }
    }
    if (result.reward && (result.reward.xp || result.reward.gems)) {
      chips.push(
        `<span class="sx-chip-pill is-xp">+${result.reward.xp} XP · +${result.reward.gems} gems</span>`
      );
    }
    if (chips.length) parts.push(`<div class="sx-feedback-chips">${chips.join('')}</div>`);

    if (!good) {
      parts.push('<button type="button" class="sx-ghost" id="sx-explain-btn">Explain it another way</button>');
    }

    if (activeGate && !gateDismissed) {
      const cta = activeGate.cta || {};
      parts.push(`<div class="sx-feedback-gate" id="sx-feedback-gate">
        <p>${esc(activeGate.message || "You've outgrown this level — move up to keep earning ranked coins and pets.")}</p>
        <a class="sx-btn sx-primary" id="sx-fb-gate-move" href="${esc(cta.href || 'session.html?minutes=15')}">${esc(cta.label || 'Move up')}</a>
        <button type="button" class="sx-ghost" id="sx-fb-gate-keep">Keep practicing</button>
      </div>`);
    }

    const label = good
      ? result.next === 'advance'
        ? 'Continue'
        : 'Next question'
      : result.next === 'retry'
        ? 'Try again'
        : 'Continue';

    const actions = [];
    if (good && arena && arena.rollAvailable) {
      actions.push('<button type="button" class="sx-btn sx-primary sx-try-luck" id="sx-try-luck">Try your luck</button>');
      actions.push(`<button type="button" class="sx-ghost sx-continue" id="sx-continue">${label}</button>`);
    } else {
      actions.push(`<button type="button" class="sx-btn sx-primary sx-continue" id="sx-continue">${label}</button>`);
    }
    if (!good && result.next === 'variant') {
      actions.push('<button type="button" class="sx-ghost" id="sx-move-on">Move on</button>');
    }
    if (result.review && result.review.passed === false) {
      actions.push('<button type="button" class="sx-ghost" id="sx-retake-review">Retake review</button>');
    }
    parts.push(`<div class="sx-feedback-actions">${actions.join('')}</div>`);

    const feedback = el('sx-feedback');
    feedback.innerHTML = parts.join('');
    feedback.hidden = false;
    typesetContent();
    const solution = feedback.querySelector('details');
    if (solution) solution.addEventListener('toggle', () => {
      if (!solution.isConnected) return;
      if (solution.open) markOptions(result.solution.answer, chosenKey);
      else el('sx-options').querySelector('.sx-option.is-right')?.classList.remove('is-right');
    });

    const explainBtn = el('sx-explain-btn');
    if (explainBtn) explainBtn.addEventListener('click', explainAgain);

    // The verdict is already in the DOM; let the browser paint it before the
    // mascot, bursts, coin fly and sounds run.
    const afterPaint = (fn) => {
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(() => setTimeout(fn, 0));
      else setTimeout(fn, 0);
    };
    afterPaint(() => {
      if (arenaApi) arenaApi.updateFromAnswer(arena, result);
      react(good, result, chosenKey);
    });

    el('sx-hint-btn').hidden = true;
    el('sx-skip-btn').hidden = true;

    if (result.totals) el('sx-xp').textContent = `${result.totals.xp} XP`;

    if (result.item) {
      state.item = Object.assign({}, state.item, {
        correctCount: result.item.correctCount,
        attempts: result.item.attempts,
        needed: result.item.needed,
        passMark: result.item.passMark
      });
    }

    if (state.session) {
      const doneId = result.item && result.item.done ? Number(result.item.id) : null;
      const focus = (state.session.focus || []).map((f) => {
        // Match the row first: a review card's question belongs to a different
        // skill id, so a skillId-only match left the rail stuck at the old level.
        const byRow = doneId && Number(f.id) === doneId;
        const bySkill = Number(f.skillId) === Number(result.item && result.item.skillId);
        if (!byRow && !bySkill) return f;
        const next = Object.assign({}, f, { level: result.mastery ? result.mastery.levelAfter : f.level });
        if (byRow) next.status = 'done';
        return next;
      });
      state.session.focus = focus;
      renderFocus(focus, state.item && state.item.id);
      if (arenaApi) arenaApi.paintProgress(focus, state.item);
    }

    // Canvas FX and the item celebration run after the verdict paint too.
    afterPaint(() => {
      if (state.fx) {
        const picked = el('sx-options').querySelector(`[data-key="${CSS.escape(String(chosenKey))}"]`);
        const rect = picked ? picked.getBoundingClientRect() : el('sx-stage').getBoundingClientRect();
        const fxX = rect.left + rect.width / 2;
        const fxY = rect.top + rect.height / 2;
        if (good) {
          state.fx.sparkBurst(fxX, fxY, { color: '#f97316', color2: '#fbbf24', count: 30, ring: 120 });
          if (arena && Number(arena.coinsEarned) > 0) {
            state.fx.coinFountain(fxX, fxY, { count: Math.min(8, 3 + Math.floor(Number(arena.coinsEarned) / 8)) });
          }
          if (window.VeeFX && window.VeeFX.sfx) window.VeeFX.sfx.correct();
          if (arenaApi) arenaApi.celebrateSquad();
        } else {
          state.fx.shake(4, 220);
          if (window.VeeFX && window.VeeFX.sfx) window.VeeFX.sfx.wrong();
        }
      }
      if (result.item && result.item.done && window.Celebrate) {
        Celebrate.item(el('sx-focus').querySelector('.is-done'), {
          xp: result.reward ? result.reward.xp : 0,
          level: result.mastery ? result.mastery.levelAfter : undefined
        });
      }
    });

    const continueBtn = el('sx-continue');
    if (continueBtn) continueBtn.addEventListener('click', () => advance(result));

    const luckBtn = el('sx-try-luck');
    if (luckBtn) {
      luckBtn.addEventListener('click', async () => {
        if (state.rolling || !state.question) return;
        state.rolling = true;
        luckBtn.disabled = true;
        const original = luckBtn.textContent;
        luckBtn.textContent = 'Rolling…';
        try {
          const out = await arenaApi.rollForQuestion({
            sessionId: state.id,
            questionId: state.question.id,
            host: el('sx-roll')
          });
          if (out && out.action === 'view') return;
          advance(result);
        } catch (err) {
          if (err && err.code === 'ALREADY_ROLLED') {
            advance(result);
            return;
          }
          luckBtn.disabled = false;
          luckBtn.textContent = original;
          showError(err && err.message ? err.message : 'Could not roll right now. Try again.');
        } finally {
          state.rolling = false;
        }
      });
    }

    const moveBtn = el('sx-move-on');
    if (moveBtn) {
      moveBtn.addEventListener('click', async () => {
        moveBtn.disabled = true;
        moveBtn.textContent = 'Finding a fresh card…';
        const staleGate = el('sx-feedback-gate');
        if (staleGate) staleGate.remove();
        try {
          const out = await api(`/api/session/${state.id}/move-on`, { itemId: state.item.id });
          if (out && out.state) {
            state.session = out.state;
            if (arenaApi) arenaApi.applyState(out.state);
          }
          if (out && out.question) {
            showQuestion(out.question, out.item || state.item);
            return;
          }
          refresh();
        } catch (err) {
          moveBtn.disabled = false;
          moveBtn.textContent = 'Move on';
          showError(err.message);
        }
      });
    }

    const retakeBtn = el('sx-retake-review');
    if (retakeBtn) {
      retakeBtn.addEventListener('click', async () => {
        retakeBtn.disabled = true;
        retakeBtn.textContent = 'Resetting review…';
        try {
          const out = await api(`/api/session/${state.id}/review/${state.item.id}/retake`, {});
          if (out && out.state) applyState(out.state);
          else refresh();
        } catch (err) {
          retakeBtn.disabled = false;
          retakeBtn.textContent = 'Retake review';
          showError(err.message);
        }
      });
    }

    const fbKeep = el('sx-fb-gate-keep');
    if (fbKeep) {
      fbKeep.addEventListener('click', () => {
        const gate = el('sx-feedback-gate');
        if (gate) gate.remove();
        const banner = el('sx-gate');
        if (banner) banner.hidden = true;
        if (arenaApi && arenaApi.dismissGate) arenaApi.dismissGate();
        else if (arenaApi && arenaApi.state) arenaApi.state.gateDismissed = 'all';
      });
    }
    const fbMove = el('sx-fb-gate-move');
    if (fbMove) {
      fbMove.addEventListener('click', () => {
        if (arenaApi && arenaApi.ackMove) arenaApi.ackMove();
        const gate = el('sx-feedback-gate');
        if (gate) gate.remove();
      });
    }
  }

  function advance(result) {
    if (result.next === 'retry') {
      // Same card, second attempt: clear the explanation and let them answer.
      state.solved = false;
      state.busy = false;
      const feedback = el('sx-feedback');
      feedback.hidden = true;
      feedback.innerHTML = '';
      el('sx-options')
        .querySelectorAll('.sx-option')
        .forEach((btn) => {
          btn.disabled = false;
          btn.classList.remove('is-picked', 'is-wrong', 'is-right');
        });
      el('sx-hint-btn').hidden = false;
      el('sx-skip-btn').hidden = false;
      state.qStart = Date.now();
      if (state.coach && !el('sx-coach').hidden) showCoach('plan');
      el('sx-options').querySelector('button')?.focus();
      return;
    }

    if ((result.next === 'more' || result.next === 'variant') && result.question) {
      showQuestion(result.question, state.item);
      return;
    }
    if (result.generating && !result.question) {
      // The server is writing the next card in the background; show the writing
      // state and poll state instead of blocking /answer or looping refresh.
      showWriting();
      loadCard();
      return;
    }

    refresh();
  }

  // -------------------------------------------------------------------- state
  function applyState(sessionState) {
    if (!sessionState || !sessionState.session) {
      showError('That session could not be loaded.');
      return;
    }

    hideError();
    // A session picked back up is running again, so an earlier ending no longer
    // blocks the page from grading answers or ending it a second time.
    const live = sessionState.session.status !== 'completed';
    state.ended = !live;
    state.ending = false;
    const endBtn = el('sx-end-btn');
    if (endBtn) endBtn.hidden = !live;
    state.id = sessionState.session.id;
    state.session = sessionState;
    state.map = sessionState.map;

    el('sx-app').setAttribute('aria-busy', 'false');
    el('sx-loading').hidden = true;
    el('sx-goal-label').textContent = sessionState.session.goal || 'Practice session';
    el('sx-track').textContent = sessionState.session.courseTitle || trackName(sessionState.session.track);
    el('sx-xp').textContent = `${sessionState.session.xpAwarded || 0} XP`;

    if (window.SessionArena) window.SessionArena.applyState(sessionState);

    if (state.map) window.SessionMap && window.SessionMap.render(el('sx-map'), state.map, sessionState.session.track);

    const summary = sessionState.summary;
    if (sessionState.session.status === 'completed' || summary) {
      renderFocus(sessionState.focus, null);
      showSummary(summary, sessionState.session);
      return;
    }

    if (!sessionState.item) {
      finish('goal');
      return;
    }

    renderFocus(sessionState.focus, sessionState.item.id);
    startTimer(sessionState.session.remainingMs);

    // A review is a test, not a lesson: it opens straight on its card, so nobody
    // has to sit through a teach stream (or press through one) to start it.
    const fresh =
        !sessionState.item.isReview &&
        Number(sessionState.item.attempts) === 0 &&
        !state.introSeen.has(Number(sessionState.item.id));
    // A new skill always opens on its learning section: the lesson is written from
    // the outline, so it does not depend on a stored intro paragraph existing.
    if (fresh) showIntro(sessionState);
    else if (sessionState.question) showQuestion(sessionState.question, sessionState.item);
    else {
      showWriting();
      loadCard();
    }
  }

  async function refresh() {
    try {
      const sessionState = await api(`/api/session/${state.id}`);
      applyState(sessionState);
    } catch (err) {
      showError(err.message);
    }
  }

  // ------------------------------------------------------------------- hint
  async function askHint() {
    if (!state.question || state.solved || state.busy) return;
    const question = state.question;
    const btn = el('sx-hint-btn');
    if (btn.disabled || btn.hidden) return;
    btn.disabled = true;
    try {
      const out = await api(`/api/session/${state.id}/hint`, { questionId: question.id });
      if (state.question !== question || el('sx-question-card').hidden) return;
      state.hints = Number(out.level) || state.hints + 1;
      btn.textContent = out.exhausted ? 'That is all the hints' : 'Another hint';
      btn.disabled = !!out.exhausted;
      if (state.solved) return;
      state.coach.hint = out.hint || '';
      showCoach('plan', { reveal: true });
    } catch (err) {
      if (state.question === question && !el('sx-question-card').hidden) {
        btn.disabled = false;
        showError(err.message);
      }
    }
  }

  // ------------------------------------------------------------------- skip
  async function skip() {
    if (!state.item) return;
    hideError();
    el('sx-skip-btn').disabled = true;
    try {
      const out = await api(`/api/session/${state.id}/skip`, { itemId: state.item.id });
      if (out.state) applyState(out.state);
      else refresh();
    } catch (err) {
      showError(err.message);
    } finally {
      el('sx-skip-btn').disabled = false;
    }
  }

  // -------------------------------------------------------------------- end
  function showSummary(summary, session) {
    stopTimer();
    hideCards();
    el('sx-loading').hidden = true;
    el('sx-summary').hidden = false;
    el('sx-end-btn').hidden = true;

    const text = (summary && summary.text) || 'Session saved. Everything you did today counts.';
    el('sx-summary-text').textContent = text;
    el('sx-summary-next').textContent = (summary && summary.nextStep) || '';

    if (summary && summary.aiLine) showAiLine(summary.aiLine);

    if (window.SessionArena) window.SessionArena.renderSummary(summary, session);

    const earned = state.lastEndReward || { xp: 0, gems: 0 };
    const xp = Number(earned.xp || 0) + Number((session && session.xpAwarded) || 0);
    const gems = Number(earned.gems || 0) + Number((session && session.gemsAwarded) || 0);
    el('sx-summary-rewards').innerHTML =
      xp || gems
        ? `${xp ? `<span>+${xp} XP</span>` : ''}${gems ? `<span>+${gems} gems</span>` : ''}`
        : '';

    const heading = el('sx-summary-title');
    if (heading) heading.textContent = session && session.status === 'completed' ? 'Session saved.' : 'Nice work.';

    // A finished plan has nothing to reopen: hide "Continue learning" instead of
    // offering a button that would only reload the same summary.
    const continueBtn = el('sx-summary-continue');
    const focus = (state.session && state.session.focus) || [];
    if (continueBtn && focus.length) {
      const open = focus.some((f) => f.status === 'pending' || f.status === 'active');
      continueBtn.hidden = !open;
    }
  }

  /** The model's end-of-session line, asked for after the ending is already on screen. */
  function showAiLine(text) {
    const stale = document.querySelector('.sx-ai-line');
    if (stale) stale.remove();
    if (!text) return;
    const line = document.createElement('p');
    line.className = 'sx-line sx-ai-line';
    line.textContent = text;
    el('sx-summary-text').insertAdjacentElement('afterend', line);
  }

  async function requestSummaryLine() {
    if (!state.id) return;
    try {
      const out = await api(`/api/session/${state.id}/summary`, {});
      if (out && out.line && !out.fallback) showAiLine(out.line);
    } catch (_) {
      /* the stored summary stands */
    }
  }

  /**
   * "Continue learning" after a session has ended: reopen the same session with
   * another stretch on the clock, instead of dropping the learner into a brand
   * new plan. The plan, the cards and the correct/wrong history all stay.
   */
  async function keepLearning(minutes) {
    if (!state.id) return;
    const btn = el('sx-summary-continue');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Adding time…';
    }
    try {
      const out = await api(`/api/session/${state.id}/resume`, { minutes: minutes || 10 });
      applyState(out);
    } catch (err) {
      showError(err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = `Continue learning (+${minutes || 10} min)`;
      }
    }
  }

  async function finish(reason) {
    if (state.ended || state.ending || !state.id) return;
    state.ending = true;
    stopTimer();
    try {
      const out = await api(`/api/session/${state.id}/end`, { reason });
      state.ended = true;
      state.lastEndReward = (out && out.reward) || { xp: 0, gems: 0 };
      if (out && out.state) {
        state.session = out.state;
        window.SessionMap && window.SessionMap.render(el('sx-map'), out.state.map, out.state.session.track);
        renderFocus(out.state.focus, null);
      }
      showSummary({ text: out.summary, nextStep: out.nextStep, aiLine: out.aiLine }, out.state && out.state.session);
      requestSummaryLine();

      if (window.Celebrate && out.done > 0) {
        const session = (out.state && out.state.session) || {};
        const reward = out.reward || {};
        Celebrate.goal({
          xp: Number(session.xpAwarded || reward.xp || 0),
          gems: Number(session.gemsAwarded || reward.gems || 0),
          onChoose: (choice) => {
            // Keep going reopens this session with ten more minutes, so the learner
            // resumes the plan they were on rather than starting again from the
            // course's first unit.
            if (choice === 'keep') window.location.href = `session.html?session=${state.id}&minutes=10`;
          }
        });
      }
    } catch (err) {
      state.ending = false;
      showError(err.message);
    }
  }


  // ------------------------------------------------------------ visual teaching
  /** Run an annotation without ever letting it break the session. */
  function ink(fn) {
    try {
      const p = fn();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {
      /* cosmetic only */
    }
  }

  /**
   * P3: the model chooses the script. The server validates every step against the
   * primitive whitelist and always answers with something playable — when it
   * cannot (no key, 429, bad JSON) it returns the deterministic template and the
   * page plays that instead. Ink is cosmetic either way: never let it break a turn.
   */
  async function requestAI(kind, extra) {
    if (!state.id || !state.question) return null;
    try {
      const out = await api(`/api/session/${state.id}/ai`, Object.assign({
        kind,
        questionId: state.question.id,
        attempts: state.lastAttempts,
        correct: false
      }, extra || {}));
      if (!out || out.ok === false || !Array.isArray(out.script)) return null;
      return out;
    } catch (_) {
      return null;
    }
  }

  /** Play a validated script, saying the line first so the ink lands on speech. */
  function playAI(payload) {
    if (!window.Annotate || !Array.isArray(payload.script)) return false;
    // A board step is not an annotation: open the drawing, then play the ink
    // around it. The validator only lets a whitelisted preset through.
    const boardStep = payload.script.find((s) => s && s.do === 'board');
    if (boardStep && window.Board) showCoach('sketch', { preset: boardStep });
    const coach = state.coach;
    const revision = coach.revision;
    const steps = [];
    if (payload.say) steps.push({ at: 0, do: 'say', text: payload.say });
    let lastAt = 0;
    for (const step of payload.script) {
      if (!step || step.do === 'board') continue;
      steps.push(step);
      lastAt = Math.max(lastAt, Number(step.at) || 0);
    }
    if (payload.ask && payload.ask.text) steps.push({ at: lastAt + 500, do: 'say', text: payload.ask.text });
    if (window.Mascot && payload.mood) Mascot.mood(payload.mood);
    ink(() => Annotate.play(steps, {
      tail: 500,
      isCurrent: () => state.coach === coach && coach.revision === revision && !el('sx-feedback').hidden
    }));
    return true;
  }

  function react(good, result, chosenKey) {
    const option = el('sx-options').querySelector(`[data-key="${CSS.escape(String(chosenKey))}"]`);
    const verdict = el('sx-feedback').querySelector('[data-annotate="verdict"]');
    if (good) {
      hideCoach();
      if (window.Mascot) {
        Mascot.react('right');
        Mascot.say('That is right. You picked the one that fits every step.', 2300);
      }
      ink(() => Mascot.pointAt(verdict, { mood: 'cheer', near: verdict }));
      ink(() => Annotate.stamp({ anchor: option, mark: 'v', ms: 300 }));
      verdict.scrollIntoView({ block: 'nearest' });
      if (result.mastery && result.mastery.levelUp && window.Celebrate) {
        const filled = (result.mastery.dots || []).filter(Boolean).length;
        Celebrate.levelUp({ text: `${filled} of 4 dots · ${state.item ? state.item.name : ''}` });
      }
      return;
    }

    state.coach.why = result.why || '';
    state.coach.hint = result.hint || state.coach.hint;
    showCoach('reread', { reveal: true });
    if (window.Mascot) {
      Mascot.react('wrong');
      Mascot.say('Not quite. Look at why that option is tempting before you try again.', 2800);
    }
    // Prepare the drawing while the learner rereads. They choose when to open it.
    loadCoachSketch(state.coach);
    // Ask the tutor for her own specific reteach: her words, her mood, and her
    // ink pointing at the exact phrase that matters. Falls back silently to the
    // authored cue when the model is unavailable or capped.
    const coachRef = state.coach;
    requestAI('reteach', { distractor: chosenKey })
      .then((payload) => {
        if (!payload || payload.fallback || state.coach !== coachRef || el('sx-question-card').hidden || el('sx-feedback').hidden) return;
        if (payload.say) {
          state.coach.hint = payload.say;
          const hintBox = el('sx-hintbox');
          if (hintBox) hintBox.textContent = payload.say;
          typesetContent();
        }
        if (window.Mascot && payload.mood && payload.mood !== 'talking') Mascot.mood(payload.mood);
        playAI(payload);
      })
      .catch(() => {});
  }

  /** "Explain it another way" — one more AI turn, capped on the server. */
  async function explainAgain() {
    if (!state.question) return;
    const btn = el('sx-explain-btn');
    const coach = state.coach;
    if (!coach || !btn) return;
    btn.disabled = true;
    btn.textContent = 'Thinking…';
    const payload = await requestAI('explain_again', {
      distractor: state.lastChosen || '',
      attempts: state.lastAttempts || 1
    });
    if (state.coach !== coach || !btn.isConnected || el('sx-question-card').hidden) return;
    btn.disabled = false;
    btn.textContent = 'Explain it another way';
    if (!payload || payload.fallback) {
      showCoach('plan', { reveal: true });
      return;
    }
    if (payload.say) coach.hint = payload.say;
    showCoach('plan', { reveal: true });
    if (window.Annotate) Annotate.clear();
    playAI(payload);
  }

  /** Does the learner's question ask Vee to show something rather than say it? */
  function wantsDrawing(question) {
    return /(^|\s)(draw|sketch|plot|graph|diagram|simulate|simulation|visuali[sz]e|number line|picture)\b/i.test(
      String(question || '')
    );
  }

  const SKETCH_PROMPT = 'Build a small experiment that isolates one move the learner can try. Give them a control to change and something to observe.';

  function loadCoachSketch(coach) {
    if (!coach.sketch) {
      const questionId = state.question.id;
      // The board endpoint starts a DeepSeek visual job and returns its id at
      // once; legacy servers still return an authored `scene`, handled below.
      coach.sketch = api(`/api/session/${state.id}/board`, {
        questionId,
        ask: coach.ask || SKETCH_PROMPT
      }, 100000).then((out) => out || null).catch(() => null);
    }
    return coach.sketch;
  }

  function clearClue(coach) {
    coach.clues.forEach(({ node }) => node.classList.remove('is-vee-clue'));
  }

  function hideCoach() {
    const coach = state.coach;
    clearClue(coach);
    coach.step = '';
    coach.revision += 1;
    el('sx-coach').hidden = true;
    if (window.VeeVisual) VeeVisual.destroyAll(el('sx-coach-sketch'));
    if (window.Board && Board.isOpen()) Board.close();
  }

  function findClue(coach) {
    const words = (text) => text.toLowerCase().match(/\p{L}{4,}|\d+(?:\.\d+)?/gu) || [];
    const terms = new Set(words(coach.hint || coach.why));
    let best;
    let bestScore = -1;
    for (const clue of coach.clues) {
      if (!clue.text) continue;
      const score = [...new Set(words(clue.text))].filter((word) => terms.has(word)).length;
      if (score >= bestScore) {
        best = clue;
        bestScore = score;
      }
    }
    return best;
  }

  function mountBalanceExample(host, stem) {
    const example = document.createElement('div');
    example.className = 'sx-balance';
    const heading = document.createElement('p');
    heading.textContent = 'On this example, change one side. What change would balance it again?';
    example.appendChild(heading);

    const start = [4, 5, 6].find((n) => !(stem.match(/\d+/g) || []).includes(String(n))) || 4;
    const sides = ['Left', 'Right'].map((side) => {
      const row = document.createElement('label');
      const blocks = document.createElement('span');
      blocks.className = 'sx-balance-blocks';
      blocks.setAttribute('aria-hidden', 'true');
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '-2';
      input.max = '3';
      input.value = '0';
      const label = document.createElement('span');
      label.textContent = `${side} side change`;
      row.append(label, input, blocks);
      example.appendChild(row);
      return { input, blocks };
    });

    const output = document.createElement('output');
    function update() {
      const [left, right] = sides.map(({ input, blocks }) => {
        const count = start + Number(input.value);
        blocks.replaceChildren(...Array.from({ length: count }, () => document.createElement('i')));
        return count;
      });
      output.textContent = `Left ${left} · Right ${right}. ${left === right ? 'Balanced.' : 'Unbalanced.'}`;
      output.classList.toggle('is-balanced', left === right);
    }
    sides.forEach(({ input }) => input.addEventListener('input', update));
    example.appendChild(output);
    host.appendChild(example);
    update();
  }

  async function mountCoachSketch(coach, preset) {
    const host = el('sx-coach-sketch');
    const status = el('sx-coach-status');
    const question = state.question;
    const revision = coach.revision;
    const active = () => state.coach === coach && coach.revision === revision && !el('sx-coach').hidden && !el('sx-question-card').hidden;
    const pending = loadCoachSketch(coach);
    const visual = preset || question.visual || {};
    const figure = el('sx-figure').querySelector('svg, img');
    const title = state.item?.name || 'Sketch';

    // Placeholder first: the learner sees an immediate loading box, then the
    // DeepSeek job is polled inside VeeVisual. No waiting for an empty panel.
    if (window.VeeVisual) VeeVisual.destroyAll(host);
    host.replaceChildren();
    const provisional = document.createElement('div');
    provisional.className = 'vee-visual is-loading vee-sketch-provisional';
    provisional.style.setProperty('--vee-visual-w', '720px');
    provisional.style.setProperty('--vee-visual-h', '400px');
    provisional.setAttribute('aria-busy', 'true');
    const pstate = document.createElement('div');
    pstate.className = 'vee-visual-state';
    const pspinner = document.createElement('span');
    pspinner.className = 'vee-visual-spinner';
    pspinner.setAttribute('aria-hidden', 'true');
    const pcopy = document.createElement('div');
    pcopy.className = 'vee-visual-copy';
    const pbadge = document.createElement('span');
    pbadge.className = 'vee-visual-kind';
    pbadge.textContent = 'SKETCH';
    const ptitle = document.createElement('p');
    ptitle.className = 'vee-visual-title';
    ptitle.textContent = title;
    const pstatus = document.createElement('p');
    pstatus.className = 'vee-visual-status';
    pstatus.setAttribute('role', 'status');
    pstatus.textContent = 'Vee is building a sketch…';
    pcopy.append(pbadge, ptitle, pstatus);
    pstate.append(pspinner, pcopy);
    provisional.appendChild(pstate);
    host.appendChild(provisional);
    status.hidden = true;

    const payload = await pending;
    if (!active()) return;

    const authoredFallback = (fallbackHost) => {
      let used = false;
      const scene = payload && payload.fallbackScene;
      if (window.Board && scene && (scene.code || scene.preset)) {
        try {
          Board.open({ ...scene, host: fallbackHost, title: scene.title || title, steps: [] }).catch(() => {});
          used = true;
        } catch (_) {}
      }
      if (!used && window.Board && visual.preset) {
        try {
          Board.open({ host: fallbackHost, title, preset: visual.preset, params: visual.params }).catch(() => {});
          used = true;
        } catch (_) {}
      }
      if (!used && coach.balance && !coach.ask) {
        try {
          mountBalanceExample(fallbackHost, question.stem || '');
          used = true;
        } catch (_) {}
      }
      if (!used && window.VeeDiagram && typeof window.VeeDiagram.render === 'function') {
        let steps = (payload && payload.fallbackScene && Array.isArray(payload.fallbackScene.steps) ? payload.fallbackScene.steps : [])
          .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 5);
        if (steps.length < 2) steps = ['Read what the card gives', 'Name what it asks for', 'Choose the rule that links them', 'Solve and check'];
        try {
          const fig = window.VeeDiagram.render({ type: 'flow', steps, caption: 'The method, step by step.' });
          if (fig) {
            fallbackHost.appendChild(fig);
            used = true;
          }
        } catch (_) {}
      }
      if (!used && figure) {
        fallbackHost.appendChild(figure.cloneNode(true));
        used = true;
      }
      return used;
    };

    if (payload && payload.visualId && window.VeeVisual) {
      provisional.remove();
      const spec = payload.spec || {};
      const node = VeeVisual.create(
        {
          visualId: payload.visualId,
          kind: spec.kind || 'simulation',
          title: spec.title || `Explore ${title}`.slice(0, 80),
          width: spec.width || 720,
          height: spec.height || 440,
          alt: spec.alt || `Interactive sketch for ${title}`
        },
        { fetchVisual, retryVisual, fallback: authoredFallback }
      );
      node.classList.add('vee-coach-visual');
      host.replaceChildren(node);
      if (state.visualReady && window.Mascot) ink(() => Mascot.pointAt(node, { near: '.sx-coach-head' }));
      return;
    }

    provisional.remove();
    let interactive = false;
    const sceneData = payload && (payload.scene || payload.fallbackScene);
    if (sceneData && window.Board && (sceneData.code || sceneData.preset)) {
      const opened = await Board.open({ ...sceneData, host, title: sceneData.title || title, steps: [] }).catch(() => null);
      interactive = !!opened?.ok;
      if (!active()) return;
    }
    if (!interactive && window.Board && visual.preset) {
      const opened = await Board.open({ host, title, preset: visual.preset, params: visual.params }).catch(() => null);
      interactive = !!opened?.ok;
      if (!active()) return;
    }
    if (!interactive && coach.balance && !coach.ask) {
      mountBalanceExample(host, question.stem || '');
      interactive = true;
    }
    if (!interactive && figure) host.prepend(figure.cloneNode(true));
    if (!interactive && window.Board && Board.isOpen()) Board.close();
    status.textContent = interactive ? '' : 'No interactive sketch is available for this card. Use Plan a move for a next step.';
    status.hidden = interactive;
    if (state.visualReady && window.Mascot) ink(() => Mascot.pointAt(interactive ? host : el('sx-hintbox'), { near: '.sx-coach-head' }));
  }

  function showCoach(step, options = {}) {
    const coach = state.coach;
    const section = el('sx-coach');
    if (!coach || el('sx-question-card').hidden) return;
    if (step === 'sketch' && options.ask && coach.ask !== options.ask) {
      coach.ask = options.ask;
      coach.sketch = null;
    } else if (step === 'sketch' && coach.step === step && !section.hidden && !options.preset) {
      if (options.reveal) section.scrollIntoView({ block: 'nearest' });
      return;
    }

    coach.revision += 1;
    coach.step = step;
    section.hidden = false;
    setHelpSheet(true);
    el('sx-coach-lead').textContent = coach.why;
    section.querySelectorAll('[data-step]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.step === step));
    });

    if (window.Board && Board.isOpen()) Board.close();
    clearClue(coach);
    if (window.VeeVisual) VeeVisual.destroyAll(el('sx-coach-sketch'));
    el('sx-coach-sketch').hidden = step !== 'sketch';
    el('sx-coach-sketch').replaceChildren();
    el('sx-coach-status').hidden = true;
    const copy = el('sx-hintbox');
    if (step === 'reread') {
      const clue = findClue(coach);
      if (clue) {
        clue.node.classList.add('is-vee-clue');
        copy.textContent = clue.text;
        ink(() => Mascot.pointAt(clue.node, { near: '.sx-coach-head' }));
      } else {
        copy.textContent = 'Read the question again and pick out what it asks you to find.';
        ink(() => Mascot.pointAt(copy));
      }
    } else if (step === 'plan') {
      copy.textContent = coach.hint || 'Name what you know, what you need to find, and the rule that connects them.';
      ink(() => Mascot.pointAt(copy, { mood: 'pointing' }));
    } else {
      copy.textContent = coach.hint || 'Change one thing in the sketch and see what moves with it.';
      ink(() => Mascot.pointAt('.sx-coach-head', { mood: 'writing' }));
      mountCoachSketch(coach, options.preset);
    }
    typesetContent();
    if (options.reveal) section.scrollIntoView({ block: 'nearest' });
  }

  function openQuickDraw(question) {
    showCoach('sketch', { ask: question, reveal: true });
  }

  function drawBoard() {
    showCoach('sketch', { reveal: true });
  }

  function initVisual() {
    if (state.visualReady) return;
    state.visualReady = true;
    if (window.Annotate) Annotate.attach(el('sx-stage'));
    // Repaint the decorative lesson ink after a resize. Vee keeps its active target.
    if (!state.onResize) {
      let resizeTimer = null;
      state.onResize = () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          const intro = el('sx-intro');
          const introText = el('sx-intro-text');
          if (intro && !intro.hidden && introText && !introText.querySelector('.vee-check')) underlineKeyParts(introText, introText.textContent);
        }, 420);
      };
      window.addEventListener('resize', state.onResize);
    }
    if (window.Mascot) {
      if (typeof Mascot.setVoice === 'function') {
        Mascot.setVoice((text) => speakText(text), () => stopVoiceAudio());
      }
      Promise.resolve(Mascot.attach('#sx-mascot-host'))
        .then(() => {
          Mascot.park();
          const intro = el('sx-intro');
          if (!intro.hidden) {
            ink(() => Mascot.pointAt(el('sx-intro-text')));
          }
          if (state.question) pointToCard(state.question);
        })
        .catch(() => {});
      // The mascot is also a keyboard-accessible way to ask for coaching.
      const host = document.querySelector('#sx-mascot-host');
      if (host) {
        host.title = 'Click for help or drag Vee. Double-click to restore automatic movement.';
        // Distinguish pointer clicks from a drag or a double-click that resets Vee.
        let clickTimer = null;
        host.addEventListener('click', (e) => {
          if (window.Mascot && Mascot.wasDragged && Mascot.wasDragged()) return;
          if (e.detail > 1) {
            clearTimeout(clickTimer);
            clickTimer = null;
            return;
          }
          clearTimeout(clickTimer);
          clickTimer = setTimeout(() => {
            clickTimer = null;
            if (!el('sx-question-card').hidden) showCoach(state.coach.hint ? 'plan' : 'reread', { reveal: true });
            else if (!el('sx-intro').hidden) {
              const ask = el('sx-lesson-ask');
              const input = el('sx-lesson-ask-input');
              if (ask) ask.scrollIntoView({ block: 'nearest' });
              if (input) input.focus({ preventScroll: true });
              if (ask) ink(() => Mascot.pointAt(ask, { mood: 'pointing' }));
              if (window.Mascot) Mascot.say('Ask me about any step. If you are stuck, say so.', 2800);
            }
          }, e.detail === 0 ? 0 : 260);
        });
        host.addEventListener('dblclick', () => {
          clearTimeout(clickTimer);
          clickTimer = null;
          if (window.Mascot && Mascot.resetPosition) Mascot.resetPosition();
        });
      }
    }
  }


  // ------------------------------------------------------------- Vee's voice
  // Speech comes from Hack Club AI's Replicate proxy (qwen/qwen3-tts)
  // through this session's /tts endpoint. Every path here is optional: a failed
  // request, a muted toggle or a blocked autoplay never stops the lesson.
  const VOICE_KEY = 'veelearnVoice';
  const SPEAKER_ICON =
    '<svg class="sx-ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">' +
    '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    '</svg>';
  const SPEAKER_OFF_ICON =
    '<svg class="sx-ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">' +
    '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M16 9.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    '</svg>';

  function readVoicePref() {
    try {
      return localStorage.getItem(VOICE_KEY) !== 'off';
    } catch (_) {
      return true;
    }
  }

  function paintVoiceButton() {
    const btn = el('sx-voice-btn');
    if (!btn) return;
    const on = !!state.voiceOn;
    btn.setAttribute('aria-pressed', String(on));
    btn.classList.toggle('is-muted', !on);
    const icon = btn.querySelector('[data-voice-icon]');
    if (icon) icon.innerHTML = on ? SPEAKER_ICON : SPEAKER_OFF_ICON;
    const label = btn.querySelector('[data-voice-label]');
    if (label) label.textContent = on ? 'Voice on' : 'Voice off';
    btn.title = on ? "Mute Vee's voice" : "Turn on Vee's voice";
    btn.setAttribute('aria-label', on ? "Mute Vee's voice" : "Turn on Vee's voice");
  }

  function setVoiceOn(on) {
    state.voiceOn = !!on;
    try {
      localStorage.setItem(VOICE_KEY, state.voiceOn ? 'on' : 'off');
    } catch (_) {}
    if (!state.voiceOn) stopVoiceAudio();
    paintVoiceButton();
  }

  /** Stop any clip and release everyone waiting on it (bubbles, Listen buttons). */
  function stopVoiceAudio() {
    state.voiceToken += 1;
    const audio = state.voiceAudio;
    state.voiceAudio = null;
    if (audio) {
      try {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.removeAttribute('src');
      } catch (_) {}
    }
    const waiters = state.voiceWaiters.splice(0);
    waiters.forEach((done) => {
      try { done(); } catch (_) {}
    });
    if (state.readBtn) {
      state.readBtn = null;
      paintReadButtons();
    }
  }

  function paintReadButtons() {
    document.querySelectorAll('.sx-listen-btn').forEach((b) => {
      const on = b === state.readBtn;
      b.classList.toggle('is-reading', on);
      b.setAttribute('aria-pressed', String(on));
      const label = b.querySelector('[data-listen-label]');
      if (label) label.textContent = on ? 'Stop' : b.dataset.label || 'Listen';
    });
  }

  /**
   * Turn model Markdown + LaTeX into words a voice can read: no fences, no
   * asterisks, \frac{a}{b} as "a over b", x^2 as "x squared".
   */
  function speakableMath(tex) {
    let s = String(tex || '');
    for (let i = 0; i < 3; i += 1) {
      s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1) over ($2)');
    }
    return ` ${s
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, 'square root of $1')
      .replace(/\\text\s*\{([^{}]*)\}/g, '$1')
      .replace(/\\mathrm\s*\{([^{}]*)\}/g, '$1')
      .replace(/\^\{?2\}?/g, ' squared ')
      .replace(/\^\{?3\}?/g, ' cubed ')
      .replace(/\^\{?([^{}\s]+)\}?/g, ' to the power $1 ')
      .replace(/_\{?([^{}\s]+)\}?/g, ' sub $1 ')
      .replace(/\\left|\\right|\\,|\\;|\\:|\\!|\\quad|\\qquad/g, ' ')
      .replace(/\\cdot|\\times/g, ' times ')
      .replace(/\\div/g, ' divided by ')
      .replace(/\\pm/g, ' plus or minus ')
      .replace(/\\leq?/g, ' less than or equal to ')
      .replace(/\\geq?/g, ' greater than or equal to ')
      .replace(/\\neq|\\ne/g, ' not equal to ')
      .replace(/\\approx/g, ' approximately ')
      .replace(/\\to|\\rightarrow|\\Rightarrow/g, ' gives ')
      .replace(/\\infty/g, ' infinity ')
      .replace(/\\pi(?![a-zA-Z])/g, ' pi ')
      .replace(/\\theta(?![a-zA-Z])/g, ' theta ')
      .replace(/\\alpha(?![a-zA-Z])/g, ' alpha ')
      .replace(/\\beta(?![a-zA-Z])/g, ' beta ')
      .replace(/\\gamma(?![a-zA-Z])/g, ' gamma ')
      .replace(/\\Delta(?![a-zA-Z])/g, ' delta ')
      .replace(/\\lambda(?![a-zA-Z])/g, ' lambda ')
      .replace(/\\mu(?![a-zA-Z])/g, ' mu ')
      .replace(/\\int/g, ' integral ')
      .replace(/\\sum/g, ' sum ')
      .replace(/\\lim/g, ' limit ')
      .replace(/\\sin/g, ' sine ')
      .replace(/\\cos/g, ' cosine ')
      .replace(/\\tan/g, ' tangent ')
      .replace(/\\ln/g, ' natural log ')
      .replace(/\\log/g, ' log ')
      .replace(/\\[a-zA-Z]+/g, ' ')
      .replace(/[{}]/g, '')} `;
  }

  function speechReady(input) {
    let text = String(input == null ? '' : input);
    if (!text.trim()) return '';
    // Fenced blocks are diagrams or code: visual, not spoken.
    text = text.replace(/```[\s\S]*?```/g, ' ');
    text = text.replace(/`([^`]*)`/g, '$1');
    text = text.replace(/\$\$?([\s\S]*?)\$\$?/g, (_, tex) => speakableMath(tex));
    text = text
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d+\.\s+/gm, '')
      .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/gm, ' ')
      .replace(/\|/g, ', ')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/g, '$1$2');
    return text.replace(/\s+/g, ' ').trim();
  }

  /** Split long speech at sentence boundaries so each clip stays quick to make. */
  function chunkSpeech(text, max = 950) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    if (clean.length <= max) return [clean];
    const parts = [];
    let rest = clean;
    while (rest.length > max) {
      const windowText = rest.slice(0, max + 1);
      let cut = windowText.lastIndexOf('. ');
      if (cut > max * 0.4) cut += 1;
      else cut = -1;
      if (cut < 0) cut = windowText.lastIndexOf('; ');
      if (cut < 0) cut = windowText.lastIndexOf(', ');
      if (cut < 0) cut = windowText.lastIndexOf(' ');
      if (cut < max * 0.3) cut = max;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) parts.push(rest);
    return parts.filter(Boolean);
  }

  async function fetchSpeechUrl(text) {
    const hit = state.voiceCache.get(text);
    if (hit) return hit;
    let out;
    try {
      out = await api(`/api/session/${state.id}/tts`, { text }, 90000);
    } catch (err) {
      // Missing key, a provider outage or a rate limit: stop asking for a minute.
      if (err && (err.status === 503 || err.status === 429)) state.voiceDownUntil = Date.now() + 60000;
      throw err;
    }
    if (!out || !out.url) throw new Error('Voice unavailable');
    if (state.voiceCache.size >= 120) state.voiceCache.delete(state.voiceCache.keys().next().value);
    state.voiceCache.set(text, out.url);
    return out.url;
  }

  function playClip(url) {
    return new Promise((resolve) => {
      let settled = false;
      let audio = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (state.voiceAudio === audio) state.voiceAudio = null;
        const at = state.voiceWaiters.indexOf(finish);
        if (at >= 0) state.voiceWaiters.splice(at, 1);
        resolve();
      };
      try {
        audio = new Audio(url);
      } catch (_) {
        finish();
        return;
      }
      state.voiceAudio = audio;
      state.voiceWaiters.push(finish);
      audio.onended = finish;
      audio.onerror = finish;
      try {
        const started = audio.play();
        if (started && typeof started.catch === 'function') started.catch(finish);
      } catch (_) {
        finish();
      }
    });
  }

  /**
   * Speak text through /tts. Resolves when the last clip ends (or playback is
   * stopped), so callers can hold Vee's bubble until she finishes the line.
   */
  async function speakText(text, opts = {}) {
    const force = !!opts.force;
    state.voiceFail = null;
    if (!state.id || !text) return null;
    if (!force && !state.voiceOn) return null;
    if (!force && Date.now() < (state.voiceDownUntil || 0)) return null;
    const clean = speechReady(text);
    if (!clean) return null;
    const chunks = chunkSpeech(clean);
    if (!chunks.length) return null;
    const token = opts.token == null ? state.voiceToken : opts.token;
    for (let i = 0; i < chunks.length; i += 1) {
      if (token !== state.voiceToken) return null;
      if (!force && !state.voiceOn) return null;
      let url;
      try {
        url = await fetchSpeechUrl(chunks[i]);
      } catch (err) {
        state.voiceFail = err || new Error('Voice unavailable');
        return null;
      }
      if (token !== state.voiceToken) return null;
      // Make the next clip while this one plays, so long lessons flow.
      if (i + 1 < chunks.length) fetchSpeechUrl(chunks[i + 1]).catch(() => {});
      await playClip(url);
    }
    return token === state.voiceToken;
  }

  let voiceToastTimer = null;
  function flashToast(message) {
    if (!message) return;
    let node = document.querySelector('.sx-toast');
    if (!node) {
      node = document.createElement('div');
      node.className = 'sx-toast';
      node.setAttribute('role', 'status');
      document.body.appendChild(node);
    }
    node.textContent = message;
    node.hidden = false;
    clearTimeout(voiceToastTimer);
    voiceToastTimer = setTimeout(() => { node.hidden = true; }, 3600);
  }

  /** Explicit "Listen" button: plays even when automatic voice is muted. */
  function toggleRead(button, text) {
    if (!button) return;
    if (state.readBtn === button) {
      stopVoiceAudio();
      return;
    }
    stopVoiceAudio();
    const token = state.voiceToken;
    state.readBtn = button;
    paintReadButtons();
    Promise.resolve(speakText(text, { force: true, token })).then((ok) => {
      if (state.readBtn === button && token === state.voiceToken) {
        state.readBtn = null;
        paintReadButtons();
      }
      if (!ok && token === state.voiceToken && state.voiceFail) {
        const err = state.voiceFail;
        flashToast(
          err && (err.status === 503 || err.status === 429)
            ? 'Voice is not available right now. Try again in a minute.'
            : 'Could not play that audio. Check your connection and try again.'
        );
      }
    });
  }

  /** The lesson as plain words: drop buttons, diagrams and decorative bits. */
  function spokenLessonText() {
    const host = el('sx-intro-text');
    if (!host) return (state.item && state.item.intro) || '';
    const clone = host.cloneNode(true);
    clone.querySelectorAll('table').forEach((table) => {
      const rows = [];
      table.querySelectorAll('tr').forEach((tr) => {
        const cells = Array.from(tr.querySelectorAll('th, td'))
          .map((c) => c.textContent.trim())
          .filter(Boolean);
        if (cells.length) rows.push(cells.join(', '));
      });
      table.replaceWith(document.createTextNode(rows.length ? rows.join('. ') + '. ' : ' '));
    });
    clone.querySelectorAll('button, .vee-fig, .vee-check, .sr-only, script, style, svg, .sx-lesson-actions').forEach((n) => n.remove());
    const words = (clone.textContent || '').trim();
    return words || (state.item && state.item.intro) || '';
  }

  // ---------------------------------------------------------------- modal
  function openModal(title, html) {
    el('sx-modal-title').textContent = title;
    el('sx-modal-body').innerHTML = html;
    el('sx-modal').hidden = false;
  }
  function closeModal() {
    el('sx-modal').hidden = true;
    el('sx-modal-body').innerHTML = '';
  }

  function flash(message) {
    const box = el('sx-summary-next');
    if (box) box.textContent = message;
  }

  // ------------------------------------------------------------- rating
  async function rateSession(stars) {
    if (!state.id) return;
    try {
      await api(`/api/session/${state.id}/rate`, { rating: Number(stars) });
      state.rated = Number(stars);
      el('sx-stars').querySelectorAll('.sx-star').forEach((btn) => {
        btn.classList.toggle('is-on', Number(btn.dataset.stars) <= Number(stars));
      });
    } catch (err) {
      flash(err.message);
    }
  }

  // -------------------------------------------------------- transcript
  async function downloadTranscript() {
    if (!state.id) return;
    try {
      const out = await api(`/api/session/${state.id}/transcript`);
      const blob = new Blob([out.markdown || ''], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = out.filename || `veelearn-session-${state.id}.md`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (err) {
      flash(err.message);
    }
  }

  // --------------------------------------------------------- flashcards
  async function makeCards() {
    if (!state.id) return;
    try {
      const out = await api(`/api/session/${state.id}/flashcards`, {});
      const total = Array.isArray(out.cards) ? out.cards.length : 0;
      flash(
        out.created
          ? `${out.created} card${out.created === 1 ? '' : 's'} saved. ${total} waiting in your deck.`
          : `No new cards — your deck already has these (${total} card${total === 1 ? '' : 's'}).`
      );
    } catch (err) {
      flash(err.message);
    }
  }

  async function saveNote() {
    if (!state.id) return;
    try {
      await api(`/api/session/${state.id}/note`, {});
      flash('Saved to your notes — searchable from this button any time.');
    } catch (err) {
      flash(err.message);
    }
  }

  // ---------------------------------------------------- history + digest
  async function openHistory() {
    openModal('My sessions', '<p class="sx-modal-note">Loading…</p>');
    let history = { sessions: [] };
    let digest = null;
    try {
      history = await api('/api/session/history?limit=20');
      digest = await api('/api/profile/digest').catch(() => null);
    } catch (err) {
      el('sx-modal-body').innerHTML = `<p class="sx-modal-note">${esc(err.message)}</p>`;
      return;
    }

    const rows = (history.sessions || [])
      .map(
        (row) => `
      <li class="sx-hist-row">
        <div>
          <strong>${esc((row.startedAt || '').slice(0, 10))}</strong>
          <span class="sx-hist-meta">${row.elapsedMinutes || row.minutes || 0} min · ${esc(row.mode || 'focus')}${
            row.rating ? ` · ${row.rating}★` : ''
          }</span>
          <p class="sx-hist-summary">${esc(row.summary || 'No summary saved.')}</p>
        </div>
      </li>`
      )
      .join('');

    el('sx-modal-body').innerHTML = `
      <label class="sx-modal-label" for="sx-hist-search">Search by skill or summary</label>
      <input type="text" id="sx-hist-search" class="sx-modal-input" placeholder="exponents, fractions, energy…" />
      <ul class="sx-hist" id="sx-hist-list">${rows || '<li class="sx-modal-note">No finished sessions yet.</li>'}</ul>

      <div class="sx-digest">
        <h3>Weekly digest for a parent</h3>
        <p class="sx-modal-note">${
          digest && digest.sent
            ? 'Last digest sent to ' + esc(digest.emailedTo || 'your parent') + '.'
            : 'One email a week: sessions, minutes, skills. Opt in whenever you like.'
        }</p>
        <input type="email" id="sx-parent-email" class="sx-modal-input" placeholder="parent@example.com"
          value="${esc((digest && digest.emailedTo) || '')}" />
        <label class="sx-check"><input type="checkbox" id="sx-digest-on" ${digest && digest.emailedTo ? 'checked' : ''} /> Email it weekly</label>
        <button type="button" class="sx-btn sx-primary" id="sx-digest-save">Save</button>
      </div>`;

    const search = el('sx-hist-search');
    if (search) {
      search.addEventListener('input', async () => {
        const term = search.value.trim();
        try {
          const found = await api(`/api/session/history?limit=20&q=${encodeURIComponent(term)}`);
          const list = el('sx-hist-list');
          list.innerHTML = (found.sessions || [])
            .map(
              (row) => `<li class="sx-hist-row"><div><strong>${esc((row.startedAt || '').slice(0, 10))}</strong>
                <span class="sx-hist-meta">${row.elapsedMinutes || row.minutes || 0} min · ${esc(row.mode || 'focus')}</span>
                <p class="sx-hist-summary">${esc(row.summary || 'No summary saved.')}</p></div></li>`
            )
            .join('') || '<li class="sx-modal-note">Nothing matches that yet.</li>';
        } catch (_) {
          /* keep the previous list */
        }
      });
    }

    const save = el('sx-digest-save');
    if (save) {
      save.addEventListener('click', async () => {
        try {
          await api('/api/profile/digest', {
            parentEmail: el('sx-parent-email').value.trim(),
            optIn: el('sx-digest-on').checked
          });
          save.textContent = 'Saved';
        } catch (err) {
          save.textContent = err.message;
        }
      });
    }
  }

  // ------------------------------------------------------------- exam sprint
  async function loadExam() {
    try {
      const status = await api('/api/profile/exam');
      const block = el('sx-exam');
      const copy = el('sx-exam-copy');
      const go = el('sx-exam-go');
      const input = el('sx-exam-date');
      if (status.examDate) input.value = status.examDate;
      block.hidden = false;
      if (status.sprintAvailable) {
        copy.textContent = status.offer;
        go.hidden = false;
      } else if (status.examDate) {
        copy.textContent = `Exam on ${status.examDate} — sprints open 45 days out.`;
        go.hidden = true;
      } else {
        copy.textContent = 'Set an exam date and the page offers a 6-item sprint.';
        go.hidden = true;
      }
    } catch (_) {
      /* signed-out or offline: the rail block stays hidden */
    }
  }

  async function saveExam() {
    const value = el('sx-exam-date').value;
    try {
      await api('/api/profile/exam', { date: value || null });
      await loadExam();
    } catch (err) {
      showError(err.message);
    }
  }

  // ------------------------------------------------------------- shortcuts
  // A–D or 1–4 answers, Enter continues, H asks for a hint, S skips. Typing in a
  // field is left alone.
  function wireShortcuts() {
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.target?.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Enter') {
        if (e.target?.closest('button, a, summary')) return;
        const next = el('sx-continue');
        if (next && !next.hidden) {
          e.preventDefault();
          next.click();
        }
        return;
      }
      const key = String(e.key || '').toUpperCase();
      const asKey = { 1: 'A', 2: 'B', 3: 'C', 4: 'D', 5: 'E', 6: 'F' }[key] || key;
      if (/^[A-F]$/.test(asKey)) {
        if (state.busy || state.solved || !state.question) return;
        const option = el('sx-options').querySelector(`[data-key="${asKey}"]`);
        if (option && !option.disabled) {
          e.preventDefault();
          submit(asKey);
        }
        return;
      }
      if (key === 'H') {
        const hint = el('sx-hint-btn');
        if (hint && !hint.hidden && !hint.disabled) hint.click();
      } else if (key === 'S') {
        const skip = el('sx-skip-btn');
        if (skip && !skip.hidden && !skip.disabled) skip.click();
      }
    });
  }

  // ---------------------------------------------------------------- ask Vee
  let asking = false;

  /**
   * Vee writes tables as markdown pipes. Show them as real tables instead of a
   * wall of "|" characters, and hand the table back so the mascot can point at it.
   */
  function renderTables(host, text) {
    if (!host) return null;
    const raw = String(text || '');
    const isRow = (line) => /^\s*\|/.test(line);
    if (!raw.split('\n').some(isRow)) {
      host.textContent = raw;
      return null;
    }
    const lines = raw.split('\n');
    const parts = [];
    let firstTable = null;
    let run = [];
    const flushRun = () => {
      if (!run.length) return;
      const block = document.createElement('div');
      block.className = 'sx-ask-p';
      block.textContent = run.join('\n').trim();
      if (block.textContent) parts.push(block);
      run = [];
    };
    for (let i = 0; i < lines.length; ) {
      if (!isRow(lines[i])) {
        run.push(lines[i]);
        i += 1;
        continue;
      }
      const block = [];
      while (i < lines.length && isRow(lines[i])) block.push(lines[i++]);
      const rows = block
        .map((line) =>
          line
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((cell) => cell.trim())
        )
        .filter((cells) => !cells.every((cell) => cell === '' || /^:?-{2,}:?$/.test(cell)));
      if (rows.length < 2) {
        run.push(...block);
        continue;
      }
      flushRun();
      const table = document.createElement('table');
      table.className = 'sx-table';
      rows.forEach((cells, r) => {
        const tr = document.createElement('tr');
        cells.forEach((c) => {
          const cell = document.createElement(r === 0 ? 'th' : 'td');
          cell.textContent = c;
          tr.appendChild(cell);
        });
        table.appendChild(tr);
      });
      if (!firstTable) firstTable = table;
      parts.push(table);
    }
    flushRun();
    host.textContent = '';
    parts.forEach((part) => host.appendChild(part));
    return firstTable;
  }

  /**
   * The tutor sometimes drafts out loud ("sentence" (11) = 26). Keep the
   * finished sentences and drop the word-count working before it is shown.
   */
  function cleanAskText(text) {
    const raw = String(text || '');
    const quoted = raw.match(/"([^"]{8,})"\s*\(\d+\)/g) || [];
    if (quoted.length < 2) return raw;
    const kept = quoted
      .map((m) =>
        m
          .replace(/"\s*\(\d+\)$/, '')
          .replace(/^"/, '')
          .trim()
      )
      .filter(Boolean);
    return kept.length ? kept.join(' ') : raw;
  }

  /**
   * Ask Vee a question in either place she teaches: while she teaches the lesson
   * (`scope: 'lesson'`) or on the practice card (`scope: 'card'`). The answer is a
   * real mini-lesson: prose, lists, tables, code blocks and diagrams all render,
   * and Vee talks and points at the part that matters.
   */
  async function askVee(presetText, askMode, scope) {
    const isLesson = scope ? scope === 'lesson' : el('sx-question-card').hidden && !el('sx-intro').hidden;
    const input = el(isLesson ? 'sx-lesson-ask-input' : 'sx-ask-input');
    const btn = el(isLesson ? 'sx-lesson-ask-btn' : 'sx-ask-btn');
    const log = el(isLesson ? 'sx-lesson-ask-log' : 'sx-ask-log');
    if (!log || asking || !state.id) return;
    if (isLesson && el('sx-intro').hidden) return;
    if (!isLesson) setHelpSheet(true);
    const card = state.question;
    const question = String(presetText || (input && input.value) || '').trim();
    if (!question) return;

    asking = true;
    if (btn) btn.disabled = true;
    try {
    if (input && !presetText) input.value = '';
    log.hidden = false;

    const entry = document.createElement('div');
    entry.className = 'sx-ask-entry';
    const asked = document.createElement('p');
    asked.className = 'sx-ask-q';
    asked.textContent = question;
    const answer = document.createElement('div');
    answer.className = 'sx-ask-a is-streaming';
    entry.appendChild(asked);
    entry.appendChild(answer);
    log.appendChild(entry);
    while (log.children.length > 4) log.removeChild(log.firstChild);
    entry.scrollIntoView({ block: 'nearest' });
    if (state.visualReady && window.Mascot) {
      Mascot.react('think');
      const anchorNode = el(isLesson ? 'sx-lesson-ask' : 'sx-ask');
      if (anchorNode) ink(() => Mascot.pointAt(anchorNode, { mood: 'thinking' }));
    }

    const stream = createBlockStream(answer, {
      fallback: (host, spec) => {
        if (authoredFallbackDiagram(host, answer)) return true;
        if (state.visualReady && window.Mascot) {
          Mascot.say('That visual could not be built right now. The written method still works.', 2800);
        }
        return false;
      }
    });
    let text = '';
    let streamError = '';
    let streamDone = false;
    let typesetAt = 0;
    let lastPaint = 0;
    try {
      // A preset ask ("Teach me this step", "Show me a similar example") tells the
      // server what kind of teaching turn it is. `scope` says where the learner is:
      // a lesson ask must not treat the prefetched practice card as the card on screen.
      const payload = askMode ? { question, askMode } : { question };
      payload.scope = isLesson ? 'lesson' : 'card';
      const res = await fetch(`${API_BASE_URL}/api/session/${state.id}/teach`, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: `Bearer ${token}` } : {}),
        credentials: 'include',
        body: JSON.stringify(payload)
      });
      if (!res.ok || !res.body) throw new Error('unavailable');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const lines = frame.split('\n');
          const event = (lines.find((l) => l.startsWith('event:')) || '').slice(6).trim();
          const dataLine = lines.find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          let data = {};
          try {
            data = JSON.parse(dataLine.slice(5).trim());
          } catch (_) {
            continue;
          }
          if (event === 'block_delta' || event === 'block' || event === 'visual') {
            stream.handle(event, data);
            continue;
          }
          if (event === 'error') {
            streamError = String(data.message || 'I could not answer that right now. Ask again in a moment.');
            continue;
          }
          if (event === 'delta' && data.t && !stream.hasContent()) {
            text += data.t;
            // Repaint in readable chunks; never show raw diagram fences while typing.
            if (Date.now() - lastPaint > 65) {
              lastPaint = Date.now();
              answer.textContent = stripFencesForStream(text);
              if (state.visualReady && window.Mascot) Mascot.mood('talking');
              if (Date.now() - typesetAt > 700) {
                typesetAt = Date.now();
                typesetContent();
              }
            }
          } else if (event === 'done') {
            streamDone = true;
            if (Array.isArray(data.blocks)) stream.reconcile(data.blocks);
            if (data.text) text = data.text;
          }
        }
      }
    } catch (_) {
      // A stream that dies mid-sentence would otherwise leave half a word on screen.
      if (!stream.hasContent() && !streamError) {
        if (String(text || '').trim().length < 20) {
          text = 'I could not finish that answer. Ask me again in a moment.';
        } else {
          text = String(text).trimEnd() + '\n\n(That answer got cut off before the end. Ask again if you need the rest.)';
        }
      }
    }
    if (!stream.hasContent() && streamError) {
      const base = String(text || '').trim();
      text = !streamDone && base ? base + '\n\n(' + streamError + ')' : streamError;
    }

    answer.classList.remove('is-streaming');
    if (stream.hasContent()) {
      stream.removePreview();
      typesetContent();
      const blockText = String(text || stream.text() || '').trim();
      const cleanBlocks = cleanAskText(blockText);
      const listenBlocks = document.createElement('button');
      listenBlocks.type = 'button';
      listenBlocks.className = 'sx-ghost sx-listen-btn sx-answer-listen';
      listenBlocks.dataset.label = 'Listen to answer';
      listenBlocks.setAttribute('aria-pressed', 'false');
      listenBlocks.innerHTML = `${SPEAKER_ICON}<span data-listen-label>Listen to answer</span>`;
      listenBlocks.addEventListener('click', () => toggleRead(listenBlocks, cleanBlocks || blockText));
      entry.appendChild(listenBlocks);
      if (state.visualReady && window.Mascot) {
        const target =
          answer.querySelector('.vee-visual') || answer.querySelector('.vee-check, .sx-table, .vee-block p, p, li') || answer;
        Mascot.mood('pointing');
        ink(() => Mascot.pointAt(target, { mood: 'pointing' }));
      }
      // If the learner asked to see/draw something on a practice card, Haiku's
      // request_visual normally already placed a visual inline. Only open the
      // coach sketch when the answer has no visual of its own.
      if (state.question === card && wantsDrawing(question) && !answer.querySelector('.vee-visual')) openQuickDraw(question);
      return;
    }

    const clean = cleanAskText(text);
    let rendered = null;
    if (window.VeeLesson) {
      rendered = VeeLesson.renderProse(answer, clean, {
        typeset: typesetContent,
        onReact: (kind, checkNode, picked) => {
          if (window.Mascot) Mascot.react(kind === 'correct' ? 'right' : 'wrong');
          if (picked) ink(() => Mascot.pointAt(picked));
        },
        onPoint: (node) => {
          if (state.visualReady && window.Mascot) ink(() => Mascot.pointAt(node));
        }
      });
    }
    if (!rendered) {
      answer.className = 'sx-ask-a';
      rendered = renderTables(answer, clean);
      typesetContent();
    }
    const listen = document.createElement('button');
    listen.type = 'button';
    listen.className = 'sx-ghost sx-listen-btn sx-answer-listen';
    listen.dataset.label = 'Listen to answer';
    listen.setAttribute('aria-pressed', 'false');
    listen.innerHTML = `${SPEAKER_ICON}<span data-listen-label>Listen to answer</span>`;
    listen.addEventListener('click', () => toggleRead(listen, clean || text));
    entry.appendChild(listen);
    if (state.visualReady && window.Mascot) {
      const target = (rendered && rendered.firstCheck) || answer.querySelector('.vee-fig, .sx-table, p, li') || answer;
      Mascot.mood('pointing');
      ink(() => Mascot.pointAt(target, { mood: 'pointing' }));
    }
    if (state.question === card && wantsDrawing(question)) openQuickDraw(question);
    } finally {
      asking = false;
      if (btn) btn.disabled = false;
    }
  }

  // -------------------------------------------------------------------- boot
  async function boot() {
    initLoader();
    try {
      // ?session=<id> opens exactly that session, so the dashboard can resume any
      // one of them rather than always starting the newest. It asks the resume
      // endpoint, not /start: anything that was not active used to fall through to
      // a brand new plan from the default track, which is why "resume" landed on
      // an unrelated unit with none of the previous cards.
      if (requestedSession) {
        try {
          const existing = await api(`/api/session/${encodeURIComponent(requestedSession)}/resume`, {
            minutes: requestedMinutes
          });
          if (existing && existing.session) {
            applyState(existing);
            initVisual();
            finishLoader();
            return;
          }
        } catch (_) {
          // Gone, or not this learner's: fall through and start a fresh session.
        }
      }
      const body = { minutes: requestedMinutes };
      if (requestedTrack) body.track = requestedTrack;
      // ?course=<id> is how a course opens a session (§15.2). Without this the
      // server had no course to plan from and fell back to the learner's track.
      if (requestedCourse) {
        const id = parseInt(requestedCourse, 10);
        if (id) body.courseId = id;
      }
      const sessionState = await api('/api/session/start', body);
      applyState(sessionState);
      initVisual();
      finishLoader();
    } catch (err) {
      el('sx-loading').hidden = true;
      const message = err.message || 'Could not start a session.';
      showError(message);
      failLoader(message);
    }
  }

  async function extendSession() {
    const btn = el('sx-extend');
    if (!state.id || !btn) return;
    btn.disabled = true;
    btn.textContent = 'Adding…';
    try {
      const out = await api(`/api/session/${state.id}/extend`, { minutes: 10 });
      if (out && out.state) applyState(out.state);
      else refresh();
    } catch (err) {
      showError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '+10 min';
    }
  }

  function wire() {
    wireShortcuts();
    if (window.VeeFX && typeof window.VeeFX.createStage === 'function' && el('sx-fx')) {
      state.fx = window.VeeFX.createStage(el('sx-fx'));
    }
    if (window.SessionArena) window.SessionArena.init();
    const helpBtn = el('sx-help-btn');
    if (helpBtn) helpBtn.addEventListener('click', () => setHelpSheet(!state.helpOpen));
    const helpClose = el('sx-help-close');
    if (helpClose) helpClose.addEventListener('click', () => setHelpSheet(false));
    const voiceBtn = el('sx-voice-btn');
    if (voiceBtn) {
      paintVoiceButton();
      voiceBtn.addEventListener('click', () => setVoiceOn(!state.voiceOn));
    }
    const introListen = el('sx-intro-listen');
    if (introListen) {
      introListen.insertAdjacentHTML('afterbegin', SPEAKER_ICON);
      introListen.dataset.label = 'Listen to lesson';
      introListen.addEventListener('click', () => toggleRead(introListen, spokenLessonText()));
    }
    const extendBtn = el('sx-extend');
    if (extendBtn) extendBtn.addEventListener('click', extendSession);
    const askBtn = el('sx-ask-btn');
    if (askBtn) askBtn.addEventListener('click', () => askVee());
    // Two buttons so a learner never has to phrase a question to be taught.
    const stepBtn = el('sx-teach-step');
    if (stepBtn) stepBtn.addEventListener('click', () => askVee('Teach me this step', 'step'));
    const exampleBtn = el('sx-teach-example');
    if (exampleBtn) exampleBtn.addEventListener('click', () => askVee('Show me a similar example', 'example'));
    const askInput = el('sx-ask-input');
    if (askInput) {
      askInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          askVee();
        }
      });
    }
    // Ask Vee right inside the lesson, not only on the practice card.
    const lessonAskBtn = el('sx-lesson-ask-btn');
    if (lessonAskBtn) lessonAskBtn.addEventListener('click', () => askVee(null, null, 'lesson'));
    const lessonAskInput = el('sx-lesson-ask-input');
    if (lessonAskInput) {
      lessonAskInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          askVee(null, null, 'lesson');
        }
      });
    }
    const lessonQuick = el('sx-lesson-ask-quick');
    if (lessonQuick) {
      lessonQuick.querySelectorAll('button[data-ask]').forEach((b) => {
        b.addEventListener('click', () => askVee(b.dataset.ask, null, 'lesson'));
      });
    }
    el('sx-hint-btn').addEventListener('click', askHint);
    // Hovering the prose no longer moves Vee: her eyes already follow the pointer,
    // and jumping to every paragraph made the pointing look random.
    el('sx-sketch-btn').addEventListener('click', drawBoard);
    el('sx-coach').querySelectorAll('[data-step]').forEach((button) => {
      button.addEventListener('click', () => showCoach(button.dataset.step));
    });
    el('sx-skip-btn').addEventListener('click', skip);
    // Tapping the source chip reveals the full credit (hover shows it as a title).
    if (el('sx-q-src')) {
      el('sx-q-src').addEventListener('click', () => {
        const credit = el('sx-q-src-credit');
        if (credit) credit.hidden = !credit.hidden;
      });
    }
    el('sx-end-btn').addEventListener('click', () => finish('quit'));
    const summaryContinue = el('sx-summary-continue');
    if (summaryContinue) summaryContinue.addEventListener('click', () => keepLearning(10));

    const mapToggle = el('sx-map-toggle');
    mapToggle.addEventListener('click', () => {
      const panel = el('sx-map');
      const showing = panel.hidden;
      panel.hidden = !showing;
      mapToggle.setAttribute('aria-expanded', String(showing));
      mapToggle.textContent = showing ? 'Hide map' : 'Where I am';
      if (showing) {
        if (window.SessionArena) window.SessionArena.closeDrawer();
        if (state.map) {
          window.SessionMap && window.SessionMap.render(panel, state.map, state.session && state.session.session ? state.session.session.track : null);
        }
      }
    });

  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { wire(); boot(); });
  else { wire(); boot(); }
})();
