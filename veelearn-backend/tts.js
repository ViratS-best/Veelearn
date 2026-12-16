'use strict';

/**
 * Text-to-speech through Hack Club AI's Replicate proxy.
 *
 * Hack Club proxies Replicate's HTTP API at
 *   https://ai.hackclub.com/proxy/v1/replicate
 * using the same HACKCLUBAI_KEY as every chat call. The speech model is
 * qwen/qwen3-tts in custom_voice mode: one POST creates a prediction,
 * `Prefer: wait` asks Replicate to hold the response until the audio exists,
 * and the output is a short-lived WAV URL. Clips are cached in memory by
 * model + input so a repeated line ("That is right...") is never billed twice,
 * and identical requests that arrive together share one prediction.
 */

const crypto = require('crypto');
const axios = require('axios');

const DEFAULT_REPLICATE_URL = 'https://ai.hackclub.com/proxy/v1/replicate';
const DEFAULT_MODEL = 'qwen/qwen3-tts';
// Preset speakers from the model's documented set. Serena is a warm, friendly
// female voice that suits a tutor.
const SPEAKERS = ['Aiden', 'Dylan', 'Eric', 'Ono_anna', 'Ryan', 'Serena', 'Sohee', 'Uncle_fu', 'Vivian'];
const DEFAULT_VOICE = 'Serena';
const LANGUAGES = ['auto', 'Chinese', 'English', 'Japanese', 'Korean', 'French', 'German', 'Italian', 'Spanish', 'Portuguese', 'Russian'];
const DEFAULT_LANGUAGE = 'English';
const MAX_CHARS = 1800;
const CACHE_TTL_MS = 45 * 60 * 1000; // Replicate output URLs expire after ~1 hour
const CACHE_MAX = 300;
const POLL_TIMEOUT_MS = 45000;
const POLL_EVERY_MS = 1200;
const REQUEST_TIMEOUT_MS = 75000;

const cache = new Map();
const inflight = new Map();

function getKey() {
    return String(process.env.HACKCLUBAI_KEY || '').trim();
}

function getBaseUrl() {
    const raw = String(process.env.HACKCLUBAI_REPLICATE_URL || '').trim() || DEFAULT_REPLICATE_URL;
    return raw.replace(/\/+$/, '');
}

function getModel() {
    return DEFAULT_MODEL;
}

function normalizeSpeaker(value) {
    const wanted = String(value == null ? '' : value).trim().toLowerCase();
    if (!wanted) return DEFAULT_VOICE;
    const found = SPEAKERS.find((name) => name.toLowerCase() === wanted);
    return found || DEFAULT_VOICE;
}

function normalizeLanguage(value) {
    const wanted = String(value == null ? '' : value).trim().toLowerCase();
    if (!wanted) return DEFAULT_LANGUAGE;
    const found = LANGUAGES.find((name) => name.toLowerCase() === wanted);
    return found || DEFAULT_LANGUAGE;
}

function getVoice() {
    return normalizeSpeaker(process.env.VEELEARN_TTS_VOICE || DEFAULT_VOICE);
}

function getLanguage() {
    return normalizeLanguage(process.env.VEELEARN_TTS_LANGUAGE || DEFAULT_LANGUAGE);
}

/** The input object sent to qwen/qwen3-tts. */
function speechInput(text, opts = {}) {
    const input = {
        text: String(text == null ? '' : text),
        mode: 'custom_voice',
        speaker: normalizeSpeaker(opts.voice || getVoice()),
        language: normalizeLanguage(opts.language || getLanguage())
    };
    const style = String(opts.style || opts.styleInstruction || '').trim();
    if (style) input.style_instruction = style;
    return input;
}

