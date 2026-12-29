'use strict';

/**
 * Arena offline checks: catalog, odds/luck, level detection/outgrown gate,
 * practice-only eligibility, roll idempotency, merge/fuse conservation,
 * leaderboard ordering/weekly window, rare-pulls feed and profile summary.
 *
 *   node test-arena.js
 */

const catalog = require('./arena-catalog');
const createArena = require('./arena');

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
    if (cond) {
        pass += 1;
        return;
    }
    failures.push(detail ? `${name} — ${detail}` : name);
}
function eq(name, actual, expected) {
    ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function close(name, actual, expected, eps = 1e-9) {
    ok(name, Math.abs(Number(actual) - Number(expected)) <= eps, `expected ${expected}, got ${actual}`);
}

function seqRng(values) {
    let i = 0;
    return () => {
        const v = values[i % values.length];
        i += 1;
        return v;
    };
}

// ------------------------------------------------------------------ catalog
{
    eq('catalog has 64 creatures', catalog.CREATURES.length, 64);
    const byRarity = {};
    for (const cr of catalog.CREATURES) byRarity[cr.rarity] = (byRarity[cr.rarity] || 0) + 1;
    const expected = {
        common: 10,
        uncommon: 10,
        rare: 9,
        epic: 8,
        legendary: 7,
        mythic: 6,
        ancient: 5,
        celestial: 4,
        ultra: 3,
        secret: 2
    };
    ok(
        'rarity distribution is 10/10/9/8/7/6/5/4/3/2',
        Object.keys(expected).every((k) => byRarity[k] === expected[k]),
        JSON.stringify(byRarity)
    );
    ok('all ten rarities are present', catalog.RARITIES.length === 10 && catalog.RARITY_KEYS.every((k) => byRarity[k] > 0));
    ok(
        'base odds match the pinned table',
        JSON.stringify(catalog.RARITIES.map((r) => r.baseOdds)) ===
            JSON.stringify([2, 4, 8, 20, 60, 200, 800, 4000, 25000, 1000000])
    );
    eq('secret rarity is named Infinity', catalog.RARITY_BY_KEY.secret.alias, 'Infinity');
    ok('every creature has a unique id', new Set(catalog.CREATURES.map((c) => c.id)).size === 64);
    ok('every creature has a unique name', new Set(catalog.CREATURES.map((c) => c.name)).size === 64);
    const families = new Set(catalog.CREATURES.map((c) => c.art && c.art.family));
    eq('all 12 art families are used', families.size, 12);
    ok('every family is in the pinned list', [...families].every((f) => catalog.FAMILIES.includes(f)));
    ok(
        'every creature carries art config and a flavor line',
        catalog.CREATURES.every(
            (c) =>
                c.art &&
                catalog.FAMILIES.includes(c.art.family) &&
                Array.isArray(c.art.palette) &&
                c.art.palette.length >= 2 &&
                c.art.eyes &&
                c.art.accessory &&
                c.art.particle &&
                typeof c.flavor === 'string' &&
                c.flavor.length > 8 &&
                c.income > 0
        )
    );
    ok('every creature resolves by id', catalog.CREATURES.every((c) => catalog.creatureById(c.id) === c));
    ok('secret pets are the highest income', catalog.creatureById('c63').rarity === 'secret' && catalog.creatureById('c63').income === 600);
}

// ---------------------------------------------------------------- odds/luck
{
    const anchors = [
        [0, 1],
        [5, 2.5],
        [10, 6],
        [20, 40],
        [30, 150],
        [40, 500]
    ];
    ok(
        'luck curve hits every pinned anchor',
        anchors.every(([s, m]) => Math.abs(catalog.luckMultiplier(s) - m) < 1e-9),
        anchors.map(([s]) => `${s}:${catalog.luckMultiplier(s)}`).join(' ')
    );
    eq('luck is capped at 40', catalog.luckMultiplier(40), 500);
    eq('luck above the cap stays 500', catalog.luckMultiplier(99), 500);
    let monotonic = true;
    for (let s = 1; s <= 40; s += 1) {
        if (catalog.luckMultiplier(s) < catalog.luckMultiplier(s - 1)) monotonic = false;
    }
    ok('luck multiplier is monotonic', monotonic);
    ok('luck curve interpolates smoothly between anchors', catalog.luckMultiplier(15) > 6 && catalog.luckMultiplier(15) < 40);

    const base = catalog.computeOdds(0);
    close('base tier weights sum to 1', base.tiers.reduce((s, t) => s + t.probability, 0), 1, 1e-9);
    ok('base odds table matches the catalog', base.tiers.every((t, i) => t.baseOdds === catalog.RARITIES[i].baseOdds));
    eq('base luck multiplier is 1', base.luckMultiplier, 1);
    eq('base minimum rarity is common', base.minRarity, 'common');
    ok('base secret one-in is about a million', base.secret.oneIn >= 900000 && base.secret.oneIn <= 1000000, String(base.secret.oneIn));

    const streaks = [0, 5, 10, 20, 30, 40];
    const rarePlus = streaks.map((s) => catalog.computeOdds(s).tiers.filter((t) => t.rank >= 2).reduce((a, t) => a + t.probability, 0));
    ok(
        'Rare+ probability rises with luck until the floor guarantees it',
        rarePlus[0] < rarePlus[1] && rarePlus[1] < rarePlus[2] && rarePlus.every((v, i) => i === 0 || v >= rarePlus[i - 1]) && rarePlus[3] > 0.9999,
        rarePlus.map((v) => v.toFixed(4)).join(' ')
    );
    const secretProbs = streaks.map((s) => catalog.computeOdds(s).secret.probability);
    ok(
        'Secret probability rises monotonically with luck',
        secretProbs.every((v, i) => i === 0 || v > secretProbs[i - 1]),
        secretProbs.map((v) => v.toExponential(2)).join(' ')
    );
    const o10 = catalog.computeOdds(10);
    const o20 = catalog.computeOdds(20);
    const o30 = catalog.computeOdds(30);
    ok('streak 10 locks Common and floors at Uncommon', o10.minRarity === 'uncommon' && o10.tiers[0].probability === 0 && o10.tiers[0].locked);
    ok('streak 20 floors at Rare+', o20.minRarity === 'rare' && o20.tiers[0].probability === 0 && o20.tiers[1].probability === 0);
    ok('streak 30 floors at Epic+', o30.minRarity === 'epic' && o30.tiers.slice(0, 3).every((t) => t.probability === 0));
    for (const s of [10, 20, 30, 40]) {
        const o = catalog.computeOdds(s);
        close(`streak ${s} weights still sum to 1`, o.tiers.reduce((a, t) => a + t.probability, 0), 1, 1e-9);
    }
    const o40 = catalog.computeOdds(40);
    ok('Secret is reachable in the low thousands at streak 30', o30.secret.oneIn > 1000 && o30.secret.oneIn < 12000, String(o30.secret.oneIn));
    ok('Secret is reachable in the low thousands at streak 40', o40.secret.oneIn > 1000 && o40.secret.oneIn < 8000, String(o40.secret.oneIn));
    ok('Rare uses the curve multiplier exactly', Math.abs(o30.tiers.find((t) => t.key === 'rare').multiplier - 150) < 1e-6);
    ok('higher tiers scale above the base curve', o30.tiers.find((t) => t.key === 'secret').multiplier > 150);

    ok('prismatic starts at 1 in 100', Math.round(1 / catalog.prismaticChance(0)) === 100, String(catalog.prismaticChance(0)));
    ok('prismatic tops out near 1 in 15', Math.round(1 / catalog.prismaticChance(40)) === 15, String(catalog.prismaticChance(40)));
    ok('prismatic chance rises with luck', catalog.prismaticChance(30) > catalog.prismaticChance(10) && catalog.prismaticChance(10) > catalog.prismaticChance(0));

    // Deterministic rolls.
    const commonRoll = catalog.rollCreature({ streak: 0, rng: seqRng([0, 0, 0.5]) });
    ok('a low draw rolls Common at streak 0', commonRoll.rarity === 'common' && commonRoll.baseOdds === 2, commonRoll.rarity);
    const o40secret = catalog.computeOdds(40);
    const secretProb = o40secret.secret.probability;
    const secretRoll = catalog.rollCreature({ streak: 40, rng: seqRng([1 - secretProb / 2, 0, 0.9]) });
    ok('a top-tier draw reaches Secret at streak 40', secretRoll.rarity === 'secret' && secretRoll.baseOdds === 1000000, secretRoll.rarity);
    const prismRoll = catalog.rollCreature({ streak: 0, rng: seqRng([0, 0, 0.005]) });
    eq('a low variant draw makes a Prismatic pet', prismRoll.variant, 'prismatic');
    const normalRoll = catalog.rollCreature({ streak: 0, rng: seqRng([0, 0, 0.5]) });
    eq('a high variant draw stays normal', normalRoll.variant, 'normal');
    const sameA = catalog.rollCreature({ streak: 22, rng: seqRng([0.31, 0.42, 0.77]) });
    const sameB = catalog.rollCreature({ streak: 22, rng: seqRng([0.31, 0.42, 0.77]) });
    ok(
        'a roll is deterministic given streak and rng',
        sameA.creature.id === sameB.creature.id && sameA.rarity === sameB.rarity && sameA.variant === sameB.variant
    );

    close('star multiplier is 1.8 per star', catalog.starMultiplier(3), 3.24, 1e-9);
    eq('5-star common effective income is 10', catalog.effectiveIncome('c01', { stars: 5, variant: 'normal' }), 10);
    eq('Prismatic doubles effective income', catalog.effectiveIncome('c01', { stars: 5, variant: 'prismatic' }), 21);
    eq('base rare income is 4', catalog.creatureById('c21').income, 4);
}

// ------------------------------------------------------------ level helpers
{
    eq('skill grade_band wins over course grade_level', createArena.resolveLevel({ skillGradeBand: 8, courseGradeLevel: 11 }), 8);
    eq('course grade_level is the next fallback', createArena.resolveLevel({ skillGradeBand: null, courseGradeLevel: 10 }), 10);
    eq('course title band is used when no column exists', createArena.resolveLevel({ courseTitle: 'AP Calculus AB' }), 12);
    eq('math.g8 track maps to 8', createArena.resolveLevel({ track: 'math.g8' }), 8);
    eq('algebra1 track maps to 9', createArena.resolveLevel({ track: 'algebra1' }), 9);
    eq('sat.math track maps to 11', createArena.resolveLevel({ track: 'sat.math' }), 11);
    eq('apcalc track maps to 12', createArena.resolveLevel({ track: 'apcalc' }), 12);
    eq('math.hs track maps to 10', createArena.resolveLevel({ track: 'math.hs' }), 10);
    eq('unknown level resolves to null', createArena.resolveLevel({ track: 'mystery.track' }), null);

    const NOW = Date.parse('2026-12-29T12:00:00.000Z');
    const OLD = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
    const RECENT = new Date(NOW - 4 * 60 * 1000).toISOString();
    const ev = (level, correct, ms = 3000, sessionId = 1) => ({
        id: 0,
        level,
        correct: correct ? 1 : 0,
        ms,
        hints: 0,
        ranked: 1,
        session_id: sessionId
    });
    eq('floor starts at 1 with no evidence', createArena.detectLevel({ events: [], nowMs: NOW, floorUpdatedAt: OLD }).floor, 1);
    eq(
        'twelve corrects at grade 8 across two sessions raise the floor only one step (to 2), not to 8',
        createArena.detectLevel({
            events: [
                ...Array.from({ length: 6 }, () => ev(8, true, 5000, 1)),
                ...Array.from({ length: 6 }, () => ev(8, true, 5000, 2))
            ],
            floor: 1,
            floorUpdatedAt: OLD,
            nowMs: NOW
        }).floor,
        2
    );
    eq(
        'eleven corrects across two sessions are not enough to raise the floor',
        createArena.detectLevel({
            events: [
                ...Array.from({ length: 6 }, () => ev(2, true, 5000, 1)),
                ...Array.from({ length: 5 }, () => ev(2, true, 5000, 2))
            ],
            floor: 1,
            floorUpdatedAt: OLD,
            nowMs: NOW
        }).floor,
        1
    );
    eq(
        'twelve corrects in one session are not enough (20 are needed in one session)',
        createArena.detectLevel({
            events: Array.from({ length: 12 }, () => ev(2, true, 5000, 1)),
            floor: 1,
            floorUpdatedAt: OLD,
            nowMs: NOW
        }).floor,
        1
    );
    eq(
        'twenty corrects in one session raise the floor one step',
        createArena.detectLevel({
            events: Array.from({ length: 20 }, () => ev(2, true, 5000, 1)),
            floor: 1,
            floorUpdatedAt: OLD,
            nowMs: NOW
        }).floor,
        2
    );
    eq(
        'accuracy below 80% does not raise the floor',
        createArena.detectLevel({
            events: [
                ...Array.from({ length: 6 }, () => ev(2, true, 5000, 1)),
                ...Array.from({ length: 6 }, () => ev(2, true, 5000, 2)),
                ...Array.from({ length: 4 }, () => ev(2, false, 5000, 2))
            ],
            floor: 1,
            floorUpdatedAt: OLD,
            nowMs: NOW
        }).floor,
        1
    );
    eq(
        'a floor change in the last 10 minutes blocks mastery',
        createArena.detectLevel({
            events: [
                ...Array.from({ length: 6 }, () => ev(2, true, 5000, 1)),
                ...Array.from({ length: 6 }, () => ev(2, true, 5000, 2))
            ],
            floor: 1,
            floorUpdatedAt: RECENT,
            nowMs: NOW
        }).floor,
        1
    );
    eq(
        'the floor never goes down',
        createArena.detectLevel({ events: [ev(2, false), ev(2, false), ev(2, false)], floor: 8, nowMs: NOW, floorUpdatedAt: OLD }).floor,
        8
    );
    eq(
        'unknown-level answers never affect detection',
        createArena.detectLevel({ events: Array.from({ length: 12 }, () => ev(null, true, 1000)), floor: 1, nowMs: NOW, floorUpdatedAt: OLD }).floor,
        1
    );
    ok(
        'unknown-level answers never trigger the outgrown gate',
        createArena.detectLevel({ events: Array.from({ length: 12 }, () => ev(null, true, 1000)), floor: 1, nowMs: NOW, floorUpdatedAt: OLD }).outgrown === false
    );

    // 40 fast level-1 corrects in four minutes never raise the floor.
    const fastForty = createArena.detectLevel({
        events: Array.from({ length: 40 }, () => ev(1, true, 1800, 1)),
        floor: 1,
        floorUpdatedAt: RECENT,
        nowMs: NOW
    });
    ok('40 fast level-1 corrects within 4 minutes keep the floor at 1 (no cascade)', fastForty.floor === 1 && !fastForty.outgrown, JSON.stringify(fastForty));

    const grind = Array.from({ length: 15 }, () => ev(8, true, 2000, 5));
    const out = createArena.detectLevel({ events: grind, floor: 8, floorUpdatedAt: OLD, nowMs: NOW, sessionId: 5 });
    ok('15 fast corrects at the floor raise it by one', out.floor === 9 && out.floorChanged, JSON.stringify(out));
    ok('the outgrown gate is marked', out.outgrown === true && out.triggered === true && out.outgrownFrom === 8, JSON.stringify(out));

    const fourteen = createArena.detectLevel({
        events: Array.from({ length: 14 }, () => ev(8, true, 2000, 5)),
        floor: 8,
        floorUpdatedAt: OLD,
        nowMs: NOW,
        sessionId: 5
    });
    ok('14 fast corrects at the floor are not enough to trigger the gate', fourteen.floor === 8 && !fourteen.outgrown, JSON.stringify(fourteen));

    const slow = Array.from({ length: 15 }, () => ev(8, true, 9000, 5));
    const slowOut = createArena.detectLevel({ events: slow, floor: 8, floorUpdatedAt: OLD, nowMs: NOW, sessionId: 5 });
    ok('slow corrects at the floor do not trigger the gate', slowOut.floor === 8 && !slowOut.outgrown, JSON.stringify(slowOut));

    const sloppy = createArena.detectLevel({
        events: [
            ...Array.from({ length: 15 }, () => ev(8, true, 2000, 5)),
            ...Array.from({ length: 2 }, () => ev(8, false, 2000, 5))
        ],
        floor: 8,
        floorUpdatedAt: OLD,
        nowMs: NOW,
        sessionId: 5
    });
    ok('accuracy below 90% blocks the outgrown gate', sloppy.floor === 8 && !sloppy.outgrown, JSON.stringify(sloppy));

    const fastBelow = Array.from({ length: 15 }, () => ev(6, true, 2500, 5));
    const belowOut = createArena.detectLevel({ events: fastBelow, floor: 8, floorUpdatedAt: OLD, nowMs: NOW, sessionId: 5 });
    ok('15 fast corrects below the floor trigger the gate', belowOut.floor === 9 && belowOut.outgrown && belowOut.outgrownFrom === 8, JSON.stringify(belowOut));

    const recentFloor = createArena.detectLevel({ events: grind, floor: 8, floorUpdatedAt: RECENT, nowMs: NOW, sessionId: 5 });
    ok('the outgrown gate waits 10 minutes after a floor change', recentFloor.floor === 8 && !recentFloor.outgrown, JSON.stringify(recentFloor));

    const recentGate = createArena.detectLevel({
        events: grind,
        floor: 8,
        floorUpdatedAt: OLD,
        lastGateAt: new Date(NOW - 20 * 60 * 1000).toISOString(),
        lastGateSessionId: 4,
        sessionId: 5,
        nowMs: NOW
    });
    ok('the outgrown gate fires at most once per 30 minutes', recentGate.floor === 8 && !recentGate.outgrown, JSON.stringify(recentGate));

    const sameSessionGate = createArena.detectLevel({
        events: grind,
        floor: 8,
        floorUpdatedAt: OLD,
        lastGateAt: new Date(NOW - 40 * 60 * 1000).toISOString(),
        lastGateSessionId: 5,
        sessionId: 5,
        nowMs: NOW
    });
    ok('the outgrown gate fires at most once per session', sameSessionGate.floor === 8 && !sameSessionGate.outgrown, JSON.stringify(sameSessionGate));

    const cleared = createArena.detectLevel({
        events: [ev(9, true, 5000)],
        floor: 9,
        wasOutgrown: true,
        outgrownFrom: 8,
        lastCorrect: true,
        lastLevel: 9
    });
    ok('answering at/above the floor clears the gate', cleared.outgrown === false && cleared.floor === 9, JSON.stringify(cleared));

    const clearedWrong = createArena.detectLevel({
        events: [ev(9, false, 5000)],
        floor: 9,
        wasOutgrown: true,
        outgrownFrom: 8,
        lastCorrect: false,
        lastLevel: 9
    });
    ok('answering at the floor clears the gate even when wrong', clearedWrong.outgrown === false && clearedWrong.floor === 9, JSON.stringify(clearedWrong));

    const stillGated = createArena.detectLevel({
        events: [ev(8, true, 5000)],
        floor: 9,
        wasOutgrown: true,
        outgrownFrom: 8,
        lastCorrect: true,
        lastLevel: 8
    });
    ok('answering below the floor keeps the gate open', stillGated.outgrown === true && stillGated.floor === 9, JSON.stringify(stillGated));

    const gateNoRetrigger = createArena.detectLevel({
        events: [
            ...Array.from({ length: 20 }, () => ev(9, true, 2000, 6)),
            ...Array.from({ length: 15 }, () => ev(8, true, 2000, 6))
        ],
        floor: 9,
        wasOutgrown: true,
        outgrownFrom: 8,
        lastCorrect: true,
        lastLevel: 8,
        floorUpdatedAt: OLD,
        nowMs: NOW,
        sessionId: 6
    });
    ok('an active gate does not raise the floor again while it is open', gateNoRetrigger.floor === 9 && gateNoRetrigger.outgrown === true && !gateNoRetrigger.triggered, JSON.stringify(gateNoRetrigger));
}

// ------------------------------------------------------------- fake database
function makeDb() {
    const db = {
        profiles: new Map(),
        pets: [],
        rolls: [],
        coinEvents: [],
        answerEvents: [],
        sessions: [],
        attempts: [],
        users: [],
        skills: [],
        courses: [],
        qbank: [],
        seq: { pet: 1, roll: 1, coin: 1, answer: 1, attempt: 1, session: 1 },
        clock: new Date('2026-12-29T12:00:00.000Z').getTime()
    };

    const nowIso = () => new Date(db.clock).toISOString();
    const staff = (role) => role === 'admin' || role === 'superadmin';
    const userRow = (id) => db.users.find((u) => Number(u.id) === Number(id)) || null;
    const displayName = (row) => {
        if (!row) return 'Learner';
        if (row.display_name && String(row.display_name).trim()) return String(row.display_name).trim();
        if (row.name && String(row.name).trim()) return String(row.name).trim();
        const email = String(row.email || '');
        return email.includes('@') ? email.split('@')[0] : email || 'Learner';
    };
    const ensureProfile = (userId) => {
        const id = Number(userId);
        if (!db.profiles.has(id)) {
            db.profiles.set(id, {
                user_id: id,
                coins: 0,
                lifetime_coins: 0,
                luck_streak: 0,
                ranked_floor: 1,
                outgrown: 0,
                outgrown_from: null,
                floor_since_id: null,
                floor_updated_at: nowIso(),
                last_gate_at: null,
                last_gate_session_id: null,
                created_at: nowIso(),
                updated_at: nowIso()
            });
        }
        return db.profiles.get(id);
    };
    const petCount = (userId) =>
        new Set(db.pets.filter((p) => Number(p.user_id) === Number(userId)).map((p) => p.creature_id)).size;
    const weekStart = () => {
        const d = new Date(db.clock);
        const diff = (d.getUTCDay() + 6) % 7;
        return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff, 0, 0, 0)).toISOString();
    };
    const weekSums = () => {
        const ws = weekStart();
        const map = new Map();
        for (const e of db.coinEvents) {
            if (String(e.created_at) < ws) continue;
            map.set(Number(e.user_id), (map.get(Number(e.user_id)) || 0) + Number(e.amount));
        }
        return map;
    };

    async function query(sql, params = []) {
        const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
        const p = params || [];
        // arena profiles
        if (s.startsWith('select user_id, coins, lifetime_coins, luck_streak, ranked_floor, outgrown, outgrown_from')) {
            const row = db.profiles.get(Number(p[0]));
            return row ? [{ ...row }] : [];
        }
        if (s.startsWith('insert ignore into arena_profiles')) {
            ensureProfile(p[0]);
            return { affectedRows: 1 };
        }
        if (s.startsWith('update arena_profiles set coins = ?')) {
            const row = db.profiles.get(Number(p[8]));
            if (!row) return { affectedRows: 0 };
            row.coins = Number(p[0]);
            row.lifetime_coins = Number(p[1]);
            row.luck_streak = Number(p[2]);
            row.ranked_floor = Number(p[3]);
            row.outgrown = Number(p[4]);
            row.outgrown_from = p[5] == null ? null : Number(p[5]);
            row.floor_since_id = p[6] == null ? null : Number(p[6]);
            row.last_gate_session_id = p[7] == null ? null : Number(p[7]);
            if (s.includes('floor_updated_at = current_timestamp')) row.floor_updated_at = nowIso();
            if (s.includes('last_gate_at = current_timestamp')) row.last_gate_at = nowIso();
            return { affectedRows: 1 };
        }
        if (s.startsWith('update arena_profiles set outgrown = 0, outgrown_from = null')) {
            const row = db.profiles.get(Number(p[0]));
            if (!row || Number(row.outgrown) !== 1) return { affectedRows: 0 };
            if (s.includes('ranked_floor <= ?') && Number(row.ranked_floor) > Number(p[1])) return { affectedRows: 0 };
            row.outgrown = 0;
            row.outgrown_from = null;
            row.updated_at = nowIso();
            return { affectedRows: 1 };
        }
        if (s.startsWith('insert into arena_profiles')) {
            const id = Number(p[0]);
            db.profiles.set(id, {
                user_id: id,
                coins: Number(p[1] || 0),
                lifetime_coins: Number(p[2] || 0),
                luck_streak: Number(p[3] || 0),
                ranked_floor: Number(p[4] || 1),
                outgrown: Number(p[5] || 0),
                outgrown_from: p[6] == null ? null : Number(p[6]),
                floor_since_id: p[7] == null ? null : Number(p[7]),
                floor_updated_at: s.includes('floor_updated_at') && s.includes('current_timestamp') ? nowIso() : null,
                last_gate_at: s.includes('last_gate_at = current_timestamp') ? nowIso() : null,
                last_gate_session_id: p[8] == null ? null : Number(p[8])
            });
            return { affectedRows: 1 };
        }
        // arena pets
        if (s.startsWith('select id, user_id, creature_id, variant, stars, copies, created_at, updated_at from arena_pets where user_id = ? order by id asc')) {
            return db.pets.filter((x) => Number(x.user_id) === Number(p[0])).map((x) => ({ ...x }));
        }
        if (s.startsWith('select id, stars, copies from arena_pets where user_id = ? and creature_id = ? and variant = ? limit 1')) {
            const hit = db.pets.find(
                (x) => Number(x.user_id) === Number(p[0]) && x.creature_id === p[1] && x.variant === p[2]
            );
            return hit ? [{ id: hit.id, stars: hit.stars, copies: hit.copies }] : [];
        }
        if (s.startsWith('select id, user_id, creature_id, variant, stars, copies from arena_pets where user_id in (')) {
            const ids = new Set(p.map(Number));
            return db.pets.filter((x) => ids.has(Number(x.user_id))).map((x) => ({ ...x }));
        }
        if (s.startsWith('insert into arena_pets')) {
            const id = db.seq.pet++;
            const isDefault = s.includes('values (?, ?, ?, 1, 1,') || s.includes("values (?, ?, 'normal', 1, 1,");
            const row = {
                id,
                user_id: Number(p[0]),
                creature_id: p[1],
                variant: p[2] || 'normal',
                stars: isDefault ? 1 : Number(p[3] || 1),
                copies: isDefault ? 1 : Number(p[4] || 1)
            };
            db.pets.push(row);
            return { insertId: id, affectedRows: 1 };
        }
        if (s.startsWith('update arena_pets set copies = ?, updated_at = current_timestamp where id = ?')) {
            const hit = db.pets.find((x) => Number(x.id) === Number(p[1]));
            if (!hit) return { affectedRows: 0 };
            hit.copies = Number(p[0]);
            return { affectedRows: 1 };
        }
        if (s.startsWith('update arena_pets set stars = ?, copies = ?, updated_at = current_timestamp where id = ? and user_id = ?')) {
            const hit = db.pets.find((x) => Number(x.id) === Number(p[2]) && Number(x.user_id) === Number(p[3]));
            if (!hit) return { affectedRows: 0 };
            hit.stars = Number(p[0]);
            hit.copies = Number(p[1]);
            return { affectedRows: 1 };
        }
        if (s.startsWith('delete from arena_pets where user_id = ? and id in (')) {
            const ids = new Set(p.slice(1).map(Number));
            const before = db.pets.length;
            db.pets = db.pets.filter((x) => !(Number(x.user_id) === Number(p[0]) && ids.has(Number(x.id))));
            return { affectedRows: before - db.pets.length };
        }
        // rolls
        if (s.startsWith('insert into arena_rolls')) {
            const uid = Number(p[0]);
            const qid = Number(p[2]);
            if (db.rolls.some((r) => Number(r.user_id) === uid && Number(r.question_id) === qid)) {
                const err = new Error('duplicate key');
                err.code = 'ER_DUP_ENTRY';
                throw err;
            }
            const id = db.seq.roll++;
            db.rolls.push({
                id,
                user_id: uid,
                session_id: Number(p[1]),
                question_id: qid,
                creature_id: p[3],
                rarity: p[4],
                variant: p[5],
                base_odds: Number(p[6]),
                created_at: nowIso()
            });
            return { insertId: id, affectedRows: 1 };
        }
        if (s.startsWith('select id, creature_id, rarity, variant from arena_rolls where user_id = ? and question_id = ? limit 1')) {
            const hit = db.rolls.find((r) => Number(r.user_id) === Number(p[0]) && Number(r.question_id) === Number(p[1]));
            return hit ? [{ ...hit }] : [];
        }
        if (s.startsWith('select r.id, r.user_id, r.creature_id, r.rarity, r.variant, r.base_odds, r.created_at')) {
            const limit = Number(p[0]) || 24;
            return db.rolls
                .filter((r) => ['mythic', 'ancient', 'celestial', 'ultra', 'secret'].includes(r.rarity))
                .sort((a, b) => b.id - a.id)
                .slice(0, limit)
                .map((r) => ({ ...r, display_name: displayName(userRow(r.user_id)) }));
        }
        // coin events
        if (s.startsWith("select id, amount from arena_coin_events where user_id = ? and session_id = ? and question_id = ? and source = 'ranked_answer' limit 1")) {
            const hit = db.coinEvents.find(
                (e) =>
                    Number(e.user_id) === Number(p[0]) &&
                    Number(e.session_id) === Number(p[1]) &&
                    Number(e.question_id) === Number(p[2]) &&
                    e.source === 'ranked_answer'
            );
            return hit ? [{ id: hit.id, amount: hit.amount }] : [];
        }
        if (s.startsWith('insert into arena_coin_events')) {
            const id = db.seq.coin++;
            db.coinEvents.push({
                id,
                user_id: Number(p[0]),
                amount: Number(p[1]),
                source: 'ranked_answer',
                session_id: Number(p[2]),
                question_id: Number(p[3]),
                created_at: nowIso()
            });
            return { insertId: id, affectedRows: 1 };
        }
        if (s.startsWith('select coalesce(sum(amount), 0) as total from arena_coin_events where user_id = ? and created_at >= ?')) {
            const total = db.coinEvents
                .filter((e) => Number(e.user_id) === Number(p[0]) && String(e.created_at) >= String(p[1]))
                .reduce((sum, e) => sum + Number(e.amount), 0);
            return [{ total }];
        }
        if (s.startsWith('select p.user_id, p.coins, p.lifetime_coins, p.luck_streak, p.ranked_floor, coalesce(sum(e.amount), 0) as week_coins')) {
            const ws = String(p[0]);
            const sums = new Map();
            for (const e of db.coinEvents) {
                if (String(e.created_at) < ws) continue;
                sums.set(Number(e.user_id), (sums.get(Number(e.user_id)) || 0) + Number(e.amount));
            }
            return [...sums.entries()]
                .map(([uid, total]) => {
                    const u = userRow(uid);
                    if (u && staff(u.role)) return null;
                    const prof = ensureProfile(uid);
                    return {
                        user_id: uid,
                        coins: prof.coins,
                        lifetime_coins: prof.lifetime_coins,
                        luck_streak: prof.luck_streak,
                        ranked_floor: prof.ranked_floor,
                        week_coins: total,
                        display_name: displayName(u)
                    };
                })
                .filter(Boolean)
                .sort((a, b) => b.week_coins - a.week_coins || b.lifetime_coins - a.lifetime_coins || a.user_id - b.user_id)
                .slice(0, 50);
        }
        if (s.startsWith('select p.user_id, p.coins, p.lifetime_coins, p.luck_streak, p.ranked_floor, (select count(distinct ap.creature_id)')) {
            const rows = [...db.profiles.values()]
                .map((prof) => {
                    const u = userRow(prof.user_id);
                    if (u && staff(u.role)) return null;
                    return {
                        user_id: prof.user_id,
                        coins: prof.coins,
                        lifetime_coins: prof.lifetime_coins,
                        luck_streak: prof.luck_streak,
                        ranked_floor: prof.ranked_floor,
                        pet_count: petCount(prof.user_id),
                        display_name: displayName(u)
                    };
                })
                .filter(Boolean);
            if (s.includes('order by pet_count desc')) {
                rows.sort((a, b) => b.pet_count - a.pet_count || b.lifetime_coins - a.lifetime_coins || a.user_id - b.user_id);
            } else {
                rows.sort((a, b) => b.lifetime_coins - a.lifetime_coins || a.user_id - b.user_id);
            }
            return rows.slice(0, 50);
        }
        if (s.startsWith('select count(*) as c from arena_profiles p left join users u')) {
            const viewer = Number(p[2]);
            const coins = Number(p[0]);
            const c = [...db.profiles.values()].filter((prof) => {
                const u = userRow(prof.user_id);
                if (u && staff(u.role)) return false;
                return prof.lifetime_coins > coins || (prof.lifetime_coins === coins && Number(prof.user_id) < viewer);
            }).length;
            return [{ c }];
        }
        if (s.startsWith('select count(*) as c from ( select e.user_id, coalesce(sum(e.amount), 0) as total')) {
            const ws = String(p[0]);
            const total = Number(p[1]);
            const viewer = Number(p[3]);
            let c = 0;
            for (const [uid, sum] of weekSums().entries()) {
                if (String(ws) > weekStart()) continue;
                const u = userRow(uid);
                if (u && staff(u.role)) continue;
                if (sum > total || (sum === total && uid < viewer)) c += 1;
            }
            return [{ c }];
        }
        if (s.startsWith('select count(*) as c from ( select p.user_id, p.lifetime_coins,')) {
            const owned = Number(p[0]);
            const lifetime = Number(p[2]);
            const viewer = Number(p[4]);
            let c = 0;
            for (const prof of db.profiles.values()) {
                const u = userRow(prof.user_id);
                if (u && staff(u.role)) continue;
                const count = petCount(prof.user_id);
                if (
                    count > owned ||
                    (count === owned &&
                        (prof.lifetime_coins > lifetime ||
                            (prof.lifetime_coins === lifetime && Number(prof.user_id) < viewer)))
                ) {
                    c += 1;
                }
            }
            return [{ c }];
        }
        // answer events
        if (s.startsWith('insert into arena_answer_events')) {
            const id = db.seq.answer++;
            db.answerEvents.push({
                id,
                user_id: Number(p[0]),
                session_id: p[1] == null ? null : Number(p[1]),
                question_id: p[2] == null ? null : Number(p[2]),
                level: p[3] == null ? null : Number(p[3]),
                correct: Number(p[4]),
                ms: Number(p[5]),
                hints: Number(p[6]),
                ranked: Number(p[7]),
                created_at: nowIso()
            });
            return { insertId: id, affectedRows: 1 };
        }
        if (s.startsWith('update arena_answer_events set ranked = ? where id = ?')) {
            const hit = db.answerEvents.find((e) => Number(e.id) === Number(p[1]));
            if (hit) hit.ranked = Number(p[0]);
            return { affectedRows: hit ? 1 : 0 };
        }
        if (s.startsWith('select id, level, correct, ms, hints, ranked, session_id from arena_answer_events where user_id = ? and id > ? order by id desc limit 80')) {
            return db.answerEvents
                .filter((e) => Number(e.user_id) === Number(p[0]) && Number(e.id) > Number(p[1]))
                .sort((a, b) => b.id - a.id)
                .slice(0, 80)
                .map((e) => ({ ...e }));
        }
        if (s.startsWith('select id, level, correct, ms, hints, ranked from arena_answer_events where user_id = ? and id > ? order by id desc limit 60')) {
            return db.answerEvents
                .filter((e) => Number(e.user_id) === Number(p[0]) && Number(e.id) > Number(p[1]))
                .sort((a, b) => b.id - a.id)
                .slice(0, 60)
                .map((e) => ({ ...e }));
        }
        if (s.startsWith('select id, ranked, level from arena_answer_events where user_id = ? and session_id = ? and question_id = ? order by id desc limit 1')) {
            const hit = db.answerEvents
                .filter(
                    (e) =>
                        Number(e.user_id) === Number(p[0]) &&
                        Number(e.session_id) === Number(p[1]) &&
                        Number(e.question_id) === Number(p[2])
                )
                .sort((a, b) => b.id - a.id)[0];
            return hit ? [{ id: hit.id, ranked: hit.ranked, level: hit.level }] : [];
        }
        // sessions / attempts / skills / courses / users
        if (s.startsWith('select id, user_id, course_id, status from sessions where id = ? and user_id = ? limit 1')) {
            const hit = db.sessions.find((x) => Number(x.id) === Number(p[0]) && Number(x.user_id) === Number(p[1]));
            return hit ? [{ ...hit }] : [];
        }
        if (s.startsWith('select id, correct, skill_id from practice_attempts where user_id = ? and session_id = ? and question_id = ? order by id desc limit 1')) {
            const hit = db.attempts
                .filter(
                    (a) =>
                        Number(a.user_id) === Number(p[0]) &&
                        Number(a.session_id) === Number(p[1]) &&
                        Number(a.question_id) === Number(p[2])
                )
                .sort((a, b) => b.id - a.id)[0];
            return hit ? [{ id: hit.id, correct: hit.correct, skill_id: hit.skill_id }] : [];
        }
        if (s.startsWith('select id, name, track, grade_band from skills where id = ? limit 1')) {
            const hit = db.skills.find((x) => Number(x.id) === Number(p[0]));
            return hit ? [{ ...hit }] : [];
        }
        if (s.startsWith('select id, title, grade_level, description from courses where id = ? limit 1')) {
            const hit = db.courses.find((x) => Number(x.id) === Number(p[0]));
            return hit ? [{ ...hit }] : [];
        }
        if (s.startsWith("select id, title, grade_level, description from courses where status = 'approved' and grade_level >= ?")) {
            return db.courses
                .filter((c) => c.status === 'approved' && Number(c.grade_level) >= Number(p[0]))
                .sort((a, b) => Number(a.grade_level) - Number(b.grade_level) || Number(a.id) - Number(b.id))
                .slice(0, 40)
                .map((c) => ({ ...c }));
        }
        if (s.startsWith('select id, display_name, name, email, role from users where id = ? limit 1')) {
            const hit = userRow(p[0]);
            return hit ? [{ ...hit }] : [];
        }
        return [];
    }

    return { db, query, now: () => new Date(db.clock) };
}

