'use strict';

/**
 * A unit pack: the lesson a learner reads for one skill, and the practice
 * questions written from that lesson.
 *
 * The outline is the syllabus, not the script. It supplies the topic, the skill
 * names and the scope; the model writes its own teaching from that, decides how
 * many worked examples the idea needs, and then writes the questions from the
 * lesson it just wrote. That is what keeps the lesson and the cards at the same
 * difficulty — they used to be produced by two unrelated calls, so one was a
 * concept and the other a recall flashcard.
 *
 * Cached in `unit_packs` by (skill, learner level): a reload, a second learner,
 * or a resumed session re-reads the same pack instead of paying for it again.
 */

const skill = require('./vee-teaching-skill');
const toolDefs = require('./vee-tools');
const { runVeeAgent } = require('./vee-agent');
const readingLevel = require('./reading-level');
const objectiveFit = require('./objective-fit');

const LETTERS = 'ABCDEFGH';
const PACK_MIN = 8;
const PACK_MAX = 12;

const LESSON_MODEL = String(process.env.VEELEARN_LESSON_MODEL || '').trim() || 'anthropic/claude-haiku-5.5';
const LESSON_REASONING = /^(openai\/gpt-6-luna|anthropic\/claude-haiku)/i.test(LESSON_MODEL) ? { effort: 'none' } : null;
const QUESTION_MODEL = String(process.env.VEELEARN_OUTLINE_MODEL || '').trim() || 'anthropic/claude-haiku-5.5';

/** The lesson's fixed sections, in the order the page draws them. */
const LESSON_HEADINGS = [
    '## What this is',
    '## The method',
    '## Worked examples',
    '## Where it goes wrong',
    '## Try it yourself'
];

/**
 * The lesson brief. The outline's own words are context for the model, never a
 * script to paraphrase: "write your own lesson" is the point of the pack.
 */
function lessonPrompt({
    title,
    scope,
    misconceptions,
    unitLabel,
    courseTitle,
    targetTier,
    level,
    fresh,
    gradeBand
} = {}) {
    const traps = (Array.isArray(misconceptions) ? misconceptions : []).filter(Boolean).slice(0, 4);
    const readingRules = readingLevel.readingRules(gradeBand);
    const objectiveLine = objectiveFit.objectiveLockLine({ skillName: title, frameMd: scope, gradeBand });
    return [
        `Write the learning section of a course for this skill: ${title}.`,
        unitLabel ? `It is part of ${unitLabel}.` : '',
        courseTitle ? `Course: ${courseTitle}.` : '',
        readingRules ? `\n${readingRules}` : '',
        objectiveLine ? `\n${objectiveLine}` : '',
        '',
        'The course outline below is the syllabus, not the lesson. It is background only: use at most a',
        'small part of it to know the topic and the scope. It names the topic and the skills.',
        'Do NOT paraphrase it, quote it, restate it as a plan, or copy its sentences. Teach the idea',
        'itself, in your own words and with your own examples, as a teacher would at a whiteboard.',
        'Everything that does the teaching (explanations, examples, questions, checks) must be yours.',
        '',
        scope ? `Outline scope (background only):\n${String(scope).slice(0, 4000)}` : '',
        traps.length ? `Traps the learner is likely to fall into (cover each one):\n- ${traps.join('\n- ')}` : '',
        '',
        `Write these sections, with these exact headings, and nothing before the first one:`,
        '',
        '## What this is',
        'Three to five short paragraphs that teach the idea: what it is, why it works, when to reach for it, and how it connects to what the learner already knows. Use $...$ for math. Include at least one diagram code block (one to three in total), placed where the picture makes the idea click.',
        '',
        '## The method',
        'A numbered attack plan (4 to 7 steps) that works for ANY question of this type: what to look at first, what to write down, what to do next, how to check the answer. This is the part the learner will follow on their own, so make every step an action, not a description.',
        '',
        '## Worked examples',
        'Three to six worked examples, easiest first. Write as many as this idea genuinely needs, never fewer than three. Start each one with a "### Example 1: the simplest case" style heading, say in one line why it is harder than the one before, then write the problem, then solve it completely with numbered steps. Every step says what was done and why. Finish each example with a line "**Answer:** ...". The LAST example must be the same kind of question and the same difficulty as the hardest practice question for this skill (tier ' + Number(targetTier || 3) + ' of 4), because the lesson has to end where the questions begin.',
        '',
        '## Where it goes wrong',
        'The two or three mistakes learners actually make here, each with the check that catches it. Start each bullet with the mistake in bold, then the check.',
        '',
        '## Try it yourself',
        'Write two or three multiple-choice checks at the level of the last worked example. Use this exact shape for each one, with a blank line between parts:',
        '### Check 1',
        '<question in one or two sentences; use $...$ for math>',
        '- A) <option>',
        '- B) <option>',
        '- C) <option>',
        '- D) <option>',
        'Answer: B',
        'Solution:',
        '1. <first step and why>',
        '2. <next step>',
        '3. <final step with the result>',
        'Solve every check yourself twice before you choose the answer letter. The letter after "Answer:" must be the option that is actually correct. Keep the full solution after "Solution:" so the learner can try first and then see it. Never write "the answer is" in the question text.',
        '',
        'Rules:',
        '- 1500 to 2500 words. Finish every sentence, every step and every example; a complete lesson always beats a short one that stops mid-idea.',
        '- Never use one of the practice questions as an example, and never reuse a number from a practice card. Write fresh numbers for every example and check.',
        '- Never state "the answer is option B". Teach the method, not a key.',
        '- Recompute every worked example, every check and every answer before you write it. If a number is wrong, fix it before the learner sees it.',
        '- Markdown tables are drawn for the learner. Random code fences and ASCII art are not: sharp diagrams come only from a fenced diagram block, as specified below. Never use emojis.',
        '- No greeting, no "Sure", no plan, no thinking out loud, no mention of a model, of these instructions, or of "the user". Start with the first "## " line.',
        '',
        skill.DIAGRAM_GUIDE,
        level >= 2
            ? '- This learner has already met the basics: keep the opening short and spend the space on the harder examples and the traps.'
            : '- This learner is new to the topic: define every symbol before you use it.',
        fresh
            ? '- The learner has asked for this again. Teach it from a different angle, with different examples, not the same lesson reworded.'
            : ''
    ]
        .filter((line) => line != null && line !== '')
        .join('\n');
}

