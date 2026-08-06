'use strict';

const { config } = require('./config');

/**
 * Null-safe dataset anomaly detection. Replaces the old validator's detector:
 *  - null === null never counts as a repeating/cycling value
 *  - placeholder ratings are only flagged on repeated exact values
 *  - identical scores/status wording across the dataset is itself an anomaly
 *  - rows sourced from the old generated fallback engine are provenance-flagged
 */

const SYNTHETIC_SOURCES = [
    'generated', 'synthetic', 'fallback', 'seed',
];

function nonNullCount(rows) {
    return rows.filter(r => r != null).length;
}

function countRepeats(values, nonNull = true) {
    const counts = new Map();
    for (const v of values) {
        if (v == null || v === '') continue;
        counts.set(String(v), (counts.get(String(v)) || 0) + 1);
    }
    return counts;
}

function checkCopySuffixes(leads) {
    const hits = leads.filter(l => /\(\d+\)$/.test(l.business_name || '')).length;
    return hits > 0 ? [`${hits} records carry copy suffixes e.g. "(2)", "(3)"`] : [];
}

function checkRepeatedAddresses(leads) {
    const counts = countRepeats(leads.map(l => {
        const addr = (l.address || '').replace(/\s+/g, ' ').trim().toLowerCase();
        // Suburb-level addresses ("sydney, nsw") are normal in directory
        // discovery; only a repeated street-level address is suspicious.
        return /\d/.test(addr) ? addr : null;
    }));
    const repeated = [...counts.entries()].filter(([, c]) => c >= config.anomalies.repeatedExactMin && c > 1);
    return repeated.map(([addr, c]) => `"${addr}" appears ${c} times (exact repeat)`);
}

function checkSyntheticPhones(leads) {
    const hits = leads.filter(l => {
        const d = (l.phone || '').replace(/\D/g, '');
        return d === '0123456789' || /^0{5,}/.test(d) || d === '0000000000';
    }).length;
    return hits > 0 ? [`${hits} records use placeholder/synthetic phone patterns`] : [];
}

function checkRepeatedRatings(leads) {
    const values = leads.map(l => l.rating != null ? String(l.rating) : null);
    const counts = countRepeats(values);
    const hits = [];
    for (const [v, c] of counts) {
        if (c >= config.anomalies.cyclingMinCount) {
            if (config.anomalies.placeholderRatings.has(v)) {
                hits.push(`rating ${v} repeats ${c} times (placeholder value)`);
            } else {
                hits.push(`rating ${v} repeats ${c} times`);
            }
        }
    }
    return hits;
}

function checkCyclingRatings(leads) {
    const values = leads.map(l => l.rating != null ? String(l.rating) : null);
    let runs = 0;
    const window = config.anomalies.cyclingWindow;
    for (let i = 0; i < values.length; i++) {
        if (values[i] == null) continue;
        let cycle = true;
        for (let k = 1; k <= window; k++) {
            const prev = values[i - k];
            if (prev == null || prev !== values[i]) { cycle = false; break; }
        }
        if (cycle) runs++;
    }
    return runs >= config.anomalies.cyclingMinCount
        ? [`rating cycles (same value every ${window} rows) for ${runs} rows`] : [];
}

function checkUniformScores(leads) {
    if (leads.length < config.anomalies.minDatasetSize) return [];
    const scores = new Set(leads.map(l => (l.score != null ? String(l.score) : null)).filter(v => v != null));
    if (scores.size === 1) return [`all ${leads.length} records share the identical score (${[...scores][0]})`];
    return [];
}

function checkUniformStatus(leads) {
    if (leads.length < config.anomalies.minDatasetSize) return [];
    const statuses = new Set(leads.map(l => l.website_status || l.status || null).filter(v => v != null));
    if (statuses.size === 1 && [...statuses][0] && /no website/i.test([...statuses][0])) {
        return [`all ${leads.length} records report the same "${[...statuses][0]}" status`];
    }
    return [];
}

function checkProvenance(leads) {
    const hits = [];
    for (const l of leads) {
        const src = ((l.source_platform || '') + ' ' + (l.source || '')).toLowerCase();
        if (SYNTHETIC_SOURCES.some(s => src.includes(s))) {
            hits.push(`"${l.business_name}" sourced from synthetic/fallback engine`);
        }
        const name = (l.business_name || '').toLowerCase();
        if (/chicago|lawyer center/i.test(name) && !/dentist|dental/i.test(name)) {
            hits.push(`"${l.business_name}" is outside the requested dental category`);
        }
    }
    return hits;
}

function detectDatasetAnomalies(leads) {
    if (!Array.isArray(leads) || leads.length === 0) return { suspicious: false, anomalies: [] };
    const anomalies = [
        ...checkCopySuffixes(leads),
        ...checkRepeatedAddresses(leads),
        ...checkSyntheticPhones(leads),
        ...checkRepeatedRatings(leads),
        ...checkCyclingRatings(leads),
        ...checkUniformScores(leads),
        ...checkUniformStatus(leads),
        ...checkProvenance(leads),
    ];
    return { suspicious: anomalies.length > 0, anomalies };
}

module.exports = { detectDatasetAnomalies, checkCopySuffixes, checkRepeatedAddresses, checkSyntheticPhones, checkRepeatedRatings, checkCyclingRatings, checkUniformScores, checkUniformStatus, checkProvenance };
