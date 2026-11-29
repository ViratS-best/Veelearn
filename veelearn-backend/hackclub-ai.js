const axios = require('axios');

const HACKCLUB_URL = 'https://ai.hackclub.com/proxy/v1/chat/completions';
/**
 * Hack Club's part of the chain, exactly: Claude Haiku 5.5 first, then
 * gpt-6-luna. Haiku is fast and cheap and can be asked for no reasoning, so a
 * turn writes its answer instead of thinking silently for a minute first.
 * Standard ids only — never a `:nitro` variant, which routes to expensive
 * providers.
 */
const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5';
const DEFAULT_JSON_MODEL = DEFAULT_MODEL;
/** The last Hack Club model. If it fails too, the call moves to OpenRouter. */
const DEFAULT_FALLBACK_MODELS = ['openai/gpt-6-luna'];
/**
 * The separate fallback provider. Hack Club is tried first with the two models
 * above; only when both fail (rate limit, exhausted balance, timeout, empty
 * reply, or no key) does the call move to OpenRouter. `OPENROUTER_API_KEYS` is a
 * comma-separated list: a rate-limited or rejected key rotates to the next one.
 */
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_OPENROUTER_MODEL = 'particle-ai/particle-1:free';
const DEFAULT_TIMEOUT_MS = 180000;

const JSON_MUST =
    '/no_think\nYou MUST use JSON. Reply with a single JSON object and nothing else. No markdown. No code fences. No explanation. Do not think out loud. The first character of your reply must be { and the last character must be }.';

function getHackClubKey() {
    return String(process.env.HACKCLUBAI_KEY || '').trim();
}

/** Every configured OpenRouter key, in order. One comma-separated env list. */
function getOpenRouterKeys() {
    const raw = String(process.env.OPENROUTER_API_KEYS || process.env.OPENROUTER_API_KEY || '');
    const out = [];
    for (const part of raw.split(',')) {
        const key = part.trim();
        if (key && !out.includes(key)) out.push(key);
    }
    return out;
}

/** The OpenRouter model id: `particle-ai/particle-1:free` unless OPENROUTER_MODEL overrides it. */
function getOpenRouterModel() {
    return String(process.env.OPENROUTER_MODEL || '').trim() || DEFAULT_OPENROUTER_MODEL;
}

/** Free ids reject big output budgets; a paid OpenRouter id keeps the ask. */
function isFreeModel(model) {
    const id = String(model || '');
    return id.startsWith('openrouter/') || id.endsWith(':free');
}

function clampTokens(model, requested) {
    return isFreeModel(model) ? Math.min(requested, 8192) : requested;
}

