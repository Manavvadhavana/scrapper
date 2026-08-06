'use strict';

const fs = require('fs');
const path = require('path');
const { config } = require('./config');
const { fieldValue } = require('./evidence');

/**
 * Tier assignment + export for the pipeline result.
 *   clean    - real operating business, band >= 60, website confirmed or real domain found
 *   review   - band >= 45, missing a clean criterion (no website, directory-only, etc.)
 *   rejected - identity NONE, out-of-category/geo, website not found after search, band < 45
 */

function websiteUsable(status) {
    return status === 'CONFIRMED_WEBSITE' || status === 'WEBSITE_FOUND_BUT_UNVERIFIED';
}

function classifyLead(enriched, verification, score) {
    const identity = verification.identity;
    const websiteStatus = enriched.website_status;

    const hardReject = [
        identity && identity.status === 'NONE',
        verification.category && verification.category.status === 'REJECTED',
        verification.geo && verification.geo.status === 'REJECTED',
        websiteStatus === 'WEBSITE_NOT_FOUND_AFTER_SEARCH',
        score && score.band === 'REJECTED',
    ].some(Boolean);

    if (hardReject) {
        return { tier: 'rejected', reason: hardRejectReason(enriched, verification, score) };
    }

    const bandOk = score && (score.band === 'VERIFIED' || score.band === 'ACCEPTED');
    if (bandOk && websiteUsable(websiteStatus)) {
        return { tier: 'clean', reason: `${websiteStatus} ${score.band}` };
    }

    return { tier: 'review', reason: `${websiteStatus || 'UNKNOWN'} ${score ? score.band : ''}`.trim() };
}

function hardRejectReason(enriched, verification, score) {
    if (verification.identity && verification.identity.status === 'NONE') return 'No verifiable identity (name/phone/address)';
    if (verification.category && verification.category.status === 'REJECTED') return 'Out of requested category';
    if (verification.geo && verification.geo.status === 'REJECTED') return 'Outside requested location';
    if (enriched.website_status === 'WEBSITE_NOT_FOUND_AFTER_SEARCH') return 'No official website found after verification';
    if (score && score.band === 'REJECTED') return `Score ${score.total} below review threshold`;
    return 'Rejected';
}

const CSV_COLUMNS = [
    'id', 'business_name', 'category', 'location', 'address', 'suburb', 'state', 'postcode',
    'phone', 'email', 'website_url', 'website_status', 'rating', 'reviews_count',
    'score', 'band', 'verification_status', 'identity_status',
    'source_platform', 'listing_url', 'facebook', 'instagram', 'linkedin',
    'duplicate_group', 'rejection_reason', 'discovery_evidence',
];

function toRow(rec, id) {
    const v = rec.verification || {};
    const identity = v.identity || {};
    const addr = rec.enriched.address_norm || (v.address || {});
    return {
        id,
        business_name: rec.candidate.business_name,
        category: rec.requested_category,
        location: rec.requested_location,
        address: fieldValue(rec.enriched.fields, 'address') || rec.candidate.address,
        suburb: addr.suburb,
        state: addr.state,
        postcode: addr.postcode,
        phone: fieldValue(rec.enriched.fields, 'phone'),
        email: fieldValue(rec.enriched.fields, 'email'),
        website_url: fieldValue(rec.enriched.fields, 'website'),
        website_status: rec.enriched.website_status,
        rating: rec.candidate.rating,
        reviews_count: rec.candidate.reviews_count,
        score: rec.score.total,
        band: rec.score.band,
        verification_status: rec.tier,
        identity_status: identity.status,
        source_platform: rec.candidate.source_platform,
        listing_url: rec.candidate.listing_url,
        facebook: fieldValue(rec.enriched.fields, 'facebook'),
        instagram: fieldValue(rec.enriched.fields, 'instagram'),
        linkedin: fieldValue(rec.enriched.fields, 'linkedin'),
        duplicate_group: rec.duplicate_group || '',
        rejection_reason: rec.tier === 'rejected' ? rec.reason : '',
        discovery_evidence: JSON.stringify(rec.candidate.discovery_evidence || {}),
    };
}

function toCsv(rows) {
    const esc = v => {
        if (v == null) return '';
        const s = String(v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = CSV_COLUMNS.join(',');
    const lines = rows.map(r => CSV_COLUMNS.map(c => esc(r[c])).join(','));
    return [header, ...lines].join('\n');
}

function writeJson(file, data) {
    fs.writeFileSync(path.join(__dirname, file), JSON.stringify(data, null, 2));
}

function writeCsv(file, rows) {
    fs.writeFileSync(path.join(__dirname, file), toCsv(rows));
}

/**
 * Export classified, deduped, scored records to the three tiers.
 * @param {object} pipeline { request, records: [{candidate, enriched, verification, score, tier, reason}] , runStats }
 */
function exportResults(pipeline) {
    const byTier = { clean: [], review: [], rejected: [] };
    let id = 1;
    for (const rec of pipeline.records) {
        byTier[rec.tier] = byTier[rec.tier] || [];
        const row = toRow(rec, id++);
        row.duplicate_group = rec.duplicate_group || '';
        byTier[rec.tier].push(row);
    }

    const out = config.output;
    writeCsv(out.cleanCsv, byTier.clean);
    writeCsv(out.reviewCsv, byTier.review);
    writeCsv(out.rejectedCsv, byTier.rejected);
    writeJson(out.cleanJson, byTier.clean);
    writeJson(out.reviewJson, byTier.review);
    writeJson(out.rejectedJson, byTier.rejected);
    writeJson(out.duplicatesJson, pipeline.duplicateGroups || []);

    return {
        counts: { clean: byTier.clean.length, review: byTier.review.length, rejected: byTier.rejected.length },
        files: { cleanCsv: out.cleanCsv, reviewCsv: out.reviewCsv, rejectedCsv: out.rejectedCsv },
    };
}

module.exports = { classifyLead, exportResults, toRow, toCsv, CSV_COLUMNS };
