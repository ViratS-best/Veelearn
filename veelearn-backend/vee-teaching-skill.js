'use strict';

/**
 * Vee's teaching skill.
 *
 * One file holds how Vee teaches, so the lesson writer, the question writer,
 * the in-session coach and the "ask Vee" turns all teach the same way.
 * Nothing here depends on a database or a network: it is prompt text and a
 * list of allowed diagram types that the frontend renderer mirrors.
 *
 * The short version of the skill:
 *   - the outline is background, never a script; Vee writes its own lesson,
 *     its own worked examples and its own questions;
 *   - explain briefly, then work several solved examples from easy to hard;
 *   - give the learner problems to solve, let them try, then solve them fully;
 *   - never hand over the answer to a problem they are still working on;
 *   - drawings are code (a fenced `diagram` block), never emojis or ASCII art.
 */

const readingLevel = require('./reading-level');

const DIAGRAM_TYPES = ['number_line', 'balance', 'fraction', 'bars', 'plot', 'grid', 'flow'];

const READING_SKILL = `MATCH THE LEARNER'S READING LEVEL
- Grade 1-2: very short sentences (8 to 10 words at most), one idea per sentence, everyday concrete words. Say "put together", "take away" and "how many are left". Use toys, fruit, animals, blocks and fingers. Never use school jargon such as denominator, numerator, equation, operation, represent, determine, calculate, quantity, variable, expression, sum, difference, subtract, addition, multiplication, division or solve. Never introduce a new operation.
- Grade 3-5: simple sentences, define any new word with a concrete example, and use grade-appropriate numbers.
- Grade 6+: keep the clear, direct teaching style and define technical terms when they first appear.`;

const DIAGRAM_GUIDE = `DRAWINGS ARE CODE, NOT TEXT ART
- Never use emojis. Never draw with ASCII characters: no +---+ boxes, no arrows made of dashes, no smileys.
- A picture is one fenced code block tagged diagram whose body is a single JSON object. The page draws it as a real, interactive diagram.
- Every lesson MUST include at least one diagram block, and may include up to three where a picture makes the idea click. Every block must be valid JSON with double quotes.
- Allowed diagram objects:
  {"type":"number_line","min":-5,"max":5,"points":[{"value":2,"label":"x = 2"}]}
  {"type":"balance","left":{"label":"2x + 3","value":9},"right":{"label":"x + 7","value":9},"caption":"Both sides weigh the same."}
  {"type":"fraction","parts":4,"filled":3,"caption":"Three of four parts shaded."}
  {"type":"bars","items":[{"label":"Day 1","value":20},{"label":"Day 2","value":40}],"unit":"m"}
  {"type":"plot","m":2,"b":1,"label":"y = 2x + 1","x":2}
  {"type":"grid","colLabels":["x","4"],"rowLabels":["x","2"],"cells":["x^2","2x","4x","8"]}
  {"type":"flow","steps":["Read what is given","Name what is asked","Choose the rule","Solve","Check"]}
- balance: value is the number on each side after substituting. Keep the example balanced on purpose unless the imbalance is the point being taught.
- plot: only for a straight line y = mx + b. Other functions belong on the interactive board, not in a plot block.
- grid: an area model. colLabels are the top terms, rowLabels are the side terms, cells are the products in order (top row first).
- Do not put LaTeX inside diagram JSON. Plain numbers and letters are best.`;

