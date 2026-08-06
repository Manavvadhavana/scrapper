'use strict';

const { config, loadUserConfig } = require('./config');
const { Fetcher } = require('./sources/base');
const { getSources } = require('./sources/index');
const { Exploration, STOP_REASONS } = require('./explorer');
const { buildRawCandidate } = require('./discovery');
const { enrichCandidate } = require('./enrichment');
const { verifyCandidate } = require('./verify');
const { scoreCandidate } = require('./scoring');
const { deduplicateLeads } = require('./deduper');
const { classifyLead, exportResults } = require('./export');
const { writeReport } = require('./report');
const { detectDatasetAnomalies } = require('./anomalies');
const { initDb, saveRun, insertEnrichedLead } = require('./db');

/**
 * Full pipeline: explore -> discover -> enrich -> verify -> score -> dedup
 * -> classify -> export -> report -> persist.
 */
async function runPipeline(request, opts = {}) {
    const startedAt = new Date().toISOString();
    const startedMs = Date.now();
    const onLog = opts.onLog || (() => {});
    const cfg = loadUserConfig(opts.configOverrides || {});

    const category = (request.category || 'Dental Clinics').trim();
    const location = (request.location || 'Australia').trim();
    const max = Math.min(Math.max(parseInt(request.max || 100, 10), 1), 1000);

    const fetcher = opts.fetcher || new Fetcher({
        mode: opts.fetcherMode || cfg.fetcher.mode,
        obscuraBin: opts.obscuraBin || cfg.fetcher.obscuraBin,
        obscuraProxy: opts.proxy != null ? opts.proxy : cfg.fetcher.obscuraProxy,
        obscuraStealth: opts.stealth != null ? opts.stealth : cfg.fetcher.obscuraStealth,
        recordFixtures: opts.recordFixtures || cfg.fetcher.recordFixtures,
        replayFixtures: opts.replayFixtures || cfg.fetcher.replayFixtures,
        fixtureDir: opts.fixtureDir || cfg.fetcher.fixtureDir,
    });

    // ---- Stage 1: Exploration / discovery ----
    const adapters = getSources(opts.sources);
    const exploration = new Exploration({
        category,
        location,
        requested: max,
        sources: adapters,
        fetcher,
        onLog,
    });

    for (const adapter of adapters) {
        if (exploration.shouldStop()) break;
        await exploration.runSource(adapter);
        if (exploration.hardStop) break;
    }
    const explorationSummary = exploration.finalize();

    // ---- Stage 2: Raw candidate normalization ----
    const rawCandidates = [];
    for (const c of exploration.candidates) {
        const norm = buildRawCandidate(c);
        if (norm) rawCandidates.push(norm);
    }

    // ---- Stage 3: Enrichment ----
    onLog({ type: 'log', message: `Enriching ${rawCandidates.length} candidates (profile re-fetch + website deep scan)` });
    const enrichCtx = {
        fetch: (url, o = {}) => fetcher.fetchPage(url, { source: 'enrich', ...o }),
        shouldStop: () => false,
        onLog,
    };
    const enrichedList = [];
    for (let i = 0; i < rawCandidates.length; i++) {
        const enriched = await enrichCandidate(rawCandidates[i], enrichCtx);
        enrichedList.push(enriched);
        if ((i + 1) % 25 === 0 || i + 1 === rawCandidates.length) {
            onLog({ type: 'progress', current: i + 1, total: rawCandidates.length, inserted: enrichedList.length, duplicates: 0, percent: Math.round((i + 1) / Math.max(1, rawCandidates.length) * 100), message: `Enriched ${i + 1}/${rawCandidates.length}` });
        }
    }

    // ---- Stage 4: Verify + score ----
    const records = [];
    for (const enriched of enrichedList) {
        const verification = verifyCandidate(enriched, { category, location });
        const score = scoreCandidate(enriched, verification);
        records.push({ candidate: enriched.candidate, enriched, verification, score });
    }

    // ---- Stage 5: Deduplication (layered, branch-aware) ----
    const dedupBefore = records.length;
    const views = records.map((r, idx) => ({
        _recordIdx: idx,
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
    const duplicatesRemoved = dedup.totalDuplicates;
    const dupGroupByPrimary = new Map();
    for (const g of dedup.duplicateGroups) {
        dupGroupByPrimary.set(g.primaryLead._recordIdx, g.secondaryDuplicates.map(d => d._recordIdx));
    }

    const uniqueRecords = records.filter((_, i) => kept.has(i));
    for (const rec of uniqueRecords) {
        if (dupGroupByPrimary.has(rec.candidate._recordIdx)) {
            rec.duplicate_group = rec.candidate.business_name;
        }
    }

    // ---- Stage 6: Classify ----
    for (const rec of uniqueRecords) {
        const c = classifyLead(rec.enriched, rec.verification, rec.score);
        rec.tier = c.tier;
        rec.reason = c.reason;
    }

    // ---- Stage 7: Anomaly audit ----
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

    // ---- Stage 8: Export + report ----
    const runId = opts.runId || `${Date.now()}`;
    const pipeline = {
        runId,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationSeconds: (Date.now() - startedMs) / 1000,
        request: { category, location, max },
        exploration: explorationSummary,
        rawCandidates,
        records: uniqueRecords,
        dedupBefore,
        duplicatesRemoved,
        duplicateGroups: dedup.duplicateGroups,
        branchGroups: dedup.branchGroups,
        anomalies,
        fetcherMetrics: fetcher.getMetrics(),
    };
    const exportResult = opts.skipExport ? null : exportResults(pipeline);
    const report = opts.skipExport ? null : writeReport(pipeline);

    // ---- Stage 9: Persist ----
    if (!opts.skipDb) {
        try {
            await initDb();
            await saveRun({
                run_id: runId,
                category,
                location,
                requested: max,
                started_at: startedAt,
                finished_at: pipeline.finishedAt,
                duration_seconds: pipeline.durationSeconds,
                stop_reason: explorationSummary.stopReason,
                counts: exportResult.counts,
                report,
            });
            for (let i = 0; i < uniqueRecords.length; i++) {
                await insertEnrichedLead(uniqueRecords[i], runId, { category, location });
                if ((i + 1) % 25 === 0 || i + 1 === uniqueRecords.length) {
                    onLog({ type: 'persist', current: i + 1, total: uniqueRecords.length, inserted: i + 1, duplicates: duplicatesRemoved, percent: Math.round((i + 1) / Math.max(1, uniqueRecords.length) * 100), message: `Persisted ${i + 1}/${uniqueRecords.length}` });
                }
            }
        } catch (err) {
            onLog({ type: 'log', message: `[DB] persist skipped: ${err.message}` });
        }
    }

    pipeline.exportResult = exportResult;
    return pipeline;
}

module.exports = { runPipeline };
