'use strict';

/**
 * Session engine: plans a focus list, serves one question at a time, grades
 * deterministically from the bank's answer key, updates mastery and schedules
 * reviews.
 *
 * Phase 1 has no model in the loop — by design. The graded loop, mastery maths
 * and rewards must be correct and fast before an LLM is allowed near it. The
 * engine's response shapes already match what the AI will later decorate
 * (`say`, `script`, `mood`), so Phase 3 only adds fields.
 */

const mastery = require('./mastery');
const { leaksAnswer } = require('./session-ai');
const veeSkill = require('./vee-teaching-skill');
const toolDefs = require('./vee-tools');
const { runVeeAgent } = require('./vee-agent');
const createArena = require('./arena');
const { reviewPassMark } = require('./outline');
const readingLevel = require('./reading-level');
const objectiveFit = require('./objective-fit');

const TRACK_FALLBACK = 'math.g8';

/**
 * The lesson writer uses the product's model with reasoning off.
 *
 * A reasoning model's thinking is not content: the stream stayed silent for
 * about a hundred seconds and then the whole reply landed at once. Luna can be
 * told `effort: 'none'`, so the lesson is written as it streams instead of being
 * thought about first.
 */
const LESSON_MODEL = String(process.env.VEELEARN_LESSON_MODEL || '').trim() || 'anthropic/claude-haiku-5.5';
const LESSON_REASONING = /^(openai\/gpt-6-luna|anthropic\/claude-haiku)/i.test(LESSON_MODEL) ? { effort: 'none' } : null;

/** A unit review is at most six questions, taken once; 4 of 6 passes. */
const REVIEW_MAX_QUESTIONS = 6;
const REVIEW_DUE_QUESTIONS = 5;

function reviewNeedFor(item) {
    // Every unit review is six distinct cards, whatever an older outline stored.
    return REVIEW_MAX_QUESTIONS;
}

function reviewPassMarkFor(item) {
    return reviewPassMark(reviewNeedFor(item));
}

function inactiveNextMove() {
    return { outgrown: false, fromLevel: null, toLevel: null, message: '', cta: null };
}

