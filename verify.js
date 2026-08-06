'use strict';

const { normalizePhone, normalizeAddress, stateCodeOf, canonicalName } = require('./normalize');
const { categoryMatch } = require('./category');
const { geoMatch } = require('./geography');
const { fieldValue } = require('./evidence');

/**
 * Field-level verification of an enriched candidate.
 * Every field gets a verification status:
 *   CONFIRMED  - directly observed (profile page, website scan)
 *   VERIFIED   - plausible and internally consistent
 *   UNVERIFIED - present but not independently confirmed
 *   NOT_FOUND  - actively searched for and absent
 *   UNKNOWN    - never looked for
 */

function verifyPhone(fields) {
    const raw = fieldValue(fields, 'phone');
    if (!raw) return { status: 'NOT_FOUND', value: null };
    const res = normalizePhone(raw);
    if (!res.valid) return { status: 'UNVERIFIED', value: raw, error: res.error };
    const field = fields.phone || {};
    const confirmed = field.status === 'CONFIRMED';
    return { status: confirmed ? 'CONFIRMED' : 'VERIFIED', value: res.normalized, digits: res.digits };
}

function verifyAddress(fields, targetLocation) {
    const raw = fieldValue(fields, 'address');
    if (!raw) return { status: 'NOT_FOUND', value: null };
    const parsed = normalizeAddress(raw);
    const field = fields.address || {};
    const hasFull = parsed.street && parsed.state && parsed.postcode;
    return {
        status: field.status === 'CONFIRMED' && hasFull ? 'CONFIRMED' : 'VERIFIED',
        value: raw,
        state: parsed.state,
        postcode: parsed.postcode,
        suburb: parsed.suburb,
        fullAddress: hasFull,
    };
}

function verifyWebsite(fields, websiteStatus) {
    const raw = fieldValue(fields, 'website');
    if (!raw) return { status: websiteStatus || 'UNKNOWN', value: null };
    const field = fields.website || {};
    const confirmed = field.status === 'CONFIRMED' || websiteStatus === 'CONFIRMED_WEBSITE';
    return { status: confirmed ? 'CONFIRMED' : 'VERIFIED', value: raw, website_status: websiteStatus };
}

function verifyEmail(fields) {
    const raw = fieldValue(fields, 'email');
    if (!raw) return { status: 'NOT_FOUND', value: null };
    const field = fields.email || {};
    const confirmed = field.status === 'CONFIRMED';
    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(raw)) {
        return { status: 'UNVERIFIED', value: raw, error: 'invalid email syntax' };
    }
    return { status: confirmed ? 'CONFIRMED' : 'VERIFIED', value: raw };
}

function verifySocials(fields) {
    const out = {};
    for (const key of ['facebook', 'instagram', 'linkedin']) {
        const v = fieldValue(fields, key);
        out[key] = v ? { status: (fields[key] || {}).status === 'CONFIRMED' ? 'CONFIRMED' : 'VERIFIED', value: v } : { status: 'NOT_FOUND', value: null };
    }
    return out;
}

/**
 * Business identity = distinct name + a resolvable location + a contactable phone.
 * Used to decide whether a record is a real, distinct business.
 */
function verifyIdentity(fields, businessName, targetLocation) {
    const name = canonicalName(businessName || '');
    const phone = verifyPhone(fields);
    const addr = verifyAddress(fields, targetLocation);
    const identityPoints = [];
    if (name && name.length >= 3) identityPoints.push('name');
    if (phone.value) identityPoints.push('phone');
    if (addr.value) identityPoints.push('address');

    const status = identityPoints.length >= 2 ? 'VERIFIED' : identityPoints.length === 1 ? 'PARTIAL' : 'NONE';
    return {
        status,
        name,
        points: identityPoints,
        phone: phone.value,
        address: addr.value,
        state: addr.state,
        hasFullAddress: addr.fullAddress,
    };
}

/**
 * Category verification against the requested category using all text signals
 * (name, address, website title, listing category).
 */
function verifyCategory(candidate, category) {
    const signals = [candidate.business_name, candidate.address, candidate.listing_category, candidate.website_title];
    const texts = signals.filter(Boolean).join(' | ');
    const res = categoryMatch(texts, category);
    return { status: res.match === 'yes' ? 'CONFIRMED' : res.match === 'no' ? 'REJECTED' : 'UNKNOWN', reasons: res.reasons };
}

/**
 * Geo verification against the requested location.
 */
function verifyGeo(candidate, location) {
    const res = geoMatch(candidate.address || '', location);
    return {
        status: res.match === 'yes' ? 'CONFIRMED' : res.match === 'no' ? 'REJECTED' : 'UNKNOWN',
        state: res.state,
        reasons: res.reasons,
    };
}

/**
 * Full verification pass over an enriched candidate. Sets verification_* fields
 * used by scoring and export.
 */
function verifyCandidate(enriched, { category, location } = {}) {
    const c = enriched.candidate || {};
    const identity = verifyIdentity(enriched.fields, c.business_name, location);
    const categoryV = verifyCategory(enriched, category);
    const geo = verifyGeo(enriched, location);

    return {
        identity,
        category: categoryV,
        geo,
        phone: verifyPhone(enriched.fields),
        address: verifyAddress(enriched.fields, location),
        website: verifyWebsite(enriched.fields, enriched.website_status),
        email: verifyEmail(enriched.fields),
        socials: verifySocials(enriched.fields),
    };
}

module.exports = { verifyCandidate, verifyIdentity, verifyCategory, verifyGeo, verifyPhone, verifyAddress, verifyWebsite, verifyEmail, verifySocials };
