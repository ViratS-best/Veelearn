'use strict';

/**
 * Visual job store. A visual is identified by a hash of its spec so two
 * learners asking for the same diagram share one build; in-flight builds
 * publish to in-memory listeners and settled rows persist in `visual_jobs`.
 *
 * All mutable state lives inside createVisualJobs so two instances (a server
 * and a test, or two services) never share jobs, builders or listeners.
 */

const crypto = require('crypto');
const defaultBuilder = require('./visual-builder');

const FALLBACK_STATUSES = ['error', 'failed', 'timeout'];
const ACTIVE_STATUSES = ['building'];
const MEM_LIMIT = 600;

function nowIso() {
    return new Date().toISOString();
}

function cacheKeyFor(spec = {}, model) {
    const payload = JSON.stringify({
        kind: spec.kind || 'interactive',
        title: spec.title || '',
        brief: String(spec.brief || '').trim(),
        width: Number(spec.width) || 0,
        height: Number(spec.height) || 0,
        alt: spec.alt || '',
        context: String(spec.context || '').trim(),
        leaksAnswer: spec.leaksAnswer === true,
        cardAnswer: spec.leaksAnswer ? String(spec.cardAnswer || '') : '',
        model: model || ''
    });
    return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 40);
}

function clampSpec(spec = {}) {
    const clean = { ...spec };
    const w = Math.round(Number(clean.width));
    const h = Math.round(Number(clean.height));
    clean.width = Math.min(920, Math.max(280, Number.isFinite(w) ? Math.round(w / 10) * 10 || 600 : 600));
    clean.height = Math.min(760, Math.max(200, Number.isFinite(h) ? Math.round(h / 10) * 10 || 380 : 380));
    const kinds = ['diagram', 'simulation', 'interactive', 'graph', 'chart'];
    const kind = String(clean.kind || '').toLowerCase();
    clean.kind = kinds.includes(kind) ? kind : 'interactive';
    clean.title = String(clean.title || 'Learning visual').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Learning visual';
    clean.alt = String(clean.alt || clean.title).replace(/\s+/g, ' ').trim().slice(0, 300) || clean.title;
    clean.brief = String(clean.brief || '').replace(/\r\n/g, '\n').trim().slice(0, 5000);
    clean.context = String(clean.context || '').replace(/\r\n/g, '\n').trim().slice(0, 8000);
    clean.leaksAnswer = clean.leaksAnswer === true;
    clean.cardAnswer = clean.leaksAnswer ? String(clean.cardAnswer || '') : '';
    return clean;
}

function rowToJob(row) {
    if (!row) return null;
    const kind = row.kind || 'interactive';
    const spec = {
        kind,
        title: row.title || 'Learning visual',
        brief: row.brief || '',
        width: Number(row.width) || 600,
        height: Number(row.height) || 380,
        alt: row.alt || row.title || '',
        context: row.context || '',
        leaksAnswer: Number(row.leaks_answer) === 1 || row.leaksAnswer === true,
        cardAnswer: row.card_answer || row.cardAnswer || ''
    };
    return {
        id: row.id,
        cacheKey: row.cache_key || row.cacheKey || '',
        spec,
        kind,
        title: spec.title,
        brief: spec.brief,
        width: spec.width,
        height: spec.height,
        alt: spec.alt,
        context: spec.context,
        leaksAnswer: spec.leaksAnswer,
        cardAnswer: spec.cardAnswer,
        status: row.status || 'building',
        html: row.html || '',
        error: row.error || '',
        model: row.model || '',
        createdAt: row.created_at || row.createdAt || nowIso(),
        updatedAt: row.updated_at || row.updatedAt || nowIso()
    };
}

/** Safe payload for the learner's browser: HTML only once the job is ready. */
function publicJob(job) {
    if (!job) return null;
    return {
        visualId: job.id,
        id: job.id,
        status: job.status,
        kind: job.kind,
        title: job.title,
        width: job.width,
        height: job.height,
        alt: job.alt,
        html: job.status === 'ready' ? job.html : '',
        error: job.status === 'ready' ? '' : job.error || '',
        model: job.model || '',
        retryable: FALLBACK_STATUSES.includes(job.status)
    };
}

