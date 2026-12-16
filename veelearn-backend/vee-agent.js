'use strict';

/**
 * Haiku's teaching loop. The model gets two tools — write_block and
 * request_visual — and never prints lesson content or visual code directly.
 * Visual requests return immediately while a DeepSeek builder works in the
 * background, so Haiku keeps teaching with write_block in the same loop.
 */

const llmRaw = require('./llm-raw');
const tools = require('./vee-tools');

const HAIKU_MODEL = process.env.VEELEARN_LESSON_MODEL || 'anthropic/claude-haiku-5.5';
const HAIKU_FALLBACKS = ['openai/gpt-6-luna'];
const HAIKU_REASONING = /^(openai\/gpt-6-luna|anthropic\/claude-haiku)/i.test(HAIKU_MODEL) ? { effort: 'none' } : null;

function safeCall(fn, payload) {
    if (typeof fn !== 'function') return;
    try {
        fn(payload);
    } catch (_) {
        /* UI callbacks never break the teaching loop */
    }
}

async function runVeeAgent({
    messages,
    maxVisuals = 3,
    maxRounds = 24,
    budgetMs = 180000,
    model = HAIKU_MODEL,
    fallbackModels = HAIKU_FALLBACKS,
    temperature = 0.4,
    maxTokens = 4096,
    onBlock,
    onBlockDelta,
    onVisual,
    onVisualEvent,
    streamChat = llmRaw.streamChat,
    log
} = {}) {
    const convo = (Array.isArray(messages) ? messages : []).map((m) => ({ ...m }));
    const blocks = [];
    const visuals = [];
    const existingIds = new Set();
    const deltaSent = new Map();
    const started = Date.now();
    let seq = 0;
    let visualSeq = 0;
    let rounds = 0;
    let emptyRetries = 0;

    const nextBlockId = () => {
        seq += 1;
        return `b${seq}`;
    };
    const afterIdNow = () => (blocks.length ? blocks[blocks.length - 1].id : null);

    const insertAt = (block, where, afterBlockId) => {
        if (where === 'after_block' && afterBlockId) {
            const at = blocks.findIndex((b) => b.id === afterBlockId);
            if (at >= 0) {
                blocks.splice(at + 1, 0, block);
                existingIds.add(block.id);
                return afterBlockId;
            }
        }
        const after = afterIdNow();
        blocks.push(block);
        existingIds.add(block.id);
        return after;
    };

    let lastError = null;
    for (let round = 0; round < maxRounds; round += 1) {
        if (Date.now() - started > budgetMs) {
            lastError = Object.assign(new Error('Teaching turn ran out of time'), { code: 'AGENT_BUDGET' });
            break;
        }
        rounds += 1;
        const remaining = Math.max(10000, budgetMs - (Date.now() - started));
        let res;
        try {
            res = await streamChat({
                messages: convo,
                model,
                fallbackModels,
                tools: tools.TOOLS,
                toolChoice: 'auto',
                temperature,
                maxTokens,
                timeoutMs: Math.min(90000, remaining),
                reasoning: HAIKU_REASONING || undefined,
                onContentDelta: () => {
                    // Assistant prose is never learner-visible: Haiku writes
                    // through write_block only.
                },
                onToolCallDelta: (ev) => {
                    if (!ev || !/^write_block\b/.test(String(ev.name || ''))) return;
                    const text = tools.partialJsonStringField(ev.argumentsSoFar, 'markdown');
                    if (!text) return;
                    const callId = `${round}:${ev.index}`;
                    if (!deltaSent.has(callId)) deltaSent.set(callId, 0);
                    const sent = deltaSent.get(callId);
                    if (text.length <= sent) return;
                    deltaSent.set(callId, text.length);
                    safeCall(onBlockDelta, { callId, text });
                }
            });
        } catch (e) {
            lastError = e;
            if (log && log.warn) log.warn(`[vee-agent] round ${round + 1} failed: ${e.message}`);
            break;
        }

        const toolCalls = Array.isArray(res.toolCalls) ? res.toolCalls : [];
        if (!toolCalls.length) {
            // Plain text is not allowed to reach the page. Retry once if nothing
            // has been written yet; otherwise the model has finished.
            if (!blocks.length && emptyRetries < 1) {
                emptyRetries += 1;
                if (res.content) convo.push({ role: 'assistant', content: res.content });
                convo.push({
                    role: 'user',
                    content:
                        'Your reply did not call a tool. Nothing you type in plain text is shown to the learner. Use write_block for every learner-visible block and request_visual for any picture/simulation. Start now.'
                });
                continue;
            }
            break;
        }

        convo.push({
            role: 'assistant',
            content: res.content || '',
            tool_calls: toolCalls.map((call) => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: call.arguments || '{}' }
            }))
        });

        let didWork = false;
        for (let i = 0; i < toolCalls.length; i += 1) {
            const call = toolCalls[i];
            const callId = `${round}:${i}`;
            const args = tools.parseArgs(call.arguments);
            let result;

            if (call.name === 'write_block') {
                const clean = tools.cleanWriteArgs(args, { existingIds });
                if (clean.error) {
                    result = { ok: false, error: clean.error };
                } else if (clean.mode === 'replace') {
                    const at = blocks.findIndex((b) => b.id === clean.id && b.type === 'markdown');
                    if (at < 0) {
                        result = { ok: false, error: `Block ${clean.id} is not a replaceable writing block.` };
                    } else {
                        blocks[at].markdown = clean.markdown;
                        result = { ok: true, blockId: clean.id, replaced: true };
                        safeCall(onBlock, {
                            id: clean.id,
                            callId,
                            markdown: clean.markdown,
                            mode: 'replace',
                            afterId: null
                        });
                        didWork = true;
                    }
                } else {
                    if (blocks.length >= tools.MAX_BLOCKS) {
                        result = { ok: false, error: 'Too many blocks in one turn. Finish the lesson with what you have.' };
                    } else {
                        const id = nextBlockId();
                        blocks.push({ id, type: 'markdown', markdown: clean.markdown });
                        existingIds.add(id);
                        const afterId = blocks.length > 1 ? blocks[blocks.length - 2].id : null;
                        result = { ok: true, blockId: id };
                        safeCall(onBlock, {
                            id,
                            callId,
                            markdown: clean.markdown,
                            mode: 'append',
                            afterId
                        });
                        didWork = true;
                    }
                }
            } else if (call.name === 'request_visual') {
                const clean = tools.cleanVisualArgs(args);
                if (clean.error) {
                    result = { ok: false, error: clean.error };
                } else if (visuals.length >= maxVisuals) {
                    result = {
                        ok: false,
                        error: `Visual limit reached (${maxVisuals}) for this turn. Continue teaching with write_block.`
                    };
                } else if (typeof onVisual !== 'function') {
                    result = { ok: false, error: 'The visual builder is not available right now. Continue teaching with write_block.' };
                } else {
                    const id = `v${++seq}`;
                    let made = null;
                    try {
                        made = await onVisual(clean, {
                            blocks: blocks.map((b) => ({ id: b.id, type: b.type }))
                        });
                    } catch (e) {
                        result = { ok: false, error: `Could not start the visual builder: ${e.message}` };
                    }
                    if (made && made.id) {
                        const visualBlock = {
                            id,
                            type: 'visual',
                            visualId: made.id,
                            kind: clean.kind,
                            title: clean.title,
                            width: clean.width,
                            height: clean.height,
                            alt: clean.alt,
                            afterId: null
                        };
                        visualBlock.afterId = insertAt(visualBlock, clean.where, clean.afterBlockId);
                        const afterId = visualBlock.afterId;
                        const visual = {
                            id,
                            visualId: made.id,
                            kind: clean.kind,
                            title: clean.title,
                            width: clean.width,
                            height: clean.height,
                            alt: clean.alt,
                            where: clean.where,
                            afterId
                        };
                        visuals.push(visual);
                        result = {
                            ok: true,
                            visualId: made.id,
                            status: made.status || 'building',
                            width: clean.width,
                            height: clean.height,
                            message: 'The loading placeholder is on the page. Continue teaching now; do not wait for it.'
                        };
                        safeCall(onVisualEvent, visual);
                        didWork = true;
                    } else if (!result) {
                        result = { ok: false, error: 'The visual builder did not start. Continue teaching with write_block.' };
                    }
                }
            } else {
                result = { ok: false, error: `Unknown tool: ${call.name}` };
            }

            convo.push({
                role: 'tool',
                tool_call_id: call.id,
                name: call.name,
                content: JSON.stringify(result)
            });
        }

        if (!didWork && !blocks.length) {
            // Tool errors only: give the model one correction turn if time remains.
            if (round >= 2) break;
        }
    }

    return {
        ok: blocks.length > 0,
        blocks,
        visuals,
        text: tools.blocksToMarkdown(blocks),
        rounds,
        model,
        error: lastError ? lastError.message : null
    };
}

module.exports = {
    runVeeAgent,
    HAIKU_MODEL,
    HAIKU_FALLBACKS,
    HAIKU_REASONING
};
