// Shared rate-limit counters.
//
// express-rate-limit's default store is a Map inside one process. Render runs
// several instances, so a client got one budget per instance and could multiply
// its allowance just by being routed around. This store puts the counter in
// Postgres instead, so every instance sees the same number.
//
// It is deliberately fail-open: if the counter cannot be read, the request is
// allowed rather than turning a database hiccup into a total API outage.

const { query } = require('./db');

class PostgresRateLimitStore {
    constructor(options = {}) {
        this.windowMs = options.windowMs || 60 * 1000;
        this.prefix = options.prefix || 'default';
        // Keys are already namespaced by `prefix`, so hand them over untouched.
        this.localKeys = false;
        this.ready = false;
        this.lastCleanup = 0;
    }

    init(options = {}) {
        if (options.windowMs) this.windowMs = options.windowMs;
        if (options.prefix) this.prefix = options.prefix;
    }

    async ensureTable() {
        if (this.ready) return;
        await query(`
            CREATE TABLE IF NOT EXISTS rate_limit_hits (
                bucket VARCHAR(64) NOT NULL,
                entry_key VARCHAR(255) NOT NULL,
                hits INT NOT NULL DEFAULT 0,
                expires_at TIMESTAMP NOT NULL,
                PRIMARY KEY (bucket, entry_key)
            )
        `);
        await query('CREATE INDEX IF NOT EXISTS idx_rate_limit_expires ON rate_limit_hits (expires_at)');
        this.ready = true;
    }

    async cleanup() {
        const now = Date.now();
        if (now - this.lastCleanup < 10 * 60 * 1000) return;
        this.lastCleanup = now;
        try {
            await query('DELETE FROM rate_limit_hits WHERE expires_at < NOW()');
        } catch (_) {
            /* a failed sweep must never block a request */
        }
    }

    async increment(key) {
        const expiresAt = new Date(Date.now() + this.windowMs);
        try {
            await this.ensureTable();
            const rows = await query(`
                INSERT INTO rate_limit_hits (bucket, entry_key, hits, expires_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT (bucket, entry_key) DO UPDATE
                SET hits = CASE WHEN rate_limit_hits.expires_at <= NOW() THEN 1
                                ELSE rate_limit_hits.hits + 1 END,
                    expires_at = CASE WHEN rate_limit_hits.expires_at <= NOW() THEN EXCLUDED.expires_at
                                      ELSE rate_limit_hits.expires_at END
                RETURNING hits, expires_at
            `, [this.prefix, String(key).slice(0, 255), expiresAt]);

            this.cleanup();
            // db.js answers every write with { affectedRows, insertId, rows }, so the
            // RETURNING row lives in `.rows`. Reading the header itself yielded NaN
            // hits, and `NaN > limit` is false: every shared limit allowed everything.
            const returned = Array.isArray(rows) ? rows : (rows && Array.isArray(rows.rows) ? rows.rows : []);
            const row = returned[0];
            if (!row) return { totalHits: 1, resetTime: expiresAt };
            const hits = Number(row.hits);
            return {
                totalHits: Number.isFinite(hits) && hits > 0 ? hits : 1,
                resetTime: row.expires_at ? new Date(row.expires_at) : expiresAt
            };
        } catch (error) {
            console.error('rate-limit store unavailable (allowing request):', error.message);
            return { totalHits: 1, resetTime: expiresAt };
        }
    }

    async decrement(key) {
        try {
            await query(
                'UPDATE rate_limit_hits SET hits = GREATEST(hits - 1, 0) WHERE bucket = ? AND entry_key = ?',
                [this.prefix, String(key).slice(0, 255)]
            );
        } catch (_) {
            /* nothing to do */
        }
    }

    async resetKey(key) {
        try {
            await query(
                'DELETE FROM rate_limit_hits WHERE bucket = ? AND entry_key = ?',
                [this.prefix, String(key).slice(0, 255)]
            );
        } catch (_) {
            /* nothing to do */
        }
    }
}

module.exports = { PostgresRateLimitStore };