function createVisualJobs({ query, log, builder, model, staleMs } = {}) {
    const logger = log || { info() {}, warn() {} };
    const defaultModel = model || defaultBuilder.VISUAL_MODEL;
    const staleAfter = Math.max(60000, Number(staleMs || process.env.VEELEARN_VISUAL_STALE_MS) || 5 * 60 * 1000);

    const MEMORY = new Map();
    const BUILDERS = new Map(); // id -> { token, promise }
    const STARTING = new Map(); // cacheKey -> promise of { job, reused }
    const LISTENERS = new Map();
    let idSeq = 0;
    let buildToken = 0;

    function newJobId() {
        idSeq = (idSeq + 1) % 100000;
        return `vis_${Date.now().toString(36)}_${idSeq.toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    }

    function memPut(job) {
        if (!job) return;
        MEMORY.set(job.id, job);
        if (MEMORY.size > MEM_LIMIT) MEMORY.delete(MEMORY.keys().next().value);
    }

    async function runQuery(sql, params) {
        if (typeof query !== 'function') return null;
        try {
            return await query(sql, params);
        } catch (e) {
            if (logger.warn) logger.warn(`[visual-jobs] db skipped: ${e.message}`);
            return null;
        }
    }

    const JOB_COLUMNS =
        'id, cache_key, kind, title, brief, width, height, alt, context, leaks_answer, card_answer, status, html, error, model, created_at, updated_at';

    async function dbGet(id) {
        const rows = await runQuery(`SELECT ${JOB_COLUMNS} FROM visual_jobs WHERE id = ? LIMIT 1`, [id]);
        return Array.isArray(rows) && rows[0] ? rowToJob(rows[0]) : null;
    }

    async function dbByKey(cacheKey) {
        const rows = await runQuery(
            `SELECT ${JOB_COLUMNS} FROM visual_jobs WHERE cache_key = ? ORDER BY created_at DESC LIMIT 1`,
            [cacheKey]
        );
        return Array.isArray(rows) && rows[0] ? rowToJob(rows[0]) : null;
    }

    async function dbInsert(job, ignore) {
        if (typeof query !== 'function') return false;
        const rows = await runQuery(
            `INSERT ${ignore ? 'IGNORE ' : ''}INTO visual_jobs
                (id, cache_key, kind, title, brief, width, height, alt, context, leaks_answer, card_answer,
                 status, html, error, model, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                job.id,
                job.cacheKey,
                job.kind,
                job.title,
                job.brief,
                job.width,
                job.height,
                job.alt,
                job.context || '',
                job.leaksAnswer ? 1 : 0,
                job.cardAnswer || '',
                job.status,
                job.html || '',
                job.error || '',
                job.model || '',
                job.createdAt,
                job.updatedAt
            ]
        );
        return rows != null;
    }

    async function dbUpdate(job) {
        await runQuery(
            'UPDATE visual_jobs SET status = ?, html = ?, error = ?, model = ?, updated_at = ? WHERE id = ?',
            [job.status, job.html || '', job.error || '', job.model || '', job.updatedAt, job.id]
        );
    }

    function notify(job) {
        const set = LISTENERS.get(job.id);
        if (!set) return;
        LISTENERS.delete(job.id);
        for (const fn of set) {
            try {
                fn(publicJob(job));
            } catch (_) {}
        }
    }

    function normalizeResult(result, job) {
        if (result && result.ok === undefined && typeof result.html === 'string') {
            return {
                ok: true,
                html: result.html,
                title: result.title || job.title,
                alt: result.alt || job.alt,
                model: result.model || defaultModel
            };
        }
        return result && typeof result === 'object'
            ? result
            : { ok: false, error: 'The visual builder returned no result.' };
    }

    async function finish(job, result, token) {
        const current = BUILDERS.get(job.id);
        // A retry starts a new generation; a late result from the old build
        // must never overwrite the newer job state.
        if (!current || current.token !== token) return;
        BUILDERS.delete(job.id);
        const ok = !!(result && result.ok);
        const done = {
            ...job,
            status: ok ? 'ready' : 'error',
            html: ok ? result.html : '',
            title: ok ? result.title || job.title : job.title,
            alt: ok ? result.alt || job.alt : job.alt,
            error: ok ? '' : (result && result.error) || 'The visual builder failed.',
            model: (result && result.model) || job.model,
            updatedAt: nowIso()
        };
        memPut(done);
        await dbUpdate(done);
        notify(done);
    }

    function runBuild(job) {
        const token = ++buildToken;
        const run = builder || defaultBuilder.buildVisual;
        const promise = Promise.resolve()
            .then(() => run(job.spec, { log: logger, model: defaultModel }))
            .then(
                (result) => normalizeResult(result, job),
                (e) => ({ ok: false, error: e && e.message ? e.message : 'The visual builder failed.' })
            )
            .then((result) => finish(job, result, token))
            .catch((e) => finish(job, { ok: false, error: e && e.message ? e.message : 'The visual builder failed.' }, token));
        BUILDERS.set(job.id, { token, promise });
        return promise;
    }

    function reusableInMemory(cacheKey) {
        for (const job of MEMORY.values()) {
            if (job.cacheKey !== cacheKey) continue;
            if (job.status === 'ready') return { job, reused: 'ready' };
            if (job.status === 'building' && BUILDERS.has(job.id)) return { job, reused: 'building' };
        }
        return null;
    }

    /**
     * Start (or reuse) a visual build. Returns immediately after the job row is
     * created; the DeepSeek build itself runs in the background.
     */
    async function start(specInput = {}, opts = {}) {
        const spec = clampSpec(specInput);
        const useModel = opts.model || defaultModel;
        const cacheKey = opts.cacheKey || cacheKeyFor(spec, useModel);

        // If the same spec is being resolved right now, wait for that single
        // creation instead of racing it into two jobs.
        const pending = STARTING.get(cacheKey);
        if (pending) {
            const prior = await pending.catch(() => null);
            if (prior && prior.job) {
                if (prior.job.status === 'ready') return { job: prior.job, reused: 'ready' };
                if (prior.job.status === 'building' || BUILDERS.has(prior.job.id)) {
                    return { job: prior.job, reused: 'building' };
                }
                return { job: prior.job, reused: prior.reused || null };
            }
        }

        const work = (async () => {
            const memHit = reusableInMemory(cacheKey);
            if (memHit) return memHit;

            const row = await dbByKey(cacheKey);
            if (row && row.status === 'ready') {
                memPut(row);
                return { job: row, reused: 'ready' };
            }
            if (row && ACTIVE_STATUSES.includes(row.status)) {
                const age = Date.now() - new Date(row.updatedAt || row.createdAt || 0).getTime();
                if (age <= staleAfter) {
                    // An in-flight row from before a restart (or another request)
                    // resumes instead of being rebuilt from scratch.
                    const resumed = { ...row, status: 'building', error: '', updatedAt: nowIso() };
                    memPut(resumed);
                    await dbUpdate(resumed);
                    if (!BUILDERS.has(resumed.id)) runBuild(resumed);
                    return { job: resumed, reused: 'building' };
                }
                const stale = {
                    ...row,
                    status: 'error',
                    error: 'The visual took too long to build. Retry to try again.',
                    updatedAt: nowIso()
                };
                memPut(stale);
                await dbUpdate(stale);
                notify(stale);
            }

            const job = {
                id: opts.id || newJobId(),
                cacheKey,
                spec,
                kind: spec.kind,
                title: spec.title,
                brief: spec.brief,
                width: spec.width,
                height: spec.height,
                alt: spec.alt,
                context: spec.context,
                leaksAnswer: spec.leaksAnswer,
                cardAnswer: spec.cardAnswer,
                status: 'building',
                html: '',
                error: '',
                model: useModel,
                createdAt: nowIso(),
                updatedAt: nowIso()
            };
            memPut(job);
            if (opts.insert !== false) await dbInsert(job, true);
            runBuild(job);
            return { job, reused: null };
        })();

        STARTING.set(cacheKey, work);
        try {
            return await work;
        } finally {
            if (STARTING.get(cacheKey) === work) STARTING.delete(cacheKey);
        }
    }

    async function get(id, opts = {}) {
        if (!id) return null;
        if (!opts.forceDb) {
            const mem = MEMORY.get(id);
            if (mem) return mem;
        }
        const row = await dbGet(id);
        if (!row) return null;
        if (row.status === 'building') {
            const age = Date.now() - new Date(row.updatedAt || row.createdAt || 0).getTime();
            if (age > staleAfter) {
                const failed = {
                    ...row,
                    status: 'error',
                    error: 'The visual took too long to build. Retry to try again.',
                    updatedAt: nowIso()
                };
                memPut(failed);
                await dbUpdate(failed);
                notify(failed);
                return failed;
            }
            memPut(row);
            if (!BUILDERS.has(row.id)) runBuild(row);
            return row;
        }
        memPut(row);
        return row;
    }

    function subscribe(id, fn) {
        if (!id || typeof fn !== 'function') return () => {};
        let set = LISTENERS.get(id);
        if (!set) {
            set = new Set();
            LISTENERS.set(id, set);
        }
        set.add(fn);
        return () => {
            const cur = LISTENERS.get(id);
            if (!cur) return;
            cur.delete(fn);
            if (!cur.size) LISTENERS.delete(id);
        };
    }

    /**
     * Retry a failed visual — or explicitly restart a slow/stuck build. A new
     * generation wins; any late result from the old build is ignored.
     */
    async function retry(id) {
        let existing = await get(id, { forceDb: true });
        if (!existing) existing = MEMORY.get(id) || null;
        if (!existing) return null;
        if (existing.status === 'ready') return existing;
        const resumed = {
            ...existing,
            status: 'building',
            error: '',
            updatedAt: nowIso()
        };
        memPut(resumed);
        await dbUpdate(resumed);
        runBuild(resumed);
        return resumed;
    }

    function _resetForTests() {
        MEMORY.clear();
        BUILDERS.clear();
        STARTING.clear();
        LISTENERS.clear();
    }

    return {
        start,
        get,
        subscribe,
        retry,
        cacheKeyFor,
        clampSpec,
        publicJob,
        _resetForTests
    };
}

module.exports = {
    createVisualJobs,
    cacheKeyFor,
    clampSpec,
    publicJob,
    FALLBACK_STATUSES,
    ACTIVE_STATUSES
};