/** Replicate file outputs arrive as a URL string, an array, or { url }. */
function outputUrl(output) {
    if (!output) return '';
    if (typeof output === 'string') return /^https?:\/\//i.test(output) ? output : '';
    if (Array.isArray(output)) {
        for (const item of output) {
            const found = outputUrl(item);
            if (found) return found;
        }
        return '';
    }
    if (typeof output === 'object') {
        for (const key of ['url', 'href']) {
            const value = output[key];
            if (typeof value === 'string' && /^https?:\/\//i.test(value)) return value;
        }
        if (output.output) return outputUrl(output.output);
    }
    return '';
}

function predictionMessage(data) {
    if (!data) return '';
    if (typeof data.error === 'string' && data.error) return data.error;
    if (data.error && typeof data.error.message === 'string') return data.error.message;
    if (typeof data.detail === 'string' && data.detail) return data.detail;
    if (Array.isArray(data.detail)) {
        const parts = data.detail
            .map((item) => {
                if (typeof item === 'string') return item;
                if (item && typeof item.msg === 'string') return item.msg;
                if (item && typeof item.message === 'string') return item.message;
                return '';
            })
            .filter(Boolean);
        if (parts.length) return parts.join('; ');
    }
    return '';
}

function ttsError(message, code, status) {
    return Object.assign(new Error(message), { code, status });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Create one prediction and wait for its audio URL. Uses the documented proxy
 * route POST /models/:owner/:model/predictions and polls GET /predictions/:id
 * when the synchronous wait still returns a running job.
 */
async function runPrediction(input) {
    const key = getKey();
    if (!key) throw ttsError('Voice needs HACKCLUBAI_KEY', 'TTS_NOT_CONFIGURED', 503);

    const base = getBaseUrl();
    const model = getModel();
    const headers = {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'wait'
    };

    let res;
    try {
        res = await axios.post(`${base}/models/${model}/predictions`, { input }, {
            headers,
            timeout: REQUEST_TIMEOUT_MS,
            validateStatus: () => true
        });
    } catch (e) {
        throw ttsError(
            e && e.message ? e.message : 'Voice request failed',
            e && e.code === 'ECONNABORTED' ? 'TTS_TIMEOUT' : 'TTS_ERROR',
            502
        );
    }

    if (res.status === 401 || res.status === 403) {
        throw ttsError('Voice key was rejected', 'TTS_AUTH', 502);
    }
    if (res.status === 429) {
        throw ttsError('Voice is busy right now', 'TTS_RATE_LIMITED', 429);
    }
    if (res.status < 200 || res.status >= 300) {
        const detail = predictionMessage(res.data);
        throw ttsError(detail || `Voice model HTTP ${res.status}`, 'TTS_ERROR', 502);
    }

    let data = res.data || {};
    let status = String(data.status || '').toLowerCase();
    let url = outputUrl(data.output);
    const started = Date.now();

    while (!url && data.id && (status === 'starting' || status === 'processing') && Date.now() - started < POLL_TIMEOUT_MS) {
        await sleep(POLL_EVERY_MS);
        let poll;
        try {
            poll = await axios.get(`${base}/predictions/${encodeURIComponent(data.id)}`, {
                headers: { Authorization: `Bearer ${key}` },
                timeout: 20000,
                validateStatus: () => true
            });
        } catch (_) {
            break;
        }
        if (poll.status < 200 || poll.status >= 300) break;
        data = poll.data || data;
        status = String(data.status || status).toLowerCase();
        url = outputUrl(data.output);
    }

    if (!url) {
        const detail = predictionMessage(data);
        throw ttsError(detail || `Voice model did not return audio (${status || 'unknown'})`, 'TTS_FAILED', 502);
    }
    return { id: data.id || null, url, status: status || 'succeeded' };
}

/**
 * Speak text and return a playable URL. `opts.voice`, `opts.language` and
 * `opts.style` are optional; everything else comes from the environment.
 */
async function speak(text, opts = {}) {
    const clean = String(text == null ? '' : text)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_CHARS);
    if (!clean) throw ttsError('Text is required', 'TTS_EMPTY', 400);

    const input = speechInput(clean, opts);
    const key = crypto
        .createHash('sha256')
        .update(JSON.stringify([getModel(), input]))
        .digest('hex');

    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
        cache.delete(key);
        cache.set(key, hit);
        return { url: hit.url, cached: true };
    }

    const running = inflight.get(key);
    if (running) {
        const out = await running;
        return { url: out.url, cached: true };
    }

    const work = runPrediction(input).finally(() => inflight.delete(key));
    inflight.set(key, work);
    const out = await work;
    cache.set(key, { url: out.url, expiresAt: Date.now() + CACHE_TTL_MS });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return { url: out.url, cached: false };
}

module.exports = {
    speak,
    speechInput,
    outputUrl,
    getBaseUrl,
    getModel,
    getVoice,
    getLanguage,
    normalizeSpeaker,
    normalizeLanguage,
    DEFAULT_MODEL,
    DEFAULT_VOICE,
    DEFAULT_LANGUAGE,
    DEFAULT_REPLICATE_URL,
    SPEAKERS,
    LANGUAGES,
    MAX_CHARS,
    _cacheClear: () => cache.clear()
};
