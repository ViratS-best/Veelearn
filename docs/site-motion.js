/**
 * Page motion for the public site.
 *
 * Pure enhancement on top of the warm paper-and-ink pages:
 *   - a hairline reading-progress bar under the header,
 *   - a sticky header that tightens once the page scrolls,
 *   - gentle rise-in reveals as sections enter the viewport,
 *   - a pointer light (and a small tilt on the subject tiles) on cards.
 *
 * Content is fully visible without this script and with reduced motion on.
 */
(function () {
  'use strict';

  const root = document.documentElement;
  const reduced =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
      '#landing-page .vh-section-head',
      '#landing-page .vh-arc-list li',
      '#landing-page .vh-bento > *',
      '#landing-page .vh-feature-list li',
      '#landing-page .vh-roles a',
      '#landing-page .vh-free > *',
      '#landing-page .vl-sponsor-inner > *',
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
    if (reduced || !('IntersectionObserver' in window)) return;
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
    if (reduced) return;
    const sel = '.vh-tile, .blog-card, .vh-roles';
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
      if (active.classList.contains('vh-tile')) {
        active.style.setProperty('--tilt-x', `${((0.5 - fy) * 3.6).toFixed(2)}deg`);
        active.style.setProperty('--tilt-y', `${((fx - 0.5) * 4.2).toFixed(2)}deg`);
      }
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

  // ------------------------------------------------------ heading anchors etc
  ready(() => {
    addProgress();
    headerState();
    setupReveals();
    setupPointer();
  });
})();
