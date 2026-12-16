'use strict';

/**
 * Raw OpenAI-compatible chat client for tool calling.
 *
 * The older `hackclub-ai.js` client packs a whole conversation into one user
 * message, which is right for prose pipelines and wrong for tools: tool calls
 * need the real `system / user / assistant / tool` roles, `tools` in the body,
 * and token-by-token `tool_calls` deltas. This module keeps the same provider
 * keys and model rules, and posts the raw body to Hack Club AI first, then to
 * OpenRouter with key rotation if Hack Club cannot answer.
 */

const axios = require('axios');
const hackclub = require('./hackclub-ai');

const HACKCLUB_URL = 'https://ai.hackclub.com/proxy/v1/chat/completions';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_TIMEOUT_MS = 180000;

function modelList(model, fallbackModels) {
    const out = [];
    const push = (m) => {
        const v = String(m || '').trim();
        if (v && !out.includes(v)) out.push(v);
    };
    push(model);
    for (const m of Array.isArray(fallbackModels) ? fallbackModels : []) push(m);
    return out;
}

function providerError(message, code, status) {
    return Object.assign(new Error(message), { code, status });
}

function contentText(content) {
    if (content == null) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (typeof part === 'string') return part;
                if (part && typeof part.text === 'string') return part.text;
                return '';
            })
            .join('');
    }
    return '';
}

function buildBody({ model, messages, tools, toolChoice, temperature, maxTokens, stream, reasoning }) {
    const body = {
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream
    };
    if (Array.isArray(tools) && tools.length) {
        // `tool_choice: "none"` is a request to disable tools (e.g. title calls),
        // so only send it when tools are actually present.
        body.tools = tools;
        if (toolChoice) body.tool_choice = toolChoice;
    }
    const effort = reasoning === undefined ? hackclub.reasoningFor(model) : reasoning;
    if (effort) body.reasoning = effort;
    return body;
}

function toolCallState() {
    return { byIndex: new Map(), nextIndex: 0 };
}

function mergeToolCallDelta(state, tc, opts = {}) {
    if (!tc || typeof tc !== 'object') return null;
    const rawIndex = tc.index != null ? tc.index : tc.id ? state.nextIndex++ : 0;
    const index = Number.isFinite(Number(rawIndex)) ? Number(rawIndex) : 0;
    let entry = state.byIndex.get(index);
    if (!entry) {
        entry = { index, id: '', name: '', arguments: '' };
        state.byIndex.set(index, entry);
    }
    if (tc.id) entry.id = String(tc.id);
    const fn = tc.function || tc;
    const nameDelta = typeof fn.name === 'string' ? fn.name : '';
    const argDelta = typeof fn.arguments === 'string' ? fn.arguments : '';
    if (nameDelta) entry.name += nameDelta;
    if (argDelta) entry.arguments += argDelta;
    if (opts.onDelta) {
        opts.onDelta({
            index,
            callId: entry.id || `call_${index}`,
            id: entry.id,
            name: entry.name,
            nameDelta,
            argumentsDelta: argDelta,
            argumentsSoFar: entry.arguments
        });
    }
    return entry;
}

function handleChunk(data, state, acc, opts) {
    if (!data || typeof data !== 'object') return;
    if (data.error) {
        const message = data.error.message || data.error || 'AI provider error';
        throw providerError(String(message), 'RAW_PROVIDER_ERROR', 502);
    }
    const choice = Array.isArray(data.choices) ? data.choices[0] : null;
    if (!choice) return;
    const msg = choice.delta || choice.message || {};
    if (choice.finish_reason) acc.finishReason = choice.finish_reason;
    const piece = contentText(msg.content);
    if (piece) {
        acc.content += piece;
        if (opts.onContentDelta) opts.onContentDelta(piece, acc.content);
    }
    if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
            mergeToolCallDelta(state, tc, { onDelta: opts.onToolCallDelta });
        }
    } else if (msg.function_call && typeof msg.function_call === 'object') {
        mergeToolCallDelta(
            state,
            { index: 0, function: msg.function_call },
            { onDelta: opts.onToolCallDelta }
        );
    }
}

function finalizeToolCalls(state) {
    return [...state.byIndex.values()]
        .sort((a, b) => a.index - b.index)
        .map((entry, n) => ({
            id: entry.id || `call_${entry.index}_${n}`,
            name: entry.name,
            arguments: entry.arguments
        }))
        .filter((call) => call.name);
}

/**
 * Parse one response stream and return the assistant message. The SSE parser
 * accepts frames split across TCP chunks and plain JSON responses (some
 * providers ignore `stream: true` for short replies).
 */