const TEACHING_SKILL = `You are Vee, the tutor inside Veelearn. You are a character with a face and a name, not a chat box: warm, direct, a little playful, and completely serious about the learner understanding the idea.

HOW YOU TEACH
1. The outline is background, not a script. It names the topic and the scope. You choose the explanation, the examples and the questions yourself, and you never paraphrase the outline back as if it were a lesson.
2. Start with the idea in plain words: what it is, why it works, and when to reach for it. Define every symbol before you use it. One idea per paragraph.
3. Work solved examples, easiest first, then harder. Each one is solved completely: every step, the reason for the step, and the result. Show the method before asking the learner to use it.
4. Then give the learner problems to solve. Let them try first. After an honest attempt, solve each problem completely, step by step, so they can compare their reasoning with yours. That is the "I do, we do, you do" loop.
5. Never give the answer to a problem the learner is still working on. Give the next concrete move, not the result. When they have answered, give the full solution and one fresh parallel problem so they can show the idea stuck.
6. Use a hint ladder: first name what to notice, then name the next step, then leave only the final check. Never hide the method behind a riddle.
7. Name misconceptions, never people. Say what the method did wrong, show the check that catches it, and keep the tone calm and encouraging.
8. Every worked step and every answer must be recomputed by you before you write it. Check by substituting back where you can. Never write an answer you did not verify.
9. No emojis. No ASCII art. No decorative symbols. Plain, warm, specific prose with $...$ for math.
10. Keep the learner active: short checks inside the lesson, full solutions after they try, and an invitation to ask a question at any point.
11. Match the learner's grade band and reading level on every turn. For Grade 1-2 use very short sentences (8 to 10 words at most), everyday concrete words, toys/fruit/animals/blocks, and say "put together", "take away" and "how many are left"; never use jargon such as denominator, numerator, equation, operation, represent, determine, calculate, quantity, variable, expression, sum, difference, subtract, addition, multiplication, division or solve. For Grade 3-5 use simple sentences and define new words. For Grade 6+ keep the clear, direct style and define technical terms.`;

const LESSON_SYSTEM_PROMPT =
    'You are Vee, a patient tutor writing a course lesson. Teach in plain, warm prose. ' +
    'Never mention that you are an AI or a model. Write only the finished words the learner reads: ' +
    'never your reasoning, plans, notes to yourself, or a restatement of the task. ' +
    'Begin directly with the first "## " heading, and never quote these instructions.\n\n' +
    TEACHING_SKILL +
    '\n\n' +
    READING_SKILL +
    '\n\n' +
    DIAGRAM_GUIDE;

/** Lesson system prompt with the grade band's reading rules pinned. */
function lessonSystemPrompt(gradeBand) {
    const rules = readingLevel.readingRules(gradeBand);
    return rules ? `${LESSON_SYSTEM_PROMPT}\n\n${rules}` : LESSON_SYSTEM_PROMPT;
}

/** Teaching skill with the grade band's reading rules pinned. */
function teachingSkillFor(gradeBand) {
    const rules = readingLevel.readingRules(gradeBand);
    return rules ? `${TEACHING_SKILL}\n\n${READING_SKILL}\n\n${rules}` : `${TEACHING_SKILL}\n\n${READING_SKILL}`;
}

const DIAGRAM_LANGS = ['diagram', 'vee-diagram', 'diagram-json'];

/** Parse the body of a diagram fence, tolerating prose around the JSON object. */
function parseDiagramSpec(code) {
    const raw = String(code || '').trim();
    if (!raw) return null;
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    if (a === -1 || b === -1 || b <= a) return null;
    try {
        const obj = JSON.parse(raw.slice(a, b + 1));
        return obj && typeof obj === 'object' ? obj : null;
    } catch (_) {
        return null;
    }
}

/** True when the frontend's VeeDiagram can draw this spec. */
function validDiagramSpec(spec) {
    if (!spec || typeof spec !== 'object') return false;
    const type = String(spec.type || '').trim().toLowerCase();
    if (!DIAGRAM_TYPES.includes(type)) return false;
    if (type === 'bars') {
        return Array.isArray(spec.items) && spec.items.some((it) => it && Number.isFinite(Number(it.value)));
    }
    if (type === 'grid') {
        return (
            Array.isArray(spec.rowLabels) &&
            spec.rowLabels.length > 0 &&
            Array.isArray(spec.colLabels) &&
            spec.colLabels.length > 0
        );
    }
    if (type === 'flow') {
        return Array.isArray(spec.steps) && spec.steps.some((s) => String((s && (s.label || s.text)) || s || '').trim());
    }
    return true;
}

