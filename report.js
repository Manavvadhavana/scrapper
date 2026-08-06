'use strict';

const fs = require('fs');
const path = require('path');
const { config } = require('./config');

/**
 * collection_report.json: full audit trail of one pipeline run.
 * quality_audit.json: sampled records for manual spot-checking.
 */

function scoreStats(records) {
    const scores = records.map(r => r.score && r.score.total).filter(v => v != null);
    if (scores.length === 0) return { min: null, max: null, avg: null, count: 0 };
    return {
        min: Math.min(...scores),
        max: Math.max(...scores),
        avg: scores.reduce((a, b) => a + b, 0) / scores.length,
        count: scores.length,
    };
}

function bandDistribution(records) {
    const dist = {};
    for (const r of records) {
        const b = (r.score && r.score.band) || 'UNSCORED';
        dist[b] = (dist[b] || 0) + 1;
    }
    return dist;
}

function distribution(records, keyFn) {
    const dist = {};
    for (const r of records) {
        const k = keyFn(r);
        if (k == null || k === '') continue;
        dist[k] = (dist[k] || 0) + 1;
    }
    return dist;
}

function websiteStatusDistribution(records) {
    return distribution(records, r => r.enriched.website_status || 'UNKNOWN');
}

function buildReport(pipeline) {
    const records = pipeline.records || [];
    const tiers = { clean: [], review: [], rejected: [] };
    for (const r of records) (tiers[r.tier] || tiers.rejected).push(r);

    return {
        run: {
            id: pipeline.runId,
            started_at: pipeline.startedAt,
            finished_at: pipeline.finishedAt,
            duration_seconds: pipeline.durationSeconds,
        },
        request: pipeline.request,
        config: {
            discovery_multiplier: config.discoveryMultiplier,
            synthetic_generation_enabled: false,
            fetcher_mode: config.fetcher.mode,
            scoring: config.scoring,
        },
        exploration: pipeline.exploration || {
            cells_explored: 0,
            regions: 0,
            fetches: 0,
            stop_reason: null,
            failed_sources: [],
            rate_limited_sources: [],
        },
        discovery: {
            raw_candidates: (pipeline.rawCandidates || []).length,
            sources: distribution(pipeline.rawCandidates || [], c => c.source_platform || 'unknown'),
        },
        enrichment: {
            enriched: records.length,
            profile_ok: records.filter(r => r.enriched.profile_fetched && r.enriched.profile_fetched.status === 'ok').length,
            profile_error: records.filter(r => r.enriched.profile_fetched && r.enriched.profile_fetched.status === 'error').length,
            website_status: websiteStatusDistribution(records),
        },
        dedup: {
            before: pipeline.dedupBefore || records.length,
            after: records.length,
            duplicates_removed: pipeline.duplicatesRemoved || 0,
            duplicate_groups: (pipeline.duplicateGroups || []).length,
            branch_groups: (pipeline.branchGroups || []).length,
        },
        scoring: {
            stats: scoreStats(records),
            bands: bandDistribution(records),
        },
        tiers: {
            clean: tiers.clean.length,
            review: tiers.review.length,
            rejected: tiers.rejected.length,
        },
        sources: distribution(records, r => r.candidate.source_platform || 'unknown'),
        states: distribution(records, r => (r.verification.geo || {}).state || null),
        anomalies: pipeline.anomalies || { suspicious: false, anomalies: [] },
        outputs: {
            cleanCsv: config.output.cleanCsv,
            reviewCsv: config.output.reviewCsv,
            rejectedCsv: config.output.rejectedCsv,
            reportJson: config.output.reportJson,
        },
    };
}

function writeReport(pipeline) {
    const report = buildReport(pipeline);
    fs.writeFileSync(path.join(__dirname, config.output.reportJson), JSON.stringify(report, null, 2));
    writeQualityAudit(pipeline, report);
    return report;
}

function writeQualityAudit(pipeline, report) {
    const cfg = config.qualityAudit;
    if (!cfg.enabled || (pipeline.request && pipeline.request.max < cfg.minRequested)) return;
    const tiers = { clean: [], review: [], rejected: [] };
    for (const r of pipeline.records || []) (tiers[r.tier] || tiers.rejected).push(r);

    const sample = [];
    for (const [tier, size] of Object.entries({ clean: cfg.high, review: cfg.medium, rejected: cfg.rejected })) {
        const pool = tiers[tier] || [];
        for (let i = 0; i < Math.min(size, pool.length); i += Math.max(1, Math.floor(pool.length / size))) {
            const rec = pool[i];
            if (rec) sample.push({
                business_name: rec.candidate.business_name,
                tier: rec.tier,
                reason: rec.reason,
                score: rec.score && rec.score.total,
                website_status: rec.enriched.website_status,
                phone: rec.enriched.fields.phone && rec.enriched.fields.phone.value,
                address: rec.enriched.fields.address && rec.enriched.fields.address.value,
                website_url: rec.enriched.fields.website && rec.enriched.fields.website.value,
            });
        }
    }
    fs.writeFileSync(path.join(__dirname, config.output.auditJson), JSON.stringify({ report_id: pipeline.runId, generated_at: new Date().toISOString(), sample }, null, 2));
}

module.exports = { buildReport, writeReport, writeQualityAudit, scoreStats, bandDistribution, distribution, websiteStatusDistribution };
