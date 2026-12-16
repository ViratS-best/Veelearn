/**
 * The mastery map: where the learner is in this session's plan.
 *
 * A course session gets its own map ({ scope: 'course', units: [...] }) built
 * from the session's focus items, so a limits lesson lists the limits plan and
 * nothing else. Generic track sessions keep the older list of started skills.
 * Deliberately not a graph: a short grouped list answers "where am I?" at a
 * glance on a phone.
 */
(function () {
  const TRACK_NAMES = {
    'math.g8': 'Grade 8 math',
    algebra1: 'Algebra 1',
    apcmech: 'AP Physics C: Mechanics',
    'sat.math': 'SAT Math',
    course: 'Course'
  };

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function trackName(track) {
    return TRACK_NAMES[track] || String(track || 'Practice');
  }

  function dotsHtml(level) {
    const n = Math.max(0, Math.min(4, Number(level) || 0));
    let out = '<span class="sx-dots" aria-hidden="true">';
    for (let i = 1; i <= 4; i += 1) out += `<i${i <= n ? ' class="is-on"' : ''}></i>`;
    return `${out}</span>`;
  }

  function renderCourse(container, map) {
    const units = Array.isArray(map.units) ? map.units : [];
    const percent = Math.max(0, Math.min(100, Math.round(Number(map.percent) || 0)));
    const title = map.title || 'This course';
    const unitHtml = units
      .map((unit) => {
        const items = Array.isArray(unit.items) ? unit.items : [];
        const rows = items
          .map((item) => {
            const level = Math.max(0, Math.min(4, Number(item.level) || 0));
            const done = item.status === 'done';
            const current = !!item.current;
            const cls = ['sx-map-skill', `is-l${level}`];
            if (done) cls.push('is-done');
            if (current) cls.push('is-current');
            if (item.isReview) cls.push('is-review');
            const tag = current
              ? '<span class="sx-map-tag">now</span>'
              : done
                ? '<span class="sx-map-tag is-done">done</span>'
                : item.isReview
                  ? '<span class="sx-map-tag">review</span>'
                  : '';
            const stateText = done ? 'done' : current ? 'up now' : item.isReview ? 'review' : 'next';
            return `<li class="${cls.join(' ')}" title="${esc(item.name)} — ${stateText}, mastery ${level} of 4">
              ${dotsHtml(level)}<span class="sx-map-name">${esc(item.name)}</span>${tag}
            </li>`;
          })
          .join('');
        return `<section class="sx-map-unit${unit.current ? ' is-current' : ''}">
          <header><h3>${esc(unit.label || 'This course')}</h3><span>${Number(unit.done) || 0}/${Number(unit.total) || items.length}</span></header>
          <ul>${rows}</ul>
        </section>`;
      })
      .join('');
    container.innerHTML = `<section class="sx-map-track sx-map-course is-current">
      <header class="sx-map-course-head"><h2>${esc(title)}</h2><span>${percent}%</span></header>
      <div class="sx-map-meter" role="img" aria-label="${percent}% of this session's plan done"><i style="width:${percent}%"></i></div>
      <p class="sx-map-count">${Number(map.done) || 0} of ${Number(map.total) || 0} steps done in this session's plan</p>
      ${unitHtml || '<p class="sx-map-empty">No skills loaded yet.</p>'}
      <p class="sx-map-note">Only what this session covers. Open a course from your dashboard to see the whole path.</p>
    </section>`;
  }

  /**
   * @param {HTMLElement} container
   * @param {Array<{track:string, percent:number, skills:Array}>|{scope:string, units:Array}} map
   * @param {string} currentTrack
   */
  function render(container, map, currentTrack) {
    if (!container) return;
    if (map && !Array.isArray(map) && map.scope === 'course') {
      renderCourse(container, map);
      return;
    }
    if (!Array.isArray(map) || !map.length) {
      container.innerHTML = '<p class="sx-map-empty">No skills loaded yet.</p>';
      return;
    }

    // Only what the learner has started. Listing every skill in the track at zero
    // dots made the map look like a wall of untouched names.
    container.innerHTML = map
      .map((t) => {
        const all = t.skills || [];
        const started = all.filter((s) => Number(s.level) > 0);
        const skills = started.length
          ? started
              .map(
                (s) => `<li class="sx-map-skill is-l${Number(s.level) || 0}" title="${esc(s.name)} — level ${Number(s.level) || 0} of 4">
              ${dotsHtml(s.level)}<span>${esc(s.name)}</span></li>`
              )
              .join('')
          : '<li class="sx-map-untouched">Nothing started here yet.</li>';
        const left = all.length - started.length;
        return `<section class="sx-map-track${t.track === currentTrack ? ' is-current' : ''}">
          <header><h2>${esc(trackName(t.track))}</h2><span>${Number(t.percent) || 0}%</span></header>
          <ul>${skills}</ul>
          ${left > 0 && started.length ? `<p class="sx-map-left">${left} more not started</p>` : ''}
        </section>`;
      })
      .join('');
  }

  window.SessionMap = { render, dotsHtml, trackName, esc };
})();
