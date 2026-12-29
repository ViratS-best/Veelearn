'use strict';

/**
 * Objective alignment between a skill/lesson and its practice questions.
 *
 * A counting skill must never serve "3 + 4 = ?" because a generator or an old
 * outline seed put addition under it. The objective is read from the skill
 * name first (then the unit frame / lesson), and every candidate question is
 * checked against it before it can be served or cached into the outline pool.
 */

const readingLevel = require('./reading-level');

function norm(text) {
    return String(text == null ? '' : text)
        .replace(/\s+/g, ' ')
        .trim();
}

function objectiveOf({ skillName, lessonMd, frameMd, gradeBand } = {}) {
    const name = String(skillName || '').toLowerCase();
    const body = String(lessonMd || frameMd || '').toLowerCase();
    const inName = (re) => re.test(name);
    const hasAdd = inName(/\b(add|adding|addition|plus|sum|put together|altogether)\b/);
    const hasSub = inName(/\b(subtract|subtracting|subtraction|minus|take away|difference)\b/);
    const hasCount = inName(/\b(count|counting|how many)\b/);
    if (hasAdd && !hasSub) return 'addition';
    if (hasSub && !hasAdd) return 'subtraction';
    if (hasCount && !hasAdd && !hasSub) {
        const grade = readingLevel.parseGrade(gradeBand);
        const combinatoricsName = inName(
            /\b(amc|aime|mathcounts|contest|olympiad|combinator|combinatorics|permutation|permutations|combination|combinations|probability|casework|inclusion|pigeonhole|arrangements?|logic)\b/
        );
        const combinatoricsBody =
            /\b(in how many ways|number of ways|count the (?:number of )?ways|permutations?|combinations?|inclusion[- ]exclusion|pigeonhole|casework|dice|die is rolled|probability|arrangements?)\b/.test(
                body
            );
        if (combinatoricsName || combinatoricsBody || (grade != null && grade >= 6)) return 'combinatorics';
        return 'counting';
    }
    if (inName(/\b(tens? and ones?|place value|hundred chart)\b/)) return 'place_value';
    if (inName(/\b(multiply|multiplication|times|product)\b/)) return 'multiplication';
    if (inName(/\b(divide|division|quotient)\b/)) return 'division';
    if (inName(/\b(fraction|fractions|halves|half|quarters|thirds)\b/)) return 'fractions';
    if (inName(/\b(shape|shapes|geometry|triangle|circle|square|rectangle|polygon)\b/)) return 'geometry';
    if (inName(/\b(time|clock|hour|minute|o'clock)\b/)) return 'time';
    if (inName(/\b(money|coin|coins|dollar|cent|cents)\b/)) return 'money';
    if (inName(/\b(measure|measuring|length|ruler|centimeter|inch)\b/)) return 'measurement';
    if (inName(/\b(story|stories|word problems?)\b/)) {
        if (/\b(add|more|in all|altogether|put together)\b/.test(body)) return 'addition';
        if (/\b(subtract|take away|left|minus)\b/.test(body)) return 'subtraction';
    }
    const grade = readingLevel.parseGrade(gradeBand);
    const bodyCombinatorics =
        /\b(in how many ways|number of ways|count the (?:number of )?ways|permutations?|combinations?|inclusion[- ]exclusion|pigeonhole|casework|probability|arrangements?)\b/.test(
            body
        );
    if (
        /\bcounting objects\b|\bcount the\b|\bcount how many\b/.test(body) &&
        !bodyCombinatorics &&
        (grade == null || grade <= 5) &&
        !/\b(add|subtract|plus|minus)\b/.test(body.slice(0, 500))
    ) {
        return 'counting';
    }
    return null;
}

function maxNumberIn(stem) {
    const nums = (String(stem || '').match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
    return nums.length ? Math.max(...nums) : null;
}

function hasExplicitAddEquation(stem) {
    return /\d\s*[+＋]\s*\d/.test(stem) || /\b(?:what is|how much is|solve)\s+\d+\s*(?:plus|and)\s+\d+\b/i.test(stem);
}

function hasExplicitSubEquation(stem) {
    return /\d\s*[-−–]\s*\d\s*=/.test(stem) || /\b(?:what is|how much is|solve)\s+\d+\s*(?:minus|take away)\s+\d+\b/i.test(stem);
}

function hasAddWords(stem) {
    return /\b(add|adding|addition|plus|sum|put together|altogether|in all|total)\b/i.test(stem);
}

function hasSubWords(stem) {
    return /\b(subtract|subtracting|subtraction|minus|take away|take from|left over)\b/i.test(stem);
}

function hasCountingSignal(stem) {
    return (
        /\b(count|counting|how many|which (?:number )?is (?:bigger|more|greater|less|smaller)|which is (?:bigger|more|greater|less|smaller)|what number comes|comes (?:after|before)|the number|write the number|read this number|number comes|more than|less than|tens?|ones?|skip|bigger|smaller)\b/i.test(
            stem
        ) || /\d+\s*,\s*\d+/.test(stem)
    );
}

/**
 * Does this question test the same objective as the skill/lesson?
 * Returns true when no objective can be inferred (older generic skills).
 */
function questionFitsObjective(question, ctx = {}) {
    const stem = norm(typeof question === 'string' ? question : question && (question.stem || question.question_text));
    if (!stem) return false;
    const objective = ctx.objective || objectiveOf(ctx);
    if (!objective) return true;
    const lower = stem.toLowerCase();
    const early = readingLevel.levelKind(ctx.gradeBand) === 'early';

    if (objective === 'counting') {
        if (hasExplicitAddEquation(stem) || hasExplicitSubEquation(stem)) return false;
        if (hasAddWords(stem) || hasSubWords(stem)) return false;
        if (/\b(join|joins|joined|combined|both groups|how many in all)\b/i.test(lower)) return false;
        if (/\b(solve|equation|variable|x\s*=)\b/i.test(lower)) return false;
        if (!hasCountingSignal(stem)) return false;
        if (early) {
            const max = maxNumberIn(stem);
            if (max != null && max > 200) return false;
        }
        return true;
    }

    if (objective === 'combinatorics') {
        if (hasExplicitAddEquation(stem) || hasExplicitSubEquation(stem)) return false;
        const combSignal =
            /\b(ways?|arrangements?|permutations?|combinations?|probability|chance|dice|die|rolled|cards?|committees?|selections?|ordered|unordered|casework|inclusion|pigeonhole|choose|chosen|subsets?|paths?|handshakes?|tournaments?|license|plates?|codes?|schedules?|teams?|digits?|triangles?|rectangles?|outfits?)\b/i.test(
                lower
            );
        const addSubWords =
            /\b(add|adding|addition|plus|subtract|subtracting|subtraction|minus|take away|take from|put together|altogether|in all|left over)\b/i.test(
                lower
            );
        if (addSubWords && !combSignal) return false;
        if (/\b(sum|total)\b/i.test(lower) && !combSignal) return false;
        return true;
    }

    if (objective === 'addition') {
        if (hasExplicitSubEquation(stem)) return false;
        if (hasSubWords(stem)) return false;
        if (/\bcount the\b.*\bhow many\b/i.test(lower) && !hasAddWords(stem) && !/\d\s*[+＋]\s*\d/.test(stem)) return false;
        if (early) {
            const max = maxNumberIn(stem);
            if (max != null && max > 100) return false;
        }
        return true;
    }

    if (objective === 'subtraction') {
        if (hasExplicitAddEquation(stem)) return false;
        if (hasAddWords(stem)) return false;
        if (/\bcount the\b.*\bhow many\b/i.test(lower) && !hasSubWords(stem) && !/\d\s*[-−–]\s*\d/.test(stem)) return false;
        if (early) {
            const max = maxNumberIn(stem);
            if (max != null && max > 100) return false;
        }
        return true;
    }

    if (objective === 'place_value') {
        if (/\d\s*[+＋]\s*\d\s*=/.test(stem) || /\d\s*[-−–]\s*\d\s*=/.test(stem)) return false;
        return true;
    }

    if (objective === 'multiplication') {
        if (/\d\s*[+＋]\s*\d\s*=/.test(stem) || /\d\s*[-−–]\s*\d\s*=/.test(stem)) return false;
        if (hasSubWords(stem) && !/\b(multiply|multiplication|times|product)\b/i.test(lower)) return false;
        return true;
    }

    if (objective === 'division') {
        if (/\d\s*[+＋]\s*\d\s*=/.test(stem) || /\d\s*[-−–]\s*\d\s*=/.test(stem)) return false;
        return true;
    }

    return true;
}

function filterQuestions(list, ctx = {}) {
    return (Array.isArray(list) ? list : []).filter((q) => questionFitsObjective(q, ctx));
}

/** Prompt line that pins the objective for the question writer. */
function objectiveLockLine(ctx = {}) {
    const objective = ctx.objective || objectiveOf(ctx);
    if (!objective) return '';
    const name = norm(ctx.skillName || 'this skill');
    if (objective === 'counting') {
        return (
            `OBJECTIVE LOCK - ${name} is a COUNTING skill. Every question must ask the learner to count objects or name a number in a counting sequence, ` +
            'using the same representation the lesson uses. Never write an addition or subtraction equation (no 3 + 4 = ? or 7 - 2 = ?), ' +
            'and never ask the learner to add, put together, take away or subtract. Use only counting numbers within the range the lesson teaches.'
        );
    }
    if (objective === 'addition') {
        return (
            `OBJECTIVE LOCK - ${name} is an ADDITION skill. Every question must use addition (putting groups together, counting on to add, or a + equation) ` +
            'and the same representation as the lesson. Never write a subtraction or take-away question.'
        );
    }
    if (objective === 'subtraction') {
        return (
            `OBJECTIVE LOCK - ${name} is a SUBTRACTION skill. Every question must use subtraction (taking away, counting back, or a - equation) ` +
            'and the same representation as the lesson. Never write an addition or put-together question.'
        );
    }
    if (objective === 'combinatorics') {
        return (
            `OBJECTIVE LOCK - ${name} is a COMBINATORICS / counting-principle skill. Every question must test combinations, permutations, casework, ` +
            'probability or inclusion-exclusion exactly as the lesson teaches (for example "how many ways" or "what is the probability"). ' +
            'Never reduce it to counting objects one by one or to naming a number in a counting sequence.'
        );
    }
    return (
        `OBJECTIVE LOCK - ${name}: every question must test exactly the skill and operation taught in the lesson, ` +
        'using the same representation and grade-appropriate numbers. Never introduce a different operation.'
    );
}

module.exports = {
    objectiveOf,
    questionFitsObjective,
    filterQuestions,
    objectiveLockLine,
    hasCountingSignal,
    hasExplicitAddEquation,
    hasExplicitSubEquation
};
