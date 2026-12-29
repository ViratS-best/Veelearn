'use strict';

/**
 * Phase 3 checks that need no API key, no database and no network.
 *
 *   node test-ai-session.js
 *
 * The point of P3 is that a free model cannot break a session: everything it
 * says is validated here, and every failure path has to end in a playable
 * deterministic script. These checks cover the acceptance tests from §19.3
 * (call budget, 429 → bank mode, no answer leaks) plus the protocol itself.
 */

const path = require('path');
const fs = require('fs');

const prompts = require('./pedagogy-prompts');
const createSessionAI = require('./session-ai');

const FRONTEND = path.join(__dirname, '..', 'veelearn-frontend');

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
    if (cond) {
        pass += 1;
        return;
    }
    failures.push(detail ? `${name} — ${detail}` : name);
}

// --------------------------------------------------------- the one provider
// One provider: every AI call goes through Hack Club AI on the model chain.
const chatClient = require('./ai-chat');
const hackclub = require('./hackclub-ai');

// The product chain is claude-haiku-5.5 → gpt-6-luna on Hack Club, then a
// separate provider: OpenRouter with particle-ai/particle-1:free and rotating API keys.
// Haiku and luna can both be told not to reason, so a turn writes instead of
// waiting.
ok('the shared model is claude-haiku-5.5', chatClient.DEFAULT_MODEL === 'anthropic/claude-haiku-5.5', chatClient.DEFAULT_MODEL);
ok('the Hack Club client defaults to the same model', hackclub.DEFAULT_MODEL === 'anthropic/claude-haiku-5.5', hackclub.DEFAULT_MODEL);
ok('no pipeline still leads with the old GLM', !/z-ai\/glm-5\.3-flash:nitro/.test(fs.readFileSync(path.join(__dirname, 'ai-chat.js'), 'utf8')) && !/z-ai\/glm-5\.3-flash:nitro/.test(fs.readFileSync(path.join(__dirname, 'hackclub-ai.js'), 'utf8')));
ok(
    'haiku and luna are asked for no reasoning, other models are left alone',
    JSON.stringify(hackclub.reasoningFor('anthropic/claude-haiku-5.5')) === JSON.stringify({ effort: 'none' }) &&
        JSON.stringify(hackclub.reasoningFor('openai/gpt-6-luna')) === JSON.stringify({ effort: 'none' }) &&
        hackclub.reasoningFor('google/gemini-3.5-flash-lite') === null &&
        JSON.stringify(hackclub.reasoningFor('openai/gpt-6-luna', { effort: 'high' })) ===
            JSON.stringify({ effort: 'high' })
);
ok(
    'the reasoning default reaches both request paths',
    /const reasoning = reasoningFor\(model, opts\.reasoning\)/.test(
        fs.readFileSync(path.join(__dirname, 'hackclub-ai.js'), 'utf8')
    ) && /const reasoning = hackclub\.reasoningFor\(model, opts\.reasoning\)/.test(
        fs.readFileSync(path.join(__dirname, 'ai-chat.js'), 'utf8')
    )
);
ok(
    'the Hack Club fallback is exactly luna',
    JSON.stringify(hackclub.DEFAULT_FALLBACK_MODELS) === JSON.stringify(['openai/gpt-6-luna']),
    JSON.stringify(hackclub.DEFAULT_FALLBACK_MODELS)
);
const hackclubSrc = fs.readFileSync(path.join(__dirname, 'hackclub-ai.js'), 'utf8');
ok('the Hack Club endpoint is called first', hackclubSrc.includes('https://ai.hackclub.com/proxy/v1/chat/completions'));
ok(
    'OpenRouter is a separate provider with rotating keys',
    hackclubSrc.includes('https://openrouter.ai/api/v1/chat/completions') &&
        hackclubSrc.includes('OPENROUTER_API_KEYS') &&
        hackclubSrc.includes('OPENROUTER_MODEL') &&
        hackclubSrc.includes('openRouterKeyCursor')
);
ok(
    'the OpenRouter model defaults to particle-ai/particle-1:free',
    hackclub.getOpenRouterModel() === 'particle-ai/particle-1:free',
    hackclub.getOpenRouterModel()
);

