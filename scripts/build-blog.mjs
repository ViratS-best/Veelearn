import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = path.join(ROOT, 'veelearn-frontend');
const BLOG_DIR = path.join(FRONTEND, 'blog');
const DOCS = path.join(ROOT, 'docs');
const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'how', 'why', 'when', 'your', 'you', 'are', 'can', 'does', 'from', 'that', 'this', 'into', 'its', 'his', 'her', 'our', 'out', 'not', 'but', 'all', 'any', 'get', 'use', 'using', 'about', 'best', 'guide', 'vs', 'versus', 'free']);

const ROLE_SIGNUPS = ['/student-signup.html', '/teacher-signup.html', '/parent-signup.html', '/school-admin-signup.html'];

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? null : process.argv[index + 1] || null;
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function parseAttrs(tag) {
  const attrs = {};
  for (const match of tag.matchAll(/([a-zA-Z0-9:_-]+)\s*=\s*"([^"]*)"/g)) attrs[match[1].toLowerCase()] = match[2];
  return attrs;
}

function wordsOf(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((word) => word.length > 2 && !STOP.has(word))
    .map((word) => word.replace(/(ing|ed|es|s)$/, ''))
    .filter(Boolean);
}

function tokensOf(text) {
  return new Set(wordsOf(text));
}

function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