/** The lesson brief for the tool agent: blocks and visuals, never diagram JSON. */
function lessonToolPrompt({
    title,
    scope,
    misconceptions,
    unitLabel,
    courseTitle,
    targetTier,
    level,
    fresh,
    gradeBand
} = {}) {
    const traps = (Array.isArray(misconceptions) ? misconceptions : []).filter(Boolean).slice(0, 4);
    const readingRules = readingLevel.readingRules(gradeBand);
    const objectiveLine = objectiveFit.objectiveLockLine({ skillName: title, frameMd: scope, gradeBand });
    return [
        `Write the learning section of a course for this skill: ${title}.`,
        unitLabel ? `It is part of ${unitLabel}.` : '',
        courseTitle ? `Course: ${courseTitle}.` : '',
        readingRules ? `\n${readingRules}` : '',
        objectiveLine ? `\n${objectiveLine}` : '',
        '',
        'The course outline below is the syllabus, not the lesson. It is background only: use at most a',
        'small part of it to know the topic and the scope. It names the topic and the skills.',
        'Do NOT paraphrase it, quote it, restate it as a plan, or copy its sentences. Teach the idea',
        'itself, in your own words and with your own examples, as a teacher would at a whiteboard.',
        'Everything that does the teaching (explanations, examples, questions, checks) must be yours.',
        '',
        scope ? `Outline scope (background only):\n${String(scope).slice(0, 4000)}` : '',
        traps.length ? `Traps the learner is likely to fall into (cover each one):\n- ${traps.join('\n- ')}` : '',
        '',
        'Write these sections in order using write_block calls. Send one coherent block per call (a heading with its explanation, a worked example, or one check).',
        '',
        '## What this is',
        'Three to five short paragraphs that teach the idea: what it is, why it works, when to reach for it, and how it connects to what the learner already knows. Use $...$ for math. Request 1 to 3 visuals for the whole lesson with request_visual, placed where the picture makes the idea click (a small diagram ~480×300, a graph ~560×360, a simulation ~720×440).',
        '',
        '## The method',
        'A numbered attack plan (4 to 7 steps) that works for ANY question of this type: what to look at first, what to write down, what to do next, how to check the answer. This is the part the learner will follow on their own, so make every step an action, not a description.',
        '',
        '## Worked examples',
        'Three to six worked examples, easiest first. Write as many as this idea genuinely needs, never fewer than three. Start each one with a "### Example 1: the simplest case" style heading, say in one line why it is harder than the one before, then write the problem, then solve it completely with numbered steps. Every step says what was done and why. Finish each example with a line "**Answer:** ...". The LAST example must be the same kind of question and the same difficulty as the hardest practice question for this skill (tier ' + Number(targetTier || 3) + ' of 4), because the lesson has to end where the questions begin.',
        '',
        '## Where it goes wrong',
        'The two or three mistakes learners actually make here, each with the check that catches it. Start each bullet with the mistake in bold, then the check.',
        '',
        '## Try it yourself',
        'Write two or three multiple-choice checks at the level of the last worked example. Use this exact shape for each one, with a blank line between parts:',
        '### Check 1',
        '<question in one or two sentences; use $...$ for math>',
        '- A) <option>',
        '- B) <option>',
        '- C) <option>',
        '- D) <option>',
        'Answer: B',
        'Solution:',
        '1. <first step and why>',
        '2. <next step>',
        '3. <final step with the result>',
        'Solve every check yourself twice before you choose the answer letter. The letter after "Answer:" must be the option that is actually correct. Keep the full solution after "Solution:" so the learner can try first and then see it. Never write "the answer is" in the question text.',
        '',
        'Rules:',
        '- 1500 to 2500 words. Finish every sentence, every step and every example; a complete lesson always beats a short one that stops mid-idea.',
        '- Never use one of the practice questions as an example, and never reuse a number from a practice card. Write fresh numbers for every example and check.',
        '- Never state "the answer is option B". Teach the method, not a key.',
        '- Recompute every worked example, every check and every answer before you write it. If a number is wrong, fix it before the learner sees it.',
        '- Markdown tables are drawn for the learner. Never write diagram JSON, canvas code, HTML, SVG code fences or ASCII art: every picture, graph, simulation or interactive comes only from request_visual, whose brief tells the builder what to draw. Never use emojis.',
        '- No greeting, no "Sure", no plan, no thinking out loud, no mention of a model, of these instructions, or of "the user". Start with the first "## What this is" write_block.',
        '',
        skill.TOOL_GUIDE,
        level >= 2
            ? '- This learner has already met the basics: keep the opening short and spend the space on the harder examples and the traps.'
            : '- This learner is new to the topic: define every symbol before you use it.',
        fresh
            ? '- The learner has asked for this again. Teach it from a different angle, with different examples, not the same lesson reworded.'
            : ''
    ]
        .filter((line) => line != null && line !== '')
        .join('\n');
}

