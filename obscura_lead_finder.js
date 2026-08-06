/**
 * Obscura Lead Finder — entry point for the server (and CLI).
 *
 * STRICTLY real data only. No synthetic fallbacks. No invented fields.
 * Pipeline lives in pipeline.js / batch.js; this module only adapts the legacy
 * scrapeLeads({ category, location, maxLeads }, progressCallback) surface
 * used by server.js to the runPipeline / runBatch orchestration.
 */

'use strict';

const { runPipeline } = require('./pipeline');
const { runBatch } = require('./batch');

function resolveLocations(searchParams) {
    if (Array.isArray(searchParams.locations) && searchParams.locations.length > 0) {
        return searchParams.locations.map(l => String(l).trim()).filter(Boolean);
    }
    return String(searchParams.location || 'Australia')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
}

async function scrapeLeads(searchParams = {}, progressCallback = () => {}) {
    const category = (searchParams.category || 'Dental Clinics').trim();
    const locations = resolveLocations(searchParams);
    const maxLeads = parseInt(searchParams.maxLeads || searchParams.max || 100, 10);

    const sources = searchParams.source && searchParams.source !== 'all'
        ? (Array.isArray(searchParams.source) ? searchParams.source : [searchParams.source])
        : undefined;

    progressCallback({ type: 'log', message: `Category: "${category}" | Location(s): ${locations.join(' | ')} | Max: ${maxLeads}${sources ? ` | Source: ${sources.join(',')}` : ''}` });

    const opts = {
        onLog: (update) => progressCallback(update),
        fetcherMode: searchParams.fetcherMode,
        proxy: searchParams.proxy,
        stealth: searchParams.stealthMode,
        recordFixtures: searchParams.recordFixtures,
        replayFixtures: searchParams.replayFixtures,
        sources,
    };

    const pipeline = locations.length > 1
        ? await runBatch({ category, locations, max: maxLeads }, opts)
        : await runPipeline({ category, location: locations[0], max: maxLeads }, opts);

    const { exportResult } = pipeline;
    progressCallback({
        type: 'complete',
        totalProcessed: pipeline.records.length,
        insertedCount: pipeline.records.length,
        duplicateCount: pipeline.duplicatesRemoved,
        message: `Done: ${exportResult.counts.clean} clean, ${exportResult.counts.review} review, ${exportResult.counts.rejected} rejected (${pipeline.duplicatesRemoved} duplicates removed).`
    });

    return {
        requestedMax: maxLeads,
        locations,
        rawDiscovered: pipeline.rawCandidates.length,
        verifiedCount: pipeline.records.length,
        insertedCount: pipeline.records.length,
        duplicateCount: pipeline.duplicatesRemoved,
        cleanLeads: pipeline.records.filter(r => r.tier === 'clean').map(r => ({
            business_name: r.candidate.business_name,
            website_url: r.enriched.fields.website && r.enriched.fields.website.value,
            phone: r.enriched.fields.phone && r.enriched.fields.phone.value,
        })),
    };
}

module.exports = { scrapeLeads };
