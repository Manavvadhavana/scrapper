'use strict';

const { config } = require('./config');
const { phoneDigits, normalizeAddress, canonicalName } = require('./normalize');
const { fieldValue, fieldStatus } = require('./evidence');

/**
 * Transparent 0-100 scoring. Deterministic: pure function of the enriched
 * candidate and its verification. Component weights live in config.
 *
 *   identity   25  - distinct name + contactable phone + resolvable address
 *   category   20  - category match of all text signals
 *   geography  15  - state/city match vs requested location
 *   contact    15  - email + social profiles
 *   agreement  15  - independent cross-source corroboration
 *   activity   10  - operating evidence (live website, rating/reviews)
 */

function identityFraction(identity) {
    if (!identity || identity.status === 'NONE') return 0;
    const nameOk = identity.name && identity.name.length >= 3 ? 1 : 0;
    const phoneOk = identity.phone ? 1 : 0;
    const addressOk = identity.address ? (identity.hasFullAddress ? 1 : 0.6) : 0;
    return 0.4 * nameOk + 0.3 * phoneOk + 0.3 * addressOk;
}

function categoryFraction(categoryV) {
    if (!categoryV) return 0.4;
    return categoryV.status === 'CONFIRMED' ? 1 : categoryV.status === 'REJECTED' ? 0 : 0.4;
}

function geographyFraction(geo) {
    if (!geo) return 0.4;
    return geo.status === 'CONFIRMED' ? 1 : geo.status === 'REJECTED' ? 0 : 0.4;
}

function contactFraction(enriched) {
    const email = enriched.fields.email || {};
    const emailScore = email.value ? (email.status === 'CONFIRMED' ? 1 : 0.75) : 0;
    const socialCount = ['facebook', 'instagram', 'linkedin'].filter(k => fieldValue(enriched.fields, k)).length;
    const socialScore = Math.min(1, socialCount * 0.5);
    return 0.6 * emailScore + 0.4 * socialScore;
}

function distinctSources(enriched) {
    const sources = new Set();
    for (const f of Object.values(enriched.fields)) {
        if (f && f.source) sources.add(f.source);
    }
    return [...sources];
}

function agreementFraction(enriched, identity, websiteStatus) {
    const sources = distinctSources(enriched);
    if (sources.length === 0) return 0;
    let score = sources.length >= 2 ? 0.3 : 0.1;

    const phoneSrc = (enriched.fields.phone || {}).source;
    const webSrc = (enriched.fields.website || {}).source;
    const phoneOnProfile = /dentist|health|directory|yellowpages|truelocal|hotfrog|google/i.test(phoneSrc || '');
    const phoneOnWebsite = /(^|https?:)/.test(webSrc || '') && enriched.website_status === 'CONFIRMED_WEBSITE' && enriched.fields.phone && (enriched.fields.phone.source === enriched.fields.website.value);

    if (websiteStatus === 'CONFIRMED_WEBSITE') score += 0.25;
    if (phoneOnProfile && phoneOnWebsite) score += 0.2;
    if (phoneOnProfile && enriched.website_status === 'CONFIRMED_WEBSITE') score += 0.15;
    return Math.min(1, score);
}

function activityFraction(websiteStatus, fields) {
    switch (websiteStatus) {
        case 'CONFIRMED_WEBSITE': return 1;
        case 'WEBSITE_FOUND_BUT_UNVERIFIED': return 0.6;
        case 'DIRECTORY_OR_SOCIAL_ONLY':
        case 'WEBSITE_INACTIVE_OR_BROKEN':
        case 'WEBSITE_REDIRECTS_TO_PARENT_BRAND': return 0.2;
        default: return 0;
    }
}

function singleSourceCap(enriched, identity) {
    const sources = distinctSources(enriched);
    if (sources.length >= 2) return null;
    const strong = identity && identity.phone && identity.hasFullAddress;
    return strong ? config.scoring.singleSourceStrongCap : config.scoring.singleSourceCap;
}

/**
 * Score an enriched + verified candidate.
 * @returns {object} component scores, total, band, applied_cap, sources
 */
function scoreCandidate(enriched, verification) {
    const identity = verification.identity;
    const websiteStatus = enriched.website_status;

    const fractions = {
        identity: identityFraction(identity),
        category: categoryFraction(verification.category),
        geography: geographyFraction(verification.geo),
        contact: contactFraction(enriched),
        agreement: agreementFraction(enriched, identity, websiteStatus),
        activity: activityFraction(websiteStatus, enriched.fields),
    };

    const weights = config.scoring.components;
    const components = {};
    let total = 0;
    for (const [key, weight] of Object.entries(weights)) {
        const frac = Math.max(0, Math.min(1, fractions[key]));
        const pts = Math.round(frac * weight);
        components[key] = { weight, fraction: frac, points: pts };
        total += pts;
    }

    const appliedCap = singleSourceCap(enriched, identity);
    if (appliedCap != null && total > appliedCap) total = appliedCap;

    const bands = config.scoring.bands;
    const band = total >= bands.verified.min ? bands.verified.status
        : total >= bands.accepted.min ? bands.accepted.status
        : total >= bands.review.min ? bands.review.status
        : bands.reject.status;

    return {
        total,
        components,
        band,
        applied_cap: appliedCap,
        sources: distinctSources(enriched),
        single_source: distinctSources(enriched).length < 2,
    };
}

module.exports = { scoreCandidate, identityFraction, categoryFraction, geographyFraction, contactFraction, agreementFraction, activityFraction, singleSourceCap };
