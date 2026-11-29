'use strict';

/**
 * Every AI call goes through Hack Club AI
 * (https://ai.hackclub.com/proxy/v1/chat/completions), the same client the
 * notes → master-course pipeline already uses (`./hackclub-ai.js`): one key,
 * `file` parts for PDFs, JSON forced when the caller asks for it.
 *
 * Hack Club serves Claude Haiku 5.5 first and gpt-6-luna second. Only when both
 * fail does the chain move to OpenRouter (`OPENROUTER_MODEL`, default
 * `particle-ai/particle-1:free`), which rotates through the comma-separated
 * `OPENROUTER_API_KEYS` list, so one rate-limited key does not end the turn.
 *
 * It exposes one shape — `aiChatCompletion(messages, opts) -> string` — and a
 * streaming variant that reads the proxy's OpenAI-compatible SSE frames; when
 * the stream cannot start, the one-shot call (and therefore the whole chain) is
 * replayed as a single delta, so a streaming endpoint reaches the fallback too.
 * The tutor, editor help, simulator help, session AI and calendar parsing all
 * receive these functions as parameters, so every caller shares one chain. Error
 * codes are generic (`AI_RATE_LIMITED`, ...) and map onto the 429 / 503 / 504
 * responses the handlers already send.
 *
 * Callers that want structured output pass `{ jsonMust: true }`; the default is
 * prose, because forcing JSON on the tutor would break its reply.
 */

const axios = require('axios');
const hackclub = require('./hackclub-ai');

const HACKCLUB_URL = 'https://ai.hackclub.com/proxy/v1/chat/completions';

/**
 * The lead model, matching `./hackclub-ai.js`: Claude Haiku 5.5, then luna, and
 * then OpenRouter's default free model. Standard ids only (never `:nitro`, which
 * routes to the expensive providers).
 */
const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5';
const DEFAULT_TIMEOUT_MS = 60000;
const MAX_RETRY_DELAY_MS = 800;

