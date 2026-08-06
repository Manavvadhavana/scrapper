'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { config } = require('../config');

/**
 * Source fetch layer: native fetch + Obscura-binary fallback, per-source rate
 * limiting, retry/backoff, Cloudflare/captcha detection, and an offline
 * record/replay fixture layer so the pipeline is deterministic in tests.
 */

class RateLimiter {
    constructor(minDelayMs = 900) {
        this.minDelay = minDelayMs;
        this.last = new Map();
    }

    async wait(source) {
        const key = source || 'default';
        const now = Date.now();
        const prev = this.last.get(key) || 0;
        const waitMs = Math.max(0, prev + this.minDelay - now);
        if (waitMs > 0) await sleep(waitMs);
        this.last.set(key, Date.now());
    }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const BLOCK_SIGNATURES = [
    /cloudflare/i,
    /just a moment/i,
    /attention required/i,
    /access denied/i,
    /enable javascript and cookies to continue/i,
    /checking your browser/i,
    /captcha/i,
    /recaptcha/i,
    /cf-challenge/i,
];

function detectBlock(body, status) {
    if (status === 429) return 'RATE_LIMIT';
    if (status === 403 || status === 401) return 'ACCESS_BLOCKED';
    if (!body) return 'EMPTY';
    const head = body.substring(0, 8000);
    if (BLOCK_SIGNATURES.some(re => re.test(head))) return 'ACCESS_BLOCKED';
    return null;
}

/**
 * Can we reach a lightpanda binary? Native binaries exist for linux/macOS;
 * on win32 it must run inside WSL2 (lightpandaWsl). Probes `lightpanda version`.
 */
function lightpandaUsable(cfg) {
    const bin = cfg.lightpandaBin;
    if (!bin) return false;
    try {
        const command = cfg.lightpandaWsl ? 'wsl.exe' : bin;
        const args = cfg.lightpandaWsl ? [bin, 'version'] : ['version'];
        const r = spawnSync(command, args, { timeout: 10000, windowsHide: true });
        return !r.error && r.status === 0;
    } catch {
        return false;
    }
}

class Fetcher {
    constructor(options = {}) {
        this.cfg = { ...config.fetcher, ...options };
        this.rateLimiter = new RateLimiter(config.exploration.perSourceDelayMs);
        this.metrics = { native: 0, obscura: 0, lightpanda: 0, cached: 0, failed: 0, rate_limited: 0, blocked: 0 };
        this.lightpandaAvailable = lightpandaUsable(this.cfg);
        this.fixtureDir = this.cfg.fixtureDir;
        if (this.cfg.recordFixtures) fs.mkdirSync(this.fixtureDir, { recursive: true });
    }

    fixturePath(source, url) {
        const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 20);
        return path.join(this.fixtureDir, source || 'default', `${hash}.json`);
    }

    loadFixture(source, url) {
        if (!this.cfg.replayFixtures) return null;
        const fp = this.fixturePath(source, url);
        try {
            const raw = fs.readFileSync(fp, 'utf8');
            const rec = JSON.parse(raw);
            this.metrics.cached++;
            return { ok: (rec.status >= 200 && rec.status < 400), status: rec.status, body: rec.body || '', contentType: rec.content_type || 'text/html', source, fromCache: true };
        } catch {
            return null;
        }
    }

    saveFixture(source, url, resp) {
        if (!this.cfg.recordFixtures) return;
        try {
            const fp = this.fixturePath(source, url);
            fs.mkdirSync(path.dirname(fp), { recursive: true });
            fs.writeFileSync(fp, JSON.stringify({
                url,
                status: resp.status,
                content_type: resp.contentType,
                body: resp.body,
                retrieved_at: new Date().toISOString(),
            }));
        } catch (err) {
            this.metrics.failed++;
        }
    }

