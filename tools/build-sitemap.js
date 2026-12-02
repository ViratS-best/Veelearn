// Regenerate veelearn-frontend/sitemap.xml from the pages that actually exist.
// Public pages are listed explicitly; blog posts and guides are discovered.
// App/tool pages (session, outline, studios, dashboards) are deliberately excluded.
// Usage: node tools/build-sitemap.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'veelearn-frontend');
const BASE = 'https://veelearn.org';
// A per-page lastmod: prefer the page's own JSON-LD date, fall back to the file's mtime.
// Stamping every URL with today's date destroys the freshness signal a sitemap carries.
function lastmodFor(file) {
  try {
    const html = fs.readFileSync(file, 'utf8');
    const hit = html.match(/"dateModified"\s*:\s*"(\d{4}-\d{2}-\d{2})/) || html.match(/"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})/);
    if (hit) return hit[1];
  } catch (_) {
    // unreadable file: fall through to mtime
  }
  return fs.statSync(file).mtime.toISOString().slice(0, 10);
}

const pages = [
  { url: '/', priority: '1.0', changefreq: 'daily' },
  { url: '/math.html', priority: '0.9', changefreq: 'weekly' },
  { url: '/physics.html', priority: '0.9', changefreq: 'weekly' },
  { url: '/chemistry.html', priority: '0.9', changefreq: 'weekly' },
  { url: '/simulators.html', priority: '0.8', changefreq: 'weekly' },
  { url: '/simulator-marketplace.html', priority: '0.8', changefreq: 'weekly' },
  { url: '/blog.html', priority: '0.9', changefreq: 'weekly' },
  { url: '/compare.html', priority: '0.8', changefreq: 'monthly' },
  { url: '/compare-khan-academy.html', priority: '0.7', changefreq: 'monthly' },
  { url: '/compare-brilliant.html', priority: '0.7', changefreq: 'monthly' },
  { url: '/compare-aristotle.html', priority: '0.7', changefreq: 'monthly' },
  { url: '/for-students.html', priority: '0.8', changefreq: 'monthly' },
  { url: '/for-teachers.html', priority: '0.8', changefreq: 'monthly' },
  { url: '/faq.html', priority: '0.7', changefreq: 'monthly' },
  { url: '/faq-math.html', priority: '0.7', changefreq: 'monthly' },
  { url: '/faq-physics.html', priority: '0.7', changefreq: 'monthly' },
  { url: '/faq-chemistry.html', priority: '0.7', changefreq: 'monthly' },
  { url: '/protractor-simulator.html', priority: '0.6', changefreq: 'monthly' },
  { url: '/student-signup.html', priority: '0.6', changefreq: 'monthly' },
  { url: '/teacher-signup.html', priority: '0.6', changefreq: 'monthly' },
  { url: '/parent-signup.html', priority: '0.6', changefreq: 'monthly' },
  { url: '/school-admin-signup.html', priority: '0.6', changefreq: 'monthly' },
];

function collect(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.html')) out.push(p);
    }
  };
  walk(path.join(ROOT, dir));
  return out
    .map((f) => '/' + path.relative(ROOT, f).split(path.sep).join('/'))
    .sort();
}

pages.push(...collect('blog').map((url) => ({ url, priority: '0.6', changefreq: 'monthly' })));
pages.push(...collect('guides').map((url) => ({ url, priority: '0.6', changefreq: 'monthly' })));

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const seen = new Set();
const entries = [];
for (const page of pages) {
  if (seen.has(page.url)) continue;
  seen.add(page.url);
  const file = page.url === '/' ? 'index.html' : page.url.slice(1);
  if (!fs.existsSync(path.join(ROOT, file))) {
    console.warn(`skip (missing): ${page.url}`);
    continue;
  }
  entries.push({ ...page, lastmod: lastmodFor(path.join(ROOT, file)) });
}

let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
xml += '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n';
for (const page of entries) {
  xml += '  <url>\n';
  xml += `    <loc>${esc(BASE + page.url)}</loc>\n`;
  xml += `    <lastmod>${page.lastmod}</lastmod>\n`;
  xml += `    <changefreq>${page.changefreq}</changefreq>\n`;
  xml += `    <priority>${page.priority}</priority>\n`;
  xml += '  </url>\n';
}
xml += '</urlset>\n';

fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), xml);
const stamps = new Set(entries.map((page) => page.lastmod));
console.log(`wrote ${entries.length} urls to sitemap.xml (${stamps.size} distinct lastmod dates)`);