// Haiku leads the chain, so the board, the lesson and every other caller share
// it — with reasoning off, which is what keeps replies coming.
const sessionAiSrc = fs.readFileSync(path.join(__dirname, 'session-ai.js'), 'utf8');
const builderRoutesSrc = fs.readFileSync(path.join(__dirname, 'outline-build-routes.js'), 'utf8');
const visualBuilderSrc = fs.readFileSync(path.join(__dirname, 'visual-builder.js'), 'utf8');
ok(
    'board visuals are built by the DeepSeek visual builder, not Haiku canvas code',
    /deepseek\/deepseek-v4\.1-flash-1214/.test(visualBuilderSrc) &&
        /require\('\.\/visual-builder'\)\.VISUAL_MODEL/.test(sessionAiSrc) &&
        /BOARD_MODEL/.test(sessionAiSrc)
);
ok(
    'the board asks for reasoning effort none whatever it is pinned to',
    /const BOARD_REASONING = \{ effort: 'none' \};/.test(sessionAiSrc)
);
ok('the outline filler uses the product chain', /anthropic\/claude-haiku-5\.5/.test(builderRoutesSrc));
const scenePrompt = require('./board-scene').SYSTEM_PROMPT;
ok(
    'a thinking model is told to write only the scene',
    /never write the thinking/.test(scenePrompt) && /starts with TITLE:/.test(scenePrompt)
);
ok('the board can draw a projected 3D scene', /project the points yourself/.test(scenePrompt));
ok('a bigger scene is not cut off', require('./board-scene').MAX_CODE >= 6000);
ok(
    'the chat body carries a reasoning control',
    /if \(reasoning\) body\.reasoning = reasoning;/.test(
        fs.readFileSync(path.join(__dirname, 'hackclub-ai.js'), 'utf8')
    ) && /hackclub\.reasoningFor\(model, opts\.reasoning\)/.test(fs.readFileSync(path.join(__dirname, 'ai-chat.js'), 'utf8'))
);
ok(
    'the expensive nitro route is never the default',
    !/['"][^'"]*:nitro['"]/.test(
        [
            fs.readFileSync(path.join(__dirname, 'hackclub-ai.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'ai-chat.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'session-ai.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'session-engine.js'), 'utf8')
        ].join('\n')
    )
);

const savedHcKey = process.env.HACKCLUBAI_KEY;
process.env.HACKCLUBAI_KEY = ' hc-test-key ';
ok('the Hack Club key is read for the config checks', JSON.stringify(chatClient.getAiKeys()) === JSON.stringify(['hc-test-key']), JSON.stringify(chatClient.getAiKeys()));
if (savedHcKey === undefined) delete process.env.HACKCLUBAI_KEY;
else process.env.HACKCLUBAI_KEY = savedHcKey;

ok('a stale dots model in env falls back to the default', (() => {
    const before = process.env.HACKCLUBAI_MODEL;
    process.env.HACKCLUBAI_MODEL = 'dots-studio/dots-3-note-preview:free';
    const model = hackclub.getHackClubModel();
    if (before === undefined) delete process.env.HACKCLUBAI_MODEL;
    else process.env.HACKCLUBAI_MODEL = before;
    return model === 'anthropic/claude-haiku-5.5';
})());
ok('a deliberate model override still wins', (() => {
    const before = process.env.HACKCLUBAI_MODEL;
    process.env.HACKCLUBAI_MODEL = 'google/gemma-4-31b-it:free';
    const model = hackclub.getHackClubModel();
    if (before === undefined) delete process.env.HACKCLUBAI_MODEL;
    else process.env.HACKCLUBAI_MODEL = before;
    return model === 'google/gemma-4-31b-it:free';
})());

ok('the Hack Club chain is haiku, then luna', (() => {
    const list = hackclub.getHackClubModelCandidates();
    return (
        list.length === 2 &&
        list[0] === 'anthropic/claude-haiku-5.5' &&
        list[1] === 'openai/gpt-6-luna'
    );
})());
ok('the Hack Club chain never repeats a model', (() => {
    const list = hackclub.getHackClubModelCandidates('google/gemma-4-26b-a4b-it');
    return new Set(list).size === list.length;
})());

ok('OpenRouter keys are read from one comma-separated variable', (() => {
    const before = process.env.OPENROUTER_API_KEYS;
    process.env.OPENROUTER_API_KEYS = ' or-key-1 , or-key-2 ,, or-key-1, or-key-3 ';
    const keys = hackclub.getOpenRouterKeys();
    if (before === undefined) delete process.env.OPENROUTER_API_KEYS;
    else process.env.OPENROUTER_API_KEYS = before;
    return JSON.stringify(keys) === JSON.stringify(['or-key-1', 'or-key-2', 'or-key-3']);
})());
ok('OPENROUTER_MODEL replaces the free default', (() => {
    const before = process.env.OPENROUTER_MODEL;
    delete process.env.OPENROUTER_MODEL;
    const fallback = hackclub.getOpenRouterModel();
    process.env.OPENROUTER_MODEL = 'deepseek/deepseek-chat-v3:free';
    const chosen = hackclub.getOpenRouterModel();
    if (before === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = before;
    return fallback === 'particle-ai/particle-1:free' && chosen === 'deepseek/deepseek-chat-v3:free';
})());

ok('no key anywhere means an empty list', (() => {
    const before = process.env.HACKCLUBAI_KEY;
    const beforeOr = process.env.OPENROUTER_API_KEYS;
    delete process.env.HACKCLUBAI_KEY;
    delete process.env.OPENROUTER_API_KEYS;
    const list = chatClient.getAiKeys();
    if (before !== undefined) process.env.HACKCLUBAI_KEY = before;
    if (beforeOr !== undefined) process.env.OPENROUTER_API_KEYS = beforeOr;
    return list.length === 0;
})());
ok('OpenRouter alone still counts as configured', (() => {
    const before = process.env.HACKCLUBAI_KEY;
    const beforeOr = process.env.OPENROUTER_API_KEYS;
    delete process.env.HACKCLUBAI_KEY;
    process.env.OPENROUTER_API_KEYS = 'or-only';
    const list = chatClient.getAiKeys();
    if (before !== undefined) process.env.HACKCLUBAI_KEY = before;
    if (beforeOr === undefined) delete process.env.OPENROUTER_API_KEYS;
    else process.env.OPENROUTER_API_KEYS = beforeOr;
    return JSON.stringify(list) === JSON.stringify(['or-only']);
})());
ok('an extra fallback from env still comes before luna', (() => {
    const before = process.env.HACKCLUBAI_FALLBACK_MODELS;
    process.env.HACKCLUBAI_FALLBACK_MODELS = 'explicit/extra';
    const list = hackclub.getHackClubModelCandidates();
    if (before === undefined) delete process.env.HACKCLUBAI_FALLBACK_MODELS;
    else process.env.HACKCLUBAI_FALLBACK_MODELS = before;
    return list.indexOf('explicit/extra') > -1 && list.indexOf('explicit/extra') < list.indexOf('openai/gpt-6-luna');
})());

const savedModel = process.env.HACKCLUBAI_MODEL;
process.env.HACKCLUBAI_MODEL = 'google/other-model:free';
const candidateList = chatClient.getModelCandidates({ model: 'explicit/model' });
ok('an explicit model is tried first', candidateList[0] === 'explicit/model', candidateList.join(','));
ok('the env model and the rest of the chain are both candidates', candidateList.includes('google/other-model:free') && candidateList.includes('openai/gpt-6-luna'));
if (savedModel === undefined) delete process.env.HACKCLUBAI_MODEL;
else process.env.HACKCLUBAI_MODEL = savedModel;

// Prose callers must not be told to answer in JSON; the session scripts must.
const prosePacking = hackclub.toHackClubMessages([{ role: 'system', content: 'You are a tutor.' }, { role: 'user', content: 'help' }], { jsonMust: false });
const jsonPacking = hackclub.toHackClubMessages([{ role: 'user', content: 'give me a script' }], { jsonMust: true });
ok('prose mode does not force JSON', !/MUST use JSON/i.test(JSON.stringify(prosePacking.messages)));
ok('json mode does force JSON', /MUST use JSON/i.test(JSON.stringify(jsonPacking.messages)));
ok('system text survives as instructions', /INSTRUCTIONS/.test(JSON.stringify(prosePacking.messages)));

// ------------------------------------------------------------ frontend parity
const annotateSrc = fs.readFileSync(path.join(FRONTEND, 'annotate.js'), 'utf8');
const apiBlock = annotateSrc.slice(annotateSrc.indexOf('  const api = {'));
const playerNames = [...apiBlock.slice(0, apiBlock.indexOf('};')).matchAll(/^\s{4}(\w+),?$/gm)].map((m) => m[1]);
const helpers = ['attach', 'clear', 'play', 'labelOf', 'isReduced', 'count', 'MAX_LIVE'];
const playerPrimitives = playerNames.filter((n) => !helpers.includes(n));

ok('the player exposes 12 drawing primitives', playerPrimitives.length === 12, playerPrimitives.join(','));
ok(
    'the server whitelist is exactly the player vocabulary',
    playerPrimitives.length === prompts.PRIMITIVES.length && playerPrimitives.every((p) => prompts.PRIMITIVES.includes(p)),
    `${playerPrimitives.join(',')} vs ${prompts.PRIMITIVES.join(',')}`
);

const boardSrc = fs.readFileSync(path.join(FRONTEND, 'board.js'), 'utf8');
const supportedBlock = boardSrc.slice(boardSrc.indexOf('const SUPPORTED = ['), boardSrc.indexOf('];', boardSrc.indexOf('const SUPPORTED = [')));
const boardPresets = [...supportedBlock.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
ok('the board advertises its presets', boardPresets.length >= 10, String(boardPresets.length));
ok(
    'the prompt preset list matches the board',
    boardPresets.length === prompts.PRESETS.length && boardPresets.every((p) => prompts.PRESETS.includes(p)),
    `${boardPresets.join(',')} vs ${prompts.PRESETS.join(',')}`
);

// ------------------------------------------------------- generated board scenes
// The board used to fall back to a stock parabola for every question without a
// preset. Scenes are now generated per question: validated here, run sandboxed
// on the page.
const boardScene = require('./board-scene');
const sessionAppSrc = fs.readFileSync(path.join(FRONTEND, 'session', 'session-app.js'), 'utf8');

ok('the AI loop exposes a board scene', typeof createSessionAI({}).boardScene === 'function');

// Sessions walk the creator's plan from its first row and the rail names skills
// per unit, so a fresh session no longer opens on a later unit's review.
const engineSrc = fs.readFileSync(path.join(__dirname, 'session-engine.js'), 'utf8');
const schemaSrc = fs.readFileSync(path.join(__dirname, 'session-schema.js'), 'utf8');
ok('a session takes the first open row in plan order', /for \(const row of open\)/.test(engineSrc));
ok(
    'focus items carry the unit they belong to',
    /unit_label/.test(schemaSrc) && /unitLabel: i\.unit_label/.test(engineSrc)
);
ok(
    'the rail groups one circle per skill under its unit',
    /sx-focus-unit/.test(sessionAppSrc) && /sx-unit-skills/.test(sessionAppSrc)
);
ok('the answered row updates by row id, not only by skill id', /const byRow/.test(sessionAppSrc));

const GOOD_CODE =
    'function draw(ctx, W, H, S, t) { ctx.fillStyle = "#ea580c"; ctx.fillRect(20, 20, S.a * 20, 30); ctx.fillText("a", 20, 80); }';
const goodScene = boardScene.sanitizeScene({
    title: 'Halving the bar',
    steps: ['Split the bar into two equal parts.', 'Shade one part.'],
    controls: [{ key: 'a', label: 'Shade', min: 0, max: 4, step: 0.1, value: 1 }],
    code: GOOD_CODE
});
ok('a canvas scene is accepted', Boolean(goodScene.scene && goodScene.scene.code.includes('function draw')));
ok('its sliders survive', goodScene.scene.controls.length === 1 && goodScene.scene.controls[0].key === 'a');
ok('its steps survive', goodScene.scene.steps.length === 2);

const PLAIN_REPLY = [
    'TITLE: Undoing the subtraction',
    'STEPS:',
    '- y is 4 too big, so add 4 to both sides.',
    '- 9 + 4 = 13.',
    'CONTROLS:',
    '- a | Add to both sides | 0 | 8 | 1 | 4',
    'CODE:',
    '```js',
    'function draw(ctx, W, H, S, t) {',
    '  ctx.fillStyle = "#ea580c";',
    '  ctx.fillText("y = " + (9 + S.a), 24, 40);',
    '}',
    '```'
].join('\n');
const plainParsed = boardScene.parseSceneText(PLAIN_REPLY);
ok('a plain-text scene parses', Boolean(plainParsed), JSON.stringify(plainParsed));
// A board with no slider is a picture: every scene must let the learner move the
// quantity the question is about.
ok('the board asks for at least one slider', /1 to 3 sliders, never empty/.test(boardScene.SYSTEM_PROMPT));
ok('its code keeps its newlines and quotes', plainParsed && /fillText\("y = "/.test(plainParsed.code) && plainParsed.code.split('\n').length >= 4);
ok('its steps and slider parse', plainParsed && plainParsed.steps.length === 2 && plainParsed.controls[0].key === 'a');
const noisyParsed = boardScene.parseSceneText(
    PLAIN_REPLY.replace('CODE:', 'Here is the drawing I designed for you.').concat('\n\nThat should make it clear.')
);
ok('prose around the reply does not enter the code', noisyParsed && noisyParsed.code.endsWith('}') && !/That should/.test(noisyParsed.code));
const sanitizedPlain = boardScene.sanitizeScene(plainParsed);
ok('the parsed scene passes the safety gate', Boolean(sanitizedPlain.scene && sanitizedPlain.scene.code));

const UNSAFE_CODE = [
    'function draw(){ fetch("https://evil.test") }',
    'function draw(){ document.body.innerHTML = "x" }',
    'function draw(){ window.parent.location = "https://evil.test" }',
    'function draw(){ eval("1") }',
    'function draw(){ var x = new Function("return 1") }',
    'function draw(){ localStorage.setItem("a","b") }'
];
ok(
    'unsafe scene code is refused',
    UNSAFE_CODE.every((code) => !boardScene.sanitizeScene({ code }).scene),
    UNSAFE_CODE.filter((code) => boardScene.sanitizeScene({ code }).scene).join(' | ')
);
ok('code without a draw function is refused', !boardScene.sanitizeScene({ code: 'console.log(1)' }).scene);
ok('a scene with neither code, preset nor steps is refused', !boardScene.sanitizeScene({ title: 'x' }).scene);
const tagScene = boardScene.sanitizeScene({ code: 'function draw(){ /* </script> */ }' });
ok(
    'a tag-closing sequence never reaches the scene document',
    !tagScene.scene || !/<\/script/i.test(tagScene.scene.code),
    tagScene.scene ? tagScene.scene.code.slice(0, 80) : 'scene rejected'
);

const clamped = boardScene.sanitizeScene({
    steps: ['x'],
    controls: [{ key: 'k', min: 0, max: 10, step: 1, value: 99 }]
});
ok('a slider value is clamped into range', clamped.scene.controls[0].value === 10);
ok(
    'at most three sliders survive',
    boardScene.sanitizeScene({
        steps: ['x'],
        controls: Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, min: 0, max: 5, value: 1 }))
    }).scene.controls.length === 3
);

const sceneFallback = boardScene.fallbackScene({
    question: { stem: 'Solve 2x + 5 > 17', options: [] },
    skill: { name: 'Inequalities' },
    solution: { steps: ['Subtract 5 from both sides.', 'Divide both sides by 2.'] }
});
ok('the fallback shows the authored method', sceneFallback.scene.steps.length === 2);
ok('the fallback invents no graph', sceneFallback.scene.preset === '' && sceneFallback.scene.code === '');

ok('generated scenes run in a sandboxed frame', /setAttribute\('sandbox', 'allow-scripts'\)/.test(boardSrc));
ok(
    'the scene document has its own deny-all CSP',
    /Content-Security-Policy/.test(boardSrc) &&
        /default-src/.test(boardSrc) &&
        /'none'/.test(boardSrc.replace(/\\'/g, "'"))
);
ok('a scene can upgrade an open board without retyping the steps', /async function scene\(payload\)/.test(boardSrc));
ok('the session asks the server to draw this question', /\/board`/.test(sessionAppSrc) && /loadCoachSketch/.test(sessionAppSrc));
ok('the stock-parabola fallback is gone', !/return 'function_plot';/.test(sessionAppSrc));

// ------------------------------------------------- the lesson, not the thinking
// A session used to open on a two-sentence overview and then jump to problems,
// and the model sometimes narrated its own plan ("The user wants me to…"). The
// learning section is now a full lesson from the outline, with worked examples,
// and planning is dropped server-side and in the page.
const sessionEngine = require('./session-engine');
const sessionHtmlSrc = fs.readFileSync(path.join(FRONTEND, 'session.html'), 'utf8');

const written = sessionEngine.cleanLesson(
    'The user wants me to teach adding fractions.\n\nLet me plan the lesson first.\n\n' +
        '## Adding fractions\n\nEach fraction counts parts of the same whole.\n\n' +
        '## Worked example\n\n1. Add 1/4 + 2/4.\n2. Add the numerators: 3/4.\n'
);
ok('every lesson section survives the cleaner', /## Adding fractions/.test(written) && /## Worked example/.test(written), written.slice(0, 120));
ok('planning never reaches the learner', !/the user|let me plan/i.test(written), written.slice(0, 160));
ok(
    'a reply that is only planning falls back to the unit text',
    sessionEngine.cleanLesson('The user wants a lesson about fractions.') === ''
);
ok('the page uses the same rule', /function cleanLesson/.test(sessionAppSrc) && /PLANNING_TELL/.test(sessionAppSrc));
ok(
    'the old keep-only-the-last-paragraph rule is gone',
    !/usable\[usable\.length - 1\]/.test(sessionAppSrc) && !/usable\[usable\.length - 1\]/.test(engineSrc)
);

// The lesson is now a pack (unit-pack.js): the AI writes its own teaching from
// the outline's syllabus, with as many worked examples as the idea needs, and
// the practice questions are written from that lesson.
const unitPack = require('./unit-pack');
const unitPackSrc = fs.readFileSync(path.join(__dirname, 'unit-pack.js'), 'utf8');
ok(
    'the lesson is written from the syllabus, not copied from it',
    /Do NOT paraphrase it, quote it/.test(unitPackSrc) && /write your own lesson/.test(unitPackSrc)
);
ok(
    'a lesson teaches a method, not just prose',
    /## The method/.test(unitPackSrc) && /numbered attack plan/.test(unitPackSrc)
);
ok(
    'the model decides how many worked examples, and never fewer than three',
    /Three to six worked examples/.test(unitPackSrc) && /never fewer than three/.test(unitPackSrc)
);
ok(
    'the last example is as hard as the hardest card',
    /LAST example must be the same kind of question/.test(unitPackSrc)
);
ok('a lesson ends with a self-check', /## Try it yourself/.test(unitPackSrc));
ok(
    'the lesson has room to finish',
    /max_tokens: 12000/.test(unitPackSrc) && /budgetMs: 180000/.test(unitPackSrc),
    'a full lesson needs ~2500 words of room and a stream that is not killed early'
);
ok(
    'a headingless reply is retried, never shown as the brief',
    /lesson had no heading — retrying once/.test(unitPackSrc) && /must begin with the line "## What this is"/.test(unitPackSrc)
);
ok(
    'the questions are written from the lesson',
    unitPackSrc.includes('${String(lessonMd') && /must be solvable with the method the lesson teaches/.test(unitPackSrc)
);
ok('pack questions climb a tier ladder', /climbing from tier 1 to tier/.test(unitPackSrc));
ok(
    'pack questions carry a three-rung ladder and worked steps',
    /hints are a ladder of exactly three/.test(unitPackSrc) && /steps are the worked method/.test(unitPackSrc)
);

const samplePackQuestion = unitPack.cleanQuestion(
    {
        stem: 'Find the derivative of x^4',
        options: ['4x^3', 'x^5', '4x', '4'],
        answer: 0,
        tier: 9,
        hints: ['Power rule', 'Bring the 4 down', 'Subtract one from the exponent'],
        steps: ['d/dx x^n = n x^(n-1)', '4x^3'],
        explanation: 'The power rule drops the exponent by one.'
    },
    { tierMax: 3 }
);
ok(
    'a pack question is gradable and its key survives the shuffle',
    samplePackQuestion &&
        samplePackQuestion.options.length === 4 &&
        samplePackQuestion.answer === samplePackQuestion.options.find((o) => o.t === '4x^3').k,
    JSON.stringify(samplePackQuestion)
);
ok('a pack question is capped at the pack tier', samplePackQuestion && samplePackQuestion.tier === 3);
ok(
    'an answer index that does not exist is dropped',
    unitPack.cleanQuestion({ stem: 'Find x in 2x = 4', options: ['1', '2', '3'], answer: 5 }) === null
);
ok(
    'a question with too few options is dropped',
    unitPack.cleanQuestion({ stem: 'Find x in 2x = 4', options: ['1', '2'], answer: 0 }) === null
);

// The ask is a teaching turn now: it works a twin example, applies it to the
// card, and only names the option once the learner has answered.
ok(
    'an ask works a twin example and applies it to the card',
    /Work a TWIN example/.test(engineSrc) && /Apply that method to the learner's card/.test(engineSrc)
);
ok('an ask is long enough to teach', /150 to 350 words/.test(engineSrc));
ok('an ask never ends with a question at the learner', /Never end with a question back at the learner/.test(engineSrc));
ok(
    'an ask withholds the option until the card is answered',
    /answeredCard/.test(engineSrc) && /The learner has already answered this card/.test(engineSrc)
);
ok('the old three-sentence ask is gone', !/at most three short sentences/.test(engineSrc));

// The card on screen, not the last id in the served list.
ok(
    'the current card is served with its id in the list and tracked, not guessed from it',
    /SET question_ids = \?, current_question_id = \? WHERE id = \?/.test(engineSrc) &&
        /item\.current_question_id \|\| 0\) \|\| \(qids\.length/.test(engineSrc) &&
        /current_question_id = \?,/.test(engineSrc)
);
ok('a skipped item forgets its card', /status = 'deferred', current_question_id = NULL/.test(engineSrc));

const schemaFileSrc = fs.readFileSync(path.join(__dirname, 'session-schema.js'), 'utf8');
ok(
    'packs are cached per skill and learner level',
    /CREATE TABLE IF NOT EXISTS unit_packs/.test(schemaFileSrc) && /uniq_unit_pack \(skill_id, learner_level\)/.test(schemaFileSrc)
);
ok('the current card is a column on the focus item', /current_question_id INT NULL/.test(schemaFileSrc));
const outlineFileSrc = fs.readFileSync(path.join(__dirname, 'outline.js'), 'utf8');
ok('an outline unit asks for the mastery gate', /targetDots: ids\.length >= 4 \? 4 : 3/.test(outlineFileSrc));
ok('a small unit still gets a checkpoint', /const REVIEW_MIN = 2;/.test(outlineFileSrc));
ok('the unit brief is no longer cut to 900 characters', /const FRAME_CHARS = 4000;/.test(outlineFileSrc));

ok(
    'the card offers two ways to be taught',
    /id="sx-teach-step"/.test(sessionHtmlSrc) && /id="sx-teach-example"/.test(sessionHtmlSrc)
);
ok(
    'the buttons send a teaching ask, not a typed question',
    /askVee\('Teach me this step', 'step'\)/.test(sessionAppSrc) && /askMode \? \{ question, askMode \}/.test(sessionAppSrc)
);
const routesSrc = fs.readFileSync(path.join(__dirname, 'session-routes.js'), 'utf8');
ok(
    'asks say whether they come from the lesson or the practice card',
    /payload\.scope = isLesson \? 'lesson' : 'card'/.test(sessionAppSrc) &&
        /scope: req\.body && req\.body\.scope/.test(routesSrc) &&
        /askingFromLesson/.test(engineSrc)
);
{
    // Executable checks for the inline formatter: emphasis must never rewrite
    // multiplication, exponents, math or code.
    const vm = require('vm');
    const veeLessonSrc = fs.readFileSync(path.join(__dirname, '..', 'veelearn-frontend', 'vee-lesson.js'), 'utf8');
    const fakeDoc = {
        createElement: (tag) => ({
            tag,
            className: '',
            children: [],
            textContent: '',
            appendChild(child) {
                this.children.push(child);
                return child;
            }
        }),
        createTextNode: (text) => ({ text: String(text) })
    };
    const ctx = { window: {}, document: fakeDoc };
    vm.runInNewContext(veeLessonSrc, ctx);
    const inline = (value) => {
        const root = fakeDoc.createElement('p');
        ctx.window.VeeLesson.renderInline(root, value);
        const ser = (n) => {
            if (n.text != null) return n.text;
            const inner = n.children.length ? n.children.map(ser).join('') : n.textContent;
            if (n.tag === 'p') return inner;
            return `<${n.tag}${n.className ? ` class="${n.className}"` : ''}>${inner}</${n.tag}>`;
        };
        return ser(root);
    };
    ok(
        'single-asterisk emphasis renders as italic, not raw stars',
        inline('*Check:* always undo') === '<em>Check:</em> always undo' &&
            inline('**Bold.** rest') === '<strong>Bold.</strong> rest',
        inline('*Check:* always undo')
    );
    ok(
        'multiplication and exponents keep their asterisks',
        inline('5*3*2 and 2 * 3 * 4') === '5*3*2 and 2 * 3 * 4' &&
            inline('2**n and 3**m') === '2**n and 3**m',
        inline('5*3*2 and 2 * 3 * 4')
    );
    ok(
        'math and code spans are never read as emphasis',
        inline('$5*3*2$ is `a*b*c`') === '$5*3*2$ is <code class="vee-inline-code">a*b*c</code>',
        inline('$5*3*2$ is `a*b*c`')
    );
}
ok(
    'explain it again asks for a different lesson',
    /streamTeach\(el\('sx-intro-text'\), \{ fresh: taught \}\)/.test(sessionAppSrc)
);
ok(
    'the rail marks a unit that is not solid yet',
    /is-weak/.test(sessionAppSrc) && /not solid yet/.test(sessionAppSrc)
);
ok('the outline material travels whole enough to teach from', /unitText\.slice\(0, 4000\)/.test(engineSrc));
ok(
    'the page renders the lesson as sections',
    /function renderLesson/.test(sessionAppSrc) && /sx-lesson-h/.test(sessionAppSrc) && /sx-lesson-steps/.test(sessionAppSrc)
);
ok('a fenced diagram becomes a block, not backticks in a paragraph', /sx-lesson-pre/.test(sessionAppSrc));
ok('the prompt steers diagrams away from ASCII art', /code fences and ASCII art are not/.test(unitPackSrc));
ok(
    'the learning section comes before practice',
    /id="sx-intro-start">Start practice</.test(sessionHtmlSrc) && /Start practice/.test(sessionAppSrc)
);

// ------------------------------------------------- the session starts on content
// "Course Overview" was planned as Unit 1 of an outline course, so the first card
// of a session asked "What is the general scope of this course?" and the lesson
// above it taught nothing about the subject.
const outlineSrc = fs.readFileSync(path.join(__dirname, 'outline.js'), 'utf8');
const impactSrc = fs.readFileSync(path.join(__dirname, 'creator-impact.js'), 'utf8');
const isMetaUnit = require('./outline').isMetaUnit;
ok('an outline never plans an overview page as a unit', /if \(isMetaUnit\(unit\.title\)\) continue;/.test(outlineSrc));
ok('the content planner skips it too', /isMetaUnit\(u\.title\)/.test(impactSrc) && /isMetaUnit\(unit\.title\)/.test(impactSrc));
ok(
    'overview titles are recognised',
    ['Course Overview', '📚 Course Overview', 'What you will learn', 'Introduction', 'Welcome!'].every((t) => isMetaUnit(t)),
    'the overview page is not a unit'
);
ok(
    'a real unit with an introduction in its name is still taught',
    !isMetaUnit('Introduction to Functions') && !isMetaUnit('Linear Equations & Graphing')
);

// ------------------------------------------------- nothing but the lesson streams
const echoed =
    'Learning\n\nQuadratic Equations & Functions\nCourse: Algebra Fundamentals, Unit: Quadratics. ' +
    'The outline material covers: - the formula\n\nStructure plan: start with a ball, then the formula.\n\n' +
    '## The quadratic formula\n\nIt solves every quadratic.\n\n## Worked example\n\n1. Read a, b, c.\n';
const started = sessionEngine.cleanLesson(echoed, { requireHeading: true });
ok('a lesson starts at its first heading', started.startsWith('## The quadratic formula'), started.slice(0, 60));
ok('the brief quoted back never reaches the card', !/outline material|structure plan|quadratic equations & functions/i.test(started));
ok(
    'a reply that only quotes the brief is not a lesson',
    sessionEngine.cleanLesson('Learning\n\nCourse: Algebra. The outline material covers: roots.\n\nStructure plan: teach it.', {
        requireHeading: true
    }) === ''
);
ok('the page holds the same rule while it streams', /requireHeading: true/.test(sessionAppSrc));
ok(
    'the learning card says it is writing instead of sitting blank',
    /const status = el\('sx-teach-status'\)/.test(sessionAppSrc) && /status\.hidden = false/.test(sessionAppSrc)
);
ok(
    'the lesson is written without a reasoning pause',
            /const LESSON_MODEL =/.test(engineSrc) &&
        /anthropic\/claude-haiku-5\.5/.test(engineSrc) &&
        /reasoning: LESSON_REASONING/.test(engineSrc)
);
ok(
    'the streaming request carries the reasoning control',
    /if \(reasoning\) body\.reasoning = reasoning;/.test(fs.readFileSync(path.join(__dirname, 'ai-chat.js'), 'utf8'))
);
ok(
    'a card opens a DeepSeek visual sketch through VeeVisual while authored diagrams stay as fallback',
    /VeeVisual\.create/.test(sessionAppSrc) && /payload\.visualId/.test(sessionAppSrc) && /fallbackScene/.test(sessionAppSrc)
);

const mascotSrc = fs.readFileSync(path.join(FRONTEND, 'mascot.js'), 'utf8');
const mouthBlock = mascotSrc.slice(mascotSrc.indexOf('const MOUTH'), mascotSrc.indexOf('};', mascotSrc.indexOf('const MOUTH')));
const mouthKeys = [...mouthBlock.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]);
ok('the rig implements every mood the protocol allows', prompts.MOODS.every((m) => mouthKeys.includes(m)), mouthKeys.join(','));
ok('the protocol has no mood the rig cannot draw', prompts.MOODS.length === mouthKeys.length, `${prompts.MOODS.length} vs ${mouthKeys.length}`);

// ------------------------------------------------------------------- fixtures
const ALGEBRA = {
    id: 501,
    skill_id: 7,
    tier: 2,
    qtype: 'mcq',
    stem: 'Solve 2x + 5 > 17. Which step keeps the inequality true?',
    options: JSON.stringify([
        { k: 'A', t: 'Subtract 5 from both sides, then divide both sides by 2', why: '' },
        { k: 'B', t: 'Subtract 5 from both sides, then multiply both sides by 2', why: 'You multiplied where you should have divided.' },
        { k: 'C', t: 'Divide both sides by 2 first, then subtract 5', why: 'Dividing first hides the constant you need.' },
        { k: 'D', t: 'Add 5 to both sides, then divide both sides by 2', why: 'Adding the constant instead of subtracting it.' }
    ]),
    answer: 'A',
    hints: JSON.stringify(['What is the inverse of adding 5?']),
    solution_steps: JSON.stringify(['2x + 5 > 17', '2x > 12', 'x > 6']),
    visual: null
};

const NUMERIC = {
    id: 502,
    skill_id: 7,
    tier: 1,
    qtype: 'mcq',
    qtype: 'numeric',
    stem: 'Solve 2x = 14.',
    options: JSON.stringify([
        { k: 'A', t: 'x = 7', why: '' },
        { k: 'B', t: 'x = 28', why: 'You multiplied instead of dividing.' },
        { k: 'C', t: 'x = 12', why: 'You subtracted 2 instead of dividing by 2.' },
        { k: 'D', t: 'x = 9', why: 'You added 2 instead of dividing by 2.' }
    ]),
    answer: '7',
    hints: JSON.stringify(['What is the inverse of multiplying by 2?']),
    solution_steps: JSON.stringify(['2x = 14', 'x = 7']),
    visual: null
};

function makeQBank(rows) {
    const table = new Map(rows.map((r) => [r.id, r]));
    return {
        getRaw: async (id) => table.get(Number(id)) || null,
        getSkill: async (id) => ({ id, code: 'ALG.INEQ', name: 'Solving inequalities', grade_band: '6-8', misconceptions: JSON.stringify(['flips the inequality when it should not']) }),
        toCard: (row) => ({
            id: row.id,
            skillId: row.skill_id,
            tier: row.tier,
            type: row.qtype,
            stem: row.stem,
            options: JSON.parse(row.options).map((o) => ({ k: o.k, t: o.t })),
            hints: JSON.parse(row.hints),
            visual: null
        }),
        whyFor: (row, key) => {
            const hit = JSON.parse(row.options).find((o) => String(o.k).toUpperCase() === String(key || '').toUpperCase());
            return hit && hit.why ? hit.why : '';
        },
        solutionFor: (row) => ({ steps: JSON.parse(row.solution_steps), answer: String(row.answer) })
    };
}

function makeDb() {
    const events = [];
    return {
        events,
        query: async (sql, params) => {
            if (/COUNT\(\*\)/i.test(sql) && /session_events/i.test(sql)) return [{ c: events.length }];
            if (/MAX\(seq\)/i.test(sql)) return [{ s: events.length + 1 }];
            if (/INSERT INTO session_events/i.test(sql)) {
                events.push(params);
                return { affectedRows: 1 };
            }
            if (/session_focus_items/i.test(sql)) return [{ id: 1, skill_id: 7, question_ids: null, review_pool: null }];
            if (/skill_mastery/i.test(sql)) return [{ level: 2 }];
            return [];
        }
    };
}

let chatCalls = 0;
function scriptedChat(replies) {
    chatCalls = 0;
    const queue = Array.isArray(replies) ? replies.slice() : [];
    return async () => {
        chatCalls += 1;
        const next = queue.length > 1 ? queue.shift() : queue[0];
        if (next instanceof Error) throw next;
        return typeof next === 'string' ? next : JSON.stringify(next);
    };
}

function aiWith(chat, rows = [ALGEBRA, NUMERIC]) {
    const db = makeDb();
    const ai = createSessionAI({ query: db.query, qbank: makeQBank(rows), chat });
    return { ai, db };
}

// The player must understand every step the validator can emit.
const controlPlayed = ['say', 'move', 'mood', 'board'].every((name) =>
    new RegExp(`action === '${name}'`).test(annotateSrc)
);
ok('the player handles every control step the validator emits', controlPlayed);
ok(
    'every primitive the validator emits is a player function',
    prompts.PRIMITIVES.every((p) => playerNames.includes(p)),
    prompts.PRIMITIVES.filter((p) => !playerNames.includes(p)).join(',')
);

// ------------------------------------------------------------- prompt safety
const card = makeQBank([ALGEBRA]).toCard(ALGEBRA);
const messages = prompts.buildMessages({
    kind: 'reteach',
    question: card,
    skill: { name: 'Solving inequalities', level: 2, misconceptions: ['flips the inequality'] },
    distractor: 'B'
});
const promptText = JSON.stringify(messages);
ok('the prompt is three messages', messages.length === 3);
ok('the prompt never carries the answer key', !promptText.includes('"answer"') && !/answer\s*[:=]\s*"?A"?/i.test(promptText), promptText.slice(0, 120));
ok('the prompt keeps the stem', promptText.includes('2x + 5 > 17'));
ok('the prompt keeps the options', promptText.includes('multiply both sides by 2'));
ok('the prompt carries the chosen distractor and its authored reason', promptText.includes('THE STUDENT CHOSE') && promptText.includes('You multiplied'));
ok('the prompt names the skill', promptText.includes('Solving inequalities'));
ok('the system prompt forbids revealing the answer', /never state, spell out, compute or hint at the final answer/i.test(prompts.SYSTEM_PROMPT));
ok('the system prompt lists the whitelist', prompts.PRIMITIVES.every((p) => prompts.SYSTEM_PROMPT.includes(p)));
ok('the system prompt demands one JSON object', /ONE JSON OBJECT/.test(prompts.SYSTEM_PROMPT));
ok('a missing card is rejected', (() => {
    try {
        prompts.buildMessages({ kind: 'reteach', question: null });
        return false;
    } catch (e) {
        return e.status === 400;
    }
})());

// --------------------------------------------------------------- the protocol
const good = prompts.templateFallback({ mode: 'funnel', question: card, why: ALGEBRA_answer(), distractor: 'B' });
function ALGEBRA_answer() {
    return JSON.parse(ALGEBRA.options).find((o) => o.k === 'B').why;
}
ok('the template sanitises to 6 steps or fewer', good.script.length <= prompts.LIMITS.scriptHard);
ok('the template only uses playable anchors', good.script.every((s) => prompts.ANCHORS.includes(s.anchor || '#board')));
ok('the template names the misconception first', /^You multiplied/.test(good.say), good.say);
ok('the template is under the say cap', good.say.length <= prompts.LIMITS.say);
ok('the template is flagged', good.fallback === true);

const validated = createSessionAI.validateAction(
    {
        say: '  You   multiplied where you should have divided.  ',
        mood: 'oops',
        mode: 'funnel',
        script: [
            { at: 0, do: 'circle', anchor: '#sx-options [data-key=B]' },
            { at: 200, do: 'curved_pointer', anchor: '[data-annotate=why]' },
            { at: 400, do: 'laser', anchor: '[data-annotate=why]' },
            { at: 500, do: 'underline', anchor: '#sx-nope' },
            { at: 600, do: 'board', preset: 'holo_deck' },
            { at: 700, do: 'board', preset: 'number_line', params: { elements: [] } },
            { at: 800, do: 'mood', mood: 'chartreuse' },
            { at: 900, do: 'say', text: 'Look at the step where you multiplied.' }
        ],
        ask: { text: 'Which step flipped it?' },
        next: { action: 'advance' }
    },
    { mode: 'funnel', hasSolution: false }
).action;

ok('say whitespace is normalised', validated.say === 'You multiplied where you should have divided.', validated.say);
ok('a snake_case primitive alias is accepted', validated.script.some((s) => s.do === 'curve'));
ok('an unknown primitive is dropped', !validated.script.some((s) => s.do === 'laser'));
ok('an unknown anchor is dropped', !validated.script.some((s) => s.anchor === '#sx-nope'));
ok('an unknown preset is dropped', !validated.script.some((s) => s.preset === 'holo_deck'));
ok('a whitelisted preset survives', validated.script.some((s) => s.do === 'board' && s.preset === 'number_line'));
ok('an unknown mood is dropped', !validated.script.some((s) => s.mood === 'chartreuse'));
ok('steps stay ordered in time', validated.script.every((s, i, a) => i === 0 || s.at > a[i - 1].at));
ok('the script keeps its say step', validated.script.some((s) => s.do === 'say'));
ok('the ask is capped and kept', validated.ask && validated.ask.text === 'Which step flipped it?');

const offscreen = createSessionAI.validateAction(
    { say: 'Look at the steps.', script: [{ at: 0, do: 'box', anchor: '[data-annotate=solution]' }] },
    { mode: 'funnel', hasSolution: false }
).action;
ok('an annotation on a card that is not on screen is dropped', offscreen.script.length === 0);

const capped = createSessionAI.validateAction(
    {
        say: 'x'.repeat(600),
        script: Array.from({ length: 20 }, (_, i) => ({ at: i * 10, do: 'underline', anchor: '[data-annotate=stem]' }))
    },
    { mode: 'funnel', hasSolution: false }
).action;
ok('the say is capped', capped.say.length <= prompts.LIMITS.say + 1, String(capped.say.length));
ok('the script is capped at 12 strokes', capped.script.length === prompts.LIMITS.scriptHard, String(capped.script.length));

ok('an empty action is rejected', createSessionAI.validateAction({ say: '', script: [] }).action === null);

// ------------------------------------------------------------ the leak guard
ok('"the answer is A" is a leak', createSessionAI.leaksAnswer('The answer is A, so divide both sides.', ALGEBRA));
ok('naming the correct option is a leak', createSessionAI.leaksAnswer('Option A is the correct one.', ALGEBRA));
ok('echoing the correct option text is a leak', createSessionAI.leaksAnswer('Subtract 5 from both sides, then divide both sides by 2.', ALGEBRA));
ok('a numeric answer is a leak', createSessionAI.leaksAnswer('So x = 7.', NUMERIC));
ok('a number within 0.5% is a leak', createSessionAI.leaksAnswer('About 7.02, near enough.', NUMERIC));
ok('an unrelated number is not a leak', !createSessionAI.leaksAnswer('You had two steps and stopped after the first.', NUMERIC));
ok('naming the misconception is not a leak', !createSessionAI.leaksAnswer('You multiplied where you should have divided.', ALGEBRA));

// ----------------------------------------------------------------- the ladder
ok('first miss is funnel', createSessionAI.decideMode({ attempts: 1 }).mode === 'funnel');
ok('second miss is teach', createSessionAI.decideMode({ attempts: 2 }).mode === 'teach');
ok('a correct answer is celebrate', createSessionAI.decideMode({ attempts: 1, correct: true }).mode === 'celebrate');
ok('the server overrides a wrong mode request', createSessionAI.decideMode({ attempts: 2, requested: 'funnel' }).overridden === true);
ok('a wrong answer may not advance', createSessionAI.decideNext({ requested: 'advance', correct: false, attempts: 1 }).action === 'reask');
ok('two misses force teach', createSessionAI.decideNext({ requested: 'reask', correct: false, attempts: 2 }).action === 'teach');
ok('a correct answer may advance', createSessionAI.decideNext({ requested: 'advance', correct: true, attempts: 1 }).action === 'advance');
ok('a finished item advances even if the model asks to stay', createSessionAI.decideNext({ requested: 'more', correct: true, itemsDone: true }).action === 'advance');

// ------------------------------------------------------------ the AI turn
(async () => {
    const modelReply = {
        say: 'You multiplied where you should have divided, so the inequality flipped the wrong way.',
        mood: 'oops',
        mode: 'funnel',
        script: [
            { at: 0, do: 'circle', anchor: '#sx-options [data-key=B]' },
            { at: 300, do: 'underline', anchor: '[data-annotate=why]', text: 'should have divided' }
        ],
        ask: { text: 'Which step flipped it?' },
        next: { action: 'reask' }
    };

    const { ai } = aiWith(scriptedChat([modelReply]));
    const first = await ai.turn({ userId: 3, sessionId: 90, kind: 'reteach', questionId: 501, distractor: 'B', attempts: 1 });
    ok('a valid reply is accepted', first.ok && !first.fallback, JSON.stringify(first).slice(0, 120));
    ok('the model line is kept', /You multiplied/.test(first.say));
    ok('the script survives validation', first.script.length === 2);
    ok('the server decides the mode', first.mode === 'funnel');
    ok('the first call is not cached', first.cached === false);
    ok('one call is counted', first.aiCalls === 1);
    ok('one chat request was made', chatCalls === 1);

    const second = await ai.turn({ userId: 3, sessionId: 90, kind: 'reteach', questionId: 501, distractor: 'B', attempts: 1 });
    ok('the same turn is served from cache', second.cached === true);
    ok('a cached turn costs no call', chatCalls === 1, String(chatCalls));
    ok('the cached payload is identical', second.say === first.say && second.script.length === first.script.length);
    ok('a cached turn costs no budget', second.aiCalls === 1, String(second.aiCalls));

    // A different distractor is a different cache entry.
    const other = await ai.turn({ userId: 3, sessionId: 90, kind: 'reteach', questionId: 501, distractor: 'C', attempts: 1 });
    ok('a different misconception is not served from cache', other.cached === false && chatCalls === 2);

    // ---- 429 storm: bank mode, still playable
    const rate = Object.assign(new Error('rate limited'), { code: 'AI_RATE_LIMITED', status: 429 });
    const storm = aiWith(scriptedChat([rate]));
    const degraded = await storm.ai.turn({ userId: 3, sessionId: 91, kind: 'reteach', questionId: 501, distractor: 'B', attempts: 2 });
    ok('a 429 still answers', degraded.ok === true);
    ok('a 429 degrades to bank mode', degraded.bankMode === true);
    ok('a 429 returns the template script', degraded.fallback === true && degraded.script.length > 0);
    ok('the degraded script is playable', degraded.script.every((s) => prompts.ANCHORS.includes(s.anchor || '#board')));
    ok('the degraded turn is one chat attempt', chatCalls === 1, String(chatCalls));
    ok('the degraded mode is still the server ladder', degraded.mode === 'teach');

    // ---- a fallback is cached: the same question must not stall twice
    const degradedAgain = await storm.ai.turn({ userId: 3, sessionId: 91, kind: 'reteach', questionId: 501, distractor: 'B', attempts: 2 });
    ok('a fallback is served from cache next time', degradedAgain.cached === true);
    ok('a cached fallback costs no transport call', chatCalls === 1, String(chatCalls));
    ok('a cached fallback still looks the same', degradedAgain.say === degraded.say);

    // ---- a budget overrun is reported as a timeout, not an unknown error
    const slow = Object.assign(new Error('OpenRouter request budget exceeded'), { code: 'AI_TIMEOUT', status: 504 });
    const timedOut = aiWith(scriptedChat([slow]));
    const timeoutTurn = await timedOut.ai.turn({ userId: 3, sessionId: 103, kind: 'reteach', questionId: 501, distractor: 'D', attempts: 2 });
    ok('a slow model is a timeout', timeoutTurn.fallback === true && timeoutTurn.reason === 'timeout', timeoutTurn.reason);
    ok('a timeout counts as bank mode', timeoutTurn.bankMode === true);
    ok('a timeout still returns a playable script', timeoutTurn.script.length > 0);
    ok('a timeout reports the call it spent', timeoutTurn.aiCalls === 1, String(timeoutTurn.aiCalls));

    // ---- no key at all
    const noKey = aiWith(scriptedChat([Object.assign(new Error('nope'), { code: 'AI_NOT_CONFIGURED' })]));
    const unconfigured = await noKey.ai.turn({ userId: 3, sessionId: 92, kind: 'reteach', questionId: 501, distractor: 'B' });
    ok('a missing key is bank mode, not an error', unconfigured.ok === true && unconfigured.bankMode === true);

    // ---- garbage twice, then the template
    const garbage = aiWith(scriptedChat(['I think the learner should divide first.', 'Still not JSON, sorry.']));
    const parsedTwice = await garbage.ai.turn({ userId: 3, sessionId: 93, kind: 'reteach', questionId: 501, distractor: 'C' });
    ok('two bad replies fall back', parsedTwice.fallback === true && parsedTwice.reason === 'parse');
    ok('two parse attempts were made', chatCalls === 2, String(chatCalls));

    // ---- a fenced, chatty reply is still parsed
    const fenced = aiWith(scriptedChat(['Here you go:\n```json\n' + JSON.stringify(modelReply) + '\n```']));
    const fencedOut = await fenced.ai.turn({ userId: 3, sessionId: 94, kind: 'reteach', questionId: 501, distractor: 'B' });
    ok('a fenced reply is parsed', fencedOut.ok && !fencedOut.fallback, fencedOut.reason || '');

    // ---- the model leaks the answer: prose is replaced, the script is kept
    const leaky = aiWith(
        scriptedChat([
            {
                say: 'The answer is A, so divide both sides by 2.',
                mood: 'happy',
                mode: 'funnel',
                script: [{ at: 0, do: 'underline', anchor: '[data-annotate=why]' }]
            }
        ])
    );
    const guarded = await leaky.ai.turn({ userId: 3, sessionId: 95, kind: 'reteach', questionId: 501, distractor: 'B' });
    ok('a leaked answer is caught', guarded.sanitized === true);
    ok('the leaked line is replaced', !/answer is A/i.test(guarded.say), guarded.say);
    ok('the safe line still names the misconception', /multiplied|divide/i.test(guarded.say));
    ok('the script survives the leak', guarded.script.length === 1);

    // ---- numeric answers are guarded too
    const numericLeak = aiWith(
        scriptedChat([{ say: 'x = 7, because you halve 14.', mood: 'happy', mode: 'teach', script: [] }])
    );
    const numeric = await numericLeak.ai.turn({ userId: 3, sessionId: 96, kind: 'reteach', questionId: 502, distractor: 'B', attempts: 2 });
    ok('a numeric leak is caught', numeric.sanitized === true, numeric.say);
    ok('the numeric answer is gone', !/\b7\b/.test(numeric.say), numeric.say);

    // ---- the call budget
    const budget = aiWith(scriptedChat([modelReply]));
    let last = null;
    for (let i = 0; i <= createSessionAI.CAPS.perSession; i++) {
        last = await budget.ai.turn({ userId: 3, sessionId: 97, kind: 'explain_again', questionId: 501, distractor: `X${i}`, attempts: 1 });
    }
    ok('the per-session ceiling is enforced', last.fallback === true && last.reason === 'capped', JSON.stringify(last).slice(0, 90));
    ok('the model is not called past the ceiling', chatCalls === createSessionAI.CAPS.perSession, String(chatCalls));

    const asks = aiWith(scriptedChat([modelReply]));
    let askOut = null;
    for (let i = 0; i < createSessionAI.CAPS.askPerSession + 1; i++) {
        askOut = await asks.ai.turn({ userId: 3, sessionId: 102, kind: 'ask', questionId: 501, distractor: '', attempts: 1 });
    }
    ok('free-form questions are capped per session', askOut.fallback === true && askOut.reason === 'ask_capped', JSON.stringify(askOut).slice(0, 80));
    ok('the ceiling is 15 calls', createSessionAI.CAPS.perSession === 15);
    ok('the clean-session budget is 9', createSessionAI.CAPS.cleanSession <= 9);

    // A clean 20-minute session: one reteach per tested item, no repeats.
    const clean = aiWith(scriptedChat([modelReply]));
    let cleanCalls = 0;
    for (let i = 0; i < 5; i++) {
        const out = await clean.ai.turn({ userId: 3, sessionId: 98, kind: 'reteach', questionId: 501, distractor: ['B', 'C', 'D', 'B', 'C'][i], attempts: 2 });
        cleanCalls = out.aiCalls;
    }
    ok('a clean session stays inside the AI budget', cleanCalls <= createSessionAI.CAPS.cleanSession, String(cleanCalls));

    // ---- the summary
    const summaryAI = aiWith(scriptedChat([{ say: 'You fixed the inequality flip. Next time, name the inverse operation first.' }]));
    const summary = await summaryAI.ai.summary({ sessionId: 99, payload: { summary: 'You moved 1 of 2 items forward.', done: 1, total: 2, minutes: 9 } });
    ok('the summary is generated once', summary.ok && !summary.fallback && /inverse operation/.test(summary.line));
    const summaryFail = aiWith(scriptedChat([rate]));
    const fallbackSummary = await summaryFail.ai.summary({ sessionId: 100, payload: { summary: 'You moved 1 of 2 items forward.' } });
    ok('a failed summary falls back to the stored text', fallbackSummary.fallback === true && fallbackSummary.line === 'You moved 1 of 2 items forward.');

    // ---- scope: a question outside the learner's session is refused
    const db = makeDb();
    const scoped = createSessionAI({
        query: async (sql, params) => {
            if (/session_focus_items/i.test(sql)) return [];
            return db.query(sql, params);
        },
        qbank: makeQBank([ALGEBRA]),
        chat: scriptedChat([modelReply])
    });
    const denied = await scoped.turn({ userId: 3, sessionId: 101, kind: 'reteach', questionId: 501, distractor: 'B' });
    ok('a question outside the session is refused', denied.ok === false && denied.error === 404, JSON.stringify(denied));
    ok('a refused turn makes no model call', chatCalls === 0);

    // ---- a review card is allowed to draw: its question belongs to a unit skill,
    // not to the review focus item, which used to 404 every board request.
    const reviewBoard = createSessionAI({
        query: async (sql) => {
            if (/session_focus_items/i.test(sql)) {
                return [
                    { skill_id: 999, question_ids: JSON.stringify([501]), review_pool: JSON.stringify([501]) }
                ];
            }
            return [];
        },
        qbank: makeQBank([ALGEBRA]),
        chat: scriptedChat([PLAIN_REPLY])
    });
    const reviewScene = await reviewBoard.boardScene({
        userId: 3,
        sessionId: 101,
        questionId: 501,
        ask: 'make a simulation please'
    });
    ok(
        'a review card can draw its own question',
        reviewScene && reviewScene.ok !== false && Boolean(reviewScene.scene),
        JSON.stringify(reviewScene).slice(0, 140)
    );
    ok('the drawn scene reaches the board model', Boolean(reviewScene && reviewScene.scene && reviewScene.scene.code));

    // ---- the HTTP layer exposes the same guard rails
    const createRoutes = require('./session-routes');
    const apiResponse = (res, status, message, data) => {
        res.out = { status, message, data };
        return res.out;
    };
    const routesDb = makeDb();
    const routes = createRoutes({
        query: routesDb.query,
        qbank: makeQBank([ALGEBRA, NUMERIC]),
        apiResponse,
        log: { info() {} },
        chat: scriptedChat([modelReply])
    });
    ok('the routes expose the AI loop', typeof routes.ai.turn === 'function');
    ok('the routes keep the engine', typeof routes.engine.answer === 'function');
    ok('the routes expose a non-blocking summary', typeof routes.summary === 'function');

    const noSummary = {};
    await routes.summary({ user: { id: 3 }, params: { sessionId: 4242 }, body: {} }, noSummary);
    ok('a missing session summary is a 404', noSummary.out && noSummary.out.status === 404, JSON.stringify(noSummary.out).slice(0, 80));

    const resStub = {};
    await routes.aiTurn(
        { user: { id: 3 }, params: { sessionId: 110 }, body: { kind: 'reteach', questionId: 501, distractor: 'B', attempts: 1 } },
        resStub
    );
    ok('the ai route answers 200', resStub.out && resStub.out.status === 200, JSON.stringify(resStub.out).slice(0, 100));
    ok('the ai route returns a script the client can play', Array.isArray(resStub.out.data.script) && resStub.out.data.script.length > 0);
    ok('the ai route never returns the answer key', !/\"answer\"/.test(JSON.stringify(resStub.out.data)));

    const notFound = {};
    await routes.aiTurn({ user: { id: 3 }, params: { sessionId: 111 }, body: { questionId: 999999 } }, notFound);
    ok('an unknown question is a 404', notFound.out && notFound.out.status === 404, JSON.stringify(notFound.out).slice(0, 80));

    // ---- a throttled free model must not cost the caller the answer
    {
        const axios = require('axios');
        const realPost = axios.post;
        const savedKey = process.env.HACKCLUBAI_KEY;
        process.env.HACKCLUBAI_KEY = 'hc-test-key';
        const asked = [];
        axios.post = async (url, body) => {
            asked.push(body.model);
            if (asked.length === 1) {
                return { status: 429, data: { error: 'Rate limit exceeded. Retry in 42s.' } };
            }
            return {
                status: 200,
                data: { choices: [{ message: { content: 'eight sevens is fifty-six' }, finish_reason: 'stop' }] }
            };
        };
        try {
            let reported = null;
            const out = await hackclub.hackClubChatCompletion([{ role: 'user', content: 'why is 7x8=56?' }], {
                jsonMust: false,
                onModel: (m) => {
                    reported = m;
                }
            });
            ok('a 429 on the lead model retries instead of failing', out.content === 'eight sevens is fifty-six', JSON.stringify(out).slice(0, 120));
            ok('the retry walks to the next model in the chain', asked[0] === 'anthropic/claude-haiku-5.5' && asked[1] === 'openai/gpt-6-luna', JSON.stringify(asked));
            ok('the caller is told which model answered', reported === 'openai/gpt-6-luna', String(reported));
        } finally {
            axios.post = realPost;
            if (savedKey === undefined) delete process.env.HACKCLUBAI_KEY;
            else process.env.HACKCLUBAI_KEY = savedKey;
        }
    }

    // ---- an exhausted Hack Club balance must not take every AI endpoint down
    // Hack Club answers 402 "Insufficient balance" for both models when the
    // account is empty. The chain then moves to OpenRouter, which rotates API
    // keys: a throttled first key must hand the turn to the second key.
    {
        const axios = require('axios');
        const realPost = axios.post;
        const savedKey = process.env.HACKCLUBAI_KEY;
        const savedOrKeys = process.env.OPENROUTER_API_KEYS;
        const savedOrModel = process.env.OPENROUTER_MODEL;
        process.env.HACKCLUBAI_KEY = 'hc-test-key';
        process.env.OPENROUTER_API_KEYS = 'or-key-1,or-key-2';
        delete process.env.OPENROUTER_MODEL;
        const calls = [];
        axios.post = async (url, body, config) => {
            const key = String(config?.headers?.Authorization || '').replace('Bearer ', '');
            calls.push({ url, model: body.model, max_tokens: body.max_tokens, key });
            if (url === 'https://openrouter.ai/api/v1/chat/completions') {
                if (key === 'or-key-1') {
                    return { status: 429, data: { error: { message: 'Rate limit exceeded' } } };
                }
                return { status: 200, data: { choices: [{ message: { content: 'free model answer' }, finish_reason: 'stop' }] } };
            }
            return { status: 402, data: { error: { message: 'Insufficient balance' } } };
        };
        try {
            let reported = null;
            const out = await hackclub.hackClubChatCompletion([{ role: 'user', content: 'why is 7x8=56?' }], {
                jsonMust: false,
                onModel: (m) => {
                    reported = m;
                }
            });
            const onHackClub = calls.filter((c) => c.url === 'https://ai.hackclub.com/proxy/v1/chat/completions');
            const onOpenRouter = calls.filter((c) => c.url === 'https://openrouter.ai/api/v1/chat/completions');
            ok('an out-of-balance Hack Club falls back to OpenRouter', out.content === 'free model answer', JSON.stringify(out).slice(0, 120));
            ok(
                'both Hack Club models are tried before OpenRouter',
                JSON.stringify(onHackClub.map((c) => c.model)) === JSON.stringify(['anthropic/claude-haiku-5.5', 'openai/gpt-6-luna']),
                JSON.stringify(onHackClub.map((c) => c.model))
            );
            ok(
                'the fallback uses the OpenRouter endpoint with OPENROUTER_MODEL',
                onOpenRouter.length > 0 && onOpenRouter.every((c) => c.model === 'particle-ai/particle-1:free'),
                JSON.stringify(onOpenRouter.map((c) => c.model))
            );
            ok(
                'a rate-limited OpenRouter key rotates to the next key',
                onOpenRouter.length >= 2 && onOpenRouter[0].key === 'or-key-1' && onOpenRouter[1].key === 'or-key-2',
                JSON.stringify(onOpenRouter.map((c) => c.key))
            );
            ok('the caller is told particle-ai/particle-1:free answered', reported === 'particle-ai/particle-1:free', String(reported));
            ok('the free model gets a token budget free models can honour', onOpenRouter[onOpenRouter.length - 1].max_tokens <= 8192, String(onOpenRouter[onOpenRouter.length - 1].max_tokens));
        } finally {
            axios.post = realPost;
            if (savedKey === undefined) delete process.env.HACKCLUBAI_KEY;
            else process.env.HACKCLUBAI_KEY = savedKey;
            if (savedOrKeys === undefined) delete process.env.OPENROUTER_API_KEYS;
            else process.env.OPENROUTER_API_KEYS = savedOrKeys;
            if (savedOrModel === undefined) delete process.env.OPENROUTER_MODEL;
            else process.env.OPENROUTER_MODEL = savedOrModel;
        }
    }

    // ---- OpenRouter alone still answers when Hack Club has no key
    {
        const axios = require('axios');
        const realPost = axios.post;
        const savedKey = process.env.HACKCLUBAI_KEY;
        const savedOrKeys = process.env.OPENROUTER_API_KEYS;
        delete process.env.HACKCLUBAI_KEY;
        process.env.OPENROUTER_API_KEYS = 'or-only';
        const urls = [];
        axios.post = async (url) => {
            urls.push(url);
            return { status: 200, data: { choices: [{ message: { content: 'openrouter only' } }] } };
        };
        try {
            const out = await hackclub.hackClubChatCompletion([{ role: 'user', content: 'hi' }], { jsonMust: false });
            ok('with no Hack Club key the turn answers on OpenRouter', out.content === 'openrouter only', JSON.stringify(out).slice(0, 100));
            ok(
                'the Hack Club endpoint is skipped without its key',
                urls.length === 1 && urls[0] === 'https://openrouter.ai/api/v1/chat/completions',
                JSON.stringify(urls)
            );
        } finally {
            axios.post = realPost;
            if (savedKey !== undefined) process.env.HACKCLUBAI_KEY = savedKey;
            if (savedOrKeys === undefined) delete process.env.OPENROUTER_API_KEYS;
            else process.env.OPENROUTER_API_KEYS = savedOrKeys;
        }
    }

    // ---- every OpenRouter key throttled: one attempt per key, then a clear code
    {
        const axios = require('axios');
        const realPost = axios.post;
        const savedKey = process.env.HACKCLUBAI_KEY;
        const savedOrKeys = process.env.OPENROUTER_API_KEYS;
        process.env.HACKCLUBAI_KEY = 'hc-test-key';
        process.env.OPENROUTER_API_KEYS = 'only-key';
        let orCalls = 0;
        axios.post = async (url) => {
            if (url === 'https://openrouter.ai/api/v1/chat/completions') orCalls += 1;
            return { status: 429, data: { error: { message: 'Rate limit exceeded' } } };
        };
        try {
            let code = null;
            try {
                await hackclub.hackClubChatCompletion([{ role: 'user', content: 'hi' }], { jsonMust: false });
            } catch (e) {
                code = e.code;
            }
            ok('a single throttled OpenRouter key fails with a rate-limit code', code === 'OPENROUTER_RATE_LIMITED', String(code));
            ok('one key is tried once, not in a loop', orCalls === 1, String(orCalls));
        } finally {
            axios.post = realPost;
            if (savedKey === undefined) delete process.env.HACKCLUBAI_KEY;
            else process.env.HACKCLUBAI_KEY = savedKey;
            if (savedOrKeys === undefined) delete process.env.OPENROUTER_API_KEYS;
            else process.env.OPENROUTER_API_KEYS = savedOrKeys;
        }
    }

    // ------------------------------------------------- a unit is more than one card
    // An outline unit seeds its whole question list into `question_ids`. Reading
    // that list as "already served" closed the unit after a single correct answer,
    // so a three-question unit showed 1/1 in the rail after one card.
    //
    // It also used to close on three tier-1 corrects — a unit showed a tick at 2 of
    // 4 dots and moved the learner on. The gate is now four corrects AND level 3 of
    // 4 mastery, and a unit below the gate keeps asking.
    function unitHarness({ level, p, chatStream, itemOverrides = {}, packQuestionIds = null, arena, extraCards = [] } = {}) {
        const db = {
            session: {
                id: 700,
                user_id: 3,
                course_id: 1,
                mode: 'course',
                minutes: 20,
                goal_text: 'Unit 2: Linear Equations & Graphing',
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
                    id: 55,
                    session_id: 700,
                    skill_id: 7,
                    ord: 0,
                    is_review: 0,
                    target_dots: 2,
                    status: 'active',
                    correct_count: 0,
                    attempts: 0,
                    question_ids: JSON.stringify([901, 902, 903, 904]),
                    review_pool: null,
                    frame_md: 'Keep both sides balanced.',
                    unit_index: 2,
                    unit_label: 'Unit 2: Linear Equations & Graphing',
                    current_question_id: 901,
                    started_at: null,
                    completed_at: null,
                    skill_name: 'Linear Equations & Graphing',
                    skill_code: 'course.1.o2.s1',
                    track: 'course',
                    intro_md: ''
                }
            ],
            attempts: [],
            events: [],
            sql: [],
            userXp: 6,
            userGems: 1
        };
        Object.assign(db.items[0], itemOverrides);
        const query = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            const par = params;
            db.sql.push(s);
            if (s.startsWith('select id, user_id, course_id, mode')) return [db.session];
            if (s.includes('from session_focus_items f') && s.includes('join skills s')) return db.items.slice();
            if (s.startsWith('select distinct question_id from practice_attempts')) {
                const bySession = s.includes('session_id = ?');
                const ids = db.attempts
                    .filter(
                        (a) =>
                            Number(a.user_id) === Number(par[0]) &&
                            (!bySession || Number(a.session_id) === Number(par[1]))
                    )
                    .map((a) => Number(a.question_id));
                return [...new Set(ids)].map((question_id) => ({ question_id }));
            }
            if (s.includes("kind = 'hint'")) return [{ c: 0 }];
            if (s.includes('from practice_attempts') && s.includes('count(*)')) {
                const c = db.attempts.filter(
                    (a) =>
                        Number(a.user_id) === Number(par[0]) &&
                        Number(a.session_id) === Number(par[1]) &&
                        Number(a.question_id) === Number(par[2])
                ).length;
                return [{ c }];
            }
            if (s.startsWith('insert into practice_attempts')) {
                db.attempts.push({ user_id: par[0], question_id: par[1], session_id: par[3], correct: par[4] });
                return { affectedRows: 1 };
            }
            // One mastery row, shaped for both readers: applyMastery wants p/level,
            // state() wants skill_id/level.
            if (s.includes('from skill_mastery')) return [{ skill_id: 7, p, level, ease: 2.5, seen: 3, correct: 3, last_seen: null }];
            if (s.startsWith('insert into skill_mastery')) return { affectedRows: 1 };
            if (s.includes('from review_queue')) return [];
            if (s.startsWith('insert into review_queue')) return { affectedRows: 1 };
            // Serving a card records both the list and the pointer on screen.
            if (s.startsWith('update session_focus_items set question_ids = ?, current_question_id = ?')) {
                const item = db.items.find((i) => Number(i.id) === Number(par[2]));
                if (item) {
                    item.question_ids = par[0];
                    item.current_question_id = par[1];
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith('update session_focus_items set status = ?, question_ids = ?, current_question_id = ?')) {

                const item = db.items.find((i) => Number(i.id) === Number(par[3]));

                if (item) {

                    item.status = par[0];

                    item.question_ids = par[1];

                    item.current_question_id = par[2];

                }

                return { affectedRows: 1 };

            }

            if (s.startsWith('update session_focus_items set status = ?, current_question_id = null')) {

                const item = db.items.find((i) => Number(i.id) === Number(par[1]));

                if (item) {

                    item.status = par[0];

                    item.current_question_id = null;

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
            if (s.startsWith('insert ignore into user_xp_events')) return { affectedRows: 1 };
            if (s.startsWith('update users')) {
                db.userXp = Number(db.userXp || 0) + Number(par[0] || 0);
                db.userGems = Number(db.userGems || 0) + Number(par[1] || 0);
                return { affectedRows: 1 };
            }
            if (s.includes('coalesce(max(seq)')) return [{ s: db.events.length + 1 }];
            if (s.startsWith('insert into session_events')) {
                db.events.push(par);
                return { affectedRows: 1 };
            }
            if (s.startsWith('update sessions')) {
                if (s.includes('item_index = item_index + 1')) db.session.item_index += 1;
                return { affectedRows: 1 };
            }
            if (s.startsWith('select id, skill_id, learner_level')) {
                return packQuestionIds
                    ? [
                          {
                              id: 1,
                              skill_id: par[0],
                              learner_level: par[1],
                              lesson_md: 'Lesson text',
                              question_ids: JSON.stringify(packQuestionIds)
                          }
                      ]
                    : [];
            }
            if (s.startsWith('select xp, gems from users')) return [{ xp: db.userXp, gems: db.userGems }];
            return [];
        };
        const cardFor = (id) => ({
            id,
            skill_id: 7,
            tier: 1,
            qtype: 'mcq',
            stem: `Solve 2x = ${id}`,
            options: JSON.stringify([{ k: 'A', t: 'x = 3' }, { k: 'B', t: 'x = 4' }]),
            answer: 'A',
            hints: JSON.stringify(['Divide both sides']),
            solution_steps: JSON.stringify(['2x = 6', 'x = 3']),
            visual: null
        });
        const rows = new Map(

            [901, 902, 903, 904, 905, 906, ...(packQuestionIds || [])].map((id) => [id, cardFor(id)])

        );

        for (const row of extraCards || []) rows.set(Number(row.id), row);
        const qbank = {
            getRaw: async (id) => rows.get(Number(id)) || null,
            toCard: (row) => ({ id: row.id, skillId: row.skill_id, tier: row.tier, stem: row.stem }),
            whyFor: () => '',
            solutionFor: (row) => ({ steps: [], answer: row.answer }),
            listSkills: async () => [],
            pick: async () => null,
            pickUnserved: async ({ skillId, exclude }) => {
                const skip = new Set((exclude || []).map(Number));
                return [...rows.values()].find((r) => r.skill_id === skillId && !skip.has(Number(r.id))) || null;
            }
        };
        return { db, engine: sessionEngine({ query, qbank, log: { info() {} }, chatStream, arena }) };
    }

    {
        // Ask Vee while reading the lesson: the prefetched practice card is not on
        // screen yet, so the ask must not describe it or its choices.
        const calls = [];
        const { engine } = unitHarness({
            level: 3,
            p: 0.8,
            chatStream: async (messages) => {
                calls.push(messages);
                return 'Subtracting the same number from both sides keeps the equation balanced.';
            }
        });
        const briefOf = (messages) => (messages || []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
        const lessonAsk = await engine.teach(3, 700, { question: 'Why subtract 2 from both sides?', scope: 'lesson' });
        const lessonBrief = briefOf(calls[0]);
        ok(
            'a lesson ask does not hand Vee a card the learner has not opened',
            lessonAsk.ok &&
                !/looking at this question right now/.test(lessonBrief) &&
                /asking while reading the lesson/.test(lessonBrief) &&
                !/Apply that method to the learner's card/.test(lessonBrief) &&
                /never mention a card, choices or options/.test(lessonBrief),
            lessonBrief.slice(0, 300)
        );
        await engine.teach(3, 700, { question: 'Why subtract 2 from both sides?', scope: 'card' });
        const cardBrief = briefOf(calls[1]);
        ok(
            'a card ask still sees the card on screen',
            /looking at this question right now/.test(cardBrief) &&
                /Apply that method to the learner's card/.test(cardBrief),
            cardBrief.slice(0, 300)
        );
    }

    {
        const { engine } = unitHarness({ level: 3, p: 0.8 });
        await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A' });
        const miss = { itemId: 55, questionId: 902, answer: 'B' };
        const firstMiss = await engine.answer(3, 700, miss);
        ok('the first miss on a later card earns a retry without its solution',
            firstMiss.next === 'retry' && firstMiss.cardAttempts === 1 && !firstMiss.solution);
        const resumed = await engine.state(3, 700, { ensure: true });
        ok('resuming a session keeps the card that is waiting for a retry', resumed.question?.id === 902);
        const secondMiss = await engine.answer(3, 700, miss);
        ok('the second miss releases the method and offers another card',
            secondMiss.next === 'variant' && secondMiss.cardAttempts === 2 && secondMiss.solution?.answer === 'A');
    }

    {
        // The graded answer must reach the injected Arena, and its payload must
        // come back to the client; an Arena failure must not break grading.
        const calls = [];
        const arena = {
            questionContext: async (ctx) => {
                calls.push(['context', ctx]);
                return { questionLevel: 6, track: ctx.track };
            },
            recordAnswer: async (userId, payload) => {
                calls.push(['answer', userId, payload]);
                return {
                    coinsEarned: 14,
                    totalCoins: 114,
                    lifetimeCoins: 114,
                    luckStreak: 1,
                    luckMultiplier: 1,
                    ranked: true,
                    practiceOnly: false,
                    reason: null,
                    questionLevel: 6,
                    rankedFloor: 1,
                    levelFit: 'at',
                    outgrown: false,
                    nextMove: null,
                    odds: null
                };
            }
        };
        const { engine } = unitHarness({ level: 3, p: 0.8, arena });
        const res = await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A', ms: 4200, hints: 0 });
        const record = calls.find((c) => c[0] === 'answer');
        ok(
            'answer records the graded result with the arena',
            !!record &&
                record[1] === 3 &&
                record[2].questionId === 901 &&
                record[2].correct === true &&
                record[2].level === 6 &&
                record[2].ms === 4200,
            JSON.stringify(record)
        );
        ok(
            'answer returns the arena payload to the client',
            !!res.arena && res.arena.coinsEarned === 14 && res.arena.totalCoins === 114 && res.arena.questionLevel === 6,
            JSON.stringify(res.arena)
        );

        const failing = unitHarness({
            level: 3,
            p: 0.8,
            arena: {
                questionContext: async () => ({ questionLevel: null }),
                recordAnswer: async () => {
                    throw new Error('arena offline');
                }
            }
        });
        const res2 = await failing.engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A' });
        ok(
            'an arena failure does not block grading',
            res2.ok === true && res2.verdict === 'correct' && !!res2.arena && res2.arena.coinsEarned === 0,
            JSON.stringify(res2.arena)
        );
    }

    {
        // Level 3: the unit can reach its gate, so it closes on the fourth correct.
        const { db, engine } = unitHarness({ level: 3, p: 0.8 });
        const first = await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A', ms: 4000, hints: 0 });
        ok('one correct answer does not close a four-correct unit', first.item && first.item.done === false, JSON.stringify(first.item));
        ok(
            'the unit asks its next card',
            first.next === 'more' && first.question && Number(first.question.id) === 902,
            `${first.next} ${first.question && first.question.id}`
        );
        ok('the session stays on that unit', db.session.item_index === 0, String(db.session.item_index));
        ok('the card on screen is remembered for the next ask', Number(db.items[0].current_question_id) === 902, String(db.items[0].current_question_id));

        // Resuming mid-unit must land on an unanswered card, not the one just done.
        const resumed = await engine.state(3, 700, { ensure: true });
        ok(
            'a resumed unit serves the card not yet answered',
            resumed && resumed.question && Number(resumed.question.id) === 902,
            JSON.stringify(resumed && resumed.question && resumed.question.id)
        );
        ok('the session reports the card the learner is on', resumed && Number(resumed.item.currentQuestionId) === 902, JSON.stringify(resumed && resumed.item));

        const second = await engine.answer(3, 700, { itemId: 55, questionId: 902, answer: 'A', ms: 3000, hints: 0 });
        ok(
            'the second card is served before the unit closes',
            second.item && second.item.done === false && second.question && Number(second.question.id) === 903,
            JSON.stringify(second.item)
        );

        const third = await engine.answer(3, 700, { itemId: 55, questionId: 903, answer: 'A', ms: 3000, hints: 0 });
        ok(
            'three corrects are no longer enough to close a unit',
            third.item && third.item.done === false && third.next === 'more',
            JSON.stringify(third.item)
        );
        ok('the unit asks for its fourth correct', third.question && Number(third.question.id) === 904, JSON.stringify(third.question));

        const fourth = await engine.answer(3, 700, { itemId: 55, questionId: 904, answer: 'A', ms: 3000, hints: 0 });
        ok(
            'the fourth correct at level 3 closes the unit',
            fourth.item && fourth.item.done === true && fourth.next === 'advance',
            JSON.stringify(fourth.item)
        );
        ok('the gate asks for four corrects', fourth.item && fourth.item.needed === 4, JSON.stringify(fourth.item));
        ok('only then does the plan advance', db.session.item_index === 1, String(db.session.item_index));
    }

    {
        // Level 2: four corrects are in, but the unit is not solid. It must not close.
        const { db, engine } = unitHarness({ level: 2, p: 0.3, packQuestionIds: [905, 906] });
        let last = null;
        for (const id of [901, 902, 903, 904]) {
            last = await engine.answer(3, 700, { itemId: 55, questionId: id, answer: 'A', ms: 3000, hints: 0 });
        }
        ok(
            'a unit below the mastery gate stays open after four corrects',
            last && last.item && last.item.done === false,
            JSON.stringify(last && last.item)
        );
        ok('it keeps asking instead of moving on', last && last.next === 'more' && last.question && Number(last.question.id) === 905, JSON.stringify(last && last.question));
        ok('the plan does not advance below the gate', db.session.item_index === 0, String(db.session.item_index));

        const weakState = await engine.state(3, 700, { ensure: false });
        ok(
            'the rail can say "not solid yet"',
            weakState && weakState.focus && weakState.focus[0].solid === false && weakState.focus[0].gate === 3,
            JSON.stringify(weakState && weakState.focus && weakState.focus[0])
        );
    }

    {
        // The realistic 409 path: every seeded card has been attempted, the
        // last second miss has no variant, so the next refresh falls through to
        // the unit pack. That pack card must join `question_ids` or grading it
        // fails with 409 "That question is not the one being asked".
        const { db, engine } = unitHarness({
            level: 0,
            p: 0.3,
            itemOverrides: { question_ids: JSON.stringify([901, 902]), current_question_id: 901 },
            packQuestionIds: [950, 951, 952, 953]
        });
        const seeded = await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A', ms: 1200, hints: 0 });
        ok(
            'a seeded card advances to the next seeded card',
            seeded && seeded.question && Number(seeded.question.id) === 902,
            JSON.stringify(seeded && seeded.question && seeded.question.id)
        );
        const miss = { itemId: 55, questionId: 902, answer: 'B', ms: 1200, hints: 0 };
        await engine.answer(3, 700, miss);
        const secondMiss = await engine.answer(3, 700, miss);
        ok(
            "a second miss with no variant leaves no card after the seeded list",
            secondMiss && secondMiss.next === 'variant' && !secondMiss.question,
            JSON.stringify(secondMiss)
        );
        const reopened = await engine.state(3, 700, { ensure: true });
        ok(
            'the open unit then serves a card from its own pack',
            reopened && reopened.question && Number(reopened.question.id) === 950,
            JSON.stringify(reopened && reopened.question && reopened.question.id)
        );
        const saved = JSON.parse(db.items[0].question_ids || '[]').map(Number);
        ok(
            'the pack card joins the served list without dropping seeded cards',
            saved.includes(950) && saved.includes(901) && saved.includes(902),
            String(db.items[0].question_ids)
        );
        const graded = await engine.answer(3, 700, { itemId: 55, questionId: 950, answer: 'A', ms: 1200, hints: 0 });
        ok(
            'the pack card grades instead of failing with a stale-question 409',
            graded && !graded.error && graded.correct === true && graded.next === 'more',
            JSON.stringify(graded)
        );
    }

    {
        // Sessions already open before the fix have the card on screen but its
        // id missing from question_ids. That on-screen card must still grade,
        // persist its id, and a different unserved card must still be rejected.
        const legacy = unitHarness({
            level: 0,
            p: 0.3,
            itemOverrides: { question_ids: '[]', current_question_id: 950 },
            packQuestionIds: [950, 951, 952, 953]
        });
        const graded = await legacy.engine.answer(3, 700, { itemId: 55, questionId: 950, answer: 'A', ms: 1200, hints: 0 });
        ok(
            'a card already on screen can be graded even if its id is missing from the list',
            graded && !graded.error && graded.correct === true,
            JSON.stringify(graded)
        );
        ok(
            'grading that card saves its id in the served list',
            JSON.parse(legacy.db.items[0].question_ids || '[]').map(Number).includes(950),
            String(legacy.db.items[0].question_ids)
        );
        const stale = unitHarness({
            level: 0,
            p: 0.3,
            itemOverrides: { question_ids: '[]', current_question_id: 950 },
            packQuestionIds: [950, 951, 952, 953]
        });
        const rejected = await stale.engine.answer(3, 700, { itemId: 55, questionId: 951, answer: 'A', ms: 1200, hints: 0 });
        ok(
            'a different card that is neither listed nor on screen still gets 409',
            rejected && rejected.error === 409 && /not the one being asked/.test(rejected.message),
            JSON.stringify(rejected)
        );
    }

    {
        // Old cards written before the objective filter could still sit on an
        // active item. Answering one must not grade or award it; the engine
        // swaps in a fitting replacement and leaves progress untouched.
        const countingCard = {
            id: 910,
            skill_id: 7,
            tier: 1,
            qtype: 'mcq',
            stem: 'How many apples are there? Count them.',
            options: JSON.stringify([{ k: 'A', t: '5' }, { k: 'B', t: '6' }]),
            answer: 'A',
            hints: JSON.stringify([]),
            solution_steps: JSON.stringify([]),
            visual: null
        };
        const { db, engine } = unitHarness({
            level: 1,
            p: 0.3,
            itemOverrides: {
                skill_id: 7,
                skill_name: 'Counting to 10',
                grade_band: 1,
                question_ids: JSON.stringify([901, 910]),
                current_question_id: 901,
                status: 'active'
            },
            extraCards: [countingCard]
        });
        const res = await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A', ms: 1200, hints: 0 });
        ok(
            'a misaligned card is rejected before grading and a fitting replacement is served',
            res && res.ok === true && res.replaced === true && res.stale === true && res.question && Number(res.question.id) === 910 && res.generating === false && res.verdict === null,
            JSON.stringify(res && { ok: res.ok, replaced: res.replaced, q: res.question && res.question.id, generating: res.generating, error: res.error })
        );
        ok(
            'rejecting a misaligned card writes no attempt, mastery, event or award',
            db.attempts.length === 0 &&
                db.events.length === 0 &&
                !db.sql.some((q) => q.startsWith('insert into practice_attempts') || q.startsWith('insert ignore into user_xp_events') || q.startsWith('insert into skill_mastery') || q.startsWith('update users')),
            JSON.stringify({ attempts: db.attempts.length, events: db.events.length })
        );
        ok(
            'the replacement card becomes the item current question',
            Number(db.items[0].current_question_id) === 910 && JSON.parse(db.items[0].question_ids).map(Number).includes(910),
            JSON.stringify({ current: db.items[0].current_question_id, ids: db.items[0].question_ids })
        );
        const graded = await engine.answer(3, 700, { itemId: 55, questionId: 910, answer: 'A', ms: 1200, hints: 0 });
        ok(
            'the replacement card then grades normally',
            graded && graded.ok === true && graded.correct === true && db.attempts.length === 1,
            JSON.stringify(graded && { ok: graded.ok, correct: graded.correct, replaced: graded.replaced, error: graded.error })
        );
    }

    {
        // The response totals must be read after both award updates finish.
        const { db, engine } = unitHarness({ level: 3, p: 0.8 });
        const res = await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A', ms: 4000 });
        const rewardXp = Number(res.reward && res.reward.xp) || 0;
        ok(
            'answer totals include the XP awarded by this answer',
            res.ok === true && rewardXp > 0 && res.totals && Number(res.totals.xp) === 6 + rewardXp,
            JSON.stringify({ reward: res.reward, totals: res.totals })
        );
        const updateAt = db.sql.reduce((last, q, i) => (q.startsWith('update users') ? i : last), -1);
        const totalsAt = db.sql.reduce((last, q, i) => (q.startsWith('select xp, gems from users') ? i : last), -1);
        ok(
            'reward totals are read after the award updates',
            updateAt >= 0 && totalsAt > updateAt,
            JSON.stringify({ updateAt, totalsAt })
        );
    }

    // ------------------------------------------------ one unit, one pack, one call
    // The intro streams the lesson while the first card is prefetched. Both must
    // share one lesson call, and a written lesson must be reused, not rewritten.
    {
        const calls = [];
        const store = new Map();
        const packQuery = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            const k = `${params[0]}|${params[1]}`;
            if (s.startsWith('select id, skill_id, learner_level')) return store.has(k) ? [store.get(k)] : [];
            if (s.startsWith('insert ignore into unit_packs')) {
                if (!store.has(k)) store.set(k, { id: 1, skill_id: params[0], learner_level: params[1], lesson_md: params[2], question_ids: params[3] });
                return { affectedRows: 1 };
            }
            if (s.startsWith('update unit_packs')) {
                const row = store.get(k) || { id: 1, skill_id: params[1], learner_level: params[2] };
                if (s.includes('lesson_md')) row.lesson_md = params[0];
                if (s.includes('question_ids')) row.question_ids = params[0];
                store.set(k, row);
                return { affectedRows: 1 };
            }
            return [];
        };
        const lessonBody =
            '## What this is\n\nA derivative is the instantaneous rate of change of a function.\n\n' +
            '## The method\n\n1. Identify the exponent.\n2. Multiply by it.\n3. Drop it by one.\n\n' +
            '## Worked examples\n\nExample 1 — the simplest case\n\n1. d/dx x^2 = 2x.\n\n## Try it yourself\n\n1. d/dx x^5?\n\nAnswers: 5x^4.';
        const pack = require('./unit-pack')({
            query: packQuery,
            log: { info() {}, warn() {} },
            chatStream: async (messages, opts) => {
                calls.push(opts);
                await new Promise((resolve) => setTimeout(resolve, 10));
                return lessonBody;
            },
            clean: sessionEngine.cleanLesson
        });
        const [a, b] = await Promise.all([
            pack.lesson({ skillId: 9, learnerLevel: 0, title: 'The Derivative' }),
            pack.lesson({ skillId: 9, learnerLevel: 0, title: 'The Derivative' })
        ]);
        ok('two readers of one unit share a single lesson call', calls.length === 1, String(calls.length));
        ok('both readers get the lesson', !!a.text && a.text === b.text && /## The method/.test(a.text), a.text.slice(0, 80));
        ok(
            'the lesson call has room and no reasoning burn',
            calls[0] && calls[0].max_tokens === 12000 && JSON.stringify(calls[0].reasoning) === JSON.stringify({ effort: 'none' }),
            JSON.stringify(calls[0])
        );
        const again = await pack.lesson({ skillId: 9, learnerLevel: 0, title: 'The Derivative' });
        ok('a written lesson is read from the cache, not rewritten', again.cached === true && calls.length === 1, String(calls.length));
        const fresh = await pack.lesson({ skillId: 9, learnerLevel: 0, title: 'The Derivative', fresh: true });
        ok('explain it again asks for a different lesson', fresh.cached === false && calls.length === 2, String(calls.length));
    }

    ok(
        'a unit review is not gated on its own mastery',
        /const gateApplies = courseItem && !Number\(item\.is_review\)/.test(engineSrc)
    );

    // ---------------------------------------- hints, reviews and the board sim
    // The hint button used to answer "Look again at what the question is really
    // asking you to find", which names nothing the learner can do. The ladder is
    // the authored hints followed by concrete steps of the authored method.
    const ladder = sessionEngine.hintLadder({
        hints: JSON.stringify(['Divide both sides by 2', 'Check the sign when you divide by a negative']),
        solution_steps: JSON.stringify(['2x > 12', 'x > 6'])
    });
    ok('a hint names a concrete move, not "look again"', /divide both sides/i.test(ladder[0] || ''), JSON.stringify(ladder));
    ok('the ladder adds a method step when the authored hints run out', ladder.some((h) => /2x > 12/.test(h)), JSON.stringify(ladder));
    ok('a hint never states the answer', !ladder.some((h) => /x > 6/.test(h)), JSON.stringify(ladder));
    ok('the ladder stops at three rungs', ladder.length <= 3, String(ladder.length));

    const bare = sessionEngine.hintLadder({
        hints: '[]',
        solution_steps: JSON.stringify(['Subtract 5 from both sides', 'Divide by 3', 'x = 4'])
    });
    ok('a card with no authored hints still gets a real first step', /subtract 5/i.test(bare[0] || ''), JSON.stringify(bare));
    ok('a bare ladder still withholds the final answer', !bare.some((h) => /x = 4/.test(h)), JSON.stringify(bare));

    // The board is a playground, not the answer sheet.
    const scenePrompt = require('./board-scene').SYSTEM_PROMPT;
    ok('the board is told not to hand over the answer', /never draw, animate, fill in or label the final answer/i.test(scenePrompt));
    ok('the board no longer calls its code "the answer"', !/JavaScript is the answer/i.test(scenePrompt));

    // A review with fewer cards than it needs used to re-ask the same ones. It now
    // widens its pool from the shared bank and, when that is empty, from the model.
    const engineSource = fs.readFileSync(path.join(__dirname, 'session-engine.js'), 'utf8');
    ok('a spent review pool is widened, not repeated', /topUpReviewPool\(item, items, userId, \{ write: true \}\)/.test(engineSource));
    ok('a review takes more cards from the shared bank', /FROM qbank_items[\s\S]{0,200}skill_id IN/.test(engineSource));
    ok('a review asks the model for fresh MCQs when the bank has none', /generateQuestionsForSkill\(ctx\.skillId/.test(engineSource));
    ok('the last worked example matches the hardest card', /LAST example must be the same kind of question/.test(unitPackSrc));

    const impactSource = fs.readFileSync(path.join(__dirname, 'creator-impact.js'), 'utf8');
    ok('generated questions carry a hint ladder', /"hints":\[/.test(impactSource));
    ok('generated questions carry worked steps', /"steps":\[/.test(impactSource));
    ok('generated questions match the unit example difficulty', /Match the difficulty of the unit/.test(impactSource));
    ok('fresh MCQs can be written for one skill on demand', /async function generateQuestionsForSkill\(/.test(impactSource));

    // ----------------------------------- resuming a finished (or expired) session
    // `?session=<id>` on a completed session used to fall through to /start, which
    // built a brand new plan from the learner's default track: the "resume" opened
    // an unrelated science unit with none of the previous cards. The clock made it
    // worse — elapsed time was wall-clock time since `started_at`, so a session
    // picked up later was already over and the page ended it before painting a card.
    function resumeHarness({ status = 'completed', elapsed = 900, minutes = 15 } = {}) {
        const db = {
            session: {
                id: 701,
                user_id: 3,
                course_id: 2,
                mode: 'course',
                minutes,
                goal_text: 'Unit 3: Photosynthesis',
                status,
                item_index: 0,
                xp_awarded: 12,
                gems_awarded: 1,
                started_at: '2026-11-20T10:00:00Z',
                ended_at: status === 'completed' ? '2026-11-20T10:15:00Z' : null,
                last_active_at: '2026-11-20T10:15:00Z',
                turn_buffer: null,
                sprint: 0,
                rating: 5,
                elapsed_s: elapsed
            },
            items: [
                {
                    id: 66,
                    session_id: 701,
                    skill_id: 8,
                    ord: 0,
                    is_review: 0,
                    target_dots: 4,
                    status: 'active',
                    correct_count: 2,
                    attempts: 3,
                    question_ids: JSON.stringify([911, 912]),
                    review_pool: null,
                    frame_md: 'Light reactions and the Calvin cycle.',
                    unit_index: 3,
                    unit_label: 'Unit 3: Photosynthesis',
                    current_question_id: 912,
                    started_at: null,
                    completed_at: null,
                    skill_name: 'Photosynthesis',
                    skill_code: 'course.2.o3.s1',
                    track: 'course',
                    intro_md: ''
                }
            ],
            sql: [],
            summariesRead: 0,
            summariesDeleted: 0
        };
        const query = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            db.sql.push(s);
            if (s.startsWith('select id, user_id, course_id, mode')) return [db.session];
            if (s.startsWith('select elapsed_s from sessions')) return [{ elapsed_s: db.session.elapsed_s }];
            if (s.startsWith('update sessions')) {
                if (/set status = 'active'/.test(s)) {
                    db.session.status = 'active';
                    db.session.ended_at = null;
                }
                if (s.includes('minutes = ?')) db.session.minutes = Number(params[0]);
                return { affectedRows: 1 };
            }
            if (s.startsWith('delete from session_summaries')) {
                db.summariesDeleted += 1;
                return { affectedRows: 1 };
            }
            if (s.startsWith('select summary, next_step from session_summaries')) {
                db.summariesRead += 1;
                return [{ summary: 'Old ending', next_step: 'Next up: something else' }];
            }
            if (s.includes('from session_focus_items f') && s.includes('join skills s')) return db.items.slice();
            if (s.startsWith('select distinct question_id from practice_attempts')) return [];
            if (s.includes('from skill_mastery')) return [{ skill_id: 8, level: 3 }];
            if (s.includes('coalesce(max(seq)')) return [{ s: 1 }];
            if (s.startsWith('insert into session_events')) return { affectedRows: 1 };
            if (s.startsWith('update session_focus_items')) return { affectedRows: 1 };
            return [];
        };
        const card = {
            id: 912,
            skill_id: 8,
            tier: 2,
            qtype: 'mcq',
            stem: 'Which product of the light reactions does the Calvin cycle use?',
            options: JSON.stringify([{ k: 'A', t: 'ATP' }, { k: 'B', t: 'Oxygen' }]),
            answer: 'A',
            hints: '[]',
            solution_steps: '[]',
            visual: null
        };
        const qbank = {
            getRaw: async (id) => (Number(id) === 912 ? card : null),
            toCard: (row) => ({ id: row.id, skillId: row.skill_id, tier: row.tier, stem: row.stem }),
            listSkills: async () => [],
            pick: async () => null,
            pickUnserved: async () => null
        };
        return { db, engine: sessionEngine({ query, qbank, log: { info() {} } }) };
    }

    {
        const { db, engine } = resumeHarness({ status: 'completed', elapsed: 900, minutes: 15 });
        const out = await engine.resume(3, 701, { minutes: 10 });
        ok(
            'resuming a finished session reopens it instead of starting a new plan',
            out && out.resumed === true && out.session.status === 'active' && Number(out.session.id) === 701,
            JSON.stringify(out && out.session)
        );
        ok(
            'the reopened session keeps its own unit and the card it stopped on',
            out.item && out.item.name === 'Photosynthesis' && out.question && Number(out.question.id) === 912,
            JSON.stringify(out.item)
        );
        ok(
            'the correct/wrong history survives the resume',
            out.item && Number(out.item.correctCount) === 2 && Number(out.item.attempts) === 3 && out.focus[0].status === 'active',
            JSON.stringify(out.item)
        );
        ok('a fresh stretch is put on the clock', Number(out.session.remainingMs) > 9 * 60000, String(out.session.remainingMs));
        ok(
            'the previous ending is cleared so the summary does not come straight back',
            db.summariesDeleted === 1 && db.summariesRead === 0,
            `${db.summariesDeleted}/${db.summariesRead}`
        );
    }

    {
        const { db, engine } = resumeHarness({ status: 'active', elapsed: 900, minutes: 15 });
        const out = await engine.resume(3, 701, { minutes: 10 });
        ok(
            'an open session whose clock is spent gets time instead of ending on load',
            out.session.status === 'active' && Number(out.session.remainingMs) > 9 * 60000,
            String(out.session.remainingMs)
        );
        ok('a session that never ended keeps no stale ending of its own', db.summariesDeleted === 0, String(db.summariesDeleted));
    }

    {
        const { db, engine } = resumeHarness({ status: 'active', elapsed: 600, minutes: 20 });
        await engine.state(3, 701);
        const clock = db.sql.find((s) => s.startsWith('update sessions') && s.includes('elapsed_s'));
        ok(
            'the clock charges worked time since the last touch, not time since the start',
            !!clock && clock.includes('last_active_at') && !/now\(\) - started_at/.test(clock),
            clock
        );
    }

    {
        const sessionAppSrc = fs.readFileSync(path.join(FRONTEND, 'session', 'session-app.js'), 'utf8');
        ok(
            '?session= resumes that session instead of starting a new plan',
            /\/resume`[\s\S]{0,160}minutes: requestedMinutes/.test(sessionAppSrc)
        );
        ok('"Keep going" reopens the same session with more time', /session\.html\?session=\$\{state\.id\}&minutes=/.test(sessionAppSrc));
        ok('the end screen offers to continue the same session', /sx-summary-continue/.test(sessionAppSrc));
        ok(
            'sessions store their own elapsed seconds',
            /elapsed_s INT DEFAULT 0/.test(fs.readFileSync(path.join(__dirname, 'session-schema.js'), 'utf8'))
        );
    }

    // -------------------------------------------- unit review checkpoint (v2)
    // A review is at most six distinct cards, taken once, 4 of 6 to pass. A
    // wrong answer shows the method and moves to the next unserved card (no
    // retry, no re-ask, no loop); a failed review comes back tomorrow without
    // resetting the unit or inserting a second review row.
    function reviewHarness({
        reviewPool = [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008],
        reviewSkillCode = 'course.1.o2.review',
        reviewSkillId = 99,
        targetDots = 6,
        passMark = 4,
        unitStatus = 'done',
        extraQbank = {},
        generate = true,
        generateDelayMs = 0
    } = {}) {
        const skillNames = { 7: 'Linear Equations & Graphing', 8: 'Slope & Intercept', 99: 'Unit 2 review' };
        const card = (id, skillId) => ({
            id,
            skill_id: skillId,
            tier: 1,
            qtype: 'mcq',
            stem: `Solve 2x = ${id}`,
            options: JSON.stringify([{ k: 'A', t: 'x = 3' }, { k: 'B', t: 'x = 4' }]),
            answer: 'A',
            hints: JSON.stringify(['Divide both sides']),
            solution_steps: JSON.stringify(['2x = 6', 'x = 3']),
            visual: null
        });
        const rowList = [
            card(901, 7),
            card(902, 7),
            card(903, 7),
            card(904, 7),
            ...reviewPool.map((id, i) => card(id, reviewSkillCode.startsWith('course.') ? (i % 2 ? 8 : 7) : reviewSkillId))
        ];
        const rows = new Map(rowList.map((r) => [Number(r.id), r]));
        for (const [id, r] of Object.entries(extraQbank)) rows.set(Number(id), r);
        const db = {
            session: {
                id: 700,
                user_id: 3,
                course_id: 1,
                mode: 'course',
                minutes: 20,
                goal_text: 'Unit 2: Linear Equations & Graphing',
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
                    id: 55,
                    session_id: 700,
                    skill_id: 7,
                    ord: 0,
                    is_review: 0,
                    target_dots: 2,
                    pass_mark: null,
                    status: unitStatus,
                    correct_count: 0,
                    attempts: 0,
                    question_ids: JSON.stringify([901, 902, 903, 904]),
                    review_pool: null,
                    review_used_ids: null,
                    frame_md: 'Keep both sides balanced.',
                    unit_index: 2,
                    unit_label: 'Unit 2: Linear Equations & Graphing',
                    current_question_id: 901,
                    started_at: null,
                    completed_at: null,
                    skill_name: 'Linear Equations & Graphing',
                    skill_code: 'course.1.o2.s1',
                    track: 'course',
                    intro_md: '',
                    grade_band: null
                },
                {
                    id: 57,
                    session_id: 700,
                    skill_id: 8,
                    ord: 1,
                    is_review: 0,
                    target_dots: 2,
                    pass_mark: null,
                    status: unitStatus,
                    correct_count: 0,
                    attempts: 0,
                    question_ids: JSON.stringify([]),
                    review_pool: null,
                    review_used_ids: null,
                    frame_md: 'Slope is rise over run.',
                    unit_index: 2,
                    unit_label: 'Unit 2: Linear Equations & Graphing',
                    current_question_id: null,
                    started_at: null,
                    completed_at: null,
                    skill_name: 'Slope & Intercept',
                    skill_code: 'course.1.o2.s2',
                    track: 'course',
                    intro_md: '',
                    grade_band: null
                },
                {
                    id: 56,
                    session_id: 700,
                    skill_id: reviewSkillId,
                    ord: 2,
                    is_review: 1,
                    target_dots: targetDots,
                    pass_mark: passMark,
                    status: 'pending',
                    correct_count: 0,
                    attempts: 0,
                    question_ids: '[]',
                    review_pool: JSON.stringify(reviewPool),
                    review_used_ids: null,
                    frame_md: null,
                    unit_index: 2,
                    unit_label: 'Unit 2: Linear Equations & Graphing',
                    current_question_id: null,
                    started_at: null,
                    completed_at: null,
                    skill_name: 'Unit 2 review',
                    skill_code: reviewSkillCode,
                    track: 'course',
                    intro_md: '',
                    grade_band: null
                }
            ],
            attempts: unitStatus === 'done' ? [901, 902, 903, 904].map((qid, i) => ({ id: i + 1, user_id: 3, session_id: 700, question_id: qid, skill_id: 7, correct: 1 })) : [],
            events: [],
            reviewQueue: [],
            missedSchedules: 0,
            masteryUpdates: 0,
            sql: []
        };
        const query = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            const par = params;
            db.sql.push(s);
            if (s.startsWith('select id, user_id, course_id, mode')) return [db.session];
            if (s.includes('from session_focus_items f') && s.includes('join skills s')) {
                return db.items.map((i) => ({ ...i, skill_name: skillNames[i.skill_id] || i.skill_name }));
            }
            if (s.startsWith('select distinct question_id from practice_attempts')) {
                const bySession = s.includes('session_id = ?');
                const ids = db.attempts
                    .filter(
                        (a) =>
                            Number(a.user_id) === Number(par[0]) &&
                            (!bySession || Number(a.session_id) === Number(par[1]))
                    )
                    .map((a) => Number(a.question_id));
                return [...new Set(ids)].map((question_id) => ({ question_id }));
            }
            if (s.includes("kind = 'hint'")) return [{ c: 0 }];
            if (s.startsWith('select count(*) as c from practice_attempts')) {
                const c = db.attempts.filter(
                    (a) =>
                        Number(a.user_id) === Number(par[0]) &&
                        Number(a.session_id) === Number(par[1]) &&
                        Number(a.question_id) === Number(par[2])
                ).length;
                return [{ c }];
            }
            if (s.startsWith('select question_id, correct from practice_attempts')) {
                const ids = new Set(par.slice(2).map(Number));
                return db.attempts
                    .filter(
                        (a) =>
                            Number(a.user_id) === Number(par[0]) &&
                            Number(a.session_id) === Number(par[1]) &&
                            ids.has(Number(a.question_id))
                    )
                    .map((a) => ({ question_id: a.question_id, correct: a.correct }));
            }
            if (s.startsWith('insert into practice_attempts')) {
                db.attempts.push({
                    id: db.attempts.length + 1,
                    user_id: par[0],
                    question_id: par[1],
                    skill_id: par[2],
                    session_id: par[3],
                    correct: par[4]
                });
                return { affectedRows: 1 };
            }
            if (s.includes('from skill_mastery')) return [{ skill_id: 7, p: 0.8, level: 3, ease: 2.5, seen: 3, correct: 3, last_seen: null }];
            if (s.startsWith('insert into skill_mastery') || s.startsWith('update skill_mastery')) {
                db.masteryUpdates += 1;
                return { affectedRows: 1 };
            }
            if (s.startsWith('select id, skill_id, stem from qbank_items where skill_id in (')) {
                const skills = new Set(par.map(Number));
                return rowList
                    .filter((r) => skills.has(Number(r.skill_id)))
                    .sort((a, b) => Number(a.tier) - Number(b.tier) || Number(a.id) - Number(b.id))
                    .map((r) => ({ id: r.id, skill_id: r.skill_id, stem: r.stem }));
            }
            if (s.startsWith('select id from qbank_items where skill_id in (')) {
                const skills = new Set(par.map(Number));
                return rowList
                    .filter((r) => skills.has(Number(r.skill_id)))
                    .sort((a, b) => Number(a.tier) - Number(b.tier) || Number(a.id) - Number(b.id))
                    .map((r) => ({ id: r.id }));
            }
            if (s.startsWith('select id from qbank_items where skill_id = ?')) {
                return rowList
                    .filter((r) => Number(r.skill_id) === Number(par[0]))
                    .sort((a, b) => Number(a.tier) - Number(b.tier) || Number(a.id) - Number(b.id))
                    .map((r) => ({ id: r.id }));
            }
            if (s.startsWith('select id, skill_id from qbank_items where id in (')) {
                const ids = new Set(par.map(Number));
                return rowList.filter((r) => ids.has(Number(r.id))).map((r) => ({ id: r.id, skill_id: r.skill_id }));
            }
            if (s.startsWith('select id, name from skills where id in (')) {
                return par.map((id) => ({ id: Number(id), name: skillNames[Number(id)] || `Skill ${id}` }));
            }
            if (s.startsWith('select id from review_queue where user_id = ? and skill_id = ?')) {
                const hit = db.reviewQueue.find((r) => Number(r.user_id) === Number(par[0]) && Number(r.skill_id) === Number(par[1]));
                return hit ? [{ id: hit.id }] : [];
            }
            if (s.startsWith('insert into review_queue')) {
                if (s.includes('values (?, ?, ?, 2.5, 0, 0)')) db.missedSchedules += 1;
                db.reviewQueue.push({
                    id: db.reviewQueue.length + 1,
                    user_id: Number(par[0]),
                    skill_id: Number(par[1]),
                    due_at: par[2],
                    ease: par[3],
                    reps: par[4]
                });
                return { affectedRows: 1 };
            }
            if (s.startsWith('update review_queue set due_at = ?')) {
                if (s.includes('reps = 0')) db.missedSchedules += 1;
                const hit = db.reviewQueue.find((r) => Number(r.id) === Number(par[1]));
                if (hit) {
                    hit.due_at = par[0];
                    hit.reps = 0;
                }
                return { affectedRows: hit ? 1 : 0 };
            }
            if (s.startsWith('select id, question_ids, review_pool') && s.includes('from session_focus_items where session_id = ?')) {
                return db.items.slice();
            }
            if (s.startsWith('update session_focus_items set question_ids = ?, current_question_id = ?')) {
                const item = db.items.find((i) => Number(i.id) === Number(par[2]));
                if (item) {
                    item.question_ids = par[0];
                    item.current_question_id = par[1];
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith('update session_focus_items set review_pool = ? where id = ?')) {
                const item = db.items.find((i) => Number(i.id) === Number(par[1]));
                if (item) item.review_pool = par[0];
                return { affectedRows: 1 };
            }
            if (s.startsWith('update session_focus_items set correct_count = ?, attempts = ?, status = ?')) {
                const item = db.items.find((i) => Number(i.id) === Number(par[5]));
                if (item) {
                    item.correct_count = par[0];
                    item.attempts = par[1];
                    item.status = par[2];
                    item.question_ids = par[3];
                    item.current_question_id = par[4];
                    if (par[2] === 'done') item.completed_at = new Date().toISOString();
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith("update session_focus_items set status = 'done', completed_at")) {
                for (const it of db.items) {
                    if (
                        Number(it.session_id) === Number(par[0]) &&
                        Number(it.unit_index) === Number(par[1]) &&
                        Number(it.is_review) === 1 &&
                        Number(it.id) !== Number(par[2]) &&
                        (it.status === 'pending' || it.status === 'active')
                    ) {
                        it.status = 'done';
                    }
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith("update session_focus_items set status = 'active' where id = ?")) {
                const item = db.items.find((i) => Number(i.id) === Number(par[0]));
                if (item) item.status = 'active';
                return { affectedRows: 1 };
            }
            if (
                s.startsWith("update session_focus_items set status = 'pending', correct_count = 0, attempts = 0, question_ids = '[]', review_pool = '[]', review_used_ids = ?") ||
                s.startsWith("update session_focus_items set status = 'pending', correct_count = 0, attempts = 0, question_ids = '[]', review_pool = ?, target_dots = ?, pass_mark = ?")
            ) {
                const hasUsed = s.includes('review_used_ids = ?');
                const item = db.items.find((i) => Number(i.id) === Number(par[hasUsed ? 3 : 3]));
                if (item) {
                    item.status = 'pending';
                    item.correct_count = 0;
                    item.attempts = 0;
                    item.question_ids = '[]';
                    item.review_pool = hasUsed ? '[]' : par[0];
                    item.review_used_ids = hasUsed ? par[0] : item.review_used_ids;
                    item.target_dots = hasUsed ? par[1] : par[1];
                    item.pass_mark = hasUsed ? par[2] : par[2];
                    item.current_question_id = null;
                    item.completed_at = null;
                    item.started_at = null;
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith('insert into session_focus_items')) {
                db.items.push({ id: 999, is_review: 1, status: 'pending' });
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
            if (s.startsWith('insert ignore into user_xp_events')) return { affectedRows: 1 };
            if (s.startsWith('update users')) return { affectedRows: 1 };
            if (s.includes('coalesce(max(seq)')) return [{ s: db.events.length + 1 }];
            if (s.startsWith('insert into session_events')) {
                db.events.push({ kind: par[2], question_id: par[3] });
                return { affectedRows: 1 };
            }
            if (s.startsWith('update sessions')) {
                if (s.includes('item_index = item_index + 1')) db.session.item_index += 1;
                return { affectedRows: 1 };
            }
            if (s.startsWith('select id, skill_id, learner_level')) return [];
            if (s.startsWith('select xp, gems from users')) return [{ xp: 0, gems: 0 }];
            return [];
        };
        const qbank = {
            getRaw: async (id) => rows.get(Number(id)) || null,
            toCard: (row) => ({ id: row.id, skillId: row.skill_id, tier: row.tier, stem: row.stem }),
            whyFor: () => '',
            solutionFor: (row) => ({ steps: ['2x = 6', 'x = 3'], answer: row.answer }),
            listSkills: async () => [],
            pick: async () => null,
            pickUnserved: async ({ skillId, exclude }) => {
                const skip = new Set((exclude || []).map(Number));
                return rowList.find((r) => Number(r.skill_id) === Number(skillId) && !skip.has(Number(r.id))) || null;
            }
        };
        let nextGenId = 5000;
        const impact = {
            async generateQuestionsForSkill(skillId, opts = {}) {
                if (!generate) return [];
                if (generateDelayMs > 0) await new Promise((r) => setTimeout(r, generateDelayMs));
                const want = Math.min(4, Math.max(1, Number(opts.count) || 3));
                const made = [];
                for (let i = 0; i < want; i += 1) {
                    const id = nextGenId++;
                    const row = {
                        id,
                        skill_id: Number(skillId),
                        tier: 1,
                        qtype: 'mcq',
                        stem: `Fresh review card ${id} for skill ${skillId}`,
                        options: JSON.stringify([{ k: 'A', t: 'x = 3' }, { k: 'B', t: 'x = 4' }]),
                        answer: 'A',
                        hints: JSON.stringify([]),
                        solution_steps: JSON.stringify([]),
                        visual: null
                    };
                    rowList.push(row);
                    rows.set(id, row);
                    made.push(id);
                }
                db.generated = (db.generated || 0) + made.length;
                db.generatedCalls = (db.generatedCalls || 0) + 1;
                return made;
            }
        };
        const engine = sessionEngine({ query, qbank, log: { info() {} }, chatStream: async () => '', impact });
        return { db, engine };
    }

    {
        const { db, engine } = reviewHarness();
        const first = await engine.state(3, 700, { ensure: true });
        ok(
            'a review state reports six questions and a 4-of-6 pass mark',
            first.item && first.item.isReview === true && first.item.needed === 6 && first.item.passMark === 4,
            JSON.stringify(first.item)
        );
        ok('a review opens on the first pool card', first.question && Number(first.question.id) === 1001, JSON.stringify(first.question));

        const r1 = await engine.answer(3, 700, { itemId: 56, questionId: 1001, answer: 'A' });
        ok(
            'a correct review answer moves to the next unserved card',
            r1.next === 'more' && r1.question && Number(r1.question.id) === 1002 && r1.item.done === false,
            JSON.stringify({ next: r1.next, q: r1.question && r1.question.id })
        );
        const r2 = await engine.answer(3, 700, { itemId: 56, questionId: 1002, answer: 'B' });
        ok(
            'a wrong review answer shows the method and moves on (no retry)',
            r2.next === 'more' &&
                r2.correct === false &&
                r2.cardAttempts === 1 &&
                Boolean(r2.solution) &&
                r2.question &&
                Number(r2.question.id) === 1003,
            JSON.stringify({ next: r2.next, attempts: r2.cardAttempts, solution: !!r2.solution, q: r2.question && r2.question.id })
        );
        const r3 = await engine.answer(3, 700, { itemId: 56, questionId: 1003, answer: 'B' });
        ok('a second wrong review answer walks to the next card', r3.next === 'more' && r3.question && Number(r3.question.id) === 1004);
        const r4 = await engine.answer(3, 700, { itemId: 56, questionId: 1004, answer: 'A' });
        ok('the review keeps going through distinct cards', r4.next === 'more' && r4.question && Number(r4.question.id) === 1005);
        const r5 = await engine.answer(3, 700, { itemId: 56, questionId: 1005, answer: 'B' });
        ok('the fifth review answer serves the sixth card', r5.next === 'more' && r5.question && Number(r5.question.id) === 1006);
        const r6 = await engine.answer(3, 700, { itemId: 56, questionId: 1006, answer: 'A' });
        const rev = r6.review || {};
        ok(
            'a 3-of-6 review fails at the pass mark of 4',
            r6.item.done === true && r6.next === 'advance' && rev.passed === false && rev.score === 3 && rev.total === 6 && rev.passMark === 4,
            JSON.stringify(rev)
        );
        const missedIds = (rev.missedSkills || []).map((s) => s.skillId).sort().join(',');
        ok('missed review skills are the ones answered wrong', missedIds === '7,8', missedIds);
        const dueTomorrow = (skillId) => {
            const row = db.reviewQueue.find((r) => Number(r.skill_id) === Number(skillId));
            if (!row) return false;
            const due = new Date(row.due_at).getTime();
            return row.reps === 0 && due > Date.now() + 23 * 3600000 && due < Date.now() + 25 * 3600000;
        };
        ok(
            'missed review skills come back tomorrow',
            db.missedSchedules === 2 && dueTomorrow(7) && dueTomorrow(8),
            JSON.stringify({ schedules: db.missedSchedules, queue: db.reviewQueue })
        );
        const reviewRow = () => db.items.find((i) => Number(i.id) === 56);
        ok('a finished review inserts no second review row', db.items.length === 3 && reviewRow().status === 'done');
        ok(
            'a failed review does not reset the unit item',
            db.items[0].status === 'done' && db.items[0].correct_count === 0 && db.items[0].attempts === 0
        );
        const servedOrder = JSON.parse(reviewRow().question_ids);
        ok(
            'the review served six distinct cards in order',
            JSON.stringify(servedOrder) === JSON.stringify([1001, 1002, 1003, 1004, 1005, 1006]),
            JSON.stringify(servedOrder)
        );

        // Retake resets only that review row and rotates the pool.
        const unitBefore = JSON.stringify({
            status: db.items[0].status,
            correct: db.items[0].correct_count,
            attempts: db.items[0].attempts,
            qids: db.items[0].question_ids
        });
        const retake = await engine.retakeReview(3, 700, 56);
        const retakePool = JSON.parse(reviewRow().review_pool || '[]');
        const usedBefore = [1001, 1002, 1003, 1004, 1005, 1006];
        ok(
            'a review can be retaken with six fresh cards',
            retake.ok === true && retake.item.id === 56 && retake.item.needed === 6 && retake.item.passMark === 4,
            JSON.stringify(retake.item || retake)
        );
        ok(
            'retake resets the review counters and keeps one review row',
            reviewRow().status === 'pending' &&
                reviewRow().correct_count === 0 &&
                reviewRow().attempts === 0 &&
                retakePool.length >= 6 &&
                retakePool.every((id) => !usedBefore.includes(Number(id))) &&
                db.items.length === 3 &&
                !db.sql.some((q) => q.startsWith('insert into session_focus_items')),
            JSON.stringify(reviewRow())
        );
        ok(
            'retake generated fresh cards when the unseen bank ran short',
            Number(db.generated || 0) >= 4 && retakePool.some((id) => Number(id) >= 5000),
            JSON.stringify({ generated: db.generated, pool: retakePool })
        );
        ok(
            'retake never touches the unit item',
            JSON.stringify({
                status: db.items[0].status,
                correct: db.items[0].correct_count,
                attempts: db.items[0].attempts,
                qids: db.items[0].question_ids
            }) === unitBefore
        );
        ok(
            'retake starts the review on a card from the fresh pool',
            retake.state && retake.state.question && retakePool.includes(Number(retake.state.question.id)),
            JSON.stringify(retake.state && retake.state.question)
        );
        const retakeUnit = await engine.retakeReview(3, 700, 55);
        ok('a non-review item cannot be retaken', retakeUnit.error === 400, JSON.stringify(retakeUnit));
    }

    {
        // 4 of 6 passes; no missed skills are scheduled.
        const { db, engine } = reviewHarness();
        await engine.state(3, 700, { ensure: true });
        const plan = [
            [1001, 'A'],
            [1002, 'B'],
            [1003, 'A'],
            [1004, 'A'],
            [1005, 'B'],
            [1006, 'A']
        ];
        let last = null;
        for (const [qid, ans] of plan) last = await engine.answer(3, 700, { itemId: 56, questionId: qid, answer: ans });
        const rev = last.review || {};
        ok(
            '4 of 6 passes the review',
            last.item.done === true && rev.passed === true && rev.score === 4 && rev.total === 6 && rev.passMark === 4,
            JSON.stringify(rev)
        );
        ok(
            'a passed review schedules no missed-skill review',
            (rev.missedSkills || []).length === 0 && db.missedSchedules === 0,
            JSON.stringify({ missedSchedules: db.missedSchedules, missed: rev.missedSkills, passed: rev.passed })
        );
    }

    {
        // A small unit with only two bank cards: the review writes four fresh
        // ones so the learner still gets six distinct cards.
        const { db, engine } = reviewHarness({
            reviewPool: [2001, 2002],
            reviewSkillCode: 'review.generic',
            reviewSkillId: 99,
            targetDots: 6,
            passMark: 4
        });
        const st = await engine.state(3, 700, { ensure: true });
        ok('a small review opens on its first bank card', st.question && Number(st.question.id) === 2001);
        const served = [Number(st.question.id)];
        let last = null;
        for (let i = 0; i < 6; i += 1) {
            const qid = served[served.length - 1];
            last = await engine.answer(3, 700, { itemId: 56, questionId: qid, answer: 'A' });
            if (last.question) {
                served.push(Number(last.question.id));
                continue;
            }
            if (last.item && last.item.done) break;
            let card = null;
            for (let tries = 0; tries < 10 && !card; tries += 1) {
                await new Promise((r) => setTimeout(r, 20));
                const next = await engine.state(3, 700, { ensure: true });
                card = next.question;
            }
            if (card) served.push(Number(card.id));
        }
        ok(
            'a small unit review serves six distinct cards',
            served.length === 6 && new Set(served).size === 6 && last.item.done === true && last.review.total === 6,
            JSON.stringify({ served, review: last.review })
        );
        ok(
            'the short unit review generated fresh cards to reach six',
            Number(db.generated || 0) >= 4 && served.filter((id) => id >= 5000).length >= 4,
            JSON.stringify({ generated: db.generated, served })
        );
        ok(
            'a 6-of-6 review passes with the 4-of-6 pass mark',
            last.review.passed === true && last.review.needed === 6 && last.review.passMark === 4,
            JSON.stringify(last.review)
        );
        ok(
            'the review served each card exactly once',
            JSON.parse(db.items.find((i) => Number(i.id) === 56).question_ids).join(',') === served.join(','),
            db.items.find((i) => Number(i.id) === 56).question_ids
        );
    }

    {
        // /answer never waits on the model: when the review needs a freshly
        // written card, the verdict comes back at once with generating: true and
        // the card is written in the background.
        const { db, engine } = reviewHarness({
            reviewPool: [2001, 2002],
            reviewSkillCode: 'review.generic',
            reviewSkillId: 99,
            targetDots: 6,
            passMark: 4,
            generateDelayMs: 150
        });
        const item = db.items.find((i) => Number(i.id) === 56);
        item.question_ids = JSON.stringify([2001]);
        item.current_question_id = 2001;
        const a = await engine.answer(3, 700, { itemId: 56, questionId: 2001, answer: 'A' });
        ok('a review with a bank card queued serves it without generating', a.question && Number(a.question.id) === 2002 && a.generating === false);
        const started = Date.now();
        const b = await engine.answer(3, 700, { itemId: 56, questionId: 2002, answer: 'A' });
        const elapsed = Date.now() - started;
        ok(
            'a review answer returns immediately with generating while the model writes the next card',
            b.ok === true &&
                b.correct === true &&
                b.generating === true &&
                b.question === null &&
                b.next === 'more' &&
                b.item.done === false &&
                elapsed < 120,
            JSON.stringify({ elapsed, generating: b.generating, next: b.next, q: b.question })
        );
        await new Promise((r) => setTimeout(r, 250));
        const st = await engine.state(3, 700, { ensure: true });
        ok(
            'the generated review card is served on the next state fetch',
            st.question && Number(st.question.id) >= 5000 && ![2001, 2002].includes(Number(st.question.id)),
            JSON.stringify(st.question)
        );
    }

    {
        // State loading must never wait on the model, even when every bank card
        // is already served: the background writer supplies the next card.
        const { db, engine } = reviewHarness({
            reviewPool: [2001, 2002],
            reviewSkillCode: 'review.generic',
            reviewSkillId: 99,
            targetDots: 6,
            passMark: 4,
            generateDelayMs: 300
        });
        const item = db.items.find((i) => Number(i.id) === 56);
        item.status = 'active';
        item.question_ids = JSON.stringify([2001, 2002]);
        item.current_question_id = null;
        const started = Date.now();
        const pending = await engine.state(3, 700, { ensure: true });
        const elapsed = Date.now() - started;
        ok(
            'opening a review with no unseen bank card returns immediately without waiting on AI',
            elapsed < 120 && pending.question === null,
            JSON.stringify({ elapsed, question: pending.question })
        );
        await new Promise((r) => setTimeout(r, 450));
        const ready = await engine.state(3, 700, { ensure: true });
        ok(
            'the background review top-up supplies the card on a later state fetch',
            ready.question && Number(ready.question.id) >= 5000 && ![2001, 2002].includes(Number(ready.question.id)),
            JSON.stringify(ready.question)
        );
    }

    {
        // A new session's review prefers cards this learner has not answered,
        // so it does not recycle the previous review's six cards.
        const { db, engine } = reviewHarness();
        await engine.state(3, 700, { ensure: true });
        const firstSet = [1001, 1002, 1003, 1004, 1005, 1006];
        for (const qid of firstSet) await engine.answer(3, 700, { itemId: 56, questionId: qid, answer: 'A' });
        const source = db.items.find((i) => Number(i.id) === 56);
        db.items.push({
            ...source,
            id: 58,
            status: 'pending',
            correct_count: 0,
            attempts: 0,
            question_ids: '[]',
            review_pool: null,
            review_used_ids: null,
            current_question_id: null,
            completed_at: null,
            started_at: null
        });
        const st = await engine.state(3, 700, { ensure: true });
        const servedNext = [];
        if (st.question) servedNext.push(Number(st.question.id));
        for (let i = 0; i < 5 && servedNext.length; i += 1) {
            const qid = servedNext[servedNext.length - 1];
            const res = await engine.answer(3, 700, { itemId: 58, questionId: qid, answer: 'A' });
            if (res.question) servedNext.push(Number(res.question.id));
        }
        ok(
            'the next session review serves six distinct cards that were not in the previous review',
            servedNext.length === 6 &&
                new Set(servedNext).size === 6 &&
                servedNext.every((id) => !firstSet.includes(id)),
            JSON.stringify({ firstSet, servedNext })
        );
        ok(
            'the next session review wrote fresh cards for the unanswered gap',
            Number(db.generated || 0) >= 4 && servedNext.filter((id) => id >= 5000).length >= 4,
            JSON.stringify({ generated: db.generated, servedNext })
        );
    }

    {
        // Second miss on a normal card: move on serves a fresh card, item stays active.
        const { db, engine } = reviewHarness({ unitStatus: 'active' });
        await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A' });
        const miss = { itemId: 55, questionId: 902, answer: 'B' };
        const firstMiss = await engine.answer(3, 700, miss);
        ok('the first miss still offers a retry', firstMiss.next === 'retry' && !firstMiss.solution);
        const secondMiss = await engine.answer(3, 700, miss);
        ok(
            'the second miss releases the solution and offers a variant',
            secondMiss.next === 'variant' && secondMiss.cardAttempts === 2 && Boolean(secondMiss.solution),
            JSON.stringify({ next: secondMiss.next, attempts: secondMiss.cardAttempts })
        );
        const moved = await engine.moveOn(3, 700, { itemId: 55 });
        ok(
            'move on serves a fresh card without closing the item',
            moved.ok === true &&
                moved.next === 'more' &&
                moved.question &&
                Number(moved.question.id) === 903 &&
                moved.item.done === false &&
                db.items[0].status === 'active',
            JSON.stringify({ next: moved.next, q: moved.question && moved.question.id, status: db.items[0].status })
        );
        const movedAgain = await engine.moveOn(3, 700, { itemId: 55 });
        ok(
            'move on never re-serves an answered card',
            movedAgain.ok === true && movedAgain.next === 'more' && Number(movedAgain.question.id) === 904,
            JSON.stringify(movedAgain.question && movedAgain.question.id)
        );
    }

    {
        const { engine } = reviewHarness();
        await engine.state(3, 700, { ensure: true });
        const skipped = await engine.moveOn(3, 700, { itemId: 56 });
        ok(
            'move on in a review serves the next unserved card',
            skipped.ok === true && skipped.next === 'more' && Number(skipped.question.id) === 1002,
            JSON.stringify(skipped.question && skipped.question.id)
        );
    }

    // ------------------------------------------- answer latency regression guard
    {
        const aiCalls = [];
        const { db, engine } = unitHarness({
            level: 3,
            p: 0.8,
            packQuestionIds: [905, 906],
            chatStream: async () => {
                aiCalls.push('chat');
                return '';
            }
        });
        db.sql.length = 0;
        const started = Date.now();
        const res = await engine.answer(3, 700, { itemId: 55, questionId: 901, answer: 'A', ms: 4000 });
        const elapsed = Date.now() - started;
        ok(
            'a correct answer returns immediately with the next card and no AI call',
            res.ok === true && res.correct === true && res.question && Number(res.question.id) === 902 && res.generating === false && aiCalls.length === 0,
            JSON.stringify({ q: res.question && res.question.id, generating: res.generating, ai: aiCalls.length })
        );
        ok('a correct answer stays well under 1.5s in the engine', elapsed < 1500, `${elapsed}ms`);
        ok(
            'a correct answer stays inside the query budget (no AI generation in the request path)',
            db.sql.length <= 60,
            `queries=${db.sql.length}`
        );
    }

    // ------------------------------------------------------------- the report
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