function getHackClubModel() {
    const env = String(process.env.HACKCLUBAI_MODEL || '').trim();
    // The notes pipeline used to default to a dots preview model. A deploy that
    // still has that value set must not keep every other AI call on it, so the
    // legacy id is treated as unset. Any other explicit model still wins.
    if (/^dots-studio\//i.test(env)) return DEFAULT_MODEL;
    return env || DEFAULT_MODEL;
}

/** The Hack Club models to try, in order: this one, the account's, then luna. */
function getHackClubModelCandidates(explicit) {
    const out = [];
    const push = (m) => {
        const v = String(m || '').trim();
        // The notes pipeline used to pin a dots preview model; treat it as unset.
        if (!v || /^dots-studio\//i.test(v) || out.includes(v)) return;
        out.push(v);
    };
    push(explicit);
    push(getHackClubModel());
    for (const m of String(process.env.HACKCLUBAI_FALLBACK_MODELS || '').split(',')) push(m);
    for (const m of DEFAULT_FALLBACK_MODELS) push(m);
    return out.length ? out : [DEFAULT_MODEL];
}

/**
 * Haiku and luna write the answer instead of thinking at it. Reasoning is off by
 * default for those families, so every caller gets a reply instead of a minute
 * of silence; an explicit `reasoning` still wins.
 */
function reasoningFor(model, explicit) {
    if (explicit && typeof explicit === 'object') return explicit;
    return /^(openai\/gpt-6-luna|anthropic\/claude-haiku)/i.test(String(model || '')) ? { effort: 'none' } : null;
}

function getHackClubJsonModel() {
    const override = String(process.env.HACKCLUBAI_JSON_MODEL || '').trim();
    return override || getHackClubModel();
}

function isReasoningPart(part) {
    const t = String(part?.type || '').toLowerCase();
    return t === 'reasoning' || t === 'thinking' || t === 'reason';
}

function flattenContent(content, opts = {}) {
    const includeReasoning = Boolean(opts.includeReasoning);
    if (content == null) return '';
    if (typeof content === 'string') return content;
    if (typeof content === 'number' || typeof content === 'boolean') return String(content);
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (part && typeof part === 'object' && isReasoningPart(part) && !includeReasoning) return '';
                return flattenContent(part, opts);
            })
            .filter(Boolean)
            .join('\n');
    }
    if (typeof content === 'object') {
        if (!includeReasoning && isReasoningPart(content)) return '';
        if (typeof content.text === 'string') return content.text;
        if (typeof content.output_text === 'string') return content.output_text;
        if (typeof content.content === 'string') return content.content;
        if (content.parsed && typeof content.parsed === 'object') {
            try {
                return JSON.stringify(content.parsed);
            } catch (_) { /* ignore */ }
        }
        if (content.content) return flattenContent(content.content, opts);
        if (Array.isArray(content.parts)) return flattenContent(content.parts, opts);
    }
    return '';
}

function firstNonEmpty(parts) {
    for (const p of parts) {
        if (typeof p === 'string' && p.trim()) return p.trim();
    }
    return '';
}

function extractAssistantText(data) {
    const choice = data?.choices?.[0] || {};
    const msg = choice.message || choice.delta || {};
    if (msg.parsed && typeof msg.parsed === 'object') {
        try {
            return JSON.stringify(msg.parsed);
        } catch (_) { /* ignore */ }
    }
    const outputBits = [];
    if (Array.isArray(data?.output)) {
        for (const item of data.output) outputBits.push(flattenContent(item?.content));
    }
    const primary = firstNonEmpty([
        flattenContent(msg.content),
        flattenContent(choice.text),
        flattenContent(data?.output_text),
        ...outputBits
    ]);
    if (primary) return primary;
    return firstNonEmpty([
        flattenContent(msg.refusal),
        flattenContent(msg.reasoning_content, { includeReasoning: true }),
        flattenContent(msg.reasoning, { includeReasoning: true })
    ]);
}

function isFilePart(part) {
    return part && typeof part === 'object' && part.type === 'file' && part.file;
}

function isImagePart(part) {
    return part && typeof part === 'object' && part.type === 'image_url' && part.image_url;
}

function contentHasFiles(content) {
    return Array.isArray(content) && content.some(isFilePart);
}

function messagesHaveFiles(messages) {
    return (messages || []).some((m) => contentHasFiles(m?.content));
}

function appendJsonMust(text) {
    const t = String(text || '').trim();
    if (!t) return JSON_MUST;
    if (/MUST use JSON/i.test(t) && /first character/i.test(t)) return t;
    return `${t}\n\n${JSON_MUST}`;
}

/**
 * One user (or user+history) turn. Keeps PDF `file` parts and `image_url` parts.
 * JSON is forced in the text. Matches Hack Club image/PDF input docs.
 */
