'use strict';

const { config } = require('./config');
const { expandLocation, isCountryWide } = require('./geography');
const { expandCategory } = require('./category');

const STOP_REASONS = {
    TARGET_REACHED: 'target reached',
    BUDGET_EXHAUSTED: 'exploration budget exhausted',
    SOURCES_EXHAUSTED: 'all sources exhausted',
    NO_NEW_CANDIDATES: 'repeated cells yielded no new candidates',
    RATE_LIMIT: 'rate or access restrictions',
    NONE: 'not finished',
};

class Exploration {
    constructor({ category, location, requested, sources, fetcher, onLog = () => {} }) {
        this.category = category;
        this.location = location;
        this.requested = parseInt(requested, 10) || 0;
        this.sources = sources;
        this.fetcher = fetcher;
        this.onLog = onLog;

        this.regions = expandLocation(location);
        this.queries = expandCategory(category);
        this.countryWide = isCountryWide(location);

        this.candidates = [];
        this.candidateKeys = new Set();
        this.cells = [];
        this.queriesExecuted = [];
        this.regionsExplored = new Set();
        this.stateDistribution = {};
        this.cityDistribution = {};
        this.sourceResultCounts = {};
        this.sourceAttempted = new Set();
        this.sourceSuccessful = new Set();
        this.failedSources = [];
        this.rateLimits = [];
        this.staleStreak = 0;
        this.stopReason = null;
        this.startedAt = Date.now();
        this.totalFetches = 0;
        this.hardStop = false;
    }

    targetPoolSize() {
        return Math.max(1, Math.round(this.requested * config.discoveryMultiplier));
    }

    budgetExhausted() {
        const budget = config.exploration;
        if (this.totalFetches >= budget.maxTotalFetches) return true;
        if (Date.now() - this.startedAt > budget.maxRuntimeSeconds * 1000) return true;
        return false;
    }

    shouldStop() {
        if (this.hardStop) return true;
        if (this.candidates.length >= this.targetPoolSize()) {
            this.stopReason = STOP_REASONS.TARGET_REACHED;
            return true;
        }
        if (this.budgetExhausted()) {
            this.stopReason = STOP_REASONS.BUDGET_EXHAUSTED;
            return true;
        }
        if (this.staleStreak >= config.exploration.staleCellThreshold) {
            this.stopReason = STOP_REASONS.NO_NEW_CANDIDATES;
            return true;
        }
        return false;
    }

    registerSourceAttempt(sourceName) {
        this.sourceAttempted.add(sourceName);
    }

    registerSourceSuccess(sourceName) {
        this.sourceSuccessful.add(sourceName);
    }

    recordFetch() {
        this.totalFetches++;
    }

    registerCell(region, query, page, { count = 0, error = null, rateLimited = false } = {}) {
        const regionLabel = region ? `${region.city || '?'}, ${region.state || '?'}` : '?';
        this.cells.push({ source: this._currentSource, region: regionLabel, query, page, count, error, rateLimited, fetchedAt: new Date().toISOString() });
        if (rateLimited) {
            this.rateLimits.push({ source: this._currentSource, region: regionLabel, query, page });
        }
        if (error) {
            const existing = this.failedSources.find(f => f.source === this._currentSource);
            if (existing) existing.errors.push(error);
            else this.failedSources.push({ source: this._currentSource, errors: [error] });
        } else {
            this.registerSourceSuccess(this._currentSource);
        }
        // Staleness: a cell yielding below the new-candidate threshold advances the
        // stale streak; a healthy cell resets it. Only counted for non-error cells.
        if (!error) {
            if (count >= config.exploration.minNewCandidatesPerCell) {
                this.staleStreak = 0;
            } else {
                this.staleStreak++;
            }
        }
        if (query && !this.queriesExecuted.includes(query)) this.queriesExecuted.push(query);
        if (region) {
            const rl = `${region.city || '?'}, ${region.state || '?'}`;
            if (!this.regionsExplored.has(rl)) this.regionsExplored.add(rl);
            if (region.state) this.stateDistribution[region.state] = (this.stateDistribution[region.state] || 0) + 1;
            if (region.city) this.cityDistribution[region.city] = (this.cityDistribution[region.city] || 0) + 1;
        }
    }