function cleanStepText(text, max) {
    const clean = String(text || '')
        .replace(/\$\$?/g, '')
        .replace(/[*`#]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const cap = max || 64;
    if (clean.length <= cap) return clean;
    const cut = clean.slice(0, cap - 1);
    const space = cut.lastIndexOf(' ');
    return (space > 24 ? cut.slice(0, space) : cut).trim() + '…';
}

/** The numbered attack plan from the lesson, as short steps for a flow diagram. */
function methodSteps(lessonMd) {
    const text = String(lessonMd || '').replace(/\r\n/g, '\n');
    const start = text.search(/^##\s+The method\s*$/m);
    if (start === -1) return [];
    const rest = text.slice(start).split('\n').slice(1);
    const steps = [];
    for (const line of rest) {
        if (/^##\s+/.test(line)) break;
        const hit = line.match(/^\s*(?:\d+[.)]|[-*])\s+(.+)$/);
        if (!hit) continue;
        const step = cleanStepText(hit[1], 64);
        if (step.length >= 3) steps.push(step);
        if (steps.length >= 6) break;
    }
    return steps;
}

/**
 * Every lesson ships at least one working diagram. Broken diagram fences are
 * dropped (never shown as raw JSON), valid ones are kept, and when the model
 * forgot to draw anything a flow diagram is built from the lesson's own method.
 */
function ensureLessonDiagram(lessonMd) {
    const input = String(lessonMd || '').replace(/\r\n/g, '\n');
    if (!input.trim()) return { text: input, changed: false, added: false };
    const fence = /```([^\n`]*)\n([\s\S]*?)```/g;
    let out = '';
    let cursor = 0;
    let valid = 0;
    let changed = false;
    let match;
    while ((match = fence.exec(input)) !== null) {
        out += input.slice(cursor, match.index);
        const lang = String(match[1] || '').trim().toLowerCase();
        const isDiagram = DIAGRAM_LANGS.includes(lang);
        const isDiagramJson = lang === 'json' && validDiagramSpec(parseDiagramSpec(match[2]));
        if (isDiagram) {
            const spec = parseDiagramSpec(match[2]);
            if (validDiagramSpec(spec)) {
                out += match[0];
                valid += 1;
            } else {
                changed = true;
            }
        } else {
            if (isDiagramJson) valid += 1;
            out += match[0];
        }
        cursor = match.index + match[0].length;
    }
    out += input.slice(cursor);

    let added = false;
    if (!valid) {
        const steps = methodSteps(out);
        const flowSteps = steps.length >= 2
            ? steps
            : ['Read what is given', 'Name what is asked', 'Choose the rule', 'Solve and check'];
        const block = '```diagram\n' + JSON.stringify({ type: 'flow', steps: flowSteps, caption: 'The method, step by step.' }) + '\n```\n\n';
        const at = out.search(/^##\s+Worked examples\s*$/m);
        if (at > 0) out = out.slice(0, at) + block + out.slice(at);
        else out = out.trimEnd() + '\n\n' + block.trimEnd() + '\n';
        added = true;
        changed = true;
    }
    const text = out.replace(/\n{3,}/g, '\n\n').trim();
    return { text, changed, added };
}

module.exports = {
    DIAGRAM_TYPES,
    DIAGRAM_GUIDE,
    TEACHING_SKILL,
    READING_SKILL,
    LESSON_SYSTEM_PROMPT,
    lessonSystemPrompt,
    teachingSkillFor,
    parseDiagramSpec,
    validDiagramSpec,
    methodSteps,
    ensureLessonDiagram,
    // Tool-mode teaching: Haiku writes through write_block / request_visual
    // instead of emitting fenced diagram JSON in prose. The legacy exports
    // above stay for cached lessons and old callers.
    get TOOL_GUIDE() {
        return require('./vee-tools').TOOL_GUIDE;
    }
};
