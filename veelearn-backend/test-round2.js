'use strict';

/**
 * Round-2 live-test fixes: reading level, objective alignment, review
 * freshness, grade-band propagation and cache versioning.
 */

const fs = require('fs');
const path = require('path');

const readingLevel = require('./reading-level');
const objectiveFit = require('./objective-fit');
const unitPackModule = require('./unit-pack');
const veeSkill = require('./vee-teaching-skill');
const pedagogy = require('./pedagogy-prompts');
const boardScene = require('./board-scene');
const outlineBuilder = require('./outline-builder');
const createOutlines = require('./outline');
const createSessionEngine = require('./session-engine');

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
    if (cond) {
        pass += 1;
    } else {
        failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    }
}
function eq(name, actual, expected, detail) {
    ok(name, actual === expected, detail || `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

(async () => {
    // ---------------------------------------------------------- reading level
    eq('grade 1 is early', readingLevel.levelKind(1), 'early');
    eq('grade 2 is early', readingLevel.levelKind(2), 'early');
    eq('grade 3 is elementary', readingLevel.levelKind(3), 'elementary');
    eq('grade 5 is elementary', readingLevel.levelKind(5), 'elementary');
    eq('grade 6 is upper', readingLevel.levelKind(6), 'upper');
    eq('unknown grade has no kind', readingLevel.levelKind(null), null);

    const g1Rules = readingLevel.readingRules(1);
    ok('grade 1 rules cap sentences at 8-10 words', /8 to 10 words/.test(g1Rules), g1Rules.slice(0, 120));
    ok('grade 1 rules ban early jargon', /denominator/.test(g1Rules) && /calculate/.test(g1Rules), g1Rules.slice(0, 200));
    ok('grade 1 rules name child words', /put together/.test(g1Rules) && /take away/.test(g1Rules) && /how many are left/.test(g1Rules));
    ok('grade 1 rules use toys, fruit and animals', /toys, fruit, animals/.test(g1Rules));
    const g3Rules = readingLevel.readingRules(3);
    ok('grade 3-5 rules ask for simple sentences and defined words', /simple, clear sentences/.test(g3Rules) && /Define any new word/.test(g3Rules));
    ok('grade 3-5 rules keep the same operation', /Do not introduce a new operation/.test(g3Rules));
    const g6Rules = readingLevel.readingRules(6);
    ok('grade 6+ keeps the regular style', /clear, direct teaching style/.test(g6Rules));
    eq('no rules for an unknown grade', readingLevel.readingRules(null), '');

    const hard =
        'The denominator of the fraction tells us how many equal parts the whole is divided into, which we must calculate carefully.';
    const hardIssues = readingLevel.readabilityIssues(hard, 1);
    ok('a long jargon sentence fails the grade 1-2 guard', hardIssues.length >= 2, JSON.stringify(hardIssues));
    ok('the guard names the jargon', hardIssues.some((i) => /denominator/.test(i) && /calculate/.test(i)), JSON.stringify(hardIssues));
    const easy = 'Count the apples. How many are there? Put them in a row. Count them one by one.';
    eq('short concrete grade 1 sentences pass the guard', readingLevel.readabilityIssues(easy, 1).length, 0);
    eq('grade 6 text is not checked by the early guard', readingLevel.readabilityIssues(hard, 6).length, 0);
    const guard = readingLevel.readabilityGuard(hard, 2);
    ok('the guard fails bad early text and offers a retry instruction', guard.ok === false && /Grade 1-2/.test(guard.retryInstruction) && /put together/.test(guard.retryInstruction));
    ok('the guard passes good early text', readingLevel.readabilityGuard(easy, 1).ok === true);

    eq('grade 1 packs use prompt version 2', readingLevel.packPromptVersion(1), 2);
    eq('grade 5 packs use prompt version 2', readingLevel.packPromptVersion(5), 2);
    eq('grade 6 packs keep prompt version 1', readingLevel.packPromptVersion(6), 1);
    ok('a low-grade pack written before version 2 is stale', readingLevel.packCacheFresh({ prompt_version: 1 }, 1) === false);
    ok('a version 2 low-grade pack is fresh', readingLevel.packCacheFresh({ prompt_version: 2 }, 1) === true);
    ok('high-grade packs ignore the prompt version', readingLevel.packCacheFresh({ prompt_version: 0 }, 6) === true);

    // ----------------------------------------------------------- prompt rules
    const lessonG1 = unitPackModule.lessonPrompt({
        title: 'Counting to 10',
        scope: 'Count objects one by one. Say how many there are.',
        gradeBand: 1
    });
    ok('the grade 1 lesson prompt carries the reading rules', /READING LEVEL - GRADE 1/.test(lessonG1) && /8 to 10 words/.test(lessonG1));
    ok('the grade 1 counting lesson prompt carries the objective lock', /OBJECTIVE LOCK/.test(lessonG1) && /COUNTING skill/.test(lessonG1) && /Never write an addition or subtraction equation/.test(lessonG1));
    const lessonG6 = unitPackModule.lessonPrompt({ title: 'Linear equations', scope: 'Solve 2x = 6.', gradeBand: 6 });
    ok('the grade 6 lesson prompt keeps the upper-grade rules', /READING LEVEL - GRADE 6/.test(lessonG6) && !/GRADE 1/.test(lessonG6));
    const questionsG1 = unitPackModule.questionsPrompt({
        title: 'Counting to 10',
        lessonMd: '## Counting to 10\n\nCount the apples. How many are there?',
        gradeBand: 1,
        count: 3
    });
    ok('the grade 1 questions prompt carries reading rules and the objective lock', /READING LEVEL - GRADE 1/.test(questionsG1) && /OBJECTIVE LOCK/.test(questionsG1) && /COUNTING skill/.test(questionsG1));
    ok('the questions prompt forbids introducing a new operation', /same operation/i.test(questionsG1) && /Never introduce a different operation|never introduce a new operation/i.test(questionsG1));
    ok('the tool lesson system prompt pins grade 1 reading rules', /READING LEVEL - GRADE 1/.test(unitPackModule.toolLessonSystemPrompt(1)));
    ok('the teaching skill pins grade 1 reading rules', /READING LEVEL - GRADE 1/.test(veeSkill.lessonSystemPrompt(1)) && /READING LEVEL - GRADE 1/.test(veeSkill.teachingSkillFor(1)));
    ok('the grade 6 teaching skill does not use grade 1 rules', !/GRADE 1/.test(veeSkill.teachingSkillFor(6)));

    const pedagogyMsgs = pedagogy.buildMessages({
        kind: 'reteach',
        question: { stem: 'How many apples are there?', options: [{ k: 'A', t: '3' }, { k: 'B', t: '4' }] },
        skill: { name: 'Counting to 10', grade_band: 'Grade 1', misconceptions: [] }
    });
    const pedagogyText = pedagogyMsgs.map((m) => String(m.content || '')).join('\n');
    ok('pedagogy messages add the grade band reading rules', /READING LEVEL - GRADE 1/.test(pedagogyText) && /put together/.test(pedagogyText));
    const sceneMsgs = boardScene.buildMessages({
        question: { stem: 'How many apples are there?' },
        skill: { name: 'Counting to 10', grade_band: 1, misconceptions: [] }
    });
    const sceneText = sceneMsgs.map((m) => String(m.content || '')).join('\n');
    ok('board scene messages add the grade band reading rules', /READING LEVEL - GRADE 1/.test(sceneText));

    // ------------------------------------------------- objective alignment
    eq('counting skill objective', objectiveFit.objectiveOf({ skillName: 'Counting to 10' }), 'counting');
    eq('addition skill objective', objectiveFit.objectiveOf({ skillName: 'Addition within 10' }), 'addition');
    eq('subtraction skill objective', objectiveFit.objectiveOf({ skillName: 'Take away within 10' }), 'subtraction');
    eq(
        'upper-grade contest counting is combinatorics, not elementary counting',
        objectiveFit.objectiveOf({ skillName: 'AMC 10 counting', gradeBand: 10 }),
        'combinatorics'
    );
    eq(
        'casework counting is combinatorics',
        objectiveFit.objectiveOf({ skillName: 'Casework and counting', lessonMd: 'Count arrangements by cases and remove double counting.', gradeBand: 8 }),
        'combinatorics'
    );
    ok(
        'combinatorics counting accepts a dice-probability question',
        objectiveFit.questionFitsObjective(
            { stem: 'Two fair dice are rolled. What is the probability that the sum is 7?' },
            { skillName: 'AMC 10 counting', gradeBand: 10 }
        ) === true
    );
    const combinatoricsLock = objectiveFit.objectiveLockLine({ skillName: 'AMC 10 counting', gradeBand: 10 });
    ok(
        'combinatorics counting gets a combinatorics lock, not the elementary counting lock',
        /COMBINATORICS/.test(combinatoricsLock) && !/is a COUNTING skill/.test(combinatoricsLock),
        combinatoricsLock
    );
    ok(
        'combinatorics counting rejects an addition equation',
        objectiveFit.questionFitsObjective({ stem: 'What is 3 + 4 = ?' }, { skillName: 'AMC 10 counting', gradeBand: 10 }) === false
    );
    ok(
        'combinatorics counting rejects a subtraction equation',
        objectiveFit.questionFitsObjective({ stem: '7 - 2 = ?' }, { skillName: 'Casework and counting', gradeBand: 8 }) === false
    );
    ok(
        'combinatorics counting rejects add-only wording',
        objectiveFit.questionFitsObjective(
            { stem: 'Sam has 3 apples. He gets 2 more. How many in all?' },
            { skillName: 'AMC 8 counting and logic', gradeBand: 8 }
        ) === false
    );
    ok(
        'combinatorics counting allows sum in a probability stem',
        objectiveFit.questionFitsObjective(
            { stem: 'Two fair dice are rolled. What is the probability that the sum is 7?' },
            { skillName: 'AMC 10 counting', gradeBand: 10 }
        ) === true
    );
    ok(
        'combinatorics counting allows total in a ways stem',
        objectiveFit.questionFitsObjective(
            { stem: 'What is the total number of ways to arrange 5 books on a shelf?' },
            { skillName: 'Casework and counting', gradeBand: 8 }
        ) === true
    );
    ok(
        'a counting skill rejects an addition equation',
        objectiveFit.questionFitsObjective({ stem: '3 + 4 = ?' }, { skillName: 'Counting to 10', gradeBand: 1 }) === false
    );
    ok(
        'a counting skill rejects a subtraction equation',
        objectiveFit.questionFitsObjective({ stem: '7 - 2 = ?' }, { skillName: 'Counting to 10', gradeBand: 1 }) === false
    );
    ok(
        'a counting skill rejects an addition word problem',
        objectiveFit.questionFitsObjective({ stem: 'Sam has 3 apples. He gets 2 more. How many altogether?' }, { skillName: 'Counting to 10', gradeBand: 1 }) === false
    );
    ok(
        'a counting skill accepts a counting question',
        objectiveFit.questionFitsObjective({ stem: 'How many apples are there? Count them.' }, { skillName: 'Counting to 10', gradeBand: 1 }) === true
    );
    ok(
        'an addition skill rejects a subtraction equation',
        objectiveFit.questionFitsObjective({ stem: '7 - 2 = ?' }, { skillName: 'Addition within 10', gradeBand: 1 }) === false
    );
    ok(
        'early addition rejects numbers over 100',
        objectiveFit.questionFitsObjective({ stem: '150 + 20 = ?' }, { skillName: 'Addition within 100', gradeBand: 1 }) === false
    );

    const topics = [
        { title: 'Counting to 10', text: 'Count objects one by one. Say how many there are.' },
        { title: 'Addition within 10', text: 'Put two groups together and find how many in all.' }
    ];
    const assigned = outlineBuilder.assignQuestions(topics, [
        { stem: 'How many apples are there? Count them.', why: '' },
        { stem: '3 + 4 = ?', why: '' },
        { stem: 'There are 2 birds and 3 more join. How many in all?', why: '' },
        { stem: '7 - 2 = ?', why: '' }
    ]);
    const countingStems = assigned[0].map((q) => q.stem);
    const additionStems = assigned[1].map((q) => q.stem);
    ok(
        'outline assignment never puts addition into a counting skill',
        countingStems.length >= 1 && countingStems.every((s) => /How many apples|Count them/.test(s)),
        JSON.stringify(countingStems)
    );
    ok(
        'outline assignment never forces a mismatched subtraction question into any skill',
        [...countingStems, ...additionStems].every((s) => !/7 - 2/.test(s)),
        JSON.stringify({ countingStems, additionStems })
    );

    // ---------------------------------------------------- grade-band in outline
    {
        const captured = [];
        let nextSkill = 500;
        let nextQuestion = 7000;
        const outline = {
            version: 1,
            units: [
                {
                    id: 'u1',
                    title: 'Unit 1: Counting',
                    summary: '',
                    skills: [
                        {
                            id: 's1',
                            name: 'Counting to 10',
                            teach: 'Count objects one by one.',
                            questions: [
                                {
                                    stem: 'How many apples are there? Count them.',
                                    options: [{ k: 'A', t: '3' }, { k: 'B', t: '4' }],
                                    answer: 'A',
                                    hint: 'Count each apple.',
                                    why: 'There are three.'
                                }
                            ]
                        }
                    ]
                }
            ]
        };
        const query = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            captured.push({ s, params });
            if (s.startsWith('select outline_json from course_outlines')) return [{ outline_json: JSON.stringify(outline) }];
            if (s.startsWith('insert ignore into skills')) return { affectedRows: 1 };
            if (s.startsWith('update skills set name = ?, grade_band = ?, intro_md = ?')) return { affectedRows: 1 };
            if (s.startsWith('select id from skills where code = ?')) return [{ id: nextSkill++ }];
            if (s.startsWith('select id, stem_hash from qbank_items where stem_hash in')) return [];
            if (s.startsWith('insert ignore into qbank_items')) return { affectedRows: 1 };
            if (s.startsWith('select id, stem_hash from qbank_items where stem_hash in')) return [];
            if (s.startsWith('update skills set intro_md = ? where id = ?')) return { affectedRows: 1 };
            return [];
        };
        const outlines = createOutlines({ query, log: { warn() {} } });
        await outlines.planFromOutline(
            { id: 1, title: 'Grade 1 Math', grade_level: null, description: '' },
            { maxItems: 10 }
        );
        const skillUpdate = captured.find((c) => c.s.startsWith('update skills set name = ?, grade_band = ?, intro_md = ?'));
        ok(
            'ensureSkill writes the resolved grade band (inferred from the course title)',
            skillUpdate && Number(skillUpdate.params[1]) === 1,
            JSON.stringify(skillUpdate && skillUpdate.params)
        );
        const skillInsert = captured.find((c) => c.s.startsWith('insert ignore into skills'));
        ok('ensureSkill inserts the resolved grade band', skillInsert && Number(skillInsert.params[2]) === 1, JSON.stringify(skillInsert && skillInsert.params));
    }

    // ------------------------------------------- unit-pack cache and readability
    function makePack({ row = null, streamReplies = [] } = {}) {
        let stored = row ? { ...row } : null;
        const calls = { sql: [], stream: [] };
        const query = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            calls.sql.push({ s, params });
            if (s.startsWith('select id, skill_id, learner_level, lesson_md')) return stored ? [{ ...stored }] : [];
            if (s.startsWith('insert ignore into unit_packs')) {
                if (!stored) {
                    stored = {
                        id: 1,
                        skill_id: Number(params[0]),
                        learner_level: Number(params[1]),
                        lesson_md: params[2],
                        question_ids: params[3],
                        lesson_blocks: params[4],
                        lesson_at: null,
                        prompt_version: Number(params[5])
                    };
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith('update unit_packs set lesson_md = ?')) {
                if (stored) stored.lesson_md = params[0];
                return { affectedRows: 1 };
            }
            if (s.startsWith('update unit_packs set lesson_blocks = ?')) {
                if (stored) stored.lesson_blocks = params[0];
                return { affectedRows: 1 };
            }
            if (s.startsWith('update unit_packs set question_ids = ?')) {
                if (stored) stored.question_ids = params[0];
                return { affectedRows: 1 };
            }
            if (s.startsWith('update unit_packs set prompt_version = ?')) {
                if (stored) stored.prompt_version = Number(params[0]);
                return { affectedRows: 1 };
            }
            return [];
        };
        const chatStream = async (messages) => {
            calls.stream.push(messages);
            const reply = streamReplies.length ? streamReplies.shift() : '';
            return typeof reply === 'function' ? reply(messages) : reply;
        };
        const packs = unitPackModule({ query, log: { info() {}, warn() {} }, chatStream, clean: (t) => String(t || '').trim() });
        return { packs, calls, getStored: () => stored };
    }

    {
        const good = '## Counting to 10\n\nCount the apples. Point to each one. Say the number. How many are there? Count them one by one.';
        const bad = '## Counting to 10\n\nThe denominator of the fraction represents the total number of equal parts, and we must calculate it carefully before we determine the answer.';
        const { packs, calls, getStored } = makePack({ streamReplies: [bad, good] });
        const out = await packs.lesson({
            skillId: 12,
            learnerLevel: 0,
            title: 'Counting to 10',
            scope: 'Count objects one by one.',
            gradeBand: 1
        });
        ok('the lesson prompt sent for grade 1 carries reading rules and the objective lock', calls.stream.length >= 1 && /READING LEVEL - GRADE 1/.test(calls.stream[0][0].content) && /READING LEVEL - GRADE 1/.test(calls.stream[0][1].content) && /OBJECTIVE LOCK/.test(calls.stream[0][1].content));
        ok('a grade 1 lesson with jargon or a long sentence is retried once', calls.stream.length === 2 && /Rewrite for a Grade 1-2 reader/.test(calls.stream[1][1].content), String(calls.stream.length));
        ok('the retried grade 1 lesson is the one saved', out.ok && /Count the apples/.test(out.text) && getStored().prompt_version === 2, JSON.stringify({ text: out.text.slice(0, 40), version: getStored() && getStored().prompt_version }));
    }

    {
        const cachedG1 = {
            id: 1,
            skill_id: 12,
            learner_level: 0,
            lesson_md: '## Counting to 10\n\nThe denominator of the fraction represents the total number of equal parts, and we must calculate it carefully before we determine the answer. This old lesson was written before reading levels existed and is long enough to be cached.',
            question_ids: '[1,2,3,4]',
            lesson_blocks: JSON.stringify([{ id: 'old', type: 'markdown', markdown: 'Old lesson blocks' }]),
            prompt_version: 1
        };
        const freshG1 =
            '## Counting to 10\n\nCount the apples. Point to each one. Say the number. How many are there? Count them one by one.';
        const { packs, calls, getStored } = makePack({ row: cachedG1, streamReplies: [freshG1] });
        const out = await packs.lesson({ skillId: 12, learnerLevel: 0, title: 'Counting to 10', scope: 'Count.', gradeBand: 1 });
        ok('a low-grade pack cached before prompt version 2 is regenerated', calls.stream.length >= 1 && out.cached !== true, JSON.stringify({ stream: calls.stream.length, cached: out.cached }));
        const saved = calls.sql.find((c) => c.s.startsWith('update unit_packs set prompt_version = ?'));
        ok('regenerating a low-grade pack writes prompt version 2', saved && Number(saved.params[0]) === 2, JSON.stringify(saved && saved.params));
        const storedAfter = getStored();
        ok(
            'regenerating a low-grade lesson clears stale question ids and lesson blocks',
            storedAfter.question_ids == null && storedAfter.lesson_blocks == null,
            JSON.stringify({ question_ids: storedAfter.question_ids, lesson_blocks: storedAfter.lesson_blocks })
        );
        ok(
            'the regenerated low-grade lesson has no stale question cache to serve',
            (await packs.cachedQuestions(12, 0, 1)).length === 0,
            JSON.stringify(await packs.cachedQuestions(12, 0, 1))
        );
    }

    {
        const cachedG6 = {
            id: 1,
            skill_id: 12,
            learner_level: 0,
            lesson_md: '## Linear equations\n\nAn equation states that two expressions are equal. Subtract the same value from both sides to isolate the variable, then divide by its coefficient and check the result in the original equation.',
            question_ids: '[1,2,3,4]',
            lesson_blocks: null,
            prompt_version: 0
        };
        const { packs, calls } = makePack({ row: cachedG6, streamReplies: [] });
        const out = await packs.lesson({ skillId: 12, learnerLevel: 0, title: 'Linear equations', scope: 'Solve 2x = 6.', gradeBand: 6 });
        ok('a grade 6 pack written before version 2 stays cached', out.cached === true && calls.stream.length === 0, JSON.stringify({ cached: out.cached, stream: calls.stream.length }));
    }

    // ------------------------------- counting lesson and practice share objective
    {
        const rows = new Map();
        const addRow = (row) => rows.set(Number(row.id), row);
        const makeCard = (id, skillId, stem, answer = 'A') => ({
            id,
            skill_id: skillId,
            tier: 1,
            qtype: 'mcq',
            stem,
            options: JSON.stringify([{ k: 'A', t: '3' }, { k: 'B', t: '4' }]),
            answer,
            hints: JSON.stringify(['Count each one.']),
            solution_steps: JSON.stringify(['One, two, three.']),
            visual: null
        });
        addRow(makeCard(901, 11, '3 + 4 = ?'));
        addRow(makeCard(902, 11, '7 - 2 = ?'));
        const countingStems = [
            'How many apples are there? Count them.',
            'Count the stars. How many do you see?',
            'How many blocks are in the row? Count each block.',
            'Count the birds. How many birds are there?'
        ];
        [950, 951, 952, 953].forEach((id, i) => addRow(makeCard(id, 11, countingStems[i])));

        const db = {
            session: {
                id: 800,
                user_id: 3,
                course_id: 1,
                mode: 'course',
                minutes: 20,
                goal_text: 'Unit 1: Counting',
                status: 'active',
                item_index: 0,
                xp_awarded: 0,
                gems_awarded: 0,
                started_at: new Date().toISOString(),
                ended_at: null,
                last_active_at: null,
                turn_buffer: null,
                sprint: 0,
                rating: null,
                elapsed_s: 0
            },
            items: [
                {
                    id: 61,
                    session_id: 800,
                    skill_id: 11,
                    ord: 0,
                    is_review: 0,
                    target_dots: 2,
                    pass_mark: null,
                    status: 'pending',
                    correct_count: 0,
                    attempts: 0,
                    question_ids: JSON.stringify([901, 902]),
                    review_pool: null,
                    review_used_ids: null,
                    frame_md: 'Count objects one by one. Say how many there are.',
                    unit_index: 1,
                    unit_label: 'Unit 1: Counting',
                    current_question_id: 901,
                    started_at: null,
                    completed_at: null,
                    skill_name: 'Counting to 10',
                    skill_code: 'course.1.u1',
                    track: 'course',
                    intro_md: 'Count objects one by one. Say how many there are.',
                    grade_band: 1
                }
            ],
            attempts: [],
            events: []
        };
        const query = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            const par = params;
            if (s.startsWith('select id, user_id, course_id, mode')) return [db.session];
            if (s.includes('from session_focus_items f') && s.includes('join skills s')) return db.items.map((i) => ({ ...i }));
            if (s.startsWith('select distinct question_id from practice_attempts')) return [];
            if (s.includes("kind = 'hint'")) return [{ c: 0 }];
            if (s.startsWith('select count(*) as c from practice_attempts')) return [{ c: 0 }];
            if (s.startsWith('insert into practice_attempts')) {
                db.attempts.push({ user_id: par[0], question_id: par[1], session_id: par[3], correct: par[4] });
                return { affectedRows: 1 };
            }
            if (s.includes('from skill_mastery')) return [{ skill_id: 11, p: 0.8, level: 3, ease: 2.5, seen: 3, correct: 3, last_seen: null }];
            if (s.startsWith('insert into skill_mastery') || s.startsWith('update skill_mastery')) return { affectedRows: 1 };
            if (s.includes('from review_queue')) return [];
            if (s.startsWith('insert into review_queue')) return { affectedRows: 1 };
            if (s.startsWith('update session_focus_items set question_ids = ?, current_question_id = ?')) {
                const item = db.items.find((i) => Number(i.id) === Number(par[2]));
                if (item) {
                    item.question_ids = par[0];
                    item.current_question_id = par[1];
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith('update session_focus_items')) {
                const item = db.items.find((i) => Number(i.id) === Number(par[par.length - 1]));
                if (item) {
                    item.correct_count = par[0];
                    item.attempts = par[1];
                    item.status = par[2];
                    item.question_ids = par[3];
                    item.current_question_id = par[4];
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith('select id, skill_id, learner_level, lesson_md')) {
                return [
                    {
                        id: 1,
                        skill_id: 11,
                        learner_level: 0,
                        lesson_md: '## Counting to 10\n\nCount the apples. Point to each one. Say the number. How many are there? Count them one by one.',
                        lesson_blocks: null,
                        question_ids: JSON.stringify([950, 951, 952, 953]),
                        prompt_version: 2
                    }
                ];
            }
            if (s.startsWith('insert ignore into user_xp_events')) return { affectedRows: 1 };
            if (s.startsWith('update users')) return { affectedRows: 1 };
            if (s.includes('coalesce(max(seq)')) return [{ s: db.events.length + 1 }];
            if (s.startsWith('insert into session_events')) return { affectedRows: 1 };
            if (s.startsWith('update sessions')) return { affectedRows: 1 };
            if (s.startsWith('select xp, gems from users')) return [{ xp: 0, gems: 0 }];
            return [];
        };
        const qbank = {
            getRaw: async (id) => rows.get(Number(id)) || null,
            toCard: (row) => ({ id: row.id, skillId: row.skill_id, tier: row.tier, stem: row.stem }),
            whyFor: () => '',
            solutionFor: (row) => ({ steps: [], answer: row.answer }),
            listSkills: async () => [],
            pick: async () => rows.get(950),
            pickUnserved: async () => rows.get(950),
            toCardId: (id) => id
        };
        const engine = createSessionEngine({ query, qbank, log: { info() {} }, chatStream: async () => '' });
        const st = await engine.state(3, 800, { ensure: true });
        ok(
            'a counting skill never serves mismatched seeded addition/subtraction questions',
            st.question && Number(st.question.id) === 950 && /How many apples/.test(st.question.stem),
            JSON.stringify(st.question)
        );
        ok(
            'the counting skill served a counting card, not the seeded 3 + 4 or 7 - 2 card',
            st.question && st.question.id !== 901 && st.question.id !== 902
        );
        const answered = await engine.answer(3, 800, { itemId: 61, questionId: 950, answer: 'A', ms: 3000 });
        ok(
            'the first Grade 1 counting card can be answered and the next practice card is also counting',
            answered.ok === true && answered.correct === true && answered.question && /Count|How many/.test(answered.question.stem) && !/\+|-/.test(answered.question.stem),
            JSON.stringify({ next: answered.next, q: answered.question && answered.question.stem })
        );
    }

    // ------------------------------------------- session-engine prompt wiring
    const engineSource = fs.readFileSync(path.join(__dirname, 'session-engine.js'), 'utf8');
    ok('teach resolves the grade band for the lesson pack', /gradeBand,\s*\n\s*targetTier/.test(engineSource));
    ok('ask and reteach prompts include the grade band reading rules', /readingRules \? readingRules/.test(engineSource));
    const ensureStart = engineSource.indexOf('async function ensureQuestion(');
    const ensureEnd = engineSource.indexOf('function describeVisual(', ensureStart);
    const ensureSource = engineSource.slice(ensureStart, ensureEnd);
    const courseBranchStart = ensureSource.indexOf('if (!Number(item.is_review) && isCourseSkill(item)) {');
    const reviewBranchStart = ensureSource.indexOf('if (Number(item.is_review)) {', courseBranchStart);
    const courseBranch = ensureSource.slice(courseBranchStart, reviewBranchStart);
    ok(
        'course skills never fall back to the shared bank in ensureQuestion',
        courseBranchStart >= 0 && reviewBranchStart > courseBranchStart && /return null;/.test(courseBranch) && !/pickUnserved|qbank\.pick\(/.test(courseBranch),
        courseBranch.slice(-300)
    );
    const answerStart = engineSource.indexOf('async function answer(');
    const answerEnd = engineSource.indexOf('async function hint(', answerStart);
    const answerSource = engineSource.slice(answerStart, answerEnd);
    ok('answer never awaits packs.moreQuestions', !/await packs\.moreQuestions/.test(answerSource));
    ok(
        'answer never awaits a review top-up write',
        !/await topUpReviewPool\([^)]*write:\s*true/.test(answerSource) && /topUpReviewPool\(item, items, userId, \{ write: false \}\)/.test(answerSource)
    );

    const serverSource = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
    ok('the server exposes POST /api/arena/ack-move', /app\.post\('\/api\/arena\/ack-move'/.test(serverSource));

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
