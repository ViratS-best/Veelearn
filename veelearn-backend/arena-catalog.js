'use strict';

/**
 * Arena catalog: 64 creatures across 10 rarities and 12 procedural families.
 *
 * No image assets live here on purpose. Each creature carries an `art` config
 * (family, palette, eyes, accessory, particle emitter) that the frontend's
 * canvas renderer (session/vee-fx.js) draws live.
 */

const crypto = require('crypto');

const RARITIES = [
    { key: 'common', name: 'Common', rank: 0, baseOdds: 2, income: 1, color: '#94a3b8', color2: '#cbd5e1', glow: '#e2e8f0' },
    { key: 'uncommon', name: 'Uncommon', rank: 1, baseOdds: 4, income: 2, color: '#22c55e', color2: '#86efac', glow: '#bbf7d0' },
    { key: 'rare', name: 'Rare', rank: 2, baseOdds: 8, income: 4, color: '#3b82f6', color2: '#93c5fd', glow: '#bfdbfe' },
    { key: 'epic', name: 'Epic', rank: 3, baseOdds: 20, income: 8, color: '#a855f7', color2: '#d8b4fe', glow: '#e9d5ff' },
    { key: 'legendary', name: 'Legendary', rank: 4, baseOdds: 60, income: 15, color: '#f59e0b', color2: '#fde68a', glow: '#fef3c7' },
    { key: 'mythic', name: 'Mythic', rank: 5, baseOdds: 200, income: 30, color: '#ef4444', color2: '#fda4af', glow: '#fecdd3' },
    { key: 'ancient', name: 'Ancient', rank: 6, baseOdds: 800, income: 60, color: '#b45309', color2: '#fbbf24', glow: '#fde68a' },
    { key: 'celestial', name: 'Celestial', rank: 7, baseOdds: 4000, income: 120, color: '#06b6d4', color2: '#a5f3fc', glow: '#cffafe' },
    { key: 'ultra', name: 'Ultra', rank: 8, baseOdds: 25000, income: 250, color: '#f8fafc', color2: '#c084fc', glow: '#f5f3ff' },
    { key: 'secret', name: 'Secret', alias: 'Infinity', rank: 9, baseOdds: 1000000, income: 600, color: '#ec4899', color2: '#facc15', glow: '#fdf2f8' }
];

const RARITY_BY_KEY = Object.fromEntries(RARITIES.map((r) => [r.key, r]));
const RARITY_KEYS = RARITIES.map((r) => r.key);

const FAMILIES = [
    'slime',
    'fox',
    'bird',
    'dragon',
    'ghost',
    'robot',
    'elemental',
    'serpent',
    'jelly',
    'cosmic',
    'golem',
    'fish'
];

const LUCK_CAP = 40;
const LUCK_ANCHORS = [
    [0, 1],
    [5, 2.5],
    [10, 6],
    [20, 40],
    [30, 150],
    [40, 500]
];

const RARITY_FLOORS = [
    { minStreak: 10, minRank: 1 },
    { minStreak: 20, minRank: 2 },
    { minStreak: 30, minRank: 3 }
];

const STAR_INCOME_MULT = 1.8;
const MAX_STARS = 5;
const MERGE_COPIES = 3;
const PRISMATIC_MULT = 2;
const PRISMATIC_BASE_CHANCE = 1 / 100;
const PRISMATIC_MAX_CHANCE = 1 / 15;
const TIER_LUCK_EXPONENT_STEP = 0.1;

function clamp(n, lo, hi) {
    const v = Number(n);
    if (!Number.isFinite(v)) return lo;
    return Math.min(hi, Math.max(lo, v));
}

function c(id, name, rarity, family, palette, eyes, accessory, particle, flavor) {
    return {
        id,
        name,
        rarity,
        income: RARITY_BY_KEY[rarity].income,
        art: {
            family,
            palette,
            eyes,
            accessory,
            particle
        },
        flavor
    };
}

