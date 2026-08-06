'use strict';

const { config } = require('./config');
const { phoneDigits, normalizeDomain, canonicalName, nameSimilarity, normalizeAddress } = require('./normalize');

/**
 * Layered lead deduplication for enriched candidates.
 *
 * Strong signals (2 pts): identical phone, identical website domain,
 *   identical listing URL, exact street address + near-identical name.
 * Moderate signals (1 pt): fuzzy name + same suburb, same address,
 *   shared phone between clearly different names (branch/parent), parent/branch name overlap.
 *
 * A pair is a duplicate at total >= config.dedup.duplicateThreshold (2).
 *
 * Branch/parent pairs (distinct businesses under one brand) are KEPT as separate
 * leads; only true duplicates are merged.
 *
 * IMPORTANT: null === null never counts as a positive match.
 */

function signals(candidate) {
    const name = canonicalName(candidate.business_name || '');
    const phone = phoneDigits(candidate.phone || '');
    const domain = normalizeDomain(candidate.website_url || '');
    const listing = (candidate.listing_url || candidate.source_url || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '');
    const addr = normalizeAddress(candidate.address || '');
    const suburb = addr.suburb ? addr.suburb.toLowerCase() : null;
    return { name, phone, domain, listing, suburb, addressNorm: addr.normalized, state: addr.state };
}

/**
 * True only for street-level addresses (with a number), so suburb-only
 * addresses like "Sydney, NSW" never count as an exact-address match.
 */
function hasStreetNumber(addressNorm) {
    return !!addressNorm && /\d/.test(addressNorm);
}

function pairScore(a, b, sigA, sigB) {
    let score = 0;
    const why = [];

    if (sigA.phone && sigB.phone && sigA.phone === sigB.phone) { score += 2; why.push('identical phone'); }
    if (sigA.domain && sigB.domain && sigA.domain === sigB.domain) { score += 2; why.push('identical domain'); }

    if (sigA.listing && sigB.listing && sigA.listing.length > 8 && sigA.listing === sigB.listing) { score += 2; why.push('identical listing URL'); }

    const nameSim = sigA.name && sigB.name ? nameSimilarity(sigA.name, sigB.name) : 0;
    if (nameSim >= 0.6 && hasStreetNumber(sigA.addressNorm) && hasStreetNumber(sigB.addressNorm) && sigA.addressNorm === sigB.addressNorm) {
        score += 2; why.push('exact street address + similar name');
    }

    if (nameSim >= config.dedup.fuzzyNameThreshold && sigA.suburb && sigB.suburb && sigA.suburb === sigB.suburb) {
        score += 1; why.push('fuzzy name + same suburb');
    }

    if (sigA.addressNorm && sigB.addressNorm && sigA.addressNorm === sigB.addressNorm && sigA.addressNorm.length > 12) {
        score += 1; why.push('identical address');
    }

    const nameContains = sigA.name && sigB.name && (sigA.name.includes(sigB.name) || sigB.name.includes(sigA.name));
    if (nameContains && sigA.phone && sigB.phone && sigA.phone === sigB.phone) {
        score += 1; why.push('shared phone with parent/branch name');
    }

    return { score, why };
}

const GENERIC_NAME_TOKENS = new Set([
    'clinic', 'dental', 'dentist', 'care', 'group', 'practice', 'centre', 'center',
    'surgery', 'orthodontics', 'orthodontic', 'smile', 'smiles', 'family', 'cosmetic',
    'general', 'services', 'associates', 'implant', 'implants', 'and', 'the', 'of', 'at',
    'pty', 'ltd', 'dentalcare', 'clinicand', 'centreand',
]);

/**
 * Branch vs duplicate: two names that share a canonical prefix are a BRANCH pair
 * only when the longer name adds a non-generic token (typically a suburb/location).
 * If every added token is generic ("clinic", "care", ...) it is a true duplicate.
 */
