/* Veelearn blog index: featured lead, subject filters, and study-note artwork.
   Posts stay inline in blog.html so scripts/build-blog.mjs can validate them. */
(() => {
  'use strict';
  const blogPosts = Array.isArray(window.VEE_BLOG_POSTS) ? window.VEE_BLOG_POSTS : [];

    const SUBJECTS = { math: 'Math', physics: 'Physics', chemistry: 'Chemistry', education: 'Education' };
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function formatDate(iso) {
      const parts = String(iso || '').split('-').map(Number);
      if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return iso || '';
      return `${MONTHS[parts[1] - 1]} ${parts[2]}, ${parts[0]}`;
    }

    function subjectLabel(category) {
      return SUBJECTS[category] || 'Study note';
    }

    function subjectArt(category) {
      const common = 'class="vl-art-svg" viewBox="0 0 240 180" role="presentation" focusable="false" aria-hidden="true"';
      if (category === 'physics') {
        return `<svg ${common}>
          <rect width="240" height="180" fill="#E7F3F1"/>
          <g fill="none" stroke="#0F766E" stroke-width="1.5" opacity=".35">
            <path d="M0 36h240M0 72h240M0 108h240M0 144h240"/>
            <path d="M36 0v180M72 0v180M108 0v180M144 0v180M180 0v180M216 0v180"/>
          </g>
          <ellipse cx="120" cy="90" rx="78" ry="30" fill="none" stroke="#2A1B12" stroke-width="2" transform="rotate(-18 120 90)"/>
          <ellipse cx="120" cy="90" rx="78" ry="30" fill="none" stroke="#0F766E" stroke-width="2" transform="rotate(42 120 90)"/>
          <circle cx="120" cy="90" r="16" fill="#F59E0B" stroke="#2A1B12" stroke-width="2"/>
          <circle cx="186" cy="56" r="7" fill="#C2410C" stroke="#2A1B12" stroke-width="2"/>
          <circle cx="62" cy="126" r="5" fill="#2A1B12"/>
          <path d="M18 150c18-22 36-22 54 0s36 22 54 0 36-22 54 0 36 22 54 0" fill="none" stroke="#2A1B12" stroke-width="2.5" stroke-linecap="round"/>
          <path d="M18 150c18-22 36-22 54 0s36 22 54 0 36-22 54 0 36 22 54 0" fill="none" stroke="#F59E0B" stroke-width="1.2" stroke-dasharray="2 7" stroke-linecap="round"/>
        </svg>`;
      }
      if (category === 'chemistry') {
        return `<svg ${common}>
          <rect width="240" height="180" fill="#F8EAD2"/>
          <g fill="none" stroke="#B45309" stroke-width="1.5" opacity=".3">
            <path d="M0 45h240M0 90h240M0 135h240M45 0v180M90 0v180M135 0v180M180 0v180"/>
          </g>
          <g fill="none" stroke="#2A1B12" stroke-width="2.4" stroke-linejoin="round">
            <path d="M96 38l30-17 30 17v34l-30 17-30-17z"/>
            <path d="M126 21v34M96 38l30 17 30-17"/>
          </g>
          <g fill="none" stroke="#B45309" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M42 82h26v20l18 30a10 10 0 0 1-9 15H33a10 10 0 0 1-9-15l18-30z"/>
            <path d="M38 118h34"/>
          </g>
          <circle cx="52" cy="130" r="4" fill="#F59E0B"/>
          <circle cx="64" cy="140" r="3" fill="#C2410C"/>
          <circle cx="180" cy="118" r="15" fill="none" stroke="#2A1B12" stroke-width="2.4"/>
          <circle cx="180" cy="118" r="5" fill="#C2410C"/>
          <circle cx="204" cy="76" r="6" fill="none" stroke="#B45309" stroke-width="2"/>
          <circle cx="190" cy="54" r="3.5" fill="#F59E0B"/>
        </svg>`;
      }
      if (category === 'education') {
        return `<svg ${common}>
          <rect width="240" height="180" fill="#EAF1D8"/>
          <g fill="none" stroke="#4D7C0F" stroke-width="1.5" opacity=".3">
            <path d="M0 36h240M0 72h240M0 108h240M0 144h240M48 0v180M96 0v180M144 0v180M192 0v180"/>
          </g>
          <path d="M120 48c-18-12-40-14-64-8v82c24-6 46-4 64 8 18-12 40-14 64-8V40c-24-6-46-4-64 8z" fill="#FFFDF9" stroke="#2A1B12" stroke-width="2.4" stroke-linejoin="round"/>
          <path d="M120 48v82" stroke="#2A1B12" stroke-width="2.4"/>
          <g stroke="#4D7C0F" stroke-width="2" stroke-linecap="round">
            <path d="M72 62c12-2 22 0 32 5M72 78c12-2 22 0 32 5M72 94c12-2 22 0 32 5"/>
            <path d="M136 67c10-5 20-7 32-5M136 83c10-5 20-7 32-5M136 99c10-5 20-7 32-5"/>
          </g>
          <circle cx="190" cy="42" r="14" fill="#F59E0B" stroke="#2A1B12" stroke-width="2"/>
          <path d="M190 30v24M178 42h24" stroke="#2A1B12" stroke-width="2" stroke-linecap="round"/>
          <path d="M34 142l18-10 18 10-18 10z" fill="#C2410C" stroke="#2A1B12" stroke-width="2"/>
        </svg>`;
      }
      return `<svg ${common}>
        <rect width="240" height="180" fill="#FBE8D7"/>
        <g fill="none" stroke="#C2410C" stroke-width="1.5" opacity=".28">
          <path d="M0 36h240M0 72h240M0 108h240M0 144h240M36 0v180M72 0v180M108 0v180M144 0v180M180 0v180M216 0v180"/>
        </g>
        <path d="M34 142V34M34 142h176" fill="none" stroke="#2A1B12" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M52 132c30-6 44-30 62-54s36-38 72-42" fill="none" stroke="#C2410C" stroke-width="3" stroke-linecap="round"/>
        <circle cx="186" cy="36" r="7" fill="#F59E0B" stroke="#2A1B12" stroke-width="2"/>
        <circle cx="112" cy="80" r="5" fill="#2A1B12"/>
        <path d="M150 118l34-58 34 58z" fill="none" stroke="#2A1B12" stroke-width="2.4" stroke-linejoin="round"/>
        <circle cx="184" cy="118" r="22" fill="none" stroke="#C2410C" stroke-width="2.4" stroke-dasharray="4 5"/>
        <path d="M64 52l12 12M76 52L64 64" stroke="#2A1B12" stroke-width="2.4" stroke-linecap="round"/>
      </svg>`;
    }

    function renderFeatured(posts) {
      const wrap = document.getElementById('featured-grid');
      const section = document.getElementById('featured');
      if (!wrap || !section) return;
      if (!posts.length) {
        section.hidden = true;
        wrap.innerHTML = '';
        return;
      }
      section.hidden = false;
      const lead = posts[0];
      const side = posts.slice(1, 3);
      const leadHtml = `
        <article class="vl-lead" data-subject="${lead.category}">
          <div class="vl-lead-copy">
            <div class="vl-meta"><span class="vl-subject-tag">${subjectLabel(lead.category)}</span><span>${formatDate(lead.date)}</span><span>${lead.readTime}</span></div>
            <h3 class="vl-lead-title"><a href="${lead.url}">${lead.title}</a></h3>
            <p class="vl-lead-excerpt">${lead.excerpt}</p>
            <a class="vl-read" href="${lead.url}">Read the guide <span aria-hidden="true">→</span></a>
          </div>
          <div class="vl-lead-art" aria-hidden="true">${subjectArt(lead.category)}</div>
        </article>`;
      const sideHtml = side.map((post) => `
        <article class="vl-side-item" data-subject="${post.category}">
          <div class="vl-side-art" aria-hidden="true">${subjectArt(post.category)}</div>
          <div class="vl-side-copy">
            <div class="vl-meta"><span class="vl-subject-tag">${subjectLabel(post.category)}</span><span>${formatDate(post.date)}</span><span>${post.readTime}</span></div>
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
        const label = category && total ? `All ${total} ${subjectLabel(category).toLowerCase()} guide${total === 1 ? '' : 's'} are featured above.` : 'No guides in this subject yet. Try another shelf.';
        grid.innerHTML = `<p class="vl-empty">${label}</p>`;
        return;
      }
      grid.innerHTML = posts.map((post) => `
        <article class="vl-entry" data-subject="${post.category}">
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
      renderFeatured(filteredPosts);
      renderIndex(filteredPosts.slice(3), category, filteredPosts.length);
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