// Distribution: 10 / 10 / 9 / 8 / 7 / 6 / 5 / 4 / 3 / 2 = 64.
const CREATURES = [
    // ---- Common (10)
    c('c01', 'Mossling', 'common', 'slime', ['#8fd694', '#4f9d69', '#d9f99d'], 'round', 'leaf', 'leaf', 'A pocket-sized moss slime that hums when it rains.'),
    c('c02', 'Pebblepup', 'common', 'fox', ['#c8a97e', '#8d6e4a', '#f5e6c8'], 'dot', 'none', 'dust', 'Carries a smooth pebble everywhere like a favorite toy.'),
    c('c03', 'Tweety', 'common', 'bird', ['#f6d365', '#e0a93b', '#fff3c4'], 'round', 'bow', 'feather', 'Sings the same three notes until they become a song.'),
    c('c04', 'Dewfin', 'common', 'fish', ['#7dd3fc', '#0ea5e9', '#e0f2fe'], 'round', 'fin', 'bubble', 'Leaves tiny rainbows in every splash it makes.'),
    c('c05', 'Tinbot', 'common', 'robot', ['#b8c0cc', '#7c8797', '#38bdf8'], 'visor', 'antenna', 'spark', 'A repair bot still learning which end of the screwdriver is which.'),
    c('c06', 'Sproutle', 'common', 'slime', ['#bef264', '#65a30d', '#ecfccb'], 'sleepy', 'flower', 'petal', 'Naps in sunbeams and grows a new leaf per nap.'),
    c('c07', 'Wisp', 'common', 'ghost', ['#e2e8f0', '#94a3b8', '#f8fafc'], 'closed', 'none', 'smoke', 'More of a cold spot than a ghost, honestly.'),
    c('c08', 'Bubbles', 'common', 'jelly', ['#fbcfe8', '#f472b6', '#fdf2f8'], 'sparkle', 'none', 'bubble', 'Floats a little too high when it is excited.'),
    c('c09', 'Stoneling', 'common', 'golem', ['#a8a29e', '#78716c', '#e7e5e4'], 'dot', 'none', 'dust', 'Small enough to sit in a palm; heavier than it looks.'),
    c('c10', 'Nibbles', 'common', 'serpent', ['#86efac', '#16a34a', '#dcfce7'], 'round', 'bell', 'sparkle', 'A shoelace with opinions.'),

    // ---- Uncommon (10)
    c('c11', 'Emberkit', 'uncommon', 'fox', ['#fb923c', '#c2410c', '#fed7aa'], 'sparkle', 'scarf', 'ember', 'Its tail-tip glows brighter when it is listening.'),
    c('c12', 'Puddle', 'uncommon', 'slime', ['#60a5fa', '#2563eb', '#dbeafe'], 'round', 'shell', 'water', 'Keeps a perfect copy of the sky on its back.'),
    c('c13', 'Chirp', 'uncommon', 'bird', ['#34d399', '#059669', '#d1fae5'], 'sparkle', 'leaf', 'feather', 'Builds nests out of forgotten homework.'),
    c('c14', 'Crackle', 'uncommon', 'elemental', ['#fde047', '#eab308', '#fef9c3'], 'glow', 'none', 'lightning', 'A tiny storm cloud that decided to be a pet.'),
    c('c15', 'Glimfin', 'uncommon', 'fish', ['#a5b4fc', '#6366f1', '#e0e7ff'], 'star', 'fin', 'bubble', 'Swims through starlight like water.'),
    c('c16', 'Bolt', 'uncommon', 'robot', ['#fcd34d', '#d97706', '#1f2937'], 'visor', 'antenna', 'spark', 'Runs on curiosity and the occasional static shock.'),
    c('c17', 'Shiver', 'uncommon', 'ghost', ['#bae6fd', '#38bdf8', '#f0f9ff'], 'closed', 'halo', 'ice', 'Leaves frost flowers wherever it lingers.'),
    c('c18', 'Coral', 'uncommon', 'jelly', ['#fda4af', '#fb7185', '#ffe4e6'], 'sparkle', 'shell', 'bubble', 'A jelly with a shell it outgrew but refuses to lose.'),
    c('c19', 'Coalette', 'uncommon', 'golem', ['#9ca3af', '#4b5563', '#f97316'], 'angry', 'horn', 'ember', 'Warm to hug, if you are brave.'),
    c('c20', 'Vinesy', 'uncommon', 'serpent', ['#4ade80', '#15803d', '#bbf7d0'], 'round', 'flower', 'leaf', 'Ties itself into bows to show it cares.'),

    // ---- Rare (9)
    c('c21', 'Frostfox', 'rare', 'fox', ['#e0f2fe', '#0ea5e9', '#ffffff'], 'sparkle', 'scarf', 'ice', 'Each pawstep makes a small, perfect snowflake.'),
    c('c22', 'Zephyr', 'rare', 'bird', ['#c4b5fd', '#7c3aed', '#ede9fe'], 'star', 'none', 'feather', 'Rides the wind that other birds only complain about.'),
    c('c23', 'Magmaw', 'rare', 'elemental', ['#f97316', '#b91c1c', '#fde68a'], 'glow', 'none', 'fire', 'A friendly ember spirit with a lava-lamp heart.'),
    c('c24', 'Voltix', 'rare', 'robot', ['#67e8f9', '#0891b2', '#164e63'], 'visor', 'gem', 'lightning', 'Built to charge phones; prefers charging moods.'),
    c('c25', 'Phantom', 'rare', 'ghost', ['#c084fc', '#6b21a8', '#f3e8ff'], 'glow', 'mask', 'shadow', 'Wears a paper mask so it feels less see-through.'),
    c('c26', 'Ripple', 'rare', 'jelly', ['#5eead4', '#0d9488', '#ccfbf1'], 'sparkle', 'none', 'water', 'Its bell rings a note only calm people can hear.'),
    c('c27', 'Basalt', 'rare', 'golem', ['#6b7280', '#374151', '#f59e0b'], 'dot', 'gem', 'sand', 'A walking rock garden with a glowing core.'),
    c('c28', 'Lumen', 'rare', 'cosmic', ['#818cf8', '#4338ca', '#e0e7ff'], 'star', 'orbit', 'sparkle', 'A little constellation that follows you home.'),
    c('c29', 'Driftfin', 'rare', 'fish', ['#f0abfc', '#c026d3', '#fae8ff'], 'star', 'fin', 'bubble', 'Swims in loops just to show off its fins.'),

    // ---- Epic (8)
    c('c30', 'Cindertail', 'epic', 'dragon', ['#fb7185', '#be123c', '#fecdd3'], 'angry', 'horn', 'ember', 'Small dragon, enormous opinions about treasure.'),
    c('c31', 'Aurorafox', 'epic', 'fox', ['#a7f3d0', '#059669', '#f0fdfa'], 'sparkle', 'halo', 'aurora', 'Its fur ripples in colors that have no names yet.'),
    c('c32', 'Stormwing', 'epic', 'bird', ['#93c5fd', '#1d4ed8', '#eff6ff'], 'glow', 'none', 'lightning', 'Thunder is just its way of clearing its throat.'),
    c('c33', 'Nebulon', 'epic', 'cosmic', ['#f0abfc', '#7e22ce', '#fdf4ff'], 'star', 'orbit', 'star', 'A pocket nebula with a very specific favorite star.'),
    c('c34', 'Ironhide', 'epic', 'golem', ['#94a3b8', '#475569', '#38bdf8'], 'visor', 'gem', 'spark', 'Carved from an ancient bridge; still holds things up.'),
    c('c35', 'Tempest', 'epic', 'elemental', ['#38bdf8', '#0369a1', '#e0f2fe'], 'glow', 'none', 'water', 'A wave that learned to stand up and cheer.'),
    c('c36', 'Mirage', 'epic', 'serpent', ['#fcd34d', '#b45309', '#fef3c7'], 'sparkle', 'gem', 'sand', 'Never quite where you last saw it.'),
    c('c37', 'Abyss', 'epic', 'fish', ['#312e81', '#1e1b4b', '#a5b4fc'], 'glow', 'lantern', 'bubble', 'Lights its own way through the deepest dark.'),

    // ---- Legendary (7)
    c('c38', 'Pyrewing', 'legendary', 'dragon', ['#f97316', '#7c2d12', '#fde047'], 'angry', 'crown', 'fire', 'Every scale is a tiny forge door.'),
    c('c39', 'Thunderclaw', 'legendary', 'fox', ['#fde047', '#a16207', '#fef9c3'], 'glow', 'gem', 'lightning', 'Stores a whole storm in its tail for emergencies.'),
    c('c40', 'Solarsong', 'legendary', 'bird', ['#fbbf24', '#b45309', '#fffbeb'], 'star', 'crown', 'sparkle', 'Sings at dawn and the dawn listens.'),
    c('c41', 'Leviathan', 'legendary', 'serpent', ['#2dd4bf', '#115e59', '#ccfbf1'], 'glow', 'crown', 'water', 'A river that got tired of staying in its banks.'),
    c('c42', 'Chronos', 'legendary', 'robot', ['#fbbf24', '#78350f', '#fef3c7'], 'visor', 'gem', 'spark', 'Its clock hands spin faster when you are having fun.'),
    c('c43', 'Eclipse', 'legendary', 'cosmic', ['#a78bfa', '#312e81', '#f5f3ff'], 'star', 'orbit', 'shadow', 'Wears a ring of night sky like a scarf.'),
    c('c44', 'Glacier', 'legendary', 'golem', ['#bae6fd', '#0369a1', '#f0f9ff'], 'visor', 'crown', 'ice', 'Old enough to remember when the valley was a sea.'),

    // ---- Mythic (6)
    c('c45', 'Voidmaw', 'mythic', 'dragon', ['#4c1d95', '#1e1b4b', '#c4b5fd'], 'glow', 'horn', 'shadow', 'A dragon-shaped hole in the sky with excellent manners.'),
    c('c46', 'Phoenix', 'mythic', 'bird', ['#ef4444', '#b91c1c', '#fde047'], 'sparkle', 'crown', 'fire', 'Gets a little wiser every time it starts over.'),
    c('c47', 'Aether', 'mythic', 'elemental', ['#e9d5ff', '#7e22ce', '#fdf4ff'], 'glow', 'halo', 'aurora', 'A thought that decided to take a shape.'),
    c('c48', 'Hydra', 'mythic', 'serpent', ['#22c55e', '#14532d', '#bbf7d0'], 'angry', 'crown', 'leaf', 'Every head has a different favorite subject.'),
    c('c49', 'Starseed', 'mythic', 'jelly', ['#c084fc', '#581c87', '#fae8ff'], 'star', 'orbit', 'star', 'A nursery for brand-new stars, disguised as a jellyfish.'),
    c('c50', 'Mammoth', 'mythic', 'golem', ['#d6d3d1', '#57534e', '#f59e0b'], 'dot', 'crown', 'ice', 'Carries a whole winter in its shoulders.'),

    // ---- Ancient (5)
    c('c51', 'Wyrm', 'ancient', 'dragon', ['#b45309', '#451a03', '#fbbf24'], 'glow', 'crown', 'fire', 'Coiled around a mountain it has outlived twice.'),
    c('c52', 'Worldroot', 'ancient', 'golem', ['#4d7c0f', '#1a2e05', '#a3e635'], 'closed', 'crown', 'leaf', 'Its heartbeat is measured in seasons.'),
    c('c53', 'Ouroboros', 'ancient', 'serpent', ['#f59e0b', '#78350f', '#fef3c7'], 'star', 'ring', 'sand', 'A circle that remembers being a line.'),
    c('c54', 'Celestia', 'ancient', 'cosmic', ['#fde68a', '#92400e', '#fffbeb'], 'star', 'halo', 'star', 'Keeps the oldest map of the night sky.'),
    c('c55', 'Abyssal', 'ancient', 'fish', ['#0f766e', '#042f2e', '#5eead4'], 'glow', 'lantern', 'water', 'The deep ocean wrote a creature and signed it here.'),

    // ---- Celestial (4)
    c('c56', 'Astraea', 'celestial', 'cosmic', ['#e0f2fe', '#0369a1', '#ffffff'], 'star', 'halo', 'star', 'Weighs wishes and keeps the light ones.'),
    c('c57', 'Seraph', 'celestial', 'bird', ['#fef3c7', '#d97706', '#ffffff'], 'sparkle', 'halo', 'aurora', 'Six wings, all of them slightly overbooked.'),
    c('c58', 'Nyx', 'celestial', 'fox', ['#312e81', '#0f172a', '#a5b4fc'], 'star', 'orbit', 'shadow', 'The reason constellations seem to move at night.'),
    c('c59', 'Tideheart', 'celestial', 'jelly', ['#a5f3fc', '#0e7490', '#ffffff'], 'sparkle', 'halo', 'water', 'Every tide on Earth is a slow blink.'),

    // ---- Ultra (3)
    c('c60', 'Prismaw', 'ultra', 'dragon', ['#ffffff', '#c084fc', '#38bdf8'], 'glow', 'crown', 'prism', 'Splits a single sunbeam into a hundred futures.'),
    c('c61', 'Eternity', 'ultra', 'elemental', ['#fef9c3', '#f472b6', '#a5f3fc'], 'glow', 'ring', 'aurora', 'A quiet loop of light that has always been here.'),
    c('c62', 'Genesis', 'ultra', 'cosmic', ['#ffffff', '#f59e0b', '#8b5cf6'], 'star', 'crown', 'prism', 'The first star that ever opened its eyes.'),

    // ---- Secret (2)
    c('c63', 'Infinity', 'secret', 'cosmic', ['#111827', '#f472b6', '#facc15'], 'star', 'ring', 'rainbow', 'A creature made of every number at once.'),
    c('c64', 'Vee Eternal', 'secret', 'dragon', ['#fff7ed', '#f97316', '#facc15'], 'glow', 'crown', 'prism', 'The original spark that started Veelearn.')
].map((creature) => ({
    ...creature,
    rarityName: RARITY_BY_KEY[creature.rarity].name,
    baseOdds: RARITY_BY_KEY[creature.rarity].baseOdds
}));