function toHackClubMessages(messages, { jsonMust = true } = {}) {
    const texts = [];
    const files = [];
    const images = [];
    const extraTurns = [];

    for (const m of messages || []) {
        const role = m?.role || 'user';
        const c = m?.content;
        if (role === 'assistant') {
            extraTurns.push({
                role: 'assistant',
                content: typeof c === 'string' ? c : flattenContent(c),
                ...(m.annotations ? { annotations: m.annotations } : {})
            });
            continue;
        }
        if (typeof c === 'string') {
            texts.push(role === 'system' ? `INSTRUCTIONS:\n${c}` : c);
            continue;
        }
        if (Array.isArray(c)) {
            for (const part of c) {
                if (!part || typeof part !== 'object') continue;
                if (part.type === 'text' && part.text) {
                    texts.push(role === 'system' ? `INSTRUCTIONS:\n${part.text}` : String(part.text));
                } else if (isFilePart(part) && files.length < 3) {
                    files.push({
                        type: 'file',
                        file: {
                            filename: String(part.file.filename || 'document.pdf').slice(0, 180),
                            file_data: part.file.file_data
                        }
                    });
                } else if (isImagePart(part) && images.length < 6) {
                    images.push({
                        type: 'image_url',
                        image_url: { url: part.image_url.url }
                    });
                }
            }
        }
    }

    const text = jsonMust ? appendJsonMust(texts.filter(Boolean).join('\n\n')) : texts.filter(Boolean).join('\n\n');
    const parts = [{ type: 'text', text }];
    for (const f of files) parts.push(f);
    for (const img of images) parts.push(img);

    const userMessage =
        files.length || images.length
            ? { role: 'user', content: parts }
            : { role: 'user', content: text };

    return { messages: [userMessage, ...extraTurns], userMessage };
}

function fileParserPlugin(engine) {
    return {
        id: 'file-parser',
        pdf: { engine: engine || 'native' }
    };
}

function withFileContext(newMessages, fileContext) {
    if (!fileContext?.userMessage || !fileContext?.annotations) {
        return toHackClubMessages(newMessages);
    }
    const follow = toHackClubMessages(newMessages);
    const followUser = follow.userMessage;
    const followContent =
        typeof followUser.content === 'string'
            ? followUser.content
            : flattenContent((followUser.content || []).filter((p) => p.type === 'text'));
    return {
        messages: [
            fileContext.userMessage,
            {
                role: 'assistant',
                content: fileContext.content || '',
                annotations: fileContext.annotations
            },
            { role: 'user', content: appendJsonMust(followContent) }
        ],
        userMessage: fileContext.userMessage
    };
}

/**
 * OpenRouter is OpenAI-compatible, so it takes the same packed messages: text,
 * `file` parts for PDFs (file-parser plugin) and `image_url` parts. The Hack Club
 * annotation turn is not part of OpenRouter's message schema, so it is dropped
 * while the file itself is re-sent.
 */
function toOpenRouterMessages(messages, { jsonMust = true, fileContext } = {}) {
    if (!fileContext?.userMessage) return toHackClubMessages(messages, { jsonMust });
    const follow = toHackClubMessages(messages, { jsonMust });
    const followUser = follow.userMessage;
    const followContent =
        typeof followUser.content === 'string'
            ? followUser.content
            : flattenContent((followUser.content || []).filter((p) => p.type === 'text'));
    return {
        messages: [
            fileContext.userMessage,
            { role: 'assistant', content: fileContext.content || '' },
            { role: 'user', content: appendJsonMust(followContent) }
        ],
        userMessage: fileContext.userMessage
    };
}

async function postChat(body, timeoutMs) {
    const key = getHackClubKey();
    return axios.post(HACKCLUB_URL, body, {
        headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json'
        },
        timeout: timeoutMs,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        validateStatus: () => true
    });
}

async function postOpenRouter(body, timeoutMs, key) {
    return axios.post(OPENROUTER_URL, body, {
        headers: {
            Authorization: 'Bearer ' + key,
            'Content-Type': 'application/json'
        },
        timeout: timeoutMs,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        validateStatus: () => true
    });
}

/**
 * Hack Club chat completions. Documented fields: model, messages, temperature, max_tokens.
 * PDFs use plugins file-parser (native → pdf-text → mistral-ocr). JSON is forced in the user text.
 */
