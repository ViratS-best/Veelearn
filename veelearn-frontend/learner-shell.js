/**
 * Khan-style learner shell navigation and layout.
 * Activated for all logged-in roles except superadmin.
 */
(function () {
  const ASSET = 'assets/learner';

  const NAV_ICONS = {
    dashboard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-9.5z"/></svg>`,
    achievements: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4a3 3 0 0 0 3 3M17 6h3a3 3 0 0 1-3 3"/></svg>`,
    enrolled: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
    create: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14"/></svg>`,
    studio: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3"/></svg>`,
    sessions: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M10 8.5l6 3.5-6 3.5v-7z"/></svg>`,
    pets: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="7" cy="8" r="2.2"/><circle cx="17" cy="8" r="2.2"/><circle cx="5" cy="14" r="2"/><circle cx="19" cy="14" r="2"/><path d="M12 11c-3.2 0-6 2.4-6 5.2 0 1.6 1.3 2.3 2.6 2.3 1.2 0 2.2-.6 3.4-.6s2.2.6 3.4.6c1.3 0 2.6-.7 2.6-2.3 0-2.8-2.8-5.2-6-5.2z"/></svg>`,
    store: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 9h12l-1 11H7L6 9z"/><path d="M9 9V7a3 3 0 0 1 6 0v2"/></svg>`,
    volunteer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
    settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`,
    help: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8V14"/><circle cx="12" cy="17" r="0.8" fill="currentColor"/></svg>`,
    feedback: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 10v8l4-3h8a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v4z"/></svg>`
  };

  // One place that owns the mobile drawer, so the hamburger's aria state and
  // the drawer can never disagree about whether it is open.
  function setSidebarOpen(open) {
    document.body.classList.toggle('ls-sidebar-open', !!open);
    const toggle = document.getElementById('ls-mobile-toggle');
    if (toggle) {
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    }
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ensureShellDom() {
    if (document.getElementById('learner-shell')) return;

    const shell = document.createElement('div');
    shell.id = 'learner-shell';
    shell.setAttribute('data-learner-theme', 'warm');
    shell.innerHTML = `
      <button type="button" class="ls-mobile-toggle" id="ls-mobile-toggle" aria-label="Open menu" aria-controls="learner-sidebar" aria-expanded="false">☰</button>
      <aside id="learner-sidebar" aria-label="Veelearn navigation">
        <div class="ls-brand">
          <h1 class="ls-brand-name">Veelearn</h1>
          <button type="button" class="ls-sidebar-close" id="ls-sidebar-close" aria-label="Close">×</button>
        </div>
        <div class="ls-gems-pill" title="Your gems">
          <img src="${ASSET}/gem.svg" alt="" />
          <span id="ls-gems-count">0</span>
        </div>
        <div class="ls-xp-block" title="Experience">
          <div class="ls-xp-meta"><span id="ls-xp-level">Lv 1</span><span id="ls-xp-count">0 XP</span></div>
          <div class="ls-xp-track"><div class="ls-xp-fill" id="ls-xp-fill"></div></div>
        </div>
        <nav class="ls-nav" id="ls-nav-top">
          <button type="button" class="ls-nav-btn active" data-ls-nav="dashboard"><span class="ls-nav-icon">${NAV_ICONS.dashboard}</span>Dashboard</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="sessions"><span class="ls-nav-icon">${NAV_ICONS.sessions}</span>Sessions</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="pets"><span class="ls-nav-icon">${NAV_ICONS.pets}</span>Pets</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="achievements"><span class="ls-nav-icon">${NAV_ICONS.achievements}</span>Achievements</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="enrolled"><span class="ls-nav-icon">${NAV_ICONS.enrolled}</span>Enrolled Courses</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="store"><span class="ls-nav-icon">${NAV_ICONS.store}</span>Gem Store</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="volunteer"><span class="ls-nav-icon">${NAV_ICONS.volunteer}</span>Volunteer Hrs</button>
        </nav>
        <div class="ls-nav-bottom">
          <button type="button" class="ls-nav-btn" data-ls-nav="settings"><span class="ls-nav-icon">${NAV_ICONS.settings}</span>Settings</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="help"><span class="ls-nav-icon">${NAV_ICONS.help}</span>Help</button>
          <button type="button" class="ls-nav-btn" data-ls-nav="feedback"><span class="ls-nav-icon">${NAV_ICONS.feedback}</span>Leave feedback</button>
          <div class="ls-profile" tabindex="0" id="ls-profile">
            <div class="ls-avatar-stack" id="ls-sidebar-avatar"></div>
            <div class="ls-profile-name" id="ls-profile-name">Learner</div>
            <div class="ls-profile-menu">
              <button type="button" id="ls-profile-settings">Settings</button>
              <button type="button" id="ls-profile-logout">Logout</button>
            </div>
          </div>
        </div>
      </aside>
      <main id="learner-main">
        <div class="ls-main-toolbar">
          <button type="button" class="ls-btn-primary" id="ls-notes-open-btn">Make a course based on your notes/HW with ai!</button>
        </div>
        <section class="ls-pane active" id="ls-pane-dashboard" data-pane="dashboard">
          <div class="ls-home-hero">
            <h2>How can I help you study today?</h2>
            <img src="${ASSET}/mascot.svg" alt="Veelearn study buddy" />
          </div>
          <div class="ls-session-cta">
            <div class="ls-session-cta-text">
              <strong>Ready for a short session?</strong>
              <span>A few skills, one question at a time — about 10 minutes.</span>
            </div>
            <label class="ls-minutes-wrap">
              <span>How long?</span>
              <select id="ls-start-minutes" class="ls-minutes" aria-label="Session length">${minutesOptions(preferredMinutes())}</select>
            </label>
            <a class="ls-session-start" id="ls-start-session" href="${startHref()}"><span id="ls-start-label">Start a ${preferredMinutes()}-minute session</span></a>
          </div>
          <div class="ls-outline-cta">
            <div class="ls-outline-cta-text">
              <strong>Build a course as an outline</strong>
              <span>One page per topic, a circle per skill, questions and teaching notes — the AI teaches them in the order you made them.</span>
            </div>
            <a class="ls-outline-start" id="ls-new-outline" href="outline.html">+ New outline</a>
          </div>
          <div class="ls-ai-box">
            <div id="ls-ai-messages"></div>
            <div class="ls-ai-composer">
              <textarea id="ls-ai-input" maxlength="8000" placeholder="Ask me a question, or tell me what you want to learn…" rows="2"></textarea>
              <button type="button" id="ls-ai-send">Send</button>
            </div>
          </div>
          <p class="ls-ai-hint">I can help with questions and recommend single or master courses that fit you best.</p>
          <div id="ls-ai-recs"></div>
          <div id="ls-created-courses" class="ls-created-section" hidden></div>
        </section>

        <section class="ls-pane" id="ls-pane-achievements" data-pane="achievements"></section>
        <section class="ls-pane" id="ls-pane-enrolled" data-pane="enrolled"></section>
        <section class="ls-pane" id="ls-pane-sessions" data-pane="sessions"></section>
        <section class="ls-pane" id="ls-pane-store" data-pane="store"></section>
        <section class="ls-pane" id="ls-pane-volunteer" data-pane="volunteer"></section>
        <section class="ls-pane" id="ls-pane-settings" data-pane="settings"></section>
        <section class="ls-pane" id="ls-pane-help" data-pane="help">
          <h2 class="ls-section-title">Help</h2>
          <p class="ls-section-sub">Quick tips for getting around Veelearn.</p>
          <div class="ls-help-card">
            <p><strong>Make a course based on your notes/HW with ai!</strong> — Top-right button. Attach notes or homework and generate a private master course.</p>
            <p><strong>Dashboard</strong> — Ask the study coach anything, or describe what you want to learn for course ideas.</p>
            <p><strong>Sessions</strong> — A short graded practice session. A few skills, one question at a time, and a mastery dot every time you close a gap.</p>
            <p><strong>Achievements</strong> — Visit daily to grow your streak and earn gems.</p>
            <p><strong>Gem Store</strong> — Spend gems on avatar looks and dashboard themes.</p>
            <p><strong>Volunteer Hrs</strong> — See hours earned creating courses and download certificates.</p>
            <p><strong>Build a course as an outline</strong> — Dashboard card. One page per topic, a circle per skill, questions and teaching notes; the AI follows them in order.</p>
            <p><strong>Simulators</strong> — Open your simulators from a course block or the existing studio pages.</p>
          </div>
        </section>
      </main>
    `;
    document.body.prepend(shell);

    // The hamburger is a toggle: tapping it again puts the drawer away, which is
    // also how the drawer closes when its own × is under a thumb.
    document.getElementById('ls-mobile-toggle')?.addEventListener('click', () => {
      setSidebarOpen(!document.body.classList.contains('ls-sidebar-open'));
    });
    document.getElementById('ls-sidebar-close')?.addEventListener('click', () => {
      setSidebarOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('ls-sidebar-open')) {
        setSidebarOpen(false);
      }
    });

    shell.querySelectorAll('[data-ls-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nav = btn.getAttribute('data-ls-nav');
        window.LearnerShell.navigate(nav);
        setSidebarOpen(false);
      });
    });

    setupNavFlyouts(shell);

    document.getElementById('ls-profile-logout')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof window.logout === 'function') window.logout();
    });
    document.getElementById('ls-profile-settings')?.addEventListener('click', (e) => {
      e.stopPropagation();
      window.LearnerShell.navigate('settings');
    });

    document.getElementById('ls-ai-send')?.addEventListener('click', () => {
      window.LearnerGamification?.sendDashboardAi?.();
    });
    document.getElementById('ls-ai-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        window.LearnerGamification?.sendDashboardAi?.();
      }
    });
    document.getElementById('ls-notes-open-btn')?.addEventListener('click', () => {
      window.NotesMasterCourse?.open?.();
    });
  }

  function setActiveNav(name) {
    document.querySelectorAll('#learner-shell [data-ls-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-ls-nav') === name);
    });
  }

  function showPane(name) {
    bindMinutes(document.getElementById('ls-start-minutes'));
    document.querySelectorAll('#learner-shell .ls-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.getAttribute('data-pane') === name);
    });
  }

  function hideLegacyDashboardSections() {
    const dash = document.getElementById('dashboard-section');
    if (dash) dash.style.display = 'none';
    const fabRoot = document.getElementById('study-coach-root');
    if (fabRoot) fabRoot.style.display = 'none';
  }

  function showLearnerShell() {
    ensureShellDom();
    document.body.classList.add('learner-shell-active');
    hideLegacyDashboardSections();

    ['landing-page', 'auth-section', 'course-editor-section', 'course-viewer-section', 'unit-management-section'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    const shell = document.getElementById('learner-shell');
    if (shell) shell.style.display = 'flex';

    window.LearnerGamification?.onShellShown?.();
    navigate('dashboard');
    // First login only: the welcome gift, then the one-time dashboard tour.
    window.LearnerOnboarding?.maybeStart?.();
  }

  function hideLearnerShell() {
    setSidebarOpen(false);
    document.body.classList.remove('learner-shell-active');
    document.body.style.background = '';
    const shell = document.getElementById('learner-shell');
    if (shell) shell.style.display = 'none';
  }

  function apiBase() {
    return typeof window.API_BASE_URL === 'string' ? window.API_BASE_URL : '';
  }

  function authHeaders() {
    const token = localStorage.getItem('token') || (typeof window.authToken === 'string' ? window.authToken : '');
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async function fetchJson(path) {
    const res = await fetch(`${apiBase()}${path}`, {
      headers: authHeaders(),
      credentials: 'include'
    });
    return res.json().catch(() => ({}));
  }

  // --------------------------------------------------------------- sessions
  function sessionApiBase() {
    const configured = typeof window.API_BASE_URL === 'string' ? window.API_BASE_URL : '';
    if (configured) return configured;
    const host = window.location.hostname;
    if (host.includes('veelearn.org')) return 'https://api.veelearn.org';
    if (host.includes('github.io')) return 'https://veelearn.onrender.com';
    if (host === 'localhost' || host === '127.0.0.1') return 'http://localhost:3000';
    return window.location.origin;
  }

  const escPane = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // A session length the learner actually chose, remembered across visits.
  const MINUTE_CHOICES = [5, 10, 15, 20, 30, 45, 60];
  function preferredMinutes() {
    const n = parseInt(localStorage.getItem('learnerSessionMinutes') || '', 10);
    return MINUTE_CHOICES.includes(n) ? n : 15;
  }
  function minutesOptions(selected) {
    return MINUTE_CHOICES.map(
      (m) => `<option value="${m}"${m === selected ? ' selected' : ''}>${m} min</option>`
    ).join('');
  }
  function startHref(mins) {
    return `session.html?minutes=${mins || preferredMinutes()}`;
  }
  function bindMinutes(select, onPick) {
    if (!select) return;
    if (select.dataset.minutesBound === '1') return;
    select.dataset.minutesBound = '1';
    select.value = String(preferredMinutes());
    select.addEventListener('change', () => {
      const n = parseInt(select.value, 10) || 15;
      localStorage.setItem('learnerSessionMinutes', String(n));
      document.querySelectorAll('#ls-start-session, .ls-session-new').forEach((a) => {
        a.setAttribute('href', startHref(n));
      });
      const label = document.getElementById('ls-start-label');
      if (label) label.textContent = `Start a ${n}-minute session`;
      if (onPick) onPick(n);
    });
  }

  let sessionCache = [];
  let sessionTab = 'all';

  function sessionCard(row) {
    const live = row.status === 'active';
    // A session ended with the plan still open can be picked up in place. It used
    // to show only "Practice this course", which started again from Unit 1.
    const open = Math.max(0, Number(row.openItems) || 0);
    const resumable = live || open > 0;
    const stars = row.rating ? ' · ' + '★'.repeat(Number(row.rating)) : '';
    const when = (row.startedAt || '').toString().slice(0, 16);
    const body = row.summary || row.nextStep || (live ? 'Paused mid-session — pick it up.' : open > 0 ? `${open} step${open === 1 ? '' : 's'} left — pick up where you stopped.` : 'No summary saved.');
    const actions = [
      resumable ? `<a class="ls-btn-primary" href="session.html?session=${row.id}">${live ? 'Resume' : 'Continue'}</a>` : '',
      row.courseId
        ? `<a class="ls-btn-soft" href="session.html?course=${row.courseId}&minutes=15">Practice this course</a>`
        : '',
      !live ? `<a class="ls-btn-soft" href="session.html?minutes=10">Start fresh</a>` : ''
    ]
      .filter(Boolean)
      .join('');
    const pill = live ? 'In progress' : open > 0 ? 'Paused' : 'Finished';
    return `
      <article class="ls-session-card${live ? ' is-live' : ''}">
        <div class="ls-session-top">
          <strong>${escPane(row.goal || (live ? 'Session in progress' : 'Practice session'))}</strong>
          <span class="ls-session-pill${live ? ' is-live' : open > 0 && !live ? ' is-paused' : ''}">${pill}</span>
        </div>
        <p class="ls-session-meta">${row.elapsedMinutes || row.minutes || 0} min · ${escPane(row.mode || 'focus')}${stars}${when ? ' · ' + escPane(when) : ''}</p>
        <p class="ls-session-summary">${escPane(body)}</p>
        <div class="ls-session-actions">${actions}</div>
      </article>`;
  }

  function paintSessionList() {
    const list = document.getElementById('ls-session-list');
    if (!list) return;
    const term = (document.getElementById('ls-sx-search')?.value || '').trim().toLowerCase();
    const rows = sessionCache.filter((row) => {
      if (sessionTab === 'active' && row.status !== 'active') return false;
      if (sessionTab === 'completed' && row.status === 'active') return false;
      if (!term) return true;
      return `${row.goal || ''} ${row.summary || ''} ${row.mode || ''}`.toLowerCase().includes(term);
    });
    list.innerHTML = rows.length
      ? rows.map(sessionCard).join('')
      : '<p class="ls-session-empty">No sessions here yet. Start one and it will show up.</p>';
  }

  async function renderSessionsPane() {
    const pane = document.getElementById('ls-pane-sessions');
    if (!pane) return;
    pane.innerHTML = `
      <div class="ls-sessions-head">
        <h2 class="ls-section-title">Your sessions</h2>
        <p class="ls-section-sub">Every focused session you have started. Resume one exactly where you stopped.</p>
      </div>
      <div class="ls-session-tools">
        <input type="search" id="ls-sx-search" class="ls-session-search" placeholder="Search by goal or summary" aria-label="Search sessions" />
        <div class="ls-session-tabs" role="tablist">
          <button type="button" class="ls-session-tab is-on" data-sx-tab="all">All</button>
          <button type="button" class="ls-session-tab" data-sx-tab="active">In progress</button>
          <button type="button" class="ls-session-tab" data-sx-tab="completed">Finished</button>
        </div>
        <label class="ls-minutes-wrap">
          <span>How long?</span>
          <select id="ls-pane-minutes" class="ls-minutes" aria-label="Session length">${minutesOptions(preferredMinutes())}</select>
        </label>
        <a class="ls-btn-primary ls-session-new" href="${startHref()}">Start a ${preferredMinutes()}-minute session</a>
      </div>
      <div id="ls-session-list" class="ls-session-list"><p class="ls-session-empty">Loading your sessions…</p></div>`;

    pane.querySelectorAll('[data-sx-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sessionTab = btn.getAttribute('data-sx-tab');
        pane.querySelectorAll('[data-sx-tab]').forEach((b) => b.classList.toggle('is-on', b === btn));
        paintSessionList();
      });
    });
    document.getElementById('ls-sx-search')?.addEventListener('input', paintSessionList);
    bindMinutes(document.getElementById('ls-pane-minutes'), () => {
      const newLink = document.querySelector('.ls-session-new');
      if (newLink) newLink.textContent = `Start a ${preferredMinutes()}-minute session`;
    });

    try {
      const res = await fetch(`${sessionApiBase()}/api/session/history?limit=50`, {
        headers: authHeaders(),
        credentials: 'include'
      });
      const payload = await res.json().catch(() => ({}));
      sessionCache = (payload.data && payload.data.sessions) || [];
    } catch (_) {
      sessionCache = [];
    }
    paintSessionList();
  }

  function setupNavFlyouts(shell) {
    const createFlyout = shell.querySelector('[data-flyout="create"]');
    const studioFlyout = shell.querySelector('[data-flyout="studio"]');

    const bindHoverLoad = (el, loader) => {
      if (!el) return;
      let collapseTimer = null;
      let lastFetch = 0;
      let lastBumpSeen = 0;
      let busy = false;
      const open = () => {
        clearTimeout(collapseTimer);
        el.classList.add('is-open');
        const now = Date.now();
        let bump = 0;
        try {
          bump = Number(localStorage.getItem('veelearn-sims-updated') || 0);
        } catch (e) {
          bump = 0;
        }
        const forceRefresh = bump > lastBumpSeen;
        if (busy || (!forceRefresh && now - lastFetch < 4000)) return;
        if (forceRefresh) lastBumpSeen = bump;
        busy = true;
        lastFetch = now;
        Promise.resolve(loader()).finally(() => {
          busy = false;
        });
      };
      const scheduleClose = () => {
        clearTimeout(collapseTimer);
        collapseTimer = setTimeout(() => el.classList.remove('is-open'), 180);
      };
      el.addEventListener('mouseenter', open);
      el.addEventListener('mouseleave', scheduleClose);
      el.addEventListener('focusin', open);
      el.addEventListener('focusout', (e) => {
        if (!el.contains(e.relatedTarget)) scheduleClose();
      });
      // Touch / click toggle when hover isn't available
      el.querySelector('.ls-nav-btn')?.addEventListener('pointerdown', (e) => {
        if (window.matchMedia('(hover: hover)').matches) return;
        // First tap expands; second tap on the label navigates via click handler
        if (!el.classList.contains('is-open')) {
          e.preventDefault();
          e.stopPropagation();
          open();
        }
      }, true);
    };

    bindHoverLoad(createFlyout, loadCourseFlyout);
    bindHoverLoad(studioFlyout, loadSimFlyout);

    shell.querySelector('[data-flyout-new="course"]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.LearnerShell.navigate('create');
      setSidebarOpen(false);
    });
    shell.querySelector('[data-flyout-new="sim"]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.location.href = 'scratch-studio.html';
    });
  }

  function currentUserId() {
    if (window.currentUser?.id != null) return Number(window.currentUser.id);
    try {
      const token = localStorage.getItem('token') || (typeof window.authToken === 'string' ? window.authToken : '') || '';
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload.id != null) return Number(payload.id);
        if (payload.userId != null) return Number(payload.userId);
      }
    } catch (_) { /* ignore */ }
    const profile = window.LearnerGamification?.getProfile?.();
    return profile?.id != null ? Number(profile.id) : null;
  }

  function courseOwnerId(course) {
    if (!course) return null;
    if (course.creator_id != null) return Number(course.creator_id);
    if (course.user_id != null) return Number(course.user_id);
    return null;
  }

  async function resolveUserId() {
    let uid = currentUserId();
    if (uid != null && Number.isFinite(uid)) return uid;
    try {
      const profile = await fetchJson('/api/users/profile');
      if (profile.success && profile.data?.id != null) {
        try {
          window.currentUser = profile.data;
        } catch (_) { /* ignore */ }
        return Number(profile.data.id);
      }
    } catch (_) { /* ignore */ }
    try {
      const me = await fetchJson('/api/users/me');
      if (me.success && me.data?.id != null) {
        try {
          window.currentUser = Object.assign({}, window.currentUser || {}, me.data);
        } catch (_) { /* ignore */ }
        return Number(me.data.id);
      }
    } catch (_) { /* ignore */ }
    return null;
  }

  async function fetchMyCreatedCourses() {
    let courses = [];
    const mine = await fetchJson('/api/my-courses');
    if (mine.success && Array.isArray(mine.data)) {
      courses = mine.data;
    }

    const uid = await resolveUserId();
    if (!courses.length && uid != null) {
      const owned = await fetchJson(`/api/users/${uid}/courses`);
      if (owned.success && Array.isArray(owned.data)) {
        courses = owned.data;
      }
    }

    if (!courses.length) {
      const data = await fetchJson('/api/courses');
      const all = data.success ? data.data || [] : [];
      if (uid != null) {
        courses = all.filter((c) => courseOwnerId(c) === uid);
      }
    }

    try {
      const cached = Array.isArray(window.myCourses) ? window.myCourses : [];
      if (cached.length) {
        const byId = new Map(courses.map((c) => [Number(c.id), c]));
        cached.forEach((c) => {
          if (c && c.id != null && !byId.has(Number(c.id))) byId.set(Number(c.id), c);
        });
        courses = Array.from(byId.values());
      }
    } catch (_) { /* ignore */ }

    courses = [...courses].sort(
      (a, b) =>
        new Date(b.created_at || b.creation_time || 0) -
        new Date(a.created_at || a.creation_time || 0)
    );
    return courses;
  }

  function previewOwnedCourse(id, course) {
    if (course && typeof window.__veelearnPushCourse === 'function') {
      window.__veelearnPushCourse(course);
    }
    hideLearnerShell();
    if (typeof window.previewCourse === 'function') window.previewCourse(id);
    else if (typeof window.viewCourse === 'function') window.viewCourse(id);
  }

  async function renderCreatedCourses() {
    const wrap = document.getElementById('ls-created-courses');
    if (!wrap) return;
    try {
      const courses = await fetchMyCreatedCourses();
      if (!courses.length) {
        wrap.hidden = true;
        wrap.innerHTML = '';
        return;
      }
      wrap.hidden = false;
      wrap.innerHTML = `
        <h3 class="ls-section-title">Your outlines</h3>
        <p class="ls-section-sub">Press play to preview, or open the outline to edit its map.</p>
        <ul class="ls-created-grid">
          ${courses
            .map((c) => {
              const status = esc(c.status || '');
              return `<li class="ls-created-card" data-my-course="1" data-course-id="${c.id}">
                <div class="ls-created-thumb">
                  <span aria-hidden="true">🎓</span>
                  <button type="button" class="ls-created-play" data-preview-course="${c.id}" aria-label="Preview ${esc(c.title || 'course')}">▶</button>
                </div>
                <div class="ls-created-body">
                  <strong>${esc(c.title || 'Untitled')}</strong>
                  ${status ? `<span class="ls-flyout-meta">${status}</span>` : ''}
                  <a class="ls-created-edit" href="outline.html?id=${c.id}">Edit outline</a>
                </div>
              </li>`;
            })
            .join('')}
        </ul>`;
      wrap.querySelectorAll('[data-preview-course]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const id = parseInt(btn.getAttribute('data-preview-course'), 10);
          const course = courses.find((c) => Number(c.id) === id);
          previewOwnedCourse(id, course);
        });
      });
    } catch (err) {
      console.warn('renderCreatedCourses failed', err);
      wrap.hidden = true;
    }
  }

  async function loadCourseFlyout() {
    const list = document.getElementById('ls-flyout-courses');
    if (!list) return;
    list.innerHTML = '<div class="ls-flyout-empty">Loading…</div>';
    try {
      const courses = await fetchMyCreatedCourses();

      if (!courses.length) {
        list.innerHTML = '<div class="ls-flyout-empty">No courses yet — create one!</div>';
        return;
      }

      list.innerHTML = courses
        .map((c) => {
          const status = c.status ? `<span class="ls-flyout-meta">${esc(c.status)}</span>` : '';
          return `<div class="ls-flyout-item" data-my-course="1">
            <button type="button" class="ls-flyout-edit" data-edit-course="${c.id}">
              <span class="ls-flyout-title">${esc(c.title || 'Untitled')}</span>${status}
            </button>
            <button type="button" class="ls-flyout-play" data-preview-course="${c.id}" aria-label="Preview ${esc(c.title || 'course')}">▶</button>
          </div>`;
        })
        .join('');

      list.querySelectorAll('[data-edit-course]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const id = parseInt(btn.getAttribute('data-edit-course'), 10);
          const course = courses.find((c) => Number(c.id) === id);
          if (course && typeof window.__veelearnPushCourse === 'function') {
            window.__veelearnPushCourse(course);
          }
          setSidebarOpen(false);
          if (typeof window.editCourse === 'function') {
            window.LearnerShell.hideLearnerShell();
            await window.editCourse(id);
          }
        });
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          const id = parseInt(btn.getAttribute('data-edit-course'), 10);
          if (!id) return;
          const flyout = btn.closest('[data-flyout="create"]');
          if (flyout) flyout.classList.add('is-open');
          if (typeof window.showCourseContextMenu === 'function') {
            window.showCourseContextMenu(e.clientX, e.clientY, id);
          } else if (typeof window.deleteCourse === 'function') {
            window.deleteCourse(id);
          }
        });
      });
      list.querySelectorAll('[data-preview-course]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const id = parseInt(btn.getAttribute('data-preview-course'), 10);
          const course = courses.find((c) => Number(c.id) === id);
          previewOwnedCourse(id, course);
        });
      });
    } catch (err) {
      console.warn('loadCourseFlyout failed', err);
      list.innerHTML = '<div class="ls-flyout-empty">Could not load courses.</div>';
    }
  }

  async function loadSimFlyout() {
    const list = document.getElementById('ls-flyout-sims');
    if (!list) return;
    list.innerHTML = '<div class="ls-flyout-empty">Loading…</div>';
    try {
      const data = await fetchJson('/api/my-simulators');
      const sims = data.success ? data.data || [] : [];
      if (!sims.length) {
        list.innerHTML = '<div class="ls-flyout-empty">No simulators yet — create one!</div>';
        return;
      }
      list.innerHTML = sims
        .map((s) => {
          const vis = s.is_public ? 'public' : 'draft';
          return `<button type="button" class="ls-flyout-item" data-edit-sim="${s.id}">
            <span class="ls-flyout-title">${esc(s.title || 'Untitled')}</span>
            <span class="ls-flyout-meta">${esc(vis)}</span>
          </button>`;
        })
        .join('');
      list.querySelectorAll('[data-edit-sim]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const id = btn.getAttribute('data-edit-sim');
          window.location.href = `scratch-studio.html?simId=${encodeURIComponent(id)}`;
        });
      });
    } catch (err) {
      list.innerHTML = '<div class="ls-flyout-empty">Could not load simulators.</div>';
    }
  }

  function navigate(name) {
    ensureShellDom();

    if (name === 'sessions') {
      showPane('sessions');
      setActiveNav('sessions');
      renderSessionsPane();
      return;
    }
    if (name === 'pets') {
      window.location.href = 'pets.html';
      return;
    }

    if (name === 'create') {
      // Outline creation lives in the dashboard now; keep the name working for old links.
      window.location.href = 'outline.html';
      return;
    }
    if (name === 'studio') {
      window.location.href = 'scratch-studio.html';
      return;
    }
    if (name === 'feedback') {
      window.LearnerGamification?.openFeedbackModal?.();
      return;
    }

    const paneName = ['dashboard', 'achievements', 'enrolled', 'store', 'volunteer', 'settings', 'help'].includes(name)
      ? name
      : 'dashboard';
    setActiveNav(paneName === 'help' ? 'help' : paneName === 'settings' ? 'settings' : paneName);
    showPane(paneName);

    if (paneName === 'dashboard') {
      window.LearnerGamification?.loadDashboardAi?.();
      renderCreatedCourses();
    }
    if (paneName === 'achievements') window.LearnerGamification?.renderAchievements?.();
    if (paneName === 'enrolled') window.LearnerGamification?.renderEnrolled?.();
    if (paneName === 'store') window.LearnerGamification?.renderStore?.();
    if (paneName === 'volunteer') window.LearnerGamification?.renderVolunteer?.();
    if (paneName === 'settings') window.LearnerGamification?.renderSettings?.();
  }

  function updateProfileUI(profile) {
    ensureShellDom();
    if (!profile) return;
    const nameEl = document.getElementById('ls-profile-name');
    if (nameEl) nameEl.textContent = profile.displayName || 'Learner';
    const gemsEl = document.getElementById('ls-gems-count');
    if (gemsEl) gemsEl.textContent = String(profile.gems ?? 0);
    const xpLevel = document.getElementById('ls-xp-level');
    const xpCount = document.getElementById('ls-xp-count');
    const xpFill = document.getElementById('ls-xp-fill');
    if (xpLevel) xpLevel.textContent = `Lv ${profile.level || 1}`;
    if (xpCount) xpCount.textContent = `${profile.xp || 0} XP`;
    if (xpFill) {
      const into = ((profile.xp || 0) % 100);
      xpFill.style.width = `${into}%`;
    }
    const shell = document.getElementById('learner-shell');
    if (shell && profile.dashboardTheme) {
      shell.setAttribute('data-learner-theme', profile.dashboardTheme);
      try { localStorage.setItem('learnerDashboardTheme', profile.dashboardTheme); } catch (e) { /* ignore */ }
      requestAnimationFrame(() => {
        const bg = getComputedStyle(shell).getPropertyValue('--ls-bg').trim();
        if (bg) document.body.style.background = bg;
      });
    }
    window.LearnerGamification?.renderAvatarInto?.(
      document.getElementById('ls-sidebar-avatar'),
      profile.avatarConfig
    );
  }

  window.LearnerShell = {
    ASSET,
    esc,
    ensureShellDom,
    showLearnerShell,
    hideLearnerShell,
    navigate,
    updateProfileUI,
    refreshCourseFlyout: () => loadCourseFlyout(),
    refreshSimFlyout: () => loadSimFlyout(),
    renderCreatedCourses,
    isActive: () => document.body.classList.contains('learner-shell-active')
  };
})();