const CREATURE_BY_ID = new Map(CREATURES.map((cr) => [cr.id, cr]));
const BY_RARITY = new Map(RARITY_KEYS.map((key) => [key, CREATURES.filter((cr) => cr.rarity === key)]));

function creatureById(id) {
    return CREATURE_BY_ID.get(String(id)) || null;
}

function creaturesByRarity(rarity) {
    return BY_RARITY.get(String(rarity)) || [];
}

function rarityOf(rarity) {
    return RARITY_BY_KEY[String(rarity)] || null;
}

/** Smooth luck multiplier: log-linear between the pinned anchors. */
function luckMultiplier(streak) {
    const s = clamp(Math.floor(Number(streak) || 0), 0, LUCK_CAP);
    for (let i = 0; i < LUCK_ANCHORS.length - 1; i += 1) {
        const [s0, m0] = LUCK_ANCHORS[i];
        const [s1, m1] = LUCK_ANCHORS[i + 1];
        if (s === s0) return m0;
        if (s === s1) return m1;
        if (s > s0 && s < s1) {
            const t = (s - s0) / (s1 - s0);
            const value = m0 * Math.pow(m1 / m0, t);
            return Math.round(value * 10000) / 10000;
        }
    }
    return LUCK_ANCHORS[LUCK_ANCHORS.length - 1][1];
}

