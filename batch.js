'use strict';

const { runPipeline } = require('./pipeline');
const { deduplicateLeads } = require('./deduper');
const { detectDatasetAnomalies } = require('./anomalies');
const { exportResults } = require('./export');
const { writeReport } = require('./report');
const { initDb, saveRun, insertEnrichedLead } = require('./db');

/**
 * Batch run: the full pipeline runs per location, then a single merged
 * dedup/export/report/persist pass combines the results. Sub-runs share the
 * caller-provided fetcher (opts.fetcher) so polite delays and rate-limit
 * handling apply across the whole batch, and the final CSVs/report/DB rows
 * reflect the combined dataset rather than the last location.
 */
async function runBatch(request, opts = {}) {
    const category = (request.category || 'Dental Clinics').trim();
    const locations = (request.locations || []).map(l => String(l).trim()).filter(Boolean);
    const max = Math.min(Math.max(parseInt(request.max || 100, 10), 1), 1000);
    const perLocation = locations.length > 0 ? Math.max(1, Math.ceil(max / locations.length)) : max;

    const startedAt = new Date().toISOString();
    const startedMs = Date.now();
    const runId = opts.runId || `batch-${Date.now()}`;
    const onLog = opts.onLog || (() => {});

    const subPipelines = [];
    for (let i = 0; i < locations.length; i++) {
        if (opts.shouldStop && opts.shouldStop()) break;
        onLog({ type: 'log', message: `[Batch] Location ${i + 1}/${locations.length}: ${locations[i]}` });
        const sub = await runPipeline(
            { category, location: locations[i], max: perLocation },
            { ...opts, runId: `${runId}:${i}`, skipDb: true, skipExport: true }
        );
        sub.location = locations[i];
        subPipelines.push(sub);
    }

    const rawCandidates = [];
    const allRecords = [];
    for (const sub of subPipelines) {
        rawCandidates.push(...sub.rawCandidates);
        for (const rec of sub.records) {
            rec.requested_category = category;
            rec.requested_location = sub.location;
            rec._batchIdx = allRecords.length;
            allRecords.push(rec);
        }
    }

    const views = allRecords.map((r) => ({
        _recordIdx: r._batchIdx,
        business_name: r.candidate.business_name,
        phone: r.enriched.fields.phone ? r.enriched.fields.phone.value : r.candidate.phone,
        website_url: r.enriched.fields.website ? r.enriched.fields.website.value : null,
        listing_url: r.candidate.listing_url,
        source_url: r.candidate.source_url,
        address: r.enriched.fields.address ? r.enriched.fields.address.value : r.candidate.address,
        score: r.score.total,
    }));
    const dedup = deduplicateLeads(views);
    const kept = new Set(dedup.uniqueLeads.map(v => v._recordIdx));
    for (const g of dedup.duplicateGroups || []) {
        allRecords[g.primaryLead._recordIdx].duplicate_group = allRecords[g.primaryLead._recordIdx].candidate.business_name;
    }
    const uniqueRecords = allRecords.filter((_, i) => kept.has(i));

    const anomalies = detectDatasetAnomalies(uniqueRecords.map(r => ({
        business_name: r.candidate.business_name,
        address: r.enriched.fields.address ? r.enriched.fields.address.value : null,
        phone: r.enriched.fields.phone ? r.enriched.fields.phone.value : null,
        rating: r.candidate.rating,
        score: r.score.total,
        website_status: r.enriched.website_status,
        source_platform: r.candidate.source_platform,
        source: r.enriched.fields.website ? r.enriched.fields.website.source : null,
    })));

    const exploration = mergeExplorations(subPipelines);
    const finishedAt = new Date().toISOString();

    const pipeline = {
        runId,
        startedAt,
        finishedAt,
        durationSeconds: (Date.now() - startedMs) / 1000,
        request: { category, location: locations.join(', '), max, locations },
        exploration,
        rawCandidates,
        records: uniqueRecords,
        dedupBefore: allRecords.length,
        duplicatesRemoved: dedup.totalDuplicates,
        duplicateGroups: dedup.duplicateGroups,
        branchGroups: dedup.branchGroups,
        anomalies,
        fetcherMetrics: (opts.fetcher && typeof opts.fetcher.getMetrics === 'function') ? opts.fetcher.getMetrics() : null,
    };

    const exportResult = exportResults(pipeline);
    const report = writeReport(pipeline);
    pipeline.report = report;
    pipeline.exportResult = exportResult;

    if (!opts.skipDb) {
        try {
            await initDb();
            await saveRun({
                run_id: runId,
                category,
                location: locations.join(', '),
                requested: max,
                started_at: startedAt,
                finished_at: finishedAt,
                duration_seconds: pipeline.durationSeconds,
                stop_reason: exploration.stopReason,
                counts: exportResult.counts,
                report,
            });
            for (let i = 0; i < uniqueRecords.length; i++) {
                await insertEnrichedLead(uniqueRecords[i], runId, { category, location: uniqueRecords[i].requested_location });
                if ((i + 1) % 25 === 0 || i + 1 === uniqueRecords.length) {
                    onLog({ type: 'persist', current: i + 1, total: uniqueRecords.length, inserted: i + 1, duplicates: dedup.totalDuplicates, percent: Math.round((i + 1) / Math.max(1, uniqueRecords.length) * 100), message: `Persisted ${i + 1}/${uniqueRecords.length}` });
                }
            }
        } catch (err) {
            onLog({ type: 'log', message: `[DB] persist skipped: ${err.message}` });
        }
    }

    return pipeline;
}

function mergeCounts(...objs) {
    const out = {};
    for (const o of objs) {
        for (const [k, v] of Object.entries(o || {})) out[k] = (out[k] || 0) + v;
    }
    return out;
}

function mergeExplorations(subPipelines) {
    const sums = subPipelines.map(s => s.exploration).filter(Boolean);
    return {
        requested: sums.reduce((a, s) => a + (s.requested || 0), 0),
        rawDiscovered: sums.reduce((a, s) => a + (s.rawDiscovered || 0), 0),
        uniqueCandidates: sums.reduce((a, s) => a + (s.uniqueCandidates || 0), 0),
        regionsExplored: [...new Set(sums.flatMap(s => s.regionsExplored || []))].sort(),
        queriesExecuted: [...new Set(sums.flatMap(s => s.queriesExecuted || []))],
        stateDistribution: mergeCounts(...sums.map(s => s.stateDistribution)),
        cityDistribution: mergeCounts(...sums.map(s => s.cityDistribution)),
        sourceResultCounts: mergeCounts(...sums.map(s => s.sourceResultCounts)),
        sourcesAttempted: [...new Set(sums.flatMap(s => s.sourcesAttempted || []))].sort(),
        sourcesSuccessful: [...new Set(sums.flatMap(s => s.sourcesSuccessful || []))].sort(),
        failedSources: sums.flatMap(s => s.failedSources || []),
        rateLimits: sums.flatMap(s => s.rateLimits || []),
        cells: sums.flatMap(s => s.cells || []),
        totalFetches: sums.reduce((a, s) => a + (s.totalFetches || 0), 0),
        stopReason: 'batch complete',
        stopReasonCode: 'BATCH_COMPLETE',
        countryWide: sums.length > 0 && sums.every(s => s.countryWide),
    };
}

module.exports = { runBatch };
