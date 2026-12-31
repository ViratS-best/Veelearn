/* Veelearn blog index: curated featured notes, subject filters and illustrated cards.
   Posts stay inline in blog.html so scripts/build-blog.mjs can validate them. */
(() => {
  'use strict';
  const blogPosts = Array.isArray(window.VEE_BLOG_POSTS) ? window.VEE_BLOG_POSTS : [];

  const SUBJECTS = { math: 'Math', physics: 'Physics', chemistry: 'Chemistry', education: 'Education' };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const FEATURED = ['three-ways-to-see-algebra', 'how-to-study-for-science-exams', 'free-body-diagrams'];

  function formatDate(iso) {
    const parts = String(iso || '').split('-').map(Number);
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return iso || '';
    return `${MONTHS[parts[1] - 1]} ${parts[2]}, ${parts[0]}`;
  }

  function subjectLabel(category) {
    return SUBJECTS[category] || 'Study note';
  }

  function slugOf(post) {
    return String(post.url || '').split('/').pop().replace(/\.html$/i, '');
  }

  const ART_RULES = [
    [/photosynth|cell-biology|what-is-dna|biochem|ecology|biology-learning/, 'fig-cell'],
    [/astronomy/, 'fig-projectile'],
    [/organic-chem|periodic-table|what-is-ph|balance-chemical|chemistry-practice|virtual-chemistry|best-of-chem|ap-chem|chemistry-reference|chemistry-help/, 'fig-molecule'],
    [/what-is-waves|what-is-light|what-is-sound/, 'fig-wave'],
    [/projectile|calculate-physics|free-body|newtons|kinetic-energy|magnet|electric|thermo|quantum|robotics|physics/, 'fig-force'],
    [/virtual-math-manipulatives/, 'fig-models'],
    [/quadratic|parabola|calculus|derivative|geometry|trigonometry|pythagorean/, 'fig-parabola'],
    [/algebra|solve.*equation|linear-algebra|differential-equations/, 'fig-balance'],
    [/homeschool|online-high-school|school-admin|curriculum/, 'cover-education'],
    [/study|learn|exam|adhd|gpa|teacher|ai-|tutor|certification|scientific-method|volunteer|education/, 'fig-study'],
    [/math|probability|statistics|formula-sheet/, 'fig-patterns']
  ];

  function artFor(post) {
    if (slugOf(post) === 'three-ways-to-see-algebra') return 'fig-models';
    const hay = slugOf(post) + ' ' + (post.title || '');
    for (const [re, art] of ART_RULES) if (re.test(hay)) return art;
    const fallback = { math: 'fig-patterns', physics: 'fig-force', chemistry: 'fig-molecule', education: 'fig-study' };
    return fallback[post.category] || 'fig-patterns';
  }

  function coverFor(post) {
    return `cover-${post.category || 'math'}`;
  }

  function artImg(name, eager) {
    return `<img class="vl-art-img" src="assets/blog/${name}.svg" alt="" width="800" height="480" loading="${eager ? 'eager' : 'lazy'}" decoding="async" />`;
  }

  function pickFeatured(posts, category) {
    if (category === 'all') {
      const picked = FEATURED
        .map((slug) => posts.find((p) => slugOf(p) === slug))
        .filter(Boolean);
      for (const post of posts) {
        if (picked.length >= 3) break;
        if (!picked.includes(post)) picked.push(post);
      }
      return picked.slice(0, 3);
    }
    return posts.slice(0, 3);
  }

  function renderFeatured(lead, side) {
    const wrap = document.getElementById('featured-grid');
    const section = document.getElementById('featured');
    if (!wrap || !section) return;
    if (!lead) {
      section.hidden = true;
      wrap.innerHTML = '';
      return;
    }
    section.hidden = false;
    const leadHtml = `
      <article class="vl-lead" data-subject="${lead.category}">
        <div class="vl-lead-copy">
          <div class="vl-meta"><span class="vl-subject-tag">${subjectLabel(lead.category)}</span><span>${formatDate(lead.date)}</span><span>${lead.readTime}</span></div>
          <h3 class="vl-lead-title"><a href="${lead.url}">${lead.title}</a></h3>
          <p class="vl-lead-excerpt">${lead.excerpt}</p>
          <a class="vl-read" href="${lead.url}">Read the guide <span aria-hidden="true">→</span></a>
        </div>
        <div class="vl-lead-art" aria-hidden="true">${artImg(coverFor(lead), true)}</div>
      </article>`;
    const sideHtml = side.map((post) => `
      <article class="vl-side-item" data-subject="${post.category}">
        <div class="vl-side-art" aria-hidden="true">${artImg(artFor(post))}</div>
        <div class="vl-side-copy">
          <div class="vl-meta"><span class="vl-subject-tag">${subjectLabel(post.category)}</span><span>${formatDate(post.date)}</span></div>
          <h3><a href="${post.url}">${post.title}</a></h3>
          <p>${post.excerpt}</p>
          <a class="vl-read" href="${post.url}">Read <span aria-hidden="true">→</span></a>
        </div>
      </article>`).join('');
    wrap.innerHTML = `${leadHtml}${side.length ? `<div class="vl-side">${sideHtml}</div>` : ''}`;
  }

  function renderIndex(posts, category, total) {
    const grid = document.getElementById('blog-grid');
    if (!grid) return;
    if (!posts.length) {
      const label = category && total
        ? `All ${total} ${subjectLabel(category).toLowerCase()} guide${total === 1 ? '' : 's'} are featured above.`
        : 'No guides in this subject yet. Try another shelf.';
      grid.innerHTML = `<p class="vl-empty">${label}</p>`;
      return;
    }
    grid.innerHTML = posts.map((post) => `
      <article class="vl-entry" data-subject="${post.category}">
        <div class="vl-entry-art" aria-hidden="true">${artImg(artFor(post))}</div>
        <div class="vl-meta"><span class="vl-subject-tag">${subjectLabel(post.category)}</span><span>${formatDate(post.date)}</span><span>${post.readTime}</span></div>
        <h3><a href="${post.url}">${post.title}</a></h3>
        <p>${post.excerpt}</p>
        <a class="vl-read" href="${post.url}">Read the guide <span aria-hidden="true">→</span></a>
      </article>`).join('');
  }

  function updateFilterUI(category, visibleCount) {
    document.querySelectorAll('.category-btn').forEach((btn) => {
      const on = btn.dataset.category === category;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('active', on);
    });
    const count = document.getElementById('blog-count');
    if (count) {
      count.textContent = category === 'all'
        ? `Showing ${visibleCount} guides`
        : `Showing ${visibleCount} ${subjectLabel(category).toLowerCase()} guide${visibleCount === 1 ? '' : 's'}`;
    }
  }

  function renderBlogPosts(category = 'all') {
    const filteredPosts = category === 'all'
      ? blogPosts
      : blogPosts.filter((post) => post.category === category);
    const featured = pickFeatured(filteredPosts, category);
    const featuredUrls = new Set(featured.map((p) => p.url));
    renderFeatured(featured[0], featured.slice(1));
    renderIndex(filteredPosts.filter((p) => !featuredUrls.has(p.url)), category, filteredPosts.length);
    updateFilterUI(category, filteredPosts.length);
  }

  function initBlog() {
    const counts = { all: blogPosts.length };
    blogPosts.forEach((post) => {
      counts[post.category] = (counts[post.category] || 0) + 1;
    });
    document.querySelectorAll('[data-count]').forEach((el) => {
      const key = el.dataset.count;
      if (key in counts) el.textContent = String(counts[key]);
    });
    const total = document.querySelector('[data-post-total]');
    if (total) total.textContent = String(blogPosts.length);
    document.querySelectorAll('.category-btn').forEach((btn) => {
      btn.addEventListener('click', () => renderBlogPosts(btn.dataset.category || 'all'));
    });
    renderBlogPosts('all');
  }

  initBlog();
})();