/** Minimum rarity rank forced by the current streak (0 = Common). */
function minRankForStreak(streak) {
    const s = clamp(Math.floor(Number(streak) || 0), 0, LUCK_CAP);
    let rank = 0;
    for (const floor of RARITY_FLOORS) {
        if (s >= floor.minStreak) rank = Math.max(rank, floor.minRank);
    }
    return rank;
}

/**
 * How strongly luck multiplies a tier's weight.
 *
 * Rare and up are multiplied by the luck curve; higher tiers scale with a
 * small exponent step so the top of the table (especially Secret / Infinity)
 * becomes genuinely reachable on long streaks without flattening the base
 * odds. Rare (rank 2) uses the curve multiplier exactly.
 */
function tierLuckMultiplier(rank, mult) {
    if (rank < 2) return 1;
    return Math.pow(mult, 1 + (rank - 2) * TIER_LUCK_EXPONENT_STEP);
}

function prismaticChance(streak) {
    const mult = luckMultiplier(streak);
    const t = clamp((mult - 1) / (LUCK_ANCHORS[LUCK_ANCHORS.length - 1][1] - 1), 0, 1);
    return PRISMATIC_BASE_CHANCE + (PRISMATIC_MAX_CHANCE - PRISMATIC_BASE_CHANCE) * t;
}

