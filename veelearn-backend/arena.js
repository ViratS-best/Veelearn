'use strict';

/**
 * Arena: luck rolls, pets, coins, auto-detected level gate, leaderboard, feed.
 *
 * Everything that touches rewards is server-authoritative: the client sends a
 * question id, the server checks the recorded attempt, the streak, the level
 * floor and the idempotency keys before minting coins or a pet.
 */

const catalog = require('./arena-catalog');
const gradeGate = require('./grade-gate');

const LUCK_CAP = catalog.LUCK_CAP;
const FLOOR_MAX = 13;
const FLOOR_MIN = 1;

// Tunable detection rules (pinned by test-arena.js).
const MASTERY_WINDOW = 80;
const MASTERY_MIN_CORRECT = 12;
const MASTERY_MIN_ACC = 0.8;
const MASTERY_SINGLE_SESSION_CORRECT = 20;
const MASTERY_COOLDOWN_MS = 10 * 60 * 1000;
const OUTGROWN_WINDOW = 80;
const OUTGROWN_MIN_CORRECT = 15;
const OUTGROWN_MIN_ACC = 0.9;
const OUTGROWN_MEDIAN_MS = 6000;
const OUTGROWN_COOLDOWN_MS = 10 * 60 * 1000;
const OUTGROWN_GATE_COOLDOWN_MS = 30 * 60 * 1000;

const COIN_BASE = 10;
const STREAK_BONUS_CAP = 30;
const STREAK_BONUS_PER = 2;
const SQUAD_SIZE = 5;

const TRACK_BANDS = {
    'math.elem': 5,
    'math.g6': 6,
    'math.g7': 7,
    'math.g8': 8,
    mathcounts: 7,
    amc8: 8,
    algebra1: 9,
    'stem.sci': 9,
    english: 9,
    'math.hs': 10,
    amc10: 10,
    aime: 10,
    algebra2: 10,
    geometry: 10,
    'sat.math': 11,
    'sat.rw': 11,
    act: 11,
    usamo: 11,
    precalc: 11,
    apcalc: 12,
    apstats: 12,
    apcmech: 12,
    amc12: 12,
    imo: 12,
    'ap.humanities': 12,
    'apcalc.ab': 12,
    'apcalc.bc': 12,
    'apphysics.c.mech': 12,
    'apphysics.c.em': 12,
    'college.eng': 13,
    coding: 13,
    'ap.math': 13,
    'ap.sci': 13,
    'science.all': 6
};

const TRACK_LABELS = {
    'math.elem': 'Elementary math',
    'math.g8': 'Grade 8 math',
    'math.hs': 'High school math',
    algebra1: 'Algebra 1',
    algebra2: 'Algebra 2',
    geometry: 'Geometry',
    precalc: 'Precalculus',
    'sat.math': 'SAT Math',
    'sat.rw': 'SAT Reading & Writing',
    act: 'ACT prep',
    apcalc: 'AP Calculus',
    apstats: 'AP Statistics',
    apcmech: 'AP Physics C: Mechanics',
    mathcounts: 'MathCounts',
    amc8: 'AMC 8',
    amc10: 'AMC 10',
    amc12: 'AMC 12',
    aime: 'AIME',
    usamo: 'USAMO',
    imo: 'IMO',
    coding: 'Coding',
    'ap.math': 'AP Math',
    'ap.sci': 'AP Science',
    'ap.humanities': 'AP Humanities',
    'stem.sci': 'STEM Science',
    'science.all': 'Science',
    english: 'English',
    'college.eng': 'College English'
};

const INDEX_MILESTONES = [
    { count: 5, label: 'First five' },
    { count: 10, label: 'Collector' },
    { count: 20, label: 'Curator' },
    { count: 32, label: 'Halfway there' },
    { count: 48, label: 'Almost complete' },
    { count: 64, label: 'Full index' }
];

function clamp(n, lo, hi) {
    const v = Number(n);
    if (!Number.isFinite(v)) return lo;
    return Math.min(hi, Math.max(lo, v));
}

function parseJson(value, fallback) {
    if (value == null) return fallback;
    if (typeof value === 'object') return value;
    try {
        const parsed = JSON.parse(String(value));
        return parsed == null ? fallback : parsed;
    } catch (_) {
        return fallback;
    }
}

function intOrNull(value) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : null;
}

/** A 1–13 grade band, or null when the content's level is unknown. */
function resolveLevel({ skillGradeBand, courseGradeLevel, track, courseTitle, courseDescription } = {}) {
    const skill = intOrNull(skillGradeBand);
    if (skill != null && skill >= 1 && skill <= 13) return skill;
    const course = intOrNull(courseGradeLevel);
    if (course != null && course >= 1 && course <= 13) return course;
    if (courseTitle || courseDescription) {
        const band = gradeGate.inferCourseBand({ title: courseTitle || '', description: courseDescription || '' });
        if (band) return clamp(Math.round((band.min + band.max) / 2), 1, 13);
    }
    const t = String(track || '').trim().toLowerCase();
    if (t) {
        if (TRACK_BANDS[t] != null) return TRACK_BANDS[t];
        const g = t.match(/^math\.g(\d{1,2})$/);
        if (g) return clamp(parseInt(g[1], 10), 1, 13);
        const grade = t.match(/^grade[._-]?(\d{1,2})$/);
        if (grade) return clamp(parseInt(grade[1], 10), 1, 13);
        if (/^algebra[._-]?1$/.test(t)) return 9;
        if (/^algebra[._-]?2$/.test(t)) return 10;
        if (/^ap[._-]?calc/.test(t)) return 12;
        if (/^sat[._-]?math$/.test(t)) return 11;
    }
    return null;
}

function trackBand(track) {
    const t = String(track || '').trim().toLowerCase();
    if (!t) return null;
    if (TRACK_BANDS[t] != null) return TRACK_BANDS[t];
    const g = t.match(/^math\.g(\d{1,2})$/);
    if (g) return clamp(parseInt(g[1], 10), 1, 13);
    return null;
}

function higherTrackFor(level, excludeTrack) {
    const want = clamp(Number(level) || 1, 1, 13);
    const excluded = String(excludeTrack || '').toLowerCase();
    const candidates = Object.entries(TRACK_BANDS)
        .filter(([track]) => track !== excluded && track !== 'science.all')
        .map(([track, band]) => ({ track, band }))
        .filter((c) => c.band >= want)
        .sort((a, b) => a.band - b.band || a.track.localeCompare(b.track));
    if (candidates.length) return candidates[0];
    return { track: want <= 11 ? 'sat.math' : 'apcalc', band: want <= 11 ? 11 : 12 };
}