function isBranchPair(a, b) {
    const sigA = signals(a);
    const sigB = signals(b);
    if (!sigA.name || !sigB.name) return false;
    const longName = sigA.name.length >= sigB.name.length ? sigA.name : sigB.name;
    const shortName = longName === sigA.name ? sigB.name : sigA.name;
    if (!longName.includes(shortName)) return false;
    const extra = longName.slice(shortName.length).trim();
    if (!extra) return false;
    const extraTokens = extra.split(/\s+/).filter(Boolean);
    return extraTokens.length > 0 && extraTokens.some(t => !GENERIC_NAME_TOKENS.has(t));
}

function fieldRichness(candidate) {
    let n = 0;
    if (candidate.phone) n += 2;
    if (candidate.website_url) n += 2;
    if (candidate.email) n += 1;
    if (candidate.address && candidate.address.length > 10) n += 1;
    if (candidate.score) n += 1;
    return n;
}

function pickPrimary(cluster) {
    return [...cluster].sort((a, b) => (b.score || 0) - (a.score || 0) || fieldRichness(b) - fieldRichness(a))[0];
}

function deduplicateLeads(leads) {
    if (!Array.isArray(leads) || leads.length === 0) {
        return { uniqueLeads: [], duplicateGroups: [], branchGroups: [], totalDuplicates: 0 };
    }

    const n = leads.length;
    const adj = Array.from({ length: n }, () => []);
    const pairInfo = {};

    for (let i = 0; i < n; i++) {
        const sigA = signals(leads[i]);
        for (let j = i + 1; j < n; j++) {
            const sigB = signals(leads[j]);
            const { score, why } = pairScore(leads[i], leads[j], sigA, sigB);
            if (score >= config.dedup.duplicateThreshold) {
                adj[i].push(j);
                adj[j].push(i);
                pairInfo[`${i}|${j}`] = { score, why };
            }
        }
    }

    const visited = new Array(n).fill(false);
    const clusters = [];
    for (let i = 0; i < n; i++) {
        if (visited[i]) continue;
        const cluster = [];
        const queue = [i];
        visited[i] = true;
        while (queue.length) {
            const cur = queue.shift();
            cluster.push(cur);
            for (const nb of adj[cur]) {
                if (!visited[nb]) { visited[nb] = true; queue.push(nb); }
            }
        }
        clusters.push(cluster);
    }

    const uniqueLeads = [];
    const duplicateGroups = [];
    const branchGroups = [];
    let totalDuplicates = 0;

    for (const cluster of clusters) {
        const members = cluster.map(i => leads[i]);
        if (members.length === 1) { uniqueLeads.push(members[0]); continue; }

        // Partition into branch-sibling groups: two records that are a branch pair
        // must not absorb into one primary.
        const branchRoots = [];
        const nonBranch = [];
        for (const m of members) {
            const isBranch = members.some(o => o !== m && isBranchPair(o, m));
            (isBranch ? branchRoots : nonBranch).push(m);
        }

        if (nonBranch.length > 0) {
            const primary = pickPrimary(nonBranch);
            const dupes = nonBranch.filter(m => m !== primary);
            if (dupes.length > 0) {
                dupes.forEach(d => { d._duplicate_reason = pairInfoReason(nonBranch, primary, d); });
                duplicateGroups.push({ primaryLead: primary, secondaryDuplicates: dupes, totalCount: nonBranch.length });
                totalDuplicates += dupes.length;
            }
            uniqueLeads.push(primary);
        }

        for (const b of branchRoots) {
            if (!nonBranch.includes(b)) uniqueLeads.push(b);
        }
        if (branchRoots.length > 0) {
            branchGroups.push({ leads: branchRoots.map(b => b.business_name), totalCount: branchRoots.length });
        }
    }

    return { uniqueLeads, duplicateGroups, branchGroups, totalDuplicates };
}

function pairInfoReason(members, primary, dup) {
    for (const m of members) {
        if (m === primary || m === dup) continue;
        const p = signals(primary);
        const d = signals(dup);
        const { why } = pairScore(primary, dup, p, d);
        if (why.length) return why.join(' & ');
    }
    const p = signals(primary);
    const d = signals(dup);
    return pairScore(primary, dup, p, d).why.join(' & ') || 'duplicate';
}

module.exports = { deduplicateLeads, signals, pairScore, isBranchPair, pickPrimary, fieldRichness };
