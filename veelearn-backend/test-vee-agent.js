'use strict';

/**
 * Offline checks for the tool-teaching loop, the DeepSeek visual builder and
 * the visual job store. No network, no database, no API keys are needed.
 *
 *   node test-vee-agent.js
 */

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
    if (cond) pass += 1;
    else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}
function eq(name, actual, expected) {
    ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

const tools = require('./vee-tools');
const { runVeeAgent } = require('./vee-agent');
const llmRaw = require('./llm-raw');
const builder = require('./visual-builder');
const { createVisualJobs, cacheKeyFor, clampSpec } = require('./visual-jobs');

const VALID_HTML =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Balance</title>' +
    '<style>body{font-family:system-ui;background:#fff8f1;color:#1a1a1a}button{min-height:44px}</style></head>' +
    '<body><main><h1>Balance the scale</h1><p>The parent function is shown as a warm diagram.</p>' +
    '<button type="button" aria-label="Add a weight">Add a weight</button>' +
    '<svg role="img" aria-label="A balanced scale" viewBox="0 0 200 80"><circle cx="100" cy="40" r="20" fill="#ea580c"/></svg>' +
    '</main><script>const count=0;document.querySelector("button").addEventListener("click",()=>{document.body.dataset.n=String(count+1)});</script>' +
    '</body></html>';

// ------------------------------------------------------------ tools + helpers
{
    ok('the write_block tool is exposed to Haiku', tools.TOOLS.some((t) => t.function.name === 'write_block'));
    ok('the request_visual tool is exposed to Haiku', tools.TOOLS.some((t) => t.function.name === 'request_visual'));
    ok('tool schemas use native function tools', tools.TOOLS.every((t) => t.type === 'function' && t.function.parameters));

    const visual = tools.cleanVisualArgs({
        kind: 'simulation',
        title: 'Balancing',
        brief: 'Show a balance scale with two draggable weights the learner can adjust.',
        width: 9999,
        height: 10,
        where: 'here'
    });
    ok('visual width is clamped to the desktop maximum', visual.width === 920, String(visual.width));
    ok('visual height is clamped to the desktop minimum', visual.height === 200, String(visual.height));
    ok('visual briefs must be real briefs', !!tools.cleanVisualArgs({ kind: 'diagram', title: 'x', brief: 'too short', width: 400, height: 300, where: 'here' }).error);
    ok('after_block needs a block id', !!tools.cleanVisualArgs({ kind: 'diagram', title: 'x', brief: 'A long enough brief here', width: 400, height: 300, where: 'after_block' }).error);

    const ids = new Set(['b1']);
    ok('write_block accepts append', tools.cleanWriteArgs({ markdown: '## Hi' }).mode === 'append');
    ok('write_block replace requires an existing id', !!tools.cleanWriteArgs({ markdown: '## Hi', mode: 'replace', id: 'missing' }, { existingIds: ids }).error);
    ok('write_block replace accepts an existing id', tools.cleanWriteArgs({ markdown: '## Hi', mode: 'replace', id: 'b1' }, { existingIds: ids }).id === 'b1');
    ok('partial JSON streaming extracts markdown text', tools.partialJsonStringField('{"mode":"append","markdown":"## The \\"why\\"', 'markdown') === '## The "why"')
    ok('partial JSON streaming holds an incomplete escape back', tools.partialJsonStringField('{"markdown":"line\\', 'markdown') === 'line');
}

// --------------------------------------------------- raw streaming tool deltas
(async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    process.env.HACKCLUBAI_KEY = process.env.HACKCLUBAI_KEY || 'test-key';
    let capturedBody = null;
    const events = [
        { choices: [{ delta: { content: 'Hello ' } }] },
        {
            choices: [
                {
                    delta: {
                        tool_calls: [
                            { index: 0, id: 'call_1', type: 'function', function: { name: 'write_block', arguments: '{"markdown":"## Hi' } }
                        ]
                    }
                }
            ]
        },
        {
            choices: [
                {
                    delta: {
                        tool_calls: [{ index: 0, function: { arguments: ' there"}' } }]
                    }
                }
            ]
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
    axios.post = async (url, body) => {
        capturedBody = body;
        const stream = new Readable({ read() {} });
        // Split mid-frame to prove the parser buffers partial SSE frames.
        const cut = Math.floor(sse.length / 2);
        process.nextTick(() => {
            stream.push(sse.slice(0, cut));
            stream.push(sse.slice(cut));
            stream.push(null);
        });
        return { status: 200, headers: { 'content-type': 'text/event-stream' }, data: stream };
    };
    try {
        const seenDeltas = [];
        const seenContent = [];
        const out = await llmRaw.streamChat({
            messages: [
                { role: 'system', content: 'You are Vee.' },
                { role: 'user', content: 'Teach.' }
            ],
            model: 'anthropic/claude-haiku-5.5',
            tools: tools.TOOLS,
            toolChoice: 'auto',
            onContentDelta: (piece) => seenContent.push(piece),
            onToolCallDelta: (ev) => seenDeltas.push(ev)
        });
        ok('raw client preserves system/user roles', capturedBody.messages[0].role === 'system' && capturedBody.messages[1].role === 'user');
        ok('raw client sends tools and auto tool choice', Array.isArray(capturedBody.tools) && capturedBody.tools.length === 2 && capturedBody.tool_choice === 'auto');
        ok('raw client requests streaming', capturedBody.stream === true);
        eq('raw client assembles streamed content', out.content, 'Hello ');
        eq('raw client assembles one streamed tool call', out.toolCalls.length, 1);
        eq('raw client keeps the tool call id', out.toolCalls[0].id, 'call_1');
        eq('raw client keeps the tool name', out.toolCalls[0].name, 'write_block');
        eq('raw client joins argument fragments', out.toolCalls[0].arguments, '{"markdown":"## Hi there"}');
        eq('raw client reports finish_reason', out.finishReason, 'tool_calls');
        ok('raw client emits content fragments', seenContent.join('') === 'Hello ');
        ok('raw client emits tool argument fragments', seenDeltas.length >= 2 && seenDeltas[0].name === 'write_block' && /Hi/.test(seenDeltas[0].argumentsSoFar));
    } finally {
        axios.post = originalPost;
    }

    // ------------------------------------------------------- Haiku tool loop
    let round = 0;
    const order = [];
    const seenMessages = [];
    const scripted = async (opts) => {
        seenMessages.push(opts.messages.map((m) => ({ ...m })));
        if (round === 0) {
            round += 1;
            opts.onToolCallDelta({ index: 0, id: 'c1', name: 'write_block', argumentsSoFar: '{"markdown":"## What', argumentsDelta: '{"markdown":"## What' });
            opts.onToolCallDelta({ index: 0, name: 'write_block', argumentsSoFar: '{"markdown":"## What this is"}', argumentsDelta: ' this is"}' });
            return {
                content: 'I will teach you the balance idea.',
                toolCalls: [{ id: 'c1', name: 'write_block', arguments: JSON.stringify({ markdown: '## What this is' }) }],
                finishReason: 'tool_calls'
            };
        }
        if (round === 1) {
            round += 1;
            return {
                content: '',
                toolCalls: [
                    {
                        id: 'c2',
                        name: 'request_visual',
                        arguments: JSON.stringify({
                            kind: 'interactive',
                            title: 'Balance scale',
                            brief: 'Show a two-pan balance the learner can drag weights onto. Never reveal the answer.',
                            width: 9999,
                            height: 100,
                            where: 'after_block',
                            after_block_id: 'b1'
                        })
                    },
                    {
                        id: 'c3',
                        name: 'write_block',
                        arguments: JSON.stringify({ markdown: 'Keep both sides equal by doing the same thing to each side.' })
                    }
                ],
                finishReason: 'tool_calls'
            };
        }
        round += 1;
        return { content: '', toolCalls: [], finishReason: 'stop' };
    };
    const agentOut = await runVeeAgent({
        messages: [
            { role: 'system', content: 'teach' },
            { role: 'user', content: 'lesson' }
        ],
        maxVisuals: 3,
        streamChat: scripted,
        onBlockDelta: (ev) => {
            if (!order.some((x) => x.startsWith('delta:'))) order.push('delta:' + ev.text);
        },
        onBlock: (b) => order.push('block:' + b.id),
        onVisual: async (spec) => {
            ok('visual spec is clamped before it reaches the job store', spec.width === 920 && spec.height === 200);
            ok('visual placement is passed to the builder callback', spec.where === 'after_block' && spec.afterBlockId === 'b1');
            return { id: 'vis_test_1', status: 'building' };
        },
        onVisualEvent: (v) => order.push('visual:' + v.id),
        log: { info() {}, warn() {} }
    });
    ok('tool loop completes after request_visual returns immediately', agentOut.ok && agentOut.rounds === 3, JSON.stringify({ ok: agentOut.ok, rounds: agentOut.rounds }));
    ok('tool loop orders markdown, visual, markdown', JSON.stringify(agentOut.blocks.map((b) => b.type)) === JSON.stringify(['markdown', 'visual', 'markdown']), JSON.stringify(agentOut.blocks));
    ok('tool loop emits events in order', JSON.stringify(order) === JSON.stringify(['delta:## What', 'block:b1', 'visual:v2', 'block:b3']), JSON.stringify(order));
    ok('visual block carries its visual job id', agentOut.blocks[1].visualId === 'vis_test_1' && agentOut.blocks[1].afterId === 'b1');
    ok('assistant prose never becomes a learner block', !agentOut.blocks.some((b) => /I will teach you/.test(b.markdown || '')));
    ok('request_visual tool result returns building status immediately', /"status":"building"/.test(seenMessages[2].find((m) => m.role === 'tool' && m.name === 'request_visual').content));
    ok('write_block tool result returns a block id', /"blockId":"b1"/.test(seenMessages[1].find((m) => m.role === 'tool').content));
    ok('lesson text is derived from markdown blocks', /## What this is/.test(agentOut.text) && /Interactive/.test(agentOut.text));

    // A plain-text reply is ignored and retried once with a correction.
    let plainRound = 0;
    const retryMessages = [];
    const retryOut = await runVeeAgent({
        messages: [
            { role: 'system', content: 'teach' },
            { role: 'user', content: 'lesson' }
        ],
        streamChat: async (opts) => {
            retryMessages.push(opts.messages.map((m) => ({ ...m })));
            if (plainRound === 0) {
                plainRound += 1;
                return { content: 'Here is a lesson in plain text.', toolCalls: [], finishReason: 'stop' };
            }
            if (plainRound === 1) {
                plainRound += 1;
                return {
                    content: '',
                    toolCalls: [{ id: 'r1', name: 'write_block', arguments: JSON.stringify({ markdown: '## Recovery' }) }],
                    finishReason: 'tool_calls'
                };
            }
            return { content: '', toolCalls: [], finishReason: 'stop' };
        },
        log: { info() {}, warn() {} }
    });
    ok('a plain reply is retried with a tool reminder', retryOut.ok && retryOut.rounds === 3 && /plain text is shown|write_block/.test(retryMessages[1][retryMessages[1].length - 1].content), JSON.stringify({ rounds: retryOut.rounds }));
    ok('the retried lesson reaches the page through write_block', retryOut.blocks[0].markdown === '## Recovery');

    // ---------------------------------------------------- DeepSeek visual builder
    eq('visual model defaults to deepseek-v4.1-flash', builder.DEFAULT_VISUAL_MODEL, 'deepseek/deepseek-v4.1-flash-1214');
    ok('visual builder gives a generous output budget (>=32k tokens)', builder.VISUAL_MAX_TOKENS >= 32000, String(builder.VISUAL_MAX_TOKENS));
    ok('submit_visual is the only builder tool', builder.SUBMIT_VISUAL_TOOL.function.name === 'submit_visual');

    const validErrors = builder.validateVisualHtml(VALID_HTML);
    ok('a complete self-contained HTML visual passes the validator', validErrors.length === 0, validErrors.join('; '));
    ok('the word parent in prose is not flagged as parent-window access', !builder.validateVisualHtml(VALID_HTML.replace('parent function', 'parent')).some((e) => /top\/parent/.test(e)));
    {
        const withXmlns = VALID_HTML.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
        const svgErrors = builder.validateVisualHtml(withXmlns);
        ok('inline SVG with the standard xmlns namespace passes', svgErrors.length === 0, svgErrors.join('; '));
        const withXlink = VALID_HTML.replace(
            '<svg ',
            '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
        ).replace('</svg>', '<use xlink:href="#a"/></svg>');
        ok('inline SVG with xlink namespace passes', builder.validateVisualHtml(withXlink).length === 0);
        const withNsConstant = VALID_HTML.replace(
            'const count=0;',
            'const NS="http://www.w3.org/2000/svg";const el=document.createElementNS(NS,"svg");const count=0;'
        );
        const nsErrors = builder.validateVisualHtml(withNsConstant);
        ok('createElementNS with the SVG namespace constant passes', nsErrors.length === 0, nsErrors.join('; '));
    }

    const unsafeCases = [
        ['fetch', VALID_HTML.replace('const count=0;', "fetch('https://example.com');const count=0;")],
        ['iframe', VALID_HTML.replace('<main>', '<main><iframe src="x"></iframe>')],
        ['external script', VALID_HTML.replace('</head>', '<script src="https://cdn.example.com/x.js"></script></head>')],
        ['relative image', VALID_HTML.replace('<main>', '<main><img src="picture.png" alt="x">')],
        ['localStorage', VALID_HTML.replace('const count=0;', 'localStorage.setItem("x","1");const count=0;')],
        ['eval', VALID_HTML.replace('const count=0;', 'eval("1+1");const count=0;')],
        ['new Function', VALID_HTML.replace('const count=0;', 'const f=new Function("return 1");const count=0;')],
        ['window.parent', VALID_HTML.replace('const count=0;', 'window.parent.document.title="x";const count=0;')],
        ['form', VALID_HTML.replace('<main>', '<main><form action="/x"><input></form>')],
        ['css import', VALID_HTML.replace('</style>', '@import url("https://fonts.example.com/x.css");</style>')],
        ['external css url', VALID_HTML.replace('</style>', 'body{background:url(https://example.com/bg.png)}</style>')],
        ['object embed', VALID_HTML.replace('<main>', '<main><object data="https://example.com/x"></object>')],
        ['unquoted external href', VALID_HTML.replace('<main>', '<main><a href=https://example.com>x</a>')],
        ['concatenated location.assign', VALID_HTML.replace('const count=0;', 'location.assign("https"+"//example.com");const count=0;')],
        ['window.open', VALID_HTML.replace('const count=0;', 'window.open("https://example.com");const count=0;')],
        ['external URL in a JS string', VALID_HTML.replace('const count=0;', 'const u="https://evil.example/x";const count=0;')],
        ['namespace prefix used as URL userinfo', VALID_HTML.replace('const count=0;', 'const u="http://www.w3.org/1999/xlink@evil.example/x";const count=0;')],
        ['JS variable named xmlns with external URL', VALID_HTML.replace('const count=0;', 'const xmlns="https://evil.example/x";const count=0;')],
        ['bare location assignment', VALID_HTML.replace('const count=0;', 'location="https://evil.example/x";const count=0;')],
        ['bracket window location assignment', VALID_HTML.replace('const count=0;', 'window["location"]="https://evil.example/x";const count=0;')],
        ['concatenated URL through bare location', VALID_HTML.replace('const count=0;', 'location="http://www.w3.org/2000/svg"+"@evil.example/x";const count=0;')]
    ];
    unsafeCases.forEach(([name, html]) => {
        const errs = builder.validateVisualHtml(html);
        ok(`validator rejects ${name}`, errs.length > 0, html.slice(0, 80));
    });

    ok('letter answer leak is detected when labelled', builder.leaksAnswer('<p>The correct answer is B.</p>', { answer: 'B' }));
    ok('listing option B without calling it correct is not a leak', !builder.leaksAnswer('<p>Option B is one of the choices you can test.</p>', { answer: 'B' }));
    ok('scripted answer leak is detected', builder.leaksAnswer('<script>const answer = "B";</script>', { answer: 'B' }));
    ok('formula answer leak is detected in text', builder.leaksAnswer('<p>So x = 6</p>', { answer: 'x = 6' }));
    ok('numeric answer in an input is not a leak unless labelled', !builder.leaksAnswer('<p>Start with 42 and adjust it.</p>', { answer: '42' }));
    ok('numeric answer labelled as answer is a leak', builder.leaksAnswer('<p>Answer: 42</p>', { answer: '42' }));
    ok('static correct-answer class is a leak', builder.leaksAnswer('<button class="correct">B</button>', { answer: 'B' }));
    ok('data-answer attribute is a leak', builder.leaksAnswer('<div data-answer="B">Pick one</div>', { answer: 'B' }));
    ok('aria-label answer is a leak', builder.leaksAnswer('<button aria-label="Answer B">Choose</button>', { answer: 'B' }));
    ok('computed char-code answer is treated as a leak', builder.leaksAnswer('<script>const x=String.fromCharCode(66);</script>', { answer: 'B' }));
    ok('obfuscated atob answer is treated as a leak', builder.leaksAnswer('<script>const x=atob("Qg==");</script>', { answer: 'B' }));

    // prompt + model + generous budget
    let firstBuilderCall = null;
    const buildOut = await builder.buildVisual(
        { kind: 'interactive', title: 'Balance scale', brief: 'Show a two-pan balance learners can adjust.', width: 720, height: 440, context: 'Lesson context' },
        {
            streamChat: async (opts) => {
                firstBuilderCall = opts;
                return {
                    content: '',
                    toolCalls: [{ id: 's1', name: 'submit_visual', arguments: JSON.stringify({ html: VALID_HTML, title: 'Balance scale', alt: 'A balanced scale' }) }],
                    finishReason: 'tool_calls'
                };
            }
        }
    );
    ok('builder succeeds on valid submit_visual', buildOut.ok && buildOut.html === VALID_HTML, JSON.stringify(buildOut).slice(0, 100));
    eq('builder uses deepseek/deepseek-v4.1-flash-1214', firstBuilderCall.model, 'deepseek/deepseek-v4.1-flash-1214');
    eq('builder asks for a 32k token output budget', firstBuilderCall.maxTokens, 32000);
    eq('builder forces submit_visual', firstBuilderCall.toolChoice.function.name, 'submit_visual');
    const builderPrompt = firstBuilderCall.messages.map((m) => m.content).join('\n');
    ok('builder prompt includes impeccable design rules', /impeccable/i.test(builderPrompt));
    ok('builder prompt includes responsive/mobile rules', /600px/.test(builderPrompt) && /44px/.test(builderPrompt));
    ok('builder prompt includes reduced-motion and accessibility rules', /prefers-reduced-motion/i.test(builderPrompt) && /focus-visible/.test(builderPrompt));
    ok('builder prompt includes the width/height and no-network contract', /720 x 440/.test(builderPrompt) && /NO external|no external/i.test(builderPrompt) && /sandboxed iframe/i.test(builderPrompt));

    // repair loop on unsafe HTML
    let repairTurn = 0;
    const repairMessages = [];
    const repaired = await builder.buildVisual(
        { kind: 'diagram', title: 'Balance', brief: 'A small number-line diagram.', width: 480, height: 300 },
        {
            streamChat: async (opts) => {
                repairMessages.push(opts.messages);
                repairTurn += 1;
                const html =
                    repairTurn === 1
                        ? VALID_HTML.replace('</head>', '<script src="https://cdn.example.com/x.js"></script></head>')
                        : VALID_HTML;
                return {
                    content: '',
                    toolCalls: [{ id: `s${repairTurn}`, name: 'submit_visual', arguments: JSON.stringify({ html, title: 'Balance', alt: 'Balance' }) }],
                    finishReason: 'tool_calls'
                };
            }
        }
    );
    ok('unsafe HTML goes back to DeepSeek for repair', repaired.ok === true && repaired.attempts === 2, JSON.stringify({ ok: repaired.ok, attempts: repaired.attempts, error: repaired.error }));
    ok('the repair turn receives the validator error', /failed validation/.test(repairMessages[1].map((m) => m.content).join('\n')) && /External or non-inline/.test(repairMessages[1].map((m) => m.content).join('\n')));

    // answer leak repair on a card
    let leakTurn = 0;
    const leakMessages = [];
    const leakRepaired = await builder.buildVisual(
        { kind: 'simulation', title: 'Card sketch', brief: 'Explore the card without giving the answer.', width: 600, height: 360, leaksAnswer: true, cardAnswer: 'B' },
        {
            streamChat: async (opts) => {
                leakMessages.push(opts.messages);
                leakTurn += 1;
                const html =
                    leakTurn === 1
                        ? VALID_HTML.replace('The parent function is shown as a warm diagram.', 'The correct answer is B.')
                        : VALID_HTML;
                return {
                    content: '',
                    toolCalls: [{ id: `l${leakTurn}`, name: 'submit_visual', arguments: JSON.stringify({ html, title: 'Card sketch', alt: 'Sketch' }) }],
                    finishReason: 'tool_calls'
                };
            }
        }
    );
    ok('a card visual that leaks the answer is rejected and repaired', leakRepaired.ok === true && leakRepaired.attempts === 2 && /reveals the answer/.test(leakMessages[1].map((m) => m.content).join('\n')), JSON.stringify(leakRepaired));

    // length cutoff continuation
    let cutTurn = 0;
    const cutMessages = [];
    const continued = await builder.buildVisual(
        { kind: 'interactive', title: 'Long visual', brief: 'Build a large interactive.', width: 720, height: 440 },
        {
            streamChat: async (opts) => {
                cutMessages.push(opts.messages);
                cutTurn += 1;
                if (cutTurn === 1) {
                    opts.onToolCallDelta({
                        index: 0,
                        id: 'cut1',
                        name: 'submit_visual',
                        argumentsSoFar: '{"html":"<!doctype html><html><head></head><body><p>Partial'
                    });
                    return { content: '', toolCalls: [], finishReason: 'length' };
                }
                return {
                    content: '',
                    toolCalls: [{ id: 'cut2', name: 'submit_visual', arguments: JSON.stringify({ html: VALID_HTML, title: 'Long visual', alt: 'Long visual' }) }],
                    finishReason: 'tool_calls'
                };
            }
        }
    );
    ok('a length-cut builder turn continues instead of failing', continued.ok === true && continued.attempts === 2, JSON.stringify(continued));
    ok('the continuation prompt carries the partial document', /cut off/.test(cutMessages[1].map((m) => m.content).join('\n')) && /Partial/.test(cutMessages[1].map((m) => m.content).join('\n')));

    // ---------------------------------------------------------- visual jobs
    jobsBlock: {
        const jobs = createVisualJobs({ builder: async () => ({ ok: true, html: VALID_HTML, title: 'T', alt: 'A' }) });
        jobs._resetForTests();
        let calls = 0;
        let release;
        const gate = new Promise((resolve) => {
            release = resolve;
        });
        const dedupeJobs = createVisualJobs({
            builder: async () => {
                calls += 1;
                return gate;
            }
        });
        dedupeJobs._resetForTests();
        const spec = {
            kind: 'interactive',
            title: 'Shared balance',
            brief: 'A shared balance visual with draggable weights for two learners.',
            width: 2000,
            height: 10,
            alt: 'Balance',
            context: 'same lesson'
        };
        const started = await dedupeJobs.start(spec);
        const id = started.job.id;
        ok('job id is returned while the build is still running', !!id && started.job.status === 'building');
        ok('job dimensions are clamped on the store', started.job.width === 920 && started.job.height === 200, `${started.job.width}x${started.job.height}`);
        const sub = dedupeJobs.subscribe(id, () => {});
        const again = await dedupeJobs.start(spec);
        ok('an in-flight visual is reused by spec hash', again.reused === 'building' && again.job.id === id);
        eq('the builder runs once for duplicate specs', calls, 1);
        const building = await dedupeJobs.get(id);
        ok('GET while building reports building, not HTML', building.status === 'building' && !building.html);
        ok('public payload hides HTML while building', dedupeJobs.publicJob(building).status === 'building' && dedupeJobs.publicJob(building).html === '');
        release({ ok: true, html: VALID_HTML, title: 'Shared balance', alt: 'A balanced scale', model: 'deepseek/deepseek-v4.1-flash-1214' });
        await tick(30);
        const ready = await dedupeJobs.get(id);
        ok('finished job becomes ready with HTML', ready.status === 'ready' && ready.html === VALID_HTML);
        ok('public payload exposes HTML only when ready', dedupeJobs.publicJob(ready).status === 'ready' && dedupeJobs.publicJob(ready).html === VALID_HTML);
        const cached = await dedupeJobs.start(spec);
        ok('a ready visual is reused from cache', cached.reused === 'ready' && cached.job.id === id);
        eq('cache reuse does not call the builder again', calls, 1);
        sub();

        // retry after failure
        dedupeJobs._resetForTests();
        let tries = 0;
        const retryJobs = createVisualJobs({
            builder: async () => {
                tries += 1;
                if (tries === 1) return { ok: false, error: 'builder crashed' };
                return { ok: true, html: VALID_HTML, title: 'Retry', alt: 'Retry' };
            }
        });
        retryJobs._resetForTests();
        const retrySpec = { kind: 'diagram', title: 'Retry me', brief: 'A retryable diagram brief that is long enough.', width: 480, height: 300 };
        const failedStart = await retryJobs.start(retrySpec);
        await tick(30);
        const failed = await retryJobs.get(failedStart.job.id);
        ok('a builder failure becomes a retryable error job', failed.status === 'error' && retryJobs.publicJob(failed).retryable === true, JSON.stringify(failed.status));
        const retried = await retryJobs.retry(failed.id);
        ok('retry returns the job to building immediately', retried.status === 'building');
        await tick(30);
        const fixed = await retryJobs.get(failed.id);
        ok('a retried job can become ready', fixed.status === 'ready' && fixed.html === VALID_HTML);
        eq('retry actually called the builder again', tries, 2);

        // Concurrent starts of the same spec must share one job even when the
        // database lookup is slow (the race that used to create two builds).
        let delayedBuilds = 0;
        let delayedInserts = 0;
        let releaseDelayed;
        const delayedGate = new Promise((resolve) => {
            releaseDelayed = resolve;
        });
        const delayedJobs = createVisualJobs({
            query: async (sql) => {
                const s = String(sql).toLowerCase();
                if (s.startsWith('select')) {
                    await tick(25);
                    return [];
                }
                if (s.startsWith('insert')) {
                    delayedInserts += 1;
                    return { affectedRows: 1 };
                }
                return { affectedRows: 1 };
            },
            builder: async () => {
                delayedBuilds += 1;
                return delayedGate;
            }
        });
        const raceSpec = { kind: 'diagram', title: 'Race', brief: 'Concurrent start race brief that is long enough.', width: 480, height: 300 };
        const [raceA, raceB] = await Promise.all([delayedJobs.start(raceSpec), delayedJobs.start(raceSpec)]);
        ok('concurrent starts for one spec share one job id', raceA.job.id === raceB.job.id, `${raceA.job.id} vs ${raceB.job.id}`);
        ok('the second concurrent start reports building reuse', raceB.reused === 'building');
        eq('concurrent starts call the builder once', delayedBuilds, 1);
        eq('concurrent starts insert one job row', delayedInserts, 1);
        releaseDelayed({ ok: true, html: VALID_HTML, title: 'Race', alt: 'Race' });
        await tick(30);
        const racedReady = await delayedJobs.get(raceA.job.id);
        ok('the shared job finishes ready', racedReady.status === 'ready' && racedReady.html === VALID_HTML);

        // Retry must restart a still-building (hung) job and ignore the old build.
        let hungTries = 0;
        let releaseHung;
        const hungGate = new Promise((resolve) => {
            releaseHung = resolve;
        });
        const hungJobs = createVisualJobs({
            builder: async () => {
                hungTries += 1;
                if (hungTries === 1) return hungGate;
                return { ok: true, html: VALID_HTML, title: 'Hung', alt: 'Hung' };
            }
        });
        const hungStart = await hungJobs.start({ kind: 'diagram', title: 'Hung', brief: 'A hung job that retry must restart cleanly.', width: 480, height: 300 });
        await tick(10);
        const restartedHung = await hungJobs.retry(hungStart.job.id);
        ok('retry returns a still-building job to building', restartedHung.status === 'building');
        await tick(10);
        eq('retry of a building job starts a new builder generation', hungTries, 2);
        await tick(30);
        const recoveredHung = await hungJobs.get(hungStart.job.id);
        ok('the restarted generation makes the job ready', recoveredHung.status === 'ready' && recoveredHung.html === VALID_HTML);
        releaseHung({ ok: false, error: 'late old failure' });
        await tick(30);
        const stillReady = await hungJobs.get(hungStart.job.id);
        ok('a late old builder result cannot overwrite the newer ready job', stillReady.status === 'ready' && stillReady.html === VALID_HTML);

        ok('cache keys distinguish answer-withholding specs', cacheKeyFor({ ...spec, leaksAnswer: true, cardAnswer: 'B' }, 'm') !== cacheKeyFor({ ...spec, leaksAnswer: false }, 'm'));
        ok('dimension clamping helper is exported', clampSpec({ width: 5, height: 9999 }).width === 280 && clampSpec({ width: 5, height: 9999 }).height === 760);
    }

    // ------------------------------------------------------- unit-pack persistence
    {
        const createUnitPack = require('./unit-pack');
        const store = new Map();
        const query = async (sql, params = []) => {
            const s = String(sql).toLowerCase().replace(/\s+/g, ' ').trim();
            if (s.startsWith('select id, skill_id, learner_level')) {
                const key = `${params[0]}|${params[1]}`;
                return store.has(key) ? [store.get(key)] : [];
            }
            if (s.startsWith('insert ignore into unit_packs')) {
                const key = `${params[0]}|${params[1]}`;
                if (!store.has(key)) {
                    store.set(key, {
                        id: 1,
                        skill_id: params[0],
                        learner_level: params[1],
                        lesson_md: params[2],
                        question_ids: params[3],
                        lesson_blocks: params[4]
                    });
                }
                return { affectedRows: 1 };
            }
            if (s.startsWith('update unit_packs')) {
                const key = `${params[1]}|${params[2]}`;
                const row = store.get(key) || { id: 1 };
                if (s.includes('lesson_md')) row.lesson_md = params[0];
                if (s.includes('lesson_blocks')) row.lesson_blocks = params[0];
                if (s.includes('question_ids')) row.question_ids = params[0];
                store.set(key, row);
                return { affectedRows: 1 };
            }
            return [];
        };
        let visualStarts = 0;
        const fakeVisualJobs = {
            start: async (spec) => {
                visualStarts += 1;
                return { job: { id: 'vis_lesson_1', status: 'building', ...spec }, reused: null };
            }
        };
        let streamRounds = 0;
        const agentStreamChat = async () => {
            streamRounds += 1;
            if (streamRounds === 1) {
                return {
                    content: '',
                    toolCalls: [
                        {
                            id: 'u1',
                            name: 'write_block',
                            arguments: JSON.stringify({ markdown: '## What this is\n\nA derivative is an instantaneous rate of change.' })
                        }
                    ],
                    finishReason: 'tool_calls'
                };
            }
            if (streamRounds === 2) {
                return {
                    content: '',
                    toolCalls: [
                        {
                            id: 'u2',
                            name: 'request_visual',
                            arguments: JSON.stringify({
                                kind: 'graph',
                                title: 'Slope as a limit',
                                brief: 'Plot a curve with a movable secant line showing the slope approaching the tangent. Let learners drag h toward zero.',
                                width: 560,
                                height: 360,
                                where: 'after_block',
                                after_block_id: 'b1'
                            })
                        },
                        {
                            id: 'u3',
                            name: 'write_block',
                            arguments: JSON.stringify({ markdown: '## The method\n\n1. Identify the exponent.\n2. Multiply by it.\n3. Drop it by one.' })
                        }
                    ],
                    finishReason: 'tool_calls'
                };
            }
            return { content: '', toolCalls: [], finishReason: 'stop' };
        };
        const pack = createUnitPack({
            query,
            log: { info() {}, warn() {} },
            clean: (t) => String(t || '').trim(),
            visualJobs: fakeVisualJobs,
            agentStreamChat
        });
        const events1 = [];
        const first = await pack.lesson({
            skillId: 77,
            learnerLevel: 0,
            title: 'The Derivative',
            onBlock: (b) => events1.push({ event: 'block', ...b }),
            onVisualEvent: (v) => events1.push({ event: 'visual', ...v })
        });
        ok('unit-pack tool lesson returns ordered blocks', first.ok && first.blocks.length === 3 && first.blocks[1].type === 'visual', JSON.stringify(first.blocks));
        ok('unit-pack stores the visual reference in lesson_blocks', String(store.get('77|0').lesson_blocks).includes('vis_lesson_1'));
        ok('unit-pack derives lesson_md from the blocks', /## What this is/.test(store.get('77|0').lesson_md) && /## The method/.test(store.get('77|0').lesson_md));
        ok('unit-pack lesson events place the visual after its block', events1.map((e) => e.event).join(',') === 'block,visual,block' && events1[1].afterId === 'b1', JSON.stringify(events1));
        eq('unit-pack started one visual job', visualStarts, 1);

        const events2 = [];
        const cached = await pack.lesson({
            skillId: 77,
            learnerLevel: 0,
            title: 'The Derivative',
            onDelta: (t) => events2.push({ event: 'delta', t }),
            onBlock: (b) => events2.push({ event: 'block', ...b }),
            onVisualEvent: (v) => events2.push({ event: 'visual', ...v })
        });
        ok('cached blocks are returned immediately from unit_packs', cached.cached === true && cached.blocks.length === 3, JSON.stringify({ cached: cached.cached, blocks: cached.blocks && cached.blocks.length }));
        ok('cached lesson re-emits blocks and visual placeholders without rebuilding', events2.map((e) => e.event).join(',') === 'block,visual,block' && events2[1].visualId === 'vis_lesson_1');
        ok('cached lesson does not call Haiku or the visual builder again', streamRounds === 3 && visualStarts === 1, `${streamRounds}/${visualStarts}`);
        ok('cached blocks do not fall back to legacy delta text', !events2.some((e) => e.event === 'delta'));

        // A lesson where Haiku forgot request_visual still gets one visual job.
        let zRounds = 0;
        let zStarts = 0;
        const zVisualJobs = {
            start: async (spec) => {
                zStarts += 1;
                return { job: { id: 'vis_zero_fallback', status: 'building', ...spec }, reused: null };
            }
        };
        const zeroPack = createUnitPack({
            query,
            log: { info() {}, warn() {} },
            clean: (t) => String(t || '').trim(),
            visualJobs: zVisualJobs,
            agentStreamChat: async () => {
                zRounds += 1;
                if (zRounds === 1) {
                    return {
                        content: '',
                        toolCalls: [{ id: 'z1', name: 'write_block', arguments: JSON.stringify({ markdown: '## Only text\n\nA lesson without a model-requested visual.' }) }],
                        finishReason: 'tool_calls'
                    };
                }
                return { content: '', toolCalls: [], finishReason: 'stop' };
            }
        });
        const zEvents = [];
        const zero = await zeroPack.lesson({
            skillId: 78,
            learnerLevel: 0,
            title: 'Only Text',
            onVisualEvent: (v) => zEvents.push(v)
        });
        ok('a lesson with zero model visuals starts a fallback visual job', zero.ok && zStarts === 1 && zero.blocks.some((b) => b.type === 'visual' && b.visualId === 'vis_zero_fallback'), JSON.stringify({ zStarts, blocks: zero.blocks }));
        ok('the fallback lesson visual is placed after the last block', zero.blocks.length === 2 && zero.blocks[1].afterId === zero.blocks[0].id && zEvents.length === 1 && zEvents[0].visualId === 'vis_zero_fallback' && zero.visuals.length === 1, JSON.stringify(zEvents));
        ok('the fallback lesson visual is persisted in lesson_blocks', String(store.get('78|0').lesson_blocks).includes('vis_zero_fallback'));
    }

    // ------------------------------------------------ schema/routes/frontend wiring
    {
        const schemaSrc = fs.readFileSync(path.join(__dirname, 'session-schema.js'), 'utf8');
        const routesSrc = fs.readFileSync(path.join(__dirname, 'session-routes.js'), 'utf8');
        const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
        const engineSrc = fs.readFileSync(path.join(__dirname, 'session-engine.js'), 'utf8');
        const htmlSrc = fs.readFileSync(path.join(__dirname, '..', 'veelearn-frontend', 'session.html'), 'utf8');
        const appSrc = fs.readFileSync(path.join(__dirname, '..', 'veelearn-frontend', 'session', 'session-app.js'), 'utf8');
        const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'veelearn-frontend', 'session.css'), 'utf8');
        const visualSrc = fs.readFileSync(path.join(__dirname, '..', 'veelearn-frontend', 'vee-visual.js'), 'utf8');
        const lessonSrc = fs.readFileSync(path.join(__dirname, '..', 'veelearn-frontend', 'vee-lesson.js'), 'utf8');
        ok('schema stores visual jobs', /CREATE TABLE IF NOT EXISTS visual_jobs/.test(schemaSrc));
        ok('schema adds lesson_blocks to unit_packs', /lesson_blocks LONGTEXT NULL/.test(schemaSrc) && /ALTER TABLE unit_packs ADD COLUMN IF NOT EXISTS lesson_blocks/.test(schemaSrc));
        ok('routes expose visual polling and retry', /async visual\(req, res\)/.test(routesSrc) && /async visualRetry\(req, res\)/.test(routesSrc));
        ok('server registers visual polling and retry routes', /\/api\/session\/:sessionId\/visual\/:visualId/.test(serverSrc) && /\/visual\/:visualId\/retry/.test(serverSrc));
        ok('teach SSE emits block_delta, block, visual and done', /send\('block_delta'/.test(routesSrc) && /send\('block'/.test(routesSrc) && /send\('visual'/.test(routesSrc) && /send\('done'/.test(routesSrc));
        ok('engine ask withholds visual answers on unanswered cards', /leaksAnswer: !askingFromLesson && !!onCard && !answeredCard/.test(engineSrc));
        ok('engine guarantees a visual when the learner asks to draw', /asksForDrawing/.test(engineSrc) && /draw fallback visual skipped/.test(engineSrc));
        ok(
            'session page loads VeeVisual, VeeFX and the Arena controller with bumped script versions',
            /vee-visual\.js\?v=1/.test(htmlSrc) &&
                /vee-lesson\.js\?v=5/.test(htmlSrc) &&
                /session\/vee-fx\.js\?v=1/.test(htmlSrc) &&
                /session\/arena\.js\?v=2/.test(htmlSrc) &&
                /session-app\.js\?v=34/.test(htmlSrc)
        );
        ok('VeeVisual renders a sandboxed srcdoc iframe with strict CSP', /setAttribute\('sandbox', 'allow-scripts'\)/.test(visualSrc) && /default-src 'none'/.test(visualSrc) && !/allow-same-origin/.test(visualSrc));
        ok('VeeVisual has loading, retry and fallback states', /vee-visual-retry/.test(visualSrc) && /vee-visual-fallback/.test(visualSrc) && /vee-visual-height/.test(visualSrc));
        ok('session styles respect reduced motion and mobile layout', /prefers-reduced-motion/.test(cssSrc) && /@media \(max-width: 640px\)/.test(cssSrc) && /\.vee-visual/.test(cssSrc));
        ok('lesson renderer exposes block rendering', /function renderBlock/.test(lessonSrc) && /renderBlock/.test(lessonSrc));
        ok('session app consumes block_delta/block/visual events', /event === 'block_delta' \|\| event === 'block' \|\| event === 'visual'/.test(appSrc));
        ok('session app surfaces SSE error events and authored diagram fallback', /event === 'error'/.test(appSrc) && /authoredFallbackDiagram/.test(appSrc) && /inPlace/.test(appSrc));
        ok('practice start waits for lesson text, not visual polling', /await streamTeach\(el\('sx-intro-text'\), \{ fresh: taught \}\)/.test(appSrc) && /stream\.hasContent\(\)/.test(appSrc));
    }

    // visual routes: ownership, polling payload and retry
    {
        const createSessionRoutes = require('./session-routes');
        const visualJob = { id: 'vis_route_1', status: 'building', kind: 'diagram', title: 'T', width: 480, height: 300, alt: 'A' };
        const fakeVisualJobs = {
            get: async (id) => (id === 'vis_route_1' ? visualJob : null),
            retry: async (id) => (id === 'vis_route_1' ? { ...visualJob, status: 'building' } : null),
            publicJob: (job) => ({
                visualId: job.id,
                id: job.id,
                status: job.status,
                kind: job.kind,
                title: job.title,
                width: job.width,
                height: job.height,
                alt: job.alt,
                html: job.status === 'ready' ? job.html || '' : '',
                error: '',
                retryable: false
            })
        };
        const routes = createSessionRoutes({
            query: async (sql, params = []) => {
                if (/from sessions where id = \? and user_id = \?/i.test(sql)) {
                    return Number(params[0]) === 700 && Number(params[1]) === 3 ? [{ id: 700 }] : [];
                }
                return [];
            },
            apiResponse: (res, status, message, data) => {
                res.out = { status, message, data };
                return res.out;
            },
            qbank: {
                getRaw: async () => null,
                getSkill: async () => null,
                toCard: (r) => r,
                hintFor: () => '',
                pick: async () => null,
                pickUnserved: async () => null,
                listSkills: async () => [],
                whyFor: () => '',
                solutionFor: (r) => ({ steps: [], answer: r.answer })
            },
            chat: async () => '',
            visualJobs: fakeVisualJobs
        });
        const res = {};
        await routes.visual({ user: { id: 3 }, params: { sessionId: 700, visualId: 'vis_route_1' } }, res);
        ok('visual GET returns the job for the session owner', res.out && res.out.status === 200 && res.out.data.visual.visualId === 'vis_route_1');
        const res2 = {};
        await routes.visual({ user: { id: 4 }, params: { sessionId: 700, visualId: 'vis_route_1' } }, res2);
        ok('visual GET rejects another learner session', res2.out && res2.out.status === 404);
        const res3 = {};
        await routes.visual({ user: { id: 3 }, params: { sessionId: 700, visualId: 'bad!' } }, res3);
        ok('visual GET rejects malformed visual ids', res3.out && res3.out.status === 400);
        const res4 = {};
        await routes.visualRetry({ user: { id: 3 }, params: { sessionId: 700, visualId: 'vis_route_1' } }, res4);
        ok('visual retry returns the restarted job', res4.out && res4.out.status === 200 && res4.out.data.visual.status === 'building');
    }

    // VeeVisual srcdoc helper with a tiny DOM stub
    {
        const previousWindow = global.window;
        const previousDocument = global.document;
        global.window = { addEventListener() {} };
        global.document = { createElement() { return { setAttribute() {}, addEventListener() {}, appendChild() {}, style: { setProperty() {} }, classList: { add() {}, remove() {} } }; } };
        delete require.cache[require.resolve('../veelearn-frontend/vee-visual.js')];
        require('../veelearn-frontend/vee-visual.js');
        const doc = global.window.VeeVisual.buildSrcdoc(VALID_HTML);
        ok('VeeVisual injects the CSP meta first in head', /<head[^>]*><meta http-equiv="Content-Security-Policy"/.test(doc));
        ok('VeeVisual CSP blocks network and frames', /connect-src 'none'/.test(doc) && /frame-src 'none'/.test(doc) && /default-src 'none'/.test(doc));
        ok('VeeVisual injects its own height reporter before </body>', /parent\.postMessage\(\{type:"vee-visual-height"/.test(doc) && doc.indexOf('vee-visual-height') < doc.lastIndexOf('</body>'));
        ok('VeeVisual keeps generated HTML out of the parent DOM', !/inne(?:rHTML|rHTML)|insertAdjacentHTML/.test(fs.readFileSync(path.join(__dirname, '..', 'veelearn-frontend', 'vee-visual.js'), 'utf8')));
        global.window = previousWindow;
        global.document = previousDocument;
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
