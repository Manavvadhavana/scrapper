'use strict';

const path = require('path');

const config = {
    // Exploration
    discoveryMultiplier: 2,            // target raw candidates = requested * multiplier
    exploration: {
        maxQueriesPerRegion: 6,
        maxFetchesPerSource: 400,
        maxPagesPerSourceRegion: 3,
        maxTotalFetches: 2500,
        maxRuntimeSeconds: 1800,
        staleCellThreshold: 3,         // N consecutive cells with <10% new -> exhausted
        minNewCandidatesPerCell: 5,
        perSourceDelayMs: 900,         // base polite delay between requests to a source
        concurrency: 4,
        retries: 2,
        backoffBaseMs: 1500,
        backoffMaxMs: 30000,
    },
    // Scoring (transparent 0-100)
    scoring: {
        components: {
            identity:   25,
            category:   20,
            geography:  15,
            contact:    15,
            agreement:  15,
            activity:   10,
        },
        bands: {
            verified: { min: 80, status: 'VERIFIED' },
            accepted: { min: 60, status: 'ACCEPTED' },
            review:   { min: 45, status: 'NEEDS_REVIEW' },
            reject:   { min: 0,  status: 'REJECTED' },
        },
        singleSourceCap: 70,           // directory-only single source cap
        singleSourceStrongCap: 75,     // single source with unique phone + full address
        activityRequiresWebsite: true, // activity evidence only counted from verified sources
    },
    website: {
        minIndependentChecks: 2,       // before labelling WEBSITE_NOT_FOUND_AFTER_SEARCH
        deepScanTimeoutMs: 12000,
        maxSearchChecks: 4,
    },
    // Dedup
    dedup: {
        strongScore: 2,
        moderateScore: 1,
        duplicateThreshold: 2,
        fuzzyNameThreshold: 0.82,
    },
    // Anomaly detection
    anomalies: {
        cyclingWindow: 3,              // value repeats every N rows
        cyclingMinCount: 5,
        minDatasetSize: 10,
        repeatedExactMin: 5,
        sequentialStepMinRun: 4,
        placeholderRatings: new Set(['4.0', '4.1', '4.5', '4.9']), // exact repeats only flagged
    },
    // Output
    output: {
        cleanCsv: 'obscura_leads_clean.csv',
        reviewCsv: 'obscura_leads_review.csv',
        rejectedCsv: 'obscura_leads_rejected.csv',
        cleanJson: 'obscura_leads_clean.json',
        reviewJson: 'obscura_leads_review.json',
        rejectedJson: 'obscura_leads_rejected.json',
        reportJson: 'collection_report.json',
        duplicatesJson: 'obscura_leads_duplicates.json',
        evaluationJson: 'evaluation_report.json',
        auditJson: 'quality_audit.json',
    },
    // Quality audit sample (runs > qualityAuditMinRequested)
    qualityAudit: {
        enabled: true,
        minRequested: 100,
        high: 10,
        medium: 10,
        review: 10,
        rejected: 10,
    },
    // Fetcher
    fetcher: {
        mode: 'auto',                  // 'auto' | 'native' | 'obscura' | 'lightpanda'
        obscuraBin: path.join(__dirname, 'target', 'release', 'obscura' + (process.platform === 'win32' ? '.exe' : '')),
        obscuraProxy: null,            // e.g. http://USER:PASS@gate.nodemaven.com:8080
        obscuraStealth: false,
        obscuraTimeoutSecs: 20,
        // Lightpanda renderer. No native Windows binary exists; on win32 run it
        // inside WSL2 (set lightpandaWsl: true, binary must live in the distro).
        lightpandaBin: 'lightpanda',
        lightpandaWsl: false,
        lightpandaWaitMs: 8000,
        lightpandaTimeoutSecs: 25,
        recordFixtures: false,
        fixtureDir: path.join(__dirname, 'fixtures'),
        replayFixtures: false,
        nativeTimeoutMs: 15000,
        allowPrivateNetwork: false,
    },
    // Everything synthetic stays off. Hard-pinned, never read from user config.
    synthetic_generation_enabled: false,
};

function deepMerge(base, override) {
    if (!override || typeof override !== 'object') return base;
    for (const [k, v] of Object.entries(override)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
            deepMerge(base[k], v);
        } else {
            base[k] = v;
        }
    }
    return base;
}

function loadUserConfig(userOverrides = {}) {
    const merged = deepMerge(config, userOverrides);
    merged.synthetic_generation_enabled = false;
    return merged;
}

module.exports = { config, loadUserConfig };