    async fetchNative(url, timeoutMs = this.cfg.nativeTimeoutMs) {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const r = await fetch(url, {
                signal: controller.signal,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
                    'Accept-Language': 'en-AU,en;q=0.9',
                    'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
                },
            });
            clearTimeout(tid);
            const body = await r.text();
            return { ok: r.ok, status: r.status, body, contentType: r.headers.get('content-type') || '', fromCache: false };
        } catch (err) {
            clearTimeout(tid);
            return { ok: false, status: 0, body: '', contentType: '', error: err.message, fromCache: false };
        }
    }

    async fetchViaObscura(url, { render = false, timeoutSecs = this.cfg.obscuraTimeoutSecs } = {}) {
        return new Promise((resolve) => {
            const bin = this.cfg.obscuraBin;
            if (!bin || !fs.existsSync(bin)) {
                return resolve({ ok: false, status: 0, body: '', contentType: '', error: 'obscura binary not found', fromCache: false });
            }
            const args = ['fetch', url, '--dump', render ? 'html' : 'original', '--quiet', '--timeout', String(timeoutSecs)];
            if (this.cfg.obscuraProxy) args.push('--proxy', this.cfg.obscuraProxy);
            if (this.cfg.obscuraStealth) args.push('--stealth');
            if (this.cfg.allowPrivateNetwork) args.push('--allow-private-network');

            const child = spawn(bin, args, { windowsHide: true });
            const out = [];
            const err = [];
            let exited = false;
            const killTimer = setTimeout(() => {
                if (!exited) { child.kill(); resolve({ ok: false, status: 0, body: '', contentType: '', error: 'obscura timeout', fromCache: false }); }
            }, (timeoutSecs + 10) * 1000);

            child.stdout.on('data', d => { out.push(d); if (out.reduce((a, b) => a + b.length, 0) > 50 * 1024 * 1024) child.kill(); });
            child.stderr.on('data', d => err.push(d));
            child.on('error', (e) => {
                clearTimeout(killTimer);
                exited = true;
                resolve({ ok: false, status: 0, body: '', contentType: '', error: `spawn: ${e.message}`, fromCache: false });
            });
            child.on('close', (code) => {
                clearTimeout(killTimer);
                if (exited) return;
                exited = true;
                const body = Buffer.concat(out).toString('utf8');
                const status = code === 0 ? 200 : 502;
                if (code === 124) {
                    resolve({ ok: false, status: 0, body: '', contentType: '', error: 'obscura hard timeout', fromCache: false });
                } else if (code === 0) {
                    resolve({ ok: true, status: 200, body, contentType: 'text/html', fromCache: false });
                } else {
                    resolve({ ok: false, status, body: '', contentType: '', error: `obscura exit ${code}: ${Buffer.concat(err).toString('utf8').slice(0, 200)}`, fromCache: false });
                }
            });
        });
    }

    /**
     * Fetch through the Lightpanda headless browser (rendered DOM after JS
     * execution). No native Windows binary; on win32 invoke via WSL2.
     */
    async fetchViaLightpanda(url, { timeoutSecs = this.cfg.lightpandaTimeoutSecs } = {}) {
        return new Promise((resolve) => {
            const bin = this.cfg.lightpandaBin;
            if (!bin || !this.lightpandaAvailable) {
                return resolve({ ok: false, status: 0, body: '', contentType: '', error: 'lightpanda binary not found', fromCache: false });
            }
            const wsl = !!this.cfg.lightpandaWsl;
            const command = wsl ? 'wsl.exe' : bin;
            const args = ['fetch', '--dump', 'html', '--wait-ms', String(this.cfg.lightpandaWaitMs || 8000), '--log-level', 'error', '--log-format', 'logfmt'];
            if (this.cfg.obscuraProxy) args.push('--http_proxy', this.cfg.obscuraProxy);
            args.push(url);
            const fullArgs = wsl ? [bin, ...args] : args;

            const child = spawn(command, fullArgs, { windowsHide: true });
            const out = [];
            const err = [];
            let exited = false;
            const killTimer = setTimeout(() => {
                if (!exited) { child.kill(); resolve({ ok: false, status: 0, body: '', contentType: '', error: 'lightpanda timeout', fromCache: false }); }
            }, (timeoutSecs + 10) * 1000);

            child.stdout.on('data', d => { out.push(d); if (out.reduce((a, b) => a + b.length, 0) > 50 * 1024 * 1024) child.kill(); });
            child.stderr.on('data', d => err.push(d));
            child.on('error', (e) => {
                clearTimeout(killTimer);
                exited = true;
                resolve({ ok: false, status: 0, body: '', contentType: '', error: `spawn: ${e.message}`, fromCache: false });
            });
            child.on('close', (code) => {
                clearTimeout(killTimer);
                if (exited) return;
                exited = true;
                const body = Buffer.concat(out).toString('utf8');
                if (code === 0) {
                    resolve({ ok: true, status: 200, body, contentType: 'text/html', fromCache: false });
                } else {
                    resolve({ ok: false, status: 502, body: '', contentType: '', error: `lightpanda exit ${code}: ${Buffer.concat(err).toString('utf8').slice(0, 200)}`, fromCache: false });
                }
            });
        });
    }

    /**
     * Render-capable fallback: prefer Lightpanda (lightweight) when reachable,
     * otherwise fall back to the Obscura binary.
     */
    async fetchViaRenderer(url, { render = false } = {}) {
        if (this.lightpandaAvailable) {
            const f = await this.fetchViaLightpanda(url);
            if (f.ok && f.body.length >= 300) return f;
        }
        return this.fetchViaObscura(url, { render });
    }

    /**
     * Primary fetch entry. Records/replays fixtures, applies rate limiting and
     * retry/backoff, and falls back to a render-capable browser in 'auto' mode.
     */
    async fetchPage(url, { source = 'default', render = false, attempts = config.exploration.retries + 1 } = {}) {
        const cached = this.loadFixture(source, url);
        if (cached) return cached;

        let lastErr = null;
        let delay = config.exploration.backoffBaseMs;
        for (let i = 0; i < attempts; i++) {
            await this.rateLimiter.wait(source);
            let resp;
            if (this.cfg.mode === 'native') {
                this.metrics.native++;
                resp = await this.fetchNative(url);
            } else if (this.cfg.mode === 'obscura') {
                this.metrics.obscura++;
                resp = await this.fetchViaObscura(url, { render });
            } else if (this.cfg.mode === 'lightpanda') {
                this.metrics.lightpanda++;
                resp = await this.fetchViaLightpanda(url);
            } else {
                // auto: native first, render-capable browser fallback
                this.metrics.native++;
                resp = await this.fetchNative(url);
                const block = detectBlock(resp.body, resp.status);
                if (!resp.ok || block || resp.body.length < 300) {
                    const f = await this.fetchViaRenderer(url, { render });
                    if (f.ok && f.body.length >= 300) resp = f;
                }
            }

            const block = detectBlock(resp.body, resp.status);
            if (block === 'RATE_LIMIT') this.metrics.rate_limited++;
            if (block === 'ACCESS_BLOCKED' || block === 'RATE_LIMIT') this.metrics.blocked++;

            if (resp.ok && resp.body && resp.body.length >= 300 && !block) {
                this.saveFixture(source, url, resp);
                return { ...resp, source };
            }

            lastErr = resp.error || block || 'empty response';
            if (i < attempts - 1) {
                await sleep(delay);
                delay = Math.min(delay * 2, config.exploration.backoffMaxMs);
            }
        }
        this.metrics.failed++;
        return { ok: false, status: 0, body: '', contentType: '', error: lastErr || 'fetch failed', source, fromCache: false };
    }

    getMetrics() {
        return { ...this.metrics };
    }
}

module.exports = { Fetcher, detectBlock, sleep };
