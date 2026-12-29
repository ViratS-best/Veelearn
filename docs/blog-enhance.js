/* Veelearn blog articles: cover art, reading meta, a mid-article figure,
   copy-link and related guides. Study copy and structured data stay untouched. */
(function () {
  'use strict';
  if (!document.body || !document.body.classList.contains('blog-article')) return;
  const main = document.querySelector('main');
  if (!main) return;

  const body = document.body;
  const slug = body.dataset.slug || location.pathname.split('/').pop().replace(/\.html$/i, '');
  const subject = body.dataset.subject || 'math';
  const cover = body.dataset.cover || 'cover-' + subject;
  const art = body.dataset.art || 'fig-patterns';
  const date = body.dataset.date || '';
  const readTime = body.dataset.readtime || '';
  const LABELS = { math: 'Math', physics: 'Physics', chemistry: 'Chemistry', education: 'Education' };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const CAPTIONS = {
    'fig-balance': 'Both sides of an equation have to stay balanced. Whatever you do to one side, do to the other.',
    'fig-patterns': 'A pattern is easier to read when you can see each step. Look for the starting value and the amount added each time.',
    'fig-models': 'A model is a story told in symbols. Name the quantity each letter stands for before you solve anything.',
    'fig-parabola': 'A function is a rule that turns an input into an output. The graph shows every answer at once.',
    'fig-projectile': 'Change the angle and the path changes with it. Physics diagrams make the trade-off visible.',
    'fig-molecule': 'Atoms are only rearranged in a reaction. Count each kind on both sides and the equation balances.',
    'fig-wave': 'One wavelength is one full cycle. Amplitude tells you how far the wave moves from the middle.',
    'fig-cell': 'A cell is a small city with separate jobs. Each part sits where its work can reach what it needs.',
    'fig-force': 'Forces come in pairs and add as arrows. Draw them first and the equation gets simpler.',
    'fig-study': 'A study session works best when recall comes before review. Try the question, then check the notes.'
  };

  const RELATED = {
    math: [
      { slug: 'three-ways-to-see-algebra', title: 'Three Ways to See Algebra', excerpt: 'Balance scales, growing patterns and real models: three routes to the same idea.', img: 'cover-math' },
      { slug: 'how-to-solve-algebra-equations', title: 'How to Solve Algebra Equations', excerpt: 'A calm, step-by-step method for linear equations, with checks that catch sign slips.', img: 'fig-balance' },
      { slug: 'algebra-formula-sheet', title: 'Algebra Formula Sheet', excerpt: 'The formulas students really use, sorted by topic and paired with when to reach for each.', img: 'fig-patterns' },
      { slug: 'virtual-math-manipulatives', title: 'Virtual Math Manipulatives', excerpt: 'Twelve free tools for fractions, algebra, geometry and data, and how to use them in class.', img: 'cover-math' }
    ],
    physics: [
      { slug: 'free-body-diagrams', title: 'Free-Body Diagrams', excerpt: 'Draw the arrows first and most mechanics problems start to solve themselves.', img: 'fig-force' },
      { slug: 'physics-formula-sheet', title: 'Physics Formula Sheet', excerpt: 'Core formulas for motion, forces, energy and waves, with the units students forget.', img: 'cover-physics' },
      { slug: 'what-is-kinetic-energy', title: 'What Is Kinetic Energy?', excerpt: 'Why energy depends on speed squared, with examples you can picture.', img: 'fig-projectile' },
      { slug: 'what-is-waves', title: 'What Are Waves?', excerpt: 'Wavelength, frequency, amplitude and speed, with worked examples.', img: 'fig-wave' }
    ],
    chemistry: [
      { slug: 'how-to-balance-chemical-equations', title: 'How to Balance Chemical Equations', excerpt: 'Count atoms, add coefficients and check your work without guessing.', img: 'fig-balance' },
      { slug: 'chemistry-reference-sheet', title: 'Chemistry Reference Sheet', excerpt: 'The periodic trends, units and equations worth keeping beside your notes.', img: 'cover-chemistry' },
      { slug: 'virtual-chemistry-lab', title: 'Virtual Chemistry Lab', excerpt: 'Run reactions safely on screen, change one variable and watch what follows.', img: 'fig-molecule' },
      { slug: 'what-is-photosynthesis', title: 'What Is Photosynthesis?', excerpt: 'How plants turn light, water and carbon dioxide into sugar and oxygen.', img: 'fig-cell' }
    ],
    education: [
      { slug: 'how-to-study-for-science-exams', title: 'How to Study for Science Exams', excerpt: 'A weekly plan that mixes recall, worked problems and past papers.', img: 'fig-study' },
      { slug: 'how-to-study-with-adhd', title: 'How to Study with ADHD', excerpt: 'Short sessions, visible progress and low-friction starts that respect your attention.', img: 'cover-education' },
      { slug: 'ai-assisted-learning-for-students', title: 'AI-Assisted Learning for Students', excerpt: 'How to use an AI tutor for hints and feedback without letting it do the thinking.', img: 'fig-balance' },
      { slug: 'best-free-online-stem-courses-2026', title: 'Best Free Online STEM Courses', excerpt: 'A short list of free courses worth your time, and what each one does well.', img: 'cover-math' }
    ]
  };

  function formatDate(iso) {
    const p = String(iso || '').split('-').map(Number);
    if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return iso || '';
    return MONTHS[p[1] - 1] + ' ' + p[2] + ', ' + p[0];
  }

  function makeCover() {
    const fig = document.createElement('figure');
    fig.className = 'vl-cover';
    fig.innerHTML =
      '<img src="../assets/blog/' + cover + '.svg" alt="Illustration for this ' + (LABELS[subject] || 'study') + ' guide" width="800" height="480" decoding="async" />' +
      '<figcaption>' + (LABELS[subject] || 'Study') + ' notebook</figcaption>';
    return fig;
  }

  function makeMeta() {
    const meta = document.createElement('p');
    meta.className = 'vl-article-meta';
    const bits = [];
    if (date) bits.push(formatDate(date));
    if (readTime) bits.push(readTime);
    meta.innerHTML =
      '<span class="vl-meta-subject">' + (LABELS[subject] || 'Study note') + '</span>' +
      bits.map(function (b) { return '<span>' + b + '</span>'; }).join('') +
      '<button type="button" class="vl-copy-link">Copy link</button>';
    return meta;
  }

  function makeFigure() {
    const fig = document.createElement('figure');
    fig.className = 'vl-figure';
    fig.innerHTML =
      '<img src="../assets/blog/' + art + '.svg" alt="Study diagram for this guide" width="800" height="480" loading="lazy" decoding="async" />' +
      '<figcaption>' + (CAPTIONS[art] || 'A diagram to help the idea stick.') + '</figcaption>';
    return fig;
  }

  function insertMidFigure(scope) {
    if (main.querySelector('.vl-figure')) return;
    const fig = makeFigure();
    const hero = main.querySelector(':scope > .hero');
    if (hero) {
      const sections = Array.prototype.slice.call(main.querySelectorAll(':scope > section.section')).filter(function (s) {
        return !s.classList.contains('faq') && !s.classList.contains('cta-band') && !s.querySelector('details');
      });
      const target = sections[1] || sections[0];
      if (!target) return;
      const wrap = target.querySelector('.wrap') || target;
      const head = wrap.querySelector('.section-head');
      if (head && head.nextSibling) wrap.insertBefore(fig, head.nextSibling);
      else wrap.appendChild(fig);
      return;
    }
    const heads = Array.prototype.slice.call(scope.querySelectorAll(':scope > h2'));
    const anchor = heads[2] || heads[1];
    if (anchor) scope.insertBefore(fig, anchor);
    else scope.appendChild(fig);
  }

  function setupCopy(meta) {
    const btn = meta.querySelector('.vl-copy-link');
    if (!btn) return;
    btn.addEventListener('click', function () {
      const reset = function () {
        setTimeout(function () {
          btn.textContent = 'Copy link';
          btn.classList.remove('is-copied');
        }, 1800);
      };
      const done = function () {
        btn.textContent = 'Link copied';
        btn.classList.add('is-copied');
        reset();
      };
      const failed = function () {
        btn.textContent = 'Copy failed';
        reset();
      };
      const legacyCopy = function () {
        try {
          const box = document.createElement('textarea');
          box.value = location.href;
          box.setAttribute('readonly', '');
          box.style.position = 'fixed';
          box.style.opacity = '0';
          document.body.appendChild(box);
          box.select();
          const ok = document.execCommand && document.execCommand('copy');
          document.body.removeChild(box);
          return !!ok;
        } catch (e) {
          return false;
        }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(location.href).then(done, function () {
          if (legacyCopy()) done(); else failed();
        });
      } else if (legacyCopy()) {
        done();
      } else {
        failed();
      }
    });
  }

  function insertRelated() {
    if (main.querySelector('.vl-related')) return;
    const pool = (RELATED[subject] || RELATED.math).filter(function (p) { return p.slug !== slug; });
    const picks = pool.slice(0, 3);
    if (!picks.length) return;
    const section = document.createElement('section');
    section.className = 'vl-related';
    section.setAttribute('aria-labelledby', 'vl-related-title');
    section.innerHTML =
      '<div class="wrap">' +
        '<div class="vl-related-head">' +
          '<p class="vl-eyebrow">Keep reading</p>' +
          '<h2 id="vl-related-title">More ' + (LABELS[subject] || 'study') + ' guides</h2>' +
        '</div>' +
        '<div class="vl-related-grid">' +
          picks.map(function (p) {
            return '<a class="vl-related-card" href="' + p.slug + '.html">' +
              '<span class="vl-related-art"><img src="../assets/blog/' + p.img + '.svg" alt="" width="800" height="480" loading="lazy" decoding="async" /></span>' +
              '<span class="vl-related-copy"><strong>' + p.title + '</strong><span>' + p.excerpt + '</span><em>Read the guide <span aria-hidden="true">→</span></em></span>' +
            '</a>';
          }).join('') +
        '</div>' +
      '</div>';
    const cta = main.querySelector(':scope > .vee-cta');
    if (cta) main.insertBefore(section, cta);
    else main.appendChild(section);
  }

  // ---------------------------------------------------------------- modern hero
  const hero = main.querySelector(':scope > .hero');
  const legacy = main.querySelector(':scope > article');
  let metaEl = null;

  if (hero) {
    const wrap = hero.querySelector('.wrap') || hero;
    if (!wrap.querySelector('.vl-cover')) wrap.prepend(makeCover());
    const h1 = wrap.querySelector('h1');
    const existing = wrap.querySelector('.vl-article-meta');
    if (existing) {
      metaEl = existing;
    } else {
      metaEl = makeMeta();
      if (h1) h1.insertAdjacentElement('beforebegin', metaEl);
      else wrap.prepend(metaEl);
    }
    insertMidFigure(main);
  } else if (legacy) {
    legacy.classList.add('vl-legacy');
    Array.prototype.forEach.call(legacy.querySelectorAll('[style]'), function (el) {
      el.removeAttribute('style');
    });

    // Old back link and reading-time line are replaced by the shared styles.
    Array.prototype.slice.call(legacy.children).forEach(function (ch) {
      if (ch.tagName !== 'DIV') return;
      if (ch.querySelector('h1, h2, h3, p, ul, ol')) return;
      if (/min read/i.test(ch.textContent)) ch.remove();
      else if (ch.querySelector('a[href*="blog.html"]')) ch.classList.add('vl-back');
    });
    Array.prototype.forEach.call(legacy.querySelectorAll('h3'), function (h) {
      if (/^related articles$/i.test(h.textContent.trim()) && h.parentElement) {
        h.parentElement.classList.add('vl-legacy-related');
      }
    });

    if (!legacy.querySelector('.vl-cover')) legacy.prepend(makeCover());
    const h1 = legacy.querySelector('h1');
    const existing = legacy.querySelector('.vl-article-meta');
    if (existing) {
      metaEl = existing;
    } else {
      metaEl = makeMeta();
      if (h1) h1.insertAdjacentElement('afterend', metaEl);
      else legacy.prepend(metaEl);
    }
    insertMidFigure(legacy);
  }

  if (metaEl) setupCopy(metaEl);
  insertRelated();
})();
