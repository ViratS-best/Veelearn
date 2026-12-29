'use strict';

/**
 * P4 — course-guided teaching.
 *
 * Three jobs, all deterministic and cheap enough to run on every publish:
 *
 *   1. Readiness gate (§15.3). Score a peer course on whether a session can be
 *      taught from it, auto-fix what can be fixed (split into units, map to
 *      skills), and tell the creator exactly what to improve. Gate, don't block:
 *      a course under 60 still gets sessions, in bank-led mode, at half hours.
 *
 *   2. The course plan (§15.2). Unit order, then prerequisites, then the
 *      creator's own questions before the shared bank. The unit's own text is
 *      what the tutor teaches from, so a session sounds like its author.
 *
 *   3. Teaching-impact hours (§15.4). Volunteer hours v2 pay for verified
 *      learning that happened without the creator present: per-session hours
 *      scaled by readiness, rating and mastery gain, behind gates that make a
 *      two-account farm worthless and caps that bound a nonprofit certificate
 *      programme. Every grant, paid or refused, is written to the ledger so the
 *      creator pane and the certificate both read the same rows.
 */

const { isMetaUnit } = require('./outline');
const objectiveFit = require('./objective-fit');
const readingLevel = require('./reading-level');

const WEIGHTS = { units: 30, skills: 25, questions: 25, prose: 15, sims: 5 };
const PROSE_MIN = 80;
const READY_PASS = 60;
const SESSION_HOURS = 0.25;
const COMPLETION_HOURS = 1;
const COMPLETION_MAX = 10;
const CAP_DAY = 3;
const CAP_WEEK = 20;
const CAP_COURSE = 200;
const MIN_LEARNERS = 2;
const MIN_MINUTES = 10;
const MIN_ITEMS = 3;
const FRAME_CHARS = 600;

const STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'you', 'are', 'was', 'were',
    'will', 'can', 'how', 'why', 'what', 'when', 'their', 'them', 'then', 'than', 'there', 'here',
    'unit', 'lesson', 'chapter', 'part', 'section', 'course', 'intro', 'introduction', 'summary',
    'practice', 'review', 'overview', 'using', 'use', 'used', 'about', 'more', 'most', 'some', 'such'
]);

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