async function hackClubChatCompletionOnce(messages, opts = {}) {
    const key = getHackClubKey();
    if (!key) {
        const err = new Error('Hack Club AI is not configured');
        err.code = 'HACKCLUB_NOT_CONFIGURED';
        throw err;
    }

    const model = opts.model || getHackClubModel();
    // The notes pipeline and the session scripts need JSON; the tutor needs prose.
    // `jsonMust: false` keeps the prompt untouched for chat-style callers.
    const jsonMust = opts.jsonMust !== false;
    const packed = opts.fileContext?.annotations
        ? withFileContext(messages, opts.fileContext)
        : toHackClubMessages(messages, { jsonMust });
    const hcMessages = packed.messages;
    const hasFiles = messagesHaveFiles(hcMessages) && !opts.fileContext?.annotations;
    // Free ids cap output below a lesson's ideal budget; asking for more is a
    // 400, so these models get a budget free models can honour.
    const requestedTokens = opts.max_tokens ?? 32768;
    const maxTokens = clampTokens(model, requestedTokens);
    const timeoutMs = opts.timeoutMs ?? (hasFiles ? 240000 : DEFAULT_TIMEOUT_MS);

    const engines = hasFiles
        ? [opts.pdfEngine || 'pdf-text', 'mistral-ocr', 'native']
        : [null];
    const seen = new Set();
    const engineList = engines.filter((e) => {
        const k = e || 'none';
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });

    let lastError;
    for (const engine of engineList) {
        const body = {
            model,
            messages: hcMessages,
            temperature: opts.temperature ?? 0.1,
            max_tokens: maxTokens
        };
        // OpenAI-compatible reasoning controls, e.g. { effort: 'none' } for a
        // model that would otherwise spend the answer's budget thinking.
        const reasoning = reasoningFor(model, opts.reasoning);
        if (reasoning) body.reasoning = reasoning;
        if (hasFiles && engine) {
            body.plugins = [fileParserPlugin(engine)];
        }

        try {
            const res = await postChat(body, timeoutMs);
            if (res.status === 429) {
                const err = new Error('Hack Club AI rate limited');
                err.code = 'HACKCLUB_RATE_LIMITED';
                err.status = 429;
                throw err;
            }
            if (res.status === 400) {
                lastError = Object.assign(
                    new Error(res.data?.error?.message || res.data?.message || 'Hack Club AI HTTP 400'),
                    { code: 'HACKCLUB_ERROR', status: 400 }
                );
                continue;
            }
            if (res.status < 200 || res.status >= 300) {
                const msg = res.data?.error?.message || res.data?.message || `Hack Club AI HTTP ${res.status}`;
                lastError = Object.assign(new Error(typeof msg === 'string' ? msg : 'Hack Club AI request failed'), {
                    code: 'HACKCLUB_ERROR',
                    status: res.status
                });
                continue;
            }

            const choice = res.data?.choices?.[0] || {};
            const msg = choice.message || {};
            const content = extractAssistantText(res.data);
            if (content) {
                return {
                    content,
                    annotations: msg.annotations || null,
                    userMessage: packed.userMessage,
                    finishReason: choice.finish_reason || null
                };
            }

            const parseErr = res.data?.error?.message || null;
            console.warn('[hackclub] empty content', {
                status: res.status,
                finish: choice.finish_reason,
                engine,
                contentType: msg.content == null ? 'null' : typeof msg.content,
                msgKeys: Object.keys(msg).slice(0, 12),
                error: parseErr
            });
            lastError = Object.assign(
                new Error(parseErr || 'Hack Club AI returned an empty response'),
                { code: parseErr && /timed out/i.test(parseErr) ? 'HACKCLUB_TIMEOUT' : 'HACKCLUB_EMPTY' }
            );
        } catch (e) {
            if (e.code === 'HACKCLUB_RATE_LIMITED' || e.code === 'HACKCLUB_NOT_CONFIGURED') throw e;
            if (e.code && String(e.code).startsWith('HACKCLUB_')) {
                lastError = e;
                continue;
            }
            lastError = Object.assign(new Error(e.message || 'Hack Club AI request failed'), {
                code: e.code === 'ECONNABORTED' ? 'HACKCLUB_TIMEOUT' : 'HACKCLUB_ERROR',
                status: e.response?.status
            });
        }
    }

    throw lastError || Object.assign(new Error('Hack Club AI returned an empty response'), { code: 'HACKCLUB_EMPTY' });
}