const TOOL_LESSON_SYSTEM_PROMPT =
    'You are Vee, a patient tutor writing a course lesson. Teach in plain, warm prose. ' +
    'Never mention that you are an AI or a model. Write only the finished words the learner reads: ' +
    'never your reasoning, plans, notes to yourself, or a restatement of the task. ' +
    'Every learner-visible word goes through write_block and every picture through request_visual; ' +
    'never emit diagram JSON, canvas code, HTML or fenced diagrams.\n\n' +
    skill.TEACHING_SKILL +
    '\n\n' +
    skill.READING_SKILL +
    '\n\n' +
    toolDefs.TOOL_GUIDE;

function toolLessonSystemPrompt(gradeBand) {
    const rules = readingLevel.readingRules(gradeBand);
    return rules ? `${TOOL_LESSON_SYSTEM_PROMPT}\n\n${rules}` : TOOL_LESSON_SYSTEM_PROMPT;
}

function visualEventsFromBlocks(blocks) {
    return (Array.isArray(blocks) ? blocks : [])
        .filter((b) => b && b.type === 'visual' && b.visualId)
        .map((b) => ({
            id: b.id,
            visualId: b.visualId,
            kind: b.kind || 'interactive',
            title: b.title || 'Learning visual',
            width: Number(b.width) || 600,
            height: Number(b.height) || 380,
            alt: b.alt || b.title || '',
            where: b.where || 'here',
            afterId: b.afterId || null
        }));
}

function parseStoredBlocks(raw) {
    if (!raw) return null;
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!Array.isArray(parsed) || !parsed.length) return null;
        const clean = parsed
            .filter((b) => b && (b.type === 'markdown' || b.type === 'visual'))
            .map((b) => {
                if (b.type === 'visual') {
                    if (!b.visualId) return null;
                    return {
                        id: String(b.id || `v_${b.visualId}`),
                        type: 'visual',
                        visualId: String(b.visualId),
                        kind: b.kind || 'interactive',
                        title: b.title || 'Learning visual',
                        width: Number(b.width) || 600,
                        height: Number(b.height) || 380,
                        alt: b.alt || b.title || '',
                        where: b.where || 'here',
                        afterId: b.afterId || null
                    };
                }
                const markdown = String(b.markdown || '').trim();
                if (!markdown) return null;
                return { id: String(b.id || `b_${Math.random().toString(36).slice(2, 8)}`), type: 'markdown', markdown };
            })
            .filter(Boolean);
        return clean.length ? clean : null;
    } catch (_) {
        return null;
    }
}

/** The questions brief: written from the lesson, laddered 1 → target tier. */
function questionsPrompt({ title, lessonMd, targetTier, count, avoid, gradeBand } = {}) {
    const howMany = Math.max(PACK_MIN, Math.min(PACK_MAX, Number(count) || PACK_MIN));
    const tier = Math.min(4, Math.max(2, Number(targetTier) || 3));
    const avoidStems = (Array.isArray(avoid) ? avoid : [])
        .map((s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 180))
        .filter(Boolean)
        .slice(0, 12);
    const readingRules = readingLevel.readingRules(gradeBand);
    const objectiveLine = objectiveFit.objectiveLockLine({ skillName: title, lessonMd, gradeBand });
    return [
        `You write practice questions for the lesson below (skill: ${title}).`,
        '',
        'Reply with JSON only, no prose and no code fences. Shape:',
        '{"questions":[{"stem":"...","options":["...","...","...","..."],"answer":0,"tier":1,"hints":["...","...","..."],"steps":["...","..."],"explanation":"..."}]}',
        '',
        `Write ${howMany} questions, easiest first, climbing from tier 1 to tier ${tier}.`,
        `The last two must be tier ${tier}: the same kind of question, and the same difficulty, as the hardest worked example in the lesson.`,
        'Every question must test exactly the skill just taught in the lesson: the same operation, the same representation and grade-appropriate numbers. Never introduce a new operation. If the lesson teaches counting objects, every question counts objects - no addition or subtraction equations. If the lesson teaches addition, no subtraction questions, and vice versa.',
        'Every question must be solvable with the method the lesson teaches. Never use a technique the lesson does not show.',
        'Do not repeat a worked example from the lesson with the same numbers.',
        'Write your own fresh questions from the idea; the lesson is your guide to the level and method, not a list to copy.',
        'Before you choose the answer, solve each question completely yourself in the steps. Only set the answer to the option that matches your computed result, then check it again (substitute back or redo the arithmetic). Never guess the key.',
        'Distractors must be the mistakes a learner really makes (a sign error, a swapped operation, forgetting a term), not random numbers.',
        'answer is the 0-based index of the correct option. Use LaTeX with $...$ for math. Never use emojis or ASCII art.',
        'hints are a ladder of exactly three: hint 1 names what to notice, hint 2 names the next concrete step, hint 3 leaves only the final arithmetic. No hint may state the answer or name the correct option.',
        'steps are the worked method in 2 to 4 short lines, the last line being the result.',
        'explanation says why the right answer works and why the tempting wrong one fails.',
        readingRules ? `\n${readingRules}` : '',
        objectiveLine ? `\n${objectiveLine}` : '',
        '',
        avoidStems.length ? `Do not repeat or paraphrase these existing questions:\n- ${avoidStems.join('\n- ')}` : '',
        '',
        `Lesson:\n${String(lessonMd || '').slice(0, 8000)}`
    ]
        .filter((line) => line != null && line !== '')
        .join('\n');
}

