/**
 * VeeFX — zero-dependency canvas FX engine for Veelearn's session + Arena.
 *
 * Draws every one of the 64 creatures procedurally from its catalog `art`
 * config (12 families, palettes, eyes, accessories), and powers the session
 * loader, correct-answer bursts, coin/streak pops, the luck-roll cinematic
 * (charge -> tension -> reveal -> collect), merge/fuse animations and the
 * end-of-session celebration. Optional WebAudio SFX persist a mute preference.
 *
 * Public API (window.VeeFX):
 *   createStage(canvas, opts)
 *   drawPet(ctx, creature, opts)
 *   assembleLoader(host, opts) -> controller
 *   playRoll(opts) -> Promise<'continue'|'merge'|'view'>
 *   mergeFx(opts) -> Promise
 *   fuseFx(opts) -> Promise
 *   summaryFx(opts)
 *   correctBurst(opts)
 *   rarityStyle(rarity), reducedMotion(), sfx
 */
(function (global) {
  'use strict';

  const TAU = Math.PI * 2;
  const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';
  const MUTE_KEY = 'veeFxMuted';

  const RARITY_STYLE = {
    common: { color: '#94a3b8', color2: '#cbd5e1', glow: '#e2e8f0', rank: 0, label: 'Common', reveal: 520 },
    uncommon: { color: '#22c55e', color2: '#86efac', glow: '#bbf7d0', rank: 1, label: 'Uncommon', reveal: 620 },
    rare: { color: '#3b82f6', color2: '#93c5fd', glow: '#bfdbfe', rank: 2, label: 'Rare', reveal: 780 },
    epic: { color: '#a855f7', color2: '#d8b4fe', glow: '#e9d5ff', rank: 3, label: 'Epic', reveal: 940 },
    legendary: { color: '#f59e0b', color2: '#fde68a', glow: '#fef3c7', rank: 4, label: 'Legendary', reveal: 1120 },
    mythic: { color: '#ef4444', color2: '#fda4af', glow: '#fecdd3', rank: 5, label: 'Mythic', reveal: 1320 },
    ancient: { color: '#b45309', color2: '#fbbf24', glow: '#fde68a', rank: 6, label: 'Ancient', reveal: 1540 },
    celestial: { color: '#06b6d4', color2: '#a5f3fc', glow: '#cffafe', rank: 7, label: 'Celestial', reveal: 1780 },
    ultra: { color: '#f8fafc', color2: '#c084fc', glow: '#f5f3ff', rank: 8, label: 'Ultra', reveal: 2200 },
    secret: { color: '#ec4899', color2: '#facc15', glow: '#fdf2f8', rank: 9, label: 'Secret', alias: 'Infinity', reveal: 2800 }
  };

  function rarityStyle(rarity) {
    const key = String(rarity || 'common').toLowerCase();
    return RARITY_STYLE[key] || RARITY_STYLE.common;
  }

  function reducedMotion() {
    try {
      return !!(global.matchMedia && global.matchMedia(REDUCED_QUERY).matches);
    } catch (_) {
      return false;
    }
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function rand(a, b) {
    return a + Math.random() * (b - a);
  }
  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }
  function easeOutBack(t) {
    const c = 1.70158;
    return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
  }
  function easeInQuad(t) {
    return t * t;
  }
  function prefersReduced() {
    return reducedMotion();
  }
  function makeCanvas(className) {
    const c = document.createElement('canvas');
    if (className) c.className = className;
    c.setAttribute('aria-hidden', 'true');
    return c;
  }
  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function fmtOneIn(n) {
    const v = Math.max(1, Math.round(Number(n) || 1));
    try {
      return `1 in ${v.toLocaleString('en-US')}`;
    } catch (_) {
      return `1 in ${v}`;
    }
  }

  // ------------------------------------------------------------------- sound
  const sfx = (() => {
    let ctx = null;
    let muted = (() => {
      try {
        return global.localStorage.getItem(MUTE_KEY) === '1';
      } catch (_) {
        return false;
      }
    })();
    function audio() {
      if (muted) return null;
      try {
        const Ctor = global.AudioContext || global.webkitAudioContext;
        if (!Ctor) return null;
        if (!ctx) ctx = new Ctor();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        return ctx;
      } catch (_) {
        return null;
      }
    }
    function tone({ freq = 440, to = null, dur = 0.16, type = 'sine', gain = 0.06, delay = 0 }) {
      const ac = audio();
      if (!ac) return;
      try {
        const t0 = ac.currentTime + delay;
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0);
        if (to && to !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(gain, t0 + Math.min(0.03, dur * 0.25));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g).connect(ac.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.03);
      } catch (_) {
        /* silent */
      }
    }
    return {
      isMuted: () => muted,
      setMuted(on) {
        muted = !!on;
        try {
          global.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
        } catch (_) {
          /* ignore */
        }
      },
      toggle() {
        this.setMuted(!muted);
        return muted;
      },
      tick() {
        tone({ freq: 660, dur: 0.06, type: 'triangle', gain: 0.03 });
      },
      charge(durationMs = 900) {
        const steps = 6;
        for (let i = 0; i < steps; i += 1) {
          tone({
            freq: 180 + i * 70,
            dur: 0.12,
            type: 'sawtooth',
            gain: 0.02 + i * 0.004,
            delay: (durationMs / 1000) * (i / steps)
          });
        }
      },
      reveal(rarity) {
        const rank = rarityStyle(rarity).rank;
        const base = [392, 440, 523, 587, 659, 784, 880, 988, 1175, 1319][rank] || 440;
        tone({ freq: base, dur: 0.22, type: 'triangle', gain: 0.06 });
        if (rank >= 2) tone({ freq: base * 1.5, dur: 0.3, type: 'sine', gain: 0.05, delay: 0.09 });
        if (rank >= 5) tone({ freq: base * 2, dur: 0.5, type: 'sine', gain: 0.055, delay: 0.18 });
        if (rank >= 8) {
          tone({ freq: base * 2.5, dur: 0.8, type: 'sine', gain: 0.05, delay: 0.3 });
          tone({ freq: 70, to: 35, dur: 0.8, type: 'sine', gain: 0.09, delay: 0.1 });
        }
      },
      coin() {
        tone({ freq: 988, dur: 0.08, type: 'triangle', gain: 0.045 });
        tone({ freq: 1319, dur: 0.12, type: 'triangle', gain: 0.035, delay: 0.06 });
      },
      correct() {
        tone({ freq: 523, dur: 0.12, type: 'sine', gain: 0.05 });
        tone({ freq: 784, dur: 0.18, type: 'sine', gain: 0.05, delay: 0.09 });
      },
      wrong() {
        tone({ freq: 220, to: 160, dur: 0.22, type: 'triangle', gain: 0.05 });
      },
      merge() {
        tone({ freq: 330, to: 660, dur: 0.3, type: 'sine', gain: 0.05 });
        tone({ freq: 990, dur: 0.25, type: 'triangle', gain: 0.04, delay: 0.25 });
      },
      fuse() {
        tone({ freq: 110, to: 440, dur: 0.5, type: 'sawtooth', gain: 0.035 });
        tone({ freq: 660, dur: 0.5, type: 'sine', gain: 0.055, delay: 0.35 });
      }
    };
  })();

  // ------------------------------------------------------------ creature art
  function mix(a, b, t) {
    return `color-mix` in global ? a : a;
  }

  function drawEyes(ctx, eyes, color, t, ox, oy, scale) {
    const s = scale || 1;
    const blink = Math.sin(t * 1.7) > 0.985 ? 0.15 : 1;
    ctx.save();
    ctx.translate(ox || 0, oy || 0);
    const dark = '#1e293b';
    if (eyes === 'visor') {
      ctx.fillStyle = 'rgba(15,23,42,0.88)';
      roundRect(ctx, -19 * s, -8 * s, 38 * s, 14 * s, 7 * s);
      ctx.fill();
      const glow = ctx.createLinearGradient(-16 * s, 0, 16 * s, 0);
      glow.addColorStop(0, color);
      glow.addColorStop(1, '#ffffff');
      ctx.fillStyle = glow;
      roundRect(ctx, -13 * s, -3 * s, 26 * s, 4 * s, 2 * s);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (eyes === 'closed') {
      ctx.strokeStyle = dark;
      ctx.lineWidth = 2.6 * s;
      ctx.lineCap = 'round';
      [-9 * s, 9 * s].forEach((x) => {
        ctx.beginPath();
        ctx.arc(x, 0, 5 * s, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.stroke();
      });
      ctx.restore();
      return;
    }
    if (eyes === 'sleepy') {
      ctx.strokeStyle = dark;
      ctx.lineWidth = 2.4 * s;
      ctx.lineCap = 'round';
      [-9 * s, 9 * s].forEach((x) => {
        ctx.beginPath();
        ctx.moveTo(x - 5 * s, 0);
        ctx.quadraticCurveTo(x, 4 * s, x + 5 * s, 0);
        ctx.stroke();
      });
      ctx.restore();
      return;
    }
    if (eyes === 'glow') {
      ctx.shadowColor = color;
      ctx.shadowBlur = 10 * s;
      ctx.fillStyle = color;
      [-9 * s, 9 * s].forEach((x) => {
        ctx.beginPath();
        ctx.arc(x, 0, 4.4 * s, 0, TAU);
        ctx.fill();
      });
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffffff';
      [-9 * s, 9 * s].forEach((x) => {
        ctx.beginPath();
        ctx.arc(x, -1 * s, 1.6 * s, 0, TAU);
        ctx.fill();
      });
      ctx.restore();
      return;
    }
    if (eyes === 'star') {
      ctx.fillStyle = dark;
      [-9 * s, 9 * s].forEach((x) => {
        ctx.beginPath();
        ctx.arc(x, 0, 6 * s, 0, TAU);
        ctx.fill();
      });
      ctx.fillStyle = '#fef9c3';
      [-9 * s, 9 * s].forEach((x) => star(ctx, x, 0, 4.4 * s, 4.4 * s, 5, 0.4));
      ctx.restore();
      return;
    }
    if (eyes === 'dot') {
      ctx.fillStyle = dark;
      [-9 * s, 9 * s].forEach((x) => {
        ctx.beginPath();
        ctx.arc(x, 0, 3.4 * s, 0, TAU);
        ctx.fill();
      });
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      [-10 * s, 8 * s].forEach((x) => {
        ctx.beginPath();
        ctx.arc(x, -1.2 * s, 1.1 * s, 0, TAU);
        ctx.fill();
      });
      ctx.restore();
      return;
    }
    if (eyes === 'angry') {
      [-9 * s, 9 * s].forEach((x) => {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.ellipse(x, 0, 5.4 * s, 6.4 * s * blink, 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.arc(x, 0.6 * s, 3 * s, 0, TAU);
        ctx.fill();
      });
      ctx.strokeStyle = dark;
      ctx.lineWidth = 2.2 * s;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-15 * s, -8 * s);
      ctx.lineTo(-5 * s, -5 * s);
      ctx.moveTo(15 * s, -8 * s);
      ctx.lineTo(5 * s, -5 * s);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (eyes === 'sparkle') {
      [-9 * s, 9 * s].forEach((x) => {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.ellipse(x, 0, 5.6 * s, 6.6 * s * blink, 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.arc(x, 0.5 * s, 3.1 * s, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(x - 1.2 * s, -1.4 * s, 1.3 * s, 0, TAU);
        ctx.fill();
      });
      ctx.restore();
      return;
    }
    // round (default)
    [-9 * s, 9 * s].forEach((x) => {
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.ellipse(x, 0, 5.4 * s, 6.2 * s * blink, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.beginPath();
      ctx.arc(x, 0.4 * s, 3.2 * s, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x - 1.1 * s, -1.3 * s, 1.2 * s, 0, TAU);
      ctx.fill();
    });
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function star(ctx, cx, cy, outer, inner, points, rot) {
    ctx.beginPath();
    for (let i = 0; i < points * 2; i += 1) {
      const r = i % 2 ? inner : outer;
      const a = (rot || 0) + (i * Math.PI) / points - Math.PI / 2;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  }

  function drawAccessory(ctx, acc, palette, t, eyes, family) {
    if (!acc || acc === 'none') return;
    const c1 = palette[0];
    const c2 = palette[1];
    const c3 = palette[2];
    if (acc === 'leaf') {
      ctx.save();
      ctx.translate(2, -40);
      ctx.rotate(Math.sin(t * 1.8) * 0.12 + 0.3);
      ctx.fillStyle = '#4ade80';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(16, -10, 22, 2);
      ctx.quadraticCurveTo(10, 8, 0, 0);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(2, 0);
      ctx.lineTo(18, -1);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (acc === 'bow') {
      ctx.save();
      if (family === 'bird') {
        ctx.translate(18, -27 + Math.sin(t * 2.4) * 0.8);
        ctx.rotate(0.24);
        ctx.scale(0.82, 0.82);
      } else {
        ctx.translate(0, -36);
      }
      ctx.fillStyle = '#f472b6';
      [-1, 1].forEach((s) => {
        ctx.beginPath();
        ctx.ellipse(s * 11, 0, 10, 6.5, s * 0.35, 0, TAU);
        ctx.fill();
      });
      ctx.fillStyle = '#fbcfe8';
      ctx.beginPath();
      ctx.arc(0, 0, 4.4, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(190,24,93,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-16, -2);
      ctx.quadraticCurveTo(-10, 1, -4, 0);
      ctx.moveTo(16, -2);
      ctx.quadraticCurveTo(10, 1, 4, 0);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (acc === 'fin') {
      ctx.save();
      ctx.fillStyle = c2;
      ctx.beginPath();
      ctx.moveTo(0, -42);
      ctx.quadraticCurveTo(14, -54, 8, -32);
      ctx.quadraticCurveTo(2, -36, 0, -42);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'antenna') {
      ctx.save();
      ctx.strokeStyle = c2;
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      const sway = Math.sin(t * 2.4) * 3;
      ctx.beginPath();
      ctx.moveTo(0, -34);
      ctx.quadraticCurveTo(sway, -46, sway, -52);
      ctx.stroke();
      ctx.fillStyle = '#38bdf8';
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(sway, -54, 4, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'flower') {
      ctx.save();
      ctx.translate(16, -34);
      ctx.fillStyle = '#fda4af';
      for (let i = 0; i < 5; i += 1) {
        const a = (i / 5) * TAU + Math.sin(t) * 0.05;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 6, Math.sin(a) * 6, 4.4, 0, TAU);
        ctx.fill();
      }
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(0, 0, 3.6, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'scarf') {
      ctx.save();
      ctx.fillStyle = '#ef4444';
      roundRect(ctx, -24, 24, 48, 11, 5.5);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(14, 32);
      ctx.quadraticCurveTo(26, 38, 22 + Math.sin(t * 2) * 3, 50);
      ctx.lineTo(12 + Math.sin(t * 2) * 3, 48);
      ctx.quadraticCurveTo(16, 40, 10, 34);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      roundRect(ctx, -22, 27, 44, 2.4, 1.2);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'shell') {
      ctx.save();
      ctx.translate(0, 8);
      ctx.fillStyle = c3;
      ctx.beginPath();
      ctx.arc(0, 0, 26, Math.PI, TAU);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      ctx.lineWidth = 1.6;
      for (let i = -2; i <= 2; i += 1) {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(i * 11, -22);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    if (acc === 'halo') {
      ctx.save();
      ctx.translate(0, -44 + Math.sin(t * 2) * 2);
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 4;
      ctx.shadowColor = '#fde047';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.ellipse(0, 0, 22, 6, 0, 0, TAU);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (acc === 'horn') {
      ctx.save();
      ctx.fillStyle = c3;
      [-1, 1].forEach((s) => {
        ctx.beginPath();
        ctx.moveTo(s * 14, -30);
        ctx.quadraticCurveTo(s * 26, -42, s * 18, -50);
        ctx.quadraticCurveTo(s * 12, -40, s * 8, -32);
        ctx.closePath();
        ctx.fill();
      });
      ctx.restore();
      return;
    }
    if (acc === 'bell') {
      ctx.save();
      ctx.translate(0, 30);
      ctx.rotate(Math.sin(t * 3) * 0.18);
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(0, 0, 6.5, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#92400e';
      ctx.beginPath();
      ctx.arc(0, 4, 1.8, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'crown') {
      ctx.save();
      ctx.translate(0, -34);
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-20, 4);
      ctx.lineTo(-22, -12);
      ctx.lineTo(-10, -4);
      ctx.lineTo(0, -16);
      ctx.lineTo(10, -4);
      ctx.lineTo(22, -12);
      ctx.lineTo(20, 4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f472b6';
      ctx.beginPath();
      ctx.arc(0, -5, 2.6, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'ring') {
      ctx.save();
      ctx.translate(0, 10 + Math.sin(t * 1.8) * 2);
      ctx.rotate(-0.25);
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 3;
      ctx.shadowColor = '#fde047';
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.ellipse(0, 0, 40, 11, 0, 0, TAU);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (acc === 'orbit') {
      ctx.save();
      ctx.translate(0, -4);
      ctx.rotate(0.35);
      ctx.strokeStyle = hexA(c3, 0.75);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, 38, 12, 0, 0, TAU);
      ctx.stroke();
      const a = t * 1.6;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(Math.cos(a) * 38, Math.sin(a) * 12, 3.2, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'lantern') {
      ctx.save();
      ctx.strokeStyle = c3;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -30);
      ctx.quadraticCurveTo(14, -46, 18, -40);
      ctx.stroke();
      ctx.translate(18, -36);
      ctx.fillStyle = '#fde047';
      ctx.shadowColor = '#fde047';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(0, 0, 5.4, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (acc === 'gem') {
      ctx.save();
      ctx.translate(0, -43 + Math.sin(t * 2.2) * 2.2);
      ctx.rotate(Math.sin(t * 1.5) * 0.08);
      const g = ctx.createLinearGradient(0, -11, 0, 11);
      g.addColorStop(0, '#f0f9ff');
      g.addColorStop(0.45, c3);
      g.addColorStop(1, '#38bdf8');
      ctx.fillStyle = g;
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 1.3;
      ctx.shadowColor = '#7dd3fc';
      ctx.shadowBlur = 9;
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(9, -2);
      ctx.lineTo(0, 11);
      ctx.lineTo(-9, -2);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-9, -2);
      ctx.lineTo(9, -2);
      ctx.moveTo(0, -11);
      ctx.lineTo(0, 11);
      ctx.stroke();
      const tw = 0.55 + Math.sin(t * 4.2) * 0.35;
      ctx.fillStyle = `rgba(255,255,255,${tw})`;
      star(ctx, 8, -10, 4, 1.6, 4, t * 0.6);
      ctx.restore();
      return;
    }
    if (acc === 'mask') {
      ctx.save();
      ctx.translate(0, -6 + Math.sin(t * 1.8) * 0.6);
      ctx.fillStyle = 'rgba(15,23,42,0.68)';
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-21, -6);
      ctx.quadraticCurveTo(0, -13, 21, -6);
      ctx.quadraticCurveTo(23, 4, 12, 6);
      ctx.quadraticCurveTo(4, 7, 0, 2);
      ctx.quadraticCurveTo(-4, 7, -12, 6);
      ctx.quadraticCurveTo(-23, 4, -21, -6);
      ctx.closePath();
      ctx.moveTo(-3.4, -1);
      ctx.ellipse(-9, -1, 5.8, 4.8, -0.1, 0, TAU, true);
      ctx.moveTo(14.8, -1);
      ctx.ellipse(9, -1, 5.8, 4.8, 0.1, 0, TAU, true);
      ctx.fill('evenodd');
      ctx.stroke();
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(20, -9, 2.2, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }
  }

  function drawFamilyBody(ctx, family, palette, t) {
    const [c1, c2, c3] = palette;
    const bob = Math.sin(t * 2.1) * 2.2;
    switch (family) {
      case 'slime': {
        const sq = Math.sin(t * 2.4) * 0.05;
        ctx.save();
        ctx.scale(1 + sq, 1 - sq);
        const g = ctx.createRadialGradient(-12, -14, 4, 0, 6, 46);
        g.addColorStop(0, c3);
        g.addColorStop(0.45, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(-34, 26);
        ctx.bezierCurveTo(-42, -6, -22, -34, 0, -34);
        ctx.bezierCurveTo(22, -34, 42, -6, 34, 26);
        ctx.bezierCurveTo(26, 36, -26, 36, -34, 26);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.beginPath();
        ctx.ellipse(-16, -16, 9, 5.5, -0.5, 0, TAU);
        ctx.fill();
        ctx.restore();
        return { eyeY: -2 };
      }
      case 'fox': {
        ctx.save();
        ctx.translate(0, bob * 0.4);
        // tail
        ctx.save();
        ctx.translate(26, 14);
        ctx.rotate(Math.sin(t * 2.2) * 0.22 - 0.2);
        const tg = ctx.createLinearGradient(0, 0, 28, -22);
        tg.addColorStop(0, c2);
        tg.addColorStop(0.75, c1);
        tg.addColorStop(1, c3);
        ctx.fillStyle = tg;
        ctx.beginPath();
        ctx.moveTo(-4, 4);
        ctx.quadraticCurveTo(26, 2, 30, -24);
        ctx.quadraticCurveTo(12, -18, -6, -6);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        // ears
        ctx.fillStyle = c2;
        [-1, 1].forEach((s) => {
          ctx.beginPath();
          ctx.moveTo(s * 12, -26);
          ctx.lineTo(s * 28, -44);
          ctx.lineTo(s * 28, -18);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = c3;
          ctx.beginPath();
          ctx.moveTo(s * 17, -28);
          ctx.lineTo(s * 25, -38);
          ctx.lineTo(s * 24, -24);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = c2;
        });
        // head
        const g = ctx.createLinearGradient(0, -30, 0, 34);
        g.addColorStop(0, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(0, 0, 32, 30, 0, 0, TAU);
        ctx.fill();
        // muzzle
        ctx.fillStyle = c3;
        ctx.beginPath();
        ctx.ellipse(0, 12, 17, 13, 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.ellipse(0, 8, 4.4, 3.4, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
        return { eyeY: -2 };
      }
      case 'bird': {
        // Round chick: plump body, big eyes, small centered beak, flapping
        // wings, little orange feet, head tuft, rosy cheeks and a tail puff.
        const bounce = Math.sin(t * 3.4) * 1.4;
        ctx.save();
        ctx.translate(0, bob * 0.35 + bounce);
        // tail feathers (behind the body)
        ctx.save();
        ctx.translate(-24, 12);
        ctx.rotate(Math.sin(t * 3.2) * 0.16 - 0.25);
        [-1, 0, 1].forEach((i) => {
          ctx.save();
          ctx.rotate(i * 0.26);
          ctx.fillStyle = i === 0 ? c2 : c1;
          ctx.strokeStyle = hexA(c2, 0.65);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.quadraticCurveTo(-16, -7 + i * 2, -26, -1 + i * 5);
          ctx.quadraticCurveTo(-14, 7 + i * 2, 0, 4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        });
        ctx.restore();
        // little feet
        [-10, 10].forEach((fx, i) => {
          const tap = Math.max(0, Math.sin(t * 2.8 + i * 1.4)) * 1.6;
          ctx.save();
          ctx.translate(fx, 29 + tap);
          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 3.2;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(0, 7);
          ctx.stroke();
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 3;
          [-6, 0, 6].forEach((tx, ti) => {
            ctx.beginPath();
            ctx.moveTo(0, 7);
            ctx.lineTo(tx, 11 + (ti === 1 ? 1.5 : 0));
            ctx.stroke();
          });
          ctx.restore();
        });
        // flapping wings (behind the body so the round belly stays clean)
        const flap = 0.2 + Math.sin(t * 5.2) * 0.34;
        [-1, 1].forEach((side) => {
          ctx.save();
          ctx.translate(side * 23, 2);
          ctx.rotate(side * flap);
          ctx.scale(side, 1);
          ctx.fillStyle = c2;
          ctx.strokeStyle = hexA(c1, 0.75);
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(-2, -5);
          ctx.quadraticCurveTo(15, -15, 27, -7);
          ctx.quadraticCurveTo(31, 2, 20, 13);
          ctx.quadraticCurveTo(8, 11, -2, 5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.strokeStyle = hexA(c3, 0.55);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(3, 0);
          ctx.quadraticCurveTo(12, 1, 21, 5);
          ctx.stroke();
          ctx.restore();
        });
        // plump round body
        const g = ctx.createRadialGradient(-10, -12, 4, 0, 4, 40);
        g.addColorStop(0, c3);
        g.addColorStop(0.42, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.strokeStyle = hexA(c2, 0.45);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(0, 2, 30, 30, 0, 0, TAU);
        ctx.fill();
        ctx.stroke();
        // soft belly patch
        const belly = ctx.createLinearGradient(0, 4, 0, 27);
        belly.addColorStop(0, hexA(c3, 0.85));
        belly.addColorStop(1, hexA(c3, 0.35));
        ctx.fillStyle = belly;
        ctx.beginPath();
        ctx.ellipse(0, 12, 18, 15, 0, 0, TAU);
        ctx.fill();
        // glossy highlight
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.beginPath();
        ctx.ellipse(-15, -14, 8, 4.6, -0.55, 0, TAU);
        ctx.fill();
        // head tuft
        ctx.save();
        ctx.translate(0, -28);
        ctx.rotate(Math.sin(t * 2.6) * 0.12);
        [-1, 0, 1].forEach((i) => {
          ctx.save();
          ctx.rotate(i * 0.32);
          ctx.fillStyle = i === 0 ? c1 : i < 0 ? c2 : c3;
          ctx.strokeStyle = hexA(c2, 0.55);
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(-3, 2);
          ctx.quadraticCurveTo(-2, -12, 1, -17 - (i === 0 ? 2 : 0));
          ctx.quadraticCurveTo(4, -9, 3, 2);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        });
        ctx.restore();
        // rosy cheeks
        const blush = 0.38 + Math.sin(t * 2.2) * 0.08;
        ctx.fillStyle = `rgba(244,114,182,${blush})`;
        [-20, 20].forEach((cx) => {
          ctx.beginPath();
          ctx.ellipse(cx, 1, 6, 4, cx < 0 ? -0.15 : 0.15, 0, TAU);
          ctx.fill();
        });
        // small centered orange beak below the eyes
        ctx.fillStyle = '#f59e0b';
        ctx.strokeStyle = '#c2740a';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(0, -1);
        ctx.quadraticCurveTo(6.5, 1, 7, 4.5);
        ctx.quadraticCurveTo(0, 11.5, -7, 4.5);
        ctx.quadraticCurveTo(-6.5, 1, 0, -1);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.beginPath();
        ctx.ellipse(-2.4, 2.2, 2.4, 1.4, -0.3, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = 'rgba(146,64,14,0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-4.5, 5.2);
        ctx.quadraticCurveTo(0, 7.4, 4.5, 5.2);
        ctx.stroke();
        ctx.restore();
        return { eyeY: -7, eyeScale: 1.3 };
      }
      case 'dragon': {
        ctx.save();
        ctx.translate(0, bob * 0.5);
        // wings
        [-1, 1].forEach((s) => {
          ctx.save();
          ctx.scale(s, 1);
          ctx.rotate(Math.sin(t * 3) * 0.16);
          ctx.fillStyle = c2;
          ctx.beginPath();
          ctx.moveTo(18, -4);
          ctx.quadraticCurveTo(46, -34, 52, -4);
          ctx.quadraticCurveTo(40, -2, 44, 14);
          ctx.quadraticCurveTo(30, 4, 18, 14);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        });
        // horns
        ctx.fillStyle = c3;
        [-1, 1].forEach((s) => {
          ctx.beginPath();
          ctx.moveTo(s * 12, -26);
          ctx.quadraticCurveTo(s * 22, -42, s * 28, -40);
          ctx.quadraticCurveTo(s * 20, -34, s * 18, -22);
          ctx.closePath();
          ctx.fill();
        });
        // head
        const g = ctx.createLinearGradient(0, -30, 0, 32);
        g.addColorStop(0, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(0, 0, 28, 27, 0, 0, TAU);
        ctx.fill();
        // snout
        ctx.fillStyle = c1;
        ctx.beginPath();
        ctx.ellipse(0, 12, 19, 13, 0, 0, TAU);
        ctx.fill();
        // nostrils
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        [-5, 5].forEach((x) => {
          ctx.beginPath();
          ctx.arc(x, 15, 1.6, 0, TAU);
          ctx.fill();
        });
        ctx.restore();
        return { eyeY: -3 };
      }
      case 'ghost': {
        ctx.save();
        ctx.translate(0, -2 + Math.sin(t * 1.6) * 3);
        const g = ctx.createLinearGradient(0, -34, 0, 40);
        g.addColorStop(0, c3);
        g.addColorStop(0.45, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(-30, 28);
        ctx.lineTo(-30, -4);
        ctx.bezierCurveTo(-30, -32, 30, -32, 30, -4);
        ctx.lineTo(30, 28);
        for (let i = 0; i < 4; i += 1) {
          const x0 = 30 - i * 15;
          const dip = Math.sin(t * 3 + i * 1.3) * 4;
          ctx.quadraticCurveTo(x0 - 7.5, 38 + dip, x0 - 15, 28);
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.3)';
        ctx.beginPath();
        ctx.ellipse(-13, -16, 8, 5, -0.4, 0, TAU);
        ctx.fill();
        ctx.restore();
        return { eyeY: -6 };
      }
      case 'robot': {
        ctx.save();
        ctx.translate(0, bob * 0.3);
        // body
        const bg = ctx.createLinearGradient(-24, 6, 24, 36);
        bg.addColorStop(0, c1);
        bg.addColorStop(1, c2);
        ctx.fillStyle = bg;
        roundRect(ctx, -22, 10, 44, 28, 9);
        ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.15)';
        roundRect(ctx, -12, 20, 24, 4, 2);
        ctx.fill();
        // head
        const hg = ctx.createLinearGradient(-28, -30, 28, 20);
        hg.addColorStop(0, c3);
        hg.addColorStop(0.5, c1);
        hg.addColorStop(1, c2);
        ctx.fillStyle = hg;
        roundRect(ctx, -28, -30, 56, 44, 13);
        ctx.fill();
        // ears
        ctx.fillStyle = c2;
        [-1, 1].forEach((s) => {
          roundRect(ctx, s * 28 - (s > 0 ? 0 : 6), -14, 6, 14, 3);
          ctx.fill();
        });
        // bolts
        ctx.fillStyle = 'rgba(15,23,42,0.45)';
        [-20, 20].forEach((x) => {
          ctx.beginPath();
          ctx.arc(x, -24, 2.2, 0, TAU);
          ctx.fill();
        });
        ctx.restore();
        return { eyeY: -8 };
      }
      case 'elemental': {
        ctx.save();
        ctx.translate(0, bob * 0.6);
        // aura swirls
        for (let i = 0; i < 3; i += 1) {
          ctx.save();
          ctx.rotate(t * (0.7 + i * 0.25) + i * 2.1);
          ctx.strokeStyle = i % 2 ? c2 : c3;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 3.4;
          ctx.beginPath();
          ctx.ellipse(0, 0, 36 - i * 4, 15, 0, 0, Math.PI * 1.4);
          ctx.stroke();
          ctx.restore();
        }
        const g = ctx.createRadialGradient(-6, -8, 3, 0, 0, 32);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.35, c3);
        g.addColorStop(0.75, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.shadowColor = c1;
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(0, 0, 28 + Math.sin(t * 3) * 1.5, 0, TAU);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.restore();
        return { eyeY: -3 };
      }
      case 'serpent': {
        ctx.save();
        ctx.translate(0, 2);
        ctx.lineCap = 'round';
        const g = ctx.createLinearGradient(-30, 30, 30, -30);
        g.addColorStop(0, c2);
        g.addColorStop(0.5, c1);
        g.addColorStop(1, c3);
        ctx.strokeStyle = g;
        ctx.lineWidth = 15;
        ctx.beginPath();
        const wave = Math.sin(t * 2.6) * 6;
        ctx.moveTo(-26, 32);
        ctx.bezierCurveTo(-36, 12, 2, 12 + wave, 4, 2);
        ctx.bezierCurveTo(6, -10, -12, -18, 0, -24);
        ctx.stroke();
        ctx.fillStyle = c1;
        ctx.beginPath();
        ctx.ellipse(4, -22, 19, 15, 0.15, 0, TAU);
        ctx.fill();
        ctx.fillStyle = c3;
        ctx.beginPath();
        ctx.ellipse(6, -14, 11, 7, 0.15, 0, TAU);
        ctx.fill();
        ctx.restore();
        return { eyeY: -24, eyeScale: 0.8 };
      }
      case 'jelly': {
        ctx.save();
        ctx.translate(0, -4 + Math.sin(t * 1.9) * 3);
        // tentacles
        ctx.strokeStyle = c2;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        [-16, -6, 6, 16].forEach((x, i) => {
          ctx.beginPath();
          ctx.moveTo(x, 18);
          ctx.quadraticCurveTo(x + Math.sin(t * 2.6 + i) * 7, 32, x + Math.sin(t * 2.6 + i + 1) * 4, 44);
          ctx.stroke();
        });
        const g = ctx.createRadialGradient(-8, -14, 4, 0, -2, 40);
        g.addColorStop(0, c3);
        g.addColorStop(0.5, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, 30, Math.PI, TAU);
        ctx.quadraticCurveTo(30, 22, 0, 20);
        ctx.quadraticCurveTo(-30, 22, -30, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.beginPath();
        ctx.ellipse(-12, -14, 8, 5, -0.4, 0, TAU);
        ctx.fill();
        ctx.restore();
        return { eyeY: 2 };
      }
      case 'cosmic': {
        ctx.save();
        ctx.translate(0, bob * 0.5);
        ctx.save();
        ctx.rotate(-0.35 + Math.sin(t * 0.8) * 0.08);
        ctx.strokeStyle = c3;
        ctx.lineWidth = 4;
        ctx.globalAlpha = 0.8;
        ctx.beginPath();
        ctx.ellipse(0, 2, 42, 13, 0, 0, TAU);
        ctx.stroke();
        ctx.restore();
        const g = ctx.createRadialGradient(-10, -12, 4, 0, 0, 34);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.35, c1);
        g.addColorStop(0.8, c2);
        g.addColorStop(1, '#1e1b4b');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, 28, 0, TAU);
        ctx.fill();
        ctx.fillStyle = c3;
        [[-14, -8, 2.2], [10, 8, 1.8], [-4, 12, 1.4], [14, -12, 1.6]].forEach(([x, y, r]) => {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, TAU);
          ctx.fill();
        });
        // orbiting moon
        const oa = t * 1.4;
        ctx.fillStyle = c3;
        ctx.beginPath();
        ctx.arc(Math.cos(oa) * 40, Math.sin(oa) * 12 + 2, 4, 0, TAU);
        ctx.fill();
        ctx.restore();
        return { eyeY: -2 };
      }
      case 'golem': {
        ctx.save();
        ctx.translate(0, bob * 0.2);
        const g = ctx.createLinearGradient(-30, -30, 30, 36);
        g.addColorStop(0, c3);
        g.addColorStop(0.45, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        // arms
        [-1, 1].forEach((s) => {
          roundRect(ctx, s * 32 - (s > 0 ? 0 : 14), -4 + Math.sin(t * 2 + s) * 2, 14, 26, 5);
          ctx.fill();
        });
        // body/head block
        roundRect(ctx, -28, -28, 56, 56, 12);
        ctx.fill();
        // cracks
        ctx.strokeStyle = c3;
        ctx.globalAlpha = 0.7;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-12, -12);
        ctx.lineTo(-4, -2);
        ctx.lineTo(-10, 8);
        ctx.moveTo(16, -18);
        ctx.lineTo(10, -6);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.restore();
        return { eyeY: -6, eyeScale: 0.9 };
      }
      case 'fish': {
        ctx.save();
        ctx.translate(0, bob * 0.8);
        // tail
        ctx.fillStyle = c2;
        ctx.save();
        ctx.translate(-28, 0);
        ctx.rotate(Math.sin(t * 3.4) * 0.3);
        ctx.beginPath();
        ctx.moveTo(4, 0);
        ctx.lineTo(-16, -16);
        ctx.lineTo(-12, 0);
        ctx.lineTo(-16, 16);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        // body
        const g = ctx.createLinearGradient(0, -24, 0, 26);
        g.addColorStop(0, c3);
        g.addColorStop(0.45, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(0, 0, 32, 24, 0, 0, TAU);
        ctx.fill();
        // dorsal fin
        ctx.fillStyle = c2;
        ctx.beginPath();
        ctx.moveTo(-4, -22);
        ctx.quadraticCurveTo(8, -40, 18, -18);
        ctx.closePath();
        ctx.fill();
        // scales
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1.4;
        for (let i = 0; i < 3; i += 1) {
          ctx.beginPath();
          ctx.arc(-6 + i * 10, 2, 5, -0.9, 0.9);
          ctx.stroke();
        }
        ctx.restore();
        return { eyeY: -3, eyeScale: 0.85 };
      }
      default: {
        const g = ctx.createRadialGradient(-8, -10, 4, 0, 0, 34);
        g.addColorStop(0, c3);
        g.addColorStop(0.5, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, 30, 0, TAU);
        ctx.fill();
        return { eyeY: -2 };
      }
    }
  }

  /**
   * Draw one creature at (x, y) scaled to `size` px tall. Fully deterministic
   * for a given `t` so idle animations run off requestAnimationFrame.
   */
  function drawPet(ctx, creature, opts) {
    if (!ctx || !creature) return;
    const o = opts || {};
    const art = creature.art || {};
    const style = rarityStyle(creature.rarity);
    const palette = o.silhouette
      ? ['#1f2937', '#111827', '#374151']
      : Array.isArray(art.palette) && art.palette.length >= 3
        ? art.palette
        : [style.color, style.color2, style.glow];
    const size = Number(o.size) || 96;
    const x = Number(o.x) || 0;
    const y = Number(o.y) || 0;
    const t = Number(o.t) || 0;
    const scale = size / 100;
    const variant = o.variant || creature.variant || 'normal';
    const prismatic = variant === 'prismatic' && !o.silhouette;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (o.glow !== false && !o.silhouette) {
      const gr = ctx.createRadialGradient(0, 2, 4, 0, 2, 62);
      gr.addColorStop(0, hexA(style.color, 0.34));
      gr.addColorStop(0.6, hexA(style.color, 0.12));
      gr.addColorStop(1, hexA(style.color, 0));
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(0, 2, 62, 0, TAU);
      ctx.fill();
      if (prismatic) {
        ctx.save();
        ctx.globalAlpha = 0.55 + Math.sin(t * 3) * 0.2;
        ctx.strokeStyle = `hsl(${(t * 60) % 360}, 90%, 65%)`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 52, 0, TAU);
        ctx.stroke();
        ctx.restore();
      }
    }

    // ground shadow
    if (!o.noShadow) {
      ctx.fillStyle = 'rgba(15,23,42,0.16)';
      ctx.beginPath();
      ctx.ellipse(0, 44, 26, 7, 0, 0, TAU);
      ctx.fill();
    }

    const face = drawFamilyBody(ctx, art.family || 'slime', palette, t) || { eyeY: 0 };
    if (!o.silhouette) {
      const eyeScale = (face.eyeScale || 1) * 1;
      drawEyes(ctx, art.eyes || 'round', style.color, t, 0, face.eyeY == null ? 0 : face.eyeY, eyeScale);
      drawAccessory(ctx, art.accessory || 'none', palette, t, art.eyes, art.family || 'slime');
      if (art.family === 'fish' || art.family === 'jelly') {
        // little bubbles
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        for (let i = 0; i < 3; i += 1) {
          const bx = 30 + Math.sin(t * 1.4 + i * 2) * 5;
          const by = 10 - ((t * 16 + i * 15) % 40);
          ctx.beginPath();
          ctx.arc(bx, by, 2.6 - i * 0.4, 0, TAU);
          ctx.fill();
        }
      }
    } else {
      // Flatten every shape (beaks, visors, etc.) into one clean silhouette.
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = '#111827';
      ctx.fillRect(-72, -72, 144, 144);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.restore();
  }

  function hexA(hex, alpha) {
    const h = String(hex || '#94a3b8').replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(full.slice(0, 6), 16);
    if (!Number.isFinite(n)) return `rgba(148,163,184,${alpha})`;
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // ------------------------------------------------------------------- stage
  function createStage(canvas, opts) {
    if (!canvas || !canvas.getContext) return null;
    const o = opts || {};
    const ctx = canvas.getContext('2d');
    const particles = [];
    const rings = [];
    const beams = [];
    const flashes = [];
    const pets = [];
    const rays = [];
    let w = 0;
    let h = 0;
    let dpr = 1;
    let raf = 0;
    let last = 0;
    let time = 0;
    let destroyed = false;
    let timeScale = 1;
    let timeScaleUntil = 0;
    let ambient = null;
    let ambientAcc = 0;
    let underlay = null;
    let shakeMag = 0;
    let shakeUntil = 0;
    let ro = null;
    let visibilityBound = false;
    let reduced = reducedMotion();

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const cw = Math.max(1, rect.width || canvas.clientWidth || (o.width || 320));
      const ch = Math.max(1, rect.height || canvas.clientHeight || (o.height || 200));
      dpr = Math.min(2, global.devicePixelRatio || 1);
      w = cw;
      h = ch;
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reduced || !running()) draw();
    }

    function running() {
      return !!raf;
    }

    function start() {
      if (destroyed || raf) return;
      if (global.document && global.document.hidden) return;
      last = 0;
      raf = global.requestAnimationFrame(loop);
    }

    function stop() {
      if (raf) global.cancelAnimationFrame(raf);
      raf = 0;
    }

    function loop(ts) {
      raf = 0;
      if (destroyed) return;
      if (global.document && global.document.hidden) return;
      const now = ts || 0;
      const rawDt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      if (timeScaleUntil && now > timeScaleUntil) {
        timeScale = 1;
        timeScaleUntil = 0;
      }
      const dt = rawDt * timeScale;
      time += dt;
      step(dt, now);
      draw(now);
      if (hasWork(now)) start();
    }

    function hasWork(now) {
      if (particles.length || rings.length || beams.length || flashes.length || rays.length || pets.length) return true;
      if (underlay && !reduced) return true;
      if (ambient && !reduced) return true;
      if (shakeUntil && now < shakeUntil) return true;
      return false;
    }

    function step(dt, now) {
      // ambient emitter
      if (ambient && !reduced) {
        ambientAcc += dt * (ambient.rate || 8);
        while (ambientAcc >= 1) {
          ambientAcc -= 1;
          spawnAmbient();
        }
      }
      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          particles.splice(i, 1);
          continue;
        }
        p.vy += (p.gravity || 0) * dt;
        p.vx *= Math.pow(p.drag == null ? 0.985 : p.drag, dt * 60);
        p.vy *= Math.pow(p.drag == null ? 0.985 : p.drag, dt * 60);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += (p.vr || 0) * dt;
        if (p.kind === 'confetti') p.flip += dt * 7;
      }
      for (let i = rings.length - 1; i >= 0; i -= 1) {
        const r = rings[i];
        r.life += dt;
        if (r.life >= r.maxLife) rings.splice(i, 1);
      }
      for (let i = beams.length - 1; i >= 0; i -= 1) {
        const b = beams[i];
        b.life += dt;
        if (b.life >= b.maxLife) beams.splice(i, 1);
      }
      for (let i = flashes.length - 1; i >= 0; i -= 1) {
        const f = flashes[i];
        f.life += dt;
        if (f.life >= f.maxLife) flashes.splice(i, 1);
      }
      for (let i = rays.length - 1; i >= 0; i -= 1) {
        const r = rays[i];
        r.life += dt;
        if (r.life >= r.maxLife) rays.splice(i, 1);
      }
      for (let i = pets.length - 1; i >= 0; i -= 1) {
        const p = pets[i];
        p.life += dt;
        if (p.life >= p.maxLife) pets.splice(i, 1);
      }
      if (shakeUntil && now >= shakeUntil) shakeMag = 0;
    }

    function spawnAmbient() {
      if (!ambient) return;
      const kind = ambient.kind || 'spark';
      const color = ambient.color || '#a78bfa';
      const p = {
        kind: kind === 'spark' ? 'spark' : kind,
        x: rand(0, w),
        y: ambient.fromTop === false ? rand(h * 0.2, h) : h + 8,
        vx: rand(-12, 12),
        vy: kind === 'ember' ? rand(-46, -20) : kind === 'bubble' ? rand(-28, -12) : rand(-22, -8),
        life: 0,
        maxLife: rand(3.2, 6.5),
        size: rand(2, 5),
        color,
        color2: ambient.color2 || '#ffffff',
        rot: rand(0, TAU),
        vr: rand(-2, 2),
        gravity: kind === 'ember' ? -8 : 4,
        drag: 0.995,
        alpha: rand(0.35, 0.8),
        shape: kind
      };
      if (kind === 'bubble') p.vy = rand(-36, -18);
      particles.push(p);
    }

    function draw(now) {
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      if (shakeMag && now < shakeUntil) {
        ctx.translate(rand(-shakeMag, shakeMag), rand(-shakeMag, shakeMag));
      }
      if (underlay) underlay(ctx, w, h, time, now);
      // rays behind
      for (const r of rays) {
        const p = r.life / r.maxLife;
        const alpha = Math.sin(Math.PI * clamp(p, 0, 1)) * (r.alpha == null ? 0.55 : r.alpha);
        const cx = r.x == null ? w / 2 : r.x;
        const cy = r.y == null ? h / 2 : r.y;
        const rad = r.radius || Math.max(w, h) * 0.8;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((r.rot || 0) + p * (r.spin || 0.4));
        ctx.globalAlpha = alpha;
        const count = r.count || 14;
        for (let i = 0; i < count; i += 1) {
          const a0 = (i / count) * TAU;
          const a1 = a0 + TAU / count / 2.4;
          const grd = ctx.createRadialGradient(0, 0, 4, 0, 0, rad);
          grd.addColorStop(0, r.color || '#fff');
          grd.addColorStop(0.65, r.color2 || r.color || '#fff');
          grd.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = grd;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, rad, a0, a1);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      // beams
      for (const b of beams) {
        const p = b.life / b.maxLife;
        const alpha = Math.sin(Math.PI * clamp(p, 0, 1)) * (b.alpha == null ? 0.7 : b.alpha);
        ctx.save();
        ctx.globalAlpha = alpha;
        const grd = ctx.createLinearGradient(b.x, b.y0, b.x, b.y1);
        grd.addColorStop(0, 'rgba(255,255,255,0)');
        grd.addColorStop(0.35, b.color || '#fff');
        grd.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grd;
        const spread = (b.width || 24) * (0.6 + p * 0.8);
        ctx.beginPath();
        ctx.moveTo(b.x - spread * 0.25, b.y0);
        ctx.lineTo(b.x + spread * 0.25, b.y0);
        ctx.lineTo(b.x + spread, b.y1);
        ctx.lineTo(b.x - spread, b.y1);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      // rings
      for (const r of rings) {
        const p = r.life / r.maxLife;
        const e = easeOutCubic(clamp(p, 0, 1));
        const radius = lerp(r.r0 || 6, r.r1 || 120, e);
        ctx.save();
        ctx.globalAlpha = (1 - p) * (r.alpha == null ? 0.9 : r.alpha);
        ctx.strokeStyle = r.color || '#fff';
        ctx.lineWidth = Math.max(1, (r.width || 5) * (1 - p));
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, TAU);
        ctx.stroke();
        ctx.restore();
      }
      // pets
      for (const p of pets) {
        const alpha = Math.min(1, p.life / 0.25) * Math.min(1, (p.maxLife - p.life) / 0.3);
        ctx.save();
        ctx.globalAlpha = clamp(alpha, 0, 1);
        drawPet(ctx, p.creature, {
          x: p.x,
          y: p.y + Math.sin(time * 2 + (p.phase || 0)) * (p.bob == null ? 4 : p.bob),
          size: p.size,
          t: time + (p.phase || 0),
          variant: p.variant,
          glow: p.glow !== false
        });
        ctx.restore();
      }
      // particles
      for (const p of particles) {
        const pLife = clamp(p.life / p.maxLife, 0, 1);
        const alpha = p.alpha == null ? 1 - pLife : p.alpha * (1 - pLife * pLife);
        ctx.save();
        ctx.globalAlpha = clamp(alpha, 0, 1);
        ctx.translate(p.x, p.y);
        if (p.kind === 'spark' || p.kind === 'ember' || p.kind === 'star') {
          ctx.rotate(p.rot);
          const s = p.size * (p.kind === 'star' ? 1 : 1 - pLife * 0.5);
          if (p.kind === 'star') {
            ctx.fillStyle = p.color || '#fde047';
            star(ctx, 0, 0, s * 1.8, s * 0.7, 5, p.rot);
          } else {
            const grd = ctx.createRadialGradient(0, 0, 0, 0, 0, s * 2.2);
            grd.addColorStop(0, '#ffffff');
            grd.addColorStop(0.35, p.color || '#fde047');
            grd.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = grd;
            ctx.beginPath();
            ctx.arc(0, 0, s * 2.2, 0, TAU);
            ctx.fill();
          }
        } else if (p.kind === 'coin') {
          const squash = Math.abs(Math.cos(p.life * 7 + p.rot));
          ctx.scale(0.35 + squash * 0.65, 1);
          ctx.fillStyle = '#facc15';
          ctx.strokeStyle = '#b45309';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 1.6, 0, TAU);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#fef08a';
          ctx.beginPath();
          ctx.arc(-p.size * 0.4, -p.size * 0.4, p.size * 0.5, 0, TAU);
          ctx.fill();
        } else if (p.kind === 'confetti') {
          ctx.rotate(p.rot);
          ctx.scale(1, 0.3 + Math.abs(Math.cos(p.flip || 0)) * 0.7);
          ctx.fillStyle = p.color || '#f472b6';
          ctx.fillRect(-p.size, -p.size * 0.55, p.size * 2, p.size * 1.1);
        } else if (p.kind === 'bubble') {
          ctx.strokeStyle = p.color || '#bae6fd';
          ctx.lineWidth = 1.4;
          ctx.globalAlpha *= 0.8;
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 1.4, 0, TAU);
          ctx.stroke();
          ctx.fillStyle = 'rgba(255,255,255,0.4)';
          ctx.beginPath();
          ctx.arc(-p.size * 0.4, -p.size * 0.4, p.size * 0.35, 0, TAU);
          ctx.fill();
        } else if (p.kind === 'leaf' || p.kind === 'petal' || p.kind === 'feather') {
          ctx.rotate(p.rot + Math.sin(p.life * 4) * 0.4);
          ctx.fillStyle = p.color || '#86efac';
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size * 1.7, p.size * 0.8, 0, 0, TAU);
          ctx.fill();
        } else if (p.kind === 'snow') {
          ctx.fillStyle = p.color || '#e0f2fe';
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.9, 0, TAU);
          ctx.fill();
        } else if (p.kind === 'dust') {
          ctx.fillStyle = p.color || '#cbd5e1';
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.7, 0, TAU);
          ctx.fill();
        } else if (p.kind === 'ice') {
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color || '#bae6fd';
          ctx.beginPath();
          ctx.moveTo(0, -p.size * 1.6);
          ctx.lineTo(p.size * 0.9, 0);
          ctx.lineTo(0, p.size * 1.6);
          ctx.lineTo(-p.size * 0.9, 0);
          ctx.closePath();
          ctx.fill();
        } else if (p.kind === 'fire') {
          const grd = ctx.createRadialGradient(0, 0, 0, 0, 0, p.size * 2);
          grd.addColorStop(0, '#fff7ed');
          grd.addColorStop(0.4, '#fb923c');
          grd.addColorStop(1, 'rgba(239,68,68,0)');
          ctx.fillStyle = grd;
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 2, 0, TAU);
          ctx.fill();
        } else if (p.kind === 'lightning') {
          ctx.strokeStyle = p.color || '#fde047';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(0, -p.size * 2);
          ctx.lineTo(p.size, -p.size * 0.4);
          ctx.lineTo(-p.size * 0.6, 0);
          ctx.lineTo(p.size * 0.6, p.size * 2);
          ctx.stroke();
        } else if (p.kind === 'smoke') {
          ctx.fillStyle = p.color || 'rgba(203,213,225,0.5)';
          ctx.beginPath();
          ctx.arc(0, 0, p.size * (1 + pLife), 0, TAU);
          ctx.fill();
        } else if (p.kind === 'water') {
          ctx.fillStyle = p.color || '#38bdf8';
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size * 0.8, p.size * 1.4, p.rot, 0, TAU);
          ctx.fill();
        } else if (p.kind === 'shell') {
          ctx.fillStyle = p.color || '#fbcfe8';
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 1.2, Math.PI, TAU);
          ctx.fill();
        } else {
          ctx.fillStyle = p.color || '#fff';
          ctx.beginPath();
          ctx.arc(0, 0, p.size, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }
      // flashes on top
      for (const f of flashes) {
        const p = f.life / f.maxLife;
        ctx.save();
        ctx.globalAlpha = clamp((1 - p) * (f.alpha == null ? 0.85 : f.alpha), 0, 1);
        ctx.fillStyle = f.color || '#ffffff';
        if (f.radial) {
          const grd = ctx.createRadialGradient(f.x == null ? w / 2 : f.x, f.y == null ? h / 2 : f.y, 0, f.x == null ? w / 2 : f.x, f.y == null ? h / 2 : f.y, Math.max(w, h) * 0.75);
          grd.addColorStop(0, f.color || '#ffffff');
          grd.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = grd;
        }
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
      ctx.restore();
    }

    function ensure(force) {
      if (reduced && !force) {
        draw(0);
        return;
      }
      start();
    }

    const stage = {
      get ctx() {
        return ctx;
      },
      get width() {
        return w;
      },
      get height() {
        return h;
      },
      get reduced() {
        return reduced;
      },
      resize,
      start,
      stop,
      clear() {
        particles.length = 0;
        rings.length = 0;
        beams.length = 0;
        flashes.length = 0;
        rays.length = 0;
        pets.length = 0;
        ambient = null;
        shakeMag = 0;
        draw(0);
      },
      destroy() {
        destroyed = true;
        stop();
        if (ro) ro.disconnect();
        if (global.removeEventListener) global.removeEventListener('resize', resize);
        if (global.removeEventListener) global.removeEventListener('visibilitychange', onVis);
      },
      setTimeScale(scale, ms) {
        timeScale = scale;
        timeScaleUntil = global.performance ? global.performance.now() + (ms || 0) : 0;
        ensure();
      },
      setUnderlay(fn) {
        underlay = typeof fn === 'function' ? fn : null;
        if (underlay) ensure();
      },
      ambient(opts2) {
        ambient = opts2 || {};
        ambientAcc = 0;
        ensure();
      },
      clearAmbient() {
        ambient = null;
      },
      addPet(creature, opts2) {
        const p = Object.assign(
          {
            creature,
            x: w / 2,
            y: h / 2,
            size: 120,
            life: 0,
            maxLife: 3,
            phase: rand(0, 6),
            variant: (creature && creature.variant) || 'normal'
          },
          opts2 || {}
        );
        pets.push(p);
        ensure();
        return p;
      },
      sparkBurst(x, y, opts2) {
        const p = opts2 || {};
        const count = Math.round((p.count == null ? 28 : p.count) * (reduced ? 0.35 : 1));
        const colors = p.colors || [p.color || '#fde047', p.color2 || '#ffffff', '#f472b6'];
        for (let i = 0; i < count; i += 1) {
          const a = rand(0, TAU);
          const sp = rand(p.speedMin || 80, p.speedMax || 420);
          particles.push({
            kind: p.kind || (i % 4 === 0 ? 'star' : 'spark'),
            x: x + rand(-4, 4),
            y: y + rand(-4, 4),
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp - (p.lift || 40),
            life: 0,
            maxLife: rand(0.45, p.life || 0.95),
            size: rand(2.2, p.size || 5.2),
            color: colors[i % colors.length],
            rot: rand(0, TAU),
            vr: rand(-6, 6),
            gravity: p.gravity == null ? 420 : p.gravity,
            drag: 0.965
          });
        }
        if (!reduced) {
          rings.push({
            x,
            y,
            r0: 8,
            r1: p.ring || 120,
            width: p.ringWidth || 5,
            color: p.color || colors[0],
            life: 0,
            maxLife: p.ringLife || 0.55
          });
        }
        ensure();
      },
      confetti(opts2) {
        const p = opts2 || {};
        const count = Math.round((p.count == null ? 70 : p.count) * (reduced ? 0.2 : 1));
        const colors = p.colors || ['#f472b6', '#facc15', '#38bdf8', '#a78bfa', '#4ade80', '#fb923c'];
        const originX = p.x == null ? w / 2 : p.x;
        const originY = p.y == null ? -10 : p.y;
        for (let i = 0; i < count; i += 1) {
          const spread = p.spread == null ? w * 0.55 : p.spread;
          particles.push({
            kind: 'confetti',
            x: originX + rand(-spread, spread) * 0.4,
            y: originY + rand(-20, 20),
            vx: rand(-spread, spread) * 1.4,
            vy: rand(p.minVy == null ? -260 : p.minVy, p.maxVy == null ? 160 : p.maxVy),
            life: 0,
            maxLife: rand(1.4, p.life || 2.6),
            size: rand(3, 6.5),
            color: colors[i % colors.length],
            rot: rand(0, TAU),
            vr: rand(-8, 8),
            flip: rand(0, 6),
            gravity: p.gravity == null ? 520 : p.gravity,
            drag: 0.985
          });
        }
        ensure();
      },
      coinFountain(x, y, opts2) {
        const p = opts2 || {};
        const count = Math.round((p.count == null ? 10 : p.count) * (reduced ? 0.3 : 1));
        for (let i = 0; i < count; i += 1) {
          const a = rand(-Math.PI * 0.85, -Math.PI * 0.15);
          const sp = rand(180, 420);
          particles.push({
            kind: 'coin',
            x: x + rand(-10, 10),
            y: y + rand(-6, 6),
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            life: 0,
            maxLife: rand(0.65, 1.1),
            size: rand(4.2, 6.5),
            rot: rand(0, TAU),
            vr: rand(-4, 4),
            gravity: 900,
            drag: 0.985
          });
        }
        ensure();
      },
      starRain(opts2) {
        const p = opts2 || {};
        const count = Math.round((p.count == null ? 28 : p.count) * (reduced ? 0.2 : 1));
        const colors = p.colors || ['#fde047', '#f0abfc', '#67e8f9', '#ffffff'];
        for (let i = 0; i < count; i += 1) {
          particles.push({
            kind: 'star',
            x: rand(0, w),
            y: rand(-40, h * 0.25),
            vx: rand(-40, 40),
            vy: rand(40, p.speed || 190),
            life: 0,
            maxLife: rand(1.6, 3),
            size: rand(3, 7),
            color: colors[i % colors.length],
            rot: rand(0, TAU),
            vr: rand(-3, 3),
            gravity: 60,
            drag: 0.99
          });
        }
        ensure();
      },
      shockwave(x, y, opts2) {
        const p = opts2 || {};
        rings.push({
          x,
          y,
          r0: p.r0 || 10,
          r1: p.r1 || 180,
          width: p.width || 6,
          color: p.color || '#ffffff',
          alpha: p.alpha == null ? 0.9 : p.alpha,
          life: 0,
          maxLife: p.duration || 0.6
        });
        ensure();
      },
      rays(opts2) {
        const p = opts2 || {};
        rays.push({
          x: p.x,
          y: p.y,
          radius: p.radius,
          color: p.color || '#ffffff',
          color2: p.color2 || p.color || '#ffffff',
          alpha: p.alpha,
          count: p.count || 14,
          rot: p.rot || 0,
          spin: p.spin || 0.4,
          life: 0,
          maxLife: p.duration || 1.4
        });
        ensure();
      },
      beam(x, opts2) {
        const p = opts2 || {};
        beams.push({
          x,
          y0: p.y0 == null ? 0 : p.y0,
          y1: p.y1 == null ? h : p.y1,
          width: p.width || 26,
          color: p.color || '#ffffff',
          alpha: p.alpha == null ? 0.65 : p.alpha,
          life: 0,
          maxLife: p.duration || 0.9
        });
        ensure();
      },
      flash(opts2) {
        const p = opts2 || {};
        flashes.push({
          color: p.color || '#ffffff',
          alpha: p.alpha == null ? 0.85 : p.alpha,
          radial: !!p.radial,
          x: p.x,
          y: p.y,
          life: 0,
          maxLife: p.duration || 0.45
        });
        ensure();
      },
      shake(mag, ms) {
        shakeMag = mag == null ? 6 : mag;
        shakeUntil = (global.performance ? global.performance.now() : Date.now()) + (ms || 320);
        ensure();
      }
    };

    function onVis() {
      if (global.document.hidden) stop();
      else if (hasWork(global.performance ? global.performance.now() : 0)) start();
    }

    if (global.ResizeObserver) {
      ro = new ResizeObserver(() => resize());
      ro.observe(canvas);
    } else if (global.addEventListener) {
      global.addEventListener('resize', resize);
    }
    if (global.addEventListener) {
      global.addEventListener('visibilitychange', onVis);
      try {
        const mq = global.matchMedia(REDUCED_QUERY);
        if (mq && mq.addEventListener) {
          mq.addEventListener('change', (e) => {
            reduced = !!e.matches;
            if (reduced) {
              stop();
              draw(0);
            }
          });
        }
      } catch (_) {
        /* ignore */
      }
    }
    resize();
    if (o.ambient) stage.ambient(o.ambient);
    return stage;
  }

  // ------------------------------------------------------------------ loader
  /**
   * Full-screen piece-assembly loader. Pieces fly in from the edges and snap
   * into a glowing Vee emblem while captions cycle; the caller waits for the
   * returned controller's finish() so the loader stays up at least ~1.3s.
   * Reduced motion shows a static emblem and skips animation.
   */
  function assembleLoader(host, opts) {
    const o = opts || {};
    const reduced = prefersReduced();
    const captions = o.captions && o.captions.length ? o.captions : ['Warming up Vee…', 'Picking your focus…', 'Almost ready…'];
    const minMs = reduced ? (o.reducedMinMs == null ? 320 : o.reducedMinMs) : o.minMs == null ? 1300 : o.minMs;
    const startedAt = Date.now();
    const root = document.createElement('div');
    root.className = 'vfx-loader';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    const canvas = makeCanvas('vfx-loader-canvas');
    const caption = document.createElement('p');
    caption.className = 'vfx-loader-caption';
    caption.textContent = captions[0];
    const errBox = document.createElement('div');
    errBox.className = 'vfx-loader-error';
    errBox.hidden = true;
    const errText = document.createElement('p');
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'vfx-btn vfx-btn-primary';
    retryBtn.textContent = 'Retry';
    errBox.appendChild(errText);
    errBox.appendChild(retryBtn);
    root.appendChild(canvas);
    root.appendChild(caption);
    root.appendChild(errBox);
    if (host) {
      host.innerHTML = '';
      host.appendChild(root);
      host.hidden = false;
    } else {
      document.body.appendChild(root);
    }
    const stage = createStage(canvas, { width: 640, height: 360 });
    let captionTimer = 0;
    let capIndex = 0;
    let raf = 0;
    let destroyed = false;
    let finished = false;
    let failed = false;
    let resolveFinish = null;
    const finishPromise = new Promise((resolve) => {
      resolveFinish = resolve;
    });

    const pieces = [];
    const pieceCount = 16;
    for (let i = 0; i < pieceCount; i += 1) {
      const a = (i / pieceCount) * TAU;
      pieces.push({
        angle: a,
        dist: 150 + (i % 3) * 42,
        rot: rand(-2, 2),
        size: 18 + (i % 4) * 6,
        delay: i * 0.035,
        hue: i % 2 ? '#f97316' : '#a78bfa'
      });
    }

    function paintLoader(now) {
      if (!stage) return;
      const ctx = stage.ctx;
      const w = stage.width;
      const h = stage.height;
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2;
      const cy = h / 2 - 6;
      const elapsed = (now - startedAt) / 1000;
      const pulse = 0.5 + Math.sin(elapsed * 4) * 0.5;
      // central glow
      const gr = ctx.createRadialGradient(cx, cy, 4, cx, cy, 110);
      gr.addColorStop(0, `rgba(249,115,22,${0.28 + pulse * 0.12})`);
      gr.addColorStop(0.6, 'rgba(167,139,250,0.12)');
      gr.addColorStop(1, 'rgba(167,139,250,0)');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(cx, cy, 110, 0, TAU);
      ctx.fill();
      if (reduced) {
        // static emblem: rounded badge + check + Vee dot
        ctx.fillStyle = '#f97316';
        roundRect(ctx, cx - 34, cy - 34, 68, 68, 20);
        ctx.fill();
        ctx.fillStyle = '#fff7ed';
        ctx.beginPath();
        ctx.arc(cx - 13, cy - 6, 8, 0, TAU);
        ctx.arc(cx + 13, cy - 6, 8, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = '#fff7ed';
        ctx.lineWidth = 5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx, cy + 4, 16, 0.2 * Math.PI, 0.8 * Math.PI);
        ctx.stroke();
        return;
      }
      // progress arc
      const pct = clamp((Date.now() - startedAt) / minMs, 0, 1);
      ctx.save();
      ctx.strokeStyle = 'rgba(148,163,184,0.25)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cx, cy, 66, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, 66, -Math.PI / 2, -Math.PI / 2 + TAU * pct);
      ctx.stroke();
      ctx.restore();
      // flying pieces
      for (const p of pieces) {
        const local = clamp((elapsed - p.delay) / 0.72, 0, 1);
        const e = easeOutBack(local);
        const r = lerp(p.dist, 40, e);
        const a = p.angle + (1 - local) * 1.4;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(p.rot + (1 - local) * 2.5);
        ctx.globalAlpha = 0.25 + local * 0.75;
        ctx.fillStyle = p.hue;
        roundRect(ctx, -p.size / 2, -p.size / 2, p.size, p.size, 5);
        ctx.fill();
        ctx.restore();
      }
      // assembled core
      const core = clamp((elapsed - 0.75) / 0.5, 0, 1);
      if (core > 0) {
        ctx.save();
        ctx.globalAlpha = core;
        ctx.translate(cx, cy);
        const s = 0.85 + easeOutBack(core) * 0.15;
        ctx.scale(s, s);
        ctx.fillStyle = '#f97316';
        roundRect(ctx, -32, -32, 64, 64, 19);
        ctx.fill();
        ctx.fillStyle = '#fff7ed';
        ctx.beginPath();
        ctx.arc(-12, -6, 7.5, 0, TAU);
        ctx.arc(12, -6, 7.5, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#2a1b12';
        ctx.beginPath();
        ctx.arc(-10.5, -5, 3.4, 0, TAU);
        ctx.arc(13.5, -5, 3.4, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = '#2a1b12';
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.arc(0, 4, 13, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.stroke();
        ctx.restore();
      }
    }

    function tick(now) {
      if (destroyed || failed) return;
      paintLoader(now || 0);
      raf = global.requestAnimationFrame(tick);
    }

    function startCaption() {
      if (captionTimer) clearInterval(captionTimer);
      captionTimer = setInterval(() => {
        if (destroyed || failed || finished) return;
        capIndex = (capIndex + 1) % captions.length;
        caption.textContent = captions[capIndex];
      }, 620);
    }

    if (reduced) {
      paintLoader(0);
    } else {
      raf = global.requestAnimationFrame(tick);
      startCaption();
    }
    // allow a short CSS fade-in
    root.classList.add('is-in');

    retryBtn.addEventListener('click', () => {
      if (typeof o.onRetry === 'function') o.onRetry();
    });

    return {
      el: root,
      finish() {
        if (finished) return finishPromise;
        finished = true;
        const waitMs = Math.max(0, minMs - (Date.now() - startedAt));
        return wait(waitMs).then(() => {
          if (destroyed) return;
          root.classList.add('is-out');
          stop();
          if (captionTimer) clearInterval(captionTimer);
          return wait(reduced ? 80 : 220).then(() => {
            if (host) host.hidden = true;
            if (root.parentNode) root.parentNode.removeChild(root);
            if (stage) stage.destroy();
            resolveFinish(true);
            return true;
          });
        });
      },
      fail(message, onRetry) {
        failed = true;
        stop();
        if (captionTimer) clearInterval(captionTimer);
        errText.textContent = message || 'Something went wrong. Try again.';
        errBox.hidden = false;
        caption.hidden = true;
        root.classList.add('is-error');
        retryBtn.onclick = () => {
          if (typeof onRetry === 'function') onRetry();
          else if (typeof o.onRetry === 'function') o.onRetry();
        };
      },
      retry() {
        failed = false;
        errBox.hidden = true;
        caption.hidden = false;
        root.classList.remove('is-error');
        if (!reduced && !raf) raf = global.requestAnimationFrame(tick);
      },
      destroy() {
        destroyed = true;
        stop();
        if (captionTimer) clearInterval(captionTimer);
        if (stage) stage.destroy();
        if (root.parentNode) root.parentNode.removeChild(root);
        if (resolveFinish) resolveFinish(false);
      }
    };

    function stop() {
      if (raf) global.cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  // ------------------------------------------------------------- roll overlay
  const ROLL_CAPTIONS = {
    charge: 'Charging your luck…',
    tension: 'The egg is shaking…',
    common: 'A new friend hatches!',
    uncommon: 'Something uncommon stirs…',
    rare: 'A rare spark breaks through!',
    epic: 'Epic energy fills the air!',
    legendary: 'A legend answers your streak!',
    mythic: 'MYTHIC! The sky splits open!',
    ancient: 'ANCIENT power awakens!',
    celestial: 'CELESTIAL light pours down!',
    ultra: 'ULTRA — time itself stops!',
    secret: 'INFINITY answers your call!'
  };

  /**
   * Luck-roll cinematic. Returns a Promise resolving the learner's collect
   * choice: 'continue', 'merge' or 'view'. Skippable during tension; Ultra runs
   * a slow-motion white-out; Secret opens a black hole and slams INFINITY.
   */
  function playRoll(opts) {
    const o = opts || {};
    const reduced = prefersReduced();
    const creature = o.creature || {};
    const rarity = String(o.rarity || creature.rarity || 'common').toLowerCase();
    const style = rarityStyle(rarity);
    const variant = o.variant || creature.variant || 'normal';
    const host = o.host || document.body;
    const root = document.createElement('div');
    root.className = `vfx-roll vfx-roll-${rarity}${reduced ? ' is-reduced' : ''}`;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', `${style.label} pet reveal`);
    root.tabIndex = -1;
    const canvas = makeCanvas('vfx-roll-canvas');
    const phaseLabel = document.createElement('p');
    phaseLabel.className = 'vfx-roll-phase';
    phaseLabel.textContent = ROLL_CAPTIONS.charge;
    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'vfx-btn vfx-roll-skip';
    skipBtn.id = 'vfx-roll-skip';
    skipBtn.textContent = 'Skip tension';
    const revealBox = document.createElement('div');
    revealBox.className = 'vfx-roll-reveal';
    revealBox.hidden = true;
    const secretWord = document.createElement('div');
    secretWord.className = 'vfx-roll-infinity';
    secretWord.textContent = 'INFINITY';
    secretWord.hidden = true;
    const petWrap = document.createElement('div');
    petWrap.className = 'vfx-roll-pet';
    const petCanvas = makeCanvas('vfx-roll-pet-canvas');
    petWrap.appendChild(petCanvas);
    const meta = document.createElement('div');
    meta.className = 'vfx-roll-meta';
    const rarityPill = document.createElement('span');
    rarityPill.className = 'vfx-rarity-pill';
    rarityPill.textContent = style.alias ? `${style.label} · ${style.alias}` : style.label;
    rarityPill.style.setProperty('--rarity', style.color);
    const petName = document.createElement('h2');
    petName.className = 'vfx-roll-name';
    petName.textContent = creature.name || 'Mystery pet';
    const petSub = document.createElement('p');
    petSub.className = 'vfx-roll-sub';
    const oddsText = o.baseOdds ? fmtOneIn(o.baseOdds) : fmtOneIn(style.rank === 9 ? 1000000 : 2);
    petSub.textContent = `${oddsText} base odds${variant === 'prismatic' ? ' · PRISMATIC ×2 income' : ''}`;
    const badges = document.createElement('div');
    badges.className = 'vfx-roll-badges';
    if (o.isNew) badges.insertAdjacentHTML('beforeend', '<span class="vfx-badge vfx-badge-new">NEW</span>');
    if (variant === 'prismatic') badges.insertAdjacentHTML('beforeend', '<span class="vfx-badge vfx-badge-prism">PRISMATIC</span>');
    if (o.stars) badges.insertAdjacentHTML('beforeend', `<span class="vfx-badge">${'★'.repeat(Number(o.stars))}${'☆'.repeat(Math.max(0, 5 - Number(o.stars)))}</span>`);
    if (o.copies && !o.isNew) badges.insertAdjacentHTML('beforeend', `<span class="vfx-badge">Copy ${Number(o.copies)}</span>`);
    if (o.pet && o.pet.income) badges.insertAdjacentHTML('beforeend', `<span class="vfx-badge">+${Number(o.pet.income)} coins/answer</span>`);
    meta.appendChild(rarityPill);
    meta.appendChild(petName);
    meta.appendChild(petSub);
    meta.appendChild(badges);
    const collect = document.createElement('div');
    collect.className = 'vfx-roll-collect';
    collect.hidden = true;
    const actions = document.createElement('div');
    actions.className = 'vfx-roll-actions';
    collect.appendChild(actions);
    revealBox.appendChild(petWrap);
    revealBox.appendChild(meta);
    root.appendChild(canvas);
    root.appendChild(phaseLabel);
    root.appendChild(skipBtn);
    root.appendChild(secretWord);
    root.appendChild(revealBox);
    root.appendChild(collect);
    if (host === document.body) {
      root.classList.add('is-fixed');
      host.appendChild(root);
    } else {
      host.hidden = false;
      host.innerHTML = '';
      host.appendChild(root);
    }
    document.body.classList.add('vfx-roll-open');

    const stage = createStage(canvas, { width: 640, height: 640 });
    const petStage = createStage(petCanvas, { width: 300, height: 300 });
    let destroyed = false;
    let resolved = false;
    let phase = 'charge';
    let phaseStart = performance.now();
    let skipResolve = null;
    const timers = [];

    function clearTimers() {
      timers.forEach((t) => clearTimeout(t));
      timers.length = 0;
    }
    function later(fn, ms) {
      const t = setTimeout(fn, ms);
      timers.push(t);
      return t;
    }

    function drawUnderlay(ctx, w, h, stageTime, now) {
      const cx = w / 2;
      const cy = h / 2;
      const elapsed = Math.max(0, (now - phaseStart) / 1000);
      const rank = style.rank;
      if (phase === 'charge' || phase === 'tension') {
        const tension = phase === 'tension';
        const pulse = 0.5 + Math.sin(elapsed * (tension ? 22 : 8)) * 0.5;
        const radius = tension ? 78 + pulse * 12 : 54 + pulse * 8;
        // charging orb
        const gr = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius * 2.2);
        gr.addColorStop(0, '#ffffff');
        gr.addColorStop(0.25, tension ? style.color : '#f97316');
        gr.addColorStop(0.6, tension ? style.color2 : '#a78bfa');
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 2.2, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 2;
        for (let i = 0; i < 3; i += 1) {
          ctx.beginPath();
          ctx.ellipse(cx, cy, radius * (1.1 + i * 0.22), radius * (0.4 + i * 0.12), elapsed * (tension ? 4 : 1.6) + i, 0, TAU);
          ctx.stroke();
        }
        if (tension) {
          // streaks of light rushing in
          for (let i = 0; i < 10; i += 1) {
            const a = (i / 10) * TAU + elapsed * 3;
            const r0 = radius + 30 + ((elapsed * 180 + i * 20) % 160);
            ctx.strokeStyle = hexA(style.color, 0.5);
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
            ctx.lineTo(cx + Math.cos(a) * (r0 + 26), cy + Math.sin(a) * (r0 + 26));
            ctx.stroke();
          }
        }
      } else if (phase === 'reveal' || phase === 'collect') {
        // ambient glow + slow rotating rays for high rarities
        const glow = ctx.createRadialGradient(cx, cy, 10, cx, cy, 280);
        glow.addColorStop(0, hexA(style.color, 0.32));
        glow.addColorStop(0.6, hexA(style.color2, 0.12));
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);
        if (rank >= 2) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(elapsed * 0.3);
          const raysN = rank >= 8 ? 24 : 16;
          for (let i = 0; i < raysN; i += 1) {
            const a0 = (i / raysN) * TAU;
            ctx.fillStyle = hexA(i % 2 ? style.color : style.color2, rank >= 7 ? 0.2 : 0.13);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.arc(0, 0, 320, a0, a0 + TAU / raysN / 2);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }
        if (rarity === 'secret') {
          // black hole collapsing into a rainbow ring
          const t = Math.min(1, elapsed / 1.1);
          const hole = ctx.createRadialGradient(cx, cy, 0, cx, cy, lerp(220, 70, t));
          hole.addColorStop(0, '#000000');
          hole.addColorStop(0.65, '#000000');
          hole.addColorStop(0.82, hexA('#ec4899', 0.9));
          hole.addColorStop(0.92, hexA('#facc15', 0.9));
          hole.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = hole;
          ctx.beginPath();
          ctx.arc(cx, cy, lerp(220, 70, t), 0, TAU);
          ctx.fill();
          if (!reduced) {
            for (let i = 0; i < 3; i += 1) {
              ctx.strokeStyle = `hsl(${(elapsed * 160 + i * 120) % 360}, 95%, 65%)`;
              ctx.lineWidth = 5 - i;
              ctx.beginPath();
              ctx.arc(cx, cy, lerp(80, 150, t) + i * 14, elapsed * 2 + i, elapsed * 2 + i + 2.4);
              ctx.stroke();
            }
          }
        } else if (rarity === 'ultra') {
          // slow-motion white-out bloom
          const t = Math.min(1, elapsed / 0.9);
          const bloom = ctx.createRadialGradient(cx, cy, 10, cx, cy, 300);
          bloom.addColorStop(0, `rgba(255,255,255,${0.9 * (1 - t * 0.4)})`);
          bloom.addColorStop(0.4, `rgba(192,132,252,${0.5 * (1 - t * 0.3)})`);
          bloom.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = bloom;
          ctx.fillRect(0, 0, w, h);
        }
      }
    }

    if (stage) stage.setUnderlay(drawUnderlay);

    function setPhase(next) {
      phase = next;
      phaseStart = performance.now();
      root.dataset.phase = next;
      if (next === 'reveal') {
        phaseLabel.textContent = ROLL_CAPTIONS[rarity] || ROLL_CAPTIONS.common;
        if (rarity === 'secret') phaseLabel.hidden = true;
        skipBtn.hidden = true;
        revealBox.hidden = false;
        if (petStage) {
          petStage.clear();
          petStage.addPet(creature, {
            x: petStage.width / 2,
            y: petStage.height / 2 + 6,
            size: Math.min(petStage.width, petStage.height) * 0.72,
            maxLife: 60,
            variant,
            glow: true
          });
        }
      }
    }

    function beginRevealFx() {
      const rank = style.rank;
      if (reduced) {
        if (stage) stage.flash({ color: style.color, alpha: 0.25, duration: 0.3 });
        return;
      }
      sfx.reveal(rarity);
      if (stage) {
        stage.rays({ color: style.color, color2: style.color2, duration: 1.6, count: rank >= 6 ? 22 : 14 });
        stage.shockwave(stage.width / 2, stage.height / 2, { color: style.color, r1: 260, width: 7, duration: 0.8 });
        if (rank >= 2) stage.confetti({ count: 30 + rank * 8, colors: [style.color, style.color2, '#ffffff'] });
        if (rank >= 5) {
          stage.starRain({ count: 20 + rank * 4, colors: [style.color, style.color2, '#ffffff'] });
          stage.flash({ color: style.glow || '#ffffff', alpha: 0.55, radial: true, duration: rank >= 8 ? 0.2 : 0.45 });
        }
        if (rank >= 7) {
          stage.beam(stage.width / 2, { width: 60, color: style.color2, duration: 1.2 });
          stage.beam(stage.width / 2 - 90, { width: 26, color: style.color, duration: 1.0 });
          stage.beam(stage.width / 2 + 90, { width: 26, color: style.color, duration: 1.0 });
        }
        if (rarity === 'ultra') {
          stage.setTimeScale(0.3, 900);
          stage.flash({ color: '#ffffff', alpha: 0.9, duration: 0.24 });
          stage.shake(8, 600);
        }
        if (rarity === 'secret') {
          stage.setTimeScale(0.35, 1200);
          stage.shake(12, 900);
          later(() => {
            if (destroyed) return;
            secretWord.hidden = false;
            secretWord.classList.add('is-slam');
            if (stage) {
              stage.flash({ color: '#ffffff', alpha: 0.9, duration: 0.24 });
              stage.confetti({ count: 120, colors: ['#ec4899', '#facc15', '#22d3ee', '#ffffff'], life: 3.4 });
              stage.starRain({ count: 60, speed: 240 });
              stage.shockwave(stage.width / 2, stage.height / 2, { color: '#facc15', r1: 340, width: 10, duration: 1 });
            }
          }, 620);
        }
        if (rarity === 'mythic' || rarity === 'ancient' || rarity === 'celestial') stage.shake(5, 420);
      }
      // pet pop
      if (petStage && !reduced) {
        petStage.sparkBurst(petStage.width / 2, petStage.height / 2, {
          color: style.color,
          color2: style.color2,
          count: 26 + rank * 5,
          ring: 120
        });
      }
    }

    function showCollect() {
      if (destroyed || resolved) return;
      phase = 'collect';
      root.dataset.phase = 'collect';
      collect.hidden = false;
      phaseLabel.hidden = true;
      skipBtn.hidden = true;
      secretWord.hidden = true;
      if (!reduced) sfx.tick();
      const addBtn = (label, action, cls) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `vfx-btn ${cls || ''}`;
        b.dataset.action = action;
        b.textContent = label;
        b.addEventListener('click', () => finish(action));
        actions.appendChild(b);
        return b;
      };
      if (o.mergeReady) addBtn('Merge now', 'merge', 'vfx-btn-primary');
      addBtn(o.mergeReady ? 'Continue' : 'Collect', 'continue', o.mergeReady ? 'vfx-btn-ghost' : 'vfx-btn-primary');
      addBtn('View collection', 'view', 'vfx-btn-ghost');
      if (actions.firstChild && actions.firstChild.focus) {
        try {
          actions.firstChild.focus({ preventScroll: true });
        } catch (_) {
          /* ignore */
        }
      }
    }

    function finish(action) {
      if (resolved) return;
      resolved = true;
      clearTimers();
      if (stage) stage.destroy();
      if (petStage) petStage.destroy();
      document.body.classList.remove('vfx-roll-open');
      root.classList.add('is-out');
      const done = () => {
        if (root.parentNode) root.parentNode.removeChild(root);
        if (host && host !== document.body) host.hidden = true;
        if (typeof o.onDone === 'function') o.onDone(action);
        if (resolve) resolve(action);
      };
      if (reduced) done();
      else setTimeout(done, 180);
    }

    let resolve = null;
    const promise = new Promise((res) => {
      resolve = res;
    });

    skipBtn.addEventListener('click', () => {
      if (phase === 'charge' || phase === 'tension') {
        if (skipResolve) skipResolve();
      }
    });

    function revealNow() {
      setPhase('reveal');
      beginRevealFx();
      const revealMs = reduced ? 320 : style.reveal;
      later(() => showCollect(), revealMs);
    }

    if (reduced) {
      setPhase('reveal');
      beginRevealFx();
      later(() => showCollect(), 320);
    } else {
      root.dataset.phase = 'charge';
      phaseLabel.textContent = ROLL_CAPTIONS.charge;
      sfx.charge(900);
      const chargeMs = 780;
      const tensionPromise = new Promise((res) => {
        skipResolve = res;
      });
      const tensionTimer = later(() => {
        if (phase !== 'charge') return;
        setPhase('tension');
        phaseLabel.textContent = ROLL_CAPTIONS.tension;
        sfx.charge(1200);
        if (skipResolve) skipResolve();
      }, chargeMs);
      // move to tension automatically, or when skipped during charge
      tensionPromise.then(() => {
        if (phase === 'charge') {
          clearTimeout(tensionTimer);
          setPhase('tension');
          phaseLabel.textContent = ROLL_CAPTIONS.tension;
        }
        const tensionWait = new Promise((res) => {
          skipResolve = res;
          later(res, 1150);
        });
        tensionWait.then(() => {
          if (phase === 'tension') revealNow();
        });
      });
    }

    try {
      root.focus({ preventScroll: true });
    } catch (_) {
      /* ignore */
    }

    return promise;
  }

  // ------------------------------------------------------------ merge / fuse
  function mergeFx(opts) {
    const o = opts || {};
    const reduced = prefersReduced();
    const host = o.host || document.body;
    const pet = o.pet || {};
    const creature = o.creature || pet.creature || pet;
    const root = document.createElement('div');
    root.className = `vfx-merge${reduced ? ' is-reduced' : ''}`;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Merge result');
    const canvas = makeCanvas('vfx-merge-canvas');
    const title = document.createElement('p');
    title.className = 'vfx-merge-title';
    title.textContent = `${creature.name || 'Pet'} is now ${'★'.repeat(Number(o.stars || (pet.stars || 2)))}`;
    const sub = document.createElement('p');
    sub.className = 'vfx-merge-sub';
    sub.textContent = o.income ? `+${o.income} coins per ranked answer` : 'Three copies became one stronger pet.';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'vfx-btn vfx-btn-primary';
    closeBtn.textContent = 'Nice!';
    root.appendChild(canvas);
    root.appendChild(title);
    root.appendChild(sub);
    root.appendChild(closeBtn);
    if (host === document.body) {
      root.classList.add('is-fixed');
      host.appendChild(root);
    } else {
      host.hidden = false;
      host.innerHTML = '';
      host.appendChild(root);
    }
    const stage = createStage(canvas, { width: 420, height: 260 });
    const started = performance.now();
    let raf = 0;
    let resolve;
    const done = new Promise((r) => {
      resolve = r;
    });
    function close() {
      if (!done) return;
      if (raf) global.cancelAnimationFrame(raf);
      if (stage) stage.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
      if (host && host !== document.body) host.hidden = true;
      resolve(true);
    }
    closeBtn.addEventListener('click', close);
    if (reduced) {
      if (stage) {
        drawPet(stage.ctx, creature, { x: 210, y: 130, size: 130, t: 0.4, variant: pet.variant || creature.variant, glow: true });
      }
      setTimeout(() => {
        if (root.isConnected) close();
      }, 900);
      return done;
    }
    sfx.merge();
    if (stage) {
      stage.rays({ color: '#facc15', color2: '#fde68a', duration: 1.1, count: 12 });
      stage.sparkBurst(210, 130, { color: '#facc15', color2: '#ffffff', count: 40, ring: 160 });
    }
    function loop(now) {
      raf = 0;
      if (!stage || !root.isConnected) return;
      const t = (now - started) / 1000;
      const ctx = stage.ctx;
      const w = stage.width;
      const h = stage.height;
      ctx.clearRect(0, 0, w, h);
      const mergeP = clamp(t / 0.75, 0, 1);
      // three copies converge
      for (let i = 0; i < 3; i += 1) {
        const angle = (i / 3) * TAU - Math.PI / 2;
        const dist = lerp(140, 0, easeOutCubic(mergeP));
        const x = w / 2 + Math.cos(angle) * dist;
        const y = h / 2 + Math.sin(angle) * dist;
        ctx.save();
        ctx.globalAlpha = 0.85;
        drawPet(ctx, creature, { x, y, size: 92, t: t + i, variant: pet.variant || creature.variant, glow: mergeP < 1 });
        ctx.restore();
      }
      if (mergeP >= 1) {
        const pop = easeOutBack(clamp((t - 0.75) / 0.35, 0, 1));
        ctx.save();
        ctx.translate(w / 2, h / 2);
        ctx.scale(pop, pop);
        drawPet(ctx, creature, { x: 0, y: 0, size: 132, t, variant: pet.variant || creature.variant, glow: true });
        ctx.restore();
      }
      raf = global.requestAnimationFrame(loop);
    }
    raf = global.requestAnimationFrame(loop);
    setTimeout(() => {
      if (root.isConnected) close();
    }, 2600);
    return done;
  }

  function fuseFx(opts) {
    const o = opts || {};
    const reduced = prefersReduced();
    const host = o.host || document.body;
    const creature = o.creature || o.pet || {};
    const consumed = o.consumed || [];
    const root = document.createElement('div');
    root.className = `vfx-fuse${reduced ? ' is-reduced' : ''}`;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Fuse result');
    const canvas = makeCanvas('vfx-fuse-canvas');
    const title = document.createElement('p');
    title.className = 'vfx-fuse-title';
    title.textContent = o.isNew === false ? `${creature.name || 'Pet'} joined your collection (+1 copy)` : `${creature.name || 'New pet'} emerged!`;
    const sub = document.createElement('p');
    sub.className = 'vfx-fuse-sub';
    sub.textContent = o.rarityName ? `${o.rarityName} · ${fmtOneIn(o.baseOdds || 2)} base odds` : 'Three max-star pets fused into one rarer friend.';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'vfx-btn vfx-btn-primary';
    closeBtn.textContent = 'Amazing!';
    root.appendChild(canvas);
    root.appendChild(title);
    root.appendChild(sub);
    root.appendChild(closeBtn);
    if (host === document.body) {
      root.classList.add('is-fixed');
      host.appendChild(root);
    } else {
      host.hidden = false;
      host.innerHTML = '';
      host.appendChild(root);
    }
    const stage = createStage(canvas, { width: 480, height: 280 });
    const started = performance.now();
    let raf = 0;
    let resolve;
    const done = new Promise((r) => {
      resolve = r;
    });
    function close() {
      if (raf) global.cancelAnimationFrame(raf);
      if (stage) stage.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
      if (host && host !== document.body) host.hidden = true;
      resolve(true);
    }
    closeBtn.addEventListener('click', close);
    if (reduced) {
      if (stage) drawPet(stage.ctx, creature, { x: 240, y: 140, size: 140, t: 0.4, variant: 'normal', glow: true });
      setTimeout(() => {
        if (root.isConnected) close();
      }, 1000);
      return done;
    }
    sfx.fuse();
    if (stage) {
      stage.flash({ color: '#facc15', alpha: 0.6, radial: true, duration: 0.6 });
      stage.sparkBurst(240, 140, { color: '#f472b6', color2: '#facc15', count: 50, ring: 180 });
    }
    function loop(now) {
      raf = 0;
      if (!stage || !root.isConnected) return;
      const t = (now - started) / 1000;
      const ctx = stage.ctx;
      const w = stage.width;
      const h = stage.height;
      ctx.clearRect(0, 0, w, h);
      const swirl = clamp(t / 0.9, 0, 1);
      if (swirl < 1) {
        const src = consumed.length ? consumed : [creature, creature, creature];
        src.forEach((c, i) => {
          const a = (i / src.length) * TAU + t * 6;
          const r = lerp(150, 10, easeInQuad(swirl));
          const cx = c.creature || c;
          drawPet(ctx, cx, {
            x: w / 2 + Math.cos(a) * r,
            y: h / 2 + Math.sin(a) * r,
            size: lerp(70, 34, swirl),
            t: t + i,
            variant: c.variant || 'normal',
            glow: false
          });
        });
      } else {
        const pop = easeOutBack(clamp((t - 0.9) / 0.4, 0, 1));
        ctx.save();
        ctx.translate(w / 2, h / 2);
        ctx.scale(pop, pop);
        drawPet(ctx, creature, { x: 0, y: 0, size: 150, t, variant: 'normal', glow: true });
        ctx.restore();
      }
      raf = global.requestAnimationFrame(loop);
    }
    raf = global.requestAnimationFrame(loop);
    setTimeout(() => {
      if (root.isConnected) close();
    }, 2900);
    return done;
  }

  // ------------------------------------------------------------ quick bursts
  /**
   * Fire a self-cleaning one-shot burst on a temporary fixed canvas at (x,y).
   * Session uses its persistent stage; this is for small spots (pet cards).
   */
  function correctBurst(opts) {
    const o = opts || {};
    const reduced = prefersReduced();
    const canvas = makeCanvas('vfx-burst-canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:60;';
    document.body.appendChild(canvas);
    const stage = createStage(canvas, { width: global.innerWidth, height: global.innerHeight });
    const x = o.x == null ? global.innerWidth / 2 : o.x;
    const y = o.y == null ? global.innerHeight / 2 : o.y;
    const style = rarityStyle(o.rarity || 'common');
    const color = o.color || style.color;
    stage.sparkBurst(x, y, { color, color2: o.color2 || '#ffffff', count: o.count || 34, ring: 130 });
    if (o.coins) stage.coinFountain(x, y, { count: o.coins });
    if (o.confetti) stage.confetti({ count: o.confetti, x, y, minVy: -320, maxVy: 80 });
    sfx.correct();
    setTimeout(() => stage.destroy(), reduced ? 500 : 1800);
    setTimeout(() => {
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    }, reduced ? 600 : 1900);
    return stage;
  }

  function summaryFx(opts) {
    const o = opts || {};
    const reduced = prefersReduced();
    const canvas = makeCanvas('vfx-summary-canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:55;';
    document.body.appendChild(canvas);
    const stage = createStage(canvas, { width: global.innerWidth, height: global.innerHeight });
    const style = rarityStyle(o.rarity || 'rare');
    stage.rays({ color: style.color, color2: style.color2, duration: 2.4, count: 18 });
    stage.confetti({ count: reduced ? 10 : 90, colors: [style.color, style.color2, '#facc15', '#ffffff'] });
    if ((o.rarity && rarityStyle(o.rarity).rank >= 5) || o.coins >= 80) {
      stage.starRain({ count: reduced ? 8 : 36 });
    }
    if (o.coins) stage.coinFountain(global.innerWidth / 2, global.innerHeight * 0.35, { count: Math.min(18, o.coins) });
    sfx.coin();
    setTimeout(() => stage.destroy(), reduced ? 800 : 3200);
    setTimeout(() => {
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    }, reduced ? 900 : 3400);
    return stage;
  }

  global.VeeFX = {
    createStage,
    drawPet,
    assembleLoader,
    playRoll,
    mergeFx,
    fuseFx,
    summaryFx,
    correctBurst,
    rarityStyle,
    reducedMotion,
    sfx,
    RARITY_STYLE,
    _internal: { easeOutCubic, easeOutBack, lerp, clamp, hexA }
  };
})(typeof window !== 'undefined' ? window : this);
