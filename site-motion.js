/**
 * Page motion for the public site.
 *
 * Pure enhancement on top of the warm paper-and-ink pages:
 *   - a hairline reading-progress bar under the header,
 *   - a sticky header that tightens once the page scrolls,
 *   - gentle rise-in reveals as sections enter the viewport (non-blog pages),
 *   - a pointer light on blog cards (non-blog pages),
 *   - an article table of contents with scroll spy on blog articles,
 *   - keyboard-scrollable table wrappers on blog articles.
 *
 * Blog pages use one authored entrance in blog-motion.css instead of scattered
 * reveals. Content is fully visible without this script and with reduced motion on.
 */
(function () {
  'use strict';

  const root = document.documentElement;
  const reduced =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function isBlogPage() {
    return !!(
      document.body &&
      (document.body.classList.contains('blog-page') || document.body.classList.contains('blog-article'))
    );
  }

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  // ------------------------------------------------------- reading progress
  function addProgress() {
    if (document.querySelector('.vl-progress')) return;
    const bar = document.createElement('div');
    bar.className = 'vl-progress';
    bar.setAttribute('aria-hidden', 'true');
    const fill = document.createElement('span');
    bar.appendChild(fill);
    document.body.appendChild(bar);

    let ticking = false;
    const update = () => {
      ticking = false;
      const doc = document.documentElement;
      const max = doc.scrollHeight - window.innerHeight;
      const p = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      fill.style.transform = `scaleX(${p.toFixed(4)})`;
      bar.classList.toggle('is-visible', window.scrollY > 60);
    };
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(update);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    update();
  }

  // ------------------------------------------------------------ header state
  function headerState() {
    const head = document.querySelector('.site-head');
    if (!head) return;
    let ticking = false;
    const update = () => {
      ticking = false;
      head.classList.toggle('is-scrolled', window.scrollY > 14);
    };
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(update);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    update();
  }

  // ---------------------------------------------------------- scroll reveals
  function revealTargets() {
    const selectors = [
      '.blog-page .section-head',
      '.blog-page .blog-filters',
      '.blog-page .faq details',
      '.blog-page .cta-band .wrap > *',
      '.blog-article main > article > h2',
      '.blog-article main > article > .callout',
      '.blog-article main > article > .table-card',
      '.blog-article main > article > blockquote',
      '.blog-article main .wrap > h2',
      '.blog-article main .section-head',
      '.blog-article main .card',
      '.blog-article main .table-card',
      '.blog-article main .callout',
      '.blog-article main blockquote',
      '.blog-article .faq details',
      '.blog-article .cta-band .wrap > *',
      '.blog-article > section[style*="linear-gradient"]'
    ];
    const out = [];
    selectors.forEach((sel) => {
      document.querySelectorAll(sel).forEach((node) => out.push(node));
    });
    return out;
  }

  function setupReveals() {
    if (reduced || isBlogPage() || !('IntersectionObserver' in window)) return;
    const nodes = revealTargets();
    if (!nodes.length) return;
    root.classList.add('vl-reveal-ready');
    nodes.forEach((node) => {
      if (node.classList.contains('vl-reveal')) return;
      node.classList.add('vl-reveal');
      const parent = node.parentElement;
      if (parent) {
        const group = Array.prototype.filter.call(parent.children, (c) =>
          c.classList && c.classList.contains('vl-reveal')
        );
        const index = group.indexOf(node);
        if (index > 0) node.style.setProperty('--vl-delay', `${Math.min(index, 6) * 70}ms`);
      }
    });
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        });
      },
      { rootMargin: '0px 0px -6% 0px', threshold: 0.06 }
    );
    nodes.forEach((node) => io.observe(node));
  }

  // ----------------------------------------------------------- pointer light
  function setupPointer() {
    if (reduced || isBlogPage()) return;
    // Landing tiles stay still: no pointer spotlight, no 3D tilt.
    const sel = '.blog-card';
    let active = null;
    let raf = 0;
    let last = null;

    const clear = () => {
      if (!active) return;
      active.classList.remove('is-lit');
      active.style.removeProperty('--tilt-x');
      active.style.removeProperty('--tilt-y');
      active = null;
    };

    const paint = () => {
      raf = 0;
      if (!active || !last) return;
      const r = active.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const fx = (last.clientX - r.left) / r.width;
      const fy = (last.clientY - r.top) / r.height;
      active.style.setProperty('--mx', `${(fx * 100).toFixed(1)}%`);
      active.style.setProperty('--my', `${(fy * 100).toFixed(1)}%`);
    };

    document.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType === 'touch') return;
        const card = e.target && e.target.closest ? e.target.closest(sel) : null;
        if (card !== active) {
          clear();
          active = card;
          if (active) active.classList.add('is-lit');
        }
        if (!active) return;
        last = e;
        if (!raf) raf = window.requestAnimationFrame(paint);
      },
      { passive: true }
    );
    document.addEventListener('pointerleave', clear);
    window.addEventListener('blur', clear);
  }

  // ------------------------------------------------------- article contents
  function setupToc() {
    if (!document.body || !document.body.classList.contains('blog-article')) return;
    const main = document.querySelector('main');
    if (!main) return;
    const headings = Array.prototype.filter.call(main.querySelectorAll('h2'), (h) => {
      if (h.closest('.faq, .cta-band, details, .vl-toc')) return false;
      return h.textContent.trim().length > 2;
    });
    if (headings.length < 3) return;

    const used = new Set();
    const slug = (text) =>
      String(text)
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^\w\s-]/g, '')
        .trim()
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-') || 'section';

    headings.forEach((h) => {
      if (h.id) {
        used.add(h.id);
        return;
      }
      const base = slug(h.textContent);
      let id = base;
      let n = 2;
      while (used.has(id) || document.getElementById(id)) id = `${base}-${n++}`;
      h.id = id;
      used.add(id);
    });

    const details = document.createElement('details');
    details.className = 'vl-toc';
    const summary = document.createElement('summary');
    summary.textContent = 'On this page';
    const nav = document.createElement('nav');
    nav.setAttribute('aria-label', 'On this page');
    const list = document.createElement('ol');
    headings.forEach((h) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `#${h.id}`;
      link.textContent = h.textContent.trim();
      item.appendChild(link);
      list.appendChild(item);
    });
    nav.appendChild(list);
    details.append(summary, nav);

    const hero = main.querySelector(':scope > .hero');
    const article = main.querySelector(':scope > article');
    if (hero) {
      main.insertBefore(details, hero.nextSibling);
    } else if (article) {
      const first = headings[0];
      if (first && first.parentElement === article) article.insertBefore(details, first);
      else article.insertBefore(details, article.firstChild);
    } else {
      main.insertBefore(details, main.firstChild);
    }

    if (window.matchMedia && window.matchMedia('(min-width: 1024px)').matches) details.open = true;

    const links = new Map();
    details.querySelectorAll('a').forEach((a) => {
      const id = (a.getAttribute('href') || '').replace(/^#/, '');
      if (id) links.set(id, a);
    });

    let ticking = false;
    const update = () => {
      ticking = false;
      let current = headings[0];
      for (let i = 0; i < headings.length; i += 1) {
        if (headings[i].getBoundingClientRect().top <= 130) current = headings[i];
        else break;
      }
      links.forEach((a, id) => {
        const on = current && id === current.id;
        a.classList.toggle('is-active', !!on);
        if (on) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
      });
    };
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(update);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    update();

    details.addEventListener('click', (event) => {
      const link = event.target && event.target.closest ? event.target.closest('a') : null;
      if (!link) return;
      if (window.matchMedia && window.matchMedia('(max-width: 899px)').matches) details.open = false;
    });
  }

  // ------------------------------------------------ scrollable table wrappers
  function setupTables() {
    if (!document.body || !document.body.classList.contains('blog-article')) return;
    document.querySelectorAll('main table').forEach((table) => {
      let scroll = table.closest('.table-scroll');
      if (!scroll) {
        scroll = document.createElement('div');
        scroll.className = 'table-scroll';
        table.parentNode.insertBefore(scroll, table);
        scroll.appendChild(table);
      }
      if (!scroll.hasAttribute('tabindex')) scroll.setAttribute('tabindex', '0');
      if (!scroll.hasAttribute('role')) scroll.setAttribute('role', 'region');
      if (!scroll.hasAttribute('aria-label')) scroll.setAttribute('aria-label', 'Scrollable table');
    });
  }

  // ------------------------------------------------------ heading anchors etc
  ready(() => {
    addProgress();
    headerState();
    setupReveals();
    setupPointer();
    setupToc();
    setupTables();
  });
})();