function median(values) {
    if (!values.length) return Infinity;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function toMs(value) {
    if (value == null) return null;
    if (value instanceof Date) {
        const t = value.getTime();
        return Number.isFinite(t) ? t : null;
    }
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    const t = Date.parse(String(value));
    return Number.isFinite(t) ? t : null;
}

/**
 * Pure floor/gate detection. `events` is newest-first and must already include
 * the answer being recorded.
 *
 * Leveling is deliberately slow:
 * - Mastery raises the floor by +1 only from sustained accurate work at the
 *   level above the floor: >= 12 corrects with >= 80% accuracy across >= 2
 *   sessions, or >= 20 corrects in one session, and >= 10 minutes since the
 *   last floor change.
 * - Outgrown fires once when the learner grinds >= 15 fast corrects at or
 *   below the floor with >= 90% accuracy and a median under 6s, only after a
 *   10 minute floor/gate cooldown and at most once per 30 minutes or session.
 * - The gate clears as soon as content at or above the floor is loaded or
 *   answered; while the gate is open no further floor bump happens.
 */
function detectLevel({
    events = [],
    floor = 1,
    wasOutgrown = false,
    outgrownFrom = null,
    lastCorrect = false,
    lastLevel = null,
    sessionId = null,
    lastGateSessionId = null,
    floorUpdatedAt = null,
    lastGateAt = null,
    nowMs = Date.now()
} = {}) {
    const startFloor = clamp(Math.floor(Number(floor) || FLOOR_MIN), FLOOR_MIN, FLOOR_MAX);
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const floorAt = toMs(floorUpdatedAt);
    const gateAt = toMs(lastGateAt);
    const known = (events || [])
        .map((e) => ({
            id: Number(e.id) || 0,
            level: e.level == null ? null : intOrNull(e.level),
            correct: Number(e.correct) ? 1 : 0,
            ms: Math.max(0, Number(e.ms) || 0),
            hints: Math.max(0, Number(e.hints) || 0),
            ranked: Number(e.ranked) ? 1 : 0,
            sessionId: e.session_id == null ? (e.sessionId == null ? null : intOrNull(e.sessionId)) : intOrNull(e.session_id)
        }))
        .filter((e) => e.level != null && e.level >= 1 && e.level <= FLOOR_MAX);

    let nextFloor = startFloor;
    let triggered = false;
    let gateTriggered = false;
    let floorReason = null;
    let nextOutgrownFrom = wasOutgrown ? intOrNull(outgrownFrom) : null;

    const floorCooling = floorAt != null && now - floorAt < MASTERY_COOLDOWN_MS;
    const gateCooling = gateAt != null && now - gateAt < OUTGROWN_COOLDOWN_MS;
    const gateWindowCooling = gateAt != null && now - gateAt < OUTGROWN_GATE_COOLDOWN_MS;
    const sameGateSession =
        sessionId != null && lastGateSessionId != null && Number(sessionId) === Number(lastGateSessionId);

    // Outgrown rule: fast accurate grinding at or below the current floor.
    // The answer being recorded must itself be at or below the floor: moving up
    // to harder content is not grinding easy cards.
    const currentLevel = intOrNull(lastLevel) != null ? intOrNull(lastLevel) : known[0] ? known[0].level : null;
    const recent = known.slice(0, OUTGROWN_WINDOW);
    const atOrBelow = recent.filter((e) => e.level <= startFloor);
    const correctAtOrBelow = atOrBelow.filter((e) => e.correct).length;
    const accAtOrBelow = atOrBelow.length ? correctAtOrBelow / atOrBelow.length : 0;
    const fastCorrects = atOrBelow.filter((e) => e.correct && e.ms > 0 && e.ms < OUTGROWN_MEDIAN_MS).length;
    const times = atOrBelow.filter((e) => e.ms > 0).map((e) => e.ms);
    const medianMs = median(times);
    const grind =
        fastCorrects >= OUTGROWN_MIN_CORRECT &&
        accAtOrBelow >= OUTGROWN_MIN_ACC &&
        medianMs < OUTGROWN_MEDIAN_MS;

    if (
        !wasOutgrown &&
        startFloor < FLOOR_MAX &&
        grind &&
        currentLevel != null &&
        currentLevel <= startFloor &&
        !floorCooling &&
        !gateCooling &&
        !gateWindowCooling &&
        !sameGateSession
    ) {
        triggered = true;
        gateTriggered = true;
        floorReason = 'outgrown';
        nextFloor = Math.min(FLOOR_MAX, startFloor + 1);
        nextOutgrownFrom = startFloor;
    }

    // Mastery rule: sustained accurate work at the next level up, one step at a time.
    if (!triggered && !wasOutgrown && startFloor < FLOOR_MAX && !floorCooling) {
        const target = startFloor + 1;
        const masteryWindow = known.slice(0, MASTERY_WINDOW);
        const at = masteryWindow.filter((e) => e.level >= target);
        const correctEvents = at.filter((e) => e.correct);
        const corrects = correctEvents.length;
        const acc = at.length ? corrects / at.length : 0;
        const sessions = new Set();
        const perSession = new Map();
        for (const e of correctEvents) {
            const key = e.sessionId == null ? 'none' : `s${e.sessionId}`;
            perSession.set(key, (perSession.get(key) || 0) + 1);
            if (e.sessionId != null) sessions.add(e.sessionId);
        }
        const singleSession = Array.from(perSession.values()).some((n) => n >= MASTERY_SINGLE_SESSION_CORRECT);
        const multiSession = sessions.size >= 2 && corrects >= MASTERY_MIN_CORRECT;
        if (corrects >= MASTERY_MIN_CORRECT && acc >= MASTERY_MIN_ACC && (multiSession || singleSession)) {
            nextFloor = target;
            floorReason = 'mastery';
        }
    }

    let outgrown = triggered ? true : !!wasOutgrown;
    if (!triggered && outgrown) {
        const lvl = intOrNull(lastLevel);
        if (lvl != null && lvl >= nextFloor) {
            outgrown = false;
            nextOutgrownFrom = null;
        }
    }

    return {
        floor: nextFloor,
        floorChanged: nextFloor !== startFloor,
        triggered,
        gateTriggered,
        floorReason,
        outgrown,
        outgrownFrom: outgrown ? nextOutgrownFrom : null,
        lastCorrect: !!lastCorrect
    };
}

function inactiveNextMove() {
    return { outgrown: false, fromLevel: null, toLevel: null, message: '', cta: null };
}

function normalizeProfile(row, userId) {
    const r = row || {};
    return {
        userId: Number(r.user_id != null ? r.user_id : userId),
        coins: Math.max(0, Number(r.coins || 0)),
        lifetimeCoins: Math.max(0, Number(r.lifetime_coins || 0)),
        luckStreak: clamp(Math.floor(Number(r.luck_streak || 0)), 0, LUCK_CAP),
        rankedFloor: clamp(Math.floor(Number(r.ranked_floor || FLOOR_MIN)), FLOOR_MIN, FLOOR_MAX),
        outgrown: !!Number(r.outgrown || 0),
        outgrownFrom: r.outgrown_from == null ? null : intOrNull(r.outgrown_from),
        floorSinceId: r.floor_since_id == null ? null : intOrNull(r.floor_since_id),
        floorUpdatedAt: r.floor_updated_at || null,
        lastGateAt: r.last_gate_at || null,
        lastGateSessionId: r.last_gate_session_id == null ? null : intOrNull(r.last_gate_session_id),
        createdAt: r.created_at || null
    };
}

function displayNameFrom(row) {
    const r = row || {};
    if (r.display_name && String(r.display_name).trim()) return String(r.display_name).trim();
    if (r.name && String(r.name).trim()) return String(r.name).trim();
    const email = String(r.email || '');
    return email.includes('@') ? email.split('@')[0] : email || 'Learner';
}

function publicDisplayName(name) {
    const clean = String(name || 'Learner').trim().slice(0, 40);
    const parts = clean.split(/\s+/);
    if (parts.length > 1) return `${parts[0]} ${parts[parts.length - 1].slice(0, 1).toUpperCase()}.`;
    return clean;
}

function isStaffRole(role) {
    const r = String(role || '').toLowerCase();
    return r === 'admin' || r === 'superadmin';
}

/** Broad subject family for matching a learner's course to a higher-grade one. */
function subjectFamily(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const rule = gradeGate.subjectRuleFor(raw);
    const key = rule ? String(rule.key).toLowerCase() : '';
    if (key) {
        if (key.startsWith('algebra')) return 'algebra';
        if (['ap calculus', 'calculus', 'precalculus', 'trigonometry'].includes(key)) return 'math';
        if (['ap physics c', 'ap physics', 'physics'].includes(key)) return 'physics';
        if (['ap chemistry', 'chemistry'].includes(key)) return 'chemistry';
        if (['ap biology', 'biology'].includes(key)) return 'biology';
        if (key === 'sat') return 'sat';
        if (key === 'act') return 'act';
        return key;
    }
    const first = raw.toLowerCase().match(/[a-z]+/);
    return first ? first[0] : null;
}

function createArena({ query, log, rng = catalog.cryptoRng, now = () => new Date() } = {}) {
    const info = (log && log.info) || (() => {});
    const locks = new Map();

    function withUserLock(userId, fn) {
        const key = String(userId);
        const prev = locks.get(key) || Promise.resolve();
        const next = prev.then(fn, fn);
        const tracked = next.catch(() => {});
        locks.set(key, tracked);
        tracked.then(() => {
            if (locks.get(key) === tracked) locks.delete(key);
        });
        return next;
    }

    function fail(status, code, message) {
        return { error: status, code, message };
    }

    // ------------------------------------------------------------- profiles
    async function ensureProfile(userId) {
        let rows = [];
        try {
            rows = await query(
                `SELECT user_id, coins, lifetime_coins, luck_streak, ranked_floor, outgrown, outgrown_from,
                        floor_since_id, floor_updated_at, last_gate_at, last_gate_session_id, created_at, updated_at
                 FROM arena_profiles WHERE user_id = ? LIMIT 1`,
                [userId]
            );
        } catch (e) {
            info(`[arena] profile read skipped: ${e.message}`);
            rows = [];
        }
        if (!rows || !rows.length) {
            try {
                await query(
                    `INSERT IGNORE INTO arena_profiles (user_id, coins, lifetime_coins, luck_streak, ranked_floor, outgrown, floor_updated_at, created_at, updated_at)
                     VALUES (?, 0, 0, 0, 1, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
                    [userId]
                );
                rows = await query(
                    `SELECT user_id, coins, lifetime_coins, luck_streak, ranked_floor, outgrown, outgrown_from,
                            floor_since_id, floor_updated_at, last_gate_at, last_gate_session_id, created_at, updated_at
                     FROM arena_profiles WHERE user_id = ? LIMIT 1`,
                    [userId]
                );
            } catch (e) {
                info(`[arena] profile create skipped: ${e.message}`);
                rows = [];
            }
        }
        return normalizeProfile(rows && rows[0], userId);
    }

    async function saveProfile(profile, { floorChanged = false, gateChanged = false } = {}) {
        const sql = `UPDATE arena_profiles
                     SET coins = ?, lifetime_coins = ?, luck_streak = ?, ranked_floor = ?, outgrown = ?, outgrown_from = ?,
                         floor_since_id = ?,
                         floor_updated_at = ${floorChanged ? 'CURRENT_TIMESTAMP' : 'floor_updated_at'},
                         last_gate_at = ${gateChanged ? 'CURRENT_TIMESTAMP' : 'last_gate_at'},
                         last_gate_session_id = ?,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE user_id = ?`;
        let res;
        try {
            res = await query(sql, [
                profile.coins,
                profile.lifetimeCoins,
                profile.luckStreak,
                profile.rankedFloor,
                profile.outgrown ? 1 : 0,
                profile.outgrownFrom,
                profile.floorSinceId == null ? null : profile.floorSinceId,
                profile.lastGateSessionId == null ? null : profile.lastGateSessionId,
                profile.userId
            ]);
        } catch (e) {
            info(`[arena] profile update skipped: ${e.message}`);
            return;
        }
        const affected = Number((Array.isArray(res) ? res[0] : res)?.affectedRows || 0);
        if (affected > 0) return;
        try {
            await query(
                `INSERT INTO arena_profiles
                    (user_id, coins, lifetime_coins, luck_streak, ranked_floor, outgrown, outgrown_from, floor_since_id, floor_updated_at, last_gate_at, last_gate_session_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${floorChanged ? 'CURRENT_TIMESTAMP' : 'NULL'}, ${gateChanged ? 'CURRENT_TIMESTAMP' : 'NULL'}, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                 ON CONFLICT (user_id) DO UPDATE SET
                    coins = EXCLUDED.coins,
                    lifetime_coins = EXCLUDED.lifetime_coins,
                    luck_streak = EXCLUDED.luck_streak,
                    ranked_floor = EXCLUDED.ranked_floor,
                    outgrown = EXCLUDED.outgrown,
                    outgrown_from = EXCLUDED.outgrown_from,
                    floor_since_id = EXCLUDED.floor_since_id,
                    floor_updated_at = COALESCE(EXCLUDED.floor_updated_at, arena_profiles.floor_updated_at),
                    last_gate_at = COALESCE(EXCLUDED.last_gate_at, arena_profiles.last_gate_at),
                    last_gate_session_id = COALESCE(EXCLUDED.last_gate_session_id, arena_profiles.last_gate_session_id),
                    updated_at = CURRENT_TIMESTAMP`,
                [
                    profile.userId,
                    profile.coins,
                    profile.lifetimeCoins,
                    profile.luckStreak,
                    profile.rankedFloor,
                    profile.outgrown ? 1 : 0,
                    profile.outgrownFrom,
                    profile.floorSinceId == null ? null : profile.floorSinceId,
                    profile.lastGateSessionId == null ? null : profile.lastGateSessionId
                ]
            );
        } catch (e) {
            info(`[arena] profile upsert skipped: ${e.message}`);
        }
    }

    // ---------------------------------------------------------------- pets
    async function petsFor(userId) {
        let rows = [];
        try {
            rows = await query(
                `SELECT id, user_id, creature_id, variant, stars, copies, created_at, updated_at
                 FROM arena_pets WHERE user_id = ? ORDER BY id ASC`,
                [userId]
            );
        } catch (e) {
            info(`[arena] pets read skipped: ${e.message}`);
            rows = [];
        }
        return (rows || [])
            .map((row) => {
                const creature = catalog.creatureById(row.creature_id);
                if (!creature) return null;
                const stars = clamp(Math.floor(Number(row.stars || 1)), 1, catalog.MAX_STARS);
                const copies = Math.max(0, Math.floor(Number(row.copies || 0)));
                const variant = String(row.variant || 'normal') === 'prismatic' ? 'prismatic' : 'normal';
                const effectiveIncome = catalog.effectiveIncome(creature, { stars, variant });
                return {
                    id: Number(row.id),
                    creatureId: creature.id,
                    name: creature.name,
                    rarity: creature.rarity,
                    rarityName: creature.rarityName,
                    baseOdds: creature.baseOdds,
                    variant,
                    stars,
                    copies,
                    maxStars: catalog.MAX_STARS,
                    income: effectiveIncome,
                    effectiveIncome,
                    baseIncome: creature.income,
                    mergeReady: copies >= catalog.MERGE_COPIES && stars < catalog.MAX_STARS,
                    canFuse: stars >= catalog.MAX_STARS,
                    art: creature.art,
                    flavor: creature.flavor
                };
            })
            .filter(Boolean);
    }

    function squadFrom(pets) {
        return pets
            .slice()
            .sort((a, b) => b.effectiveIncome - a.effectiveIncome || catalog.rarityOf(b.rarity).rank - catalog.rarityOf(a.rarity).rank || a.id - b.id)
            .slice(0, SQUAD_SIZE);
    }

    function squadIncome(pets) {
        return squadFrom(pets).reduce((sum, pet) => sum + Number(pet.effectiveIncome || 0), 0);
    }

    function indexSummary(pets) {
        const ownedIds = new Set(pets.map((p) => p.creatureId));
        const total = catalog.CREATURES.length;
        return {
            owned: ownedIds.size,
            total,
            percent: total ? Math.round((ownedIds.size / total) * 100) : 0,
            milestones: INDEX_MILESTONES.map((m) => ({ ...m, reached: ownedIds.size >= m.count }))
        };
    }

    // ----------------------------------------------------------- level / cta
    async function questionContext({ courseId = null, rawSkillId = null, track = null } = {}) {
        const [skillRes, courseRes] = await Promise.all([
            rawSkillId != null
                ? query('SELECT id, name, track, grade_band FROM skills WHERE id = ? LIMIT 1', [rawSkillId]).catch(() => null)
                : Promise.resolve(null),
            courseId != null
                ? query('SELECT id, title, grade_level, description FROM courses WHERE id = ? LIMIT 1', [courseId]).catch(() => null)
                : Promise.resolve(null)
        ]);
        const skill = skillRes && skillRes[0] ? skillRes[0] : null;
        const course = courseRes && courseRes[0] ? courseRes[0] : null;
        const effectiveTrack = (skill && skill.track) || track || null;
        const questionLevel = resolveLevel({
            skillGradeBand: skill ? skill.grade_band : null,
            courseGradeLevel: course ? course.grade_level : null,
            track: effectiveTrack,
            courseTitle: course ? course.title : '',
            courseDescription: course ? course.description : ''
        });
        return { questionLevel, track: effectiveTrack, course, skill };
    }

    /**
     * Clear only the gate columns. Several arena instances exist (server routes
     * and the session engine), so a read-modify-write of the whole profile can
     * overwrite coins, luck or floor written by another request in between.
     */
    async function clearGateColumns(userId, maxFloor = null) {
        const params = [userId];
        let sql = `UPDATE arena_profiles
                   SET outgrown = 0, outgrown_from = NULL, updated_at = CURRENT_TIMESTAMP
                   WHERE user_id = ? AND outgrown = 1`;
        if (maxFloor != null) {
            sql += ' AND ranked_floor <= ?';
            params.push(maxFloor);
        }
        try {
            const res = await query(sql, params);
            const header = Array.isArray(res) ? res[0] : res;
            return Number((header && header.affectedRows) || 0) > 0;
        } catch (e) {
            info(`[arena] gate clear skipped: ${e.message}`);
            return false;
        }
    }

    /** Clear the outgrown gate as soon as content at or above the floor is loaded or answered. */
    async function clearOutgrownForLevel(userId, level) {
        const lvl = intOrNull(level);
        if (lvl == null) return null;
        await clearGateColumns(userId, lvl);
        return ensureProfile(userId);
    }

    /** Learner tapped the Move up CTA: dismiss the gate immediately. */
    async function ackMove(userId) {
        await clearGateColumns(userId);
        return ensureProfile(userId);
    }

    async function nextMoveFor({ userId, profile, courseId = null, track = null }) {
        if (!profile || !profile.outgrown) return inactiveNextMove();
        const toLevel = profile.rankedFloor;
        const fromLevel = profile.outgrownFrom != null ? profile.outgrownFrom : Math.max(1, toLevel - 1);
        const message =
            fromLevel < toLevel
                ? `You've outgrown Grade ${fromLevel} — move up to Grade ${toLevel} to keep winning pets and climbing the leaderboard.`
                : `You've mastered this level — try higher-level content to keep earning rewards.`;

        let cta = null;
        let course = null;
        if (courseId != null) {
            try {
                const rows = await query('SELECT id, title, grade_level, description FROM courses WHERE id = ? LIMIT 1', [courseId]);
                course = rows && rows[0] ? rows[0] : null;
            } catch (_) {
                course = null;
            }
        }
        if (course || courseId != null) {
            const subjectKey = course ? subjectFamily(`${course.title || ''} ${course.description || ''}`) : null;
            try {
                const candidates = await query(
                    `SELECT id, title, grade_level, description
                     FROM courses
                     WHERE status = 'approved' AND grade_level >= ?
                     ORDER BY grade_level ASC, id ASC LIMIT 40`,
                    [toLevel]
                );
                const currentId = courseId != null ? Number(courseId) : null;
                const match = (candidates || []).find((row) => {
                    if (currentId != null && Number(row.id) === currentId) return false;
                    if (Number(row.grade_level || 0) < toLevel) return false;
                    if (!subjectKey) return true;
                    const key = subjectFamily(`${row.title || ''} ${row.description || ''}`);
                    return key === subjectKey;
                });
                if (match) {
                    cta = {
                        label: `Move up to ${String(match.title || `Grade ${toLevel}`).slice(0, 60)}`,
                        href: `session.html?course=${Number(match.id)}&minutes=15`
                    };
                }
            } catch (e) {
                info(`[arena] course move-up lookup skipped: ${e.message}`);
            }
        }

        if (!cta) {
            const nextTrack = higherTrackFor(toLevel, track && track !== 'course' ? track : null);
            cta = {
                label: `Move up to ${TRACK_LABELS[nextTrack.track] || nextTrack.track}`,
                href: `session.html?track=${encodeURIComponent(nextTrack.track)}&minutes=15`
            };
        }

        return { outgrown: true, fromLevel, toLevel, message, cta };
    }

    // ---------------------------------------------------------- answer flow
    async function recordAnswer(
        userId,
        { sessionId = null, questionId = null, level = null, correct = false, ms = 0, hints = 0, track = null, courseId = null } = {}
    ) {
        return withUserLock(userId, async () => {
            const profile = await ensureProfile(userId);
            const floorBefore = profile.rankedFloor;
            const levelVal = level == null ? null : clamp(intOrNull(level) == null ? 0 : intOrNull(level), FLOOR_MIN, FLOOR_MAX);
            const cleanLevel = levelVal != null && levelVal >= 1 ? levelVal : null;
            const rankedBefore = cleanLevel == null || cleanLevel >= floorBefore;
            const msVal = Math.max(0, Math.round(Number(ms) || 0));
            const hintsVal = Math.max(0, Math.round(Number(hints) || 0));
            const wasOutgrown = profile.outgrown;
            const prevOutgrownFrom = profile.outgrownFrom;

            let insertId = null;
            let insertedOk = false;
            try {
                const res = await query(
                    `INSERT INTO arena_answer_events (user_id, session_id, question_id, level, correct, ms, hints, ranked, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
                    [userId, sessionId, questionId, cleanLevel, correct ? 1 : 0, msVal, hintsVal, rankedBefore ? 1 : 0]
                );
                insertedOk = true;
                const header = Array.isArray(res) ? res[0] : res;
                insertId = header && header.insertId != null && Number(header.insertId) > 0 ? Number(header.insertId) : null;
            } catch (e) {
                info(`[arena] answer event skipped: ${e.message}`);
            }

            let events = [];
            const floorSinceId = profile.floorSinceId != null ? profile.floorSinceId : 0;
            try {
                events = await query(
                    `SELECT id, level, correct, ms, hints, ranked, session_id
                     FROM arena_answer_events WHERE user_id = ? AND id > ? ORDER BY id DESC LIMIT 80`,
                    [userId, floorSinceId]
                );
            } catch (_) {
                events = [];
            }
            events = Array.isArray(events) ? events.slice() : [];
            const currentEvent = {
                id: insertId != null ? insertId : 0,
                level: cleanLevel,
                correct: correct ? 1 : 0,
                ms: msVal,
                hints: hintsVal,
                ranked: rankedBefore ? 1 : 0,
                session_id: sessionId
            };
            if (!events.length || !insertedOk || (insertId != null && Number(events[0].id) !== insertId)) {
                events = [currentEvent, ...events];
            }

            const nowMs = now().getTime();
            const detection = detectLevel({
                events,
                floor: floorBefore,
                wasOutgrown,
                outgrownFrom: prevOutgrownFrom,
                lastCorrect: !!correct,
                lastLevel: cleanLevel,
                sessionId,
                lastGateSessionId: profile.lastGateSessionId,
                floorUpdatedAt: profile.floorUpdatedAt || profile.createdAt,
                lastGateAt: profile.lastGateAt,
                nowMs
            });
            const floorAfter = detection.floor;
            const outgrownAfter = detection.outgrown;
            const outgrownFromAfter = detection.outgrownFrom;
            const ranked = cleanLevel == null || cleanLevel >= floorAfter;

            if (insertId != null && ranked !== rankedBefore) {
                try {
                    await query('UPDATE arena_answer_events SET ranked = ? WHERE id = ?', [ranked ? 1 : 0, insertId]);
                } catch (e) {
                    info(`[arena] answer event update skipped: ${e.message}`);
                }
            }

            const streakAfter = correct ? Math.min(LUCK_CAP, profile.luckStreak + 1) : 0;
            let coinsEarned = 0;
            let alreadyAwarded = false;

            if (ranked && correct) {
                const [alreadyRows, pets] = await Promise.all([
                    sessionId != null && questionId != null
                        ? query(
                              `SELECT id, amount FROM arena_coin_events
                               WHERE user_id = ? AND session_id = ? AND question_id = ? AND source = 'ranked_answer' LIMIT 1`,
                              [userId, sessionId, questionId]
                          ).catch(() => null)
                        : Promise.resolve(null),
                    petsFor(userId)
                ]);
                const already = alreadyRows && alreadyRows[0] ? alreadyRows[0] : null;
                if (already) {
                    alreadyAwarded = true;
                } else {
                    const squadCoins = squadIncome(pets);
                    const streakBonus = Math.min(streakAfter, STREAK_BONUS_CAP) * STREAK_BONUS_PER;
                    const amount = COIN_BASE + streakBonus + squadCoins;
                    try {
                        await query(
                            `INSERT INTO arena_coin_events (user_id, amount, source, session_id, question_id, created_at)
                             VALUES (?, ?, 'ranked_answer', ?, ?, CURRENT_TIMESTAMP)`,
                            [userId, amount, sessionId, questionId]
                        );
                        coinsEarned = amount;
                    } catch (e) {
                        info(`[arena] coin event skipped: ${e.message}`);
                    }
                }
            }

            const nextProfile = {
                ...profile,
                coins: profile.coins + coinsEarned,
                lifetimeCoins: profile.lifetimeCoins + coinsEarned,
                luckStreak: streakAfter,
                rankedFloor: floorAfter,
                outgrown: outgrownAfter,
                outgrownFrom: outgrownFromAfter,
                lastGateAt: detection.gateTriggered ? new Date(nowMs).toISOString() : profile.lastGateAt,
                lastGateSessionId: detection.gateTriggered
                    ? sessionId != null
                        ? Number(sessionId)
                        : profile.lastGateSessionId
                    : profile.lastGateSessionId
            };
            await saveProfile(nextProfile, { floorChanged: detection.floorChanged, gateChanged: detection.gateTriggered });

            const nextMove = outgrownAfter
                ? await nextMoveFor({ userId, profile: nextProfile, courseId, track })
                : inactiveNextMove();
            const odds = catalog.computeOdds(streakAfter);
            const levelFit =
                cleanLevel == null ? 'at' : cleanLevel < floorAfter ? 'below' : cleanLevel === floorAfter ? 'at' : 'above';

            return {
                profile: nextProfile,
                luckBefore: profile.luckStreak,
                luckStreak: streakAfter,
                luckMultiplier: odds.luckMultiplier,
                luckCap: LUCK_CAP,
                floorBefore,
                floorAfter,
                floorReason: detection.floorReason || null,
                gateTriggered: detection.gateTriggered || false,
                rankedFloor: floorAfter,
                ranked,
                practiceOnly: !ranked,
                reason: ranked ? null : outgrownAfter ? 'outgrown' : 'below_level',
                levelFit,
                questionLevel: cleanLevel,
                outgrown: outgrownAfter,
                outgrownFrom: outgrownFromAfter,
                coinsEarned,
                alreadyAwarded,
                totalCoins: nextProfile.coins,
                lifetimeCoins: nextProfile.lifetimeCoins,
                nextMove,
                odds
            };
        });
    }

    // -------------------------------------------------------------- summary
    async function summaryFor(userId, { courseId = null, track = null, skillId = null } = {}) {
        const hasContext = skillId != null || courseId != null || track != null;
        const [initialProfile, pets, ctx] = await Promise.all([
            ensureProfile(userId),
            petsFor(userId),
            hasContext ? questionContext({ courseId, rawSkillId: skillId, track }) : Promise.resolve({ questionLevel: null, track })
        ]);
        let profile = initialProfile;
        const questionLevel = ctx.questionLevel;
        const resolvedTrack = ctx.track || track;
        if (profile.outgrown && questionLevel != null && questionLevel >= profile.rankedFloor) {
            await clearGateColumns(userId, questionLevel);
            profile = { ...profile, outgrown: false, outgrownFrom: null };
        }
        const odds = catalog.computeOdds(profile.luckStreak);
        const squad = squadFrom(pets);
        const below = questionLevel != null && questionLevel < profile.rankedFloor;
        const gateOpen = below && profile.outgrown;
        const nextMove = gateOpen ? await nextMoveFor({ userId, profile, courseId, track }) : inactiveNextMove();
        const levelFit =
            questionLevel == null
                ? 'at'
                : questionLevel < profile.rankedFloor
                  ? 'below'
                  : questionLevel === profile.rankedFloor
                    ? 'at'
                    : 'above';
        return {
            coins: profile.coins,
            lifetimeCoins: profile.lifetimeCoins,
            rankedFloor: profile.rankedFloor,
            detectedLevel: profile.rankedFloor,
            luckStreak: profile.luckStreak,
            luckMultiplier: odds.luckMultiplier,
            luckCap: LUCK_CAP,
            squad: { pets: squad, income: squadIncome(pets) },
            odds,
            nextMove,
            outgrown: profile.outgrown,
            questionLevel,
            levelFit,
            practiceOnly: below,
            reason: below ? (profile.outgrown ? 'outgrown' : 'below_level') : null,
            activeGate: gateOpen ? nextMove : null,
            track: resolvedTrack || null
        };
    }

    async function me(userId) {
        const profile = await ensureProfile(userId);
        const odds = catalog.computeOdds(profile.luckStreak);
        const pets = await petsFor(userId);
        const squad = squadFrom(pets);
        const nextMove = profile.outgrown ? await nextMoveFor({ userId, profile }) : inactiveNextMove();
        return {
            coins: profile.coins,
            lifetimeCoins: profile.lifetimeCoins,
            luckStreak: profile.luckStreak,
            luckMultiplier: odds.luckMultiplier,
            luckCap: LUCK_CAP,
            rankedFloor: profile.rankedFloor,
            detectedLevel: profile.rankedFloor,
            outgrown: profile.outgrown,
            outgrownFrom: profile.outgrownFrom,
            pets,
            squad: { pets: squad, income: squadIncome(pets) },
            index: indexSummary(pets),
            odds,
            nextMove,
            catalog: catalog.CREATURES,
            rarities: catalog.RARITIES,
            limits: {
                maxStars: catalog.MAX_STARS,
                mergeCopies: catalog.MERGE_COPIES,
                prismaticMult: catalog.PRISMATIC_MULT,
                luckCap: LUCK_CAP
            },
            generatedAt: now().toISOString()
        };
    }

    // ------------------------------------------------------------------ roll
    async function roll(userId, { sessionId, questionId } = {}) {
        const sid = intOrNull(sessionId);
        const qid = intOrNull(questionId);
        if (sid == null || qid == null) return fail(400, 'BAD_REQUEST', 'sessionId and questionId are required');

        let session = null;
        try {
            const rows = await query('SELECT id, user_id, course_id, status FROM sessions WHERE id = ? AND user_id = ? LIMIT 1', [
                sid,
                userId
            ]);
            session = rows && rows[0] ? rows[0] : null;
        } catch (e) {
            info(`[arena] roll session read skipped: ${e.message}`);
        }
        if (!session) return fail(404, 'SESSION_NOT_FOUND', 'Session not found');

        return withUserLock(userId, async () => {
            const profile = await ensureProfile(userId);

            let attempt = null;
            try {
                const rows = await query(
                    `SELECT id, correct, skill_id FROM practice_attempts
                     WHERE user_id = ? AND session_id = ? AND question_id = ?
                     ORDER BY id DESC LIMIT 1`,
                    [userId, sid, qid]
                );
                attempt = rows && rows[0] ? rows[0] : null;
            } catch (e) {
                info(`[arena] roll attempt read skipped: ${e.message}`);
            }
            if (!attempt) return fail(409, 'NOT_ANSWERED', 'Answer this question correctly before rolling');
            if (!Number(attempt.correct)) return fail(409, 'NOT_CORRECT', 'Only a correct answer unlocks a roll');

            let existing = null;
            try {
                const rows = await query(
                    'SELECT id, creature_id, rarity, variant FROM arena_rolls WHERE user_id = ? AND question_id = ? LIMIT 1',
                    [userId, qid]
                );
                existing = rows && rows[0] ? rows[0] : null;
            } catch (_) {
                existing = null;
            }
            if (existing) return fail(409, 'ALREADY_ROLLED', 'You already rolled for this question');

            let answerEvent = null;
            try {
                const rows = await query(
                    `SELECT id, ranked, level FROM arena_answer_events
                     WHERE user_id = ? AND session_id = ? AND question_id = ?
                     ORDER BY id DESC LIMIT 1`,
                    [userId, sid, qid]
                );
                answerEvent = rows && rows[0] ? rows[0] : null;
            } catch (_) {
                answerEvent = null;
            }
            const ctx = await questionContext({
                courseId: session.course_id != null ? Number(session.course_id) : null,
                rawSkillId: attempt.skill_id != null ? Number(attempt.skill_id) : null
            });
            const level = ctx.questionLevel;
            if (level != null && level < profile.rankedFloor) {
                const code = profile.outgrown ? 'OUTGROWN' : 'BELOW_FLOOR';
                return fail(409, code, 'Below your level — practice only, no roll');
            }
            if (answerEvent && !Number(answerEvent.ranked)) {
                const code = profile.outgrown ? 'OUTGROWN' : 'BELOW_FLOOR';
                return fail(409, code, 'This answer did not count as ranked');
            }

            const outcome = catalog.rollCreature({ streak: profile.luckStreak, rng });
            const creature = outcome.creature;

            let rollId = null;
            try {
                const res = await query(
                    `INSERT INTO arena_rolls (user_id, session_id, question_id, creature_id, rarity, variant, base_odds, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
                    [userId, sid, qid, creature.id, outcome.rarity, outcome.variant, outcome.baseOdds]
                );
                const header = Array.isArray(res) ? res[0] : res;
                rollId = header && header.insertId != null ? Number(header.insertId) : null;
            } catch (e) {
                if (e && (e.code === 'ER_DUP_ENTRY' || /duplicate|unique/i.test(String(e.message || '')))) {
                    return fail(409, 'ALREADY_ROLLED', 'You already rolled for this question');
                }
                info(`[arena] roll insert skipped: ${e.message}`);
                return fail(500, 'ROLL_FAILED', 'Could not save that roll');
            }

            let petRow = null;
            try {
                const rows = await query(
                    'SELECT id, stars, copies FROM arena_pets WHERE user_id = ? AND creature_id = ? AND variant = ? LIMIT 1',
                    [userId, creature.id, outcome.variant]
                );
                petRow = rows && rows[0] ? rows[0] : null;
            } catch (_) {
                petRow = null;
            }

            let isNew = false;
            let stars = 1;
            let copies = 1;
            let petId = null;
            if (petRow) {
                isNew = false;
                stars = clamp(Math.floor(Number(petRow.stars || 1)), 1, catalog.MAX_STARS);
                copies = Math.max(1, Math.floor(Number(petRow.copies || 1))) + 1;
                petId = Number(petRow.id);
                try {
                    await query('UPDATE arena_pets SET copies = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [copies, petId]);
                } catch (e) {
                    info(`[arena] pet copy update skipped: ${e.message}`);
                }
            } else {
                isNew = true;
                stars = 1;
                copies = 1;
                try {
                    const res = await query(
                        `INSERT INTO arena_pets (user_id, creature_id, variant, stars, copies, created_at, updated_at)
                         VALUES (?, ?, ?, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
                        [userId, creature.id, outcome.variant]
                    );
                    const header = Array.isArray(res) ? res[0] : res;
                    petId = header && header.insertId != null ? Number(header.insertId) : null;
                } catch (e) {
                    info(`[arena] pet insert skipped: ${e.message}`);
                }
            }

            const mergeReady = copies >= catalog.MERGE_COPIES && stars < catalog.MAX_STARS;
            const effectiveIncome = catalog.effectiveIncome(creature, { stars, variant: outcome.variant });
            return {
                ok: true,
                rollId,
                pet: {
                    id: petId,
                    creatureId: creature.id,
                    name: creature.name,
                    rarity: creature.rarity,
                    rarityName: creature.rarityName,
                    variant: outcome.variant,
                    stars,
                    copies,
                    maxStars: catalog.MAX_STARS,
                    mergeReady,
                    income: effectiveIncome,
                    effectiveIncome,
                    baseIncome: creature.income,
                    baseOdds: creature.baseOdds,
                    art: creature.art,
                    flavor: creature.flavor
                },
                rarity: outcome.rarity,
                rarityName: outcome.rarityName,
                baseOdds: outcome.baseOdds,
                variant: outcome.variant,
                isNew,
                copies,
                stars,
                mergeReady,
                luckStreak: profile.luckStreak,
                luckMultiplier: outcome.odds.luckMultiplier,
                totalCoins: profile.coins,
                lifetimeCoins: profile.lifetimeCoins,
                odds: outcome.odds
            };
        });
    }

    // ----------------------------------------------------------------- merge
    async function merge(userId, { creatureId, variant, mode } = {}) {
        const cleanMode = String(mode || 'single').toLowerCase();
        const petVariant = String(variant || 'normal') === 'prismatic' ? 'prismatic' : 'normal';
        if (cleanMode === 'all' || cleanMode === 'auto') {
            return withUserLock(userId, async () => {
                const profile = await ensureProfile(userId);
                const pets = await petsFor(userId);
                const merged = [];
                for (const pet of pets) {
                    if (pet.stars >= catalog.MAX_STARS || pet.copies < catalog.MERGE_COPIES) continue;
                    const steps = Math.min(Math.floor(pet.copies / catalog.MERGE_COPIES), catalog.MAX_STARS - pet.stars);
                    if (steps <= 0) continue;
                    const starsAfter = pet.stars + steps;
                    const copiesAfter = pet.copies - steps * catalog.MERGE_COPIES;
                    try {
                        await query('UPDATE arena_pets SET stars = ?, copies = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?', [
                            starsAfter,
                            copiesAfter,
                            pet.id,
                            userId
                        ]);
                    } catch (e) {
                        info(`[arena] merge update skipped: ${e.message}`);
                        continue;
                    }
                    merged.push({
                        id: pet.id,
                        creatureId: pet.creatureId,
                        name: pet.name,
                        variant: pet.variant,
                        steps,
                        starsBefore: pet.stars,
                        starsAfter,
                        copiesBefore: pet.copies,
                        copiesAfter,
                        incomeAfter: catalog.effectiveIncome(pet.creatureId, { stars: starsAfter, variant: pet.variant })
                    });
                }
                const freshPets = await petsFor(userId);
                return {
                    ok: true,
                    mode: cleanMode,
                    merged,
                    pets: freshPets,
                    squad: { pets: squadFrom(freshPets), income: squadIncome(freshPets) },
                    totalCoins: profile.coins,
                    lifetimeCoins: profile.lifetimeCoins
                };
            });
        }

        const creature = catalog.creatureById(creatureId);
        if (!creature) return fail(400, 'UNKNOWN_PET', 'Unknown pet');
        return withUserLock(userId, async () => {
            const profile = await ensureProfile(userId);
            let row = null;
            try {
                const rows = await query(
                    'SELECT id, stars, copies FROM arena_pets WHERE user_id = ? AND creature_id = ? AND variant = ? LIMIT 1',
                    [userId, creature.id, petVariant]
                );
                row = rows && rows[0] ? rows[0] : null;
            } catch (_) {
                row = null;
            }
            if (!row) return fail(404, 'PET_NOT_OWNED', 'You do not own that pet');
            const starsBefore = clamp(Math.floor(Number(row.stars || 1)), 1, catalog.MAX_STARS);
            const copiesBefore = Math.max(0, Math.floor(Number(row.copies || 0)));
            if (starsBefore >= catalog.MAX_STARS) return fail(409, 'MAX_STARS', 'That pet is already 5 stars');
            if (copiesBefore < catalog.MERGE_COPIES) return fail(409, 'NOT_ENOUGH_COPIES', 'You need 3 copies to merge');
            const starsAfter = starsBefore + 1;
            const copiesAfter = copiesBefore - catalog.MERGE_COPIES;
            try {
                await query('UPDATE arena_pets SET stars = ?, copies = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?', [
                    starsAfter,
                    copiesAfter,
                    row.id,
                    userId
                ]);
            } catch (e) {
                info(`[arena] merge update skipped: ${e.message}`);
                return fail(500, 'MERGE_FAILED', 'Could not merge that pet');
            }
            const freshPets = await petsFor(userId);
            const updated = freshPets.find((p) => Number(p.id) === Number(row.id)) || null;
            return {
                ok: true,
                mode: 'single',
                merged: [
                    {
                        id: Number(row.id),
                        creatureId: creature.id,
                        name: creature.name,
                        variant: petVariant,
                        steps: 1,
                        starsBefore,
                        starsAfter,
                        copiesBefore,
                        copiesAfter,
                        incomeAfter: catalog.effectiveIncome(creature, { stars: starsAfter, variant: petVariant })
                    }
                ],
                pet: updated,
                pets: freshPets,
                squad: { pets: squadFrom(freshPets), income: squadIncome(freshPets) },
                totalCoins: profile.coins,
                lifetimeCoins: profile.lifetimeCoins
            };
        });
    }

    // ------------------------------------------------------------------ fuse
    async function fuse(userId, { rarity } = {}) {
        const rarityInfo = catalog.rarityOf(rarity);
        if (!rarityInfo) return fail(400, 'UNKNOWN_RARITY', 'Unknown rarity');
        if (rarityInfo.rank >= catalog.RARITIES.length - 1) {
            return fail(409, 'MAX_RARITY', 'Secret pets cannot be fused further');
        }
        const nextRarity = catalog.RARITIES[rarityInfo.rank + 1];
        return withUserLock(userId, async () => {
            const profile = await ensureProfile(userId);
            const pets = await petsFor(userId);
            const eligible = pets
                .filter((p) => p.stars >= catalog.MAX_STARS && p.rarity === rarityInfo.key)
                .sort((a, b) => {
                    const va = a.variant === 'prismatic' ? 1 : 0;
                    const vb = b.variant === 'prismatic' ? 1 : 0;
                    if (va !== vb) return va - vb;
                    return a.id - b.id;
                });
            if (eligible.length < 3) {
                return fail(409, 'NOT_ENOUGH_FUSION', 'Fusing needs three 5-star pets of the same rarity');
            }
            const consumed = eligible.slice(0, 3);
            const pool = catalog.creaturesByRarity(nextRarity.key);
            const pick = Math.min(pool.length - 1, Math.floor(Math.max(0, Number(rng()) || 0) * pool.length));
            const reward = pool[pick];

            let deleted = 0;
            try {
                const placeholders = consumed.map(() => '?').join(', ');
                const res = await query(
                    `DELETE FROM arena_pets WHERE user_id = ? AND id IN (${placeholders})`,
                    [userId, ...consumed.map((p) => p.id)]
                );
                const header = Array.isArray(res) ? res[0] : res;
                deleted = Number(header && header.affectedRows != null ? header.affectedRows : consumed.length);
            } catch (e) {
                info(`[arena] fuse delete skipped: ${e.message}`);
                return fail(500, 'FUSE_FAILED', 'Could not fuse those pets');
            }
            if (deleted !== consumed.length) {
                // Put back whatever was removed so a partial delete never loses pets.
                for (const pet of consumed) {
                    try {
                        await query(
                            `INSERT INTO arena_pets (user_id, creature_id, variant, stars, copies, created_at, updated_at)
                             VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
                            [userId, pet.creatureId, pet.variant, pet.stars, pet.copies]
                        );
                    } catch (_) {
                        /* best effort */
                    }
                }
                return fail(409, 'FUSE_CONFLICT', 'Those pets changed — try again');
            }

            let isNew = false;
            let stars = 1;
            let copies = 1;
            let petId = null;
            try {
                const rows = await query(
                    'SELECT id, stars, copies FROM arena_pets WHERE user_id = ? AND creature_id = ? AND variant = ? LIMIT 1',
                    [userId, reward.id, 'normal']
                );
                const existing = rows && rows[0] ? rows[0] : null;
                if (existing) {
                    petId = Number(existing.id);
                    stars = clamp(Math.floor(Number(existing.stars || 1)), 1, catalog.MAX_STARS);
                    copies = Math.max(1, Math.floor(Number(existing.copies || 1))) + 1;
                    await query('UPDATE arena_pets SET copies = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [copies, petId]);
                } else {
                    isNew = true;
                    const res = await query(
                        `INSERT INTO arena_pets (user_id, creature_id, variant, stars, copies, created_at, updated_at)
                         VALUES (?, ?, 'normal', 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
                        [userId, reward.id]
                    );
                    const header = Array.isArray(res) ? res[0] : res;
                    petId = header && header.insertId != null ? Number(header.insertId) : null;
                }
            } catch (e) {
                info(`[arena] fuse grant failed: ${e.message}`);
                // Restore the consumed pets so the fusion is conserved.
                for (const pet of consumed) {
                    try {
                        await query(
                            `INSERT INTO arena_pets (user_id, creature_id, variant, stars, copies, created_at, updated_at)
                             VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
                            [userId, pet.creatureId, pet.variant, pet.stars, pet.copies]
                        );
                    } catch (_) {
                        /* best effort */
                    }
                }
                return fail(500, 'FUSE_FAILED', 'Could not grant the fused pet');
            }

            const freshPets = await petsFor(userId);
            const mergeReady = copies >= catalog.MERGE_COPIES && stars < catalog.MAX_STARS;
            return {
                ok: true,
                rarity: nextRarity.key,
                rarityName: nextRarity.name,
                baseOdds: nextRarity.baseOdds,
                consumed: consumed.map((p) => ({
                    id: p.id,
                    creatureId: p.creatureId,
                    name: p.name,
                    rarity: p.rarity,
                    variant: p.variant,
                    stars: p.stars,
                    copies: p.copies
                })),
                pet: {
                    id: petId,
                    creatureId: reward.id,
                    name: reward.name,
                    rarity: reward.rarity,
                    rarityName: reward.rarityName,
                    variant: 'normal',
                    stars,
                    copies,
                    maxStars: catalog.MAX_STARS,
                    mergeReady,
                    income: catalog.effectiveIncome(reward, { stars, variant: 'normal' }),
                    effectiveIncome: catalog.effectiveIncome(reward, { stars, variant: 'normal' }),
                    baseIncome: reward.income,
                    baseOdds: reward.baseOdds,
                    art: reward.art,
                    flavor: reward.flavor
                },
                isNew,
                copies,
                stars,
                pets: freshPets,
                squad: { pets: squadFrom(freshPets), income: squadIncome(freshPets) },
                totalCoins: profile.coins,
                lifetimeCoins: profile.lifetimeCoins
            };
        });
    }

    // ----------------------------------------------------------- leaderboard
    function weekStartDate() {
        const d = new Date(now());
        const day = d.getUTCDay(); // 0 Sun .. 6 Sat
        const diff = (day + 6) % 7; // Monday = 0
        const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff, 0, 0, 0));
        return start;
    }

    function topPetOf(pets) {
        if (!pets.length) return null;
        const top = squadFrom(pets)[0];
        return {
            creatureId: top.creatureId,
            name: top.name,
            rarity: top.rarity,
            rarityName: top.rarityName,
            variant: top.variant,
            stars: top.stars,
            income: top.effectiveIncome,
            art: top.art
        };
    }

    async function petsForUsers(ids) {
        const map = new Map();
        if (!ids.length) return map;
        const unique = [...new Set(ids.map(Number).filter(Boolean))];
        const placeholders = unique.map(() => '?').join(', ');
        let rows = [];
        try {
            rows = await query(
                `SELECT id, user_id, creature_id, variant, stars, copies
                 FROM arena_pets WHERE user_id IN (${placeholders}) ORDER BY id ASC`,
                unique
            );
        } catch (e) {
            info(`[arena] leaderboard pets read skipped: ${e.message}`);
            rows = [];
        }
        for (const row of rows || []) {
            const uid = Number(row.user_id);
            if (!map.has(uid)) map.set(uid, []);
            map.get(uid).push(row);
        }
        const out = new Map();
        for (const [uid, list] of map.entries()) {
            out.set(
                uid,
                list
                    .map((row) => {
                        const creature = catalog.creatureById(row.creature_id);
                        if (!creature) return null;
                        const stars = clamp(Math.floor(Number(row.stars || 1)), 1, catalog.MAX_STARS);
                        const variant = String(row.variant || 'normal') === 'prismatic' ? 'prismatic' : 'normal';
                        return {
                            id: Number(row.id),
                            creatureId: creature.id,
                            name: creature.name,
                            rarity: creature.rarity,
                            rarityName: creature.rarityName,
                            variant,
                            stars,
                            copies: Math.max(0, Math.floor(Number(row.copies || 0))),
                            effectiveIncome: catalog.effectiveIncome(creature, { stars, variant }),
                            art: creature.art
                        };
                    })
                    .filter(Boolean)
            );
        }
        return out;
    }

    async function userIdentity(userId) {
        try {
            const rows = await query('SELECT id, display_name, name, email, role FROM users WHERE id = ? LIMIT 1', [userId]);
            const row = rows && rows[0] ? rows[0] : null;
            return {
                displayName: publicDisplayName(displayNameFrom(row || {})),
                role: row ? row.role : null
            };
        } catch (_) {
            return { displayName: 'Learner', role: null };
        }
    }

    async function leaderboard(userId, { scope = 'all' } = {}) {
        const cleanScope = ['week', 'collectors'].includes(String(scope)) ? String(scope) : 'all';
        const weekStart = weekStartDate();
        const weekStartIso = weekStart.toISOString();
        let rows = [];

        if (cleanScope === 'week') {
            try {
                rows = await query(
                    `SELECT p.user_id, p.coins, p.lifetime_coins, p.luck_streak, p.ranked_floor,
                            COALESCE(SUM(e.amount), 0) AS week_coins,
                            COALESCE(NULLIF(u.display_name, ''), NULLIF(u.name, ''), SUBSTRING_INDEX(u.email, '@', 1), 'Learner') AS display_name
                     FROM arena_coin_events e
                     JOIN arena_profiles p ON p.user_id = e.user_id
                     LEFT JOIN users u ON u.id = e.user_id
                     WHERE e.created_at >= ? AND (u.role IS NULL OR u.role NOT IN ('admin', 'superadmin'))
                     GROUP BY p.user_id, p.coins, p.lifetime_coins, p.luck_streak, p.ranked_floor, u.display_name, u.name, u.email, u.role
                     ORDER BY week_coins DESC, p.lifetime_coins DESC, p.user_id ASC
                     LIMIT 50`,
                    [weekStartIso]
                );
            } catch (e) {
                info(`[arena] weekly leaderboard skipped: ${e.message}`);
                rows = [];
            }
        } else if (cleanScope === 'collectors') {
            try {
                rows = await query(
                    `SELECT p.user_id, p.coins, p.lifetime_coins, p.luck_streak, p.ranked_floor,
                            (SELECT COUNT(DISTINCT ap.creature_id) FROM arena_pets ap WHERE ap.user_id = p.user_id) AS pet_count,
                            COALESCE(NULLIF(u.display_name, ''), NULLIF(u.name, ''), SUBSTRING_INDEX(u.email, '@', 1), 'Learner') AS display_name
                     FROM arena_profiles p
                     LEFT JOIN users u ON u.id = p.user_id
                     WHERE (u.role IS NULL OR u.role NOT IN ('admin', 'superadmin'))
                     ORDER BY pet_count DESC, p.lifetime_coins DESC, p.user_id ASC
                     LIMIT 50`
                );
            } catch (e) {
                info(`[arena] collectors leaderboard skipped: ${e.message}`);
                rows = [];
            }
        } else {
            try {
                rows = await query(
                    `SELECT p.user_id, p.coins, p.lifetime_coins, p.luck_streak, p.ranked_floor,
                            (SELECT COUNT(DISTINCT ap.creature_id) FROM arena_pets ap WHERE ap.user_id = p.user_id) AS pet_count,
                            COALESCE(NULLIF(u.display_name, ''), NULLIF(u.name, ''), SUBSTRING_INDEX(u.email, '@', 1), 'Learner') AS display_name
                     FROM arena_profiles p
                     LEFT JOIN users u ON u.id = p.user_id
                     WHERE (u.role IS NULL OR u.role NOT IN ('admin', 'superadmin'))
                     ORDER BY p.lifetime_coins DESC, p.user_id ASC
                     LIMIT 50`
                );
            } catch (e) {
                info(`[arena] leaderboard skipped: ${e.message}`);
                rows = [];
            }
        }

        const petMap = await petsForUsers((rows || []).map((r) => Number(r.user_id)));
        const entries = (rows || []).map((row, i) => {
            const uid = Number(row.user_id);
            const pets = petMap.get(uid) || [];
            const profile = normalizeProfile(
                {
                    user_id: uid,
                    coins: row.coins,
                    lifetime_coins: row.lifetime_coins,
                    luck_streak: row.luck_streak,
                    ranked_floor: row.ranked_floor
                },
                uid
            );
            return {
                rank: i + 1,
                userId: uid,
                displayName: publicDisplayName(displayNameFrom(row)),
                coins: cleanScope === 'week' ? Number(row.week_coins || 0) : profile.lifetimeCoins,
                lifetimeCoins: profile.lifetimeCoins,
                ...(cleanScope === 'week' ? { weekCoins: Number(row.week_coins || 0) } : {}),
                level: profile.rankedFloor,
                detectedLevel: profile.rankedFloor,
                topPet: topPetOf(pets),
                luckStreak: profile.luckStreak,
                index: (() => {
                    const idx = indexSummary(pets);
                    return { owned: idx.owned, total: idx.total };
                })(),
                isViewer: Number(uid) === Number(userId)
            };
        });

        let viewer = entries.find((e) => e.isViewer) || null;
        if (!viewer) {
            const profile = await ensureProfile(userId);
            const identity = await userIdentity(userId);
            if (!isStaffRole(identity.role)) {
                const pets = await petsFor(userId);
                let weekCoins = 0;
                let rank = 1;
                if (cleanScope === 'week') {
                    try {
                        const sumRows = await query(
                            `SELECT COALESCE(SUM(amount), 0) AS total FROM arena_coin_events WHERE user_id = ? AND created_at >= ?`,
                            [userId, weekStartIso]
                        );
                        weekCoins = Number((sumRows && sumRows[0] && sumRows[0].total) || 0);
                        const rankRows = await query(
                            `SELECT COUNT(*) AS c FROM (
                                SELECT e.user_id, COALESCE(SUM(e.amount), 0) AS total
                                FROM arena_coin_events e
                                JOIN arena_profiles p ON p.user_id = e.user_id
                                LEFT JOIN users u ON u.id = e.user_id
                                WHERE e.created_at >= ? AND (u.role IS NULL OR u.role NOT IN ('admin', 'superadmin'))
                                GROUP BY e.user_id
                             ) w WHERE w.total > ? OR (w.total = ? AND w.user_id < ?)`,
                            [weekStartIso, weekCoins, weekCoins, userId]
                        );
                        rank = Number((rankRows && rankRows[0] && rankRows[0].c) || 0) + 1;
                    } catch (e) {
                        info(`[arena] viewer weekly rank skipped: ${e.message}`);
                    }
                } else if (cleanScope === 'collectors') {
                    const owned = indexSummary(pets).owned;
                    try {
                        const rankRows = await query(
                            `SELECT COUNT(*) AS c FROM (
                                SELECT p.user_id, p.lifetime_coins,
                                       (SELECT COUNT(DISTINCT ap.creature_id) FROM arena_pets ap WHERE ap.user_id = p.user_id) AS pet_count
                                FROM arena_profiles p
                                LEFT JOIN users u ON u.id = p.user_id
                                WHERE (u.role IS NULL OR u.role NOT IN ('admin', 'superadmin'))
                             ) c WHERE c.pet_count > ? OR (c.pet_count = ? AND (c.lifetime_coins > ? OR (c.lifetime_coins = ? AND c.user_id < ?)))`,
                            [owned, owned, profile.lifetimeCoins, profile.lifetimeCoins, userId]
                        );
                        rank = Number((rankRows && rankRows[0] && rankRows[0].c) || 0) + 1;
                    } catch (e) {
                        info(`[arena] viewer collector rank skipped: ${e.message}`);
                    }
                } else {
                    try {
                        const rankRows = await query(
                            `SELECT COUNT(*) AS c FROM arena_profiles p
                             LEFT JOIN users u ON u.id = p.user_id
                             WHERE (u.role IS NULL OR u.role NOT IN ('admin', 'superadmin'))
                               AND (p.lifetime_coins > ? OR (p.lifetime_coins = ? AND p.user_id < ?))`,
                            [profile.lifetimeCoins, profile.lifetimeCoins, userId]
                        );
                        rank = Number((rankRows && rankRows[0] && rankRows[0].c) || 0) + 1;
                    } catch (e) {
                        info(`[arena] viewer rank skipped: ${e.message}`);
                    }
                }
                const idx = indexSummary(pets);
                viewer = {
                    rank,
                    userId: Number(userId),
                    displayName: identity.displayName,
                    coins: cleanScope === 'week' ? weekCoins : profile.lifetimeCoins,
                    lifetimeCoins: profile.lifetimeCoins,
                    ...(cleanScope === 'week' ? { weekCoins } : {}),
                    level: profile.rankedFloor,
                    detectedLevel: profile.rankedFloor,
                    topPet: topPetOf(pets),
                    luckStreak: profile.luckStreak,
                    index: { owned: idx.owned, total: idx.total },
                    isViewer: true
                };
            }
        }

        return {
            scope: cleanScope,
            weekStart: cleanScope === 'week' ? weekStartIso : null,
            count: entries.length,
            rows: entries,
            viewer,
            updatedAt: now().toISOString()
        };
    }

    // ------------------------------------------------------------------ feed
    async function feed({ limit = 24 } = {}) {
        const n = clamp(parseInt(limit, 10) || 24, 1, 50);
        let rows = [];
        try {
            rows = await query(
                `SELECT r.id, r.user_id, r.creature_id, r.rarity, r.variant, r.base_odds, r.created_at,
                        COALESCE(NULLIF(u.display_name, ''), NULLIF(u.name, ''), SUBSTRING_INDEX(u.email, '@', 1), 'Learner') AS display_name
                 FROM arena_rolls r
                 LEFT JOIN users u ON u.id = r.user_id
                 WHERE r.rarity IN ('mythic', 'ancient', 'celestial', 'ultra', 'secret')
                 ORDER BY r.id DESC LIMIT ?`,
                [n]
            );
        } catch (e) {
            info(`[arena] feed skipped: ${e.message}`);
            rows = [];
        }
        const items = (rows || [])
            .map((row) => {
                const creature = catalog.creatureById(row.creature_id);
                if (!creature) return null;
                const rarity = catalog.rarityOf(row.rarity) || catalog.rarityOf(creature.rarity);
                const isSecret = rarity.key === 'secret';
                const displayName = publicDisplayName(displayNameFrom(row));
                return {
                    id: Number(row.id),
                    userId: Number(row.user_id),
                    displayName,
                    creatureId: creature.id,
                    name: creature.name,
                    rarity: rarity.key,
                    rarityName: rarity.name,
                    variant: row.variant === 'prismatic' ? 'prismatic' : 'normal',
                    baseOdds: Number(row.base_odds || rarity.baseOdds),
                    baseOneIn: catalog.formatOneIn(Number(row.base_odds || rarity.baseOdds)),
                    isSecret,
                    announcement: isSecret
                        ? `${displayName} pulled ${creature.name} — ${catalog.formatOneIn(rarity.baseOdds)}!`
                        : null,
                    art: creature.art,
                    createdAt: row.created_at || null
                };
            })
            .filter(Boolean);
        return { items };
    }

    return {
        ensureProfile,
        petsFor,
        squadFrom,
        squadIncome,
        questionContext,
        clearOutgrownForLevel,
        ackMove,
        resolveLevel,
        detectLevel,
        recordAnswer,
        summaryFor,
        me,
        roll,
        merge,
        fuse,
        leaderboard,
        feed,
        nextMoveFor
    };
}

module.exports = createArena;
module.exports.resolveLevel = resolveLevel;
module.exports.detectLevel = detectLevel;
module.exports.TRACK_BANDS = TRACK_BANDS;
module.exports.TRACK_LABELS = TRACK_LABELS;
module.exports.INDEX_MILESTONES = INDEX_MILESTONES;
module.exports.LUCK_CAP = LUCK_CAP;