function sanitizeModelId(m) {
    if (typeof m !== 'string') return '';
    return m
        .trim()
        .replace(/^["']+|["']+$/g, '')
        .replace(/\s+/g, '');
}

/** Configured provider keys, Hack Club first; callers only check `.length`. */
function getAiKeys() {
    const key = hackclub.getHackClubKey();
    if (key) return [key];
    return hackclub.getOpenRouterKeys();
}

/** Model order: explicit ask → env → haiku → any fallbacks in env. */
function getModelCandidates(opts = {}) {
    const list = [];
    const push = (m) => {
        const v = sanitizeModelId(m);
        if (v && !list.includes(v)) list.push(v);
    };
    push(opts.model);
    push(process.env.HACKCLUBAI_MODEL);
    push(DEFAULT_MODEL);
    for (const m of String(process.env.HACKCLUBAI_FALLBACK_MODELS || '').split(',')) push(m);
    for (const m of hackclub.DEFAULT_FALLBACK_MODELS || []) push(m);
    return list;
}

/** Provider error codes → the codes the handlers already branch on. */
function adaptError(e) {
    const code = String((e && e.code) || '');
    const status = e && e.status;
    const err = new Error((e && e.message) || 'AI request failed');
    if (code === 'HACKCLUB_NOT_CONFIGURED' || code === 'OPENROUTER_NOT_CONFIGURED') {
        err.code = 'AI_NOT_CONFIGURED';
        return err;
    }
    if (code === 'HACKCLUB_RATE_LIMITED' || code === 'OPENROUTER_RATE_LIMITED' || status === 429) {
        err.code = 'AI_RATE_LIMITED';
        err.status = 429;
        return err;
    }
    if (code === 'HACKCLUB_TIMEOUT' || code === 'OPENROUTER_TIMEOUT' || code === 'ECONNABORTED') {
        err.code = 'AI_TIMEOUT';
        err.status = 504;
        return err;
    }
    if (code === 'HACKCLUB_EMPTY' || code === 'OPENROUTER_EMPTY') {
        err.code = 'AI_MODEL_UNAVAILABLE';
        err.status = 502;
        return err;
    }
    if (
        status === 400 ||
        status === 404 ||
        code === 'HACKCLUB_ERROR' ||
        code === 'OPENROUTER_ERROR' ||
        code === 'OPENROUTER_KEY_REJECTED'
    ) {
        err.code = 'AI_MODEL_UNAVAILABLE';
        err.status = status || 502;
        return err;
    }
    err.code = 'AI_ERROR';
    err.status = status || 502;
    return err;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Chat completion. Returns the reply text, exactly like the old single-provider
 * client did, so no caller has to change.
 *
 * @param {Array<{role: string, content: any}>} messages
 * @param {{ model?: string, temperature?: number, max_tokens?: number,
 *           budgetMs?: number, timeoutMs?: number, jsonMust?: boolean,
 *           stop?: string[] }} [opts] `stop` reaches OpenRouter only; the
 *           Hack Club proxy ignores it.
 * @returns {Promise<string>}
 */
async function aiChatCompletion(messages, opts = {}) {
    if (!hackclub.getHackClubKey() && !hackclub.getOpenRouterKeys().length) {
        const err = new Error('AI is not configured (HACKCLUBAI_KEY or OPENROUTER_API_KEYS)');
        err.code = 'AI_NOT_CONFIGURED';
        throw err;
    }

    const timeoutMs = Number(opts.timeoutMs) || Number(opts.budgetMs) || DEFAULT_TIMEOUT_MS;

    // The chain (haiku → luna → OpenRouter) lives in hackclub-ai.js so the notes
    // pipeline and this client walk exactly the same list.
    try {
        const out = await hackclub.hackClubChatCompletion(messages, {
            model: opts.model,
            temperature: opts.temperature ?? 0.35,
            max_tokens: opts.max_tokens ?? 1024,
            timeoutMs,
            jsonMust: opts.jsonMust === true,
            fileContext: opts.fileContext,
            reasoning: opts.reasoning,
            // Forwarded field by field, so a new option has to be added here or
            // it silently never reaches the provider.
            stop: opts.stop,
            onModel: opts.onModel
        });
        const content = typeof out === 'string' ? out : out && out.content;
        if (typeof content === 'string' && content.trim()) return content.trim();
        throw Object.assign(new Error('AI returned an empty response'), { code: 'HACKCLUB_EMPTY' });
    } catch (e) {
        throw adaptError(e);
    }
}

/**
 * Streaming completion. The Hack Club proxy is OpenAI-compatible, so this reads
 * the same SSE frames the old client did; if the proxy answers with plain JSON
 * (or no deltas at all) the one-shot call is replayed as a single delta, which
 * keeps streaming endpoints working rather than failing.
 *
 * With no Hack Club key the stream is skipped and the one-shot call goes
 * straight to OpenRouter.
 *
 * @param {Array<{role: string, content: any}>} messages
 * @param {{ onDelta?: (chunk: string) => void }} [opts]
 * @returns {Promise<string>} full content
 */
async function aiChatCompletionStream(messages, opts = {}) {
    const key = hackclub.getHackClubKey();
    if (!key && !hackclub.getOpenRouterKeys().length) {
        const err = new Error('AI is not configured (HACKCLUBAI_KEY or OPENROUTER_API_KEYS)');
        err.code = 'AI_NOT_CONFIGURED';
        throw err;
    }

    const onDelta = typeof opts.onDelta === 'function' ? opts.onDelta : null;

    // Stream from Hack Club when it has a key. A stream failure (rate limit,
    // exhausted balance, 5xx, timeout) falls through to the one-shot call, which
    // walks haiku → luna → OpenRouter instead of ending the turn with an error.
    if (key) {
        const model = getModelCandidates(opts)[0];
        const packed = hackclub.toHackClubMessages(messages, { jsonMust: opts.jsonMust === true });
        const timeoutMs = Number(opts.timeoutMs) || Number(opts.budgetMs) || DEFAULT_TIMEOUT_MS;

        try {
            const body = {
                model,
                messages: packed.messages,
                temperature: opts.temperature ?? 0.35,
                max_tokens: opts.max_tokens ?? 1024,
                stream: true
            };
            // A reasoning model thinks before it writes, and none of that thinking
            // is content: the stream stays silent for a minute and then the whole
            // reply lands at once. Haiku and luna are asked for effort none.
            const reasoning = hackclub.reasoningFor(model, opts.reasoning);
            if (reasoning) body.reasoning = reasoning;
            const res = await axios.post(
                HACKCLUB_URL,
                body,
                {
                    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                    timeout: timeoutMs,
                    responseType: 'stream',
                    validateStatus: () => true,
                    maxBodyLength: Infinity,
                    maxContentLength: Infinity
                }
            );

            if (res.status === 429) {
                const err = new Error('Hack Club AI rate limited');
                err.code = 'HACKCLUB_RATE_LIMITED';
                throw err;
            }
            if (res.status < 200 || res.status >= 300) {
                try {
                    res.data.destroy?.();
                } catch (_) {
                    /* ignore */
                }
                const err = new Error('Hack Club AI HTTP ' + res.status);
                err.code = 'HACKCLUB_ERROR';
                err.status = res.status;
                throw err;
            }

            let full = '';
            let buffer = '';
            await new Promise((resolve, reject) => {
                res.data.on('data', (chunk) => {
                    buffer += chunk.toString('utf8');
                    const parts = buffer.split('\n');
                    buffer = parts.pop() || '';
                    for (const line of parts) {
                        const trimmed = line.trim();
                        if (!trimmed || trimmed.startsWith(':')) continue;
                        if (!trimmed.startsWith('data:')) continue;
                        const payload = trimmed.slice(5).trim();
                        if (payload === '[DONE]') continue;
                        try {
                            const json = JSON.parse(payload);
                            const delta = json?.choices?.[0]?.delta?.content ?? json?.choices?.[0]?.message?.content;
                            if (typeof delta === 'string' && delta) {
                                full += delta;
                                if (onDelta) {
                                    try {
                                        onDelta(delta);
                                    } catch (_) {
                                        /* the caller's writer failed; keep reading */
                                    }
                                }
                            }
                        } catch (_) {
                            /* not a JSON frame */
                        }
                    }
                });
                res.data.on('end', resolve);
                res.data.on('error', reject);
            });

            if (full.trim()) return full.trim();
        } catch (e) {
            console.warn('[ai] stream unavailable, replaying one-shot:', e.code || e.message);
            await sleep(MAX_RETRY_DELAY_MS);
        }
    }

    // No usable stream: replay the one-shot answer so the endpoint still works
    // through the full chain, including the OpenRouter fallback.
    const text = await aiChatCompletion(messages, opts);
    if (onDelta && text) {
        try {
            onDelta(text);
        } catch (_) {
            /* ignore */
        }
    }
    return text;
}

module.exports = {
    DEFAULT_MODEL,
    getModelCandidates,
    getAiKeys,
    aiChatCompletion,
    aiChatCompletionStream,
    sanitizeModelId
};