function fallbackArenaOutcome(correct, questionLevel) {
    return {
        coinsEarned: 0,
        totalCoins: 0,
        lifetimeCoins: 0,
        luckStreak: 0,
        luckMultiplier: 1,
        ranked: true,
        practiceOnly: false,
        reason: null,
        questionLevel: questionLevel == null ? null : questionLevel,
        rankedFloor: 1,
        levelFit: 'at',
        outgrown: false,
        nextMove: inactiveNextMove(),
        odds: null,
        rollAvailable: !!correct
    };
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

/**
 * The hint ladder for one card: the authored hints first, then the first
 * concrete steps of the authored method. "Look again at what the question is
 * asking" is not a hint — every rung names something the learner can do next.
 * The final solution step is never added, because that is the answer.
 */
function hintLadder(raw) {
    const out = [];
    const push = (text) => {
        const line = String(text == null ? '' : text)
            .replace(/\s+/g, ' ')
            .trim();
        if (!line || leaksAnswer(line, raw)) return;
        if (out.some((hint) => hint.toLowerCase() === line.toLowerCase())) return;
        out.push(line);
    };
    for (const hint of parseJson(raw && raw.hints, [])) push(hint);
    const steps = parseJson(raw && raw.solution_steps, [])
        .map((step) =>
            String(step == null ? '' : step)
                .replace(/\s+/g, ' ')
                .trim()
        )
        .filter(Boolean);
    const usable = steps.slice(0, Math.max(0, steps.length - 1));
    for (const step of usable) {
        if (out.length >= 3) break;
        push(`${out.length ? 'Next step' : 'Start with this step'}: ${step}`);
    }
    return out;
}

/**
 * Some replies arrive as drafted sentences with word counts ("..." (11) = 26)
 * because the model did its arithmetic out loud. When that pattern shows up,
 * keep the finished sentences and drop the working.
 */
/**
 * A vague unit can make the model think out loud instead of teaching: "The user
 * wants me to teach…", "Let me plan the lesson". None of that belongs in front
 * of a learner, so it is removed here — line by line, keeping every real lesson
 * section instead of only the last paragraph (a lesson with worked examples has
 * many). A heading always counts as lesson text.
 */
const PLANNING_TELL =
    /(the user wants|the user is asking|the user asked|the learner wants|i need to teach|i should teach|i should interpret|given the ambiguity|the safest approach is|that actually makes sense|the most sensible interpretation|as an ai|these instructions|this prompt|the instructions say|word count|let me (?:think|plan|write|draft|work out))/i;

/**
 * A model that answers by quoting the brief back ("Structure plan: …", then the
 * template's own sentences) has not written a lesson. These lines are the brief's
 * words, never the learner's, so the whole paragraph is dropped.
 */
const BRIEF_ECHO =
    /(named in one line|two to four short paragraphs|state the example in its own sentence|slightly harder example worked the same way|the mistake learners usually make here|teach from the unit material|never use one of this unit|draw a picture with a small github-style|finish every sentence, every step|shape it exactly like this|the outline material covers|structure plan:|the final task gives)/i;

/** Lines that open with a note addressed to nobody but the model. */
const PLANNING_LEAD =
    /^(the user|the learner|i need to|i should|i'll|i will now|let me|we need to|okay,?\s+(?:so|let)|hmm\b|wait\b|given the ambiguity|the most sensible|plan:|draft:|outline of the lesson|thinking:)/i;

/** A friendly preamble a model adds before the lesson actually starts. */
const LESSON_PREAMBLE = /^(sure\b|certainly\b|of course\b|here(?:'s| is)\b|absolutely\b|great\b|okay\b|alright\b)/i;

function cleanLesson(text, opts) {
    let raw = String(text || '').trim();
    if (!raw) return '';

    // Chain-of-thought blocks a reasoning model may print into the content.
    raw = raw
        .replace(/<(?:thinking|thought|reasoning|scratchpad)>[\s\S]*?<\/(?:thinking|thought|reasoning|scratchpad)>/gi, ' ')
        .replace(/^\s*(?:thinking|planning|reasoning|analysis|scratchpad)\s*:[^\n]*(?:\n(?!\s*\n)[^\n]*)*/i, ' ')
        .trim();
    if (!raw) return '';

    const lines = raw.split(/\r?\n/);
    const kept = [];
    let dropping = false;
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            dropping = false;
            kept.push('');
            continue;
        }
        // A section heading is always the learner's text.
        if (/^#{1,4}\s/.test(trimmed)) {
            dropping = false;
            kept.push(trimmed);
            continue;
        }
        if (dropping) continue; // rest of the planning paragraph
        const meta =
            PLANNING_TELL.test(trimmed) ||
            BRIEF_ECHO.test(trimmed) ||
            (PLANNING_LEAD.test(trimmed) && /\b(i|me|we|the user|the learner)\b/i.test(trimmed.slice(0, 40)));
        if (meta) {
            dropping = true;
            continue;
        }
        kept.push(trimmed);
    }

    // A one-line greeting before the first heading is not part of the lesson.
    const firstHeading = kept.findIndex((l) => /^#{1,4}\s/.test(l));
    if (firstHeading > 0) {
        const before = kept.slice(0, firstHeading).filter(Boolean);
        if (before.length <= 2 && before.every((l) => LESSON_PREAMBLE.test(l) || PLANNING_TELL.test(l))) {
            kept.splice(0, firstHeading);
        }
    }

    let out = kept
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    // The brief asks for the lesson to start at its first heading, so anything
    // before one is not the lesson: it is the brief quoted back, or a plan.
    const heading = out.search(/^#{2,3}\s+\S/m);
    if (heading > 0) out = out.slice(heading).trim();
    else if (heading < 0 && opts && opts.requireHeading) return '';
    return out.length >= 40 ? out : '';
}

function stripDrafting(text) {
    const raw = String(text || '');
    const quoted = raw.match(/"([^"]{8,})"\s*\(\d+\)/g) || [];
    if (quoted.length < 2) return raw;
    const kept = quoted
        .map((m) => m.replace(/"\s*\(\d+\)$/, '').replace(/^"/, '').trim())
        .filter(Boolean);
    return kept.length ? kept.join(' ') : raw;
}

function createSessionEngine({ query, qbank, log, chatStream, impact, visualJobs, agentStreamChat, arena: injectedArena } = {}) {
    const info = (log && log.info) || (() => {});
    const arena = injectedArena || createArena({ query, log });

    // One pack per skill: the lesson the learner reads and the questions written
    // from it. Cached by (skill, mastery level), so a reload or a second learner
    // re-reads the same pack instead of paying for it again.
    const packs = require('./unit-pack')({
        query,
        log,
        chatStream,
        clean: cleanLesson,
        visualJobs,
        agentStreamChat
    });

    /** The learner's mastery level for one skill — the pack's cache key. */
    async function learnerLevelFor(userId, skillId) {
        try {
            const rows = await query('SELECT level FROM skill_mastery WHERE user_id = ? AND skill_id = ? LIMIT 1', [
                userId,
                skillId
            ]);
            return Number((rows[0] && rows[0].level) || 0);
        } catch (_) {
            return 0;
        }
    }

    /** A course skill practises its own pack; anything else uses the shared bank. */
    function isCourseSkill(item) {
        return /^course\./.test(String((item && item.skill_code) || ''));
    }

    /** The mastery a unit has to reach before it closes: 3 of 4 dots. */
    const GATE_LEVEL = 3;

    // ---------------------------------------------------------------- rewards
    /**
     * Award XP/gems through the existing ledger so the sidebar, store and
     * achievements all keep working. Idempotent by event_key.
     */
    async function award(userId, eventKey, reward) {
        const xp = reward.xp || 0;
        const gems = reward.gems || 0;
        let inserted = false;
        try {
            const res = await query(
                'INSERT IGNORE INTO user_xp_events (user_id, event_key, xp, gems) VALUES (?, ?, ?, ?)',
                [userId, String(eventKey).slice(0, 191), xp, gems]
            );
            const header = Array.isArray(res) ? res[0] : res;
            inserted = (header?.affectedRows || 0) > 0;
        } catch (e) {
            info(`[session] award skipped: ${e.message}`);
            return { xpAwarded: 0, gemsAwarded: 0 };
        }
        if (!inserted) return { xpAwarded: 0, gemsAwarded: 0 };

        try {
            await query(
                `UPDATE users SET xp = COALESCE(xp,0) + ?, gems = COALESCE(gems,0) + ?,
                        lifetime_gems = COALESCE(lifetime_gems,0) + ?
                 WHERE id = ?`,
                [xp, gems, gems, userId]
            );
        } catch (e) {
            // lifetime_gems may not exist on very old databases.
            await query('UPDATE users SET xp = COALESCE(xp,0) + ?, gems = COALESCE(gems,0) + ? WHERE id = ?', [
                xp,
                gems,
                userId
            ]);
        }
        return { xpAwarded: xp, gemsAwarded: gems };
    }

    async function rewardTotals(userId) {
        const rows = await query('SELECT xp, gems FROM users WHERE id = ? LIMIT 1', [userId]);
        return { xp: Number(rows[0]?.xp || 0), gems: Number(rows[0]?.gems || 0) };
    }

    // -------------------------------------------------------------- planning
    async function resolveTrack(userId, requested) {
        const wanted = String(requested || '').trim();
        if (wanted) {
            const known = await query('SELECT track FROM skills WHERE track = ? LIMIT 1', [wanted]);
            if (known.length) return wanted;
        }

        const last = await query(
            `SELECT s.track
             FROM sessions se
             JOIN session_focus_items f ON f.session_id = se.id
             JOIN skills s ON s.id = f.skill_id
             WHERE se.user_id = ? AND s.track IS NOT NULL AND s.track <> 'course'
             ORDER BY se.id DESC LIMIT 1`,
            [userId]
        );
        if (last.length && last[0].track) return last[0].track;

        try {
            const prof = await query('SELECT prefs FROM user_learning_profile WHERE user_id = ? LIMIT 1', [userId]);
            const prefs = parseJson(prof[0]?.prefs, {}) || {};
            const grade = parseInt(prefs.declared_grade, 10);
            if (!Number.isNaN(grade)) {
                if (grade <= 8) return 'math.g8';
                if (grade <= 10) return 'algebra1';
                if (grade <= 12) return 'sat.math';
            }
        } catch (_) {
            /* prefs column may be missing */
        }
        return TRACK_FALLBACK;
    }

    /**
     * Focus list: due reviews first, then the weakest unlocked skills, with
     * prerequisites respected. Pure SQL + rules, so it is instant.
     */
    async function planFocus(userId, { track, minutes }) {
        const items = mastery.itemsForMinutes(minutes);
        const skills = await qbank.listSkills(track);
        if (!skills.length) return [];

        const masteryRows = await query(
            'SELECT skill_id, p, level, ease, last_seen FROM skill_mastery WHERE user_id = ?',
            [userId]
        );
        const mById = new Map(masteryRows.map((r) => [Number(r.skill_id), r]));

        // Due reviews: at most one per session, five questions.
        const dueRows = await query(
            `SELECT r.skill_id
             FROM review_queue r
             JOIN skills s ON s.id = r.skill_id
             WHERE r.user_id = ? AND s.track = ? AND r.due_at <= NOW()
             ORDER BY r.due_at ASC LIMIT 1`,
            [userId, track]
        );
        const dueIds = dueRows.map((r) => Number(r.skill_id));

        const byId = new Map(skills.map((s) => [Number(s.id), s]));
        const levelOf = (id) => Number(mById.get(Number(id))?.level || 0);

        // Never plan a focus item we cannot serve. A stale or empty pool must not
        // dead-end a session, so fall back to the unfiltered list.
        let servable = null;
        try {
            const pool = await query('SELECT DISTINCT skill_id FROM skill_pool WHERE live_count > 0');
            if (pool.length) servable = new Set(pool.map((r) => Number(r.skill_id)));
        } catch (_) {
            servable = null;
        }
        const canServe = (id) => !servable || servable.has(Number(id));

        const plan = [];
        for (const id of dueIds) {
            const s = byId.get(id);
            if (s && canServe(id) && plan.length < items) plan.push({ skill: s, isReview: true });
        }

        const candidates = skills
            .filter((s) => !dueIds.includes(Number(s.id)))
            .filter((s) => canServe(s.id))
            .filter((s) => {
                const pre = s.prereq_id ? byId.get(Number(s.prereq_id)) : null;
                if (!pre) return true;
                return levelOf(pre.id) >= 1;
            })
            .sort((a, b) => {
                const la = levelOf(a.id);
                const lb = levelOf(b.id);
                if (la !== lb) return la - lb;
                return Number(a.order_index || 0) - Number(b.order_index || 0);
            });

        for (const s of candidates) {
            if (plan.length >= items) break;
            plan.push({ skill: s, isReview: false });
        }

        // Everything mastered and nothing due: recycle the highest-order skills.
        if (!plan.length) {
            for (const s of skills.slice(-items)) plan.push({ skill: s, isReview: true });
        }

        return plan.map((p) => {
            const m = mById.get(Number(p.skill.id));
            return {
                skillId: Number(p.skill.id),
                skill: p.skill,
                isReview: p.isReview,
                targetDots: p.isReview ? REVIEW_DUE_QUESTIONS : Math.min(4, Number(p.skill.dot_target || 2)),
                passMark: p.isReview ? reviewPassMark(REVIEW_DUE_QUESTIONS) : null,
                level: Number(m?.level || 0),
                startTier: Math.min(4, Math.max(1, Number(m?.level || 0) + 1))
            };
        });
    }

    // ---------------------------------------------------------------- session
    async function sessionRow(userId, sessionId) {
        const rows = await query(
            `SELECT id, user_id, course_id, mode, minutes, goal_text, status, item_index,
                    xp_awarded, gems_awarded, started_at, ended_at, last_active_at,
                    turn_buffer, sprint, rating, elapsed_s
             FROM sessions WHERE id = ? AND user_id = ? LIMIT 1`,
            [sessionId, userId]
        );
        return rows[0] || null;
    }

    // A gap longer than this is a break, not work: nothing is charged for it.
    // `elapsed_s` used to be wall-clock time since `started_at`, so a session
    // picked up an hour (or a day) later was already over before it painted: the
    // timer hit zero, the page called /end and the learner was shown the summary
    // of a session they had not touched. Time away is not time worked, but a few
    // minutes thinking about a card is.
    const CLOCK_GAP_CAP = 600;

    /**
     * Move the session clock forward by the time since the last touch, capped.
     * A learner reading a lesson for ten minutes is not charged ten minutes, and
     * nobody is charged for the hours the tab was closed.
     */
    async function touch(session, { reread = true } = {}) {
        if (!session || session.status !== 'active') return session;
        try {
            await query(
                `UPDATE sessions
                 SET elapsed_s = COALESCE(elapsed_s, 0) +
                     CASE WHEN CAST(EXTRACT(EPOCH FROM (NOW() - last_active_at)) AS INTEGER) BETWEEN 0 AND ?
                          THEN CAST(EXTRACT(EPOCH FROM (NOW() - last_active_at)) AS INTEGER)
                          ELSE 0 END,
                     last_active_at = NOW()
                 WHERE id = ? AND status = 'active'`,
                [CLOCK_GAP_CAP, session.id]
            );
            if (reread) {
                const rows = await query('SELECT elapsed_s FROM sessions WHERE id = ? LIMIT 1', [session.id]);
                const fresh = Number(rows && rows[0] ? rows[0].elapsed_s : NaN);
                if (Number.isFinite(fresh)) session.elapsed_s = fresh;
            }
        } catch (e) {
            info(`[session] clock skipped: ${e.message}`);
        }
        return session;
    }

    async function focusItems(sessionId) {
        return query(
            `SELECT f.id, f.session_id, f.skill_id, f.ord, f.is_review, f.target_dots, f.pass_mark, f.status,
                    f.correct_count, f.attempts, f.question_ids, f.review_pool, f.review_used_ids, f.frame_md, f.unit_index, f.unit_label, f.current_question_id, f.started_at, f.completed_at,
                    s.name AS skill_name, s.code AS skill_code, s.track, s.intro_md, s.grade_band
             FROM session_focus_items f
             JOIN skills s ON s.id = f.skill_id
             WHERE f.session_id = ?
             ORDER BY f.ord ASC`,
            [sessionId]
        );
    }

    /** A review waits until every skill in its unit is done. */
    function reviewBlocked(item, items) {
        if (!item || !Number(item.is_review)) return false;
        return items.some(
            (row) =>
                !Number(row.is_review) &&
                Number(row.unit_index || 0) === Number(item.unit_index || 0) &&
                row.status !== 'done'
        );
    }

    function currentItem(items, index) {
        const open = items.filter((i) => i.status === 'active' || i.status === 'pending');
        const active = open.find((i) => i.status === 'active');
        if (active && !reviewBlocked(active, items)) return active;
        // Walk the plan in the order the creator drew it. A ready review is only
        // current when it is the next open row, never by scanning ahead: skipping
        // to a later unit's review was why a fresh session opened at the end.
        for (const row of open) {
            if (!reviewBlocked(row, items)) return row;
        }
        // Blocked reviews only happen when their unit is already out of order; never
        // leave the learner without a card when work is still open.
        if (open.length) return open[0];
        const byIndex = items[Number(index)];
        return byIndex && byIndex.status !== 'deferred' ? byIndex : null;
    }

    async function mapFor(userId, track) {
        const skills = await qbank.listSkills(track || null);
        const rows = await query('SELECT skill_id, p, level FROM skill_mastery WHERE user_id = ?', [userId]);
        const mById = new Map(rows.map((r) => [Number(r.skill_id), r]));
        const byTrack = new Map();
        for (const s of skills) {
            const t = s.track;
            if (!byTrack.has(t)) byTrack.set(t, []);
            const m = mById.get(Number(s.id));
            const level = Number(m?.level || 0);
            byTrack.get(t).push({
                id: Number(s.id),
                code: s.code,
                name: s.name,
                level,
                dots: mastery.dots(level),
                dotTarget: Number(s.dot_target || 2)
            });
        }
        const out = [];
        for (const [t, list] of byTrack.entries()) {
            const avg = list.length ? list.reduce((sum, s) => sum + s.level, 0) / (list.length * 4) : 0;
            out.push({ track: t, percent: Math.round(avg * 100), skills: list });
        }
        return out;
    }

    /**
     * "Where I am" for a course session: only this course's plan, grouped by
     * its own units. The old panel called mapFor(userId, 'course'), which is
     * every course skill on the site at once — that is why a limits lesson
     * showed Zeta, C3 plants and integration by parts side by side.
     */
    function courseSessionMap(items, levelById, { courseId, courseTitle, currentItemId }) {
        const units = [];
        const byKey = new Map();
        let done = 0;
        for (const row of items) {
            const unitIndex = Number(row.unit_index || 0);
            const key = String(unitIndex);
            const label = String(row.unit_label || '').trim() || (unitIndex ? `Unit ${unitIndex}` : 'This course');
            let unit = byKey.get(key);
            if (!unit) {
                unit = { index: unitIndex, label, items: [], done: 0, total: 0, current: false };
                byKey.set(key, unit);
                units.push(unit);
            }
            const level = levelById.get(Number(row.skill_id)) || 0;
            const isDone = row.status === 'done';
            const isCurrent = currentItemId != null && Number(row.id) === currentItemId;
            if (isDone) {
                done += 1;
                unit.done += 1;
            }
            unit.total += 1;
            if (isCurrent) unit.current = true;
            unit.items.push({
                id: Number(row.id),
                name: row.skill_name,
                isReview: !!Number(row.is_review),
                level,
                dots: mastery.dots(level),
                status: row.status,
                current: isCurrent
            });
        }
        const total = items.length;
        return {
            scope: 'course',
            courseId,
            title: courseTitle || 'This course',
            percent: total ? Math.round((done / total) * 100) : 0,
            done,
            total,
            units
        };
    }

    /**
     * The card the learner is about to see — always a real one.
     *
     * Course units no longer arrive with questions written ahead of time. When a
     * unit has nothing servable, the AI writes its questions at this exact moment
     * and they are stored, so the next visit is instant.
     */
    const ensuring = new Map();

    /**
     * A review needs six distinct cards drawn from every skill in its unit.
     * The pool is rebuilt from the live bank for those skills, filtered so each
     * card tests the skill's own objective, preferring cards this learner has
     * not answered yet. When there are not enough unanswered cards, the model
     * writes fresh ones from the skill's own lesson and grade band.
     *
     * `write: false` does the fast bank-only pass and never waits on the model,
     * so `/answer` can hand the verdict back immediately while `write: true`
     * runs in the background.
     */
    const toppingUp = new Map();

    function gradeBandForItem(item, course) {
        return readingLevel.resolveGradeBand({
            skillGradeBand: item && item.grade_band,
            courseGradeLevel: course ? course.grade_level : null,
            track: item && item.track,
            courseTitle: course ? course.title : '',
            courseDescription: course ? course.description : '',
            unitLabel: item && item.unit_label,
            skillName: item && item.skill_name
        });
    }

    function reviewSkillContexts(item, rows, course) {
        const genericReview = !/^course\./.test(String(item.skill_code || ''));
        const source = genericReview
            ? [
                  {
                      skill_id: item.skill_id,
                      skill_name: item.skill_name,
                      frame_md: item.frame_md,
                      intro_md: item.intro_md,
                      unit_label: item.unit_label,
                      grade_band: item.grade_band,
                      track: item.track
                  }
              ]
            : (rows || []).filter(
                  (row) => !Number(row.is_review) && Number(row.unit_index || 0) === Number(item.unit_index || 0)
              );
        const seen = new Set();
        const out = [];
        for (const row of source) {
            const skillId = Number(row.skill_id);
            if (!skillId || seen.has(skillId)) continue;
            seen.add(skillId);
            const name = String(row.skill_name || row.name || item.skill_name || 'this skill');
            const frameMd = String(row.frame_md || item.frame_md || '');
            const introMd = String(row.intro_md || '');
            const gradeBand = readingLevel.resolveGradeBand({
                skillGradeBand: row.grade_band,
                courseGradeLevel: course ? course.grade_level : null,
                track: row.track || item.track,
                courseTitle: course ? course.title : '',
                courseDescription: course ? course.description : '',
                unitLabel: row.unit_label || item.unit_label,
                skillName: name
            });
            const objective = objectiveFit.objectiveOf({ skillName: name, lessonMd: introMd, frameMd, gradeBand });
            out.push({
                skillId,
                name,
                frameMd,
                introMd,
                unitLabel: row.unit_label || item.unit_label || '',
                gradeBand,
                objective
            });
        }
        return out;
    }

    async function topUpReviewPool(item, items, userId, { write = true } = {}) {
        const need = reviewNeedFor(item);
        const used = new Set(parseJson(item.review_used_ids, []).map(Number).filter(Boolean));
        const key = `${item.id}|${used.size}|${write ? 'w' : 'b'}`;
        const running = toppingUp.get(key);
        if (running) return running;

        const work = (async () => {
            const rows = items && items.length ? items : await focusItems(item.session_id);
            const contexts = reviewSkillContexts(item, rows, null);
            if (!contexts.length) return [];
            const skills = contexts.map((c) => c.skillId);
            const ctxById = new Map(contexts.map((c) => [c.skillId, c]));

            let answered = new Set();
            try {
                const arows = await query('SELECT DISTINCT question_id FROM practice_attempts WHERE user_id = ?', [userId]);
                answered = new Set((arows || []).map((r) => Number(r.question_id)).filter(Boolean));
            } catch (_) {
                answered = new Set();
            }

            const fresh = [];
            const answeredCandidates = [];
            const marks = skills.map(() => '?').join(', ');
            try {
                const bankRows = await query(
                    `SELECT id, skill_id, stem FROM qbank_items
                     WHERE skill_id IN (${marks}) AND live = TRUE
                     ORDER BY tier ASC, calibration_p DESC, id ASC LIMIT 120`,
                    skills
                );
                for (const row of bankRows || []) {
                    const id = Number(row.id);
                    if (!id || used.has(id) || fresh.includes(id) || answeredCandidates.includes(id)) continue;
                    const ctx = ctxById.get(Number(row.skill_id));
                    if (!ctx) continue;
                    if (!objectiveFit.questionFitsObjective({ stem: row.stem }, ctx)) continue;
                    if (answered.has(id)) answeredCandidates.push(id);
                    else fresh.push(id);
                }
            } catch (e) {
                info(`[session] review bank top-up skipped: ${e.message}`);
            }

            // Not enough unseen cards: write fresh ones from the same skills,
            // unit frame and grade band. Only `write: true` waits on the model.
            if (write && fresh.length < need) {
                try {
                    const writer = impact || require('./creator-impact')({ query, log });
                    if (writer && typeof writer.generateQuestionsForSkill === 'function') {
                        for (let round = 0; round < 2 && fresh.length < need; round += 1) {
                            for (const ctx of contexts) {
                                if (fresh.length >= need) break;
                                const avoid = [...new Set([...used, ...fresh, ...answeredCandidates])].slice(0, 10);
                                const made = await writer.generateQuestionsForSkill(ctx.skillId, {
                                    count: Math.max(4, need - fresh.length + 1),
                                    avoid,
                                    gradeBand: ctx.gradeBand,
                                    unitLabel: ctx.unitLabel,
                                    scope: ctx.frameMd || ctx.introMd,
                                    frameMd: ctx.frameMd || ctx.introMd,
                                    skillName: ctx.name,
                                    objective: ctx.objective
                                });
                                for (const rawId of made || []) {
                                    const n = Number(rawId);
                                    if (!n || used.has(n) || fresh.includes(n) || answeredCandidates.includes(n)) continue;
                                    let raw = null;
                                    try {
                                        raw = await qbank.getRaw(n);
                                    } catch (_) {
                                        raw = null;
                                    }
                                    if (!raw || !objectiveFit.questionFitsObjective(raw, ctx)) continue;
                                    fresh.push(n);
                                    if (fresh.length >= need) break;
                                }
                            }
                        }
                    }
                } catch (e) {
                    info(`[session] review question writing skipped: ${e.message}`);
                }
            }

            const pool = [...fresh, ...answeredCandidates].slice(0, 60);
            if (write) {
                try {
                    await query('UPDATE session_focus_items SET review_pool = ? WHERE id = ?', [
                        JSON.stringify(pool),
                        item.id
                    ]);
                    item.review_pool = JSON.stringify(pool);
                } catch (e) {
                    info(`[session] review pool save skipped: ${e.message}`);
                }
            }
            return pool;
        })();

        toppingUp.set(key, work);
        if (write) {
            const forget = () => {
                if (toppingUp.get(key) === work) toppingUp.delete(key);
            };
            work.then(
                () => setTimeout(forget, 5000),
                () => setTimeout(forget, 5000)
            );
        } else {
            // The bank-only pass must see cards written by a background top-up
            // that finishes a moment later, so it is not kept for five seconds.
            const clear = () => {
                if (toppingUp.get(key) === work) toppingUp.delete(key);
            };
            work.then(clear, clear);
        }
        // A failed top-up must not break the review: the bank pass still plays.
        return work.catch((e) => {
            info(`[session] review top-up failed: ${e.message}`);
            return [];
        });
    }

    /** Start review preparation without making the learner wait on it. */
    function prefetchReview(item, items, userId) {
        if (!item || !Number(item.is_review)) return;
        Promise.resolve(topUpReviewPool(item, items, userId, { write: true })).catch(() => {});
    }

    /**
     * A non-review card that does not test the item's objective is never graded.
     * Find a fitting card without waiting on a model call; a course unit with no
     * cached card starts its refill in the background and the client polls state.
     */
    async function replacementCardFor(item, userId, { gradeBand, fitCtx, seen, raw } = {}) {
        const fits = (candidate) => !!candidate && objectiveFit.questionFitsObjective(candidate, fitCtx);
        const skip = seen instanceof Set ? seen : new Set(seen || []);
        const ids = parseJson(item.question_ids, []).map(Number).filter(Boolean);
        for (const id of ids) {
            if (!id || skip.has(id)) continue;
            const candidate = await qbank.getRaw(id);
            if (fits(candidate)) return candidate;
        }
        if (isCourseSkill(item)) {
            let learnerLevel = 0;
            try {
                learnerLevel = await learnerLevelFor(userId, item.skill_id);
            } catch (_) {
                learnerLevel = 0;
            }
            let packIds = [];
            try {
                if (typeof packs.cachedQuestions === 'function') {
                    packIds = await packs.cachedQuestions(item.skill_id, learnerLevel, gradeBand);
                }
            } catch (_) {
                packIds = [];
            }
            for (const id of packIds || []) {
                const n = Number(id);
                if (!n || skip.has(n)) continue;
                const candidate = await qbank.getRaw(n);
                if (fits(candidate)) return candidate;
            }
            refillCourseQuestions(item, userId, learnerLevel, { gradeBand });
            return null;
        }
        const tier = Math.min(4, Number((raw && raw.tier) || 1) + 1);
        let candidate = await qbank.pick({ skillId: item.skill_id, tier, userId });
        if (candidate && (skip.has(Number(candidate.id)) || !fits(candidate))) candidate = null;
        if (!candidate) {
            candidate = await qbank.pickUnserved({ skillId: item.skill_id, exclude: [...skip] });
            if (candidate && !fits(candidate)) candidate = null;
        }
        return candidate;
    }

    /**
     * Remember the card the learner is on. Every later turn (ask, board, teach)
     * describes *this* card; `question_ids` is the list the unit has served, so
     * grading accepts every card that was put on screen.
     *
     * Recording both belongs here, not at each caller: a pack card once went on
     * screen without joining `question_ids`, so answering it returned 409.
     */
    async function serve(raw, item) {
        const id = Number(raw.id);
        const served = [...new Set([...parseJson(item.question_ids, []).map(Number).filter(Boolean), id])];
        try {
            await query('UPDATE session_focus_items SET question_ids = ?, current_question_id = ? WHERE id = ?', [
                JSON.stringify(served),
                id,
                item.id
            ]);
            item.question_ids = JSON.stringify(served);
            item.current_question_id = id;
        } catch (e) {
            info(`[session] current card skipped: ${e.message}`);
        }
        return qbank.toCard(raw);
    }

    function fitContextFor(item, gradeBand) {
        const objective = objectiveFit.objectiveOf({
            skillName: item && item.skill_name,
            lessonMd: item && item.intro_md,
            frameMd: item && item.frame_md,
            gradeBand
        });
        return {
            skillName: item && item.skill_name,
            frameMd: (item && (item.frame_md || item.intro_md)) || '',
            lessonMd: (item && item.intro_md) || '',
            gradeBand,
            objective
        };
    }

    const refilling = new Map();
    function refillCourseQuestions(item, userId, learnerLevel, { gradeBand = null, count = 3 } = {}) {
        const key = Number(item.skill_id);
        const running = refilling.get(key);
        if (running) return running;
        const band = gradeBand != null ? gradeBand : gradeBandForItem(item, null);
        const work = (async () => {
            try {
                const made = await packs.moreQuestions({
                    skillId: item.skill_id,
                    learnerLevel,
                    title: item.skill_name,
                    scope: item.frame_md || item.intro_md || '',
                    unitLabel: item.unit_label || '',
                    targetTier: Math.min(4, Math.max(2, Number(item.target_dots || 3))),
                    gradeBand: band,
                    count,
                    force: true
                });
                return (made || []).map(Number).filter(Boolean);
            } catch (e) {
                info(`[session] course question refill skipped: ${e.message}`);
                return [];
            }
        })();
        refilling.set(key, work);
        const forget = () => setTimeout(() => refilling.delete(key), 5000);
        work.then(forget, forget);
        return work;
    }

    async function ensureQuestion(item, userId, course = null) {
        const ids = parseJson(item.question_ids, []).map(Number).filter(Boolean);
        const currentId = Number(item.current_question_id);
        const gradeBand = gradeBandForItem(item, course);
        const fitCtx = fitContextFor(item, gradeBand);
        const fits = (raw) => !!raw && objectiveFit.questionFitsObjective(raw, fitCtx);
        if (ids.includes(currentId)) {
            const current = await qbank.getRaw(currentId);
            if (fits(current)) return qbank.toCard(current);
        }
        if (ids.length && !Number(item.is_review)) {
            // The list is the unit's own questions, not a record of what was asked,
            // so resuming a unit lands on a card the learner has not answered yet.
            // Returning the last entry re-asked the question they had just done.
            let asked = new Set();
            try {
                const rows = await query(
                    'SELECT DISTINCT question_id FROM practice_attempts WHERE user_id = ? AND session_id = ?',
                    [userId, item.session_id]
                );
                asked = new Set(rows.map((r) => Number(r.question_id)).filter(Boolean));
            } catch (_) {
                asked = new Set();
            }
            for (const nextId of ids.filter((id) => !asked.has(Number(id)))) {
                const raw = await qbank.getRaw(nextId);
                // A seeded card that tests a different objective is never served.
                if (fits(raw)) return serve(raw, item);
            }
        }
        // A course skill practises its own pack: the cards written from the lesson
        // the learner just read, easiest first. The shared bank is never mixed in.
        if (!Number(item.is_review) && isCourseSkill(item)) {
            try {
                const learnerLevel = await learnerLevelFor(userId, item.skill_id);
                const packOpts = {
                    skillId: item.skill_id,
                    learnerLevel,
                    title: item.skill_name,
                    scope: item.frame_md || item.intro_md || '',
                    unitLabel: item.unit_label || '',
                    targetTier: Math.min(4, Math.max(2, Number(item.target_dots || 3))),
                    gradeBand
                };
                let seen = new Set();
                try {
                    const rows = await query(
                        'SELECT DISTINCT question_id FROM practice_attempts WHERE user_id = ? AND session_id = ?',
                        [userId, item.session_id]
                    );
                    seen = new Set(rows.map((r) => Number(r.question_id)).filter(Boolean));
                } catch (_) {
                    seen = new Set();
                }
                const pickFrom = async (list) => {
                    for (const rawId of list || []) {
                        const id = Number(rawId);
                        if (!id || seen.has(id)) continue;
                        const raw = await qbank.getRaw(id);
                        if (fits(raw)) return raw;
                    }
                    return null;
                };
                let packIds = await packs.ensureQuestions(packOpts);
                let pickedRaw = await pickFrom(packIds);
                if (!pickedRaw) {
                    const pending = refilling.get(Number(item.skill_id));
                    if (pending) {
                        await pending;
                        if (typeof packs.cachedQuestions === 'function') {
                            packIds = await packs.cachedQuestions(item.skill_id, learnerLevel, gradeBand);
                        }
                        pickedRaw = await pickFrom(packIds);
                    }
                }
                if (!pickedRaw) {
                    const made = await refillCourseQuestions(item, userId, learnerLevel, { gradeBand });
                    pickedRaw = await pickFrom(made);
                    if (!pickedRaw && typeof packs.cachedQuestions === 'function') {
                        const again = await packs.cachedQuestions(item.skill_id, learnerLevel, gradeBand);
                        pickedRaw = await pickFrom(again);
                    }
                }
                if (pickedRaw) return serve(pickedRaw, item);
                return null;
            } catch (e) {
                info(`[session] unit pack skipped: ${e.message}`);
                return null;
            }
        }
        // A review walks its pool once: six distinct cards, never repeating one
        // already served in this attempt or in a previous retake. State loading
        // stays bank-only: fresh cards are written in the background, never while
        // the learner waits on GET /api/session/:id.
        if (Number(item.is_review)) {
            prefetchReview(item, null, userId);
            const pool = await topUpReviewPool(item, null, userId, { write: false });
            const used = new Set(parseJson(item.review_used_ids, []).map(Number).filter(Boolean));
            const served = ids.map(Number);
            const open = (id) => !served.includes(Number(id)) && !used.has(Number(id)) && Number(id) !== currentId;
            const freshId = pool.find(open);
            if (freshId) {
                const raw = await qbank.getRaw(freshId);
                if (raw) return serve(raw, item);
            }
            return null;
        }

        let picked = await qbank.pickUnserved({ skillId: item.skill_id, exclude: [] });
        if (picked && !fits(picked)) picked = null;
        if (!picked) picked = await qbank.pick({ skillId: item.skill_id, tier: 1, userId });
        if (picked && !fits(picked)) picked = null;
        if (!picked) {
            try {
                // Prefetch and the first render can race; one call per skill is enough.
                let pending = ensuring.get(Number(item.skill_id));
                if (!pending) {
                    const onDemand = impact || require('./creator-impact')({ query, log });
                    pending = onDemand.ensureQuestionsForSkill(item.skill_id, { gradeBand }).finally(() => {
                        setTimeout(() => ensuring.delete(Number(item.skill_id)), 5000);
                    });
                    ensuring.set(Number(item.skill_id), pending);
                }
                const made = await pending;
                if (made && made.length) {
                    for (const id of made) {
                        const raw = await qbank.getRaw(id);
                        if (fits(raw)) {
                            picked = raw;
                            break;
                        }
                    }
                }
            } catch (err) {
                info(`[session] on-demand questions skipped: ${err.message}`);
            }
        }
        if (!picked) return null;

        return serve(picked, item);
    }

    /** A readable summary of a bank diagram, for prompts that only read text. */
    function describeVisual(visual) {
        if (!visual || typeof visual !== 'object') return '';
        const bits = [];
        for (const key of ['alt', 'caption', 'description', 'title', 'label']) {
            if (visual[key]) bits.push(String(visual[key]));
        }
        if (!bits.length && typeof visual.svg === 'string') {
            const texts = (visual.svg.match(/<text[^>]*>([^<]{2,140})<\/text>/gi) || [])
                .slice(0, 8)
                .map((t) => t.replace(/<[^>]+>/g, '').trim())
                .filter(Boolean);
            if (texts.length) bits.push(texts.join(' / '));
        }
        if (visual.type) bits.unshift(String(visual.type));
        return bits.join(' · ').slice(0, 400);
    }

    /** The bank's diagram as something the vision model can actually look at. */
    function visualImage(visual) {
        if (!visual || typeof visual !== 'object') return null;
        const raw = visual.image || visual.image_url || visual.url || visual.src;
        if (typeof raw === 'string' && /^data:image\//.test(raw)) return raw;
        if (typeof raw === 'string' && /^https?:\/\//.test(raw)) return raw;
        if (typeof visual.svg === 'string' && /^\s*<svg/i.test(visual.svg)) {
            return 'data:image/svg+xml;base64,' + Buffer.from(visual.svg).toString('base64');
        }
        return null;
    }

    /**
     * The learning section for the current unit, or an answer about the card on
     * screen — both streamed token by token.
     *
     * A lesson is the unit's pack (`unit-pack.js`): the model writes its own
     * teaching from the outline's syllabus, with three to six worked examples
     * ending at the difficulty of the practice cards, and the questions are
     * written from that same lesson. An ask is a teaching turn about the card the
     * learner is looking at (`current_question_id`), not a three-sentence caption.
     */
    async function teach(
        userId,
        sessionId,
        { onDelta, onBlock, onBlockDelta, onVisualEvent, question, askMode, fresh, scope } = {}
    ) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        await touch(session);
        const items = await focusItems(sessionId);
        const item = currentItem(items, session.item_index);
        if (!item) return { error: 409, message: 'That session has no current unit' };

        const [rows, courseRows] = await Promise.all([
            query('SELECT name, intro_md, misconceptions, grade_band FROM skills WHERE id = ? LIMIT 1', [item.skill_id]),
            session.course_id != null
                ? query('SELECT id, title, grade_level, description FROM courses WHERE id = ? LIMIT 1', [session.course_id]).catch(
                      () => []
                  )
                : Promise.resolve([])
        ]);
        const courseRow = courseRows && courseRows[0] ? courseRows[0] : null;
        // The focus item carries the unit's own words; the skill intro is the fallback.
        const unitText = String(item.frame_md || (rows[0] && rows[0].intro_md) || '')
            .replace(/\r\n/g, '\n')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        let misconceptions = [];
        try {
            const raw = rows[0] && rows[0].misconceptions;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            misconceptions = Array.isArray(parsed) ? parsed.filter(Boolean).slice(0, 3) : [];
        } catch (_) {
            misconceptions = [];
        }
        const title = item.skill_name || (rows[0] && rows[0].name) || 'this unit';
        const frame = parseJson(session.turn_buffer, null);
        const gradeBand = readingLevel.resolveGradeBand({
            skillGradeBand: (rows[0] && rows[0].grade_band) || item.grade_band,
            courseGradeLevel: courseRow ? courseRow.grade_level : null,
            track: item.track,
            courseTitle: courseRow ? courseRow.title : frame && frame.title,
            courseDescription: courseRow ? courseRow.description : '',
            unitLabel: item.unit_label,
            skillName: title
        });
        const readingRules = readingLevel.readingRules(gradeBand);
        const asked = String(question || '').trim().slice(0, 400);
        // An ask typed while the learner reads the lesson must not treat the prefetched
        // practice card as the card on screen: that card has not been opened yet.
        const askingFromLesson = String(scope || '') === 'lesson';
        const asksForDrawing = /(^|\s)(draw|sketch|plot|graph|diagram|simulate|simulation|visuali[sz]e|number line|picture)\b/i.test(asked);

        // Asking needs the card in front of the learner: without it Vee answered a
        // generic question about the unit and never saw what the learner was on.
        let cardBlock = '';
        let cardImage = null;
        let answeredCard = false;
        let onCard = null;
        let cardAnswer = '';
        try {
            // The card on screen is the card the learner is asking about.
            // `question_ids` is the list the unit has served, not a pointer: reading
            // its last entry meant Vee explained the previous question from the
            // second card onward, which is why "help me solve this" came back about
            // something else entirely.
            const qids = parseJson(item.question_ids, []);
            const currentId =
                Number(item.current_question_id || 0) || (qids.length ? Number(qids[qids.length - 1]) : 0);
            onCard = !askingFromLesson && currentId ? await qbank.getRaw(currentId) : null;
            if (onCard) {
                cardAnswer = String(onCard.answer == null ? '' : onCard.answer);
                const choices = parseJson(onCard.options, [])
                    .map((o) => `${o.k}. ${o.t}`)
                    .join('\n');
                const visual = parseJson(onCard.visual, null);
                let visualText = describeVisual(visual);
                // A diagram authored only as SVG has no alt text; hand the tutor the
                // geometry so it can still see what the learner is looking at.
                if (!visualText && visual && typeof visual.svg === 'string') {
                    visualText = ('inline svg: ' + visual.svg).replace(/\s+/g, ' ').slice(0, 600);
                }
                cardImage = visualImage(visual);
                cardBlock =
                    `The learner is looking at this question right now: ${String(onCard.stem || '').slice(0, 500)}\n` +
                    (choices ? `Choices:\n${choices.slice(0, 700)}\n` : '') +
                    (visualText ? `Its diagram shows: ${visualText}\n` : '') +
                    `This card is tier ${Number(onCard.tier) || 1} of 4.\n`;
                try {
                    const seen = await query(
                        `SELECT COUNT(*) AS attempts, MAX(correct) AS solved FROM practice_attempts
                         WHERE user_id = ? AND session_id = ? AND question_id = ?`,
                        [userId, sessionId, onCard.id]
                    );
                    answeredCard = Number(seen[0]?.solved) === 1 || Number(seen[0]?.attempts) >= 2;
                } catch (_) {
                    answeredCard = false;
                }
            }
        } catch (_) {
            cardBlock = '';
        }
        // A lesson is never the outline's brief read aloud. If the pack cannot be
        // written, say so plainly and keep the traps the unit was built around —
        // showing the brief's own instructions was worse than no lesson at all.
        const fallback = asked
            ? askingFromLesson
                ? `Here is a way to think about ${title}: write down what you know, name what you want to find, and apply the rule that links them one step at a time.`
                : `The card is asking you to use ${title} on the numbers it gives. Write down what it gives you, what it wants, and the rule that links them, then apply that rule one step at a time.`
            : [
                  `## ${title}`,
                  '',
                  'This lesson could not be written just now. Press **Explain it again** — the practice below still works on this skill.',
                  misconceptions.length ? '**Watch out for**' : '',
                  ...misconceptions.map((m) => `- ${m}`)
              ]
                  .filter((line) => line != null)
                  .join('\n')
                  .trim();

        const useTools = !!visualJobs;
        const toolFallback = () =>
            useTools ? { ok: true, text: fallback, blocks: toolDefs.blocksFromText(fallback), visuals: [], fallback: true } : { ok: true, text: fallback, fallback: true };
        if (!useTools && typeof chatStream !== 'function') return toolFallback();

        // How to write lives in the system message and what to teach lives in the
        // user message. A format template sitting in the same turn as the material
        // is what a model echoes back as a "Structure plan" instead of teaching.
        //
        // An ask is a teaching turn, not a search result: three sentences of general
        // fact was why "help me solve this problem" came back about velocity with a
        // question thrown back at the learner. It now works a twin example and then
        // applies it to the card — without naming the option until they have answered.
        const askCommon = [
            'Use the Socratic move where it helps: predict-then-check, compare two cases, or ask for the idea in their own words. When the learner asks you a direct question, answer it fully first.',
            'If the learner says they are confused or stuck, go one level simpler with a fresh, small example. Never repeat the same words louder.',
            'After a full solution, give one fresh parallel problem at the same level so they can show the idea stuck.',
            'Use the diagram rules below when a picture helps: shapes come only from a fenced diagram block, never from emojis or ASCII characters.',
            readingLevel.levelKind(gradeBand) === 'early'
                ? '80 to 200 words, with very short sentences a young child can follow. Use $...$ for math. Markdown tables are drawn for the learner; random code fences are not.'
                : '150 to 350 words. Use $...$ for math. Markdown tables are drawn for the learner; random code fences are not.',
            'Never end with a question back at the learner — they asked you, so answer them.',
            'Write only the words the learner should read: no planning, no counting words, no drafts in quotes, and never say what you are about to do.'
        ];
        const askPrefix = askingFromLesson
            ? [
                  "1. Answer the learner's question directly, in the first sentence.",
                  '2. Name the rule or method it needs, and why that rule applies here.',
                  '3. Work a complete example with small numbers, in numbered steps.',
                  '4. Connect the example back to the idea in the lesson. The learner is reading the lesson and has not opened a practice card, so never mention a card, choices or options.'
              ]
            : [
                  '1. Say what this card is asking for, in one sentence.',
                  '2. Name the rule or method it needs, and why that rule applies here.',
                  '3. Work a TWIN example — the same kind of question with different numbers — completely, in numbered steps.',
                  "4. Apply that method to the learner's card, step by step, up to the last step.",
                  answeredCard
                      ? '5. The learner has already answered this card, so you may now name the correct option and say why the tempting one is wrong.'
                      : '5. Do NOT name the correct option and never say "the answer is". Stop at the last step, so the learner makes the final call.',
                  askMode === 'step'
                      ? 'The learner asked for the next step only: go deeper on that one step, with a tiny example, and stop there.'
                      : '',
                  askMode === 'example'
                      ? 'The learner asked for a similar example: give one complete worked example, then one sentence connecting it to their card.'
                      : ''
              ];
        const askRules = !asked
            ? ''
            : ['Answer as a tutor, in this order:', ...askPrefix, ...askCommon].filter(Boolean).join('\n');
        // ---- ask: a teaching turn about the card on screen
        if (asked) {
            const brief = [
                `Course: ${(frame && frame.title) || 'a self-study course'}`,
                `Unit: ${title}`,
                unitText ? `Outline material for this unit:\n${unitText.slice(0, 4000)}` : '',
                misconceptions.length ? `Traps to correct:\n- ${misconceptions.join('\n- ')}` : '',
                cardBlock ? `The learner's card right now:\n${cardBlock}` : 'The learner is asking while reading the lesson, before the first card. Answer about the idea in the lesson.',
                `The learner asked: "${asked}"`
            ]
                .filter((line) => line != null && line !== '')
                .join('\n\n');

            if (useTools) {
                const askCommonTool = askCommon.map((line) =>
                    /fenced diagram block/.test(line)
                        ? 'When a picture, graph, simulation or interactive helps, call request_visual with a clear brief, size and placement; never write diagram JSON, canvas code or HTML yourself.'
                        : line
                );
                const askRulesTool = !asked
                    ? ''
                    : ['Answer as a tutor, in this order:', ...askPrefix, ...askCommonTool].filter(Boolean).join('\n');
                const toolAskSystem =
                    'You are Vee, the patient tutor character for a study app. You have a face and a name, and the learner can ask you anything while you teach. Teach in plain, warm prose. ' +
                    'Never mention that you are an AI or a model. ' +
                    'Your plain reply text is never shown to the learner: every heading, paragraph, equation and check must go through write_block, and every picture, graph or simulation through request_visual. ' +
                    'Write only the finished teaching: never your reasoning, plans, notes to yourself, or a restatement of the task.\n\n' +
                    askRulesTool +
                    '\n\n' +
                    (readingRules ? readingRules + '\n\n' : '') +
                    veeSkill.TEACHING_SKILL +
                    '\n\n' +
                    toolDefs.TOOL_GUIDE;
                const askContext = [brief, cardBlock].filter(Boolean).join('\n\n').slice(0, 6000);
                try {
                    const agentOut = await runVeeAgent({
                        messages: [
                            { role: 'system', content: toolAskSystem },
                            {
                                role: 'user',
                                content: cardImage
                                    ? [{ type: 'text', text: brief }, { type: 'image_url', image_url: { url: cardImage } }]
                                    : brief
                            }
                        ],
                        maxVisuals: 1,
                        maxRounds: 14,
                        budgetMs: 90000,
                        model: LESSON_MODEL,
                        onBlockDelta,
                        onBlock,
                        onVisual: async (spec) => {
                            const started = await visualJobs.start({
                                kind: spec.kind,
                                title: spec.title,
                                brief: spec.brief,
                                width: spec.width,
                                height: spec.height,
                                alt: spec.alt,
                                context: askContext,
                                leaksAnswer: !askingFromLesson && !!onCard && !answeredCard,
                                cardAnswer: !askingFromLesson && onCard && !answeredCard ? cardAnswer : ''
                            });
                            if (!started || !started.job) throw new Error('The visual builder did not start');
                            return { id: started.job.id, status: started.job.status || 'building' };
                        },
                        onVisualEvent,
                        streamChat: agentStreamChat,
                        log
                    });
                    if (agentOut && agentOut.ok && agentOut.blocks && agentOut.blocks.length) {
                        const blocks = agentOut.blocks.slice();
                        const visuals = Array.isArray(agentOut.visuals) ? agentOut.visuals.slice() : [];
                        // The prompt tells Haiku to request a visual when the learner asks to
                        // see or draw something. If it forgot, guarantee one here so the
                        // learner never gets a text-only non-answer to "draw this".
                        if (asksForDrawing && !visuals.length) {
                            try {
                                const started = await visualJobs.start({
                                    kind: /plot|graph|number line/i.test(asked) ? 'graph' : 'interactive',
                                    title: `Sketch: ${title}`.slice(0, 80),
                                    brief: `Draw a clear, responsive visual that answers this request: "${asked}". Keep it accurate to the card/lesson and interactive where useful.`,
                                    width: 720,
                                    height: 440,
                                    alt: `Visual explanation for: ${asked}`.slice(0, 300),
                                    context: askContext,
                                    leaksAnswer: !askingFromLesson && !!onCard && !answeredCard,
                                    cardAnswer: !askingFromLesson && onCard && !answeredCard ? cardAnswer : ''
                                });
                                if (started && started.job) {
                                    const last = blocks[blocks.length - 1];
                                    const afterId = last ? last.id : null;
                                    const id = `v_${Date.now().toString(36)}`;
                                    blocks.push({
                                        id,
                                        type: 'visual',
                                        visualId: started.job.id,
                                        kind: /plot|graph|number line/i.test(asked) ? 'graph' : 'interactive',
                                        title: `Sketch: ${title}`.slice(0, 80),
                                        width: 720,
                                        height: 440,
                                        alt: `Visual explanation for: ${asked}`.slice(0, 300),
                                        afterId
                                    });
                                    const event = {
                                        id,
                                        visualId: started.job.id,
                                        kind: /plot|graph|number line/i.test(asked) ? 'graph' : 'interactive',
                                        title: `Sketch: ${title}`.slice(0, 80),
                                        width: 720,
                                        height: 440,
                                        alt: `Visual explanation for: ${asked}`.slice(0, 300),
                                        where: afterId ? 'after_block' : 'here',
                                        afterId
                                    };
                                    visuals.push(event);
                                    if (typeof onVisualEvent === 'function') onVisualEvent(event);
                                }
                            } catch (e) {
                                info(`[session] draw fallback visual skipped: ${e.message}`);
                            }
                        }
                        return {
                            ok: true,
                            text: visuals.length ? toolDefs.blocksToMarkdown(blocks) : agentOut.text,
                            blocks,
                            visuals,
                            fallback: false
                        };
                    }
                } catch (e) {
                    info(`[session] ask tool loop fallback: ${e.message}`);
                }
                if (typeof chatStream !== 'function') return toolFallback();
            }

            let text = '';
            try {
                text = await chatStream(
                    [
                        {
                            role: 'system',
                            content:
                                'You are Vee, the patient tutor character for a study app. You have a face and a name, and the learner can ask you anything while you teach. Teach in plain, warm prose. ' +
                                'Never mention that you are an AI or a model. ' +
                                'Write only the finished words the learner reads: never your reasoning, plans, ' +
                                'notes to yourself, or a restatement of the task.\n\n' +
                                askRules +
                                '\n\n' +
                                (readingRules ? readingRules + '\n\n' : '') +
                                veeSkill.DIAGRAM_GUIDE
                        },
                        {
                            role: 'user',
                            content: cardImage
                                ? [{ type: 'text', text: brief }, { type: 'image_url', image_url: { url: cardImage } }]
                                : brief
                        }
                    ],
                    {
                        // An ask is teaching, not a caption: it works a twin example and
                        // then applies it to the card, so it needs room for the steps.
                        model: LESSON_MODEL,
                        reasoning: LESSON_REASONING || undefined,
                        max_tokens: 2200,
                        temperature: 0.4,
                        budgetMs: 90000,
                        onDelta
                    }
                );
            } catch (err) {
                info(`[session] ask fallback: ${err.message}`);
            }
            // An answer to a question need not start at a heading.
            const cleaned = stripDrafting(cleanLesson(String(text || '').trim()));
            // An ask is a teaching turn too: guarantee a drawable picture, like a lesson.
            const answer = cleaned ? veeSkill.ensureLessonDiagram(cleaned).text : '';
            if (!answer && useTools) return toolFallback();
            return { ok: true, text: answer || fallback, fallback: !text || !answer };
        }

        // ---- lesson: the pack's own teaching, written from the syllabus and cached.
        // The outline is the syllabus, not the script: the pack writes its own
        // lesson, with as many worked examples as the idea needs (at least three),
        // ending at the difficulty of the practice cards.
        const pack = await packs.lesson({
            skillId: item.skill_id,
            learnerLevel: await learnerLevelFor(userId, item.skill_id),
            title,
            scope: unitText,
            misconceptions,
            unitLabel: item.unit_label || '',
            courseTitle: (frame && frame.title) || '',
            gradeBand,
            targetTier: Math.min(4, Math.max(2, Number(item.target_dots || 3))),
            onDelta,
            onBlock,
            onBlockDelta,
            onVisualEvent,
            fresh: !!fresh
        });
        const lessonText = pack && pack.text ? String(pack.text) : '';
        if (lessonText) {
            return {
                ok: true,
                text: lessonText,
                blocks: pack.blocks || undefined,
                visuals: pack.visuals || undefined,
                fallback: false,
                cached: !!(pack && pack.cached)
            };
        }
        return toolFallback();
    }

    /** More time on the clock, without losing the plan. */
    async function extend(userId, sessionId, minutes) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        if (session.status !== 'active') return { error: 409, message: 'This session is not active' };
        await touch(session);
        const add = Math.max(1, Math.min(60, parseInt(minutes, 10) || 10));
        // `minutes` is the total allowance, so it has to clear the time already
        // worked first: adding ten minutes to an expired clock adds nothing.
        const base = Math.max(Number(session.minutes || 0), Math.ceil(Number(session.elapsed_s || 0) / 60));
        await query('UPDATE sessions SET minutes = ?, last_active_at = NOW() WHERE id = ?', [base + add, sessionId]);
        return { ok: true, added: add, state: await state(userId, sessionId) };
    }

    /**
     * Open a session exactly where it stopped: same plan, same cards, same counts.
     *
     * `?session=<id>` used to be sent to `/start` whenever the row was not active,
     * which built a brand new plan from the learner's default track — so "resume"
     * landed on an unrelated unit and the right/wrong history of the old session
     * was never shown. A finished or time-expired session is reopened here, with a
     * fresh stretch on the clock.
     */
    async function resume(userId, sessionId, { minutes } = {}) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        const add = Math.max(1, Math.min(60, parseInt(minutes, 10) || 10));
        await touch(session);

        const worked = Number(session.elapsed_s || 0);
        const allowed = Math.max(Number(session.minutes || 20) * 60, worked);
        const remaining = allowed - worked;

        if (session.status === 'completed') {
            // A session whose whole plan is done has nothing to reopen; keep its
            // ending and let the page show the summary instead of an empty card.
            const finishedItems = await focusItems(sessionId);
            const hasOpen = finishedItems.some((i) => i.status === 'pending' || i.status === 'active');
            if (!hasOpen) {
                const out = await state(userId, sessionId, { ensure: false });
                return out ? { ...out, resumed: true, finished: true } : { error: 404, message: 'Session not found' };
            }
            await query(
                "UPDATE sessions SET status = 'active', ended_at = NULL, minutes = ?, last_active_at = NOW() WHERE id = ?",
                [Math.ceil(worked / 60) + add, sessionId]
            );
            // The ending written last time described the previous stretch; the next
            // /end writes its own, so the stale summary must not follow the learner.
            try {
                await query('DELETE FROM session_summaries WHERE session_id = ?', [sessionId]);
            } catch (e) {
                info(`[session] stale summary kept: ${e.message}`);
            }
            await logEvent(sessionId, await nextSeq(sessionId), 'resume', null, null, { added: add, reopened: true });
        } else if (remaining <= 5) {
            // Still active but the clock is spent. Without this the page loaded an
            // already-zero timer and ended the session before the first card.
            await query('UPDATE sessions SET minutes = ?, last_active_at = NOW() WHERE id = ?', [
                Math.ceil(worked / 60) + add,
                sessionId
            ]);
            await logEvent(sessionId, await nextSeq(sessionId), 'resume', null, null, { added: add });
        }
        // A session with time left needs nothing: touch() already moved the clock.

        const out = await state(userId, sessionId);
        if (!out) return { error: 404, message: 'Session not found' };
        return { ...out, resumed: true };
    }

    async function state(userId, sessionId, { ensure = true } = {}) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return null;
        await touch(session);
        // A reopened session is running again: its previous ending is history, and
        // rendering it would put the learner straight back on the summary card.
        const [items, courseRows, summaryRows, masteryRows] = await Promise.all([
            focusItems(sessionId),
            session.course_id != null
                ? query('SELECT id, title, grade_level, description FROM courses WHERE id = ? LIMIT 1', [session.course_id]).catch(
                      () => []
                  )
                : Promise.resolve([]),
            session.status === 'completed'
                ? query('SELECT summary, next_step FROM session_summaries WHERE session_id = ? LIMIT 1', [sessionId])
                : Promise.resolve([]),
            query('SELECT skill_id, level FROM skill_mastery WHERE user_id = ?', [userId])
        ]);
        const course = courseRows && courseRows[0] ? courseRows[0] : null;
        const item = currentItem(items, session.item_index);
        const remainingMs = Math.max(0, Number(session.minutes || 20) * 60000 - Number(session.elapsed_s || 0) * 1000);

        let question = null;
        if (item && session.status === 'active' && ensure) {
            question = await ensureQuestion(item, userId, course);
        }

        const levelById = new Map(masteryRows.map((r) => [Number(r.skill_id), Number(r.level || 0)]));

        const done = items.filter((i) => i.status === 'done').length;
        const track = items[0]?.track || null;
        const frame = parseJson(session.turn_buffer, null);
        const courseId = session.course_id != null ? Number(session.course_id) : null;
        const courseTitle = frame && typeof frame === 'object' && frame.title ? String(frame.title) : '';
        const map =
            (courseId || track === 'course') && items.length
                ? courseSessionMap(items, levelById, {
                      courseId,
                      courseTitle,
                      currentItemId: item ? Number(item.id) : null
                  })
                : await mapFor(userId, track);

        let arenaSummary = null;
        try {
            const arenaSkillId = item
                ? question && question.skillId
                    ? Number(question.skillId)
                    : Number(item.skill_id)
                : null;
            arenaSummary = await arena.summaryFor(userId, {
                courseId,
                track: item && item.track ? item.track : track,
                skillId: arenaSkillId
            });
        } catch (e) {
            info(`[session] arena summary skipped: ${e.message}`);
            arenaSummary = null;
        }

        return {
            session: {
                id: Number(session.id),
                status: session.status,
                minutes: Number(session.minutes || 20),
                goal: session.goal_text || '',
                itemIndex: Number(session.item_index || 0),
                track,
                courseId,
                courseTitle,
                mode: session.mode || 'focus',
                remainingMs,
                elapsedMs: Number(session.elapsed_s || 0) * 1000,
                xpAwarded: Number(session.xp_awarded || 0),
                gemsAwarded: Number(session.gems_awarded || 0)
            },
            focus: items.map((i) => {
                const level = levelById.get(Number(i.skill_id)) || 0;
                return {
                    id: Number(i.id),
                    skillId: Number(i.skill_id),
                    name: i.skill_name,
                    code: i.skill_code,
                    ord: Number(i.ord),
                    status: i.status,
                    isReview: !!Number(i.is_review),
                    unitIndex: Number(i.unit_index || 0),
                    unitLabel: i.unit_label || '',
                    targetDots: Number(i.target_dots || 2),
                    poolSize: (parseJson(i.review_pool, []).length || parseJson(i.question_ids, []).length),
                    correctCount: Number(i.correct_count || 0),
                    dots: mastery.dots(level),
                    level,
                    // The gate the unit has to reach: a done row below it is not solid.
                    gate: GATE_LEVEL,
                    solid: level >= GATE_LEVEL
                };
            }),
            item: item
                ? {
                      id: Number(item.id),
                      skillId: Number(item.skill_id),
                      code: item.skill_code,
                      name: item.skill_name,
                      intro: item.intro_md || '',
                      isReview: !!Number(item.is_review),
                      unitIndex: Number(item.unit_index || 0),
                      targetDots: Number(item.target_dots || 2),
                      correctCount: Number(item.correct_count || 0),
                      attempts: Number(item.attempts || 0),
                      // A review stores how many questions it serves, not a dot target.
                      needed: Number(item.is_review)
                          ? reviewNeedFor(item)
                          : isCourseSkill(item)
                            ? Math.max(4, mastery.correctsNeeded(Number(item.target_dots || 3)))
                            : mastery.correctsNeeded(Number(item.target_dots || 2)),
                      passMark: Number(item.is_review) ? reviewPassMarkFor(item) : null,
                      gate: GATE_LEVEL,
                      currentQuestionId: Number(item.current_question_id || 0) || null,
                      dots: mastery.dots(levelById.get(Number(item.skill_id)) || 0)
                  }
                : null,
            question,
            course: frame,
            sprint: !!Number(session.sprint || 0),
            map,
            arena: arenaSummary,
            summary: summaryRows[0] ? { text: summaryRows[0].summary, nextStep: summaryRows[0].next_step } : null,
            progress: { done, total: items.length }
        };
    }

    async function start(userId, { minutes, track, courseId, intent, mode } = {}) {
        const startedAt = Date.now();
        const timings = {};
        const mins = mastery.clamp(minutes || 20, 5, 90);
        const wantCourse = courseId ? Number(courseId) : null;
        const wantSprint = String(mode || '') === 'sprint';

        // Reuse an in-flight session for the same course (or track) so a refresh
        // or a back-navigation never loses the plan.
        if (wantCourse) {
            const activeCourse = await query(
                "SELECT id FROM sessions WHERE user_id = ? AND status = 'active' AND course_id = ? ORDER BY id DESC LIMIT 1",
                [userId, wantCourse]
            );
            if (activeCourse.length) {
                const existing = await state(userId, activeCourse[0].id, { ensure: false });
                // Resume even when the current unit has not written its card yet:
                // the page prefetches it, and starting a second session would lose
                // the plan the learner already has.
                if (existing) return { ...existing, resumed: true };
            }
            // Ending a session does not throw away its plan. If the latest course
            // session still has open items (stopped mid-unit or mid-review), reopen
            // it with a fresh stretch on the clock instead of planning from Unit 1.
            const lastCourse = await query(
                "SELECT id, status FROM sessions WHERE user_id = ? AND course_id = ? ORDER BY id DESC LIMIT 1",
                [userId, wantCourse]
            );
            if (lastCourse.length && lastCourse[0].status !== 'active') {
                const lastId = Number(lastCourse[0].id);
                const lastItems = await focusItems(lastId);
                const hasOpen = lastItems.some((i) => i.status === 'pending' || i.status === 'active');
                if (hasOpen) {
                    const reopened = await resume(userId, lastId, { minutes: mins });
                    if (reopened && reopened.session) return reopened;
                }
            }
        }

        const chosenTrack = wantCourse ? null : await resolveTrack(userId, track);

        if (!wantCourse) {
            const activeRows = await query(
                `SELECT se.id FROM sessions se
                 JOIN session_focus_items f ON f.session_id = se.id
                 JOIN skills s ON s.id = f.skill_id
                 WHERE se.user_id = ? AND se.status = 'active' AND s.track = ?
                 ORDER BY se.id DESC LIMIT 1`,
                [userId, chosenTrack]
            );
            if (activeRows.length) {
                const existing = await state(userId, activeRows[0].id);
                if (existing && existing.question) return { ...existing, resumed: true };
            }
        }

        // Three planners, one shape. A course session follows the creator's
        // units (§15.2); a sprint follows the exam plan (§16.3); the default
        // stays the generic focus list.
        let plan = [];
        let courseFrame = null;
        let sprint = 0;
        if (wantCourse) {
            // One instance for the process: it holds the course ingest cache, so a
            // new session does not re-read and re-write the whole course.
            const planner = impact || require('./creator-impact')({ query, log });
            const planned = await planner.plan({ userId, courseId: wantCourse, minutes: mins });
            plan = planned.items;
            // A brand-new plan for a course the learner already worked in should
            // not hand back the skills their last finished session already closed.
            const prior = await query(
                "SELECT id FROM sessions WHERE user_id = ? AND course_id = ? AND status = 'completed' ORDER BY id DESC LIMIT 1",
                [userId, wantCourse]
            );
            if (prior.length && plan.length) {
                const doneRows = await query(
                    "SELECT skill_id FROM session_focus_items WHERE session_id = ? AND status = 'done'",
                    [prior[0].id]
                );
                if (doneRows.length) {
                    const closed = new Set(doneRows.map((r) => Number(r.skill_id)));
                    const left = plan.filter((p) => !closed.has(Number(p.skillId)));
                    if (left.length) plan = left;
                }
            }
            timings.plan = Date.now() - startedAt;
            courseFrame = {
                courseId: wantCourse,
                title: planned.course.title,
                readiness: planned.report.score,
                bankLed: planned.report.bankLed,
                units: planned.report.units
            };
        } else if (wantSprint) {
            const createPhase5 = require('./phase5');
            const planned = await createPhase5({ query, log }).sprintPlan({ userId });
            plan = planned.items || [];
            sprint = 1;
            if (!plan.length) plan = await planFocus(userId, { track: chosenTrack, minutes: mins });
        } else {
            plan = await planFocus(userId, { track: chosenTrack, minutes: mins });
        }
        if (!plan.length) {
            const err = new Error(
                wantCourse
                    ? 'This course has no practice questions yet — its creator needs to add quiz questions.'
                    : 'No practice material for this track yet'
            );
            err.status = 503;
            throw err;
        }

        const unitLabel = wantCourse && plan[0] && plan[0].unitLabel ? String(plan[0].unitLabel).slice(0, 150) : null;
        const goalText = wantCourse
            ? unitLabel || `Close ${plan.length} topic${plan.length === 1 ? '' : 's'} in this course`
            : wantSprint
              ? 'Six items to your exam'
              : mins <= 10
                ? 'Close two gaps'
                : mins <= 20
                  ? `Move ${Math.min(3, plan.length)} skills up a level`
                  : 'Half a unit';

        const sessionMode = wantCourse ? 'course' : wantSprint ? 'sprint' : 'focus';
        const inserted = await query(
            `INSERT INTO sessions (user_id, course_id, mode, intent_text, minutes, goal_text, status, item_index, sprint, turn_buffer)
             VALUES (?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)`,
            [
                userId,
                wantCourse || null,
                sessionMode,
                intent ? String(intent).slice(0, 500) : null,
                mins,
                goalText,
                sprint,
                courseFrame ? JSON.stringify(courseFrame) : null
            ]
        );
        timings.sessionRow = Date.now() - startedAt;
        const sessionId = inserted.insertId || (await latestSessionId(userId));
        if (!sessionId) throw new Error('Could not create session');

        for (let i = 0; i < plan.length; i += 1) {
            const p = plan[i];
            // A course unit can arrive with its creator's questions already chosen.
            const seeded = Array.isArray(p.questionIds) ? p.questionIds.filter(Boolean) : [];
            const q = seeded.length ? null : await qbank.pick({ skillId: p.skillId, tier: p.startTier || 1, userId });
            const frameDigest = p.frame && p.frame.digest ? String(p.frame.digest) : null;
            await query(
                `INSERT INTO session_focus_items
                    (session_id, skill_id, ord, is_review, target_dots, pass_mark, status, correct_count, attempts, question_ids, review_pool, frame_md, unit_index, unit_label)
                 VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?, ?, ?, ?)`,
                [
                    sessionId,
                    p.skillId,
                    i,
                    p.isReview ? 1 : 0,
                    p.isReview ? Math.min(REVIEW_MAX_QUESTIONS, Math.max(1, Number(p.targetDots || REVIEW_MAX_QUESTIONS))) : p.targetDots,
                    p.isReview ? Number(p.passMark || reviewPassMark(Math.min(REVIEW_MAX_QUESTIONS, Number(p.targetDots || REVIEW_MAX_QUESTIONS)))) : null,
                    JSON.stringify(p.isReview ? [] : seeded.length ? seeded.map(Number) : q ? [Number(q.id)] : []),
                    p.isReview && seeded.length ? JSON.stringify(seeded.map(Number)) : null,
                    frameDigest,
                    Number(p.unitIndex || 0),
                    p.unitLabel ? String(p.unitLabel).slice(0, 150) : null
                ]
            );
        }
        await logEvent(sessionId, 0, 'start', null, null, {
            track: chosenTrack,
            minutes: mins,
            mode: sessionMode,
            courseId: wantCourse || null
        });

        // No generation here: opening a session must not wait on the model.
        const fresh = await state(userId, sessionId, { ensure: false });
        timings.state = Date.now() - startedAt;
        return { ...fresh, resumed: false, timings };
    }

    async function latestSessionId(userId) {
        const rows = await query('SELECT id FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1', [userId]);
        return rows[0]?.id || null;
    }

    async function logEvent(sessionId, seq, kind, skillId, questionId, payload) {
        try {
            await query(
                'INSERT INTO session_events (session_id, seq, kind, skill_id, question_id, payload) VALUES (?, ?, ?, ?, ?, ?)',
                [
                    sessionId,
                    Number(seq) || 0,
                    kind,
                    skillId || null,
                    questionId || null,
                    payload ? JSON.stringify(payload).slice(0, 4000) : null
                ]
            );
        } catch (e) {
            info(`[session] event log skipped: ${e.message}`);
        }
    }

    async function nextSeq(sessionId) {
        const rows = await query('SELECT COALESCE(MAX(seq), 0) AS s FROM session_events WHERE session_id = ?', [sessionId]);
        return Number(rows[0]?.s || 0) + 1;
    }

    // ------------------------------------------------------------- mastery io
    async function applyMastery(userId, skillId, { correct, tier, assistance }) {
        // The mastery row and the review row are independent: read both at once, then
        // write both at once. Grading waits on this, so two round trips beat four.
        const [rows, reviewRows] = await Promise.all([
            query(
                'SELECT p, level, ease, seen, correct, last_seen FROM skill_mastery WHERE user_id = ? AND skill_id = ? LIMIT 1',
                [userId, skillId]
            ),
            query('SELECT id FROM review_queue WHERE user_id = ? AND skill_id = ? LIMIT 1', [
                userId,
                skillId
            ]).catch((e) => {
                info(`[session] review schedule skipped: ${e.message}`);
                return null;
            })
        ]);
        const before = rows[0] || { p: 0, level: 0, ease: 2.5, seen: 0, correct: 0 };
        const res = mastery.applyAttempt({ p: before.p, correct, tier, assistance });
        const levelAfter = mastery.levelFromP(res.p);
        const levelUp = levelAfter > Number(before.level || 0);

        // ---- review scheduling
        const review = mastery.nextReview({
            level: levelAfter,
            ease: Number(before.ease || 2.5),
            correct,
            reps: Number(before.seen || 0)
        });
        const dueAt = new Date(Date.now() + review.intervalDays * 86400000).toISOString();
        const verify = assistance >= 2 ? 1 : 0;

        const writes = [
            rows[0]
                ? query(
                      `UPDATE skill_mastery
                       SET p = ?, level = ?, seen = COALESCE(seen,0) + 1, correct = COALESCE(correct,0) + ?,
                           last_seen = NOW()${levelUp ? ', last_level_up_at = NOW()' : ''}
                       WHERE user_id = ? AND skill_id = ?`,
                      [res.p, levelAfter, correct ? 1 : 0, userId, skillId]
                  )
                : query(
                      `INSERT INTO skill_mastery (user_id, skill_id, p, level, ease, seen, correct, last_seen, last_level_up_at)
                       VALUES (?, ?, ?, ?, ?, 1, ?, NOW(), ?)`,
                      [userId, skillId, res.p, levelAfter, 2.5, correct ? 1 : 0, levelUp ? new Date().toISOString() : null]
                  )
        ];
        if (reviewRows !== null) {
            writes.push(
                (reviewRows.length
                    ? query(
                          'UPDATE review_queue SET due_at = ?, ease = ?, reps = ?, verify_independently = ? WHERE id = ?',
                          [dueAt, review.ease, review.reps, verify, reviewRows[0].id]
                      )
                    : query(
                          `INSERT INTO review_queue (user_id, skill_id, due_at, ease, reps, verify_independently)
                           VALUES (?, ?, ?, ?, ?, ?)`,
                          [userId, skillId, dueAt, review.ease, review.reps, verify]
                      )
                ).catch((e) => info(`[session] review schedule skipped: ${e.message}`))
            );
        }
        await Promise.all(writes);

        return {
            p: res.p,
            delta: res.delta,
            assistance: res.assistance,
            levelBefore: Number(before.level || 0),
            levelAfter,
            levelUp,
            dots: mastery.dots(levelAfter),
            nextReviewDays: review.intervalDays
        };
    }

    /** Skills whose review questions were answered wrong (latest attempt per card). */
    async function missedSkillsForReview(userId, sessionId, servedIds) {
        const ids = [...new Set((servedIds || []).map(Number).filter(Boolean))];
        if (!ids.length) return [];
        const marks = ids.map(() => '?').join(', ');
        let rows = [];
        try {
            rows = await query(
                `SELECT question_id, correct FROM practice_attempts
                 WHERE user_id = ? AND session_id = ? AND question_id IN (${marks})
                 ORDER BY id ASC`,
                [userId, sessionId, ...ids]
            );
        } catch (e) {
            info(`[session] review misses skipped: ${e.message}`);
            return [];
        }
        const latest = new Map();
        for (const row of rows || []) latest.set(Number(row.question_id), Number(row.correct) ? 1 : 0);
        const missedIds = [...latest.entries()].filter(([, ok]) => !ok).map(([id]) => id);
        if (!missedIds.length) return [];
        const qmarks = missedIds.map(() => '?').join(', ');
        let qrows = [];
        try {
            qrows = await query(`SELECT id, skill_id FROM qbank_items WHERE id IN (${qmarks})`, missedIds);
        } catch (_) {
            qrows = [];
        }
        const skillIds = [...new Set((qrows || []).map((r) => Number(r.skill_id)).filter(Boolean))];
        if (!skillIds.length) return [];
        const smarks = skillIds.map(() => '?').join(', ');
        let srows = [];
        try {
            srows = await query(`SELECT id, name FROM skills WHERE id IN (${smarks})`, skillIds);
        } catch (_) {
            srows = [];
        }
        const nameById = new Map((srows || []).map((r) => [Number(r.id), r.name]));
        return skillIds.map((id) => ({ skillId: id, name: nameById.get(id) || `Skill ${id}` }));
    }

    /** Missed review skills come back tomorrow; nothing else is reset. */
    async function scheduleMissedReviews(userId, missedSkills) {
        if (!missedSkills || !missedSkills.length) return;
        const dueAt = new Date(Date.now() + 86400000).toISOString();
        for (const skill of missedSkills) {
            try {
                const existing = await query('SELECT id FROM review_queue WHERE user_id = ? AND skill_id = ? LIMIT 1', [
                    userId,
                    skill.skillId
                ]);
                if (existing && existing.length) {
                    await query('UPDATE review_queue SET due_at = ?, reps = 0 WHERE id = ?', [dueAt, existing[0].id]);
                } else {
                    await query(
                        `INSERT INTO review_queue (user_id, skill_id, due_at, ease, reps, verify_independently)
                         VALUES (?, ?, ?, 2.5, 0, 0)`,
                        [userId, skill.skillId, dueAt]
                    );
                }
            } catch (e) {
                info(`[session] missed review schedule skipped: ${e.message}`);
            }
        }
    }

    // ----------------------------------------------------------------- answer
    async function answer(userId, sessionId, { itemId, questionId, answer, ms, hints } = {}) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        if (session.status !== 'active') return { error: 409, message: 'This session is not active' };

        // Everything grading reads is independent, so fetch it in one parallel batch
        // instead of a chain of round trips. The learner is waiting for the verdict.
        const questionKey = Number(questionId) || 0;
        const [, items, raw, priorRows, hintRows, attemptRows, courseRows] = await Promise.all([
            touch(session, { reread: false }),
            focusItems(sessionId),
            qbank.getRaw(questionId),
            query(
                'SELECT COUNT(*) AS c FROM practice_attempts WHERE user_id = ? AND session_id = ? AND question_id = ?',
                [userId, sessionId, questionKey]
            ),
            query(
                "SELECT COUNT(*) AS c FROM session_events WHERE session_id = ? AND kind = 'hint' AND question_id = ?",
                [sessionId, questionKey]
            ),
            query(
                'SELECT DISTINCT question_id FROM practice_attempts WHERE user_id = ? AND session_id = ?',
                [userId, sessionId]
            ),
            session.course_id != null
                ? query('SELECT id, title, grade_level, description FROM courses WHERE id = ? LIMIT 1', [
                      Number(session.course_id)
                  ]).catch(() => [])
                : Promise.resolve([])
        ]);
        const courseRow = courseRows && courseRows[0] ? courseRows[0] : null;
        const item = items.find((i) => Number(i.id) === Number(itemId));
        if (!item) return { error: 400, message: 'That focus item is not part of this session' };
        if (item.status !== 'pending' && item.status !== 'active') {
            return { error: 409, message: 'That focus item is already done' };
        }
        // A review item deliberately mixes the unit's skills, so its questions do not
        // have to belong to the review's own synthetic skill.
        if (!raw || (!Number(item.is_review) && Number(raw.skill_id) !== Number(item.skill_id))) {
            return { error: 400, message: 'Unknown question for this skill' };
        }
        const servedIds = parseJson(item.question_ids, []).map(Number).filter(Boolean);
        // The card on screen is always the one being asked, even in a session
        // opened before its id was added to the served list.
        const currentId = Number(item.current_question_id || 0);
        if (currentId && currentId === Number(raw.id) && !servedIds.includes(currentId)) {
            servedIds.push(currentId);
        }
        if (!servedIds.includes(Number(raw.id))) {
            return { error: 409, message: 'That question is not the one being asked' };
        }

        // A review is a short checkpoint: up to six distinct questions, one pass
        // each, 4 of 6 to pass. A course unit closes on mastery, not on a count of
        // easy corrects: four corrects at the unit's own difficulty *and* level 3
        // of 4. Three tier-1 answers used to finish a unit at 2/4 dots.
        const courseItem = isCourseSkill(item);
        const isReview = !!Number(item.is_review);
        const gateApplies = courseItem && !Number(item.is_review);
        const need = isReview
            ? reviewNeedFor(item)
            : courseItem
              ? Math.max(4, mastery.correctsNeeded(Number(item.target_dots || 3)))
              : mastery.correctsNeeded(Number(item.target_dots || 2));
        const passMark = isReview ? reviewPassMarkFor(item) : null;
        const gradeBand = gradeBandForItem(item, courseRow);
        const fitCtx = fitContextFor(item, gradeBand);
        const fits = (candidate) => !!candidate && objectiveFit.questionFitsObjective(candidate, fitCtx);

        // Never grade a card that tests a different objective (an old seeded card
        // or a session opened before this deploy). Reviews intentionally mix the
        // unit's skills, so only non-review items are checked here.
        if (!isReview && !fits(raw)) {
            const seen = new Set((attemptRows || []).map((r) => Number(r.question_id)).filter(Boolean));
            seen.add(Number(raw.id));
            const replacement = await replacementCardFor(item, userId, { gradeBand, fitCtx, seen, raw });
            let nextIds = servedIds;
            if (replacement) {
                nextIds = [...new Set([...servedIds, Number(replacement.id)])];
                await query(
                    `UPDATE session_focus_items
                     SET status = 'active', question_ids = ?, current_question_id = ?,
                         started_at = COALESCE(started_at, NOW())
                     WHERE id = ?`,
                    [JSON.stringify(nextIds), Number(replacement.id), item.id]
                );
                item.question_ids = JSON.stringify(nextIds);
                item.current_question_id = Number(replacement.id);
            } else {
                await query(
                    `UPDATE session_focus_items
                     SET status = 'active', current_question_id = NULL, started_at = COALESCE(started_at, NOW())
                     WHERE id = ?`,
                    [item.id]
                );
                item.current_question_id = null;
            }
            item.status = 'active';
            return {
                ok: true,
                replaced: true,
                stale: true,
                verdict: null,
                correct: null,
                next: 'more',
                generating: !replacement,
                question: replacement ? qbank.toCard(replacement) : null,
                item: {
                    id: Number(item.id),
                    skillId: Number(item.skill_id),
                    name: item.skill_name,
                    correctCount: Number(item.correct_count || 0),
                    attempts: Number(item.attempts || 0),
                    needed: need,
                    passMark,
                    done: false
                },
                message: 'That card did not match this lesson, so it was replaced without changing your progress.'
            };
        }

        const priorAttempts = Number(priorRows[0]?.c || 0);
        const hintsUsed = Math.max(Number(hintRows[0]?.c || 0), Math.min(3, Number(hints) || 0));
        // Hints count, and so does a retry: if this card was already answered, the
        // learner has seen an explanation, so the next correct is worth less.
        const assistance = hintsUsed >= 2 ? 2 : hintsUsed >= 1 || priorAttempts > 0 ? 1 : 0;

        const given = String(answer == null ? '' : answer).trim().toUpperCase().replace(/\s+/g, '');
        const expected = String(raw.answer || '').trim().toUpperCase().replace(/\s+/g, '');
        const correct = given !== '' && given === expected;

        // Cards the learner has actually answered in this session. `question_ids`
        // is the unit's own question list (an outline unit seeds three of them), so
        // it cannot be used to decide what was already served. The set was fetched
        // with the grading reads; this card joins it because it is being answered now.
        const answered = new Set((attemptRows || []).map((r) => Number(r.question_id)).filter(Boolean));
        answered.add(Number(raw.id));
        const answeredCards = async () => answered;

        // The next card on the unit's own list does not depend on mastery, so fetch
        // it while the attempt saves instead of after the verdict is ready.
        const nextPendingId =
            correct && !Number(item.is_review)
                ? parseJson(item.question_ids, [])
                      .map(Number)
                      .find((id) => id && !answered.has(id)) || null
                : null;

        // Save the attempt, update mastery, prefetch the next card and read the
        // arena level together; none of them waits on another.
        const [, m, prefetchedNext, arenaCtx] = await Promise.all([
            query(
                `INSERT INTO practice_attempts
                    (user_id, question_id, skill_id, session_id, correct, hints, assistance, ms_taken, answer_given)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [userId, raw.id, raw.skill_id, sessionId, correct ? 1 : 0, hintsUsed, assistance, Math.min(600000, Number(ms) || 0), given.slice(0, 64)]
            ),
            applyMastery(userId, raw.skill_id, { correct, tier: raw.tier, assistance }),
            nextPendingId ? qbank.getRaw(nextPendingId).catch(() => null) : Promise.resolve(null),
            arena
                .questionContext({
                    courseId: session.course_id != null ? Number(session.course_id) : null,
                    rawSkillId: raw.skill_id,
                    track: item.track || null
                })
                .catch((e) => {
                    info(`[session] arena level lookup skipped: ${e.message}`);
                    return { questionLevel: null, track: item.track || null };
                })
        ]);

        // ---- arena: streak, level gate, coins (server-authoritative)
        let arenaOutcome;
        try {
            arenaOutcome = await arena.recordAnswer(userId, {
                sessionId,
                questionId: raw.id,
                level: arenaCtx.questionLevel,
                correct,
                ms: Number(ms) || 0,
                hints: hintsUsed,
                track: item.track || null,
                courseId: session.course_id != null ? Number(session.course_id) : null
            });
        } catch (e) {
            info(`[session] arena record skipped: ${e.message}`);
            arenaOutcome = fallbackArenaOutcome(correct, arenaCtx.questionLevel);
        }
        // ---- item progression
        const correctCount = Number(item.correct_count || 0) + (correct ? 1 : 0);
        const attempts = Number(item.attempts || 0) + 1;

        let itemDone = correct && correctCount >= need && (!gateApplies || m.levelAfter >= GATE_LEVEL);

        let next = 'retry';
        let nextQuestion = null;
        let reviewResult = null;
        let generating = false;

        if (isReview) {
            // One pass per question: a wrong answer shows the solution and walks
            // on to the next distinct unserved review card. No retry, no re-ask.
            const usedIds = new Set(parseJson(item.review_used_ids, []).map(Number).filter(Boolean));
            const pool = await topUpReviewPool(item, items, userId, { write: false });
            const isOpen = (id) =>
                !servedIds.includes(Number(id)) && Number(id) !== Number(raw.id) && !usedIds.has(Number(id));
            const unserved = pool.filter(isOpen);
            if (unserved.length && attempts < need) {
                for (const id of unserved) {
                    const rawNext = await qbank.getRaw(id);
                    if (rawNext) {
                        nextQuestion = rawNext;
                        break;
                    }
                }
            }
            if (nextQuestion) {
                next = 'more';
                itemDone = false;
                if (pool.filter((id) => !usedIds.has(Number(id))).length <= need) prefetchReview(item, items, userId);
            } else if (attempts < need) {
                // The next card is not on disk yet: write it in the background and
                // hand the verdict back now. The client fetches state to pick it up.
                next = 'more';
                itemDone = false;
                generating = true;
                prefetchReview(item, items, userId);
            } else {
                itemDone = true;
                next = 'advance';
            }
            if (itemDone) {
                const passed = correctCount >= passMark;
                let missedSkills = [];
                if (!passed) {
                    missedSkills = await missedSkillsForReview(userId, sessionId, servedIds);
                    await scheduleMissedReviews(userId, missedSkills);
                }
                reviewResult = {
                    passed,
                    score: correctCount,
                    total: attempts,
                    needed: need,
                    passMark,
                    missedSkills
                };
                // A finished unit review must not leave a duplicate review card behind.
                try {
                    await query(
                        `UPDATE session_focus_items
                         SET status = 'done', completed_at = COALESCE(completed_at, NOW())
                         WHERE session_id = ? AND unit_index = ? AND is_review = 1 AND id <> ?
                           AND status IN ('pending', 'active')`,
                        [sessionId, Number(item.unit_index || 0), item.id]
                    );
                } catch (err) {
                    info(`[session] stale review cleanup skipped: ${err.message}`);
                }
                info(
                    `[session] unit ${Number(item.unit_index || 0)} review ${passed ? 'passed' : 'failed'} ${correctCount}/${attempts}`
                );
            }
        } else if (correct) {
            itemDone = correctCount >= need && (!gateApplies || m.levelAfter >= GATE_LEVEL);
            if (itemDone) {
                next = 'advance';
            } else {
                next = 'more';
                // Only the cards the learner actually answered are off the table, so
                // the unit keeps going for the three corrects it asks for instead of
                // closing as soon as its seeded list runs out.
                const seen = await answeredCards();
                const pending = parseJson(item.question_ids, [])
                    .map(Number)
                    .filter((id) => id && !seen.has(id));
                let nextRaw = null;
                for (const id of pending) {
                    const candidate = id === nextPendingId ? await prefetchedNext : await qbank.getRaw(id);
                    if (fits(candidate)) {
                        nextRaw = candidate;
                        break;
                    }
                }
                if (!nextRaw && courseItem) {
                    // A course skill draws only from its own lesson pack. Never wait
                    // on the model inside /answer: if no unseen pack card is ready,
                    // write more in the background and let state serve the next one.
                    let packIds = [];
                    try {
                        if (typeof packs.cachedQuestions === 'function') {
                            packIds = await packs.cachedQuestions(item.skill_id, m.levelAfter, gradeBand);
                        }
                    } catch (_) {
                        packIds = [];
                    }
                    for (const id of packIds || []) {
                        const n = Number(id);
                        if (!n || seen.has(n)) continue;
                        const candidate = await qbank.getRaw(n);
                        if (fits(candidate)) {
                            nextRaw = candidate;
                            break;
                        }
                    }
                    if (!nextRaw) {
                        refillCourseQuestions(item, userId, m.levelAfter, { gradeBand });
                        generating = true;
                    }
                } else if (!nextRaw) {
                    const tier = Math.min(4, Number(raw.tier) + 1);
                    nextRaw = await qbank.pick({ skillId: raw.skill_id, tier, userId });
                    if (nextRaw && (seen.has(Number(nextRaw.id)) || !fits(nextRaw))) nextRaw = null;
                    if (!nextRaw) {
                        nextRaw = await qbank.pickUnserved({ skillId: raw.skill_id, exclude: [...seen] });
                        if (nextRaw && !fits(nextRaw)) nextRaw = null;
                    }
                }
                // Only an empty skill ends the unit: never loop the same card at the
                // learner just because the plan's list was mistaken for served cards.
                // A course unit whose pack is being rewritten stays open for the new card.
                if (nextRaw) nextQuestion = nextRaw;
                else if (!generating) {
                    itemDone = true;
                    next = 'advance';
                }
            }
        } else if (priorAttempts > 0) {
            // Taught once already — hand back a variant one tier easier.
            next = 'variant';
            const variantRaw = await qbank.pick({
                skillId: raw.skill_id,
                tier: Math.max(1, Number(raw.tier) - 1),
                userId
            });
            const seen = await answeredCards();
            nextQuestion =
                variantRaw && Number(variantRaw.id) !== Number(raw.id) && !seen.has(Number(variantRaw.id)) && fits(variantRaw)
                    ? variantRaw
                    : null;
        }

        if (nextQuestion && !Number(item.is_review)) {
            const seenNow = await answeredCards();
            if (seenNow.has(Number(nextQuestion.id))) {
                // Never hand back a card this learner already answered.
                if (courseItem) {
                    nextQuestion = null;
                    if (!itemDone) {
                        generating = true;
                        next = 'more';
                        refillCourseQuestions(item, userId, m.levelAfter, { gradeBand });
                    }
                } else {
                    const alt = await qbank.pickUnserved({ skillId: raw.skill_id, exclude: [...seenNow] });
                    nextQuestion = alt && fits(alt) ? alt : null;
                }
            }
        }

        // The last skill in a unit just closed: prepare its review in the
        // background so the six cards are ready before the learner gets there.
        if (itemDone && !isReview) {
            const unitIndex = Number(item.unit_index || 0);
            const reviewRow = items.find(
                (row) => Number(row.is_review) && Number(row.unit_index || 0) === unitIndex && row.status !== 'done'
            );
            if (reviewRow) {
                const unitSkills = items.filter(
                    (row) => !Number(row.is_review) && Number(row.unit_index || 0) === unitIndex
                );
                const allDone = unitSkills.every((row) => Number(row.id) === Number(item.id) || row.status === 'done');
                if (allDone) prefetchReview(reviewRow, items, userId);
            }
        }
        const questionIds = nextQuestion
            ? [...new Set([...servedIds, Number(nextQuestion.id)])]
            : servedIds;

        // The item row, clock and event log are independent writes; the awards
        // run together too, and the totals SELECT must wait for both awards so
        // the response never reports pre-award XP or gems.
        const reward = { xpAwarded: 0, gemsAwarded: 0 };
        const itemReward = { xpAwarded: 0, gemsAwarded: 0 };
        const writes = Promise.all([
            query(
                `UPDATE session_focus_items
                 SET correct_count = ?, attempts = ?, status = ?, question_ids = ?, current_question_id = ?,
                     started_at = COALESCE(started_at, NOW()),
                     completed_at = ${itemDone ? 'NOW()' : 'completed_at'}
                 WHERE id = ?`,
                [
                    correctCount,
                    attempts,
                    itemDone ? 'done' : 'active',
                    JSON.stringify(questionIds),
                    nextQuestion ? Number(nextQuestion.id) : next === 'retry' ? Number(raw.id) : null,
                    item.id
                ]
            ),
            query(
                itemDone
                    ? 'UPDATE sessions SET item_index = item_index + 1, last_active_at = NOW() WHERE id = ?'
                    : 'UPDATE sessions SET last_active_at = NOW() WHERE id = ?',
                [sessionId]
            ),
            nextSeq(sessionId).then((seq) =>
                logEvent(sessionId, seq, 'answer', raw.skill_id, raw.id, {
                    correct,
                    tier: Number(raw.tier),
                    hints: hintsUsed,
                    assistance,
                    verdict: correct ? 'correct' : 'incorrect',
                    next
                })
            )
        ]);
        const awards = Promise.all([
            correct
                ? award(userId, `session:${sessionId}:q:${raw.id}`, mastery.REWARDS.correct).then((r) => {
                      reward.xpAwarded = r.xpAwarded;
                      reward.gemsAwarded = r.gemsAwarded;
                  })
                : Promise.resolve(),
            itemDone
                ? award(userId, `session:${sessionId}:item:${item.id}`, mastery.REWARDS.item).then((r) => {
                      itemReward.xpAwarded = r.xpAwarded;
                      itemReward.gemsAwarded = r.gemsAwarded;
                  })
                : Promise.resolve()
        ]);
        const [, totals] = await Promise.all([writes, awards.then(() => rewardTotals(userId))]);

        const selectedOption = parseJson(raw.options, []).find(
            (o) => String(o.k).toUpperCase() === given
        );

        const showSolution = !correct && (priorAttempts > 0 || isReview);
        const why = correct ? '' : qbank.whyFor(raw, given);
        const nextCard = nextQuestion ? qbank.toCard(nextQuestion) : null;
        const hintsForCard = hintLadder(raw);
        const arenaPayload = {
            coinsEarned: Number(arenaOutcome.coinsEarned || 0),
            totalCoins: Number(arenaOutcome.totalCoins || 0),
            lifetimeCoins: Number(arenaOutcome.lifetimeCoins || 0),
            luckStreak: Number(arenaOutcome.luckStreak || 0),
            luckMultiplier: Number(arenaOutcome.luckMultiplier || 1),
            rollAvailable: !!(arenaOutcome.ranked && correct),
            practiceOnly: !!arenaOutcome.practiceOnly,
            reason: arenaOutcome.reason || null,
            questionLevel: arenaOutcome.questionLevel == null ? null : Number(arenaOutcome.questionLevel),
            rankedFloor: Number(arenaOutcome.rankedFloor || 1),
            levelFit: arenaOutcome.levelFit || 'at',
            outgrown: !!arenaOutcome.outgrown,
            nextMove: arenaOutcome.nextMove || inactiveNextMove(),
            activeGate:
                arenaOutcome.outgrown &&
                arenaOutcome.questionLevel != null &&
                Number(arenaOutcome.questionLevel) < Number(arenaOutcome.rankedFloor || 1) &&
                arenaOutcome.nextMove &&
                arenaOutcome.nextMove.outgrown
                    ? arenaOutcome.nextMove
                    : null,
            odds: arenaOutcome.odds || null
        };

        return {
            ok: true,
            verdict: correct ? 'correct' : 'incorrect',
            correct,
            cardAttempts: priorAttempts + 1,
            // Released only now, never before grading:
            why: leaksAnswer(why, raw) ? '' : why,
            selected: selectedOption ? selectedOption.t : '',
            hint: correct
                ? ''
                : String(hintsForCard[Math.min(hintsUsed, Math.max(0, hintsForCard.length - 1))] || ''),
            solution: showSolution ? qbank.solutionFor(raw) : null,
            next,
            generating,
            question: nextCard,
            review: reviewResult,
            arena: arenaPayload,
            item: {
                id: Number(item.id),
                skillId: Number(raw.skill_id),
                name: item.skill_name,
                correctCount,
                attempts,
                needed: need,
                passMark,
                done: itemDone
            },
            trace: {
                need,
                passMark,
                correctCount,
                attempts,
                served: servedIds.length,
                reviewPool: parseJson(item.review_pool, []).length,
                itemDone
            },
            mastery: m,
            reward: {
                xp: reward.xpAwarded + itemReward.xpAwarded,
                gems: reward.gemsAwarded + itemReward.gemsAwarded
            },
            totals
        };
    }

    // ------------------------------------------------------------------- hint
    async function hint(userId, sessionId, { questionId } = {}) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        if (session.status !== 'active') return { error: 409, message: 'This session is not active' };
        await touch(session);

        const raw = await qbank.getRaw(questionId);
        if (!raw) return { error: 400, message: 'Unknown question' };

        const rows = await query(
            "SELECT COUNT(*) AS c FROM session_events WHERE session_id = ? AND kind = 'hint' AND question_id = ?",
            [sessionId, raw.id]
        );
        const used = Number(rows[0]?.c || 0);
        const hints = hintLadder(raw);
        if (used >= hints.length) {
            return { ok: true, hint: hints[hints.length - 1] || '', level: used, exhausted: true };
        }

        const seq = await nextSeq(sessionId);
        await logEvent(sessionId, seq, 'hint', raw.skill_id, raw.id, { level: used + 1 });

        return { ok: true, hint: hints[used], level: used + 1, exhausted: used + 1 >= hints.length };
    }

    // ------------------------------------------------------------------- skip
    async function skip(userId, sessionId, { itemId } = {}) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        await touch(session);
        const items = await focusItems(sessionId);
        const item = items.find((i) => Number(i.id) === Number(itemId));
        if (!item) return { error: 400, message: 'Unknown focus item' };

        await query("UPDATE session_focus_items SET status = 'deferred', current_question_id = NULL WHERE id = ?", [
            item.id
        ]);
        const seq = await nextSeq(sessionId);
        await logEvent(sessionId, seq, 'skip', item.skill_id, null, { itemId: Number(item.id) });
        await query('UPDATE sessions SET item_index = item_index + 1, last_active_at = NOW() WHERE id = ?', [sessionId]);

        const done = items.filter((i) => i.status === 'done').length;
        const pending = items.filter((i) => i.status === 'pending' || i.status === 'active').length - 1;
        return { ok: true, remaining: Math.max(0, pending), done, total: items.length, state: await state(userId, sessionId) };
    }

    /**
     * "Move on" after a second miss: serve a fresh card while the item stays
     * active. Never loops the same card; if nothing fresh exists the page refreshes.
     */
    async function moveOn(userId, sessionId, { itemId } = {}) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        if (session.status !== 'active') return { error: 409, message: 'This session is not active' };
        await touch(session);
        const items = await focusItems(sessionId);
        const item = items.find((i) => Number(i.id) === Number(itemId));
        if (!item) return { error: 400, message: 'Unknown focus item' };
        if (item.status !== 'pending' && item.status !== 'active') {
            return { error: 409, message: 'That focus item is already done' };
        }

        const servedIds = parseJson(item.question_ids, []).map(Number).filter(Boolean);
        const currentId = Number(item.current_question_id || 0);
        let seen = new Set();
        try {
            const rows = await query(
                'SELECT DISTINCT question_id FROM practice_attempts WHERE user_id = ? AND session_id = ?',
                [userId, sessionId]
            );
            seen = new Set(rows.map((r) => Number(r.question_id)).filter(Boolean));
        } catch (_) {
            seen = new Set();
        }

        let nextRaw = null;
        const gradeBand = gradeBandForItem(item, null);
        const fitCtx = fitContextFor(item, gradeBand);
        const fits = (candidate) => !!candidate && objectiveFit.questionFitsObjective(candidate, fitCtx);
        if (Number(item.is_review)) {
            const usedIds = new Set(parseJson(item.review_used_ids, []).map(Number).filter(Boolean));
            const pool = await topUpReviewPool(item, items, userId, { write: true });
            const freshId =
                pool.find((id) => Number(id) !== currentId && !servedIds.includes(Number(id)) && !usedIds.has(Number(id))) ||
                pool.find((id) => Number(id) !== currentId && !usedIds.has(Number(id)));
            if (freshId) {
                const rawNext = await qbank.getRaw(freshId);
                if (rawNext) nextRaw = rawNext;
            }
        } else {
            const pending = servedIds.filter((id) => !seen.has(id) && id !== currentId);
            for (const id of pending) {
                const candidate = await qbank.getRaw(id);
                if (fits(candidate)) {
                    nextRaw = candidate;
                    break;
                }
            }
            if (!nextRaw && !isCourseSkill(item)) {
                nextRaw = await qbank.pickUnserved({
                    skillId: Number(item.skill_id),
                    exclude: [...new Set([...seen, ...servedIds, currentId])].filter(Boolean)
                });
                if (nextRaw && !fits(nextRaw)) nextRaw = null;
            }
            if (!nextRaw && !isCourseSkill(item)) {
                nextRaw = await qbank.pick({ skillId: Number(item.skill_id), tier: 1, userId });
                if (nextRaw && (seen.has(Number(nextRaw.id)) || Number(nextRaw.id) === currentId || !fits(nextRaw))) {
                    nextRaw = null;
                }
            }
            if (!nextRaw && isCourseSkill(item)) {
                try {
                    const learnerLevel = await learnerLevelFor(userId, item.skill_id);
                    let packIds = [];
                    if (typeof packs.cachedQuestions === 'function') {
                        packIds = await packs.cachedQuestions(item.skill_id, learnerLevel, gradeBand);
                    }
                    for (const id of packIds || []) {
                        const n = Number(id);
                        if (!n || seen.has(n) || n === currentId) continue;
                        const candidate = await qbank.getRaw(n);
                        if (fits(candidate)) {
                            nextRaw = candidate;
                            break;
                        }
                    }
                    if (!nextRaw) {
                        const madeIds = await packs.moreQuestions({
                            skillId: item.skill_id,
                            learnerLevel,
                            title: item.skill_name,
                            scope: item.frame_md || item.intro_md || '',
                            unitLabel: item.unit_label || '',
                            targetTier: Math.min(4, Math.max(2, Number(item.target_dots || 3))),
                            gradeBand,
                            count: 3,
                            force: true
                        });
                        for (const id of madeIds || []) {
                            const n = Number(id);
                            if (!n || seen.has(n) || n === currentId) continue;
                            const candidate = await qbank.getRaw(n);
                            if (fits(candidate)) {
                                nextRaw = candidate;
                                break;
                            }
                        }
                    }
                } catch (e) {
                    info(`[session] move-on pack questions skipped: ${e.message}`);
                }
            }
        }

        if (!nextRaw) {
            const st = await state(userId, sessionId, { ensure: false });
            return { ok: true, next: 'refresh', question: null, state: st };
        }
        const card = await serve(nextRaw, item);
        await query("UPDATE session_focus_items SET status = 'active' WHERE id = ?", [item.id]);
        const seq = await nextSeq(sessionId);
        await logEvent(sessionId, seq, 'move_on', item.skill_id, Number(nextRaw.id), { itemId: Number(item.id) });
        const st = await state(userId, sessionId, { ensure: false });
        return {
            ok: true,
            next: 'more',
            question: card,
            item: {
                id: Number(item.id),
                skillId: Number(item.skill_id),
                name: item.skill_name,
                done: false
            },
            state: st
        };
    }

    /**
     * Optional review retake: resets only that review item (fresh pool subset).
     * Unit skills are never touched, and no new review row is inserted.
     */
    async function retakeReview(userId, sessionId, itemId) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        if (session.status !== 'active') return { error: 409, message: 'This session is not active' };
        await touch(session);
        const items = await focusItems(sessionId);
        const item = items.find((i) => Number(i.id) === Number(itemId));
        if (!item) return { error: 400, message: 'Unknown focus item' };
        if (!Number(item.is_review)) return { error: 400, message: 'Only a review can be retaken' };

        const unitIndex = Number(item.unit_index || 0);
        const priorServed = [
            ...new Set([
                ...parseJson(item.question_ids, []).map(Number).filter(Boolean),
                ...(Number(item.current_question_id) ? [Number(item.current_question_id)] : [])
            ])
        ];
        const usedIds = [
            ...new Set([...parseJson(item.review_used_ids, []).map(Number).filter(Boolean), ...priorServed])
        ];
        const need = REVIEW_MAX_QUESTIONS;
        const passMark = reviewPassMark(need);
        item.review_used_ids = JSON.stringify(usedIds);
        item.review_pool = '[]';
        item.question_ids = '[]';
        item.current_question_id = null;
        item.correct_count = 0;
        item.attempts = 0;
        item.target_dots = need;
        item.pass_mark = passMark;
        await query(
            `UPDATE session_focus_items
             SET status = 'pending', correct_count = 0, attempts = 0, question_ids = '[]', review_pool = '[]',
                 review_used_ids = ?, target_dots = ?, pass_mark = ?, current_question_id = NULL,
                 completed_at = NULL, started_at = NULL
             WHERE id = ?`,
            [JSON.stringify(usedIds), need, passMark, item.id]
        );
        // Fresh cards for the retake: never the ones served last attempt, and
        // new ones written from the unit when the unseen bank runs short.
        const pool = await topUpReviewPool(item, items, userId, { write: true });
        if (!pool.length) return { error: 409, message: 'This review has no questions to retake' };
        await query('UPDATE sessions SET last_active_at = NOW() WHERE id = ?', [sessionId]);
        await logEvent(sessionId, await nextSeq(sessionId), 'review.retake', item.skill_id, null, {
            itemId: Number(item.id),
            need,
            excluded: usedIds.length
        });
        const st = await state(userId, sessionId);
        return { ok: true, item: { id: Number(item.id), needed: need, passMark }, state: st };
    }

    // -------------------------------------------------------------------- end
    async function end(userId, sessionId, { reason, rating } = {}) {
        const session = await sessionRow(userId, sessionId);
        if (!session) return { error: 404, message: 'Session not found' };
        if (session.status === 'completed') {
            const s = await state(userId, sessionId);
            return { ok: true, alreadyEnded: true, state: s };
        }

        const items = await focusItems(sessionId);
        const done = items.filter((i) => i.status === 'done');
        const touched = items.filter((i) => i.status === 'done' || i.status === 'deferred' || i.status === 'active');
        const minutes = Math.round(Number(session.elapsed_s || 0) / 60);
        const reachedGoal = done.length >= items.length || (reason === 'goal' && done.length > 0);

        let goalReward = { xpAwarded: 0, gemsAwarded: 0 };
        if (done.length > 0) {
            goalReward = await award(userId, `session:${sessionId}:goal`, mastery.REWARDS.goal);
        }

        const names = done.map((i) => i.skill_name);
        const summary =
            done.length === 0
                ? `You looked at ${touched.length} topic${touched.length === 1 ? '' : 's'} but didn't finish a focus item. That's fine — pick up here next time.`
                : `You moved ${done.length} of ${items.length} focus item${items.length === 1 ? '' : 's'} forward${
                      names.length ? `: ${names.slice(0, 3).join(', ')}` : ''
                  }. ${minutes} minute${minutes === 1 ? '' : 's'} of focused practice.`;

        const nextRows = await query(
            `SELECT s.name FROM review_queue r JOIN skills s ON s.id = r.skill_id
             WHERE r.user_id = ? ORDER BY r.due_at ASC LIMIT 1`,
            [userId]
        );
        const nextStep = nextRows[0]?.name ? `Next up: ${nextRows[0].name}` : 'Start a new session when you are ready.';

        try {
            await query(
                `INSERT IGNORE INTO session_summaries (session_id, user_id, summary, skills_touched, next_step)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    sessionId,
                    userId,
                    summary.slice(0, 600),
                    JSON.stringify(done.map((i) => ({ skillId: Number(i.skill_id), name: i.skill_name }))),
                    nextStep.slice(0, 200)
                ]
            );
        } catch (e) {
            info(`[session] summary insert skipped: ${e.message}`);
        }

        const stars = parseInt(rating, 10);
        await query(
            `UPDATE sessions
             SET status = 'completed', ended_at = NOW(), last_active_at = NOW(),
                 xp_awarded = xp_awarded + ?, gems_awarded = gems_awarded + ?,
                 rating = COALESCE(?, rating)
             WHERE id = ?`,
            [
                goalReward.xpAwarded,
                goalReward.gemsAwarded,
                Number.isFinite(stars) && stars >= 1 && stars <= 5 ? stars : null,
                sessionId
            ]
        );
        await logEvent(sessionId, await nextSeq(sessionId), 'end', null, null, {
            reason: reason || (reachedGoal ? 'goal' : 'quit'),
            done: done.length,
            total: items.length,
            rating: Number.isFinite(stars) ? stars : null
        });

        return {
            ok: true,
            reachedGoal,
            summary,
            nextStep,
            done: done.length,
            total: items.length,
            minutes,
            reward: { xp: goalReward.xpAwarded, gems: goalReward.gemsAwarded },
            totals: await rewardTotals(userId),
            state: await state(userId, sessionId)
        };
    }

    /** Stars live on the session so the creator's quality multiplier can read them. */
    async function rate(userId, sessionId, { rating } = {}) {
        const stars = parseInt(rating, 10);
        if (!Number.isFinite(stars) || stars < 1 || stars > 5) {
            return { error: 400, message: 'Rate this session from 1 to 5' };
        }
        const rows = await query('SELECT id FROM sessions WHERE id = ? AND user_id = ? LIMIT 1', [sessionId, userId]);
        if (!rows.length) return { error: 404, message: 'Session not found' };
        await query('UPDATE sessions SET rating = ? WHERE id = ?', [stars, sessionId]);
        await logEvent(sessionId, await nextSeq(sessionId), 'session.rate', null, null, { rating: stars });
        return { ok: true, rating: stars };
    }

    async function active(userId) {
        const rows = await query(
            "SELECT id FROM sessions WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1",
            [userId]
        );
        if (!rows.length) return { session: null };
        const s = await state(userId, rows[0].id);
        if (!s) return { session: null };
        return {
            session: s.session,
            item: s.item,
            progress: s.progress,
            resumeLabel: s.item ? `${s.item.name} · item ${s.progress.done + 1} of ${s.progress.total}` : ''
        };
    }

    async function history(userId, { limit, q } = {}) {
        const n = mastery.clamp(limit || 20, 1, 50);
        const term = String(q || '').trim();
        const base = `SELECT se.id, se.minutes, se.elapsed_s, se.status, se.started_at, se.ended_at, se.xp_awarded,
                             se.mode, se.rating, se.course_id, se.goal_text, su.summary, su.next_step,
                             (SELECT COUNT(*) FROM session_focus_items f WHERE f.session_id = se.id AND f.status IN ('pending', 'active')) AS open_items,
                             (SELECT COUNT(*) FROM session_focus_items f WHERE f.session_id = se.id) AS total_items
                      FROM sessions se
                      LEFT JOIN session_summaries su ON su.session_id = se.id
                      WHERE se.user_id = ?`;
        // QoL 26: the Sessions pane searches skills and summaries, not just dates.
        const rows = term
            ? await query(
                  `${base} AND (su.summary LIKE ? OR se.id IN (
                        SELECT f.session_id FROM session_focus_items f
                        JOIN skills sk ON sk.id = f.skill_id
                        WHERE sk.name LIKE ?))
                   ORDER BY se.id DESC LIMIT ?`,
                  [userId, `%${term}%`, `%${term}%`, n]
              )
            : await query(`${base} ORDER BY se.id DESC LIMIT ?`, [userId, n]);
        return rows.map((r) => ({
            id: Number(r.id),
            minutes: Number(r.minutes || 0),
            // Minutes actually worked. `minutes` is the allowance, and a session
            // picked up again grows it, so it is not the length to show.
            elapsedMinutes: Math.round(Number(r.elapsed_s || 0) / 60),
            status: r.status,
            mode: r.mode || 'focus',
            goal: r.goal_text || '',
            rating: r.rating != null ? Number(r.rating) : null,
            courseId: r.course_id != null ? Number(r.course_id) : null,
            startedAt: r.started_at,
            endedAt: r.ended_at,
            xp: Number(r.xp_awarded || 0),
            summary: r.summary || '',
            nextStep: r.next_step || '',
            openItems: Number(r.open_items || 0),
            totalItems: Number(r.total_items || 0)
        }));
    }

    return { active, answer, end, extend, hint, history, mapFor, moveOn, rate, resume, retakeReview, skip, start, state, teach };
}

module.exports = createSessionEngine;
module.exports.cleanLesson = cleanLesson;
module.exports.parseJson = parseJson;
module.exports.hintLadder = hintLadder;
