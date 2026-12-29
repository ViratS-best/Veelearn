/**
 * Session Arena controller: HUD chips (coins, luck, level, top-5 squad),
 * outgrown gate banner, luck-roll flow, merge-after-roll, segmented progress
 * and the end-of-session results panel. Talks to /api/arena/* and renders
 * pets with VeeFX.
 */
(function () {
  'use strict';

  const API_BASE_URL = (() => {
    const host = window.location.hostname;
    if (host.includes('veelearn.org')) return 'https://api.veelearn.org';
    if (host.includes('github.io')) return 'https://api.veelearn.org';
    if (host === 'localhost' || host === '127.0.0.1') return 'http://localhost:3000';
    return window.location.origin;
  })();

  const el = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  const RARITY_RANK = {
    common: 0,
    uncommon: 1,
    rare: 2,
    epic: 3,
    legendary: 4,
    mythic: 5,
    ancient: 6,
    celestial: 7,
    ultra: 8,
    secret: 9
  };
  const RARITY_NAME = {
    common: 'Common',
    uncommon: 'Uncommon',
    rare: 'Rare',
    epic: 'Epic',
    legendary: 'Legendary',
    mythic: 'Mythic',
    ancient: 'Ancient',
    celestial: 'Celestial',
    ultra: 'Ultra',
    secret: 'Secret'
  };

  const state = {
    me: null,
    catalogById: new Map(),
    squad: [],
    squadFrames: [],
    squadRaf: 0,
    lastArena: null,
    sessionId: null,
    gateDismissed: null,
    odds: null,
    stats: {
      answered: 0,
      correct: 0,
      coinsEarned: 0,
      rolls: [],
      bestRarity: null,
      merged: 0
    }
  };

  async function api(path, body, method) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 20000) : null;
    try {
      const res = await fetch(`${API_BASE_URL}${path}`, {
        method: method || (body ? 'POST' : 'GET'),
        credentials: 'include',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller ? controller.signal : undefined
      });
      let payload = null;
      try {
        payload = await res.json();
      } catch (_) {
        payload = null;
      }
      if (!res.ok) {
        const data = (payload && payload.data) || {};
        const err = new Error((payload && payload.message) || `Request failed (${res.status})`);
        err.status = res.status;
        err.code = (payload && payload.code) || data.code || '';
        throw err;
      }
      return (payload && payload.data) || payload || {};
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function fmtOneIn(n) {
    const v = Math.max(1, Math.round(Number(n) || 1));
    try {
      return `1 in ${v.toLocaleString('en-US')}`;
    } catch (_) {
      return `1 in ${v}`;
    }
  }

  function pop(node) {
    if (!node) return;
    node.classList.remove('sx-chip-pop');
    void node.offsetWidth;
    node.classList.add('sx-chip-pop');
  }

  function rememberCatalog(list) {
    (list || []).forEach((c) => {
      if (c && c.id) state.catalogById.set(c.id, c);
    });
  }

  function creatureFor(pet) {
    if (!pet) return null;
    const base = state.catalogById.get(pet.creatureId || pet.id) || null;
    const art = pet.art || (base && base.art) || { family: 'slime', palette: ['#8fd694', '#4f9d69', '#d9f99d'], eyes: 'round', accessory: 'none' };
    return {
      id: pet.creatureId || pet.id || (base && base.id) || 'c01',
      name: pet.name || (base && base.name) || 'Pet',
      rarity: pet.rarity || (base && base.rarity) || 'common',
      art,
      flavor: pet.flavor || (base && base.flavor) || '',
      variant: pet.variant || 'normal',
      stars: pet.stars || 1
    };
  }

  // -------------------------------------------------------------------- HUD
  function paintHud(data) {
    if (!data) return;
    const coins = data.totalCoins != null ? data.totalCoins : data.coins;
    if (coins != null) {
      const node = el('sx-coins-value');
      if (node) {
        const next = Math.max(0, Math.round(Number(coins) || 0));
        if (node.textContent !== String(next)) {
          node.textContent = String(next);
          pop(el('sx-coins'));
        }
      }
    }
    const streak = data.luckStreak != null ? Number(data.luckStreak) : null;
    const mult = data.luckMultiplier != null ? Number(data.luckMultiplier) : null;
    if (streak != null || mult != null) {
      const luck = el('sx-luck');
      const val = el('sx-luck-value');
      const label = el('sx-luck-label');
      if (val) val.textContent = mult != null ? `×${mult >= 10 ? Math.round(mult) : mult.toFixed(1).replace(/\.0$/, '')}` : '×1';
      if (label) label.textContent = streak != null ? ` luck · ${streak}` : ' luck';
      if (luck) {
        luck.classList.toggle('is-hot', (streak || 0) >= 10);
        luck.title = streak != null ? `Luck streak ${streak}: ${fmtOneIn((state.odds && state.odds.secret && state.odds.secret.oneIn) || 1000000)} Secret odds` : 'Luck streak';
        if (streak != null && streak !== state._lastStreak) pop(luck);
      }
      state._lastStreak = streak;
    }
    const level = data.detectedLevel != null ? data.detectedLevel : data.rankedFloor;
    if (level != null) {
      const node = el('sx-level-value');
      if (node) {
        const next = `Grade ${Number(level)}`;
        if (node.textContent !== next) {
          node.textContent = next;
          pop(el('sx-level'));
        }
      }
    }
    if (data.odds) state.odds = data.odds;
    if (data.squad && Array.isArray(data.squad.pets)) paintSquad(data.squad.pets);
  }

  function drawSquadFrames(now, scheduleNext = true) {
    const frames = state.squadFrames || [];
    if (!frames.length) {
      state.squadRaf = 0;
      return;
    }
    const reduced = !!(window.VeeFX && window.VeeFX.reducedMotion && window.VeeFX.reducedMotion());
    const t = reduced ? 0.6 : (Number(now) || 0) / 1000;
    frames.forEach(({ canvas, creature, variant }) => {
      try {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (window.VeeFX) {
          window.VeeFX.drawPet(ctx, creature, {
            x: 30,
            y: 32,
            size: 50,
            t,
            variant,
            glow: false,
            noShadow: true
          });
        }
      } catch (_) {
        /* ignore */
      }
    });
    if (!scheduleNext) {
      if (reduced) state.squadRaf = 0;
      return;
    }
    if (!reduced && typeof window.requestAnimationFrame === 'function') {
      state.squadRaf = window.requestAnimationFrame(drawSquadFrames);
    } else {
      state.squadRaf = 0;
    }
  }

  function paintSquad(pets, opts) {
    const host = el('sx-squad');
    if (!host) return;
    const list = (pets || []).slice(0, 5);
    state.squad = list;
    state.squadFrames = [];
    if (!list.length) {
      if (state.squadRaf && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(state.squadRaf);
      state.squadRaf = 0;
      host.innerHTML = '<span class="sx-squad-empty">No pets yet — answer to roll</span>';
      return;
    }
    host.innerHTML = '';
    list.forEach((pet) => {
      const wrap = document.createElement('span');
      wrap.className = `sx-squad-pet is-${pet.rarity || 'common'}`;
      wrap.title = `${pet.name || 'Pet'} · ${RARITY_NAME[pet.rarity] || pet.rarity || 'Common'}${pet.variant === 'prismatic' ? ' · Prismatic' : ''} · ${'★'.repeat(Number(pet.stars) || 1)}`;
      const canvas = document.createElement('canvas');
      canvas.width = 60;
      canvas.height = 60;
      canvas.setAttribute('aria-hidden', 'true');
      wrap.appendChild(canvas);
      host.appendChild(wrap);
      state.squadFrames.push({
        canvas,
        creature: creatureFor(pet),
        variant: pet.variant || 'normal'
      });
    });
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // The squad HUD animates like the collection and the roll reveal. A repaint
    // replaces the frames for the existing loop instead of starting another one.
    if (!state.squadRaf && typeof window.requestAnimationFrame === 'function') {
      state.squadRaf = window.requestAnimationFrame(drawSquadFrames);
    } else if (state.squadRaf) {
      drawSquadFrames(now, false);
    } else {
      drawSquadFrames(now);
    }
    if (opts && opts.celebrate) {
      host.classList.remove('is-celebrating');
      void host.offsetWidth;
      host.classList.add('is-celebrating');
      setTimeout(() => host.classList.remove('is-celebrating'), 760);
    }
  }

  function celebrateSquad() {
    const host = el('sx-squad');
    if (!host) return;
    host.classList.remove('is-celebrating');
    void host.offsetWidth;
    host.classList.add('is-celebrating');
    setTimeout(() => host.classList.remove('is-celebrating'), 760);
  }

  function paintProgress(focus, item) {
    const host = el('sx-progress');
    if (!host) return;
    const list = focus || [];
    if (!list.length) {
      host.innerHTML = '';
      return;
    }
    const activeId = item ? Number(item.id) : null;
    const activeItem = list.find((f) => Number(f.id) === activeId);
    let pct = 0;
    if (activeItem) {
      const needed = Math.max(1, Number(activeItem.needed || activeItem.targetDots || 2));
      const have = Number(activeItem.correctCount != null ? activeItem.correctCount : item && item.correctCount) || 0;
      pct = Math.max(12, Math.min(100, Math.round((have / needed) * 100)));
    }
    host.innerHTML = list
      .map((f) => {
        const cls = ['sx-progress-seg'];
        if (f.isReview) cls.push('is-review');
        if (f.status === 'done') cls.push('is-done');
        if (Number(f.id) === activeId && f.status !== 'done') {
          cls.push('is-active');
        }
        return `<span class="${cls.join(' ')}" title="${esc(f.name || 'Skill')}"${Number(f.id) === activeId ? ` style="--seg-fill:${pct}%"` : ''}></span>`;
      })
      .join('');
    const done = list.filter((f) => f.status === 'done').length;
    host.setAttribute('aria-valuenow', String(Math.round((done / list.length) * 100)));
    host.setAttribute('aria-valuetext', `${done} of ${list.length} focus items done`);
  }

  // ------------------------------------------------------------------- gate
  function gateStorageKey() {
    return `veeGateDismissed:${state.sessionId || 'session'}`;
  }

  function loadGateDismissal() {
    try {
      return sessionStorage.getItem(gateStorageKey()) === '1';
    } catch (_) {
      return state.gateDismissed === 'all';
    }
  }

  function dismissGate() {
    state.gateDismissed = 'all';
    try {
      sessionStorage.setItem(gateStorageKey(), '1');
    } catch (_) {
      /* storage may be unavailable */
    }
    const box = el('sx-gate');
    if (box) box.hidden = true;
    const feedbackGate = el('sx-feedback-gate');
    if (feedbackGate) feedbackGate.remove();
  }

  function isGateDismissed() {
    return state.gateDismissed === 'all';
  }

  function ackMove() {
    try {
      fetch(`${API_BASE_URL}/api/arena/ack-move`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        keepalive: true
      }).catch(() => {});
    } catch (_) {
      /* keep moving even if the ack request cannot start */
    }
    state.gateDismissed = 'all';
    try {
      sessionStorage.setItem(gateStorageKey(), '1');
    } catch (_) {
      /* storage may be unavailable */
    }
    const box = el('sx-gate');
    if (box) box.hidden = true;
  }

  function renderGate(nextMove) {
    const box = el('sx-gate');
    if (!box) return;
    const active = nextMove && nextMove.outgrown;
    if (!active || isGateDismissed()) {
      box.hidden = true;
      return;
    }
    const from = nextMove.fromLevel != null ? Number(nextMove.fromLevel) : null;
    const text = el('sx-gate-text');
    if (text) text.textContent = nextMove.message || "You've outgrown this level — move up to keep earning ranked coins and pets.";
    const move = el('sx-gate-move');
    if (move) {
      const cta = nextMove.cta || {};
      move.href = cta.href || 'session.html?minutes=15';
      move.textContent = cta.label || 'Move up';
    }
    box.hidden = false;
    box.dataset.fromLevel = from == null ? '' : String(from);
  }

  function wireGate() {
    const keep = el('sx-gate-keep');
    if (keep) {
      keep.addEventListener('click', () => {
        dismissGate();
      });
    }
    const move = el('sx-gate-move');
    if (move) {
      move.addEventListener('click', () => {
        ackMove();
        closeDrawer();
      });
    }
  }

  // ---------------------------------------------------------------- drawer
  function openDrawer() {
    document.body.classList.add('sx-drawer-open');
    const scrim = el('sx-drawer-scrim');
    if (scrim) scrim.hidden = false;
    const btn = el('sx-menu-btn');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    const close = el('sx-rail-close');
    if (close) close.focus();
  }

  function closeDrawer() {
    document.body.classList.remove('sx-drawer-open');
    const scrim = el('sx-drawer-scrim');
    if (scrim) scrim.hidden = true;
    const btn = el('sx-menu-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function toggleDrawer() {
    if (document.body.classList.contains('sx-drawer-open')) closeDrawer();
    else openDrawer();
  }

  function wireDrawer() {
    const menu = el('sx-menu-btn');
    if (menu) menu.addEventListener('click', toggleDrawer);
    const close = el('sx-rail-close');
    if (close) close.addEventListener('click', closeDrawer);
    const scrim = el('sx-drawer-scrim');
    if (scrim) scrim.addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('sx-drawer-open')) closeDrawer();
    });
  }

  // ------------------------------------------------------------------- data
  async function refreshMe() {
    try {
      const me = await api('/api/arena/me');
      state.me = me;
      rememberCatalog(me.catalog);
      if (me.odds) state.odds = me.odds;
      paintHud(me);
      return me;
    } catch (_) {
      return null;
    }
  }

  function applyState(sessionState) {
    const arena = sessionState && sessionState.arena;
    const sid = sessionState && sessionState.session ? sessionState.session.id : null;
    if (sid != null && Number(sid) !== Number(state.sessionId)) {
      state.sessionId = Number(sid);
      state.gateDismissed = loadGateDismissal() ? 'all' : null;
    }
    if (arena) {
      state.lastArena = arena;
      if (arena.odds) state.odds = arena.odds;
      paintHud({
        coins: arena.coins,
        totalCoins: arena.coins,
        lifetimeCoins: arena.lifetimeCoins,
        luckStreak: arena.luckStreak,
        luckMultiplier: arena.luckMultiplier,
        rankedFloor: arena.rankedFloor,
        detectedLevel: arena.detectedLevel != null ? arena.detectedLevel : arena.rankedFloor,
        odds: arena.odds,
        squad: arena.squad
      });
      // The gate is shown only while the current item is below the ranked floor.
      renderGate(arena.activeGate || null);
      if (!state.me) refreshMe();
    } else {
      refreshMe();
    }
    paintProgress(sessionState && sessionState.focus, sessionState && sessionState.item);
  }

  function noteAnswer(correct) {
    state.stats.answered += 1;
    if (correct) state.stats.correct += 1;
  }

  function updateFromAnswer(arena, result) {
    if (!arena) return;
    state.lastArena = arena;
    if (arena.odds) state.odds = arena.odds;
    state.stats.coinsEarned += Number(arena.coinsEarned || 0);
    if (result && result.correct) {
      state.stats.correct += 0; // counted in noteAnswer
    }
    paintHud({
      totalCoins: arena.totalCoins,
      coins: arena.totalCoins,
      lifetimeCoins: arena.lifetimeCoins,
      luckStreak: arena.luckStreak,
      luckMultiplier: arena.luckMultiplier,
      rankedFloor: arena.rankedFloor,
      detectedLevel: arena.rankedFloor,
      odds: arena.odds
    });
    const activeGate =
      arena.activeGate ||
      (arena.outgrown &&
      arena.nextMove &&
      arena.nextMove.outgrown &&
      arena.questionLevel != null &&
      Number(arena.questionLevel) < Number(arena.rankedFloor)
        ? arena.nextMove
        : null);
    if (activeGate && !isGateDismissed()) renderGate(activeGate);
    else renderGate(null);
    if (arena.coinsEarned > 0 && window.VeeFX) {
      window.VeeFX.sfx.coin();
    }
  }

  function recordRoll(result) {
    if (!result || !result.pet) return;
    const pet = result.pet;
    const entry = {
      creatureId: pet.creatureId,
      name: pet.name,
      rarity: pet.rarity || result.rarity,
      rarityName: pet.rarityName || RARITY_NAME[result.rarity] || result.rarity,
      variant: result.variant || pet.variant || 'normal',
      baseOdds: result.baseOdds || pet.baseOdds || 2,
      art: pet.art,
      flavor: pet.flavor,
      stars: result.stars || pet.stars || 1,
      copies: result.copies || pet.copies || 1,
      isNew: !!result.isNew,
      mergeReady: !!result.mergeReady
    };
    state.stats.rolls.push(entry);
    const rank = RARITY_RANK[entry.rarity] || 0;
    if (state.stats.bestRarity == null || rank > (RARITY_RANK[state.stats.bestRarity] || 0)) {
      state.stats.bestRarity = entry.rarity;
    }
    paintHud({
      totalCoins: result.totalCoins,
      luckStreak: result.luckStreak,
      luckMultiplier: result.luckMultiplier,
      odds: result.odds
    });
    return entry;
  }

  /**
   * Roll for a ranked correct answer and play the cinematic. Resolves with
   * {action} or throws an Error carrying status/code for the caller to surface.
   */
  async function rollForQuestion({ sessionId, questionId, host, onMerge } = {}) {
    const roll = await api('/api/arena/roll', { sessionId, questionId });
    recordRoll(roll);
    const pet = roll.pet || {};
    const creature = creatureFor({
      creatureId: pet.creatureId,
      name: pet.name,
      rarity: roll.rarity || pet.rarity,
      art: pet.art,
      flavor: pet.flavor,
      variant: roll.variant,
      stars: roll.stars
    });
    const mergeReady = !!roll.mergeReady;
    let action = 'continue';
    if (window.VeeFX && typeof window.VeeFX.playRoll === 'function') {
      action = await window.VeeFX.playRoll({
        host,
        creature,
        rarity: roll.rarity,
        variant: roll.variant,
        baseOdds: roll.baseOdds,
        isNew: roll.isNew,
        copies: roll.copies,
        stars: roll.stars,
        mergeReady,
        pet: pet,
        odds: roll.odds
      });
    }
    if (action === 'merge') {
      try {
        const merged = await api('/api/arena/merge', { creatureId: pet.creatureId, variant: roll.variant || 'normal' });
        const m = (merged.merged && merged.merged[0]) || {};
        state.stats.merged += 1;
        if (window.VeeFX && typeof window.VeeFX.mergeFx === 'function') {
          await window.VeeFX.mergeFx({
            host,
            pet: { ...pet, variant: roll.variant, stars: m.starsAfter || (roll.stars || 1) + 1 },
            creature,
            stars: m.starsAfter || (roll.stars || 1) + 1,
            income: m.incomeAfter
          });
        }
        const entry = state.stats.rolls[state.stats.rolls.length - 1];
        if (entry) entry.stars = m.starsAfter || entry.stars + 1;
        if (typeof onMerge === 'function') onMerge(merged);
        await refreshMe();
        action = 'continue';
      } catch (err) {
        if (typeof onMerge === 'function') onMerge(null, err);
      }
    }
    if (action === 'view') {
      window.location.href = 'pets.html#collection';
      return { action: 'view' };
    }
    refreshMe();
    return { action: 'continue', roll };
  }

  function summaryStats() {
    const s = state.stats;
    const accuracy = s.answered ? Math.round((s.correct / s.answered) * 100) : null;
    return {
      coinsEarned: s.coinsEarned,
      rolls: s.rolls.slice(),
      petsWon: s.rolls.length,
      bestRarity: s.bestRarity,
      accuracy,
      answered: s.answered,
      correct: s.correct,
      luckStreak: state.lastArena ? state.lastArena.luckStreak : state.me ? state.me.luckStreak : 0,
      rankedFloor: state.lastArena ? state.lastArena.rankedFloor : state.me ? state.me.rankedFloor : null
    };
  }

  function renderSummary(summary, session) {
    const stats = summaryStats();
    const statsHost = el('sx-summary-stats');
    if (statsHost) {
      const bestName = stats.bestRarity ? RARITY_NAME[stats.bestRarity] || stats.bestRarity : '—';
      statsHost.innerHTML = [
        { label: 'Coins earned', value: `+${stats.coinsEarned}`, sub: state.me ? `${state.me.coins} total` : 'Arena coins' },
        { label: 'Pets won', value: String(stats.petsWon), sub: stats.bestRarity ? `Best: ${bestName}` : 'Roll after a correct answer' },
        { label: 'Accuracy', value: stats.accuracy == null ? '—' : `${stats.accuracy}%`, sub: `${stats.correct} of ${stats.answered} correct` },
        { label: 'Luck streak', value: String(stats.luckStreak || 0), sub: stats.luckStreak >= 10 ? 'Rarity floor active' : 'Keep it rolling' }
      ]
        .map(
          (s) => `<div class="sx-stat"><span class="sx-stat-label">${esc(s.label)}</span><span class="sx-stat-value">${esc(s.value)}</span><span class="sx-stat-sub">${esc(s.sub)}</span></div>`
        )
        .join('');
    }
    const petsHost = el('sx-summary-pets');
    if (petsHost) {
      petsHost.innerHTML = '';
      const won = stats.rolls.slice(-6).reverse();
      if (!won.length) {
        petsHost.hidden = true;
      } else {
        petsHost.hidden = false;
        won.forEach((r) => {
          const item = document.createElement('div');
          item.className = 'sx-summary-pet';
          const canvas = document.createElement('canvas');
          canvas.width = 92;
          canvas.height = 92;
          canvas.setAttribute('aria-hidden', 'true');
          item.appendChild(canvas);
          const body = document.createElement('span');
          body.innerHTML = `${esc(r.name)}<small>${esc(r.rarityName || RARITY_NAME[r.rarity] || '')}${r.variant === 'prismatic' ? ' · Prismatic' : ''}${r.isNew ? ' · NEW' : ''}</small>`;
          item.appendChild(body);
          petsHost.appendChild(item);
          try {
            const ctx = canvas.getContext('2d');
            const creature = creatureFor(r);
            if (window.VeeFX) window.VeeFX.drawPet(ctx, creature, { x: 46, y: 48, size: 74, t: 0.5, variant: r.variant, glow: true });
          } catch (_) {
            /* ignore */
          }
        });
      }
    }
    if (window.VeeFX && typeof window.VeeFX.summaryFx === 'function') {
      window.VeeFX.summaryFx({
        rarity: stats.bestRarity || 'rare',
        coins: stats.coinsEarned
      });
    }
  }

  // ------------------------------------------------------------------ odds
  function oddsTableHtml(odds) {
    if (!odds || !Array.isArray(odds.tiers)) return '';
    return odds.tiers
      .map((t) => {
        const locked = t.locked;
        return `<tr class="${locked ? 'is-locked' : ''}">
          <td><span class="pets-rarity-dot" style="background:${(window.VeeFX ? window.VeeFX.rarityStyle(t.key).color : '#94a3b8')}"></span>${esc(t.alias ? `${t.name} · ${t.alias}` : t.name)}</td>
          <td>${esc(fmtOneIn(t.baseOneIn || t.baseOdds))}</td>
          <td>${locked ? 'Locked' : esc(fmtOneIn(t.oneIn))}</td>
          <td>×${Number(t.multiplier || 1).toFixed(2)}</td>
        </tr>`;
      })
      .join('');
  }

  function wire() {
    wireGate();
    wireDrawer();
  }

  function init() {
    wire();
    refreshMe();
  }

  window.SessionArena = {
    API_BASE_URL,
    api,
    state,
    init,
    refreshMe,
    applyState,
    paintHud,
    paintSquad,
    paintProgress,
    celebrateSquad,
    renderGate,
    dismissGate,
    isGateDismissed,
    ackMove,
    noteAnswer,
    updateFromAnswer,
    recordRoll,
    rollForQuestion,
    summaryStats,
    renderSummary,
    oddsTableHtml,
    openDrawer,
    closeDrawer,
    toggleDrawer,
    fmtOneIn,
    RARITY_RANK,
    RARITY_NAME,
    creatureFor
  };
})();