function analyse(file) {
  const html = read(file);
  const title = ((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '').trim();
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((match) => parseAttrs(match[0]));
  const description = ((metas.find((meta) => (meta.name || '').toLowerCase() === 'description') || {}).content || '').trim();
  const canonicalTag = (html.match(/<link\b[^>]*rel="canonical"[^>]*>/i) || [])[0] || '';
  const canonical = canonicalTag ? (parseAttrs(canonicalTag).href || '').trim() : '';
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const scope = mainMatch ? mainMatch[1] : html;
  const headings = [...scope.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  const jsonLd = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
  const inlineScripts = [...html.matchAll(/<script\b(?![^>]*type="application\/ld\+json")(?![^>]*\bsrc=)[^>]*>/gi)];
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/gi)].map((match) => match[1]);
  const external = links.filter((href) => /^https?:\/\//i.test(href) && !/^https?:\/\/(www\.)?veelearn\.org(\/|$)/i.test(href));
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  let published = '';
  let modified = '';
  for (const block of jsonLd) {
    try {
      const data = JSON.parse(block);
      const found = data.datePublished || data.dateCreated;
      if (typeof found === 'string' && /^\d{4}-\d{2}-\d{2}/.test(found)) published = found.slice(0, 10);
      const changed = data.dateModified;
      if (typeof changed === 'string' && /^\d{4}-\d{2}-\d{2}/.test(changed)) modified = changed.slice(0, 10);
    } catch (_) {}
  }
  return {
    file,
    slug: path.basename(file, '.html'),
    html,
    title,
    description,
    canonical,
    h1Count: headings.length,
    h1Text: headings[0] ? headings[0][1].replace(/<[^>]+>/g, '').trim() : '',
    jsonLd,
    inlineScripts: inlineScripts.length,
    externalLinks: external,
    words: text.split(/\s+/).filter(Boolean).length,
    published,
    modified
  };
}

function categoryFor(post) {
  const text = `${post.title} ${post.slug} ${post.description}`.toLowerCase();
  if (/homeschool|curriculum|teacher|classroom|parent/.test(text)) return 'education';
  if (/physics|newton|kinetic|wave|light|electric|magnet|thermodynam|quantum|sound|energy|astronomy|astro|planet|star|galaxy|universe|cosmo/.test(text)) return 'physics';
  if (/chemistry|chem|periodic|mole|balanc|stoichiometr|organic|biochem|dna|photosynthesis|cell biol/.test(text)) return 'chemistry';
  if (/math|algebra|calculus|geometry|trigonometry|statistic|probability|equation|quadratic|pythagorean|linear|fraction|decimal/.test(text)) return 'math';
  return 'education';
}

function insertCard(post) {
  const file = path.join(FRONTEND, 'blog.html');
  let html = read(file);
  const marker = 'const blogPosts = [';
  const at = html.indexOf(marker);
  if (at === -1) throw new Error('blogPosts array not found in blog.html');
  if (html.includes(`url: "/blog/${post.slug}.html"`)) return false;
  const ids = [...html.matchAll(/\bid:\s*(\d+)/g)].map((match) => Number(match[1]));
  const nextId = (ids.length ? Math.max(...ids) : 0) + 1;
  const newline = html.includes('\r\n') ? '\r\n' : '\n';
  const after = at + marker.length;
  const leading = /^(\r?\n)/.exec(html.slice(after));
  const rest = html.slice(after + (leading ? leading[0].length : 0));
  const readTime = `${Math.max(5, Math.round(post.words / 220))} min read`;
  const date = post.published || new Date().toISOString().slice(0, 10);
  const entry = [
    '      {',
    `        id: ${nextId},`,
    `        title: ${JSON.stringify(post.title)},`,
    `        excerpt: ${JSON.stringify(post.description)},`,
    `        category: ${JSON.stringify(categoryFor(post))},`,
    `        date: ${JSON.stringify(date)},`,
    `        readTime: ${JSON.stringify(readTime)},`,
    '        image: "",',
    `        url: ${JSON.stringify(`/blog/${post.slug}.html`)}`,
    '      }'
  ].join(newline);
  html = `${html.slice(0, after)}${newline}${entry},${newline}${rest}`;
  fs.writeFileSync(file, html);
  return true;
}

function mirrorDocs() {
  fs.mkdirSync(path.join(DOCS, 'blog'), { recursive: true });
  for (const name of fs.readdirSync(BLOG_DIR)) {
    if (!name.endsWith('.html')) continue;
    fs.copyFileSync(path.join(BLOG_DIR, name), path.join(DOCS, 'blog', name));
  }
  fs.copyFileSync(path.join(FRONTEND, 'blog.html'), path.join(DOCS, 'blog.html'));
  fs.copyFileSync(path.join(FRONTEND, 'sitemap.xml'), path.join(DOCS, 'sitemap.xml'));
}

// Keep blog.html's Blog schema listing the posts that are actually on the page.
// The inventory lives in the files; this makes the structured data follow it.
function syncBlogSchema(posts) {
  const file = path.join(FRONTEND, 'blog.html');
  let html = read(file);
  const pattern = /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  const blocks = [...html.matchAll(pattern)];
  for (const block of blocks) {
    let data;
    try {
      data = JSON.parse(block[1]);
    } catch (_) {
      continue;
    }
    if (!data || data['@type'] !== 'Blog') continue;
    const ordered = [...posts].sort((a, b) => String(b.published || '').localeCompare(String(a.published || '')));
    data.blogPost = ordered.map((post) => ({
      '@type': 'BlogPosting',
      headline: (post.h1Text || post.title).replace(/\s*[—–|]\s*Veelearn.*$/i, '').trim(),
      description: post.description,
      url: post.canonical || `https://veelearn.org/blog/${post.slug}.html`,
      author: { '@type': 'Organization', name: 'Veelearn' },
      datePublished: post.published || undefined,
      dateModified: post.modified || post.published || undefined,
      articleSection: categoryFor(post)
    }));
    const replacement = `<script type="application/ld+json">\n${JSON.stringify(data, null, 2)}\n</script>`;
    const at = html.indexOf(block[0]);
    html = html.slice(0, at) + replacement + html.slice(at + block[0].length);
    fs.writeFileSync(file, html);
    return true;
  }
  return false;
}

function enhancePostHtml(post) {
  const file = post.file;
  const slug = path.basename(file, '.html');
  const category = categoryFor(post);
  let html = post.html;
  const before = html;
  if (!/blog-enhance\.css/i.test(html) && html.includes('</head>')) {
    html = html.replace('</head>', '  <link rel="stylesheet" href="../blog-enhance.css?v=1" />' + String.fromCharCode(10) + '</head>');
  }
  if (!/blog-enhance\.js/i.test(html) && html.includes('</body>')) {
    html = html.replace('</body>', '  <script src="../blog-enhance.js?v=1" defer></script>' + String.fromCharCode(10) + '</body>');
  }
  const bodyMatch = html.match(/<body class="blog-article"[^>]*>/);
  if (bodyMatch && !/data-subject=/.test(bodyMatch[0])) {
    const read = bodyMatch[0].match(/data-readtime="([^"]+)"/);
    const date = post.published || '';
    const readTime = read ? read[1] : `${Math.max(5, Math.round(post.words / 220))} min read`;
    const attrs = ` data-subject="${category}" data-slug="${slug}" data-cover="cover-${category}" data-art="${{ math: 'fig-patterns', physics: 'fig-force', chemistry: 'fig-molecule', education: 'fig-study' }[category] || 'fig-patterns'}"${date ? ` data-date="${date}"` : ''} data-readtime="${readTime}"`;
    html = html.replace(bodyMatch[0], bodyMatch[0].replace(/>$/, attrs + '>'));
  }
  if (html !== before) {
    fs.writeFileSync(file, html);
    post.html = html;
  }
}

