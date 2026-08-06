'use strict';

const { URL } = require('url');

const AU_STATES = new Set(['NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT']);

function extractDomain(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
        const u = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
        return u.hostname.replace(/^www\./, '').toLowerCase();
    } catch {
        return null;
    }
}

function normalizeDomain(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const domain = extractDomain(rawUrl);
    if (!domain || !domain.includes('.')) return null;
    return domain;
}

/**
 * Normalize an Australian phone to canonical display + digits.
 * Returns { valid, normalized, digits, error }.
 */
function normalizePhone(raw) {
    if (!raw || typeof raw !== 'string') {
        return { valid: false, digits: null, normalized: null, error: 'Missing phone' };
    }
    const trimmed = raw.trim();
    if (/\.\d/.test(trimmed)) {
        return { valid: false, digits: null, normalized: null, error: 'Decimal formatted phone' };
    }
    let digits = trimmed.replace(/\D/g, '');
    if (digits.startsWith('61') && digits.length === 11) digits = '0' + digits.slice(2);
    if (digits.length !== 10) {
        return { valid: false, digits: null, normalized: null, error: `Not AU (${digits.length} digits)` };
    }
    if (!/^0[2-9]/.test(digits)) {
        return { valid: false, digits: null, normalized: null, error: `Bad AU prefix (${digits.slice(0, 3)})` };
    }
    if (/^0{5,}/.test(digits) || digits === '0123456789' || digits === '0000000000') {
        return { valid: false, digits: null, normalized: null, error: 'Synthetic/placeholder phone' };
    }
    const normalized = digits.startsWith('04')
        ? `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`
        : `(${digits.slice(0, 2)}) ${digits.slice(2, 6)} ${digits.slice(6)}`;
    return { valid: true, digits, normalized };
}

function phoneDigits(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const d = raw.replace(/\D/g, '');
    if (d.startsWith('61') && d.length === 11) return '0' + d.slice(2);
    return d;
}

const LEGAL_SUFFIX_RE = /\s*\b(pty\s+ltd|pty|inc\.?|llc\.?|p\.c\.?|corp\.?|corporation|ltd\.?|limited|co\.?|company|group|ltd)\s*$/gi;
const COPY_SUFFIX_RE = /\s*\(\d+\)\s*$|#\d+\s*$|\s*\b(copy|duplicate)\b\s*/gi;

/**
 * Canonical business-name form for identity matching.
 * Category words are preserved (they are part of the brand identity).
 */
function canonicalName(name) {
    if (!name || typeof name !== 'string') return '';
    let n = name.toLowerCase().trim();
    n = n.replace(COPY_SUFFIX_RE, ' ');
    n = n.replace(LEGAL_SUFFIX_RE, ' ');
    n = n.replace(/['&]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    return n;
}

function tokenize(str) {
    const words = (str || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2);
    return [...new Set(words)];
}

/**
 * Dice coefficient over token sets; 1.0 = identical token sets.
 */
function nameSimilarity(a, b) {
    const ta = tokenize(a);
    const tb = tokenize(b);
    if (ta.length === 0 || tb.length === 0) return 0;
    const setA = new Set(ta);
    let overlap = 0;
    for (const t of tb) if (setA.has(t)) overlap++;
    return (2 * overlap) / (ta.length + tb.length);
}

/**
 * Normalize an address for comparison: lowercase, strip state+postcode,
 * collapse. Returns also parsed state and postcode when present.
 */
function normalizeAddress(address) {
    if (!address || typeof address !== 'string') {
        return { valid: false, street: '', suburb: '', state: null, postcode: null, normalized: '', raw: '' };
    }
    const raw = address.trim();
    const stateM = raw.toUpperCase().match(/\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/);
    const state = stateM ? stateM[1] : null;
    const pcM = raw.match(/\b\d{4}\b/);
    const postcode = pcM ? pcM[0] : null;

    let noState = raw.replace(/\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/gi, ' ');
    if (postcode) noState = noState.replace(postcode, ' ');
    noState = noState.replace(/,/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

    const parts = noState.split(',');
    let street = parts[0] ? parts[0].trim() : '';
    let suburb = null;
    if (parts.length >= 2) {
        suburb = parts[1].trim();
    } else {
        const lastWord = noState.split(' ').pop();
        if (lastWord && lastWord.length > 2 && /[a-z]/.test(lastWord)) suburb = lastWord;
    }

    return { valid: true, street, suburb, state, postcode, normalized: noState, raw };
}

function parseStateFromLocation(location) {
    if (!location) return null;
    const m = location.toUpperCase().match(/\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/);
    return m ? m[1] : null;
}

function parseCityFromLocation(location) {
    if (!location) return null;
    return location.split(',')[0].trim().toLowerCase().replace(/[^a-z0-9 ]+/g, '').trim() || null;
}

function isAUStateCode(s) {
    return AU_STATES.has((s || '').toUpperCase());
}

module.exports = {
    AU_STATES,
    extractDomain,
    normalizeDomain,
    normalizePhone,
    phoneDigits,
    canonicalName,
    nameSimilarity,
    normalizeAddress,
    parseStateFromLocation,
    parseCityFromLocation,
    isAUStateCode,
};
