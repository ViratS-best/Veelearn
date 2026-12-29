'use strict';

/**
 * Reading level rules for Vee's teaching prompts.
 *
 * Grade band drives how a lesson, question or coaching line is written:
 * Grade 1-2 gets very short sentences and concrete everyday words, Grade 3-5
 * gets simple sentences with new words defined, Grade 6+ keeps the regular
 * clear style. The guard below catches long sentences and jargon in Grade 1-2
 * text so a writer can retry once before the learner sees it.
 */

const gradeGate = require('./grade-gate');

const TRACK_GRADES = {
    'math.elem': 5,
    'math.g6': 6,
    'math.g7': 7,
    'math.g8': 8,
    'math.g5': 5,
    'math.g4': 4,
    'math.g3': 3,
    'math.g2': 2,
    'math.g1': 1,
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

const EARLY_JARGON = [
    'denominator',
    'numerator',
    'equation',
    'equations',
    'operation',
    'operations',
    'represent',
    'represents',
    'determine',
    'determines',
    'calculate',
    'calculates',
    'quantity',
    'quantities',
    'variable',
    'variables',
    'expression',
    'expressions',
    'addend',
    'addends',
    'subtrahend',
    'minuend',
    'difference',
    'sum',
    'product',
    'quotient',
    'equivalent',
    'arithmetic',
    'algebra',
    'subtract',
    'subtraction',
    'addition',
    'multiplication',
    'division',
    'solve',
    'compute'
];

function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
}

/** Parse a grade band value ("6-8", "Grade 1", 2, "K") into a 1-13 number. */
function parseGrade(value) {
    if (value == null) return null;
    if (typeof value === 'number') {
        return Number.isFinite(value) && value >= 1 && value <= 13 ? Math.round(value) : null;
    }
    const s = String(value).trim().toLowerCase();
    if (!s) return null;
    if (/^k(?:indergarten)?$/.test(s)) return 1;
    const range = s.match(/(\d{1,2})\s*(?:[-–—]|to)\s*(\d{1,2})/);
    if (range) {
        const a = parseInt(range[1], 10);
        const b = parseInt(range[2], 10);
        if (Number.isFinite(a) && Number.isFinite(b)) return clamp(Math.min(a, b), 1, 13);
    }
    const m = s.match(/\d{1,2}/);
    if (m) {
        const g = parseInt(m[0], 10);
        if (g >= 1 && g <= 13) return g;
    }
    return null;
}

function trackGrade(track) {
    const t = String(track || '').trim().toLowerCase();
    if (!t) return null;
    if (TRACK_GRADES[t] != null) return TRACK_GRADES[t];
    const m = t.match(/^math\.g(\d{1,2})$/);
    if (m) return clamp(parseInt(m[1], 10), 1, 13);
    const grade = t.match(/^grade[._-]?(\d{1,2})$/);
    if (grade) return clamp(parseInt(grade[1], 10), 1, 13);
    return null;
}

/**
 * Resolve the reading grade band for a skill / unit / course.
 * Skill grade band wins, then course grade_level, then a title/description
 * inference, then the track. Returns a 1-13 number or null.
 */
function resolveGradeBand({
    skillGradeBand = null,
    courseGradeLevel = null,
    track = null,
    courseTitle = '',
    courseDescription = '',
    unitLabel = '',
    skillName = ''
} = {}) {
    const skill = parseGrade(skillGradeBand);
    if (skill != null) return skill;
    const course = parseGrade(courseGradeLevel);
    if (course != null) return course;
    const titleText = [courseTitle, courseDescription, unitLabel, skillName].filter(Boolean).join(' ');
    if (titleText) {
        const band = gradeGate.inferCourseBand({ title: courseTitle || '', description: titleText });
        if (band) return clamp(band.min, 1, 13);
        const hints = gradeGate.extractGradeHints(titleText);
        if (hints.length) return clamp(Math.min(...hints), 1, 13);
    }
    const t = trackGrade(track);
    return t != null ? t : null;
}

function levelKind(gradeBand) {
    const g = parseGrade(gradeBand);
    if (g == null) return null;
    if (g <= 2) return 'early';
    if (g <= 5) return 'elementary';
    return 'upper';
}