// Which key answered last. Starting each call there means a key that was rate
// limited earlier is not hammered on every request.
let openRouterKeyCursor = 0;

/**
 * One OpenRouter call with key rotation. A 429, an out-of-credit 402, a bad key
 * (401/403) or a 5xx rotates to the next key; a 400 (bad body or model) does
 * not, because no key can fix it. The successful key is remembered.
 */
async function openRouterChatCompletionOnce(messages, opts = {}) {
    const keys = getOpenRouterKeys();
    if (!keys.length) {
        const err = new Error('OpenRouter is not configured (OPENROUTER_API_KEYS)');
        err.code = 'OPENROUTER_NOT_CONFIGURED';
        throw err;
    }

    const model = opts.model || getOpenRouterModel();
    const jsonMust = opts.jsonMust !== false;
    const packed = toOpenRouterMessages(messages, { jsonMust, fileContext: opts.fileContext });
    const orMessages = packed.messages;
    const hasFiles = messagesHaveFiles(orMessages);
    const requestedTokens = opts.max_tokens ?? 32768;
    const maxTokens = clampTokens(model, requestedTokens);
    const timeoutMs = opts.timeoutMs ?? (hasFiles ? 240000 : DEFAULT_TIMEOUT_MS);

    const body = {
        model,
        messages: orMessages,
        temperature: opts.temperature ?? 0.1,
        max_tokens: maxTokens
    };
    if (hasFiles) body.plugins = [fileParserPlugin(opts.pdfEngine || 'pdf-text')];
    // A weak free model carries the conversation on rather than answering it:
    // handed a chat it writes "User:" / "Coach:" turns and replays the whole
    // transcript. A stop sequence ends generation at the first speaker label,
    // before any of that reaches the learner. Four is the documented maximum.
    if (Array.isArray(opts.stop)) {
        const stops = opts.stop.filter((s) => typeof s === 'string' && s).slice(0, 4);
        if (stops.length) body.stop = stops;
    }

    let lastError = null;
    const start = openRouterKeyCursor % keys.length;
    for (let attempt = 0; attempt < keys.length; attempt += 1) {
        const idx = (start + attempt) % keys.length;
        try {
            let res = await postOpenRouter(body, timeoutMs, keys[idx]);
            if (res.status === 400 && body.stop) {
                // This route does not accept `stop`; the reply guard still covers
                // it, and losing the whole fallback over a body field is worse.
                delete body.stop;
                res = await postOpenRouter(body, timeoutMs, keys[idx]);
            }
            if (res.status === 429 || res.status === 401 || res.status === 402 || res.status === 403) {
                lastError = Object.assign(
                    new Error('OpenRouter key ' + (idx + 1) + ' rejected (HTTP ' + res.status + ')'),
                    {
                        code: res.status === 429 ? 'OPENROUTER_RATE_LIMITED' : 'OPENROUTER_KEY_REJECTED',
                        status: res.status
                    }
                );
                continue;
            }
            if (res.status === 400) {
                const msg = res.data?.error?.message || res.data?.message || 'OpenRouter HTTP 400';
                throw Object.assign(new Error(typeof msg === 'string' ? msg : 'OpenRouter request failed'), {
                    code: 'OPENROUTER_ERROR',
                    status: 400
                });
            }
            if (res.status < 200 || res.status >= 300) {
                const msg = res.data?.error?.message || res.data?.message || 'OpenRouter HTTP ' + res.status;
                lastError = Object.assign(new Error(typeof msg === 'string' ? msg : 'OpenRouter request failed'), {
                    code: 'OPENROUTER_ERROR',
                    status: res.status
                });
                continue;
            }

            const choice = res.data?.choices?.[0] || {};
            const msg = choice.message || {};
            const content = extractAssistantText(res.data);
            if (content) {
                openRouterKeyCursor = idx;
                return {
                    content,
                    annotations: msg.annotations || null,
                    userMessage: packed.userMessage,
                    finishReason: choice.finish_reason || null,
                    model
                };
            }

            lastError = Object.assign(new Error('OpenRouter returned an empty response'), { code: 'OPENROUTER_EMPTY' });
        } catch (e) {
            if (e.code === 'OPENROUTER_ERROR' || e.code === 'OPENROUTER_NOT_CONFIGURED') throw e;
            lastError = Object.assign(new Error(e.message || 'OpenRouter request failed'), {
                code: e.code === 'ECONNABORTED' ? 'OPENROUTER_TIMEOUT' : 'OPENROUTER_ERROR',
                status: e.response?.status
            });
        }
    }

    throw lastError || Object.assign(new Error('OpenRouter request failed'), { code: 'OPENROUTER_ERROR' });
}

