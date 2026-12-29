/**
 * Pets & Arena page: collection of all 64 creatures (owned animated, locked
 * silhouettes), merge/fuse, leaderboard, rare-pulls feed and the rules/odds.
 */
(function () {
  'use strict';

  const API_BASE_URL = (() => {
    const host = window.location.hostname;
    if (host.includes('veelearn.org')) return 'https://api.veelearn.org';
    if (host.includes('github.io')) return 'https://veelearn.onrender.com';
    if (host === 'localhost' || host === '127.0.0.1') return 'http://localhost:3000';
    return window.location.origin;
  })();

  const el = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  const state = {
    me: null,
    catalogById: new Map(),
    tab: 'collection',
    scope: 'all',
    rarityFilter: 'all',
    ownedFilter: 'all',
    autoMerge: false,
    busy: false,
    autoRan: false,
    leaderboards: {},
    feed: null,
    canvases: [],
    raf: 0,
    reduced: false
  };

  async function api(path, body) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 20000) : null;
    try {
      const res = await fetch(`${API_BASE_URL}${path}`, {
        method: body ? 'POST' : 'GET',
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

  function toast(message, ms) {
    const node = el('pets-toast');
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      node.hidden = true;
    }, ms || 2400);
  }

  function showError(message) {
    const box = el('pets-error');
    if (!box) return;
    if (!message) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.textContent = message;
    box.hidden = false;
  }

  function rarityStyle(rarity) {
    if (window.VeeFX) return window.VeeFX.rarityStyle(rarity);
    return { color: '#94a3b8', color2: '#cbd5e1', glow: '#e2e8f0', rank: 0, label: 'Common' };
  }

  function fmtOneIn(n) {
    const v = Math.max(1, Math.round(Number(n) || 1));
    try {
      return `1 in ${v.toLocaleString('en-US')}`;
    } catch (_) {
      return `1 in ${v}`;
    }
  }

  function starsHtml(stars) {
    const n = Math.max(1, Math.min(5, Number(stars) || 1));
    let out = '';
    for (let i = 1; i <= 5; i += 1) {
      out += i <= n ? '★' : '<span class="is-off">★</span>';
    }
    return out;
  }

  function creatureFor(pet) {
    if (!pet) return null;
    const base = state.catalogById.get(pet.creatureId) || null;
    return {
      id: pet.creatureId || (base && base.id) || 'c01',
      name: pet.name || (base && base.name) || 'Pet',
      rarity: pet.rarity || (base && base.rarity) || 'common',
      art: pet.art || (base && base.art) || { family: 'slime', palette: ['#8fd694', '#4f9d69', '#d9f99d'], eyes: 'round', accessory: 'none' },
      flavor: pet.flavor || (base && base.flavor) || '',
      variant: pet.variant || 'normal',
      stars: pet.stars || 1
    };
  }

  function paintMini(canvas, creature, opts) {
    if (!canvas || !creature || !window.VeeFX) return;
    try {
      const ctx = canvas.getContext('2d');
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      window.VeeFX.drawPet(ctx, creature, Object.assign({
        x: w / 2,
        y: h / 2 + h * 0.02,
        size: Math.min(w, h) * 0.86,
        t: 0.5,
        variant: creature.variant || 'normal',
        glow: true
      }, opts || {}));
    } catch (_) {
      /* ignore */
    }
  }

  function paintHeader() {
    const me = state.me;
    if (!me) return;
    const coins = el('pets-coins-value');
    if (coins) coins.textContent = String(Math.max(0, Math.round(Number(me.coins) || 0)));
    const level = el('pets-level-value');
    if (level) level.textContent = `Grade ${Number(me.detectedLevel || me.rankedFloor || 1)}`;
    const luckVal = el('pets-luck-value');
    const luckLabel = el('pets-luck-label');
    const mult = Number(me.luckMultiplier || 1);
    if (luckVal) luckVal.textContent = `×${mult >= 10 ? Math.round(mult) : mult.toFixed(1).replace(/\.0$/, '')}`;
    if (luckLabel) luckLabel.textContent = ` luck · ${Number(me.luckStreak || 0)}`;
    const board = state.leaderboards.all;
    const rankVal = el('pets-rank-value');
    if (rankVal) {
      const viewer = board && board.viewer;
      rankVal.textContent = viewer && viewer.rank ? `Rank #${viewer.rank}` : 'Rank —';
    }
  }

  function milestoneList(me) {
    const list = (me && me.index && me.index.milestones) || [];
    return list;
  }

  // -------------------------------------------------------------- collection
  function renderIndex() {
    const host = el('pets-index');
    if (!host || !state.me) return;
    const idx = state.me.index || { owned: 0, total: 64, percent: 0, milestones: [] };
    host.innerHTML = `
      <div class="pets-index-main">
        <p class="pets-index-title">Collection index: ${Number(idx.owned)} / ${Number(idx.total)}</p>
        <p class="pets-index-sub">${Number(idx.percent)}% complete · every distinct creature counts once</p>
        <div class="pets-index-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number(idx.percent)}"><div class="pets-index-fill" style="width:${Number(idx.percent)}%"></div></div>
      </div>
      <div class="pets-milestones">
        ${(idx.milestones || [])
          .map(
            (m) =>
              `<span class="pets-milestone${m.reached ? ' is-reached' : ''}">${m.reached ? '✓' : '○'} ${esc(m.label)} · ${Number(m.count)}</span>`
          )
          .join('')}
      </div>`;
  }

  function eligibleFusions() {
    const me = state.me;
    if (!me || !Array.isArray(me.pets)) return [];
    const rarities = (me.rarities || []).map((r) => r.key);
    const counts = {};
    me.pets.forEach((p) => {
      if (Number(p.stars) >= 5) counts[p.rarity] = (counts[p.rarity] || 0) + 1;
    });
    return Object.entries(counts)
      .filter(([rarity, count]) => count >= 3 && rarity !== 'secret' && rarities.includes(rarity))
      .map(([rarity, count]) => {
        const idx = rarities.indexOf(rarity);
        const next = rarities[idx + 1];
        return { rarity, count, nextRarity: next };
      });
  }

  function renderFuseRow() {
    const host = el('pets-fuse-row');
    if (!host) return;
    const eligible = eligibleFusions();
    if (!eligible.length) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    host.innerHTML = eligible
      .map((f) => {
        const nextLabel = (state.me.rarities.find((r) => r.key === f.nextRarity) || {}).name || f.nextRarity;
        return `<div class="pets-fuse-card">
          <p><strong>Fuse ${f.count} × 5★ ${esc((state.me.rarities.find((r) => r.key === f.rarity) || {}).name || f.rarity)}</strong>Three 5★ pets become one random ${esc(nextLabel)} pet.</p>
          <button type="button" class="pets-btn pets-btn-primary" data-fuse-rarity="${esc(f.rarity)}">Fuse 3 → 1</button>
        </div>`;
      })
      .join('');
    host.querySelectorAll('[data-fuse-rarity]').forEach((btn) => {
      btn.addEventListener('click', () => fuseRarity(btn.dataset.fuseRarity));
    });
  }

  function renderFilters() {
    const host = el('pets-rarity-filters');
    if (!host || !state.me) return;
    const catalog = state.me.catalog || [];
    const ownedIds = new Set((state.me.pets || []).map((p) => p.creatureId));
    const totalBy = {};
    const ownedBy = {};
    catalog.forEach((c) => {
      totalBy[c.rarity] = (totalBy[c.rarity] || 0) + 1;
      if (ownedIds.has(c.id)) ownedBy[c.rarity] = (ownedBy[c.rarity] || 0) + 1;
    });
    const chips = [
      `<button type="button" class="pets-filter-chip${state.rarityFilter === 'all' ? ' is-active' : ''}" data-rarity-filter="all">All <small>${ownedIds.size}/${catalog.length}</small></button>`
    ];
    (state.me.rarities || []).forEach((r) => {
      const owned = ownedBy[r.key] || 0;
      const total = totalBy[r.key] || 0;
      chips.push(
        `<button type="button" class="pets-filter-chip${state.rarityFilter === r.key ? ' is-active' : ''}" data-rarity-filter="${esc(r.key)}" style="--rarity-color:${rarityStyle(r.key).color}">${esc(r.name)}${r.alias ? ` · ${esc(r.alias)}` : ''} <small>${owned}/${total}</small></button>`
      );
    });
    host.innerHTML = chips.join('');
    host.querySelectorAll('[data-rarity-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.rarityFilter = btn.dataset.rarityFilter;
        renderCollection();
      });
    });
  }

  function buildCard(creature, pet) {
    const style = rarityStyle(creature.rarity);
    const card = document.createElement('article');
    card.className = `pets-card${pet ? ' is-owned' : ' is-locked'}${pet && pet.variant === 'prismatic' ? ' is-prismatic' : ''}`;
    card.style.setProperty('--rarity-color', style.color);
    card.dataset.creature = creature.id;
    if (pet) card.dataset.variant = pet.variant || 'normal';

    const art = document.createElement('div');
    art.className = 'pets-card-art';
    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 280;
    canvas.setAttribute('aria-hidden', 'true');
    art.appendChild(canvas);
    const rarityBadge = document.createElement('span');
    rarityBadge.className = 'pets-card-rarity';
    rarityBadge.textContent = style.label;
    art.appendChild(rarityBadge);
    if (pet && pet.variant === 'prismatic') {
      const flag = document.createElement('span');
      flag.className = 'pets-card-flag';
      flag.textContent = 'PRISMATIC';
      art.appendChild(flag);
    }
    card.appendChild(art);

    const name = document.createElement('h3');
    name.className = 'pets-card-name';
    name.textContent = pet ? pet.name : creature.name;
    card.appendChild(name);

    if (pet) {
      const stars = document.createElement('div');
      stars.className = 'pets-card-stars';
      stars.innerHTML = starsHtml(pet.stars);
      stars.setAttribute('aria-label', `${pet.stars} of 5 stars`);
      card.appendChild(stars);

      const meta = document.createElement('p');
      meta.className = 'pets-card-meta';
      const income = Number(pet.income || pet.effectiveIncome || 0);
      meta.textContent = `+${income} coins/answer · ${pet.copies} ${pet.copies === 1 ? 'copy' : 'copies'}${pet.variant === 'prismatic' ? ' · ×2 income' : ''}`;
      card.appendChild(meta);

      if (Number(pet.stars) < 5) {
        const prog = document.createElement('div');
        prog.className = 'pets-card-progress';
        prog.title = `${pet.copies} of 3 copies to next star`;
        const fill = document.createElement('span');
        fill.style.width = `${Math.min(100, Math.round((Number(pet.copies || 0) / 3) * 100))}%`;
        prog.appendChild(fill);
        card.appendChild(prog);
      }

      const flavor = document.createElement('p');
      flavor.className = 'pets-card-flavor';
      flavor.textContent = pet.flavor || creature.flavor || '';
      card.appendChild(flavor);

      const actions = document.createElement('div');
      actions.className = 'pets-card-actions';
      if (pet.mergeReady) {
        const mergeBtn = document.createElement('button');
        mergeBtn.type = 'button';
        mergeBtn.className = 'pets-btn pets-btn-primary';
        mergeBtn.dataset.mergeCreature = pet.creatureId;
        mergeBtn.dataset.mergeVariant = pet.variant;
        mergeBtn.textContent = 'Merge ★';
        mergeBtn.addEventListener('click', () => mergeSingle(pet.creatureId, pet.variant));
        actions.appendChild(mergeBtn);
      } else if (Number(pet.stars) >= 5) {
        const maxed = document.createElement('span');
        maxed.className = 'pets-board-badge';
        maxed.textContent = '5★ max';
        actions.appendChild(maxed);
      } else {
        const need = document.createElement('span');
        need.className = 'pets-board-badge';
        need.textContent = `${Math.max(0, 3 - Number(pet.copies || 0))} more to merge`;
        actions.appendChild(need);
      }
      if (actions.childNodes.length) card.appendChild(actions);

      state.canvases.push({ canvas, creature: creatureFor(pet), variant: pet.variant || 'normal' });
    } else {
      const odds = document.createElement('p');
      odds.className = 'pets-card-meta';
      odds.textContent = `Locked · ${fmtOneIn(creature.baseOdds)}`;
      card.appendChild(odds);
      const hint = document.createElement('p');
      hint.className = 'pets-card-flavor';
      hint.textContent = creature.flavor || '';
      card.appendChild(hint);
      try {
        const ctx = canvas.getContext('2d');
        if (window.VeeFX) {
          window.VeeFX.drawPet(ctx, { id: creature.id, name: creature.name, rarity: creature.rarity, art: creature.art }, { x: 140, y: 146, size: 200, t: 0.4, silhouette: true, glow: false });
        }
      } catch (_) {
        /* ignore */
      }
    }
    return card;
  }

  function renderCollection() {
    const grid = el('pets-grid');
    if (!grid || !state.me) return;
    renderIndex();
    renderFilters();
    renderFuseRow();
    const auto = el('pets-auto-merge');
    if (auto) auto.checked = !!state.autoMerge;
    const mergeAllBtn = el('pets-merge-all');
    if (mergeAllBtn) {
      const ready = (state.me.pets || []).filter((p) => p.mergeReady).length;
      mergeAllBtn.disabled = ready === 0 || state.busy;
      mergeAllBtn.textContent = ready ? `Merge all ready (${ready})` : 'Merge all ready';
    }
    stopAnim();
    state.canvases = [];
    grid.innerHTML = '';
    const catalog = state.me.catalog || [];
    const pets = state.me.pets || [];
    const ownedByCreature = new Map();
    pets.forEach((p) => {
      if (!ownedByCreature.has(p.creatureId)) ownedByCreature.set(p.creatureId, []);
      ownedByCreature.get(p.creatureId).push(p);
    });
    let shown = 0;
    catalog.forEach((creature) => {
      if (state.rarityFilter !== 'all' && creature.rarity !== state.rarityFilter) return;
      const owned = ownedByCreature.get(creature.id) || [];
      if (state.ownedFilter === 'owned' && !owned.length) return;
      if (state.ownedFilter === 'missing' && owned.length) return;
      if (!owned.length) {
        grid.appendChild(buildCard(creature, null));
        shown += 1;
        return;
      }
      owned
        .slice()
        .sort((a, b) => (a.variant === 'prismatic' ? 1 : 0) - (b.variant === 'prismatic' ? 1 : 0) || b.stars - a.stars)
        .forEach((pet) => {
          grid.appendChild(buildCard(creature, pet));
          shown += 1;
        });
    });
    const empty = el('pets-empty');
    if (empty) empty.hidden = shown > 0;
    startAnim();
    if (state.autoMerge && !state.autoRan && pets.some((p) => p.mergeReady)) {
      state.autoRan = true;
      mergeAll({ silent: true });
    }
  }

  function startAnim() {
    if (!state.canvases.length || !window.VeeFX) return;
    state.reduced = window.VeeFX.reducedMotion();
    const draw = (now) => {
      const t = state.reduced ? 0.6 : (now || 0) / 1000;
      state.canvases.forEach((item) => {
        try {
          const ctx = item.canvas.getContext('2d');
          ctx.clearRect(0, 0, 280, 280);
          window.VeeFX.drawPet(ctx, item.creature, {
            x: 140,
            y: 148,
            size: 200,
            t: t + (item.creature.id.charCodeAt(1) || 0) * 0.13,
            variant: item.variant,
            glow: true
          });
        } catch (_) {
          /* ignore */
        }
      });
    };
    if (state.reduced) {
      draw(0);
      return;
    }
    const loop = (now) => {
      state.raf = window.requestAnimationFrame(loop);
      if (document.hidden || state.tab !== 'collection') return;
      draw(now);
    };
    state.raf = window.requestAnimationFrame(loop);
  }

  function stopAnim() {
    if (state.raf) window.cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  // ------------------------------------------------------------- mutations
  async function loadMe(opts) {
    try {
      const me = await api('/api/arena/me');
      state.me = me;
      state.catalogById = new Map();
      (me.catalog || []).forEach((c) => state.catalogById.set(c.id, c));
      paintHeader();
      if (!opts || !opts.skipCollection) renderCollection();
      renderHow();
      return me;
    } catch (err) {
      showError(err.message || 'Could not load your pets.');
      const loading = el('pets-loading');
      if (loading) loading.hidden = true;
      return null;
    }
  }

  async function mergeSingle(creatureId, variant) {
    if (state.busy) return;
    state.busy = true;
    showError(null);
    try {
      const out = await api('/api/arena/merge', { creatureId, variant });
      const m = (out.merged && out.merged[0]) || null;
      if (m) {
        const creature = state.catalogById.get(creatureId) || { id: creatureId, name: m.name, rarity: 'common' };
        if (window.VeeFX && typeof window.VeeFX.mergeFx === 'function') {
          await window.VeeFX.mergeFx({
            host: el('pets-overlay'),
            pet: { ...creature, variant, stars: m.starsAfter },
            creature: creatureFor({ creatureId, name: m.name, rarity: creature.rarity, art: creature.art, variant, stars: m.starsAfter }),
            stars: m.starsAfter,
            income: m.incomeAfter
          });
        }
        toast(`${m.name} is now ${'★'.repeat(m.starsAfter)}`);
      }
      await loadMe();
    } catch (err) {
      showError(err.message || 'Could not merge that pet.');
    } finally {
      state.busy = false;
      renderCollection();
    }
  }

  async function mergeAll(opts) {
    if (state.busy) return;
    state.busy = true;
    showError(null);
    try {
      const out = await api('/api/arena/merge', { mode: 'all' });
      const merged = out.merged || [];
      if (!merged.length) {
        if (!opts || !opts.silent) toast('Nothing is ready to merge yet.');
        state.busy = false;
        renderCollection();
        return;
      }
      const first = merged[0];
      const creature = state.catalogById.get(first.creatureId);
      if (!opts || !opts.silent) {
        if (window.VeeFX && typeof window.VeeFX.mergeFx === 'function' && creature) {
          await window.VeeFX.mergeFx({
            host: el('pets-overlay'),
            pet: { ...creature, variant: first.variant, stars: first.starsAfter },
            creature: creatureFor({ creatureId: first.creatureId, name: first.name, rarity: creature.rarity, art: creature.art, variant: first.variant, stars: first.starsAfter }),
            stars: first.starsAfter,
            income: first.incomeAfter
          });
        }
      }
      toast(merged.length === 1 ? `${first.name} is now ${'★'.repeat(first.starsAfter)}` : `${merged.length} pets merged up!`);
      await loadMe();
    } catch (err) {
      showError(err.message || 'Could not merge pets.');
    } finally {
      state.busy = false;
      renderCollection();
    }
  }

  async function fuseRarity(rarity) {
    if (state.busy) return;
    state.busy = true;
    showError(null);
    try {
      const out = await api('/api/arena/fuse', { rarity });
      const pet = out.pet || {};
      const creature = creatureFor({
        creatureId: pet.creatureId,
        name: pet.name,
        rarity: pet.rarity,
        art: pet.art,
        flavor: pet.flavor,
        variant: 'normal',
        stars: pet.stars
      });
      if (window.VeeFX && typeof window.VeeFX.fuseFx === 'function') {
        await window.VeeFX.fuseFx({
          host: el('pets-overlay'),
          consumed: (out.consumed || []).map((c) => ({ ...c, creature: state.catalogById.get(c.creatureId) || { id: c.creatureId, name: c.name, rarity: c.rarity, art: { family: 'slime', palette: ['#94a3b8', '#64748b', '#e2e8f0'], eyes: 'round', accessory: 'none' } } })),
          pet: { ...pet, creature },
          creature,
          rarityName: out.rarityName,
          baseOdds: out.baseOdds,
          isNew: out.isNew
        });
      }
      toast(out.isNew === false ? `${pet.name} joined your collection (+1 copy)` : `${pet.name} emerged from the fusion!`);
      await loadMe();
    } catch (err) {
      showError(err.message || 'Could not fuse those pets.');
    } finally {
      state.busy = false;
      renderCollection();
    }
  }

  // ------------------------------------------------------------ leaderboard
  async function loadLeaderboard(scope) {
    try {
      const board = await api(`/api/arena/leaderboard?scope=${encodeURIComponent(scope)}`);
      state.leaderboards[scope] = board;
      if (scope === 'all') paintHeader();
      return board;
    } catch (err) {
      showError(err.message || 'Could not load the leaderboard.');
      return null;
    }
  }

  function boardRowHtml(row, scope) {
    const coins = scope === 'week' ? Number(row.weekCoins || row.coins || 0) : Number(row.coins != null ? row.coins : row.lifetimeCoins || 0);
    const sub = [
      `Grade ${Number(row.level || row.detectedLevel || 1)}`,
      `luck streak ${Number(row.luckStreak || 0)}`,
      `${Number((row.index && row.index.owned) || 0)} pets`
    ].join(' · ');
    const badges = [];
    if (row.topPet && row.topPet.name) badges.push(`Top: ${row.topPet.name}`);
    if (row.isViewer) badges.push('You');
    return `<div class="pets-board-row${row.isViewer ? ' is-viewer' : ''}${row.rank <= 3 ? ' is-top' : ''}" data-user="${Number(row.userId)}">
      <span class="pets-rank">#${Number(row.rank)}</span>
      <span class="pets-board-pet" data-pet-art></span>
      <span class="pets-board-name"><strong>${esc(row.displayName || 'Learner')}${row.isViewer ? ' (you)' : ''}</strong><small>${esc(sub)}</small></span>
      <span class="pets-board-coins"><strong>${coins.toLocaleString('en-US')}</strong><small>${scope === 'week' ? 'this week' : 'coins'}</small></span>
      <span class="pets-board-badges">${badges.map((b) => `<span class="pets-board-badge">${esc(b)}</span>`).join('')}</span>
    </div>`;
  }

  function paintBoardPets(host, rows) {
    if (!host) return;
    rows.forEach((row) => {
      const slot = host.querySelector(`.pets-board-row[data-user="${Number(row.userId)}"] [data-pet-art]`);
      if (!slot) return;
      const canvas = document.createElement('canvas');
      canvas.width = 92;
      canvas.height = 92;
      canvas.setAttribute('aria-hidden', 'true');
      slot.appendChild(canvas);
      if (row.topPet) {
        const base = state.catalogById.get(row.topPet.creatureId);
        paintMini(canvas, creatureFor({
          creatureId: row.topPet.creatureId,
          name: row.topPet.name,
          rarity: row.topPet.rarity,
          variant: row.topPet.variant,
          stars: row.topPet.stars,
          art: base && base.art
        }));
      }
    });
  }

  function renderLeaderboard() {
    const board = state.leaderboards[state.scope];
    const host = el('pets-board');
    const note = el('pets-week-note');
    const pin = el('pets-viewer-pin');
    if (!host) return;
    if (!board) {
      host.innerHTML = '<p class="pets-note">Loading leaderboard…</p>';
      return;
    }
    const rows = board.rows || [];
    if (note) {
      if (state.scope === 'week') {
        const ws = board.weekStart ? new Date(board.weekStart) : null;
        note.hidden = false;
        note.textContent = ws
          ? `This week counts coins earned since Monday ${ws.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} (00:00 UTC).`
          : 'This week counts coins earned since Monday 00:00 UTC.';
      } else if (state.scope === 'collectors') {
        note.hidden = false;
        note.textContent = 'Top collectors are ranked by distinct pets owned, then lifetime coins.';
      } else {
        note.hidden = true;
        note.textContent = '';
      }
    }
    if (!rows.length) {
      host.innerHTML = '<p class="pets-note">No ranked players yet — be the first to answer a ranked question!</p>';
    } else {
      host.innerHTML = rows.map((r) => boardRowHtml(r, state.scope)).join('');
      paintBoardPets(host, rows);
    }
    if (pin) {
      const viewer = board.viewer;
      const inRows = viewer && rows.some((r) => r.isViewer);
      if (viewer && !inRows) {
        pin.hidden = false;
        const coins = state.scope === 'week' ? Number(viewer.weekCoins || 0) : Number(viewer.coins != null ? viewer.coins : viewer.lifetimeCoins || 0);
        pin.innerHTML = `<span>Your rank: <strong>#${Number(viewer.rank)}</strong> · ${esc(viewer.displayName || 'You')} · ${coins.toLocaleString('en-US')} ${state.scope === 'week' ? 'coins this week' : 'coins'}</span>`;
      } else {
        pin.hidden = true;
        pin.innerHTML = '';
      }
    }
  }

  async function loadFeed() {
    try {
      const feed = await api('/api/arena/feed');
      state.feed = feed.items || [];
      renderFeed();
    } catch (_) {
      state.feed = [];
      renderFeed();
    }
  }

  function renderFeed() {
    const host = el('pets-feed-list');
    if (!host) return;
    const items = state.feed || [];
    if (!items.length) {
      host.innerHTML = '<p class="pets-note">No Mythic+ pulls yet. A long luck streak could change that.</p>';
      return;
    }
    host.innerHTML = items
      .map((item) => {
        const style = rarityStyle(item.rarity);
        const when = item.createdAt ? new Date(item.createdAt) : null;
        const rel = when && !Number.isNaN(when.getTime()) ? when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
        const line = item.announcement || `${item.displayName} pulled ${item.name} — ${item.baseOneIn || fmtOneIn(item.baseOdds)}!`;
        return `<div class="pets-feed-item${item.isSecret ? ' is-secret' : ''}" data-feed-id="${Number(item.id)}">
          <span class="pets-feed-art" data-feed-art></span>
          <span class="pets-feed-body"><strong>${esc(item.isSecret ? 'Secret · Infinity' : item.rarityName)}</strong> — ${esc(line)}<small>${esc(rel)}${item.variant === 'prismatic' ? ' · Prismatic' : ''}</small></span>
        </div>`;
      })
      .join('');
    items.forEach((item) => {
      const slot = host.querySelector(`.pets-feed-item[data-feed-id="${Number(item.id)}"] [data-feed-art]`);
      if (!slot) return;
      const canvas = document.createElement('canvas');
      canvas.width = 88;
      canvas.height = 88;
      canvas.setAttribute('aria-hidden', 'true');
      slot.appendChild(canvas);
      const base = state.catalogById.get(item.creatureId);
      paintMini(canvas, creatureFor({ creatureId: item.creatureId, name: item.name, rarity: item.rarity, variant: item.variant, art: item.art || (base && base.art) }));
    });
  }

  // ------------------------------------------------------------------- how
  function oddsTableHtml(odds) {
    if (!odds || !Array.isArray(odds.tiers)) return '';
    return odds.tiers
      .map((t) => {
        const style = rarityStyle(t.key);
        return `<tr class="${t.locked ? 'is-locked' : ''}">
          <td><span class="pets-rarity-dot" style="background:${style.color}"></span>${esc(t.alias ? `${t.name} · ${t.alias}` : t.name)}</td>
          <td>${esc(fmtOneIn(t.baseOneIn || t.baseOdds))}</td>
          <td>${t.locked ? 'Locked' : esc(fmtOneIn(t.oneIn))}</td>
          <td>×${Number(t.multiplier || 1).toFixed(2)}</td>
        </tr>`;
      })
      .join('');
  }

  function renderHow() {
    const me = state.me;
    if (!me) return;
    const odds = me.odds;
    const note = el('pets-odds-note');
    if (note && odds) {
      note.textContent = `Luck streak ${Number(odds.luckStreak || 0)} of ${Number(odds.luckCap || 40)} · luck multiplier ×${Number(odds.luckMultiplier || 1)}${odds.minRarity && odds.minRarity !== 'common' ? ` · rarity floor: ${(me.rarities.find((r) => r.key === odds.minRarity) || {}).name || odds.minRarity}+` : ''}`;
    }
    const body = el('pets-odds-body');
    if (body) body.innerHTML = oddsTableHtml(odds);
    const prism = el('pets-prismatic-note');
    if (prism && odds && odds.prismatic) {
      prism.textContent = `Prismatic variant chance: ${fmtOneIn(odds.prismatic.oneIn)} at this streak. Prismatic pets earn double coins from your squad.`;
    }
    const curve = el('pets-luck-curve');
    if (curve) {
      const anchors = [
        [0, 1],
        [5, 2.5],
        [10, 6],
        [20, 40],
        [30, 150],
        [40, 500]
      ];
      curve.innerHTML = anchors
        .map(([s, m]) => `<div class="pets-luck-cell"><strong>×${m}</strong><small>streak ${s}</small></div>`)
        .join('');
    }
    const ms = el('pets-how-milestones');
    if (ms) {
      const idx = me.index || { milestones: [] };
      ms.innerHTML = `<p class="pets-note">${Number(idx.owned || 0)} of ${Number(idx.total || 64)} creatures collected.</p><ul class="pets-milestone-list">${(idx.milestones || [])
        .map((m) => `<li class="${m.reached ? 'is-reached' : ''}"><span>${esc(m.label)}</span><span>${Number(m.count)} pets ${m.reached ? '✓' : ''}</span></li>`)
        .join('')}</ul>`;
    }
  }

  // ------------------------------------------------------------------- tabs
  function switchTab(tab) {
    const allowed = ['collection', 'leaderboard', 'how'];
    state.tab = allowed.includes(tab) ? tab : 'collection';
    document.querySelectorAll('.pets-tab').forEach((btn) => {
      const on = btn.dataset.tab === state.tab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['collection', 'leaderboard', 'how'].forEach((name) => {
      const panel = el(`pets-panel-${name}`);
      if (panel) panel.hidden = name !== state.tab;
    });
    if (state.tab === 'collection') {
      startAnim();
    } else {
      stopAnim();
    }
    if (state.tab === 'leaderboard') {
      const board = state.leaderboards[state.scope];
      if (!board) loadLeaderboard(state.scope).then(renderLeaderboard);
      else renderLeaderboard();
      if (!state.feed) loadFeed();
    }
    if (state.tab === 'how') renderHow();
    try {
      history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${state.tab}`);
    } catch (_) {
      /* ignore */
    }
  }

  function wire() {
    document.querySelectorAll('.pets-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll('[data-scope]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.scope = btn.dataset.scope;
        document.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderLeaderboard();
        const board = await loadLeaderboard(state.scope);
        if (board) renderLeaderboard();
      });
    });
    document.querySelectorAll('[data-owned]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.ownedFilter = btn.dataset.owned;
        document.querySelectorAll('[data-owned]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderCollection();
      });
    });
    const mergeAllBtn = el('pets-merge-all');
    if (mergeAllBtn) mergeAllBtn.addEventListener('click', () => mergeAll({}));
    const auto = el('pets-auto-merge');
    if (auto) {
      try {
        state.autoMerge = localStorage.getItem('petsAutoMerge') === '1';
      } catch (_) {
        state.autoMerge = false;
      }
      auto.checked = state.autoMerge;
      auto.addEventListener('change', () => {
        state.autoMerge = !!auto.checked;
        try {
          localStorage.setItem('petsAutoMerge', state.autoMerge ? '1' : '0');
        } catch (_) {
          /* ignore */
        }
        if (state.autoMerge && state.me && (state.me.pets || []).some((p) => p.mergeReady)) mergeAll({});
      });
    }
    window.addEventListener('hashchange', () => {
      const tab = (window.location.hash || '').replace('#', '');
      if (tab && tab !== state.tab) switchTab(tab);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.tab === 'collection') startAnim();
    });
  }

  async function boot() {
    wire();
    state.reduced = !!(window.VeeFX && window.VeeFX.reducedMotion());
    const hash = (window.location.hash || '').replace('#', '');
    const initialTab = hash === 'leaderboard' || hash === 'how' ? hash : 'collection';
    const [me, board] = await Promise.all([
      loadMe().catch(() => null),
      loadLeaderboard('all').catch(() => null)
    ]);
    if (board) {
      paintHeader();
      if (state.tab === 'leaderboard') renderLeaderboard();
    }
    const loading = el('pets-loading');
    if (loading) loading.hidden = true;
    if (!me) return;
    loadFeed();
    switchTab(initialTab);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