/** The model's JSON, forgivingly parsed. */
function parseJsonLoose(text) {
    const raw = String(text || '')
        .replace(/```(?:json)?/gi, '')
        .trim();
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    if (a === -1 || b === -1) return null;
    try {
        return JSON.parse(raw.slice(a, b + 1));
    } catch (_) {
        return null;
    }
}

function normaliseOptionText(value) {
    return String(value == null ? '' : value)
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Validate one model-written question. Anything that cannot be graded
 * deterministically is dropped rather than shown with a guessed key.
 */
function cleanQuestion(raw, { tierMax = 3 } = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const stem = normaliseOptionText(raw.stem).slice(0, 900);
    if (stem.length < 8) return null;
    const texts = (Array.isArray(raw.options) ? raw.options : [])
        .map(normaliseOptionText)
        .filter(Boolean)
        .slice(0, 6);
    if (texts.length < 3) return null;
    const uniq = new Set(texts.map((t) => t.toLowerCase()));
    if (uniq.size < 3) return null;

    let key = null;
    if (typeof raw.answer === 'number' && texts[raw.answer] != null) key = raw.answer;
    else if (typeof raw.answer === 'string') {
        const want = normaliseOptionText(raw.answer).toLowerCase();
        const at = texts.findIndex((t) => t.toLowerCase() === want);
        if (at >= 0) key = at;
        else if (want.length === 1 && LETTERS.toLowerCase().includes(want)) {
            const i = LETTERS.toLowerCase().indexOf(want);
            if (i < texts.length) key = i;
        }
    }
    if (key == null) return null;

    // Shuffle so the key is not always A: a bank where A is always right teaches
    // learners to click A.
    const order = texts.map((t, i) => i);
    for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
    }
    const options = order.map((from, i) => ({ k: LETTERS[i], t: texts[from] }));
    const answerAt = order.indexOf(key);

    const hints = (Array.isArray(raw.hints) ? raw.hints : [])
        .map(normaliseOptionText)
        .filter(Boolean)
        .slice(0, 3);
    const steps = (Array.isArray(raw.steps) ? raw.steps : [])
        .map(normaliseOptionText)
        .filter(Boolean)
        .slice(0, 4);
    const explanation = normaliseOptionText(raw.explanation).slice(0, 700);

    return {
        stem,
        options,
        answer: options[answerAt] ? options[answerAt].k : 'A',
        tier: Math.min(tierMax, Math.max(1, parseInt(raw.tier, 10) || 1)),
        hints: hints.length ? hints : steps.slice(0, 2),
        steps: steps.length ? steps : explanation ? [explanation] : [],
        explanation
    };
}

function createUnitPack({ query, log, chatStream, clean, visualJobs, agentStreamChat } = {}) {
    const info = (log && log.info) || (() => {});
    const warn = (log && log.warn) || ((m) => console.warn(m));
    const cleanLesson = typeof clean === 'function' ? clean : (t) => String(t || '').trim();

    // One lesson and one question batch in flight per (skill, level). Two tabs
    // opening the same unit must not write two packs, and the question writer
    // must not start a second lesson while the first one is still streaming.
    const running = new Map();
    const lessonInflight = new Map();
    const agentInflight = new Map();

    async function loadRow(skillId, learnerLevel, gradeBand) {
        try {
            const rows = await query(
                'SELECT id, skill_id, learner_level, lesson_md, lesson_blocks, question_ids, lesson_at, prompt_version FROM unit_packs WHERE skill_id = ? AND learner_level = ? LIMIT 1',
                [Number(skillId), Number(learnerLevel || 0)]
            );
            const row = rows[0] || null;
            if (!row) return null;
            // Low-grade packs written before the reading-level rules are stale:
            // treat them as a cache miss so the lesson regenerates in simple words.
            if (!readingLevel.packCacheFresh(row, gradeBand)) return null;
            return row;
        } catch (e) {
            info(`[unit-pack] cache read skipped: ${e.message}`);
            return null;
        }
    }

    async function saveRow(
        skillId,
        learnerLevel,
        { lessonMd, lessonBlocks, questionIds, gradeBand, invalidateQuestions = false } = {}
    ) {
        const level = Number(learnerLevel || 0);
        const blocksJson =
            lessonBlocks !== undefined && lessonBlocks !== null ? JSON.stringify(lessonBlocks).slice(0, 1000000) : null;
        const promptVersion = readingLevel.packPromptVersion(gradeBand);
        try {
            await query(
                `INSERT IGNORE INTO unit_packs (skill_id, learner_level, lesson_md, question_ids, lesson_blocks, lesson_at, prompt_version)
                 VALUES (?, ?, ?, ?, ?, NOW(), ?)`,
                [
                    Number(skillId),
                    level,
                    lessonMd != null ? String(lessonMd).slice(0, 60000) : null,
                    questionIds ? JSON.stringify(questionIds.slice(0, 40)) : null,
                    blocksJson,
                    promptVersion
                ]
            );
            if (lessonMd != null) {
                await query('UPDATE unit_packs SET lesson_md = ?, lesson_at = NOW() WHERE skill_id = ? AND learner_level = ?', [
                    String(lessonMd).slice(0, 60000),
                    Number(skillId),
                    level
                ]);
            }
            if (lessonMd != null || blocksJson != null) {
                // A markdown-only rewrite must drop old ordered blocks, or the next
                // cached read would keep rendering the previous lesson's blocks.
                await query('UPDATE unit_packs SET lesson_blocks = ?, lesson_at = NOW() WHERE skill_id = ? AND learner_level = ?', [
                    blocksJson,
                    Number(skillId),
                    level
                ]);
            }
            if (questionIds) {
                await query('UPDATE unit_packs SET question_ids = ? WHERE skill_id = ? AND learner_level = ?', [
                    JSON.stringify(questionIds.slice(0, 40)),
                    Number(skillId),
                    level
                ]);
            } else if (invalidateQuestions) {
                // A new lesson invalidates the questions written from the old one;
                // prompt_version alone would make the stale ids look fresh.
                await query('UPDATE unit_packs SET question_ids = ? WHERE skill_id = ? AND learner_level = ?', [
                    null,
                    Number(skillId),
                    level
                ]);
            }
            await query('UPDATE unit_packs SET prompt_version = ? WHERE skill_id = ? AND learner_level = ?', [
                promptVersion,
                Number(skillId),
                level
            ]);
        } catch (e) {
            info(`[unit-pack] cache write skipped: ${e.message}`);
        }
    }

    /**
     * The lesson for a skill. Cached; `fresh` asks for a different explanation
     * (that is what "Explain it again" means) and replaces the stored one.
     */
    async function lesson({
        skillId,
        learnerLevel = 0,
        title,
        scope,
        misconceptions,
        unitLabel,
        courseTitle,
        targetTier = 3,
        gradeBand,
        onDelta,
        onBlock,
        onBlockDelta,
        onVisualEvent,
        fresh = false
    } = {}) {
        const emitStoredBlocks = (blocks) => {
            let prev = null;
            for (const block of blocks) {
                if (block.type === 'markdown') {
                    if (typeof onBlock === 'function') {
                        onBlock({ id: block.id, markdown: block.markdown, mode: 'append', afterId: prev });
                    }
                    prev = block.id;
                } else if (block.type === 'visual' && typeof onVisualEvent === 'function') {
                    onVisualEvent({
                        id: block.id,
                        visualId: block.visualId,
                        kind: block.kind,
                        title: block.title,
                        width: block.width,
                        height: block.height,
                        alt: block.alt,
                        where: prev ? 'after_block' : 'here',
                        afterId: prev
                    });
                    prev = block.id;
                }
            }
        };
        const cached = fresh ? null : await loadRow(skillId, learnerLevel, gradeBand);
        if (cached && cached.lesson_md && String(cached.lesson_md).trim().length >= 120) {
            const stored = String(cached.lesson_md);
            const storedBlocks = parseStoredBlocks(cached.lesson_blocks);
            if (storedBlocks && storedBlocks.some((b) => b.type === 'markdown')) {
                // New-style cached lesson: ordered blocks + persisted visual
                // references. Visuals keep their own jobs, so a reload simply
                // re-renders/polls them instead of rebuilding the lesson.
                const visuals = visualEventsFromBlocks(storedBlocks);
                if (fresh) {
                    // fall through to rewrite below
                } else {
                    emitStoredBlocks(storedBlocks);
                    return {
                        ok: true,
                        text: toolDefs.blocksToMarkdown(storedBlocks),
                        blocks: storedBlocks,
                        visuals,
                        cached: true,
                        fallback: false
                    };
                }
            } else {
                // Older cached lessons may have no diagram (or a broken one): repair on
                // read so every lesson the learner opens has a picture to look at.
                const fixed = skill.ensureLessonDiagram(stored);
                if (fixed.changed) await saveRow(skillId, learnerLevel, { lessonMd: fixed.text, gradeBand });
                const text = fixed.text;
                if (typeof onDelta === 'function') onDelta(text);
                return { ok: true, text, cached: true, fallback: false };
            }
        }

        // ---- tool-agent lesson: Haiku writes blocks and asks DeepSeek for
        // visuals while it keeps teaching. Legacy chatStream lesson stays as the
        // fallback path below when the agent cannot write a single block.
        if (visualJobs) {
            const agentKey = `${Number(skillId)}|${Number(learnerLevel || 0)}`;
            const busyAgent = fresh ? null : agentInflight.get(agentKey);
            if (busyAgent) {
                const prior = await busyAgent.catch(() => null);
                if (prior && prior.ok && prior.blocks && prior.blocks.length) {
                    emitStoredBlocks(prior.blocks);
                    return {
                        ok: true,
                        text: prior.text,
                        blocks: prior.blocks,
                        visuals: prior.visuals || visualEventsFromBlocks(prior.blocks),
                        cached: true,
                        fallback: false
                    };
                }
            }
            {
                const prompt = lessonToolPrompt({
                    title: title || 'this skill',
                    scope,
                    misconceptions,
                    unitLabel,
                    courseTitle,
                    targetTier,
                    level: Number(learnerLevel || 0),
                    fresh,
                    gradeBand
                });
                const context =
                    `Lesson on ${title || 'this skill'}. ` +
                    (unitLabel ? `${unitLabel}. ` : '') +
                    (scope ? String(scope).slice(0, 1200) : '');
                const work = (async () => {
                    const agentOut = await runVeeAgent({
                        messages: [
                            { role: 'system', content: toolLessonSystemPrompt(gradeBand) },
                            { role: 'user', content: prompt }
                        ],
                        maxVisuals: 3,
                        maxRounds: 28,
                        budgetMs: 180000,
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
                                context,
                                leaksAnswer: false
                            });
                            if (!started || !started.job) throw new Error('The visual builder did not start');
                            return { id: started.job.id, status: started.job.status || 'building' };
                        },
                        onVisualEvent,
                        streamChat: agentStreamChat,
                        log
                    });
                    if (!agentOut || !agentOut.ok || !agentOut.blocks || !agentOut.blocks.length) return null;
                    const blocks = agentOut.blocks.slice();
                    let visuals = Array.isArray(agentOut.visuals) ? agentOut.visuals.slice() : [];
                    // A new lesson must have at least one visual. The prompt asks Haiku
                    // for 1–3; if it forgot, start one on the lesson's central idea so
                    // the page is never all text.
                    if (!visuals.length) {
                        try {
                            const visualTitle = `${title || 'Lesson'} diagram`.slice(0, 80);
                            const started = await visualJobs.start({
                                kind: 'diagram',
                                title: visualTitle,
                                brief: `Create a clear, responsive teaching diagram for the lesson "${title || 'this skill'}": show its central idea visually with labelled parts and a short step-by-step or interactive element where useful. Keep every label mathematically accurate to this lesson.`,
                                width: 560,
                                height: 360,
                                alt: `Teaching diagram for ${title || 'this lesson'}`.slice(0, 300),
                                context,
                                leaksAnswer: false
                            });
                            if (started && started.job) {
                                const last = blocks[blocks.length - 1];
                                const afterId = last ? last.id : null;
                                const id = `v_${Date.now().toString(36)}`;
                                blocks.push({
                                    id,
                                    type: 'visual',
                                    visualId: started.job.id,
                                    kind: 'diagram',
                                    title: visualTitle,
                                    width: 560,
                                    height: 360,
                                    alt: `Teaching diagram for ${title || 'this lesson'}`.slice(0, 300),
                                    afterId
                                });
                                const event = {
                                    id,
                                    visualId: started.job.id,
                                    kind: 'diagram',
                                    title: visualTitle,
                                    width: 560,
                                    height: 360,
                                    alt: `Teaching diagram for ${title || 'this lesson'}`.slice(0, 300),
                                    where: afterId ? 'after_block' : 'here',
                                    afterId
                                };
                                visuals.push(event);
                                if (typeof onVisualEvent === 'function') onVisualEvent(event);
                            }
                        } catch (e) {
                            info(`[unit-pack] lesson fallback visual skipped: ${e.message}`);
                        }
                    }
                    const lessonText = toolDefs.blocksToMarkdown(blocks);
                    const guard = readingLevel.readabilityGuard(lessonText, gradeBand);
                    if (!guard.ok) {
                        info(`[unit-pack] tool lesson readability guard: ${guard.issues.join('; ')} — falling back to the guarded lesson writer`);
                        return null;
                    }
                    await saveRow(skillId, learnerLevel, {
                        lessonMd: lessonText,
                        lessonBlocks: blocks,
                        gradeBand,
                        invalidateQuestions: true
                    });
                    return {
                        ok: true,
                        text: lessonText,
                        blocks,
                        visuals,
                        cached: false,
                        fallback: false
                    };
                })().catch((e) => {
                    info(`[unit-pack] tool lesson failed: ${e.message}`);
                    return null;
                });
                if (!fresh) {
                    agentInflight.set(agentKey, work);
                    const forgetAgent = () => setTimeout(() => agentInflight.delete(agentKey), 5000);
                    work.then(forgetAgent, forgetAgent);
                }
                const made = await work;
                if (made) return made;
                info('[unit-pack] tool lesson produced no blocks — trying legacy lesson fallback');
            }
        }

        // A lesson is already being written for this skill (the intro is streaming
        // while the first card is prefetched): wait for that one instead of paying
        // for a second, different lesson.
        const key = `${Number(skillId)}|${Number(learnerLevel || 0)}`;
        const busy = fresh ? null : lessonInflight.get(key);
        if (busy) {
            const text = await busy.catch(() => '');
            if (text) {
                if (typeof onDelta === 'function') onDelta(String(text));
                return { ok: true, text: String(text), cached: true, fallback: false };
            }
        }

        const prompt = lessonPrompt({
            title: title || 'this skill',
            scope,
            misconceptions,
            unitLabel,
            courseTitle,
            targetTier,
            level: Number(learnerLevel || 0),
            fresh,
            gradeBand
        });

        if (typeof chatStream !== 'function') {
            return { ok: true, text: '', cached: false, fallback: true };
        }

        const attempt = async (extra) => {
            const body = extra ? `${prompt}\n\n${extra}` : prompt;
            try {
                return await chatStream(
                    [
                        { role: 'system', content: skill.lessonSystemPrompt(gradeBand) },
                        { role: 'user', content: body }
                    ],
                    {
                        model: LESSON_MODEL,
                        reasoning: LESSON_REASONING || undefined,
                        max_tokens: 12000,
                        temperature: 0.5,
                        budgetMs: 180000,
                        onDelta
                    }
                );
            } catch (err) {
                info(`[unit-pack] lesson call failed: ${err.message}`);
                return '';
            }
        };

        const work = (async () => {
            let raw = await attempt('');
            let text = cleanLesson(String(raw || '').trim(), { requireHeading: true });
            // A reply with no heading is a preamble, a plan or an echo of the brief —
            // not a lesson. One tighter retry before giving up, because the old code
            // showed the outline's instructions to the learner as if they were teaching.
            if (!text) {
                info('[unit-pack] lesson had no heading — retrying once');
                raw = await attempt(
                    'Write the lesson again. Your reply must begin with the line "## What this is" and must not contain any preamble, plan or quotation of this brief.'
                );
                text = cleanLesson(String(raw || '').trim(), { requireHeading: true });
            }
            if (!text) return '';
            const guard = readingLevel.readabilityGuard(text, gradeBand);
            if (!guard.ok) {
                info(`[unit-pack] readability retry: ${guard.issues.join('; ')}`);
                const retryRaw = await attempt(guard.retryInstruction);
                const retryText = cleanLesson(String(retryRaw || '').trim(), { requireHeading: true });
                if (retryText) {
                    const retryGuard = readingLevel.readabilityGuard(retryText, gradeBand);
                    if (retryGuard.ok || retryGuard.issues.length <= guard.issues.length) text = retryText;
                }
            }
            const fixed = skill.ensureLessonDiagram(text);
            text = fixed.text;
            await saveRow(skillId, learnerLevel, { lessonMd: text, gradeBand, invalidateQuestions: true });
            return text;
        })();

        if (!fresh) {
            lessonInflight.set(key, work);
            const forget = () => setTimeout(() => lessonInflight.delete(key), 5000);
            work.then(forget, forget);
        }
        const text = await work;
        if (!text) return { ok: true, text: '', cached: false, fallback: true };
        return { ok: true, text, cached: false, fallback: false };
    }

    /** The cached question ids for a pack, in the order they were written. */
    async function cachedQuestions(skillId, learnerLevel, gradeBand) {
        const row = await loadRow(skillId, learnerLevel, gradeBand);
        if (!row || !row.question_ids) return [];
        try {
            const ids = JSON.parse(row.question_ids);
            return Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
        } catch (_) {
            return [];
        }
    }

    async function insertQuestion(skillId, courseId, item) {
        const crypto = require('crypto');
        const stemHash = crypto.createHash('sha256').update(item.stem).digest('hex');
        try {
            await query(
                `INSERT IGNORE INTO qbank_items
                    (skill_id, tier, qtype, stem, stem_hash, options, answer, hints, solution_steps, source, course_id, live)
                 VALUES (?, ?, 'mcq', ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                [
                    Number(skillId),
                    Number(item.tier || 1),
                    item.stem,
                    stemHash,
                    JSON.stringify(item.options),
                    item.answer,
                    JSON.stringify(item.hints || []),
                    JSON.stringify(item.steps || []),
                    courseId ? 'course' : 'authored',
                    courseId ? Number(courseId) : null
                ]
            );
            const rows = await query('SELECT id FROM qbank_items WHERE stem_hash = ? LIMIT 1', [stemHash]);
            return rows[0] ? Number(rows[0].id) : null;
        } catch (e) {
            warn(`[unit-pack] question skipped: ${e.message}`);
            return null;
        }
    }

    /**
     * Write (or reuse) the practice questions for a pack. They are written from
     * the lesson, so a card can never test something the lesson did not teach.
     */
    async function questions({
        skillId,
        learnerLevel = 0,
        title,
        scope,
        misconceptions,
        unitLabel,
        courseTitle,
        courseId,
        targetTier = 3,
        gradeBand,
        count = PACK_MIN,
        force = false
    } = {}) {
        const key = `${Number(skillId)}|${Number(learnerLevel || 0)}`;
        // A pack that is being written or expanded right now already has a
        // promise: join it instead of handing back the stale cached list.
        const busy = running.get(key);
        if (busy) return busy;
        if (!force) {
            const have = await cachedQuestions(skillId, learnerLevel, gradeBand);
            // A usable pack is not rewritten just because the model returned fewer
            // questions than asked: four is enough to teach and practise with.
            if (have.length >= 4) return have;
        }

        const work = (async () => {
            // The questions are written from the lesson, so a pack with no lesson
            // yet writes one first (no streaming: nobody is watching this one).
            let row = await loadRow(skillId, learnerLevel, gradeBand);
            let lessonMd = row && row.lesson_md ? String(row.lesson_md) : '';
            if (!lessonMd) {
                // The intro may be streaming this lesson right now; take its text
                // rather than starting a competing one.
                const streaming = lessonInflight.get(key);
                if (streaming) lessonMd = await streaming.catch(() => '');
            }
            if (!lessonMd) {
                const made = await lesson({
                    skillId,
                    learnerLevel,
                    title,
                    scope,
                    misconceptions,
                    unitLabel,
                    courseTitle,
                    targetTier,
                    gradeBand
                });
                lessonMd = made && made.text ? String(made.text) : '';
            }
            if (!lessonMd) return cachedQuestions(skillId, learnerLevel, gradeBand);

            const existing = await cachedQuestions(skillId, learnerLevel, gradeBand);
            let raw = '';
            try {
                raw = await require('./ai-chat').aiChatCompletion(
                    [
                        {
                            role: 'system',
                            content:
                                'You are Vee, writing practice questions for your own lesson. Reply with JSON only, no prose, no code fences. ' +
                                'Work every question yourself before you set its key, and never use emojis or ASCII art. ' +
                                skill.READING_SKILL
                        },
                        {
                            role: 'user',
                            content: questionsPrompt({
                                title: title || 'this skill',
                                lessonMd,
                                targetTier,
                                count,
                                avoid: existing,
                                gradeBand
                            })
                        }
                    ],
                    {
                        model: QUESTION_MODEL,
                        max_tokens: Math.min(4000, 1200 + Math.max(PACK_MIN, count) * 420),
                        temperature: 0.4,
                        jsonMust: true,
                        timeoutMs: 45000
                    }
                );
            } catch (err) {
                warn(`[unit-pack] question call failed: ${err.message}`);
                return existing;
            }
            const payload = parseJsonLoose(raw) || {};
            const list = Array.isArray(payload.questions) ? payload.questions : [];
            const tierMax = Math.min(4, Math.max(2, Number(targetTier) || 3));
            const seen = new Set();
            const ids = existing.slice();
            const fitCtx = { skillName: title || 'this skill', lessonMd, gradeBand };
            for (const rawQuestion of list) {
                const item = cleanQuestion(rawQuestion, { tierMax });
                if (!item) continue;
                if (!objectiveFit.questionFitsObjective(item, fitCtx)) {
                    info(`[unit-pack] dropped a question that did not match the lesson objective: ${item.stem.slice(0, 80)}`);
                    continue;
                }
                const dedupe = item.stem.toLowerCase();
                if (seen.has(dedupe)) continue;
                seen.add(dedupe);
                const id = await insertQuestion(skillId, courseId, item);
                if (id && !ids.includes(id)) ids.push(id);
            }
            if (ids.length) {
                await saveRow(skillId, learnerLevel, { questionIds: ids, gradeBand });
                try {
                    require('./embeddings').queueQuestions(ids);
                } catch (_) {
                    /* semantic search is optional */
                }
            }
            return ids;
        })();

        running.set(key, work);
        const done = () => setTimeout(() => running.delete(key), 5000);
        work.then(done, done);
        return work;
    }

    /** Make sure the pack exists (lesson + questions) before a card is served. */
    async function ensureQuestions(opts = {}) {
        return questions(opts);
    }

    /** Three more of the same type, for a unit that is not solid yet. */
    async function moreQuestions(opts = {}) {
        return questions({ ...opts, count: 3, force: true });
    }

    return { lesson, questions, ensureQuestions, moreQuestions, cachedQuestions, loadRow, saveRow };
}

module.exports = createUnitPack;
module.exports.lessonPrompt = lessonPrompt;
module.exports.lessonToolPrompt = lessonToolPrompt;
module.exports.questionsPrompt = questionsPrompt;
module.exports.toolLessonSystemPrompt = toolLessonSystemPrompt;
module.exports.TOOL_LESSON_SYSTEM_PROMPT = TOOL_LESSON_SYSTEM_PROMPT;
module.exports.cleanQuestion = cleanQuestion;
module.exports.parseJsonLoose = parseJsonLoose;
module.exports.LESSON_HEADINGS = LESSON_HEADINGS;
module.exports.LESSON_MODEL = LESSON_MODEL;
module.exports.PACK_MIN = PACK_MIN;
module.exports.PACK_MAX = PACK_MAX;