/**
 * Public entry point. Hack Club first — haiku, then luna. Only when both fail
 * (or Hack Club has no key) does the call move to OpenRouter, which rotates
 * through `OPENROUTER_API_KEYS` so one rate-limited key does not lose the turn.
 */
async function hackClubChatCompletion(messages, opts = {}) {
    const models = getHackClubModelCandidates(opts.model);
    let lastError = null;

    if (getHackClubKey()) {
        for (let i = 0; i < models.length; i += 1) {
            try {
                const out = await hackClubChatCompletionOnce(messages, Object.assign({}, opts, { model: models[i] }));
                // Lets the caller report the model that actually answered, not just
                // "the AI" — the chain makes that ambiguous otherwise.
                if (typeof opts.onModel === 'function') opts.onModel(models[i]);
                return out;
            } catch (e) {
                lastError = e;
                const retryable =
                    e.code === 'HACKCLUB_RATE_LIMITED' ||
                    e.code === 'HACKCLUB_ERROR' ||
                    e.code === 'HACKCLUB_EMPTY' ||
                    e.code === 'HACKCLUB_TIMEOUT' ||
                    e.code === 'HACKCLUB_NOT_CONFIGURED';
                if (!retryable || i === models.length - 1) break;
            }
        }
    } else {
        lastError = Object.assign(new Error('Hack Club AI is not configured'), { code: 'HACKCLUB_NOT_CONFIGURED' });
    }

    // Both Hack Club models are out. OpenRouter is the last resort, on its own
    // keys, so an exhausted Hack Club balance still produces an answer.
    try {
        const model = getOpenRouterModel();
        const out = await openRouterChatCompletionOnce(messages, Object.assign({}, opts, { model }));
        if (typeof opts.onModel === 'function') opts.onModel(model);
        return out;
    } catch (e) {
        // Surface the provider that failed last: a throttled OpenRouter key
        // should reach the caller as a rate limit, not as the Hack Club error
        // that sent the call there. When OpenRouter has no key at all, the
        // Hack Club failure is the useful one.
        if (e.code === 'OPENROUTER_NOT_CONFIGURED' && lastError) {
            lastError.openRouterError = e;
            throw lastError;
        }
        if (lastError) e.hackClubError = lastError;
        throw e;
    }
}

module.exports = {
    hackClubChatCompletion,
    hackClubChatCompletionOnce,
    openRouterChatCompletionOnce,
    getHackClubModelCandidates,
    getHackClubKey,
    getHackClubModel,
    getHackClubJsonModel,
    getOpenRouterKeys,
    getOpenRouterModel,
    DEFAULT_FALLBACK_MODELS,
    DEFAULT_OPENROUTER_MODEL,
    DEFAULT_MODEL,
    DEFAULT_JSON_MODEL,
    OPENROUTER_URL,
    extractAssistantText,
    toHackClubMessages,
    JSON_MUST,
    reasoningFor
};