function addUser(db, id, name, role = 'user', extra = {}) {
    db.users.push({
        id,
        display_name: name,
        name,
        email: `${String(name).toLowerCase().replace(/\s+/g, '.')}@example.com`,
        role,
        ...extra
    });
}

function addPet(db, userId, creatureId, { variant = 'normal', stars = 1, copies = 1 } = {}) {
    const id = db.seq.pet++;
    db.pets.push({ id, user_id: userId, creature_id: creatureId, variant, stars, copies });
    return id;
}

function addAttempt(db, userId, sessionId, questionId, skillId, correct) {
    const id = db.seq.attempt++;
    db.attempts.push({ id, user_id: userId, session_id: sessionId, question_id: questionId, skill_id: skillId, correct: correct ? 1 : 0 });
    return id;
}

(async () => {
    // ---------------------------------------------------- recordAnswer + coins
    {
        const { db, query, now } = makeDb();
        addUser(db, 3, 'Ada Learner');
        db.skills.push({ id: 7, name: 'Algebra', track: 'algebra1', grade_band: 9 });
        db.sessions.push({ id: 700, user_id: 3, course_id: null, status: 'active' });
        db.profiles.set(3, {
            user_id: 3,
            coins: 0,
            lifetime_coins: 0,
            luck_streak: 0,
            ranked_floor: 9,
            outgrown: 0,
            outgrown_from: null,
            floor_since_id: null,
            floor_updated_at: new Date(db.clock - 2 * 60 * 60 * 1000).toISOString(),
            last_gate_at: null,
            last_gate_session_id: null,
            created_at: new Date(db.clock - 2 * 60 * 60 * 1000).toISOString()
        });
        const arena = createArena({ query, now });

        const first = await arena.recordAnswer(3, {
            sessionId: 700,
            questionId: 901,
            level: 9,
            correct: true,
            ms: 4000,
            hints: 0
        });
        eq('first ranked correct earns base 10 + streak 1 x 2 coins', first.coinsEarned, 12);
        eq('first correct sets the luck streak to 1', first.luckStreak, 1);
        eq('coins are tracked on the profile', first.totalCoins, 12);
        eq('lifetime coins match', first.lifetimeCoins, 12);
        close('luck multiplier at streak 1 interpolates between 1 and 2.5', first.luckMultiplier, 2.5 ** 0.2, 1e-4);
        ok('first correct is ranked at the starting floor', first.ranked === true && first.practiceOnly === false && first.levelFit === 'at', JSON.stringify(first));
        ok('odds are returned with the answer', first.odds && first.odds.tiers.length === 10);
        eq('answer event is recorded', db.answerEvents.length, 1);
        eq('answer event is marked ranked', db.answerEvents[0].ranked, 1);
        eq('coin ledger has one event', db.coinEvents.length, 1);
        eq('coin ledger source is ranked_answer', db.coinEvents[0].source, 'ranked_answer');
        eq('coin ledger amount is 12', db.coinEvents[0].amount, 12);

        const duplicate = await arena.recordAnswer(3, {
            sessionId: 700,
            questionId: 901,
            level: 9,
            correct: true,
            ms: 3000,
            hints: 0
        });
        ok('a repeated correct for the same question is not paid twice', duplicate.coinsEarned === 0 && duplicate.alreadyAwarded === true, JSON.stringify(duplicate));
        eq('coins stay at 12 after the duplicate', duplicate.totalCoins, 12);
        eq('coin ledger still has one event', db.coinEvents.length, 1);

        const wrong = await arena.recordAnswer(3, { sessionId: 700, questionId: 902, level: 9, correct: false, ms: 5000, hints: 1 });
        eq('a wrong answer resets the luck streak to 0', wrong.luckStreak, 0);
        eq('a wrong answer earns no coins', wrong.coinsEarned, 0);
        eq('a wrong answer still records an event', db.answerEvents.length, 3);

        // Squad income: top 5 owned pets by effective income.
        addPet(db, 3, 'c01', { stars: 1, copies: 1 }); // 1
        addPet(db, 3, 'c02', { stars: 2, copies: 1 }); // 1 * 1.8 = 2
        addPet(db, 3, 'c21', { stars: 5, copies: 1 }); // rare 4 * 10.4976 = 42
        addPet(db, 3, 'c01', { variant: 'prismatic', stars: 3, copies: 1 }); // 1 * 3.24 * 2 = 6.48 -> 6
        addPet(db, 3, 'c11', { stars: 4, copies: 1 }); // uncommon 2 * 5.832 = 11.664 -> 12
        addPet(db, 3, 'c03', { stars: 1, copies: 1 }); // 1 (dropped: only top 5)
        const squadSum = 42 + 12 + 6 + 2 + 1;
        const withSquad = await arena.recordAnswer(3, { sessionId: 700, questionId: 903, level: 9, correct: true, ms: 4000, hints: 0 });
        eq('squad income from the top 5 pets is added to coins', withSquad.coinsEarned, 10 + 2 + squadSum);
        eq('total coins add up', withSquad.totalCoins, 12 + 10 + 2 + squadSum);
        const raise = await arena.recordAnswer(3, { sessionId: 700, questionId: 905, level: 9, correct: true, ms: 4000, hints: 0 });
        eq('the 4th correct at grade 9 no longer raises the floor', raise.rankedFloor, 9);
        ok('a short burst does not bump the floor', raise.floorAfter === 9 && raise.gateTriggered === false, JSON.stringify({ floor: raise.floorAfter, reason: raise.floorReason }));
        eq('raise earns base + streak 2 bonus + squad', raise.coinsEarned, 10 + 4 + squadSum);
        const me = await arena.me(3);
        eq('me returns the top 5 squad', me.squad.pets.length, 5);
        eq('me sums the squad income', me.squad.income, squadSum);
        eq('me counts owned distinct creatures for the index', me.index.owned, 5);
        eq('me exposes all 64 catalog creatures', me.catalog.length, 64);
        eq('me exposes ten rarities', me.rarities.length, 10);
        eq('me reports the detected level', me.detectedLevel, 9);
        ok('me reports live odds', me.odds && me.odds.luckStreak === 2 && me.odds.tiers.length === 10);

        // Below-floor is practice only.
        db.skills.push({ id: 6, name: 'Grade 5 fractions', track: 'math.g5', grade_band: 5 });
        const below = await arena.recordAnswer(3, { sessionId: 700, questionId: 904, level: 5, correct: true, ms: 3000, hints: 0 });
        ok('below-floor correct is practice only', below.practiceOnly === true && below.ranked === false && below.reason === 'below_level', JSON.stringify(below));
        eq('below-floor correct earns no coins', below.coinsEarned, 0);
        eq('below-floor answer event is marked unranked', db.answerEvents[db.answerEvents.length - 1].ranked, 0);
        const summary = await arena.summaryFor(3, { skillId: 6 });
        ok('summaryFor reports the current item below floor', summary.practiceOnly === true && summary.reason === 'below_level' && summary.levelFit === 'below', JSON.stringify(summary));
    }

    // ------------------------------------------------- outgrown gate via answers
    {
        const { db, query, now } = makeDb();
        addUser(db, 4, 'Grinder');
        db.skills.push({ id: 8, name: 'Grade 8 math', track: 'math.g8', grade_band: 8 });
        db.sessions.push({ id: 701, user_id: 4, course_id: null, status: 'active' });
        db.profiles.set(4, {
            user_id: 4,
            coins: 0,
            lifetime_coins: 0,
            luck_streak: 0,
            ranked_floor: 8,
            outgrown: 0,
            outgrown_from: null,
            floor_since_id: null,
            floor_updated_at: new Date(db.clock - 2 * 60 * 60 * 1000).toISOString(),
            last_gate_at: null,
            last_gate_session_id: null,
            created_at: new Date(db.clock - 2 * 60 * 60 * 1000).toISOString()
        });
        const arena = createArena({ query, now });
        let last = null;
        for (let i = 0; i < 15; i += 1) {
            last = await arena.recordAnswer(4, {
                sessionId: 701,
                questionId: 1000 + i,
                level: 8,
                correct: true,
                ms: 1800,
                hints: 0
            });
            if (i < 14) eq(`answer ${i + 1} at the floor is still ranked`, last.ranked, true);
        }
        ok('the 15th fast correct at the floor raises it and opens the gate', last.rankedFloor === 9 && last.outgrown === true, JSON.stringify({ floor: last.rankedFloor, outgrown: last.outgrown }));
        ok('the triggering answer is practice only', last.practiceOnly === true && last.reason === 'outgrown', JSON.stringify(last));
        eq('the triggering answer earns no coins', last.coinsEarned, 0);
        ok(
            'nextMove names the levels and gives a Move up link',
            last.nextMove &&
                last.nextMove.outgrown === true &&
                last.nextMove.fromLevel === 8 &&
                last.nextMove.toLevel === 9 &&
                /Grade 8/.test(last.nextMove.message) &&
                /Grade 9/.test(last.nextMove.message) &&
                last.nextMove.cta &&
                last.nextMove.cta.href &&
                last.nextMove.cta.href.startsWith('session.html?'),
            JSON.stringify(last.nextMove)
        );
        const gatedSummary = await arena.summaryFor(4, { skillId: 8 });
        ok('summary carries the active gate while the current item is below floor', gatedSummary.practiceOnly === true && gatedSummary.activeGate && gatedSummary.activeGate.outgrown === true, JSON.stringify(gatedSummary));

        const cleared = await arena.recordAnswer(4, { sessionId: 701, questionId: 1100, level: 9, correct: true, ms: 4000, hints: 0 });
        ok('answering correctly at the new floor clears the gate', cleared.outgrown === false && cleared.ranked === true && cleared.nextMove.outgrown === false, JSON.stringify(cleared));
        ok('cleared answer earns coins again', cleared.coinsEarned >= 12, String(cleared.coinsEarned));
        const afterClear = await arena.recordAnswer(4, { sessionId: 701, questionId: 1101, level: 9, correct: true, ms: 4000, hints: 0 });
        ok(
            'the old level-8 grind does not immediately re-open the gate',
            afterClear.rankedFloor === 9 && afterClear.outgrown === false && afterClear.ranked === true,
            JSON.stringify({ floor: afterClear.rankedFloor, outgrown: afterClear.outgrown, ranked: afterClear.ranked })
        );
        let regrind = afterClear;
        for (let i = 0; i < 15; i += 1) {
            regrind = await arena.recordAnswer(4, {
                sessionId: 702,
                questionId: 1200 + i,
                level: 8,
                correct: true,
                ms: 1800,
                hints: 0
            });
        }
        ok(
            'grinding level 8 again inside the cooldown does not re-open the gate or raise the floor',
            regrind.rankedFloor === 9 && regrind.outgrown === false,
            JSON.stringify({ floor: regrind.rankedFloor, outgrown: regrind.outgrown })
        );
    }

    // ---------------------------------------------- slow leveling integration
    {
        // 40 fast level-1 corrects in four minutes: floor stays 1, no cascade.
        const { db, query, now } = makeDb();
        addUser(db, 6, 'Speedy');
        db.sessions.push({ id: 710, user_id: 6, course_id: null, status: 'active' });
        const arena = createArena({ query, now });
        let last = null;
        for (let i = 0; i < 40; i += 1) {
            db.clock += 6000; // 40 * 6s = 4 minutes
            last = await arena.recordAnswer(6, {
                sessionId: 710,
                questionId: 2000 + i,
                level: 1,
                correct: true,
                ms: 1500,
                hints: 0
            });
        }
        ok(
            '40 fast level-1 corrects within 4 minutes keep the floor at 1 (never 2/3/4, no cascade)',
            last.rankedFloor === 1 && last.floorAfter === 1 && last.outgrown === false && last.gateTriggered === false,
            JSON.stringify({ floor: last.rankedFloor, outgrown: last.outgrown, reason: last.floorReason })
        );
        const summary = await arena.summaryFor(6, { skillId: null });
        ok('HUD detected level reflects the slower floor', summary.detectedLevel === 1 && summary.activeGate === null, JSON.stringify({ detected: summary.detectedLevel }));

        // Across sessions and days, sustained accurate work at level 2 raises the
        // floor one level at a time.
        db.clock += 11 * 60 * 1000;
        let raised = null;
        for (let i = 0; i < 6; i += 1) {
            db.clock += 1000;
            raised = await arena.recordAnswer(6, { sessionId: 711, questionId: 3000 + i, level: 2, correct: true, ms: 7000, hints: 0 });
        }
        ok('six level-2 corrects in one session are not enough for the floor', raised.rankedFloor === 1, JSON.stringify({ floor: raised.rankedFloor }));
        db.clock += 60 * 60 * 1000;
        for (let i = 0; i < 6; i += 1) {
            db.clock += 1000;
            raised = await arena.recordAnswer(6, { sessionId: 712, questionId: 3100 + i, level: 2, correct: true, ms: 7000, hints: 0 });
        }
        ok(
            'twelve level-2 corrects across two sessions raise the floor one level, to 2',
            raised.rankedFloor === 2 && raised.floorAfter === 2 && raised.floorReason === 'mastery',
            JSON.stringify({ floor: raised.rankedFloor, reason: raised.floorReason })
        );
        // A further burst right after the bump cannot jump again (10 minute cooldown).
        for (let i = 0; i < 12; i += 1) {
            db.clock += 1000;
            raised = await arena.recordAnswer(6, { sessionId: 713, questionId: 3200 + i, level: 3, correct: true, ms: 7000, hints: 0 });
        }
        ok('a second floor bump waits for the 10 minute cooldown', raised.rankedFloor === 2, JSON.stringify({ floor: raised.rankedFloor }));
    }

    // --------------------------------------- gate clearing, ack-move, activeGate
    {
        const { db, query, now } = makeDb();
        addUser(db, 7, 'Gatekeeper');
        db.skills.push(
            { id: 8, name: 'Grade 8 math', track: 'math.g8', grade_band: 8 },
            { id: 9, name: 'Grade 9 math', track: 'algebra1', grade_band: 9 }
        );
        db.profiles.set(7, {
            user_id: 7,
            coins: 0,
            lifetime_coins: 0,
            luck_streak: 0,
            ranked_floor: 9,
            outgrown: 1,
            outgrown_from: 8,
            floor_since_id: null,
            floor_updated_at: new Date(db.clock - 60 * 60 * 1000).toISOString(),
            last_gate_at: new Date(db.clock - 60 * 60 * 1000).toISOString(),
            last_gate_session_id: 703,
            created_at: new Date(db.clock - 60 * 60 * 1000).toISOString()
        });
        const arena = createArena({ query, now });
        const belowSummary = await arena.summaryFor(7, { skillId: 8 });
        ok(
            'summaryFor shows activeGate only when the current skill is below the floor',
            belowSummary.activeGate && belowSummary.activeGate.outgrown === true && belowSummary.outgrown === true && belowSummary.practiceOnly === true,
            JSON.stringify({ activeGate: belowSummary.activeGate, outgrown: belowSummary.outgrown, level: belowSummary.questionLevel })
        );
        const atLevelSummary = await arena.summaryFor(7, { skillId: 9 });
        ok(
            'loading content at or above the floor clears outgrown and shows no gate',
            atLevelSummary.outgrown === false && atLevelSummary.activeGate === null && atLevelSummary.nextMove.outgrown === false && db.profiles.get(7).outgrown === 0,
            JSON.stringify({ outgrown: atLevelSummary.outgrown, gate: atLevelSummary.activeGate, profile: db.profiles.get(7).outgrown })
        );

        // Re-open the gate, then dismiss it with ackMove.
        db.profiles.get(7).outgrown = 1;
        db.profiles.get(7).outgrown_from = 8;
        const acked = await arena.ackMove(7);
        ok('ack-move clears the outgrown gate', acked.outgrown === false && db.profiles.get(7).outgrown === 0, JSON.stringify(acked));
        const afterAck = await arena.summaryFor(7, { skillId: 8 });
        ok('after ack-move a below-floor skill is practice only with no gate', afterAck.practiceOnly === true && afterAck.activeGate === null && afterAck.reason === 'below_level', JSON.stringify({ gate: afterAck.activeGate, reason: afterAck.reason }));

        // clearOutgrownForLevel clears on load at level, keeps it below.
        db.profiles.get(7).outgrown = 1;
        db.profiles.get(7).outgrown_from = 8;
        const kept = await arena.clearOutgrownForLevel(7, 8);
        ok('loading below-floor content keeps the gate open', kept.outgrown === true, JSON.stringify(kept));
        const clearedLoad = await arena.clearOutgrownForLevel(7, 9);
        ok('loading at-level content clears the gate immediately', clearedLoad.outgrown === false && db.profiles.get(7).outgrown === 0, JSON.stringify(clearedLoad));
    }

    {
        // A gate clear on load must only touch the gate columns: another request
        // can record an answer (coins/luck/floor) between the profile read and write.
        const { db, query: baseQuery, now } = makeDb();
        addUser(db, 8, 'Racer');
        db.skills.push({ id: 9, name: 'Grade 9 math', track: 'algebra1', grade_band: 9 });
        db.profiles.set(8, {
            user_id: 8,
            coins: 40,
            lifetime_coins: 40,
            luck_streak: 3,
            ranked_floor: 9,
            outgrown: 1,
            outgrown_from: 8,
            floor_since_id: null,
            floor_updated_at: new Date(db.clock - 60 * 60 * 1000).toISOString(),
            last_gate_at: new Date(db.clock - 60 * 60 * 1000).toISOString(),
            last_gate_session_id: 704,
            created_at: new Date(db.clock - 60 * 60 * 1000).toISOString()
        });
        let raced = false;
        const query = async (sql, params = []) => {
            const res = await baseQuery(sql, params);
            if (!raced && String(sql).toLowerCase().includes('from arena_profiles where user_id = ?')) {
                raced = true;
                const row = db.profiles.get(8);
                row.coins = 250;
                row.lifetime_coins = 400;
                row.luck_streak = 7;
            }
            return res;
        };
        const arena = createArena({ query, now });
        const summary = await arena.summaryFor(8, { skillId: 9 });
        const row = db.profiles.get(8);
        ok(
            'clearing the gate on load preserves concurrent Arena progress',
            summary.outgrown === false &&
                row.outgrown === 0 &&
                row.coins === 250 &&
                row.lifetime_coins === 400 &&
                row.luck_streak === 7,
            JSON.stringify({ outgrown: summary.outgrown, row })
        );
    }

    // -------------------------------------------------- nextMove higher course
    {
        const { db, query, now } = makeDb();
        addUser(db, 5, 'Mover');
        db.courses.push(
            { id: 10, title: 'Algebra 1 Foundations', grade_level: 9, description: 'Algebra basics', status: 'approved' },
            { id: 11, title: 'Algebra 2 Honors', grade_level: 10, description: 'Algebra 2', status: 'approved' },
            { id: 12, title: 'AP Biology', grade_level: 11, description: 'Biology', status: 'approved' }
        );
        db.profiles.set(5, {
            user_id: 5,
            coins: 0,
            lifetime_coins: 0,
            luck_streak: 0,
            ranked_floor: 10,
            outgrown: 1,
            outgrown_from: 9,
            floor_updated_at: null
        });
        const arena = createArena({ query, now });
        const move = await arena.nextMoveFor({ userId: 5, profile: await arena.ensureProfile(5), courseId: 10, track: 'course' });
        ok(
            'Move up picks the next higher-grade course in the same subject',
            move.outgrown && move.cta.href === 'session.html?course=11&minutes=15' && /Algebra 2 Honors/.test(move.cta.label),
            JSON.stringify(move)
        );
        const trackMove = await arena.nextMoveFor({ userId: 5, profile: await arena.ensureProfile(5), courseId: null, track: 'algebra1' });
        ok(
            'without a course, Move up picks a higher-level track session',
            trackMove.cta.href.startsWith('session.html?track=') && trackMove.toLevel === 10,
            JSON.stringify(trackMove)
        );
    }

    // ---------------------------------------------------------------- rolls
    {
        const { db, query, now } = makeDb();
        addUser(db, 3, 'Ada');
        db.skills.push({ id: 7, name: 'Algebra', track: 'algebra1', grade_band: 9 });
        db.sessions.push({ id: 700, user_id: 3, course_id: null, status: 'active' });
        addAttempt(db, 3, 700, 901, 7, true);
        addAttempt(db, 3, 700, 902, 7, false);
        addAttempt(db, 3, 700, 903, 7, true);
        db.answerEvents.push({ id: 1, user_id: 3, session_id: 700, question_id: 901, level: 9, correct: 1, ms: 3000, hints: 0, ranked: 1 });
        db.answerEvents.push({ id: 2, user_id: 3, session_id: 700, question_id: 902, level: 9, correct: 0, ms: 3000, hints: 0, ranked: 1 });
        db.answerEvents.push({ id: 3, user_id: 3, session_id: 700, question_id: 903, level: 9, correct: 1, ms: 3000, hints: 0, ranked: 0 });
        db.profiles.set(3, {
            user_id: 3,
            coins: 44,
            lifetime_coins: 100,
            luck_streak: 12,
            ranked_floor: 9,
            outgrown: 0,
            outgrown_from: null,
            floor_updated_at: null
        });
        const rng = seqRng([0, 0, 0.5]);
        const arena = createArena({ query, now, rng });

        const notAnswered = await arena.roll(3, { sessionId: 700, questionId: 999 });
        ok('rolling for an unanswered question is rejected', notAnswered.error === 409 && notAnswered.code === 'NOT_ANSWERED', JSON.stringify(notAnswered));
        const wrong = await arena.roll(3, { sessionId: 700, questionId: 902 });
        ok('rolling for a wrong answer is rejected', wrong.error === 409 && wrong.code === 'NOT_CORRECT', JSON.stringify(wrong));
        const unranked = await arena.roll(3, { sessionId: 700, questionId: 903 });
        ok('rolling for a non-ranked answer is rejected', unranked.error === 409 && ['BELOW_FLOOR', 'OUTGROWN'].includes(unranked.code), JSON.stringify(unranked));
        const otherSession = await arena.roll(3, { sessionId: 999, questionId: 901 });
        ok('rolling in a session the learner does not own is rejected', otherSession.error === 404, JSON.stringify(otherSession));

        const firstRoll = await arena.roll(3, { sessionId: 700, questionId: 901 });
        ok(
            'a ranked correct answer unlocks a roll at the streak floor (Uncommon+ at 12)',
            firstRoll && firstRoll.ok === true && firstRoll.pet && firstRoll.rarity === 'uncommon' && firstRoll.baseOdds === 4 && firstRoll.pet.creatureId === 'c11',
            JSON.stringify(firstRoll && firstRoll.error ? firstRoll : { rarity: firstRoll.rarity, variant: firstRoll.variant, id: firstRoll.pet && firstRoll.pet.creatureId })
        );
        eq('roll returns the streak', firstRoll.luckStreak, 12);
        ok('roll returns the luck multiplier', firstRoll.luckMultiplier === catalog.luckMultiplier(12));
        eq('roll returns total coins', firstRoll.totalCoins, 44);
        ok('roll returns live odds', firstRoll.odds && firstRoll.odds.luckStreak === 12 && firstRoll.odds.tiers.length === 10);
        ok('first copy of a creature is new', firstRoll.isNew === true && firstRoll.copies === 1 && firstRoll.stars === 1 && firstRoll.mergeReady === false);
        eq('roll persists the pet', db.pets.length, 1);
        eq('roll persists the roll row with base odds', db.rolls.length, 1);
        eq('roll row records base odds', db.rolls[0].base_odds, 4);

        const again = await arena.roll(3, { sessionId: 700, questionId: 901 });
        ok('a second roll for the same question is rejected', again.error === 409 && again.code === 'ALREADY_ROLLED', JSON.stringify(again));
        eq('the rejected roll does not add a pet copy', db.pets[0].copies, 1);
        eq('the rejected roll does not add a roll row', db.rolls.length, 1);

        // Second and third copies (new question, deterministic same creature).
        addAttempt(db, 3, 700, 904, 7, true);
        db.answerEvents.push({ id: 4, user_id: 3, session_id: 700, question_id: 904, level: 9, correct: 1, ms: 3000, hints: 0, ranked: 1 });
        const second = await arena.roll(3, { sessionId: 700, questionId: 904 });
        ok('a duplicate roll adds a copy instead of a new pet', second.isNew === false && second.copies === 2 && second.mergeReady === false, JSON.stringify(second));
        addAttempt(db, 3, 700, 905, 7, true);
        db.answerEvents.push({ id: 5, user_id: 3, session_id: 700, question_id: 905, level: 9, correct: 1, ms: 3000, hints: 0, ranked: 1 });
        const third = await arena.roll(3, { sessionId: 700, questionId: 905 });
        ok('the third copy marks the pet merge-ready', third.isNew === false && third.copies === 3 && third.mergeReady === true, JSON.stringify(third));

        // Below floor and unknown level.
        addAttempt(db, 3, 700, 906, 7, true);
        db.answerEvents.push({ id: 6, user_id: 3, session_id: 700, question_id: 906, level: 5, correct: 1, ms: 3000, hints: 0, ranked: 0 });
        const belowRoll = await arena.roll(3, { sessionId: 700, questionId: 906 });
        ok('below-floor content cannot be rolled', belowRoll.error === 409 && belowRoll.code === 'BELOW_FLOOR', JSON.stringify(belowRoll));

        // Unknown-level question (no skill band, unknown track) is always ranked.
        db.skills.push({ id: 9, name: 'Mystery', track: 'mystery.track', grade_band: null });
        addAttempt(db, 3, 700, 907, 9, true);
        const unknownLevel = await arena.roll(3, { sessionId: 700, questionId: 907 });
        ok('unknown-level content is always rollable', unknownLevel.ok === true && unknownLevel.pet, JSON.stringify(unknownLevel));

        // Prismatic roll.
        const prismArena = createArena({ query, now, rng: seqRng([0, 0, 0.001]) });
        addAttempt(db, 3, 700, 908, 7, true);
        const prism = await prismArena.roll(3, { sessionId: 700, questionId: 908 });
        eq('a low variant draw returns a Prismatic pet', prism.variant, 'prismatic');
        eq('Prismatic doubles the pet income', prism.pet.income, 4);
    }

    // ------------------------------------------------------- merge and fuse
    {
        const { db, query, now } = makeDb();
        addUser(db, 6, 'Merger');
        const arena = createArena({ query, now, rng: seqRng([0]) });
        addPet(db, 6, 'c01', { variant: 'normal', stars: 1, copies: 3 });
        const merged = await arena.merge(6, { creatureId: 'c01', variant: 'normal' });
        ok('merge consumes 3 copies for one star', merged.ok && merged.merged.length === 1 && merged.merged[0].starsAfter === 2 && merged.merged[0].copiesAfter === 0, JSON.stringify(merged.merged));
        eq('merge keeps pet count conserved', db.pets.length, 1);
        eq('merge income rises by 1.8x', merged.merged[0].incomeAfter, 2);
        eq('stars and copies persist', db.pets[0].stars + '/' + db.pets[0].copies, '2/0');

        const noCopies = await arena.merge(6, { creatureId: 'c01', variant: 'normal' });
        ok('merge without 3 copies is rejected', noCopies.error === 409 && noCopies.code === 'NOT_ENOUGH_COPIES', JSON.stringify(noCopies));

        addPet(db, 6, 'c02', { stars: 5, copies: 9 });
        const maxed = await arena.merge(6, { creatureId: 'c02', variant: 'normal' });
        ok('merge past 5 stars is rejected', maxed.error === 409 && maxed.code === 'MAX_STARS', JSON.stringify(maxed));

        // Merge all conserves copies/stars per pet.
        db.pets = [];
        addPet(db, 6, 'c03', { stars: 1, copies: 7 });
        addPet(db, 6, 'c04', { stars: 2, copies: 2 });
        addPet(db, 6, 'c05', { stars: 4, copies: 6 });
        const before = db.pets.map((x) => ({ id: x.id, stars: x.stars, copies: x.copies }));
        const all = await arena.merge(6, { mode: 'all' });
        ok('merge all merges every ready pet', all.ok && all.merged.length === 2, JSON.stringify(all.merged.map((m) => m.creatureId)));
        for (const m of all.merged) {
            eq(`merge-all conserves copies for ${m.creatureId}`, m.copiesBefore, m.copiesAfter + 3 * m.steps);
            eq(`merge-all conserves stars for ${m.creatureId}`, m.starsBefore + m.steps, m.starsAfter);
            ok(`merge-all respects the 5-star cap for ${m.creatureId}`, m.starsAfter <= 5);
        }
        const c03 = db.pets.find((x) => x.creature_id === 'c03');
        const c05 = db.pets.find((x) => x.creature_id === 'c05');
        eq('c03 goes 1★/7 copies -> 3★/1 copy', `${c03.stars}/${c03.copies}`, '3/1');
        eq('c05 goes 4★/6 copies -> 5★/3 copies', `${c05.stars}/${c05.copies}`, '5/3');
        eq('c04 with 2 copies is untouched', `${db.pets.find((x) => x.creature_id === 'c04').stars}/${db.pets.find((x) => x.creature_id === 'c04').copies}`, '2/2');
        ok('merge all only touched the ready pets', before.length === db.pets.length);

        // Fuse: 3 max-star pets of same rarity -> 1 random next-rarity pet.
        db.pets = [];
        addPet(db, 6, 'c21', { stars: 5, copies: 1 });
        addPet(db, 6, 'c22', { stars: 5, copies: 1 });
        addPet(db, 6, 'c23', { variant: 'prismatic', stars: 5, copies: 1 });
        addPet(db, 6, 'c24', { stars: 4, copies: 9 });
        addPet(db, 6, 'c31', { stars: 5, copies: 1 });
        const fused = await arena.fuse(6, { rarity: 'rare' });
        ok('fuse consumes three 5-star pets and grants one next-rarity pet', fused.ok === true && fused.consumed.length === 3 && fused.pet.rarity === 'epic' && fused.rarity === 'epic', JSON.stringify(fused.error || fused.pet));
        eq('fuse consumes prismatic last (normals first)', fused.consumed[2].variant, 'prismatic');
        eq('fuse conserves pet rows: 5 - 3 + 1 = 3', db.pets.length, 3);
        ok('the 4-star rare and existing epic survive', db.pets.some((x) => x.creature_id === 'c24' && x.stars === 4) && db.pets.some((x) => x.creature_id === 'c31' && x.stars === 5));
        ok('the fused epic is a fresh 1-star pet', fused.pet.stars === 1 && fused.pet.copies === 1 && fused.pet.rarity === 'epic');

        const notEnough = await arena.fuse(6, { rarity: 'rare' });
        ok('fuse without three 5-star pets is rejected', notEnough.error === 409 && notEnough.code === 'NOT_ENOUGH_FUSION', JSON.stringify(notEnough));
        const maxRarity = await arena.fuse(6, { rarity: 'secret' });
        ok('fusing Secret is rejected', maxRarity.error === 409 && maxRarity.code === 'MAX_RARITY', JSON.stringify(maxRarity));

        // Fusing into an owned creature stacks copies instead of duplicating rows.
        db.pets = [];
        addPet(db, 6, 'c21', { stars: 5, copies: 1 });
        addPet(db, 6, 'c22', { stars: 5, copies: 1 });
        addPet(db, 6, 'c23', { stars: 5, copies: 1 });
        addPet(db, 6, 'c30', { stars: 1, copies: 1 }); // first epic, deterministic rng picks c30
        const stack = await arena.fuse(6, { rarity: 'rare' });
        ok('fusing an owned pet adds a copy', stack.ok && stack.isNew === false && stack.pet.creatureId === 'c30' && stack.pet.copies === 2, JSON.stringify(stack.pet));
        eq('stacking keeps one row for the owned epic', db.pets.filter((x) => x.creature_id === 'c30').length, 1);
    }

    // ------------------------------------------------------------ leaderboard
    {
        const { db, query, now } = makeDb();
        addUser(db, 1, 'Admin', 'admin');
        addUser(db, 2, 'Super Admin', 'superadmin');
        addUser(db, 10, 'Alice Smith');
        addUser(db, 11, 'Bob Jones');
        addUser(db, 12, 'Cara Lee');
        addUser(db, 13, 'Dana Kim');
        const seedProfile = (uid, lifetime, coins, streak, floor) =>
            db.profiles.set(uid, {
                user_id: uid,
                coins,
                lifetime_coins: lifetime,
                luck_streak: streak,
                ranked_floor: floor,
                outgrown: 0,
                outgrown_from: null,
                floor_updated_at: null
            });
        seedProfile(1, 999999, 999999, 40, 13);
        seedProfile(2, 888888, 888888, 40, 13);
        seedProfile(10, 500, 100, 4, 8);
        seedProfile(11, 1200, 200, 15, 10);
        seedProfile(12, 300, 50, 2, 5);
        seedProfile(13, 800, 150, 9, 9);
        addPet(db, 10, 'c21', { stars: 2, copies: 1 }); // 4*1.8=7.2->7
        addPet(db, 10, 'c01', { stars: 1, copies: 1 });
        addPet(db, 10, 'c02', { stars: 1, copies: 1 });
        addPet(db, 11, 'c30', { stars: 1, copies: 1 }); // epic 8
        addPet(db, 12, 'c01', { stars: 1, copies: 1 });
        addPet(db, 12, 'c02', { stars: 1, copies: 1 });
        addPet(db, 12, 'c03', { stars: 1, copies: 1 });
        addPet(db, 12, 'c04', { stars: 1, copies: 1 });
        addPet(db, 12, 'c05', { stars: 1, copies: 1 });
        addPet(db, 13, 'c21', { stars: 3, copies: 1 }); // rare 4*3.24=12.96->13
        addPet(db, 13, 'c11', { stars: 1, copies: 1 });
        const weekNow = new Date(db.clock).toISOString();
        const old = '2026-12-20T10:00:00.000Z';
        db.coinEvents.push(
            { id: 1, user_id: 10, amount: 400, source: 'ranked_answer', created_at: weekNow },
            { id: 2, user_id: 11, amount: 200, source: 'ranked_answer', created_at: weekNow },
            { id: 3, user_id: 12, amount: 10, source: 'ranked_answer', created_at: weekNow },
            { id: 4, user_id: 13, amount: 50, source: 'ranked_answer', created_at: weekNow },
            { id: 5, user_id: 10, amount: 999, source: 'ranked_answer', created_at: old },
            { id: 6, user_id: 1, amount: 5000, source: 'ranked_answer', created_at: weekNow }
        );
        const arena = createArena({ query, now });

        const all = await arena.leaderboard(13, { scope: 'all' });
        eq('all-time leaderboard excludes staff', all.rows.some((r) => r.userId === 1 || r.userId === 2), false);
        eq(
            'all-time leaderboard is ordered by lifetime coins',
            all.rows.map((r) => r.userId).join(','),
            '11,13,10,12'
        );
        eq('ranks are 1-based and contiguous', all.rows.map((r) => r.rank).join(','), '1,2,3,4');
        const bob = all.rows[0];
        ok(
            'leaderboard rows carry display name, level, top pet, streak and index',
            bob.displayName === 'Bob J.' &&
                bob.level === 10 &&
                bob.luckStreak === 15 &&
                bob.topPet &&
                bob.topPet.creatureId === 'c30' &&
                bob.index.owned === 1,
            JSON.stringify(bob)
        );
        const viewerAll = all.viewer;
        ok('viewer row is pinned with isViewer and rank 2', viewerAll && viewerAll.isViewer === true && viewerAll.rank === 2 && viewerAll.userId === 13, JSON.stringify(viewerAll));

        const week = await arena.leaderboard(13, { scope: 'week' });
        eq(
            'weekly leaderboard orders by this week coins and ignores older events',
            week.rows.map((r) => `${r.userId}:${r.coins}`).join(','),
            '10:400,11:200,13:50,12:10'
        );
        eq('weekly leaderboard reports the week start', week.weekStart, '2026-12-28T00:00:00.000Z');
        eq('weekly viewer row shows the week coins', week.viewer.weekCoins, 50);

        const collectors = await arena.leaderboard(13, { scope: 'collectors' });
        eq(
            'top collectors orders by distinct owned pets',
            collectors.rows.map((r) => `${r.userId}:${r.index.owned}`).join(','),
            '12:5,10:3,13:2,11:1'
        );

        // Viewer not in the top 50 gets a computed pinned rank.
        for (let i = 0; i < 55; i += 1) {
            const uid = 100 + i;
            addUser(db, uid, `Player ${i}`);
            seedProfile(uid, 10000 + i * 10, 0, 0, 1);
        }
        addUser(db, 14, 'Pinned Viewer');
        seedProfile(14, 450, 0, 1, 3);
        const pinned = await arena.leaderboard(14, { scope: 'all' });
        ok('a viewer outside the top 50 is not in the rows', pinned.rows.length === 50 && !pinned.rows.some((r) => r.userId === 14));
        ok('a viewer outside the top 50 still gets a pinned rank', pinned.viewer && pinned.viewer.userId === 14 && pinned.viewer.rank > 50 && pinned.viewer.isViewer, JSON.stringify(pinned.viewer && { rank: pinned.viewer.rank }));
        const adminView = await arena.leaderboard(1, { scope: 'all' });
        ok('staff do not get a leaderboard row pinned', adminView.viewer === null && !adminView.rows.some((r) => r.userId === 1));

        // Feed: Mythic+ only, Secret announced with base odds.
        db.rolls.push(
            { id: 1, user_id: 10, session_id: 1, question_id: 1, creature_id: 'c21', rarity: 'rare', variant: 'normal', base_odds: 8, created_at: weekNow },
            { id: 2, user_id: 11, session_id: 1, question_id: 2, creature_id: 'c45', rarity: 'mythic', variant: 'normal', base_odds: 200, created_at: weekNow },
            { id: 3, user_id: 12, session_id: 1, question_id: 3, creature_id: 'c63', rarity: 'secret', variant: 'prismatic', base_odds: 1000000, created_at: weekNow },
            { id: 4, user_id: 13, session_id: 1, question_id: 4, creature_id: 'c56', rarity: 'celestial', variant: 'normal', base_odds: 4000, created_at: weekNow }
        );
        const feed = await arena.feed();
        eq('feed lists only Mythic and above, newest first', feed.items.map((i) => i.rarity).join(','), 'celestial,secret,mythic');
        const secretItem = feed.items.find((i) => i.rarity === 'secret');
        ok(
            'a Secret pull is announced with player name and 1 in 1,000,000',
            secretItem.isSecret === true && /Cara L\./.test(secretItem.announcement) && /1 in 1,000,000/.test(secretItem.announcement),
            JSON.stringify(secretItem)
        );
        eq('feed carries the creature art config', Boolean(secretItem.art && secretItem.art.family), true);
    }

    if (failures.length) {
        console.error(`\n${failures.length} FAILED of ${pass + failures.length}:`);
        for (const f of failures) console.error(`  ✗ ${f}`);
        process.exit(1);
    }
    console.log(`\nAll ${pass} checks passed.`);
})().catch((e) => {
    console.error('\nTest harness crashed:', e);
    process.exit(1);
});