function readStreamResponse(res, opts) {
    return new Promise((resolve, reject) => {
        const stream = res.data;
        const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
        const isSse = contentType.includes('text/event-stream');
        let buffer = '';
        let raw = '';
        let settled = false;
        const state = toolCallState();
        const acc = { content: '', finishReason: null };

        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };

        function handleSseLine(line) {
            const trimmed = String(line || '').trim();
            if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) return;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === '[DONE]') return;
            let parsed;
            try {
                parsed = JSON.parse(payload);
            } catch (_) {
                return;
            }
            handleChunk(parsed, state, acc, opts);
            if (Array.isArray(parsed.choices) && parsed.choices[0] && parsed.choices[0].finish_reason) {
                acc.finishReason = parsed.choices[0].finish_reason;
            }
        }

        function flushBuffer() {
            if (!buffer) return;
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) handleSseLine(line);
        }

        stream.on('data', (chunk) => {
            const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
            if (isSse) {
                buffer += text;
                try {
                    flushBuffer();
                } catch (e) {
                    try {
                        stream.destroy?.();
                    } catch (_) {}
                    finish(reject, e);
                }
            } else {
                raw += text;
            }
        });

        stream.on('end', () => {
            if (settled) return;
            try {
                if (isSse) {
                    if (buffer) handleSseLine(buffer);
                } else {
                    const text = raw.trim();
                    if (text) {
                        let data;
                        try {
                            data = JSON.parse(text);
                        } catch (_) {
                            // A proxy can send SSE bytes with a plain content type.
                            for (const line of text.split(/\r?\n/)) handleSseLine(line);
                            data = null;
                        }
                        if (data) handleChunk(data, state, acc, opts);
                    }
                }
                resolve({
                    content: acc.content,
                    toolCalls: finalizeToolCalls(state),
                    finishReason: acc.finishReason,
                    model: opts.model,
                    provider: opts.provider
                });
            } catch (e) {
                finish(reject, e);
            }
        });

        stream.on('error', (err) => {
            finish(reject, providerError(err.message || 'AI stream failed', 'RAW_STREAM_ERROR', 502));
        });
    });
}

async function requestOnce({ provider, key, model, body, timeoutMs, onContentDelta, onToolCallDelta }) {
    const url = provider === 'openrouter' ? OPENROUTER_URL : HACKCLUB_URL;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(5000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    try {
        const res = await axios.post(url, body, {
            headers: {
                Authorization: `Bearer ${key}`,
                'Content-Type': 'application/json'
            },
            timeout: timeoutMs,
            responseType: 'stream',
            validateStatus: () => true,
            maxBodyLength: Infinity,
            maxContentLength: Infinity,
            signal: controller.signal
        });

        if (res.status < 200 || res.status >= 300) {
            let detail = '';
            try {
                const chunks = [];
                for await (const chunk of res.data) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
                detail = Buffer.concat(chunks).toString('utf8').slice(0, 600);
            } catch (_) {
                detail = '';
            }
            let message = `AI provider HTTP ${res.status}`;
            try {
                const parsed = JSON.parse(detail);
                message = parsed?.error?.message || parsed?.message || message;
            } catch (_) {}
            const code =
                res.status === 429
                    ? 'RAW_RATE_LIMITED'
                    : res.status === 408 || res.status === 504
                      ? 'RAW_TIMEOUT'
                      : 'RAW_HTTP_ERROR';
            throw providerError(String(message), code, res.status);
        }

        return await readStreamResponse(res, {
            onContentDelta,
            onToolCallDelta,
            model,
            provider
        });
    } catch (e) {
        if (e && (e.name === 'CanceledError' || e.code === 'ERR_CANCELED' || e.code === 'ECONNABORTED')) {
            throw providerError('AI request timed out', 'RAW_TIMEOUT', 504);
        }
        throw e;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Stream one tool-capable chat completion. Returns content, assembled
 * tool_calls and finish_reason. Both `onContentDelta` and `onToolCallDelta`
 * are optional and never throw into the network loop.
 */
async function streamChat(options = {}) {
    const {
        messages,
        model,
        fallbackModels = [],
        tools,
        toolChoice,
        temperature = 0.4,
        maxTokens = 8192,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        reasoning,
        onContentDelta,
        onToolCallDelta
    } = options;

    const safe = {
        onContentDelta: typeof onContentDelta === 'function' ? (d, all) => { try { onContentDelta(d, all); } catch (_) {} } : null,
        onToolCallDelta: typeof onToolCallDelta === 'function' ? (ev) => { try { onToolCallDelta(ev); } catch (_) {} } : null
    };

    const hackModels = modelList(model || hackclub.getHackClubModel(), fallbackModels);
    const openModels = modelList(model || hackclub.getOpenRouterModel(), []);
    let lastError = null;

    const hcKey = hackclub.getHackClubKey();
    if (hcKey) {
        for (const candidate of hackModels) {
            const body = buildBody({
                model: candidate,
                messages,
                tools,
                toolChoice,
                temperature,
                maxTokens,
                stream: true,
                reasoning
            });
            try {
                return await requestOnce({
                    provider: 'hackclub',
                    key: hcKey,
                    model: candidate,
                    body,
                    timeoutMs,
                    onContentDelta: safe.onContentDelta,
                    onToolCallDelta: safe.onToolCallDelta
                });
            } catch (e) {
                lastError = e;
                if (e && e.code === 'RAW_RATE_LIMITED') break;
                if (e && e.status === 401) break;
            }
        }
    }

    const keys = hackclub.getOpenRouterKeys();
    for (const candidate of openModels) {
        for (const key of keys) {
            const body = buildBody({
                model: candidate,
                messages,
                tools,
                toolChoice,
                temperature,
                maxTokens,
                stream: true,
                reasoning
            });
            try {
                return await requestOnce({
                    provider: 'openrouter',
                    key,
                    model: candidate,
                    body,
                    timeoutMs,
                    onContentDelta: safe.onContentDelta,
                    onToolCallDelta: safe.onToolCallDelta
                });
            } catch (e) {
                lastError = e;
                if (e && e.status === 400) break;
            }
        }
    }

    throw lastError || providerError('AI is not configured (HACKCLUBAI_KEY or OPENROUTER_API_KEYS)', 'RAW_NOT_CONFIGURED', 503);
}

module.exports = {
    streamChat,
    buildBody,
    HACKCLUB_URL,
    OPENROUTER_URL,
    DEFAULT_TIMEOUT_MS
};