function main() {
  const errors = [];
  const warnings = [];
  const files = fs.readdirSync(BLOG_DIR).filter((name) => name.endsWith('.html')).map((name) => path.join(BLOG_DIR, name));
  const posts = files.map(analyse);
  const targetArg = argValue('--post');
  let target = null;
  if (targetArg) {
    const direct = path.resolve(ROOT, targetArg);
    const candidate = fs.existsSync(direct) ? direct : path.join(BLOG_DIR, path.basename(targetArg));
    if (!fs.existsSync(candidate)) {
      console.error(`ERROR: --post file not found: ${targetArg}`);
      process.exit(1);
    }
    target = posts.find((post) => path.resolve(post.file) === path.resolve(candidate)) || null;
    if (!target) {
      target = analyse(candidate);
      posts.push(target);
    }
  }

  for (const post of posts) enhancePostHtml(post);

  for (const post of posts) {
    const label = path.basename(post.file);
    if (!post.title) errors.push(`${label}: missing <title>`);
    if (!post.description) errors.push(`${label}: missing meta description`);
    if (!post.canonical) errors.push(`${label}: missing canonical link`);
    if (post.h1Count !== 1) errors.push(`${label}: expected exactly one <h1>, found ${post.h1Count}`);
    if (!post.jsonLd.length) errors.push(`${label}: no JSON-LD block`);
    post.jsonLd.forEach((block, index) => {
      try {
        JSON.parse(block);
      } catch (error) {
        errors.push(`${label}: JSON-LD block ${index + 1} is not valid JSON (${error.message})`);
      }
    });
    if (post.inlineScripts > 0) errors.push(`${label}: contains ${post.inlineScripts} inline script tag(s)`);
    // Post CTAs may point at any of the four real, form-bearing role signup routes.
    // Any other signup-looking target is still rejected, so a dead path cannot ship.
    for (const match of post.html.matchAll(/href="([^"]*signup[^"]*)"/gi)) {
      const href = match[1].split('?')[0].split('#')[0];
      const normalised = href.startsWith('/') ? href : '/' + path.posix.normalize(path.posix.join('blog', href));
      if (!ROLE_SIGNUPS.includes(normalised)) errors.push(`${label}: unknown signup route ${match[1]}`);
    }
    for (const route of ROLE_SIGNUPS) {
      if (!fs.existsSync(path.join(FRONTEND, route.slice(1)))) errors.push(`${label}: signup route is missing on disk: ${route}`);
    }
    if (post.title.length > 65) warnings.push(`${label}: title is ${post.title.length} chars (target 65 or fewer)`);
    if (post.description.length < 120 || post.description.length > 160) {
      warnings.push(`${label}: description is ${post.description.length} chars (target 120-160)`);
    }
    if (post.externalLinks.length) warnings.push(`${label}: ${post.externalLinks.length} external link(s)`);
  }

  if (target) {
    const label = path.basename(target.file);
    if (target.title.length > 65) errors.push(`${label}: new post title is ${target.title.length} chars (max 65)`);
    if (target.description.length < 120 || target.description.length > 160) {
      errors.push(`${label}: new post description is ${target.description.length} chars (required 120-160)`);
    }
    if (target.words < 900) errors.push(`${label}: new post has ${target.words} words (minimum 900)`);
    if (!/compare\.css/i.test(target.html)) errors.push(`${label}: new post does not load compare.css`);
    if (target.externalLinks.length) errors.push(`${label}: new post links to ${target.externalLinks.length} external URL(s)`);
    const targetTokens = tokensOf(`${target.title} ${target.h1Text}`);
    for (const other of posts) {
      if (other === target) continue;
      const score = overlap(targetTokens, tokensOf(`${other.title} ${other.h1Text}`));
      if (score >= 0.8) errors.push(`${label}: title overlaps "${other.slug}" by ${Math.round(score * 100)}%`);
    }
  }

  if (errors.length) {
    for (const message of errors) console.error(`ERROR: ${message}`);
    for (const message of warnings) console.warn(`WARN: ${message}`);
    console.error(`build:site failed with ${errors.length} error(s)`);
    process.exit(1);
  }

  // Give a card to any post on disk that the hub does not list, so a hand-added
  // file cannot end up in the sitemap and the schema but missing from the page.
  let inserted = false;
  for (const post of posts) {
    if (insertCard(post)) inserted = true;
  }
  syncBlogSchema(posts);
  const sitemap = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'build-sitemap.js')], { cwd: ROOT, stdio: 'inherit' });
  if (sitemap.status !== 0) {
    console.error('ERROR: sitemap generation failed');
    process.exit(1);
  }
  mirrorDocs();

  if (warnings.length) console.warn(`WARN: ${warnings.length} legacy post warning(s) (title/description length or external links), not blocking`);
  console.log(`build:site ok — ${posts.length} posts validated${target ? `, card ${inserted ? 'added' : 'already present'} for ${target.slug}` : ''}`);
  console.log('mirrored blog posts, blog.html and sitemap.xml into docs/');
}

main();