/**
 * Live odds for a streak. Weights are the 1-in-N base odds, scaled by luck for
 * Rare+ tiers, zeroed below the streak's rarity floor, then normalized so the
 * tier probabilities sum to exactly 1.
 */
const ODDS_CACHE = new Map();

function computeOdds(streak) {
    const s = clamp(Math.floor(Number(streak) || 0), 0, LUCK_CAP);
    if (ODDS_CACHE.has(s)) return ODDS_CACHE.get(s);
    const mult = luckMultiplier(s);
    const minRank = minRankForStreak(s);
    const raw = RARITIES.map((r) => {
        if (r.rank < minRank) return { weight: 0, tierMult: tierLuckMultiplier(r.rank, mult) };
        const base = 1 / r.baseOdds;
        const tierMult = tierLuckMultiplier(r.rank, mult);
        return { weight: base * tierMult, tierMult };
    });
    const total = raw.reduce((sum, item) => sum + item.weight, 0) || 1;
    const tiers = RARITIES.map((r, i) => {
        const probability = raw[i].weight / total;
        return {
            key: r.key,
            name: r.name,
            alias: r.alias || null,
            rank: r.rank,
            baseOdds: r.baseOdds,
            baseOneIn: r.baseOdds,
            multiplier: Math.round(raw[i].tierMult * 10000) / 10000,
            weight: raw[i].weight,
            probability,
            oneIn: probability > 0 ? Math.max(1, Math.round(1 / probability)) : null,
            locked: r.rank < minRank
        };
    });
    const pChance = prismaticChance(s);
    const secretTier = tiers.find((t) => t.key === 'secret');
    const result = {
        luckStreak: s,
        luckCap: LUCK_CAP,
        luckMultiplier: mult,
        minRank,
        minRarity: RARITIES[minRank].key,
        prismatic: {
            chance: pChance,
            oneIn: Math.max(1, Math.round(1 / pChance))
        },
        tiers,
        secret: {
            baseOdds: RARITY_BY_KEY.secret.baseOdds,
            probability: secretTier ? secretTier.probability : 0,
            oneIn: secretTier ? secretTier.oneIn : null
        }
    };
    ODDS_CACHE.set(s, result);
    return result;
}