function stripHtml(html) {
    return String(html || '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/\s+/g, ' ')
        .trim();
}

function tokensOf(text) {
    return new Set(
        String(text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter((w) => w.length >= 4 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    );
}

/**
 * Units, in the creator's order. <h2> is the unit boundary; a course with only
 * one <h2> (the "1 unit" course from the acceptance test) is split by <h3>, and
 * a course with neither is chunked by words so it still has teachable parts.
 */
function splitUnits(content) {
    const html = String(content || '');
    const chunks = html.split(/<h2[^>]*>/i);
    // Anything before the first <h2> is the course intro, not a unit: keeping it
    // as one made an AP course's h1 + "Audience:" paragraph the first unit title.
    const intro = chunks.length > 1 ? chunks.shift() : '';
    const byH2 = chunks.filter((part) => part.trim());
    if (byH2.length >= 2) {
        const units = byH2.map((part, i) => {
            const raw = part.replace(/<\/h2>[\s\S]*$/i, '');
            const rest = part.slice(part.toLowerCase().indexOf('</h2>') + 5);
            const title = stripHtml(raw) || `Unit ${i + 1}`;
            const body = stripHtml(rest);
            return { ord: i, title: title.slice(0, 120), text: body, html: rest };
        });
        const introText = stripHtml(intro);
        if (introText.length >= 40) {
            units[0].text = `${introText} ${units[0].text}`.trim();
            units[0].html = intro + units[0].html;
        }
        return units;
    }

    const byH3 = html.split(/<h3[^>]*>/i).filter((part) => part.trim());
    if (byH3.length >= 2) {
        return byH3.map((part, i) => {
            const raw = part.replace(/<\/h3>[\s\S]*$/i, '');
            const rest = part.slice(part.toLowerCase().indexOf('</h3>') + 5);
            return {
                ord: i,
                title: (stripHtml(raw) || `Section ${i + 1}`).slice(0, 120),
                text: stripHtml(rest),
                html: rest
            };
        });
    }

    // A single section still has to become a teachable plan: paragraph blocks
    // are the natural boundaries, so a one-unit course auto-splits into parts.
    const heading = (html.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/i) || [])[1];
    const baseTitle = (heading ? stripHtml(heading) : '') || 'Course';
    const body = stripHtml(html);
    if (!body) return [];

    const blocks = html
        .split(/<\/(?:p|li|div|blockquote|section)>|<br\s*\/?>/i)
        .map((block) => stripHtml(block))
        .filter((block) => block.length >= 40);
    if (blocks.length >= 2) {
        return blocks.slice(0, 8).map((text, i) => ({
            ord: i,
            title: `${baseTitle} · part ${i + 1}`.slice(0, 120),
            text,
            html: text
        }));
    }

    // Last resort: slice the prose so the plan always has more than one stop.
    const words = body.split(' ');
    const parts = words.length >= 60 ? Math.min(4, Math.max(2, Math.ceil(words.length / 120))) : 1;
    const size = Math.ceil(words.length / parts);
    const units = [];
    for (let i = 0; i < parts; i += 1) {
        const chunk = words.slice(i * size, (i + 1) * size).join(' ');
        if (!chunk.trim()) continue;
        units.push({ ord: units.length, title: parts === 1 ? baseTitle : `${baseTitle} · part ${units.length + 1}`, text: chunk, html: chunk });
    }
    return units;
}

function readinessMultiplier(score) {
    return score >= READY_PASS ? 1 : 0.5;
}

function qualityMultiplier(avgRating) {
    if (!Number.isFinite(avgRating) || avgRating <= 0) return 1;
    if (avgRating >= 4) return 1.2;
    if (avgRating < 3) return 0.6;
    return 1;
}

function masteryMultiplier(avgGain) {
    if (!Number.isFinite(avgGain)) return 1;
    if (avgGain >= 0.5) return 1.2;
    if (avgGain < 0.2) return 0.5;
    return 1;
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function createCreatorImpact({ query, log } = {}) {
    const info = (log && log.info) || (() => {});

    async function loadCourse(courseId) {
        const rows = await query(
            `SELECT id, title, description, content, creator_id, status, readiness_score, sessions_taught, grade_level
             FROM courses WHERE id = ? LIMIT 1`,
            [courseId]
        );
        return rows[0] || null;
    }

    /**
     * Score a course for session-readiness, persisting the mapping so the next
     * call is cheap and the editor can show what was auto-filled (§15.3).
     */
    const readinessCache = new Map();
    const READINESS_TTL_MS = 30 * 1000;

    async function readiness(courseId, { persist = true } = {}) {
        const cacheKey = `${courseId}:${persist ? 1 : 0}`;
        const cachedReady = readinessCache.get(cacheKey);
        if (cachedReady && Date.now() - cachedReady.at < READINESS_TTL_MS) return cachedReady.report;
        const course = await loadCourse(courseId);
        if (!course) {
            const err = new Error('Course not found');
            err.status = 404;
            throw err;
        }

        const units = splitUnits(course.content);
        const allSkills = await query('SELECT id, code, track, name FROM skills ORDER BY track ASC, order_index ASC');

        // An explicit creator mapping always wins over the keyword pass.
        const explicit = await query(
            'SELECT skill_id, weight, source FROM course_skills WHERE course_id = ? AND source <> ?',
            [courseId, 'auto']
        );
        const mapped = new Map(explicit.map((r) => [Number(r.skill_id), { source: r.source || 'creator' }]));

        const unitSkillIndex = [];
        for (const unit of units) {
            const unitTokens = tokensOf(`${unit.title} ${unit.text}`);
            const scored = [];
            for (const skill of allSkills) {
                if (mapped.has(Number(skill.id))) continue;
                const nameTokens = tokensOf(`${skill.name} ${skill.code.replace(/[._]/g, ' ')}`);
                let hits = 0;
                for (const t of nameTokens) if (unitTokens.has(t)) hits += 1;
                if (hits) scored.push({ skill, hits });
            }
            scored.sort((a, b) => b.hits - a.hits);
            for (const hit of scored.slice(0, 2)) {
                if (!mapped.has(Number(hit.skill.id))) mapped.set(Number(hit.skill.id), { source: 'auto' });
            }
            unitSkillIndex.push(scored.slice(0, 2).map((h) => Number(h.skill.id)));
        }

        const skillIds = [...mapped.keys()];
        let questionRows = [];
        if (skillIds.length) {
            const placeholders = skillIds.map(() => '?').join(', ');
            questionRows = await query(
                `SELECT skill_id,
                        COUNT(*) AS total,
                        SUM(CASE WHEN course_id = ? THEN 1 ELSE 0 END) AS own
                 FROM qbank_items WHERE live = 1 AND skill_id IN (${placeholders})
                 GROUP BY skill_id`,
                [courseId, ...skillIds]
            );
        }
        const perSkill = new Map(
            questionRows.map((r) => [Number(r.skill_id), { total: Number(r.total || 0), own: Number(r.own || 0) }])
        );
        const covered = skillIds.filter((id) => (perSkill.get(id)?.total || 0) > 0);
        const filled = skillIds.filter((id) => (perSkill.get(id)?.own || 0) === 0 && (perSkill.get(id)?.total || 0) > 0);

        const thinSections = units.filter((u) => u.text.length < PROSE_MIN).map((u) => u.title);
        const simEmbeds = (String(course.content || '').match(/data-sim(?:ulator)?-id=/gi) || []).length;
        const brokenSims = (String(course.content || '').match(/data-sim(?:ulator)?-id=["']\s*["']/gi) || []).length;

        const checks = [
            {
                id: 'units',
                label: 'Has at least 2 teachable units',
                weight: WEIGHTS.units,
                pass: units.length >= 2,
                detail: `${units.length} unit(s)`,
                fix: units.length >= 2 ? null : 'Add <h2> headings, or let the auto-split run.'
            },
            {
                id: 'skills',
                label: 'Maps to at least 3 skills',
                weight: WEIGHTS.skills,
                pass: skillIds.length >= 3,
                detail: `${skillIds.length} skill(s) mapped`,
                fix: skillIds.length >= 3 ? null : 'Name the concepts in your unit headings; the mapper matches skill names.'
            },
            {
                id: 'questions',
                label: 'Every mapped skill has a question',
                weight: WEIGHTS.questions,
                pass: skillIds.length > 0 && covered.length === skillIds.length,
                detail: `${covered.length}/${skillIds.length} skills have items`,
                fix: covered.length === skillIds.length ? null : 'Add your own questions, or let the bank fill the gap (labelled in the session).'
            },
            {
                id: 'prose',
                label: 'Explanations are at least 80 characters',
                weight: WEIGHTS.prose,
                pass: units.length > 0 && thinSections.length === 0,
                detail: thinSections.length ? `too thin: ${thinSections.slice(0, 3).join(', ')}` : 'all sections have prose',
                fix: thinSections.length ? `Write a few sentences in: ${thinSections.slice(0, 3).join(', ')}.` : null
            },
            {
                id: 'sims',
                label: 'No broken simulator embeds',
                weight: WEIGHTS.sims,
                pass: brokenSims === 0,
                detail: simEmbeds ? `${simEmbeds} embed(s), ${brokenSims} broken` : 'no embeds',
                fix: brokenSims ? 'Re-insert the simulator; the session falls back to bank-led until it loads.' : null
            }
        ];

        const score = checks.reduce((sum, c) => sum + (c.pass ? c.weight : 0), 0);
        const passed = score >= READY_PASS;

        if (persist) {
            for (const skillId of skillIds) {
                try {
                    await query(
                        'INSERT IGNORE INTO course_skills (course_id, skill_id, weight, source) VALUES (?, ?, ?, ?)',
                        [courseId, skillId, 1, mapped.get(skillId)?.source || 'auto']
                    );
                } catch (e) {
                    info(`[impact] mapping skipped for course ${courseId}: ${e.message}`);
                }
            }
            try {
                await query('UPDATE courses SET readiness_score = ?, ai_ready = ? WHERE id = ?', [
                    score,
                    passed ? 1 : 0,
                    courseId
                ]);
            } catch (_) {
                /* ai_ready may be absent on an unmigrated database */
            }
        }

        const report = {
            courseId: Number(courseId),
            title: course.title,
            score,
            passed,
            bankLed: !passed,
            multiplier: readinessMultiplier(score),
            checks,
            units: units.map((u) => ({ ord: u.ord, title: u.title, characters: u.text.length })),
            skills: skillIds.map((id) => {
                const skill = allSkills.find((s) => Number(s.id) === id);
                const counts = perSkill.get(id) || { total: 0, own: 0 };
                return {
                    id,
                    name: skill ? skill.name : `Skill ${id}`,
                    code: skill ? skill.code : null,
                    questions: counts.total,
                    own: counts.own,
                    source: mapped.get(id)?.source || 'auto'
                };
            }),
            filled
        };
        readinessCache.set(cacheKey, { at: Date.now(), report });
        return report;
    }

    /** The unit's own words, short enough to fit the tutor's prompt budget. */
    function frameFor(unit) {
        const text = String(unit?.text || '').replace(/\s+/g, ' ').trim();
        if (!text) return null;
        return {
            unit: unit.ord,
            title: unit.title,
            digest: text.slice(0, FRAME_CHARS),
            truncated: text.length > FRAME_CHARS
        };
    }

    const LETTERS = 'ABCDEFGH';

    const warn = (msg) => {
        try {
            if (typeof log === 'function') log(msg);
        } catch (_) {
            /* logging must never break a session */
        }
    };

    /** A unit heading, clipped at a word boundary so the focus list stays readable. */
    function shortName(title) {
        const clean = String(title || '').replace(/\s+/g, ' ').trim();
        if (clean.length <= 64) return clean;
        const cut = clean.slice(0, 64);
        const space = cut.lastIndexOf(' ');
        return `${(space > 28 ? cut.slice(0, space) : cut).trim()}…`;
    }

    function optionKey(options, correct) {
        const want = String(correct || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (!want) return null;
        for (const opt of options) {
            if (opt.t.replace(/\s+/g, ' ').trim().toLowerCase() === want) return opt.k;
        }
        // Already a key letter?
        if (want.length === 1 && LETTERS.toLowerCase().includes(want)) {
            const key = want.toUpperCase();
            return options.some((o) => o.k === key) ? key : null;
        }
        return null;
    }

    /**
     * A course whose subject is not in the shared skill bank (AP Calculus, for
     * example) still has its creator's quiz questions. Those are real graded
     * items with answer keys, so they become the practice bank for this course:
     * one synthetic skill per unit, questions ingested into qbank_items once
     * (stem_hash makes it idempotent), and one focus item per unit that carries
     * all of that unit's questions.
     */
    function parseAiJson(text) {
        const raw = String(text || '')
            .replace(/^```(?:json)?/i, '')
            .replace(/```\s*$/i, '')
            .trim();
        const a = raw.indexOf('{');
        const b = raw.lastIndexOf('}');
        if (a === -1 || b === -1) return {};
        try {
            return JSON.parse(raw.slice(a, b + 1));
        } catch (_) {
            return {};
        }
    }

    function firstSentence(text) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return '';
        const m = clean.match(/^(.{20,160}?[.!?])\s/);
        return m ? m[1] : clean.slice(0, 160);
    }

    /**
     * A unit with no questions a machine can grade is where the AI earns its
     * keep: it writes three MCQs from the unit's own text, with a one-line hint
     * and a real explanation, so any course is teachable the moment it opens.
     */
    async function aiQuestionsForUnit(
        course,
        unit,
        { count = 3, avoid = [], gradeBand = null, skillName = '', frameMd = '', objective = null } = {}
    ) {
        const text = String(unit.text || '').replace(/\s+/g, ' ').trim().slice(0, 1400);
        if (!text) return [];
        const howMany = Math.max(1, Math.min(6, Number(count) || 3));
        const avoidStems = (Array.isArray(avoid) ? avoid : [])
            .map((s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 180))
            .filter(Boolean)
            .slice(0, 8);
        const focusName = skillName || unit.title || 'this unit';
        const lockCtx = {
            skillName: focusName,
            lessonMd: text,
            frameMd: frameMd || '',
            gradeBand,
            objective: objective || objectiveFit.objectiveOf({ skillName: focusName, lessonMd: text, frameMd: frameMd || '', gradeBand })
        };
        const readingRules = readingLevel.readingRules(gradeBand);
        const lockLine = objectiveFit.objectiveLockLine(lockCtx);
        const messages = [
            {
                role: 'system',
                content:
                    'You are Vee, a tutor writing practice questions for your own lesson. Reply with JSON only, no prose, no code fences. ' +
                    'Shape: {"questions":[{"stem":"...","options":["...","...","...","..."],"answer":0,' +
                    '"hints":["...","...","..."],"steps":["...","..."],"explanation":"..."}]}. ' +
                    'answer is the 0-based index of the correct option. Use LaTeX with $...$ for math. Never use emojis or ASCII art. ' +
                    'Match the difficulty of the unit\'s own worked examples: the first question is a direct ' +
                    'application with different numbers, and every question must be solvable with the method the ' +
                    'unit teaches. Never use a technique the unit does not show. ' +
                    'Every question must test exactly the skill just taught: same operation, same representation, ' +
                    'grade-appropriate numbers, and never a new operation the lesson did not teach. ' +
                    'Write your own fresh questions from the idea; the unit is a guide to the level and method, not a list to copy. ' +
                    'Before you choose the answer, solve each question completely yourself in the steps. Only set the answer to ' +
                    'the option that matches your computed result, then check it again. Distractors must be real mistakes ' +
                    '(sign errors, swapped operations, a forgotten term), not random numbers. ' +
                    'The hints are a ladder: hint 1 names what to notice, hint 2 names the next concrete step, ' +
                    'hint 3 leaves only the final arithmetic. No hint may state the answer or name the correct option. ' +
                    'steps are the worked method in 2 to 4 short lines, the last line being the result. ' +
                    'The explanation says why the right answer works and why the tempting wrong one fails.' +
                    (readingRules ? '\n\n' + readingRules : '') +
                    (lockLine ? '\n\n' + lockLine : '')
            },
            {
                role: 'user',
                content:
                    `Course: ${course.title}\nUnit: ${unit.title}\n` +
                    (gradeBand != null ? `Grade band: ${gradeBand}\n` : '') +
                    `Skill: ${focusName}\n\nUnit content:\n${text}\n` +
                    (frameMd && String(frameMd).trim() && String(frameMd).trim() !== text
                        ? `\nUnit frame:\n${String(frameMd).trim().slice(0, 800)}\n`
                        : '') +
                    '\n' +
                    (avoidStems.length
                        ? `Do not repeat or paraphrase these existing questions:\n- ${avoidStems.join('\n- ')}\n\n`
                        : '') +
                    `Write ${howMany} questions that test exactly ${focusName}, easiest first, each with three hints and its worked steps.`
            }
        ];
        let raw;
        try {
            raw = await require('./ai-chat').aiChatCompletion(messages, {
                max_tokens: Math.min(2600, 700 + howMany * 500),
                temperature: 0.4,
                jsonMust: true,
                timeoutMs: 30000
            });
        } catch (err) {
            warn(`[creator-impact] AI questions failed for "${unit.title}": ${err.message}`);
            return [];
        }
        const payload = parseAiJson(raw);
        const list = Array.isArray(payload.questions) ? payload.questions : [];
        const out = [];
        for (const q of list) {
            const stem = String(q.stem || '').trim();
            const texts = Array.isArray(q.options)
                ? q.options.map((o) => String(o == null ? '' : o).trim())
                : [];
            if (!stem || texts.length < 2) continue;
            const options = texts.map((t, i) => ({ k: LETTERS[i], t, why: String(q.explanation || '').slice(0, 400) }));
            let answer = null;
            if (typeof q.answer === 'number' && options[q.answer]) answer = options[q.answer].k;
            else if (typeof q.answer === 'string') answer = optionKey(options, q.answer);
            if (!answer) continue;
            // The model is told to vary the index, but shuffle anyway: a bank where
            // the key is always A teaches learners to click A.
            const ordered = options.slice();
            for (let i = ordered.length - 1; i > 0; i -= 1) {
                const j = Math.floor(Math.random() * (i + 1));
                const tmp = ordered[i];
                ordered[i] = ordered[j];
                ordered[j] = tmp;
            }
            const keys = ['A', 'B', 'C', 'D', 'E', 'F'];
            const reshuffled = ordered.map((o, i) => Object.assign({}, o, { k: keys[i] }));
            const hints = (Array.isArray(q.hints) ? q.hints : [q.hint])
                .map((h) => String(h == null ? '' : h).replace(/\s+/g, ' ').trim().slice(0, 300))
                .filter(Boolean)
                .slice(0, 3);
            const steps = (Array.isArray(q.steps) ? q.steps : [])
                .map((s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 300))
                .filter(Boolean)
                .slice(0, 4);
            const explanation = String(q.explanation || '').replace(/\s+/g, ' ').trim().slice(0, 600);
            out.push({
                stem,
                options: reshuffled,
                answer: reshuffled[ordered.indexOf(options.find((o) => o.k === answer))]?.k || answer,
                tier: 1,
                hints,
                steps: steps.length ? steps : explanation ? [explanation] : [],
                explanation,
                unitIndex: unit.ord
            });
        }
        // Never keep a question that drifts to another objective (a counting
        // skill must not get "3 + 4 = ?").
        return out.filter((q) => objectiveFit.questionFitsObjective(q, lockCtx));
    }

    /**
     * Write a unit's questions right now, because the learner has reached it.
     * Returns the new question ids. The plan no longer pre-generates them, so a
     * course session starts instantly and each unit costs one call when opened.
     */
    async function ensureQuestionsForSkill(skillId, { gradeBand: gradeBandOpt = null, frameMd = '' } = {}) {
        const skillRows = await query('SELECT id, code, name, intro_md, grade_band, track FROM skills WHERE id = ? LIMIT 1', [
            skillId
        ]);
        const skill = skillRows[0];
        if (!skill) return [];
        const match = /^course\.(\d+)\.u(\d+)$/.exec(String(skill.code || ''));
        if (!match) return [];
        const course = await loadCourse(Number(match[1]));
        if (!course) return [];
        const ord = Number(match[2]);
        const units = splitUnits(course.content);
        const unit =
            units.find((u) => Number(u.ord) === ord) ||
            units[ord] || { ord, title: skill.name, text: skill.intro_md || '' };
        const unitText = String(unit.text || skill.intro_md || '');
        const gradeBand =
            gradeBandOpt != null
                ? gradeBandOpt
                : readingLevel.resolveGradeBand({
                      skillGradeBand: skill.grade_band,
                      courseGradeLevel: course.grade_level,
                      track: skill.track,
                      courseTitle: course.title,
                      courseDescription: course.description,
                      skillName: skill.name
                  });
        const generated = await aiQuestionsForUnit(
            course,
            {
                ord,
                title: unit.title || skill.name,
                text: unitText
            },
            {
                gradeBand,
                skillName: skill.name || unit.title || '',
                frameMd: frameMd || unitText,
                objective: objectiveFit.objectiveOf({
                    skillName: skill.name || unit.title || '',
                    lessonMd: String(skill.intro_md || ''),
                    frameMd: frameMd || unitText,
                    gradeBand
                })
            }
        );
        if (!generated.length) return [];

        const crypto = require('crypto');
        const ids = [];
        for (const item of generated) {
            const stemHash = crypto.createHash('sha256').update(item.stem).digest('hex');
            try {
                await query(
                    `INSERT IGNORE INTO qbank_items
                        (skill_id, tier, qtype, stem, stem_hash, options, answer, hints, solution_steps, source, course_id, live)
                     VALUES (?, ?, 'mcq', ?, ?, ?, ?, ?, ?, 'course', ?, 1)`,
                    [
                        Number(skillId),
                        item.tier,
                        item.stem,
                        stemHash,
                        JSON.stringify(item.options),
                        item.answer,
                        JSON.stringify(Array.isArray(item.hints) ? item.hints : []),
                        JSON.stringify(Array.isArray(item.steps) ? item.steps : []),
                        Number(course.id)
                    ]
                );
                const row = await query('SELECT id FROM qbank_items WHERE stem_hash = ? LIMIT 1', [stemHash]);
                if (row[0]) ids.push(Number(row[0].id));
            } catch (err) {
                warn(`[creator-impact] on-demand question skipped: ${err.message}`);
            }
        }
        return ids;
    }

    /**
     * Fresh MCQs for one skill, written from that skill's own teaching brief.
     * Used when a unit or a review runs out of cards, so the learner is not
     * shown the same handful of questions again. Existing stems travel with the
     * request so the model writes something new; a duplicate stem is skipped.
     */
    async function generateQuestionsForSkill(
        skillId,
        { count = 3, avoid = [], gradeBand: gradeBandOpt = null, unitLabel = '', scope = '', frameMd = '', skillName = '', objective = null } = {}
    ) {
        const rows = await query('SELECT id, code, name, intro_md, grade_band, track FROM skills WHERE id = ? LIMIT 1', [
            skillId
        ]);
        const skill = rows[0];
        if (!skill) return [];
        const frame = String(frameMd || scope || '').trim();
        const text = String(skill.intro_md || frame || '').replace(/\s+/g, ' ').trim();
        if (text.length < 40) return [];
        const gradeBand =
            gradeBandOpt != null
                ? gradeBandOpt
                : readingLevel.resolveGradeBand({
                      skillGradeBand: skill.grade_band,
                      track: skill.track,
                      unitLabel,
                      skillName: skillName || skill.name || ''
                  });

        const avoidIds = (Array.isArray(avoid) ? avoid : []).map(Number).filter(Boolean).slice(0, 10);
        let avoidStems = [];
        if (avoidIds.length) {
            try {
                const marks = avoidIds.map(() => '?').join(', ');
                const known = await query(`SELECT stem FROM qbank_items WHERE id IN (${marks})`, avoidIds);
                avoidStems = known.map((r) => String(r.stem || '').trim()).filter(Boolean);
            } catch (_) {
                avoidStems = [];
            }
        }

        const match = /^course\.(\d+)\./.exec(String(skill.code || ''));
        const courseId = match ? Number(match[1]) : null;
        const focusName = skillName || skill.name || 'this skill';
        const generated = await aiQuestionsForUnit(
            { title: 'this course' },
            { ord: 0, title: focusName, text },
            {
                count,
                avoid: avoidStems,
                gradeBand,
                skillName: focusName,
                frameMd: frame || text,
                objective:
                    objective ||
                    objectiveFit.objectiveOf({ skillName: focusName, lessonMd: String(skill.intro_md || ''), frameMd: frame, gradeBand })
            }
        );
        if (!generated.length) return [];

        const crypto = require('crypto');
        const ids = [];
        for (const item of generated) {
            const stemHash = crypto.createHash('sha256').update(item.stem).digest('hex');
            try {
                await query(
                    `INSERT IGNORE INTO qbank_items
                        (skill_id, tier, qtype, stem, stem_hash, options, answer, hints, solution_steps, source, course_id, live)
                     VALUES (?, ?, 'mcq', ?, ?, ?, ?, ?, ?, 'course', ?, 1)`,
                    [
                        Number(skillId),
                        item.tier,
                        item.stem,
                        stemHash,
                        JSON.stringify(item.options),
                        item.answer,
                        JSON.stringify(Array.isArray(item.hints) ? item.hints : []),
                        JSON.stringify(Array.isArray(item.steps) ? item.steps : []),
                        courseId
                    ]
                );
                // Only a row that belongs to this skill is a new card for it; a
                // duplicate stem is the same question the learner already saw.
                const row = await query('SELECT id, skill_id FROM qbank_items WHERE stem_hash = ? LIMIT 1', [stemHash]);
                if (row[0] && Number(row[0].skill_id) === Number(skillId)) ids.push(Number(row[0].id));
            } catch (err) {
                warn(`[creator-impact] extra question skipped: ${err.message}`);
            }
        }
        return ids;
    }

    // Opening a session re-ingested a whole course every time (every question was
    // re-INSERTed and UPDATEd, which is ~100 round trips). The questions are the
    // same for every learner, so keep them briefly.
    const ingestCache = new Map();
    const INGEST_TTL_MS = 5 * 60 * 1000;

    async function ingestCourseQuestions(course, units, { maxUnits } = {}) {
        const signature = `${course.id}:${String(course.content || '').length}:${course.title || ''}`;
        const cached = ingestCache.get(signature);
        if (cached && Date.now() - cached.at < INGEST_TTL_MS) return cached.items;

        let rows = [];
        try {
            rows = await query(
                `SELECT id, question_text, question_type, options, correct_answer, explanation, difficulty
                 FROM course_questions WHERE course_id = ? ORDER BY order_index, id`,
                [course.id]
            );
        } catch (err) {
            warn(`[creator-impact] course_questions unavailable: ${err.message}`);
        }

        const list = units && units.length ? units : [{ ord: 0, title: course.title, text: '' }];
        const courseGradeBand = readingLevel.resolveGradeBand({
            courseGradeLevel: course.grade_level,
            courseTitle: course.title,
            courseDescription: course.description
        });
        const unitCtxs = list.map((unit) => ({
            skillName: unit.title || course.title || '',
            frameMd: String(unit.text || ''),
            lessonMd: String(unit.text || ''),
            gradeBand: courseGradeBand,
            objective: objectiveFit.objectiveOf({
                skillName: unit.title || course.title || '',
                frameMd: String(unit.text || ''),
                gradeBand: courseGradeBand
            }),
            tokens: tokensOf(`${unit.title || ''} ${unit.text || ''}`)
        }));
        const parsed = [];
        (rows || []).forEach((q, i) => {
            let rawOptions = q.options;
            if (typeof rawOptions === 'string') {
                try {
                    rawOptions = JSON.parse(rawOptions);
                } catch (_) {
                    rawOptions = [];
                }
            }
            const original = Array.isArray(rawOptions)
                ? rawOptions.map((o, k) => ({ k: LETTERS[k], t: String(o == null ? '' : o).trim(), why: '' }))
                : [];
            // Shuffle once at ingest so a quiz written with the key first does not
            // turn every session into "always A".
            const options = original
                .map((o) => ({ o, r: Math.random() }))
                .sort((a, b) => a.r - b.r)
                .map((x, k) => Object.assign({}, x.o, { k: LETTERS[k] }));
            const answer = optionKey(
                options,
                (() => {
                    const key = optionKey(original, q.correct_answer);
                    const text = original.find((o) => o.k === key)?.t;
                    return options.find((o) => o.t === text)?.k || q.correct_answer;
                })()
            );
            if (!answer) return; // no comparable key: never ship an ungradeable item
            const answerText = (options.find((o) => o.k === answer) || {}).t || '';
            const explanation = String(q.explanation || '').trim();
            // The explanation is what makes a wrong answer teachable, and the
            // first line of it is a far better hint than "trust your first step".
            options.forEach((o) => {
                o.why = o.k === answer
                    ? ''
                    : explanation || `Not ${o.t}. Compare it with the correct choice: ${answerText}.`;
            });
            const tier = String(q.difficulty || '').toLowerCase() === 'hard' ? 3
                : String(q.difficulty || '').toLowerCase() === 'medium' ? 2 : 1;
            const stem = String(q.question_text || '').trim();
            if (!stem) return;
            // Assign by objective fit first, then keyword overlap. Proportional
            // assignment used to put addition questions under a counting unit.
            const stemTokens = tokensOf(`${stem} ${explanation}`);
            const proportional = Math.min(list.length - 1, Math.floor((i * list.length) / (rows || []).length));
            const candidates = [];
            for (let ui = 0; ui < list.length; ui += 1) {
                if (!objectiveFit.questionFitsObjective({ stem }, unitCtxs[ui])) continue;
                let hits = 0;
                for (const token of stemTokens) if (unitCtxs[ui].tokens.has(token)) hits += 1;
                candidates.push({ ui, hits });
            }
            if (!candidates.length) {
                // A mismatched seeded question is never served under any unit.
                if (unitCtxs.some((u) => u.objective)) return;
            }
            candidates.sort(
                (a, b) =>
                    b.hits - a.hits ||
                    Math.abs(a.ui - proportional) - Math.abs(b.ui - proportional) ||
                    a.ui - b.ui
            );
            const unitIndex = candidates.length ? candidates[0].ui : proportional;
            parsed.push({
                stem,
                options,
                answer,
                tier,
                hint: firstSentence(explanation),
                explanation,
                unitIndex
            });
        });

        // Units with nothing gradeable are left empty on purpose: the session writes
        // their questions the moment the learner reaches them, so opening a course
        // no longer waits on one AI call per unit.
        if (!parsed.length) {
            /* skills are still created below, so the unit cards exist */
        }

        // One synthetic skill per unit so mastery and the focus list stay readable.
        for (const unit of list) {
            const code = `course.${course.id}.u${unit.ord}`;
            const name = shortName(unit.title || course.title);
            const gradeBand = readingLevel.resolveGradeBand({
                courseGradeLevel: course.grade_level,
                courseTitle: course.title,
                courseDescription: course.description,
                unitLabel: unit.title || '',
                skillName: name || ''
            });
            const intro = String(unit.text || '').slice(0, FRAME_CHARS) || null;
            await query(
                `INSERT IGNORE INTO skills (code, track, name, grade_band, order_index, dot_target, intro_md, misconceptions)
                 VALUES (?, 'course', ?, ?, ?, 2, ?, '[]')`,
                [code, name, gradeBand, unit.ord, intro]
            );
            await query(
                `UPDATE skills SET name = ?, grade_band = ?, order_index = ?, intro_md = ? WHERE code = ?`,
                [name, gradeBand, unit.ord, intro, code]
            );
        }
        const skillRows = await query(
            `SELECT id, code FROM skills WHERE code LIKE ?`,
            [`course.${course.id}.u%`]
        );
        const skillByCode = new Map(skillRows.map((r) => [r.code, Number(r.id)]));

        const crypto = require('crypto');
        const buckets = list.map(() => []);
        const prepared = [];
        for (const item of parsed) {
            const skillId = skillByCode.get(`course.${course.id}.u${item.unitIndex}`);
            if (!skillId) continue;
            prepared.push({
                skillId,
                item,
                stemHash: crypto.createHash('sha256').update(item.stem).digest('hex'),
                optionsJson: JSON.stringify(item.options),
                hintsJson: JSON.stringify(item.hint ? [item.hint] : []),
                stepsJson: JSON.stringify(item.explanation ? [item.explanation] : [])
            });
        }
        if (!prepared.length) {
            ingestCache.set(signature, { at: Date.now(), items: [] });
            return [];
        }

        // One round trip instead of one per question: a 55-question course used to
        // cost ~165 queries on a cold start, which is where the 16 s went.
        const hashes = prepared.map((p) => p.stemHash);
        const hashList = hashes.map(() => '?').join(', ');
        let known = [];
        try {
            known = await query(`SELECT id, stem_hash FROM qbank_items WHERE stem_hash IN (${hashList})`, hashes);
        } catch (_) {
            known = [];
        }
        const idByHash = new Map(known.map((r) => [String(r.stem_hash), Number(r.id)]));
        const missing = prepared.filter((p) => !idByHash.has(p.stemHash));

        for (let i = 0; i < missing.length; i += 40) {
            const chunk = missing.slice(i, i + 40);
            const values = chunk.map(() => `(?, ?, 'mcq', ?, ?, ?, ?, ?, ?, 'course', ?, 1)`).join(', ');
            const params = [];
            chunk.forEach((p) => {
                params.push(
                    p.skillId,
                    p.item.tier,
                    p.item.stem,
                    p.stemHash,
                    p.optionsJson,
                    p.item.answer,
                    p.hintsJson,
                    p.stepsJson,
                    Number(course.id)
                );
            });
            try {
                await query(
                    `INSERT IGNORE INTO qbank_items
                        (skill_id, tier, qtype, stem, stem_hash, options, answer, hints, solution_steps, source, course_id, live)
                     VALUES ${values}`,
                    params
                );
            } catch (err) {
                warn(`[creator-impact] question batch skipped: ${err.message}`);
            }
        }

        if (missing.length) {
            const fresh = await query(`SELECT id, stem_hash FROM qbank_items WHERE stem_hash IN (${hashList})`, hashes);
            fresh.forEach((r) => idByHash.set(String(r.stem_hash), Number(r.id)));
        }

        const firstByUnit = new Map();
        for (const p of prepared) {
            const questionId = idByHash.get(p.stemHash);
            if (!questionId) continue;
            if (!firstByUnit.has(p.item.unitIndex)) {
                firstByUnit.set(p.item.unitIndex, { questionId, tier: p.item.tier });
            }
        }
        firstByUnit.forEach((entry, unitIndex) => {
            buckets[unitIndex].push(entry);
        });

        const items = [];
        buckets.forEach((bucket, unitIndex) => {
            if (!bucket.length) return;
            const unit = list[unitIndex];
            // A contents/overview section is not a unit to practise: it wasted a
            // plan slot and forced an AI call about the course instead of the topic.
            if (isMetaUnit(unit.title)) return;
            items.push({
                ord: items.length,
                skillId: skillByCode.get(`course.${course.id}.u${unit.ord}`),
                skillName: shortName(unit.title || course.title),
                isReview: 0,
                targetDots: 2,
                startTier: Math.min(...bucket.map((b) => b.tier)),
                unitIndex: unit.ord,
                unitLabel: `Unit ${unit.ord}: ${shortName(unit.title || course.title)}`,
                frame: frameFor(unit),
                // Seed only the first card: the engine serves the last id in the
                // array, then picks the next unseen question for this skill itself.
                questionIds: [bucket[0].questionId]
            });
        });
        ingestCache.set(signature, { at: Date.now(), items });
        return items;
    }

    /**
     * Course plan (§15.2): unit order first, then the weakest skills inside a
     * unit, capped by the time budget the learner picked.
     */
    async function plan({ userId, courseId, minutes }) {
        const course = await loadCourse(courseId);
        if (!course) {
            const err = new Error('Course not found');
            err.status = 404;
            throw err;
        }
        const report = await readiness(courseId, { persist: true });

        // A creator's map outranks keyword matching: walk its units and skills in
        // the order they were drawn, then review each unit before moving on.
        try {
            const outlines = require('./outline')({ query, log: { warn } });
            const outlineItems = await outlines.planFromOutline(course, { maxItems: 40 });
            if (outlineItems.length) {
                return { course, report, items: outlineItems, unit: null, outline: true };
            }
        } catch (err) {
            warn(`[creator-impact] outline plan skipped: ${err.message}`);
        }

        const units = splitUnits(course.content);
        const unitSkills = new Map();
        // Best-effort unit per skill, used only to give a topped-up card the right
        // lesson text; it is never treated as a topic match.
        const unitHints = new Map();
        for (const unit of units) {
            const tokens = tokensOf(`${unit.title} ${unit.text}`);
            for (const skill of report.skills) {
                const nameTokens = tokensOf(skill.name);
                const titleTokens = tokensOf(unit.title);
                let hits = 0;
                let inTitle = 0;
                for (const t of nameTokens) {
                    if (tokens.has(t)) hits += 1;
                    if (titleTokens.has(t)) inTitle += 1;
                }
                if (!hits) continue;
                const coverage = hits / Math.max(1, nameTokens.size);
                const prev = unitSkills.get(skill.id);
                if (!prev || coverage > prev.coverage || hits > prev.hits) {
                    unitSkills.set(skill.id, { hits, inTitle, coverage, unit });
                }
                const hint = unitHints.get(skill.id);
                if (!hint || hits > hint.hits) unitHints.set(skill.id, { hits, unit });
            }
        }

        const mastery = require('./mastery');
        const mins = Number(minutes) || 20;
        // A course session should walk the course, not stop at the generic
        // three-card budget: one unit per ~3 minutes, up to eight.
        const count = Math.max(mastery.itemsForMinutes(mins), Math.min(8, Math.ceil(mins / 3)));
        let masteryRows = [];
        if (report.skills.length) {
            const placeholders = report.skills.map(() => '?').join(', ');
            masteryRows = await query(
                `SELECT skill_id, p, level FROM skill_mastery WHERE user_id = ? AND skill_id IN (${placeholders})`,
                [userId, ...report.skills.map((s) => s.id)]
            );
        }
        const masteryMap = new Map(masteryRows.map((r) => [Number(r.skill_id), { p: Number(r.p || 0), level: Number(r.level || 0) }]));

        // Unit order is the creator's, but inside a unit the weakest skill leads.
        const ordered = report.skills
            .map((skill) => {
                const hit = unitSkills.get(skill.id);
                const hint = unitHints.get(skill.id);
                const m = masteryMap.get(skill.id) || { p: 0, level: 0 };
                // One shared word is not a lesson: an AP Calculus unit that mentions
                // "work" used to pull in a physics skill, so a unit needs two token
                // hits, or one that appears in its own heading.
                // Most of the skill's own name has to live in the unit. Two common
                // words ("equations", "variables") used to drag an algebra skill
                // into a calculus unit and the lesson beneath it made no sense.
                const matched = Boolean(hit) && hit.coverage >= 0.6 && (hit.hits >= 2 || hit.inTitle >= 1);
                return {
                    skill,
                    matched,
                    unitOrd: matched ? hit.unit.ord : 99,
                    unit: matched ? hit.unit : null,
                    unitHint: hint ? hint.unit : null,
                    titleHits: hit ? hit.inTitle : 0,
                    p: m.p,
                    level: m.level
                };
            })
            .filter((row) => !hitIsMastered(row))
            .sort((a, b) => (a.unitOrd - b.unitOrd) || (b.titleHits - a.titleHits) || (a.p - b.p));

        // The creator's own questions lead. Token matching against the shared bank
        // is loose enough that an AP Calculus course can pull in an algebra skill
        // by sharing one word, which is how a calculus session turned into grade-8
        // practice. Their questions make a session that is actually this course.
        // The course is the guide, not the question source: every card comes from
        // the shared bank, chosen for the skill its unit actually teaches. This is
        // what stops a photosynthesis question appearing under partial fractions.
        const countById = new Map(report.skills.map((row) => [Number(row.id), Number(row.questions || 0)]));
        // `course.<id>.uN` skills are unit placeholders from the old ingestion: their
        // questions were spread across units by index, which is why an arc-length
        // card could sit under partial fractions. Plan real bank skills instead.
        const isPlaceholder = (row) => /^course\./.test(String(row.skill.code || ''));
        const realSkills = ordered.filter((row) => !isPlaceholder(row));
        const has = (row) => (countById.get(Number(row.skill.id)) || 0) > 0;
        // A master course is a course of units: one session covers one unit and the
        // next start moves to the next unit the learner has not finished yet. A
        // single-unit course has nowhere to go, so it keeps the course-wide plan.
        const multiUnit = units.length > 1;
        let unitTarget = null;
        if (multiUnit) {
            let doneRows = [];
            try {
                doneRows = await query(
                    `SELECT f.unit_index, SUM(CASE WHEN f.completed_at IS NOT NULL THEN 1 ELSE 0 END) AS done
                     FROM session_focus_items f
                     JOIN sessions s ON s.id = f.session_id
                     WHERE s.user_id = ? AND s.course_id = ?
                     GROUP BY f.unit_index`,
                    [userId, courseId]
                );
            } catch (_) {
                doneRows = [];
            }
            const doneBy = new Map(doneRows.map((r) => [Number(r.unit_index), Number(r.done || 0)]));
            // Unit indexes are stored 1-based: rows written before the column existed
            // default to 0, and a 0 must not look like "the first unit is finished".
            // A contents section is not a unit to practise.
            unitTarget =
                units.find(
                    (u) =>
                        !isMetaUnit(u.title) &&
                        (doneBy.get(Number(u.ord) + 1) || 0) === 0
                ) || null;
        }

        const qualified = realSkills.filter((row) => row.matched && has(row));
        // The unit's best-guess skills, with questions. A bank with no strong topic
        // match for a unit still gives that unit a session, and the card keeps its
        // own skill intro as the lesson, so nothing drifts to another chapter.
        const inTargetUnit = unitTarget
            ? realSkills.filter((row) => {
                  const where = row.unit || row.unitHint;
                  return Boolean(where) && Number(where.ord) === Number(unitTarget.ord) && has(row);
              })
            : [];
        let picked = inTargetUnit.length ? inTargetUnit.slice(0, count) : qualified.slice(0, count);
        if (!inTargetUnit.length && picked.length < count) {
            // Topped up from the rest of the bank so the session still fills its
            // time budget when a unit has no matching skill with questions.
            const chosen = new Set(picked.map((row) => Number(row.skill.id)));
            for (const row of realSkills) {
                if (picked.length >= count) break;
                if (chosen.has(Number(row.skill.id)) || !has(row)) continue;
                picked.push(row);
                chosen.add(Number(row.skill.id));
            }
        }
        if (!picked.length) picked = realSkills.slice(0, count);
        const unitInfo =
            inTargetUnit.length && unitTarget
                ? { ord: Number(unitTarget.ord), title: shortName(unitTarget.title || ''), total: units.length }
                : null;
        const unitLabel = unitInfo
            ? `Unit ${unitInfo.ord + 1} of ${unitInfo.total}: ${unitInfo.title}`
            : null;
        // A unit's prose is only this card's lesson when the unit is *about* the
        // skill. A chapter that mentions work in passing must not teach its own
        // topic while the card asks a work-energy question.
        const usesUnit = (row) => Boolean(row.unit) && row.titleHits >= 1;
        let introById = new Map();
        const unframed = picked.filter((row) => !usesUnit(row)).map((row) => Number(row.skill.id));
        if (unframed.length) {
            const marks = unframed.map(() => '?').join(', ');
            const introRows = await query(`SELECT id, intro_md FROM skills WHERE id IN (${marks})`, unframed);
            introById = new Map(introRows.map((r) => [Number(r.id), String(r.intro_md || '')]));
        }

        const items = picked.map((row, i) => {
            // A matched skill borrows its unit's words; a filler card must not, or the
            // lesson would describe a chapter it has nothing to do with.
            const intro = unframed.length ? introById.get(Number(row.skill.id)) || '' : '';
            const frame = usesUnit(row)
                ? frameFor(row.unit)
                : {
                      unit: row.unitHint ? row.unitHint.ord : 0,
                      title: row.skill.name,
                      digest: String(intro || `${row.skill.name}: work through this skill one step at a time.`)
                          .replace(/\s+/g, ' ')
                          .trim()
                          .slice(0, FRAME_CHARS),
                      truncated: false
                  };
            return {
                ord: i,
                skillId: row.skill.id,
                skillName: row.skill.name,
                isReview: 0,
                targetDots: 2,
                startTier: row.level >= 2 ? 3 : row.level >= 1 ? 2 : 1,
                unitIndex: ((row.unit || row.unitHint) ? (row.unit || row.unitHint).ord : 0) + 1,
                unitLabel,
                frame
            };
        });

        return { course, report, items, unit: unitInfo };
    }

    function hitIsMastered(row) {
        return row.level >= 4;
    }

    /**
     * Volunteer hours v2, per §15.4. Idempotent per (session, kind) because the
     * ledger has a unique key on it; a refusal is recorded too, so the creator
     * pane can explain a zero.
     */
    async function record({ sessionId, endedAt } = {}) {
        const rows = await query(
            `SELECT s.id, s.user_id, s.course_id, s.mode, s.minutes, s.started_at, s.ended_at, s.rating,
                    s.course_id AS cid
             FROM sessions s WHERE s.id = ? LIMIT 1`,
            [sessionId]
        );
        const session = rows[0];
        if (!session || !session.course_id) return { paid: false, reason: 'no-course', hours: 0 };

        const course = await loadCourse(session.course_id);
        if (!course) return { paid: false, reason: 'no-course', hours: 0 };
        const creatorId = Number(course.creator_id || 0);
        const learnerId = Number(session.user_id);

        // ---- gates that are pure refusals (§15.4 anti-gaming table) --------
        if (!creatorId) {
            return await writeLedger({ course, creatorId: 0, learnerId, sessionId, hours: 0, reason: 'no-creator' });
        }
        if (creatorId === learnerId) {
            return await writeLedger({ course, creatorId, learnerId, sessionId, hours: 0, reason: 'creator-is-learner' });
        }

        const started = new Date(session.started_at || Date.now()).getTime();
        const ended = new Date(session.ended_at || endedAt || Date.now()).getTime();
        const minutes = Math.max(0, Math.round((ended - started) / 60000));
        const itemRows = await query(
            'SELECT COUNT(*) AS c FROM session_focus_items WHERE session_id = ? AND completed_at IS NOT NULL',
            [sessionId]
        );
        const itemsDone = Number(itemRows[0]?.c || 0);
        if (minutes < MIN_MINUTES || itemsDone < MIN_ITEMS) {
            return await writeLedger({
                course,
                creatorId,
                learnerId,
                sessionId,
                hours: 0,
                reason: minutes < MIN_MINUTES ? 'too-short' : 'too-few-items',
                masteryGain: 0
            });
        }

        // ---- multipliers ---------------------------------------------------
        const report = await readiness(course.id, { persist: false });
        const ratingRows = await query(
            'SELECT AVG(rating) AS avg FROM sessions WHERE course_id = ? AND rating IS NOT NULL',
            [course.id]
        );
        const avgRating = Number(ratingRows[0]?.avg || 0);
        const gainRows = await query(
            "SELECT payload FROM session_events WHERE session_id = ? AND kind = 'item.done'",
            [sessionId]
        );
        const gains = gainRows
            .map((row) => parseJson(row.payload, null))
            .filter((p) => p && p.dotsAfter != null && p.dotsBefore != null)
            .map((p) => Number(p.dotsAfter) - Number(p.dotsBefore))
            .filter((n) => Number.isFinite(n));
        const avgGain = gains.length ? gains.reduce((a, b) => a + b, 0) / gains.length : 0;

        const readinessMult = report.multiplier;
        const qualityMult = qualityMultiplier(avgRating);
        const masteryMult = masteryMultiplier(avgGain);
        let hours = SESSION_HOURS * readinessMult * qualityMult * masteryMult;

        // ---- caps ----------------------------------------------------------
        const capped = await capRemaining(creatorId, course.id);
        if (hours > capped.remaining) hours = Math.max(0, capped.remaining);
        if (hours <= 0) {
            return await writeLedger({
                course,
                creatorId,
                learnerId,
                sessionId,
                hours: 0,
                reason: capped.reason || 'capped',
                readinessMult,
                qualityMult,
                masteryMult,
                masteryGain: avgGain
            });
        }

        // ---- the 2-distinct-learners gate, paid retroactively ---------------
        const learners = await eligibleLearners(course.id);
        if (learners.size < MIN_LEARNERS) {
            const written = await writeLedger({
                course,
                creatorId,
                learnerId,
                sessionId,
                hours: 0,
                reason: 'awaiting-second-learner',
                readinessMult,
                qualityMult,
                masteryMult,
                masteryGain: avgGain
            });
            return Object.assign(written, { pendingLearners: MIN_LEARNERS - learners.size });
        }

        const written = await writeLedger({
            course,
            creatorId,
            learnerId,
            sessionId,
            hours: round2(hours),
            reason: 'paid',
            readinessMult,
            qualityMult,
            masteryMult,
            masteryGain: avgGain
        });

        const backfilled = await backfill(course, creatorId);

        // ---- completion bonus ---------------------------------------------
        const completion = await awardCompletion(course, creatorId);

        try {
            await query('UPDATE courses SET sessions_taught = COALESCE(sessions_taught, 0) + 1 WHERE id = ?', [course.id]);
        } catch (_) {
            /* column added by the session schema; absent only on a cold DB */
        }

        return Object.assign(written, { backfilled, completion });
    }

    /** Learners with a session that met the minute/item bar, distinct. */
    async function eligibleLearners(courseId) {
        const rows = await query(
            `SELECT DISTINCT s.user_id
             FROM sessions s
             JOIN session_focus_items f ON f.session_id = s.id AND f.completed_at IS NOT NULL
             WHERE s.course_id = ? AND s.user_id IS NOT NULL
             GROUP BY s.user_id
             HAVING COUNT(*) >= ?`,
            [courseId, MIN_ITEMS]
        );
        return new Set(rows.map((r) => Number(r.user_id)));
    }

    async function capRemaining(creatorId, courseId) {
        const day = await query(
            'SELECT COALESCE(SUM(hours), 0) AS h FROM creator_impact_ledger WHERE creator_id = ? AND created_at >= CURRENT_DATE',
            [creatorId]
        );
        const weekStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const week = await query(
            'SELECT COALESCE(SUM(hours), 0) AS h FROM creator_impact_ledger WHERE creator_id = ? AND created_at >= ?',
            [creatorId, weekStart]
        );
        const course = await query(
            'SELECT COALESCE(SUM(hours), 0) AS h FROM creator_impact_ledger WHERE course_id = ? AND kind = ?',
            [courseId, 'session']
        );
        const left = Math.min(
            CAP_DAY - Number(day[0]?.h || 0),
            CAP_WEEK - Number(week[0]?.h || 0),
            CAP_COURSE - Number(course[0]?.h || 0)
        );
        const remaining = Math.max(0, round2(left));
        return { remaining, reason: remaining <= 0 ? 'capped' : null };
    }

    async function writeLedger({ course, creatorId, learnerId, sessionId, hours, reason, readinessMult = 1, qualityMult = 1, masteryMult = 1, masteryGain = 0 }) {
        let inserted = false;
        try {
            const res = await query(
                `INSERT IGNORE INTO creator_impact_ledger
                    (course_id, creator_id, learner_id, session_id, kind, hours, readiness_mult, quality_mult, mastery_mult, mastery_gain, paid_reason)
                 VALUES (?, ?, ?, ?, 'session', ?, ?, ?, ?, ?, ?)`,
                [course.id, creatorId, learnerId, sessionId, round2(hours), readinessMult, qualityMult, masteryMult, masteryGain, reason]
            );
            const header = Array.isArray(res) ? res[0] : res;
            inserted = (header && header.affectedRows ? header.affectedRows : 0) > 0;
        } catch (e) {
            info(`[impact] ledger write failed: ${e.message}`);
            return { paid: false, reason: 'ledger-error', hours: 0 };
        }
        // The ledger's unique key is what makes this idempotent: if the row was
        // already there, this session has been settled and must not pay again.
        if (!inserted) return { paid: false, reason: 'already-settled', hours: 0, sessionId };
        if (hours > 0) await addUserHours(creatorId, hours);
        return { paid: hours > 0, reason, hours: round2(hours), sessionId };
    }

    /** Sessions refused only because the second learner had not arrived yet. */
    async function backfill(course, creatorId) {
        const pending = await query(
            `SELECT * FROM creator_impact_ledger
             WHERE course_id = ? AND kind = 'session' AND hours = 0 AND paid_reason = 'awaiting-second-learner'`,
            [course.id]
        );
        let paid = 0;
        for (const row of pending) {
            const room = await capRemaining(creatorId, course.id);
            if (room.remaining <= 0) break;
            let hours = SESSION_HOURS * Number(row.readiness_mult || 1) * Number(row.quality_mult || 1) * Number(row.mastery_mult || 1);
            hours = Math.min(hours, room.remaining);
            await query('UPDATE creator_impact_ledger SET hours = ?, paid_reason = ? WHERE id = ?', [
                round2(hours),
                'paid-backfill',
                row.id
            ]);
            await addUserHours(creatorId, hours);
            paid += 1;
        }
        return paid;
    }

    /** One hour per distinct learner who reached 80% of the course, max 10. */
    async function awardCompletion(course, creatorId) {
        const rows = await query(
            `SELECT DISTINCT user_id FROM course_enrollment_progress
             WHERE course_id = ? AND progress_percentage >= 80`,
            [course.id]
        );
        const already = await query(
            "SELECT COALESCE(SUM(hours), 0) AS h, COUNT(*) AS c FROM creator_impact_ledger WHERE course_id = ? AND kind = 'completion'",
            [course.id]
        );
        let granted = Number(already[0]?.c || 0);
        let hours = 0;
        for (const row of rows) {
            if (granted >= COMPLETION_MAX) break;
            const learnerId = Number(row.user_id);
            if (learnerId === creatorId) continue;
            const existing = await query(
                "SELECT id FROM creator_impact_ledger WHERE course_id = ? AND kind = 'completion' AND learner_id = ? LIMIT 1",
                [course.id, learnerId]
            );
            if (existing.length) continue;
            const room = await capRemaining(creatorId, course.id);
            const pay = Math.min(COMPLETION_HOURS, room.remaining);
            if (pay <= 0) break;
            await query(
                `INSERT IGNORE INTO creator_impact_ledger
                    (course_id, creator_id, learner_id, session_id, kind, hours, paid_reason)
                 VALUES (?, ?, ?, 0, 'completion', ?, 'paid-completion')`,
                [course.id, creatorId, learnerId, round2(pay)]
            );
            await addUserHours(creatorId, pay);
            granted += 1;
            hours += pay;
        }
        return round2(hours);
    }

    async function addUserHours(userId, hours) {
        if (!(hours > 0)) return;
        try {
            await query('UPDATE users SET total_volunteer_hours = COALESCE(total_volunteer_hours, 0) + ? WHERE id = ?', [
                round2(hours),
                userId
            ]);
        } catch (e) {
            info(`[impact] hours update skipped: ${e.message}`);
        }
    }

    /** The creator pane (§15.5): the ledger, the funnel and where learners stall. */
    async function impact(courseId) {
        const course = await loadCourse(courseId);
        if (!course) {
            const err = new Error('Course not found');
            err.status = 404;
            throw err;
        }
        const totals = await query(
            `SELECT COALESCE(SUM(hours), 0) AS hours,
                    COUNT(DISTINCT learner_id) AS learners,
                    AVG(NULLIF(mastery_gain, 0)) AS gain,
                    SUM(CASE WHEN hours > 0 THEN 1 ELSE 0 END) AS paid_sessions,
                    SUM(CASE WHEN hours = 0 THEN 1 ELSE 0 END) AS refused_sessions
             FROM creator_impact_ledger WHERE course_id = ?`,
            [courseId]
        );
        const ratingRows = await query(
            'SELECT AVG(rating) AS avg, COUNT(rating) AS n FROM sessions WHERE course_id = ? AND rating IS NOT NULL',
            [courseId]
        );
        const stuck = await query(
            `SELECT sk.id, sk.name,
                    SUM(CASE WHEN a.correct = 0 THEN 1 ELSE 0 END) AS misses,
                    COUNT(*) AS attempts
             FROM practice_attempts a
             JOIN skills sk ON sk.id = a.skill_id
             JOIN course_skills cs ON cs.skill_id = a.skill_id AND cs.course_id = ?
             GROUP BY sk.id, sk.name
             HAVING SUM(CASE WHEN a.correct = 0 THEN 1 ELSE 0 END) > 0
             ORDER BY misses DESC LIMIT 5`,
            [courseId]
        );
        const funnelRows = await query(
            `SELECT
                COUNT(*) AS started,
                SUM(CASE WHEN progress_percentage >= 50 THEN 1 ELSE 0 END) AS half,
                SUM(CASE WHEN progress_percentage >= 80 THEN 1 ELSE 0 END) AS eighty,
                SUM(CASE WHEN completed = TRUE OR progress_percentage >= 100 THEN 1 ELSE 0 END) AS finished
             FROM course_enrollment_progress WHERE course_id = ?`,
            [courseId]
        );
        const ledger = await query(
            `SELECT id, learner_id, session_id, kind, hours, paid_reason, mastery_gain, created_at
             FROM creator_impact_ledger WHERE course_id = ? ORDER BY id DESC LIMIT 50`,
            [courseId]
        );

        const t = totals[0] || {};
        return {
            courseId: Number(courseId),
            title: course.title,
            learners: Number(t.learners || 0),
            hours: round2(t.hours || 0),
            avgGain: round2(t.gain || 0),
            rating: round2(ratingRows[0]?.avg || 0),
            ratingCount: Number(ratingRows[0]?.n || 0),
            paidSessions: Number(t.paid_sessions || 0),
            refusedSessions: Number(t.refused_sessions || 0),
            stuck: stuck.map((r) => ({
                skillId: Number(r.id),
                name: r.name,
                misses: Number(r.misses || 0),
                attempts: Number(r.attempts || 0)
            })),
            funnel: {
                started: Number(funnelRows[0]?.started || 0),
                half: Number(funnelRows[0]?.half || 0),
                eighty: Number(funnelRows[0]?.eighty || 0),
                finished: Number(funnelRows[0]?.finished || 0)
            },
            ledger: ledger.map((r) => ({
                id: Number(r.id),
                learnerId: Number(r.learner_id),
                sessionId: Number(r.session_id),
                kind: r.kind,
                hours: round2(r.hours),
                reason: r.paid_reason,
                masteryGain: round2(r.mastery_gain),
                createdAt: r.created_at
            }))
        };
    }

    /** Every course a creator owns, with the numbers the dashboard shows. */
    async function summaryForCreator(creatorId) {
        const courses = await query(
            'SELECT id, title, readiness_score FROM courses WHERE creator_id = ? ORDER BY id DESC LIMIT 50',
            [creatorId]
        );
        const out = [];
        let hours = 0;
        for (const course of courses) {
            const rows = await query(
                `SELECT COALESCE(SUM(hours), 0) AS h, COUNT(DISTINCT learner_id) AS learners, AVG(NULLIF(mastery_gain, 0)) AS gain
                 FROM creator_impact_ledger WHERE course_id = ?`,
                [course.id]
            );
            const row = rows[0] || {};
            hours += Number(row.h || 0);
            out.push({
                courseId: Number(course.id),
                title: course.title,
                readiness: Number(course.readiness_score || 0),
                learners: Number(row.learners || 0),
                hours: round2(row.h || 0),
                avgGain: round2(row.gain || 0)
            });
        }
        return { courses: out, hours: round2(hours) };
    }

    return {
        readiness,
        plan,
        ensureQuestionsForSkill,
        generateQuestionsForSkill,
        impact,
        record,
        summaryForCreator,
        splitUnits,
        frameFor
    };
}

module.exports = createCreatorImpact;
module.exports.splitUnits = splitUnits;
module.exports.stripHtml = stripHtml;
module.exports.WEIGHTS = WEIGHTS;
module.exports.READY_PASS = READY_PASS;
module.exports.constants = {
    SESSION_HOURS,
    COMPLETION_HOURS,
    COMPLETION_MAX,
    CAP_DAY,
    CAP_WEEK,
    CAP_COURSE,
    MIN_LEARNERS,
    MIN_MINUTES,
    MIN_ITEMS
};