    /**
     * Push a raw candidate. Duplicate-keyed candidates within discovery are
     * counted once; a duplicate does not reset staleness.
     * @returns {boolean} true if the candidate was new
     */
    pushCandidate(candidate) {
        const key = this.candidateKey(candidate);
        if (this.candidateKeys.has(key)) return false;
        this.candidateKeys.add(key);
        candidate._discoveryKey = key;
        this.candidates.push(candidate);
        this.staleStreak = 0;
        const src = candidate.source_platform || 'unknown';
        this.sourceResultCounts[src] = (this.sourceResultCounts[src] || 0) + 1;
        return true;
    }

    candidateKey(candidate) {
        const name = (candidate.business_name || '').toLowerCase().replace(/[^a-z0-9]/g, '').trim();
        const phone = (candidate.phone || '').replace(/\D/g, '');
        const url = (candidate.listing_url || candidate.website_url || candidate.source_url || '');
        if (url) {
            try {
                return `u:${new URL(url).hostname.replace(/^www\./, '')}:${url}`;
            } catch { /* fall through */ }
        }
        if (phone && phone.length >= 8) return `p:${phone}`;
        if (name.length >= 4) return `n:${name}`;
        return `raw:${Math.random()}`;
    }

    async runSource(adapter) {
        if (this.shouldStop()) return { candidates: [], cells: [] };
        this._currentSource = adapter.name;
        this.registerSourceAttempt(adapter.name);
        const ctx = {
            fetch: async (url, opts = {}) => {
                this.recordFetch();
                const resp = await this.fetcher.fetchPage(url, { source: adapter.name, ...opts });
                if (resp.ok) this.registerSourceSuccess(adapter.name);
                return resp;
            },
            onLog: this.onLog,
            shouldStop: () => this.shouldStop(),
            registerCell: (region, query, page, meta) => this.registerCell(region, query, page, meta),
            pushCandidate: (c) => this.pushCandidate(c),
            budgetLeft: () => config.exploration.maxTotalFetches - this.totalFetches,
            regionLimit: config.exploration.maxFetchesPerSource,
        };
        let out;
        try {
            out = await adapter.crawl({ regions: this.regions, queries: this.queries, ctx });
        } catch (err) {
            this.failedSources.push({ source: adapter.name, errors: [`adapter crashed: ${err.message}`] });
            out = { candidates: [], cells: [] };
        }
        for (const c of out.candidates || []) this.pushCandidate(c);
        for (const cell of out.cells || []) {
            if (!this.cells.includes(cell)) this.registerCell(cell.region, cell.query, cell.page, cell);
        }
        this._currentSource = null;
        return out;
    }

    finalize() {
        if (!this.stopReason && !this.hardStop) {
            // All planned sources ran; if we didn't hit a stop condition we are exhausted.
            this.stopReason = this.candidates.length === 0 ? STOP_REASONS.SOURCES_EXHAUSTED : STOP_REASONS.NO_NEW_CANDIDATES;
        }
        return this.summary();
    }

    summary() {
        return {
            requested: this.requested,
            rawDiscovered: this.candidates.length,
            uniqueCandidates: this.candidates.length,
            regionsExplored: [...this.regionsExplored].sort(),
            queriesExecuted: this.queriesExecuted,
            stateDistribution: this.stateDistribution,
            cityDistribution: this.cityDistribution,
            sourceResultCounts: this.sourceResultCounts,
            sourcesAttempted: [...this.sourceAttempted].sort(),
            sourcesSuccessful: [...this.sourceSuccessful].sort(),
            failedSources: this.failedSources,
            rateLimits: this.rateLimits,
            cells: this.cells,
            totalFetches: this.totalFetches,
            stopReason: this.stopReason,
            stopReasonCode: this.stopReasonCode(),
            countryWide: this.countryWide,
        };
    }

    stopReasonCode() {
        for (const [code, label] of Object.entries(STOP_REASONS)) {
            if (this.stopReason === label) return code;
        }
        return null;
    }
}

function stopReasonLabel(code) {
    return STOP_REASONS[code] || code;
}

module.exports = { Exploration, STOP_REASONS, stopReasonLabel };