function cryptoRng() {
    return crypto.randomBytes(6).readUIntBE(0, 6) / 281474976710656;
}

/**
 * Pick a tier, creature and variant. Pure given (streak, rng), so tests can
 * pin outcomes with a deterministic generator.
 */
function rollCreature({ streak = 0, rng = cryptoRng } = {}) {
    const odds = computeOdds(streak);
    const draw = Math.min(0.999999999, Math.max(0, Number(rng()) || 0));
    const unlocked = odds.tiers.filter((t) => t.probability > 0);
    let cursor = 0;
    let chosen = unlocked[unlocked.length - 1];
    for (const tier of unlocked) {
        cursor += tier.probability;
        if (draw < cursor) {
            chosen = tier;
            break;
        }
    }
    const pool = creaturesByRarity(chosen.key);
    const pick = Math.min(pool.length - 1, Math.floor(Math.max(0, Number(rng()) || 0) * pool.length));
    const creature = pool[pick];
    const variantDraw = Number(rng());
    const variant = variantDraw < odds.prismatic.chance ? 'prismatic' : 'normal';
    return {
        creature,
        rarity: chosen.key,
        rarityName: chosen.name,
        baseOdds: chosen.baseOdds,
        variant,
        odds
    };
}

function starMultiplier(stars) {
    const s = clamp(Math.floor(Number(stars) || 1), 1, MAX_STARS);
    return Math.pow(STAR_INCOME_MULT, s - 1);
}

function effectiveIncome(creatureOrId, { stars = 1, variant = 'normal' } = {}) {
    const creature = typeof creatureOrId === 'string' ? creatureById(creatureOrId) : creatureOrId;
    if (!creature) return 0;
    const base = Number(creature.income || 0) * starMultiplier(stars);
    const mult = variant === 'prismatic' ? PRISMATIC_MULT : 1;
    return Math.max(1, Math.round(base * mult));
}

function formatOneIn(n) {
    const v = Math.max(1, Math.round(Number(n) || 1));
    return `1 in ${v.toLocaleString('en-US')}`;
}

module.exports = {
    RARITIES,
    RARITY_KEYS,
    RARITY_BY_KEY,
    FAMILIES,
    CREATURES,
    LUCK_CAP,
    LUCK_ANCHORS,
    RARITY_FLOORS,
    STAR_INCOME_MULT,
    MAX_STARS,
    MERGE_COPIES,
    PRISMATIC_MULT,
    creatureById,
    creaturesByRarity,
    rarityOf,
    luckMultiplier,
    minRankForStreak,
    prismaticChance,
    computeOdds,
    cryptoRng,
    rollCreature,
    starMultiplier,
    effectiveIncome,
    formatOneIn
};