/** Prompt text that pins the reading level for a grade band. */
function readingRules(gradeBand) {
    const g = parseGrade(gradeBand);
    const kind = levelKind(g);
    if (kind === 'early') {
        return (
            `READING LEVEL - GRADE ${g} (very early reader):\n` +
            '- Use very short sentences: 8 to 10 words at most. One idea per sentence.\n' +
            '- Use everyday, concrete words a young child knows. Say "put together" and "take away", and ask "how many are left".\n' +
            '- Do NOT use jargon or school words such as denominator, numerator, equation, operation, represent, determine, calculate, quantity, variable, expression, sum, difference, subtract, addition, multiplication, division, solve. If a word cannot be said to a 6-year-old, rename it in plain words.\n' +
            '- Use toys, fruit, animals, blocks, fingers and small groups in examples. Count things one by one.\n' +
            '- Keep numbers small and grade-appropriate. Do not introduce a new operation in a question or example.'
        );
    }
    if (kind === 'elementary') {
        return (
            `READING LEVEL - GRADE ${g} (elementary):\n` +
            '- Use simple, clear sentences. Keep each sentence to one idea.\n' +
            '- Define any new word the first time you use it, with a concrete example.\n' +
            '- Use everyday examples and grade-appropriate numbers. Do not introduce a new operation or method that the lesson did not teach.'
        );
    }
    if (kind === 'upper') {
        return (
            `READING LEVEL - GRADE ${g}:\n` +
            '- Keep the current clear, direct teaching style. Define technical terms the first time they appear and use grade-appropriate examples.'
        );
    }
    return '';
}

/** Strip markdown/code/math so the readability guard reads prose only. */
function proseOnly(text) {
    return String(text || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`]*`/g, ' ')
        .replace(/\$\$?[\s\S]*?\$\$?/g, ' number ')
        .replace(/^\s*#{1,6}\s+.*$/gm, ' ')
        .replace(/^\s*(?:[-*]|\d+[.)])\s+/gm, ' ')
        .replace(/[*_>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Split prose into sentences for the early-grade length check. */
function sentencesOf(text) {
    return proseOnly(text)
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s && !/^[A-Za-z ]{1,18}:?$/.test(s));
}

function wordCount(sentence) {
    return String(sentence || '')
        .split(/\s+/)
        .filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

/** Issues that make Grade 1-2 prose too hard (empty for older grades). */
function readabilityIssues(text, gradeBand) {
    if (levelKind(gradeBand) !== 'early') return [];
    const issues = [];
    const sentences = sentencesOf(text);
    const long = sentences.filter((s) => wordCount(s) > 10);
    if (long.length) {
        issues.push(`${long.length} sentence(s) longer than 10 words: ${long.slice(0, 2).map((s) => `"${s.slice(0, 70)}"`).join(', ')}`);
    }
    const lower = proseOnly(text).toLowerCase();
    const jargon = EARLY_JARGON.filter((word) => new RegExp(`\\b${word}\\b`, 'i').test(lower));
    if (jargon.length) issues.push(`jargon for Grade 1-2: ${[...new Set(jargon)].slice(0, 6).join(', ')}`);
    return issues;
}

function readabilityGuard(text, gradeBand) {
    const issues = readabilityIssues(text, gradeBand);
    const kind = levelKind(gradeBand);
    return {
        ok: issues.length === 0,
        kind,
        issues,
        retryInstruction:
            issues.length && kind === 'early'
                ? 'Rewrite for a Grade 1-2 reader. Use sentences of 8 to 10 words or fewer, one idea per sentence. Use only everyday words (toys, fruit, animals, blocks, fingers). Do not use school jargon (denominator, numerator, equation, operation, represent, determine, calculate, quantity, variable, expression, sum, difference, subtract, addition, multiplication, division, solve). Say "put together", "take away" and "how many are left". Keep the same mathematics.'
                : ''
    };
}

/** Cache version: low grades regenerate packs written before the reading rules. */
const PACK_PROMPT_VERSION = 2;
const LOW_GRADE_MAX = 5;

function packPromptVersion(gradeBand) {
    const g = parseGrade(gradeBand);
    if (g != null && g <= LOW_GRADE_MAX) return PACK_PROMPT_VERSION;
    return 1;
}

function packCacheFresh(row, gradeBand) {
    if (!row) return false;
    const g = parseGrade(gradeBand);
    if (g != null && g <= LOW_GRADE_MAX) {
        return Number(row.prompt_version || 0) >= PACK_PROMPT_VERSION;
    }
    return true;
}

module.exports = {
    EARLY_JARGON,
    PACK_PROMPT_VERSION,
    LOW_GRADE_MAX,
    parseGrade,
    resolveGradeBand,
    levelKind,
    readingRules,
    readabilityIssues,
    readabilityGuard,
    proseOnly,
    sentencesOf,
    wordCount,
    packPromptVersion,
    packCacheFresh
};
